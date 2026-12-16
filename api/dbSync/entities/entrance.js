const exportUtils = require('../utils');
const {
  NON_INDEXED_BOOLEAN_FIELDS,
  computeDateLastModif,
} = require('../../../config/constants/entrance');
const { getQualityData } = require('../../utils/computeEntranceDataQuality');
const { computeCommentsRating } = require('../../utils/commentsRating');

const query = `
    SELECT
      e.id,
      e.date_inscription AS "dateInscription",
      e.date_reviewed AS "dateReviewed",
      e.id_author AS "authorId",
      a.nickname AS author,
      e.id_reviewer AS "reviewerId",
      r.nickname AS reviewer,
      n.name AS name,
      n.id_language AS language,
      e.iso_3166_2 AS iso3166,
      CONCAT (e.id_country, ' - ', c.native_name) AS country,
      e.region,
      e.county,
      e.city,
      e.latitude::float8 AS latitude,
      e.longitude::float8 AS longitude,
      e.altitude,
      e.precision,
      e.is_sensitive AS "isSensitive",
      e.has_bat AS "hasBat",
      e.danger_flooding AS "dangerFlooding",
      e.danger_co2 AS "dangerCo2",
      e.danger_rockfall AS "dangerRockfall",
      e.danger_pollution AS "dangerPollution",
      e.need_clean_gear AS "needCleanGear",
      e.need_stay_on_trail AS "needStayOnTrail",
      e.has_rules AS "hasRules",
      e.is_touristic AS "isTouristic",
      e.year_discovery AS "discoveryYear",
      e.id_geology AS geology,
      e.id_cave AS "caveId"
    FROM t_entrance AS e
    LEFT JOIN t_name n ON n.id_entrance = e.id AND n.is_main = true
    LEFT JOIN t_country c ON c.iso = e.id_country
    LEFT JOIN t_caver a ON a.id = e.id_author
    LEFT JOIN t_caver r ON r.id = e.id_reviewer
    WHERE e.is_deleted = false AND e.id ${exportUtils.ID_FILTER_PLACEHOLDER}
    GROUP BY e.id, n.name, n.id_language, c.native_name, r.nickname, a.nickname
    ORDER BY e.id ASC
    ${exportUtils.PAGGING_PLACEHOLDER}
  `;

async function* processRows(source) {
  for await (const rows of source) {
    const joins = [
      {
        table: 't_cave c',
        foreignField: 'c.id',
        rows,
        rowsKey: 'caveId',
        localField: 'cave',
        fields: [
          'n.name',
          'lc.depth',
          'lc.length',
          'lc.temperature',
          'lc.is_diving AS "isDiving"',
          'lc.id AS "liveId"',
          '(SELECT COUNT(e.id)::int FROM t_entrance e WHERE e.id_cave = lc.id AND e.is_deleted = false) AS "nbEntrances"',
        ],
        join: [
          exportUtils.liveRowJoin('t_cave', 'c', 'lc'),
          exportUtils.caveNameJoin('lc'),
        ],
        // c.id matches the entrance; the embed is the live cave it stands for
        transform: ({ id: _, liveId, ...e }) => ({ ...e, id: liveId }),
        where: [],
      },
      {
        table: 't_comment c',
        foreignField: 'id_entrance',
        rows,
        localField: 'comments',
        fields: ['aestheticism', 'caving', 'approach'],
        join: [],
      },
      {
        table: 'v_data_quality_compute_entrance vq',
        foreignField: 'vq.id_entrance',
        rows,
        localField: 'qualityData',
        fields: [
          'vq.id_massif',
          'general_latest_date_of_update',
          'general_nb_contributions',
          'location_latest_date_of_update',
          'location_nb_contributions',
          'description_latest_date_of_update',
          'description_nb_contributions',
          'document_latest_date_of_update',
          'document_nb_contributions',
          'rigging_latest_date_of_update',
          'rigging_nb_contributions',
          'history_latest_date_of_update',
          'history_nb_contributions',
          'comment_latest_date_of_update',
          'comment_nb_contributions',
        ],
        where: [],
        transform: (e) => e,
      },
    ];

    await Promise.all(joins.map((e) => exportUtils.joinMany(e)));

    // Spatial join: find massifs containing each entrance.
    // Had to require in the function to avoid a circular dependency: SearchService
    // requires this module at load time to read its search schema.
    // eslint-disable-next-line global-require
    const MassifService = require('../../services/MassifService');
    const massifsByEntrance = await MassifService.findMassifsByEntranceIds(
      rows.map((r) => r.id)
    );

    for (const row of rows) {
      if (row.geology) row.geology = row.geology.trim();

      if (row.isSensitive) {
        row.latitude = null;
        row.longitude = null;
      }

      row.cave = row.cave?.[0] ?? null;

      row.dataQuality = row.qualityData?.length
        ? getQualityData(
            row.qualityData.sort((a, b) => a.id_massif - b.id_massif)[0]
          )
        : 0;
      delete row.qualityData;

      row.massifs = massifsByEntrance[row.id] ?? [];

      yield row;
    }
  }
}

/* eslint-disable no-param-reassign */
function importFormater(d) {
  d.id = `${d.id}`;
  d.numericId = parseInt(d.id, 10);
  d.dateInscription = new Date(d.dateInscription).getTime();
  if (d.dateReviewed) d.dateReviewed = new Date(d.dateReviewed).getTime();
  d.dateLastModif = computeDateLastModif(d.dateInscription, d.dateReviewed);
  if (d.latitude) d.latitude = parseFloat(d.latitude);
  if (d.longitude) d.longitude = parseFloat(d.longitude);

  const comments = d.comments ?? [];
  d.commentsRating = computeCommentsRating(comments);
  delete d.comments;

  // Strip non-indexed boolean characteristics so they don't leak into search
  const clean = { ...d };
  NON_INDEXED_BOOLEAN_FIELDS.forEach((f) => delete clean[f]);
  return clean;
}
/* eslint-enable no-param-reassign */

// Sub-entities only the file export carries; the search index stays slim.
function exportJoins(rows) {
  const subEntity = (table, alias, localField, fields) => ({
    table: `${table} ${alias}`,
    foreignField: `${alias}.id_entrance`,
    rows,
    localField,
    fields: [
      ...fields,
      `${alias}.id_language AS language`,
      ...exportUtils.dateAndAuthorFields(alias),
    ],
    join: exportUtils.dateAndAuthorJoins(alias),
    where: [`${alias}.is_deleted = false`],
  });
  return [
    subEntity('t_location', 'l', 'locations', ['l.title', 'l.body']),
    subEntity('t_description', 'd', 'descriptions', ['d.title', 'd.body']),
    subEntity('t_rigging', 'rg', 'riggings', [
      'rg.title',
      'rg.obstacles',
      'rg.ropes',
      'rg.anchors',
      'rg.observations',
    ]),
    subEntity('t_history', 'h', 'histories', ['h.body']),
    // The search join already fills `comments` with the ratings only
    subEntity('t_comment', 'cm', 'exportComments', [
      'cm.title',
      'cm.body',
      'cm.aestheticism',
      'cm.caving',
      'cm.approach',
      'cm.e_t_trail',
      'cm.e_t_underground',
    ]),
    {
      table: 'j_document_entrance j',
      foreignField: 'j.id_entrance',
      rows,
      localField: 'documents',
      fields: ['j.id_document AS id'],
      join: ['INNER JOIN t_document doc ON doc.id = j.id_document'],
      where: ['doc.is_deleted = false', 'doc.is_validated = true'],
      transform: (e) => e.id,
    },
  ];
}

function exportTransform(row) {
  const { exportComments, ...rest } = row;
  return {
    ...rest,
    comments: exportComments,
    // A location reveals where a sensitive entrance is
    locations: row.isSensitive ? [] : row.locations,
  };
}

module.exports = {
  name: 'entrances',
  sourceTable: 't_entrance',
  shouldExportToFile: true,
  query,
  processRows,
  export: { joins: exportJoins, transform: exportTransform },
  search: {
    importFormater,
    schema: {
      name: 'entrances',
      enable_nested_fields: true,
      fields: [
        { name: 'id', type: 'string' },
        { name: 'numericId', type: 'int32', sort: true },
        { name: 'dateInscription', type: 'int64' },
        { name: 'dateReviewed', type: 'int64', optional: true },
        { name: 'dateLastModif', type: 'int64', sort: true, optional: true },
        { name: 'authorId', type: 'int32' },
        { name: 'author', type: 'string' },
        { name: 'reviewer', type: 'string', optional: true },
        { name: 'name', type: 'string', sort: true },
        { name: 'language', type: 'string', facet: true, sort: true },
        { name: 'isSensitive', type: 'bool' },
        { name: 'isTouristic', type: 'bool', optional: true },
        { name: 'dangerPollution', type: 'bool', optional: true },
        { name: 'discoveryYear', type: 'int32', optional: true },
        {
          name: 'geology',
          type: 'string',
          facet: true,
          optional: true,
          sort: true,
        },
        { name: 'altitude', type: 'float', optional: true, sort: true },
        { name: 'precision', type: 'int32', optional: true, sort: true },
        { name: 'latitude', type: 'float', optional: true },
        { name: 'longitude', type: 'float', optional: true },
        {
          name: 'country',
          type: 'string',
          facet: true,
          optional: true,
          sort: true,
        },
        {
          name: 'region',
          type: 'string',
          facet: true,
          optional: true,
          sort: true,
        },
        {
          name: 'county',
          type: 'string',
          facet: true,
          optional: true,
          sort: true,
        },
        {
          name: 'city',
          type: 'string',
          facet: true,
          optional: true,
          sort: true,
        },
        {
          name: 'iso3166',
          type: 'string',
          facet: true,
          optional: true,
          sort: true,
        },
        { name: 'cave.name', type: 'string', optional: true, sort: true },
        { name: 'cave.depth', type: 'int32', optional: true, sort: true },
        { name: 'cave.length', type: 'int32', optional: true, sort: true },
        { name: 'cave.temperature', type: 'float', optional: true, sort: true },
        { name: 'cave.isDiving', type: 'bool', optional: true, sort: true },
        { name: 'cave.nbEntrances', type: 'int32', optional: true },
        {
          name: 'commentsRating.aestheticism',
          type: 'float',
          optional: true,
          sort: true,
        },
        {
          name: 'commentsRating.caving',
          type: 'float',
          optional: true,
          sort: true,
        },
        {
          name: 'commentsRating.approach',
          type: 'float',
          optional: true,
          sort: true,
        },
        { name: 'dataQuality', type: 'int32', optional: true, sort: true },
        { name: 'massifs', type: 'object[]', optional: true },
        { name: 'massifs.id', type: 'int32[]', optional: true, facet: true },
        {
          name: 'massifs.name',
          type: 'string[]',
          facet: true,
          optional: true,
        },
        { name: 'massifs.language', type: 'string[]', optional: true },
        { name: 'massifs.isDeleted', type: 'bool[]', optional: true },
      ],
      default_sorting_field: 'dateInscription',
    },
    query: {
      collection: 'entrances',
      query_by: 'name,cave.name',
    },
  },
};
