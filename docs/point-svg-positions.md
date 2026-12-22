# Points on survey files

## Entrances and networks

Point details, lists and document summaries expose one `association`.

```json
{
  "association": { "type": "entrance", "id": 101, "name": "Gouffre A" }
}
```

A single displayable entrance gives `type: "entrance"` and its entrance id.
Two or more give `type: "network"` and the network id. Use the pair `(type, id)`
as the key because the two id ranges overlap. The name can be null.
When the point is detached or no target can be shown, `association` is null.
The presentation follows the current entrances without rewriting `t_point.id_cave`.

POST and PATCH accept `entranceId` or `networkId`. On PATCH, omit both to keep
the association or send an explicit null to clear it. A member entrance is
represented by its network. A point may be detached even when underground.
When attaching a free point from Science, use the authenticated `canAssociate`
flag and send `onlyIfDetached: true` with the target on PATCH. A concurrent
attachment returns 409. A null `association` alone does not prove the point is free.
[Observation imports](scientific-data-lifecycle.md#imports) use the same two IDs.
Omit unused IDs in an import. A new underground point requires a target there.

## Drawings

Each row in `j_point_file_position` locates a point on one file and page.
A plan and section in the same document can both show the same point.
The point, its observations and attached reports (`t_document.id_point`) are shared.
A report can reference at most one point. Removing a position leaves these links intact.

| Endpoint under `/api/v1`                                 | Use                                                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /files/:fileId/points?pageNumber=1`                 | Eligible entrances and networks and visible markers, even on an empty drawing                        |
| `POST /points`                                           | Optional `initialPosition` with fileId, pageNumber, u and v, saved in the point creation transaction |
| `PUT /points/:id/file-positions/:fileId`                 | Idempotent placement or move with pageNumber, u and v                                                |
| `DELETE /points/:id/file-positions/:fileId?pageNumber=1` | Remove just this position                                                                            |
| `GET /points/:id/positions`                              | Page through visible positions ordered by document, file and page                                    |
| `GET /points/:id`                                        | First 20 positions and total positionCount                                                           |

Only page 1 is supported and is the default. Use finite normalized coordinates
from 0 to 1, measured right and down from the top left of the complete oriented
image, including SVG viewport margins. A change of zoom has no effect.
A crop, rotation or redraw may require manual repositioning.

Use validated SVG, JPEG and PNG files on published Topographic Drawing documents.
Panoramas are excluded. Resolve the file scope through the direct cave and the
caves of the linked entrances. `GET /files/:fileId/points` returns the eligible
targets in `associations` even on an empty drawing. Every visible marker carries
its own `association` with the same type, id and name as one of those targets. Placement
requires a live underground point associated with one of those targets. For
initial placement, send the target explicitly. No coordinates are inferred.

An incompatible association, reclassification or temporary deletion hides the
affected markers and excludes them from public counts. Their rows are retained
for restoration. An authenticated user can remove a stored position by its
point and file IDs even when it is hidden. A document merge transfers annotated
files and their positions into a Topographic Drawing. A different target type
returns 409 while the transferred files have positions. To confirm that the
merge should discard those positions, including hidden ones, an administrator
can retry with `positionStrategy=remove`. Permanent file deletion removes
its positions.

## Review and replacement

During `modificationPending` the published file and its current links remain
active. Only accepted uploads can receive markers. On multipart PUT, list the
old file in `deletedFiles` and pair its id with the new binary using
`newFilesMetadata[i][replacesFileId]`. Send `newFilesMetadata[i][positionStrategy]`
as `preserve` for a compatible drawing or `remove` to discard its positions.
For deletion alone, send `deletedFiles[i][positionStrategy]=remove`.
A rename keeps the file identity.

Approval locks and rechecks the proposal and files. Decisions cover all stored
positions, including hidden ones and late edits. If a decision is missing,
review fails for this document and the proposal remains pending for correction.
Look for `POSITION_STRATEGY_REQUIRED` and `metadata.fileId` in a submission
error (400) or in the affected result of batch review (207). The server
does not list hidden points. Rejection discards only the proposed uploads.
Use `PUT /documents/validate` for modifications and inspect each result on 207.
Rejection keeps the last published drawing. Storage cleanup follows commit.

## Deployment

Apply `sql/9_58_2026_12_22_point_file_positions.sql` manually before the API
deploy. Coordinate the breaking points contract with the web client. After
stopping legacy writes, check `SELECT count(*) FROM j_point_document_position`.
Resolve any unexpected rows before cutover. Their document coordinates cannot
identify a unique file. Retain the old table through deployment and remove it
in a separate migration once all old code and references are gone.

## Underground and geographic location

`t_point.is_underground` is `true` underground, `false` at the surface, and
`NULL` for points created before the flag existed. Those are not classified
from their cave or their coordinates: they stay `null` until a user sets the
flag through `PATCH /api/v1/points/:id`, and cannot be set back to `null`. A new
point must state it. An initial drawing placement requires an explicit association.
The import of a new underground point still requires a valid cave.

`latitude` and `longitude` are a complete pair or both `null`, finite and within
±90 / ±180, and required for a surface point. `PATCH` validates the point that
results from the stored values and the fields sent.

`t_point.point_geom` is derived from `latitude` and `longitude` by the
`set_point_point_geom` trigger on every insert and update, as for entrances:
`NULL` when the pair is `NULL`. The API never writes it.

### Classification rollout

`is_underground` stays nullable until every point is classified; no
`NOT NULL` is enforced before that, and no backfill infers the flag. The steps:

1. Now: a new point must state `underground`, and `PATCH` cannot set it back to
   `null`, so the number of unclassified points can only go down.
   `GET /api/v1/points?underground=null` lists them for the people who know
   them.
2. Exit condition: `SELECT count(*) FROM t_point WHERE is_underground IS NULL`
   returns 0, soft-deleted points included (a restored point must not bring a
   `null` back).
3. Then a migration adds `NOT NULL` (with the `CHECK ... NOT VALID` /
   `VALIDATE` sequence of `AGENTS.md`), and the API stops accepting and
   returning `null`: `underground=null` filters and `null` in the responses
   are removed in the same release.

## Lifecycle

| Operation                                                        | Who                        | Effect                                                      |
| ---------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------- |
| `DELETE /points/:id`                                             | Moderator or Administrator | `is_deleted = true`; everything linked to the point is kept |
| `POST /points/:id/restore`                                       | Moderator or Administrator | `is_deleted = false`; 404 when the point is not deleted     |
| `DELETE /points/:id?isPermanent=true`                            | Administrator              | One transaction, see below                                  |
| `GET /points/:id`, `/positions`, `/documents` of a deleted point | Moderator or Administrator | Returned with `isDeleted: true`; 404 for anyone else        |

`isPermanent` is read with `readBoolParam`: `false`, `0` and no value are a
soft delete, any other value is a 400 before anything is written.

A permanent delete never deletes scientific or historical records: while an
observation (soft-deleted or not), a rigging or a history references the
point, it answers 409 `E_POINT_HAS_DEPENDENCIES` with their ids and writes
nothing. Otherwise, in one transaction: the positions are removed, the attached
documents are detached (`id_point = NULL`), the names (and any `t_description`
row that still references the point) are removed with their notifications, and
the point is deleted. Their `h_` history rows are kept, as for a cave
(`sql/9_51_2026_12_07_point_administrative_area.sql` drops the history foreign
keys to `t_point` for that).

Lists (`GET /points`) and the map endpoints never return a deleted point.

## Search

`GET /api/v1/points` combines (AND) every filter given, before the pagination;
`total` counts the filtered collection and the order is by id:

| Parameter                              | Meaning                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------- |
| `query`                                | Part of the label, case- and accent-insensitive                         |
| `underground`                          | `true`/`1`, `false`/`0`, or `null` for unclassified; omitted: no filter |
| `sw_lat`, `sw_lng`, `ne_lat`, `ne_lng` | All four or none: the points whose coordinates are inside               |
| `country`                              | ISO 3166-1 alpha-2 code                                                 |
| `region`, `county`, `city`             | Names as returned in the rows, case-insensitive                         |
| `entranceId` or `networkId`            | One eligible target, mutually exclusive                                 |

Each row carries `dateInscription` (creation), `dateReviewed` (last change,
`null` if never changed) and the administrative area, so a results table needs
no request per point.

### Administrative area

`t_point.id_country`, `region`, `county`, `city` and `iso_3166_2` hold the
administrative area of the point, with the same meaning as on `t_entrance`.
They are resolved from the point's **own** coordinates by the reverse-geocoding
enrichment queue (`EnrichmentQueueService.processPoint`, Nominatim). Points
ask Nominatim for village-level detail (`zoom=13`), so that the municipality of
a rural cave or spring is found; entrances and organizations keep the
city-level default (`zoom=10`):

| Field     | Nominatim address field                     | France      | Switzerland             | Spain     |
| --------- | ------------------------------------------- | ----------- | ----------------------- | --------- |
| `country` | `country_code`, if known to `t_country`     | FR          | CH                      | ES        |
| `region`  | `state`, else `region`                      | région      | canton                  | comunidad |
| `county`  | `county`, else `state_district`             | département | district (often absent) | provincia |
| `city`    | `village`, `city`, `town` or `municipality` | commune     | commune                 | municipio |

A level the local hierarchy or the data does not provide is `null`. The API
returns `country` (code) and `countryName` (`t_country.native_name`); `region`,
`county` and `city` are names, used both as display labels and as filter
values, as for entrances. `iso3166` is the most precise ISO 3166-2 code known.

- Creating a point with coordinates, or changing them, enqueues the job after
  the commit. Changing them also clears the area in the same write, so a list
  never shows the area of a former location. The job writes only if the
  coordinates are still the ones it geocoded.
- Any other update of a point that has coordinates but no area, and the
  restoration of such a point, enqueue the job too: the job of a point deleted
  before it ran skipped it.
- The points that existed before the area (and any other point with
  coordinates and no area) are requested by
  `node scripts/backfill-point-administrative-area.js` (`--dry-run` counts
  them, `--limit N` takes the first N by id). It is idempotent: a resolved
  point is not selected again, and a point with a job queued gets no second
  one. The enrichment queue has pg-boss's `standard` policy, under which a
  `singletonKey` alone does not deduplicate a `send()`, so
  `EnrichmentQueueService.enqueue()` uses `upsert()`: a job of the entity
  still waiting is updated in place (payload, priority), atomically, and a
  job already running does not count, so a point moved during its geocode
  gets a follow-up job. A user edit thus moves a waiting backfill job to the
  normal priority. It only fills the queue: the API's single worker takes the jobs one at
  a time, after those of user edits (lower pg-boss priority), so Nominatim's
  usage policy is respected. Run it after the migration and the deployment,
  where the production environment variables are set, like
  `scripts/bot-surface-run.js`.
- Removing the coordinates clears the area. A point without coordinates never
  has one: cave or entrance coordinates are never substituted, so any
  administrative filter or bounds exclude it.
- An inconsistent selection (a region of another country) matches nothing; it
  is not an error.

## Map

| Route                                  | Returns                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `GET /api/v1/geoloc/pointsCoordinates` | `[longitude, latitude, underground]` per point, for clustering             |
| `GET /api/v1/geoloc/points`            | `[{ id, label, latitude, longitude, underground, city, region, country }]` |

Both take the four bounds and the optional `underground` filter, and share
the same SQL predicate (`PointService.mapConditions`): non-deleted points with
a geometry, so Drawing-only points never appear. Neither truncates its result;
`/geoloc/points` refuses a viewport over 35 000 km² (`BBOX_AREA_EXCEEDED`)
instead. Both are `Cache-Control: public, max-age=60`; filters are query
parameters, so each combination is its own cache entry. There is no snapshot
as for entrances: measure the transfer size and the client memory on
representative devices before adding one, or server-side aggregates.

Map payloads omit association summaries. Use the point detail endpoint for those.

## Description, names and observations

A point has one optional free-text `description`, without a title, stored in
`t_point.description` (`sql/9_53_2026_12_15_point_description.sql`). It is
set with `POST /points` and changed with `PATCH /points/:id`, like the label:
it is trimmed, a blank value or `null` clears it, and it holds at most 10 000
characters. Points do not take `t_description` rows: `POST /api/v1/descriptions`
does not accept a point. `GET /points/:id` returns the `description`, the
names, and the 20 latest observations (`id`, `observationDate`, `observationTypeCode`,
`dateInscription`) with `observationCount`. `GET /points/:id/documents` pages
the attached documents.
