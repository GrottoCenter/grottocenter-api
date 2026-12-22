/**
 * TFile.js
 *
 * @description :: tFile model
 * @docs        :: http://sailsjs.org/#!documentation/models
 */

module.exports = {
  tableName: 't_file',

  primaryKey: 'id',

  attributes: {
    id: {
      type: 'number',
      autoIncrement: true,
      columnName: 'id',
      unique: true,
    },

    dateInscription: {
      type: 'ref',
      allowNull: false,
      columnName: 'date_inscription',
      columnType: 'timestamp',
    },

    dateReviewed: {
      type: 'ref',
      columnName: 'date_reviewed',
      columnType: 'timestamp',
    },

    fileName: {
      type: 'string',
      allowNull: false,
      maxLength: 200,
      columnName: 'filename',
    },

    path: {
      type: 'string',
      allowNull: true,
      columnName: 'path',
      maxLength: 1000,
    },

    fileFormat: {
      allowNull: false,
      columnName: 'id_file_format',
      model: 'TFileFormat',
    },

    isValidated: {
      type: 'boolean',
      columnName: 'is_validated',
      allowNull: false,
    },

    document: {
      allowNull: false,
      columnName: 'id_document',
      model: 'TDocument',
    },

    modelPreviewPath: {
      type: 'string',
      allowNull: true,
      columnName: 'model_preview_path',
      maxLength: 1000,
    },

    thumbnailSmall: {
      type: 'string',
      allowNull: true,
      columnName: 'thumbnail_small',
      maxLength: 1000,
    },

    thumbnailMedium: {
      type: 'string',
      allowNull: true,
      columnName: 'thumbnail_medium',
      maxLength: 1000,
    },

    thumbnailLarge: {
      type: 'string',
      allowNull: true,
      columnName: 'thumbnail_large',
      maxLength: 1000,
    },

    // PDF position = printed page number + offset, for a PDF file.
    // Null: no configured offset (#1936).
    pdfPageOffset: {
      type: 'number',
      allowNull: true,
      columnName: 'pdf_page_offset',
      columnType: 'integer',
    },

    // Open the file in the 360-degree viewer (#2007): a complete
    // equirectangular sphere, detected on upload or set by a contributor.
    isPanorama: {
      type: 'boolean',
      defaultsTo: false,
      columnName: 'is_panorama',
    },
  },
};
