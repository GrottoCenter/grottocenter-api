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

A detached point has no stored cave. Public point responses return
`association: null` for both detached points and points whose target cannot
be displayed. Use `canAssociate` on authenticated point responses
to distinguish free points. Search without association filters to find them.
Use `PATCH /points/{id}` with `entranceId` or `networkId` to reassociate them.
A drawing position outside the current scope is hidden and can reappear when
its point becomes eligible again.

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

Send `POST /api/v1/observations/import` as authenticated `multipart/form-data`
with `file` and `profile` (a JSON string). Merge one of the following fragments
into the profile alongside `timezone`, `columnMappings`, `authorIds`, `licenseId`
and the existing parsing options.

| Intent                                  | Location fields only                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| Record directly on an entrance          | `{"entranceId":101}`                                                            |
| Record directly on a network            | `{"networkId":42}`                                                              |
| Reuse a point                           | `{"pointId":123}`                                                               |
| Reuse a point and check the association | `{"pointId":123,"networkId":42}` or `{"pointId":123,"entranceId":101}`          |
| Create an underground point             | `{"newPoint":{"label":"Siphon","underground":true,"networkId":42}}`             |
| Create a surface point                  | `{"newPoint":{"label":"Gauge","underground":false,"latitude":0,"longitude":0}}` |

Use `entranceId` for the only active entrance of a cave and `networkId` for a
network of two or more active entrances. Both are positive integers. The ID
ranges overlap. Convert the `association` returned on a point using its `type`
and `id`. Never send the object or both IDs. Omit unused fields, including
when `association` is null.

A `pointId` selects an existing active point even after a rename. Supplying
an optional association checks that it matches and never reassigns the point.
Standalone and unclassified points remain usable. The observation takes a
snapshot of the stored point. The dataset document and observation link to
the same point and cave, when present. A change to the selected association
during parsing aborts the transaction.

With `newPoint`, omit all three root IDs. Either association is allowed inside
`newPoint`. Underground points require one and may omit both coordinates.
Surface points require both coordinates and may omit the association.
An optional `description` contains Markdown. Geocoding starts after commit.
Replace `newPoint` with the returned `pointId` for repeat measurements.
Replaying a creation request creates another point. Without a point, the
result has `pointId: null`. The archive keeps the original instructions
and the resolved internal cave ID in `metadata.caveId` for traceability.

Invalid combinations and obsolete fields produce HTTP 400 with
`code: "IMPORT_VALIDATION_ERROR"`. Unknown, ineligible or mismatched targets
produce HTTP 400 with `code: "IMPORT_REFERENCE_ERROR"`. Display the messages
in `metadata.details[].message`.

### Migrating saved profiles

The API rejects `caveId` and `newPoint.caveId` even when null. Remove those
keys before reusing a saved profile. For an existing point, `pointId` alone
suffices. Otherwise resolve the current public target or ask the user to
select one. A cave with one entrance needs the entrance's own ID. Renaming
`caveId` to `entranceId` can select an unrelated location.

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
