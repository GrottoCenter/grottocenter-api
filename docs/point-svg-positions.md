# Point positions on SVG documents

A point (`t_point`) can be drawn on several SVG documents at once, for instance
a plan and a section of the same cave. Each position is a row of
`j_point_document_position`: `(id_point, id_document, x, y)`, unique per point
and document.

| Endpoint                                     | Purpose                                     |
| -------------------------------------------- | ------------------------------------------- |
| `PUT /api/v1/points/:id/positions/:docId`    | Create or replace one position (idempotent) |
| `DELETE /api/v1/points/:id/positions/:docId` | Remove that position only                   |
| `GET /api/v1/points/:id/positions`           | List a point's positions (`page`, `size`)   |
| `GET /api/v1/documents/:id/points`           | The markers to draw on one document         |

`GET /api/v1/points/:id` returns the first 20 positions and `positionCount`.
Each position carries a `document` summary (type, title, validated files),
loaded for the whole page at once, so a client can list and open the plans
without a request per position.

Positions are separate from the documents **attached** to a point
(`t_document.id_point`, `PUT /api/v1/points/:id/documents/:docId`): a photo can
document a point without the point being drawn on it.

## The reference frame is fixed per document

`x` and `y` are stored against the **document**, not against one of its files.
They are in the user units of the document's SVG `viewBox`: the frontend uses
them directly as `cx`/`cy`. The backend stores no width, height or transform.

For the stored positions to stay valid, the reference frame of a document never
changes:

- A replacement SVG (a new file validated in place of the old one) keeps the
  same origin, units and orientation, and the same correspondence between
  coordinates and the locations they represent.
- Every SVG file used for positioning within one document shares that frame.
- An unchanged `viewBox` is not enough: redrawing the survey at another scale,
  shifting it, or flipping an axis inside the same `viewBox` moves every point.

A survey redrawn in a different frame is a new document; its points are
positioned on it afresh. There is no reference-file field and no restriction on
replacing a document's SVG: the invariant is a contract on the content of the
files.

When a document is permanently deleted or merged into another one, its
positions are removed: their coordinates mean nothing in another document's
frame. Soft-deleting a document hides its positions without removing them.

## Underground and geographic location

`t_point.is_underground` is `true` underground, `false` at the surface, and
`NULL` for points created before the flag existed. Those are not classified
from their cave or their coordinates: they stay `null` until a user sets the
flag through `PATCH /api/v1/points/:id`, and cannot be set back to `null`. A new
point must state it. Both `POST /points` and `newPoint` in observation
imports require a valid cave for an underground point. A PATCH that sets
the classification or cave must also leave an underground point associated.
Other edits remain possible after a cave deletion detaches a point.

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
| `caveId`                               | The cave of the point, until #1978 replaces it                          |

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
a geometry, so SVG-only points never appear. Neither truncates its result;
`/geoloc/points` refuses a viewport over 35 000 km² (`BBOX_AREA_EXCEEDED`)
instead. Both are `Cache-Control: public, max-age=60`; filters are query
parameters, so each combination is its own cache entry. There is no snapshot
as for entrances: measure the transfer size and the client memory on
representative devices before adding one, or server-side aggregates.

Association summaries (`entrance` / `network`) wait for #1978; `caveId` is not
part of the map payloads.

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
