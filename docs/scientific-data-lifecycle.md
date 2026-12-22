# Scientific data and the cave lifecycle

Points (`t_point`) and observations (`t_observation`) reference a cave through
`id_cave`. An observation may also reference a point (`id_point`); the import
sets both. Entrance moves, cave merges and cave deletions keep these references
consistent (#1982). The logic lives in `api/services/CaveLifecycleService.js`
and is called by `PATCH /entrances/{entranceId}/cave/{caveId}` and by
`CaveService.permanentlyDeleteCave()` (cave and entrance permanent deletes).

## Rules

| Operation                                      | Points and observations of cave A                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| Move the last entrance of A to B               | Transferred to B, then A is soft-deleted with `redirect_to = B`.          |
| Move an entrance while A keeps other entrances | Stay on A: which of them belong to the moved entrance cannot be inferred. |
| Soft-delete A                                  | Untouched, so restoring A finds them back.                                |
| Permanently merge A into B                     | Transferred to B, then A is physically deleted.                           |
| Permanently delete A without a target          | Detached (`id_cave = NULL`), then A is physically deleted.                |

- Soft-deleted points and observations are transferred or detached too: their
  rows still reference A and would block its physical deletion.
- Only `id_cave` changes. Point and observation ids, the observation → point
  link, coordinates, `is_underground`, time series, measurements and documents
  are kept. The denormalized `t_observation.cave_name` and `point_label` are
  snapshots taken at import time and are not rewritten: never read them as the
  current association.
- Points sharing a label are never merged. After a merge, a cave can hold
  several points with the same label (see _Imports_ below).
- No scientific record is ever deleted by these operations.

## Detached records

A detached point has no stored cave. Public point responses return null for
both `entrance` and `network`. A point with no displayable association can also
have two null summaries. Use `canAssociate` on authenticated point responses
to distinguish free points. Search without association filters to find them.
Use `PATCH /points/{id}` with `entranceId` or `networkId` to reassociate them.
A drawing position outside the current scope is hidden and can reappear when
its point becomes eligible again. The import profile retains `caveId`.

A detached observation keeps its point when it had one. An observation recorded
directly on the cave, without a point, is left with neither. The database
allows that state since `sql/9_38_2026_11_07_observation_detached.sql`, which
drops the CHECK `t_observation_point_or_cave`. Creating a new observation still
requires a cave, a point ID or explicit point creation. The import validator
(`ProfileValidator`) enforces this rule.

Front end: show a detached point without a cave or network (do not fall back
on a historical cave name), and offer the cave picker of the point edit form to
reassociate it.

## Deleting a point

Soft-deleting a point (`DELETE /points/{id}`) keeps its observations linked,
and restoring it (`POST /points/{id}/restore`) finds them back. A permanent
delete (`?isPermanent=true`, Administrator) is refused with 409 while any
observation, soft-deleted or not, still references the point: observations are
never deleted or detached with it. See
[`point-svg-positions.md`](point-svg-positions.md#lifecycle).

## Concurrency

Every lifecycle operation locks the caves it changes (`SELECT … FOR UPDATE`, in
id order) in the same transaction as the entrance move, the reference updates,
the redirect and the deletion. Every writer of a scientific cave reference
(point creation and update, observation import) locks the cave it references
with `lockCaveForScientificWrite()` (`FOR SHARE`) on its own transaction and
refuses a deleted cave. Either the writer commits first and its new reference is
transferred or detached with the others, or it waits and then finds the cave
deleted (400) or gone.

All of them take their locks in one order, so that none of them can wait for
another that waits for it:

1. caves, in id order;
2. the entrance (entrance move, entrance permanent delete);
3. points (the point update, and the `UPDATE`s of a transfer or detachment).

An entrance move or permanent delete only knows which cave to lock once it has
read the entrance, so `lockEntrance()` reads its cave without a lock, locks the
caves, then reads the entrance again `FOR UPDATE`. When a concurrent move,
merge or delete changed its cave meanwhile, `withLockRetry()` starts the
transaction over: two overlapping moves of one entrance are serialised, and the
second one transfers the scientific data from the cave the first one left the
entrance in. A source cave that is already deleted keeps its data and is not
deleted again.

A permanent merge checks, once the target is locked, that it is another
existing, non-deleted cave. Otherwise nothing is written and the request is
refused (400): a target deleted while the merge waited, or already deleted,
never receives the data, and the merge never falls back to a detach.

A permanent merge or delete reads the cave and the entrances, descriptions and
documents it hands over again once the cave is locked, rather than trusting the
caller's copy. When two permanent merges of one cave overlap, the second one
finds the cave gone and writes nothing (`DELETE /caves/{id}` answers 404): it
cannot move the entrances the first one merged away from the scientific data
that went with them.

## Imports

The JSON profile of `POST /observations/import` accepts three location modes.

| Intent                   | Location fields only                                             |
| ------------------------ | ---------------------------------------------------------------- |
| Record on a cave         | `{"caveId":42}`                                                  |
| Select an existing point | `{"pointId":123}`                                                |
| Create a point           | `{"newPoint":{"label":"Siphon","underground":true,"caveId":42}}` |

An ID selects the active point even after a rename or when labels coincide.
A non-null root `caveId` must match. Standalone and unclassified points remain
usable. The import locks the effective cave before reading the point under a
shared lock. A move or deletion during processing aborts the transaction.
The observation takes a snapshot of the stored point. The dataset document
links to the same selected or newly created point as the observation. Both
also link to the cave, if any. A cave-only import leaves both point links empty.

`newPoint` follows [the point creation rules](point-svg-positions.md#underground-and-geographic-location).
Put its cave inside the object. Omit root IDs. The new point commits with
the observation. Geocoding starts only after commit. Replaying a creation
request creates another point. For repeat measurements replace `newPoint`
with the returned `pointId`. The archived profile retains the original
instructions and the result in `metadata`.

### Migrating saved profiles

Coordinate the client and API rollout. Earlier servers ignore `pointId` and
`newPoint`. A non-blank root `pointLabel` without either field fails validation,
even with a cave. Select an existing ID or move the creation fields into
`newPoint` with an explicit classification. The API ignores stale root labels
and coordinates alongside either `pointId` or `newPoint`. Omit `pointId` unless
reusing a point and omit `newPoint` unless creating one. The API rejects an
explicit `null` for either field to prevent a lost selection from silently
becoming a cave-only import.

## Deployment

Production migrations are applied by hand. Apply
`sql/9_38_2026_11_07_observation_detached.sql` **before** deploying the API
that detaches observations: the previous API never writes such a row, so the
migration is safe ahead of the code, whereas the code without the migration
fails (and rolls back) on a permanent delete of a cave holding an observation
without a point.
