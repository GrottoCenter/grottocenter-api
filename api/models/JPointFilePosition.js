module.exports = {
  tableName: 'j_point_file_position',

  primaryKey: 'id',

  attributes: {
    id: {
      type: 'number',
      autoIncrement: true,
      columnName: 'id',
    },

    point: {
      columnName: 'id_point',
      model: 'TPoint',
      required: true,
    },

    file: {
      columnName: 'id_file',
      model: 'TFile',
      required: true,
    },

    pageNumber: {
      type: 'number',
      columnName: 'page_number',
      columnType: 'integer',
      defaultsTo: 1,
    },
    u: {
      type: 'number',
      required: true,
      columnName: 'u',
      columnType: 'double precision',
    },

    v: {
      type: 'number',
      required: true,
      columnName: 'v',
      columnType: 'double precision',
    },

    dateInscription: {
      type: 'ref',
      columnName: 'date_inscription',
      columnType: 'timestamp',
    },

    dateReviewed: {
      type: 'ref',
      columnName: 'date_reviewed',
      columnType: 'timestamp',
    },
  },
};
