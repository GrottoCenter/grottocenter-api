const CommonService = require('./CommonService');
const DescriptionService = require('./DescriptionService');
const FileService = require('./FileService');
const NameService = require('./NameService');
const NotificationService = require('./NotificationService');
const RecentChangeService = require('./RecentChangeService');
const {
  valIfTruthyOrNull,
  distantFileDownload,
} = require('../utils/csvHelper');
const {
  DOCUMENT_M2M_COLLECTIONS,
  TYPES_ALLOWING_PARENT,
  TYPES_REQUIRING_PARENT,
} = require('../../config/constants/document');
const isValidId = require('../utils/isValidId');
const {
  needsHistoryFallback,
  resolveDocumentValidationStatus,
  resolveSnapshotValidationStatus,
  wasValidatedFromRow,
} = require('../utils/documentValidationStatus');
const { resolveCaveDisplayTarget } = require('../utils/caveDisplayTarget');
const parsePdfPageOffset = require('../utils/parsePdfPageOffset');
const panorama = require('../utils/panorama');
const { validateStringLengths } = require('../utils/stringLengthValidation');

// Normalize a collection value to a plain ID (handles both raw IDs and objects).
const normalizeToId = (item) =>
  item != null && typeof item === 'object' ? (item.id ?? item) : item;

// Normalize an m2m member to the string form used to compare it with a primary
// key read back from the database.
//
// The trim is load-bearing. Several target primary keys are blank-padded
// character types in production: t_subject.code is bpchar(8), t_language.id
// bpchar(3) and t_country.iso bpchar(2) (see sql/0_tables.sql). node-postgres
// returns bpchar values padded to their full width, so a modifiedDocJson
// snapshot stores subject code '2' as the 8-character string '2       '.
// PostgreSQL's bpchar operators ignore trailing blanks, but a `bpchar = text`
// comparison casts the *column* to text — stripping its padding while leaving
// the padding on the parameter — so the two never match. Comparing trimmed
// strings on both sides is padding-proof regardless of the column type.
const normalizeMemberKey = (member) => String(member).trim();

// Resolve the Waterline model backing one of the DOCUMENT_M2M_COLLECTIONS
// fields, e.g. 'authors' -> TCaver. Derived from the TDocument definition rather
// than a second hardcoded map so the two cannot drift apart.
const getCollectionTargetModel = (field) => {
  const target = TDocument.attributes[field]?.collection;
  return target ? sails.models[String(target).toLowerCase()] : undefined;
};

const PDF_MIME_TYPE = 'application/pdf';

// t_identifier_type.id is a blank-padded bpchar(5).
const trimToNull = (value) =>
  value == null ? null : String(value).trim() || null;

const invalidOffsetMessage = (field) =>
  `${field} must be an integer between -${parsePdfPageOffset.MAX} and ${parsePdfPageOffset.MAX}, or empty to clear it.`;

// Structured 400 bodies of the panorama checks (#2007), built by
// toBadRequestBody() once the request is known.
const invalidPanoramaFlag = (field, value) => ({
  error: `${field} must be a boolean (true or false).`,
  code: 'E_INVALID_PANORAMA_FLAG',
  metadata: { field, value },
});

const incompatiblePanorama = (field, fileName, reason) => ({
  error: `${field}: "${fileName}" cannot be displayed as a panorama: ${panorama.REASON_MESSAGES[reason]}.`,
  code: 'E_INCOMPATIBLE_PANORAMA',
  metadata: { field, fileName, reason },
});

// A multipart body turns `files[0][id]` into an array, but a JSON client may
// send an object keyed by index: accept both, keeping the indexes.
const toIndexedEntries = (value) => {
  // Array.from visits the holes of a sparse multipart list, which map skips.
  if (Array.isArray(value))
    return Array.from(value, (entry, index) => [index, entry]);
  if (value !== null && typeof value === 'object')
    return Object.entries(value).map(([key, entry]) => [
      /^\d+$/.test(key) ? Number(key) : NaN,
      entry,
    ]);
  return null;
};

// Multipart bodies carry ids as strings.
const parseFileId = (id) => {
  const n = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
  return isValidId(n) ? n : null;
};

// Extensions of the file formats whose MIME type is PDF, lowercased and
// trimmed: in production t_file_format.extension is a bpchar(12), so 'pdf'
// comes back padded as 'pdf         '.
const findPdfExtensions = async () => {
  const formats = await TFileFormat.find().select(['extension', 'mimeType']);
  return new Set(
    formats
      .filter((format) => format.mimeType?.trim() === PDF_MIME_TYPE)
      .map((format) => format.extension?.trim().toLowerCase())
      .filter(Boolean)
  );
};

const isPdfFileName = (fileName, pdfExtensions) => {
  const lastDot = fileName?.lastIndexOf('.') ?? -1;
  if (lastDot <= 0) return false;
  return pdfExtensions.has(fileName.slice(lastDot + 1).toLowerCase());
};

// Authorship is a many-to-many relation, which Waterline's count() cannot
// filter on, hence the native queries. Both exclude soft-deleted documents so
// the count agrees with the lists the callers render alongside it.
const COUNT_DOCUMENTS_AUTHORED_BY_GROTTO = `
  SELECT COUNT(d.id)::integer AS count
  FROM j_document_grotto_author AS j
  JOIN t_document AS d ON d.id = j.id_document
  WHERE j.id_grotto = $1
  AND d.is_deleted = false
`;

const COUNT_DOCUMENTS_AUTHORED_BY_CAVER = `
  SELECT COUNT(d.id)::integer AS count
  FROM j_document_caver_author AS j
  JOIN t_document AS d ON d.id = j.id_document
  WHERE j.id_caver = $1
  AND d.is_deleted = false
`;

// Extract the document's main language from the request body.
// Prefers `documentMainLanguage.id` (current front-end field) with
// fallback to `mainLanguage` (legacy/backward-compat).
//
// Returns:
//   undefined  — neither field present; caller should leave existing associations untouched
//   []         — field present but empty; caller should clear the collection
//   [lang]     — field present with a value; caller should replace the collection
const getDocumentLanguages = (body) => {
  const lang = body.documentMainLanguage?.id ?? body.mainLanguage;
  if (lang === undefined) return undefined;
  return lang ? [lang] : [];
};

// The query behind getDocuments(): the descriptions (for the title), the type
// and the validated files. Returned unawaited so callers can extend it.
const findSimpleDocuments = (documentIds) =>
  TDocument.find({ id: documentIds })
    .populate('descriptions')
    .populate('type')
    .populate('files', { where: { isValidated: true } });

// The parent chain is at most Article → Issue → Collection (see
// TYPES_ALLOWING_PARENT), so two hops reach the top. An ISO 690 article
// reference needs both levels: the Issue carries the number and the
// publication date, while the journal name is the Collection title.
const MAX_CITATION_PARENT_DEPTH = 2;

/**
 * Resolves the ancestors of the given documents, breadth-first, one query per
 * level. A parent title lives in its descriptions, which cannot be reached
 * through the parent association, so each level is fetched explicitly.
 *
 * Each resolved document gets its own `parent` replaced by the resolved record
 * (or null), so the converter can walk the chain as nested objects.
 *
 * @param {Array} documents documents whose `parent` is still a raw id
 * @returns {Promise<Map>} resolved ancestors, keyed by id
 */
const resolveCitationParentChain = async (documents) => {
  const resolvedById = new Map();
  let frontier = [
    ...new Set(documents.map((d) => d.parent).filter((id) => id)),
  ];

  for (let depth = 0; depth < MAX_CITATION_PARENT_DEPTH; depth += 1) {
    if (frontier.length === 0) break;
    // eslint-disable-next-line no-await-in-loop
    const level = await TDocument.find({ id: frontier })
      .populate('descriptions')
      .populate('type');
    for (const parent of level) resolvedById.set(parent.id, parent);

    frontier = [
      ...new Set(
        level.map((p) => p.parent).filter((id) => id && !resolvedById.has(id))
      ),
    ];
  }

  // Link the levels together, and null out any parent left unresolved so the
  // converter never sees a bare id where it expects a document.
  for (const parent of resolvedById.values()) {
    parent.parent = resolvedById.get(parent.parent) ?? null;
  }

  return resolvedById;
};

module.exports = {
  getDescriptionDataFromClient: (body, authorId) => ({
    author: authorId,
    body: body.description,
    title: body.title,
    language: body.titleAndDescriptionLanguage?.id ?? body.mainLanguage,
  }),

  /**
   * Check the length of the client-provided strings a document creation
   * writes, so that an overlong value is answered with a 400 instead of the
   * 500 Waterline's validation raises inside the transaction (#1903). The
   * limits are read from the model definitions so they cannot drift apart.
   * Errors are keyed by the request field name.
   * @param {Object} documentData from getConvertedDataFromClient()
   * @param {Object} descriptionData from getDescriptionDataFromClient()
   * @returns {Array<{ field: string, message: string }>} empty when valid
   */
  validateFieldLengths: (documentData, descriptionData) => {
    // Waterline moves `maxLength` under `validations` when it loads a model
    const maxLengthOf = (model, attribute) =>
      model.attributes[attribute].validations.maxLength;
    return validateStringLengths({
      title: {
        value: descriptionData.title,
        maxLength: maxLengthOf(TDescription, 'title'),
      },
      creatorComment: {
        value: documentData.authorComment,
        maxLength: maxLengthOf(TDocument, 'authorComment'),
      },
      identifier: {
        value: documentData.identifier,
        maxLength: maxLengthOf(TDocument, 'identifier'),
      },
      issue: {
        value: documentData.issue,
        maxLength: maxLengthOf(TDocument, 'issue'),
      },
      pages: {
        value: documentData.pages,
        maxLength: maxLengthOf(TDocument, 'pages'),
      },
      datePublication: {
        value: documentData.datePublication,
        maxLength: maxLengthOf(TDocument, 'datePublication'),
      },
    });
  },

  getChangedFileFromClient: (fileObjectArray) =>
    fileObjectArray.map((e) => ({
      id: e.id,
      fileName: e.fileName,
    })),

  /**
   * Identifier PDF page offset to write for a document create or update
   * (#1936). The offset only applies to a URL identifier. When the update
   * changes the identifier or its type without sending an offset, the offset
   * configured for the previous PDF is cleared.
   * @param {*} rawOffset identifierPdfPageOffset as sent by the client
   * @param {Object} documentData from getConvertedDataFromClient()
   * @param {Object|null} currentDocument the stored row, null on creation
   * @returns {{ value: number|null|undefined } | { error: string }} value is
   *   undefined when the stored offset must be left unchanged
   */
  resolveIdentifierPdfPageOffset(
    rawOffset,
    documentData,
    currentDocument = null
  ) {
    const offset = parsePdfPageOffset(rawOffset);
    if (offset === parsePdfPageOffset.INVALID)
      return { error: invalidOffsetMessage('identifierPdfPageOffset') };

    const sentIdentifier = documentData.identifier !== undefined;
    const sentType = documentData.identifierType !== undefined;
    const identifier = trimToNull(
      sentIdentifier ? documentData.identifier : currentDocument?.identifier
    );
    const identifierType = trimToNull(
      sentType ? documentData.identifierType : currentDocument?.identifierType
    );

    if (offset !== null && offset !== undefined) {
      if (identifierType !== 'url' || !identifier)
        return {
          error:
            'identifierPdfPageOffset is only allowed for a document whose identifier is a PDF URL (identifierType "url").',
        };
      return { value: offset };
    }
    if (offset === null || !currentDocument) return { value: offset };

    const identifierChanged =
      (sentIdentifier &&
        identifier !== trimToNull(currentDocument.identifier)) ||
      (sentType &&
        identifierType !== trimToNull(currentDocument.identifierType));
    return { value: identifierChanged ? null : undefined };
  },

  /**
   * PDF page offsets of the files uploaded with a create or update (#1936).
   * newFilesMetadata[i] describes the i-th binary of the multipart `files`
   * collection, so the offsets are returned in that order, whatever order the
   * uploads complete in.
   * @param {*} rawMetadata newFilesMetadata as sent by the client
   * @param {Object[]} files multer files of the request
   * @returns {Promise<{ offsets: (number|null)[] } | { error: string }>}
   */
  async readNewFileOffsets(rawMetadata, files = []) {
    const offsets = files.map(() => null);
    if (rawMetadata === undefined) return { offsets };
    const entries = toIndexedEntries(rawMetadata);
    if (!entries)
      return { error: 'newFilesMetadata must be a list of objects.' };

    // Loaded on the first offset to check, then shared by all the entries.
    let pdfExtensions = null;
    for (const [index, metadata] of entries) {
      // A hole in a sparse multipart list: no metadata for that file.
      // eslint-disable-next-line no-continue
      if (metadata == null) continue;
      if (!Number.isInteger(index) || index >= files.length)
        return {
          error: `newFilesMetadata[${index}] does not match an uploaded file: ${files.length} file(s) were sent.`,
        };
      if (typeof metadata !== 'object')
        return { error: `newFilesMetadata[${index}] must be an object.` };

      const field = `newFilesMetadata[${index}][pdfPageOffset]`;
      const offset = parsePdfPageOffset(metadata.pdfPageOffset);
      if (offset === parsePdfPageOffset.INVALID)
        return { error: invalidOffsetMessage(field) };
      if (offset !== null && offset !== undefined) {
        // eslint-disable-next-line no-await-in-loop
        pdfExtensions ??= await findPdfExtensions();
        if (!isPdfFileName(files[index].originalname, pdfExtensions))
          return {
            error: `${field} is only allowed for a PDF file, not for "${files[index].originalname}".`,
          };
        offsets[index] = offset;
      }
    }
    return { offsets };
  },

  /**
   * Panorama flags of the files uploaded with a create or update (#2007), in
   * the order of the multipart `files` collection, like readNewFileOffsets.
   * An omitted newFilesMetadata[i][isPanorama] is detected from the GPano
   * metadata of the original file; an explicit true is checked against the
   * image; an explicit false is kept as is.
   * @param {*} rawMetadata newFilesMetadata as sent by the client
   * @param {Object[]} files multer files of the request
   * @returns {Promise<{ panoramas: boolean[] } | { error: string, code?: string, metadata?: Object }>}
   */
  async readNewFilePanoramas(rawMetadata, files = []) {
    const flags = files.map(() => undefined);
    if (rawMetadata !== undefined) {
      const entries = toIndexedEntries(rawMetadata);
      if (!entries)
        return { error: 'newFilesMetadata must be a list of objects.' };
      for (const [index, metadata] of entries) {
        // eslint-disable-next-line no-continue
        if (metadata == null) continue;
        if (!Number.isInteger(index) || index >= files.length)
          return {
            error: `newFilesMetadata[${index}] does not match an uploaded file: ${files.length} file(s) were sent.`,
          };
        if (typeof metadata !== 'object')
          return { error: `newFilesMetadata[${index}] must be an object.` };
        const field = `newFilesMetadata[${index}][isPanorama]`;
        const flag = panorama.parsePanoramaFlag(metadata.isPanorama);
        if (flag === panorama.parsePanoramaFlag.INVALID)
          return invalidPanoramaFlag(field, metadata.isPanorama);
        flags[index] = flag;
      }
    }

    const panoramas = [];
    for (const [index, file] of files.entries()) {
      const flag = flags[index];
      if (flag === false) {
        panoramas.push(false);
        // eslint-disable-next-line no-continue
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const info = await panorama.readImageInfo(file.buffer);
      if (flag === true) {
        const reason = panorama.checkManualPanorama(info);
        if (reason)
          return incompatiblePanorama(
            `newFilesMetadata[${index}][isPanorama]`,
            file.originalname,
            reason
          );
        panoramas.push(true);
      } else {
        panoramas.push(panorama.detectPanorama(info));
      }
    }
    return { panoramas };
  },

  /**
   * The body of a 400 for an error returned by the file metadata checks:
   * structured when the check gives a code, the message otherwise.
   * @param {Object} req
   * @param {{ error: string, code?: string, metadata?: Object }} result
   * @returns {Object|string}
   */
  toBadRequestBody(req, { error, code, metadata }) {
    if (!code) return error;
    return sails.helpers.formatStructuredError(req, error, code, metadata);
  },

  /**
   * Files modified and deleted by a document update, checked against the
   * files of that document. A modified file keeps its pdfPageOffset only when
   * the client sent one (null clears it), so an omitted offset is left
   * unchanged when the modification is applied (#1936).
   * @param {Number} documentId
   * @param {*} rawModified modifiedFiles as sent by the client
   * @param {*} rawDeleted deletedFiles as sent by the client
   * @returns {Promise<{ modifiedFiles: Object[], deletedFiles: Object[] } | { error: string }>}
   */
  async readChangedFiles(documentId, rawModified = [], rawDeleted = []) {
    const read = (raw, field) => {
      const entries = toIndexedEntries(raw);
      if (!entries) return { error: `${field} must be a list of files.` };
      const changed = [];
      for (const [index, entry] of entries) {
        const id = parseFileId(entry?.id);
        if (!id) return { error: `${field}[${index}][id] must be a file id.` };
        const [file] = module.exports.getChangedFileFromClient([
          { ...entry, id },
        ]);
        if (field === 'modifiedFiles') {
          const offset = parsePdfPageOffset(entry.pdfPageOffset);
          if (offset === parsePdfPageOffset.INVALID)
            return {
              error: invalidOffsetMessage(`${field}[${index}][pdfPageOffset]`),
            };
          if (offset !== undefined) file.pdfPageOffset = offset;
          const flag = panorama.parsePanoramaFlag(entry.isPanorama);
          if (flag === panorama.parsePanoramaFlag.INVALID)
            return invalidPanoramaFlag(
              `${field}[${index}][isPanorama]`,
              entry.isPanorama
            );
          if (flag !== undefined) file.isPanorama = flag;
        }
        changed.push({ index, file });
      }
      return { changed };
    };

    const modified = read(rawModified, 'modifiedFiles');
    if (modified.error) return modified;
    const deleted = read(rawDeleted, 'deletedFiles');
    if (deleted.error) return deleted;

    const ids = [...modified.changed, ...deleted.changed].map((c) => c.file.id);
    const storedFiles =
      ids.length > 0
        ? await TFile.find({ id: ids, document: documentId }).populate(
            'fileFormat'
          )
        : [];
    const storedById = new Map(storedFiles.map((f) => [f.id, f]));

    for (const [field, { changed }] of [
      ['modifiedFiles', modified],
      ['deletedFiles', deleted],
    ]) {
      for (const { index, file } of changed) {
        const stored = storedById.get(file.id);
        if (!stored)
          return {
            error: `${field}[${index}]: file ${file.id} does not belong to this document.`,
          };
        if (
          file.pdfPageOffset != null &&
          stored.fileFormat?.mimeType?.trim() !== PDF_MIME_TYPE
        )
          return {
            error: `${field}[${index}][pdfPageOffset] is only allowed for a PDF file, not for "${stored.fileName}".`,
          };
      }
    }

    // A manual panorama is checked against the stored image, never against
    // client-supplied dimensions (#2007). Keeping a stored true needs no check.
    for (const { index, file } of modified.changed) {
      const stored = storedById.get(file.id);
      if (file.isPanorama === true && stored.isPanorama !== true) {
        // eslint-disable-next-line no-await-in-loop
        const reason = await module.exports.checkStoredFilePanorama(stored);
        if (reason)
          return incompatiblePanorama(
            `modifiedFiles[${index}][isPanorama]`,
            stored.fileName,
            reason
          );
      }
    }

    return {
      modifiedFiles: modified.changed.map((c) => c.file),
      deletedFiles: deleted.changed.map((c) => c.file),
    };
  },

  /**
   * Why a stored file cannot be declared a panorama, or null (#2007). Only
   * images are downloaded.
   * @param {Object} stored TFile row, its fileFormat populated
   * @returns {Promise<string|null>} a panorama reason
   */
  async checkStoredFilePanorama(stored) {
    const mimeType = stored.fileFormat?.mimeType?.trim() ?? '';
    if (!mimeType.startsWith('image/')) return panorama.REASONS.NOT_AN_IMAGE;
    let buffer;
    try {
      buffer = await FileService.document.download(stored.path);
    } catch (err) {
      sails.log.error(
        `Panorama check: file ${stored.id} (${stored.path}) could not be read`,
        err
      );
      return panorama.REASONS.UNREADABLE_FILE;
    }
    return panorama.checkManualPanorama(await panorama.readImageInfo(buffer));
  },

  // Extract everything from the request body except id and dateInscription
  // Used when creating or editing an existing document
  getConvertedDataFromClient: async (body) => {
    // Massif will be deleted in the future (a document can be about many massifs and a massif can be the subject of many documents): use massifs
    const massif = body.massif?.id;

    // Interprets a m2m collection field coming from a multipart/form-data body.
    // FormData cannot express an empty array, so the front-end sends the literal
    // string '[]' to signal an intentional "clear all" operation.
    //   undefined  → not sent by the client; keep existing associations untouched
    //   '[]'       → explicitly cleared; replace with an empty array
    //   array      → replace with the mapped ids
    const parseIdList = (v, mapper) => {
      if (v === undefined) return undefined;
      if (v === '[]') return [];
      return v.map(mapper);
    };

    // For massifs we merge the legacy scalar `massif` field with the array.
    // An explicit '[]' on `massifs` with no legacy massif means "clear all".
    let massifs;
    if (body.massifs === undefined && massif === undefined) {
      massifs = undefined;
    } else {
      massifs = [
        ...(body.massifs === '[]'
          ? []
          : (body.massifs ?? []).map((m) => m.id ?? m)),
        ...(massif ? [massif] : []),
      ];
    }

    // iso3166 carries both isoRegions (length > 2) and countries (length <= 2).
    // An explicit '[]' means "clear both collections".
    // Parse once, then split by ISO code length to avoid iterating the same
    // array twice (and to make the undefined/'[]'/array distinction explicit).
    const isoList = parseIdList(body.iso3166, (s) => s.iso);
    const isoRegions = isoList?.filter((e) => e.length > 2);
    const countries = isoList?.filter((e) => e.length <= 2);

    let optionFound;
    // eslint-disable-next-line no-param-reassign
    if (body.option) optionFound = await TOption.findOne({ name: body.option });
    let typeFound;
    if (body.type) typeFound = await TType.findOne({ name: body.type });

    return {
      identifier: body.identifier,
      identifierType: body.identifierType?.id,

      // dateInscription is added only at document creation
      // dateReviewed will be updated automaticly by the SQL historisation trigger
      datePublication: valIfTruthyOrNull(body.datePublication),
      // author are added only at document creation (done after if needed)
      authors: parseIdList(body.authors, (a) => a.id),
      authorsOrganization: parseIdList(body.authorsOrganization, (a) => a.id),
      editor: body.editor?.id,
      library: body.library?.id,
      authorComment: body.creatorComment,

      type: typeFound?.id,
      // descriptions is changed independently
      subjects: parseIdList(body.subjects, (s) => s.id ?? s.code),
      issue: valIfTruthyOrNull(body.issue),
      pages: valIfTruthyOrNull(body.pages),
      license: body.license?.id ?? 1,
      option: optionFound?.id,
      languages: getDocumentLanguages(body),
      // massif, // Deprecated, use massifs instead
      massifs,
      // cave is linked with the cave/add-document controller
      // entrance is linked with the entrance/add-document controller
      // files changes are handled independently
      // regions: body.regions?.map((r) => r.id), // Deprecated
      isoRegions,
      countries,
      // When a type is provided and it doesn't allow a parent, explicitly clear
      // the parent field regardless of whether the client sent it. This prevents
      // a stale id_parent from surviving a type change (e.g. Issue → Collection)
      // when the front-end omits the parent field instead of sending null.
      parent:
        typeFound && !TYPES_ALLOWING_PARENT.includes(typeFound.id)
          ? null
          : body.parent?.id,
      // children cannot be set. The parent child relation can only be changed in one direction
      authorizationDocument: body.authorizationDocument?.id,
    };
  },

  appendPopulateForSimpleDocument: (docQuery) => {
    docQuery
      .populate('identifierType')
      .populate('author')
      .populate('authors')
      .populate('authorsOrganization')
      .populate('reviewer')
      .populate('validator')
      .populate('editor')
      .populate('library')
      .populate('type')
      .populate('descriptions')
      .populate('subjects')
      .populate('license')
      .populate('languages')
      .populate('option')
      // .populate('massif') // deprecated, replaced by countries and isoRegions
      .populate('countries')
      .populate('isoRegions')
      // .populate('massif') // deprecated, replaced by massifs
      .populate('massifs')
      .populate('files', { where: { isValidated: true } });
    return docQuery;
  },

  appendPopulateForFullDocument: (docQuery) => {
    module.exports
      .appendPopulateForSimpleDocument(docQuery)
      .populate('cave')
      .populate('entrances')
      .populate('point');
    // .populate('parent') // resolved in populateFullDocumentSubEntities()
    // .populate('children') // resolved in populateFullDocumentSubEntities()
    // .populate('authorizationDocument'); // resolved in populateFullDocumentSubEntities()

    return docQuery;
  },

  /**
   * Load the main name of every organization linked to the documents
   * (editor, library and organization authors) in one batched query.
   * The associations only carry the TGrotto rows; the names live in TName,
   * which the populates cannot reach, so without this step the converters
   * render `name: null` (https://github.com/GrottoCenter/grottocenter-api/issues/1914).
   * Mutates the organizations in place.
   * @param {TDocument[]} documents populated with editor, library and authorsOrganization
   * @returns {Promise<TDocument[]>} the same documents
   */
  setOrganizationNames: async (documents) => {
    const grottos = documents.flatMap((d) =>
      [d.editor, d.library, ...(d.authorsOrganization ?? [])].filter(
        (g) => g && typeof g === 'object'
      )
    );
    if (grottos.length > 0) await NameService.setNames(grottos, 'grotto');
    return documents;
  },

  // Set name of cave, entrance, massif, editor and library if present
  populateFullDocumentSubEntities: async (document) => {
    const asyncQueue = [];

    // eslint-disable-next-line no-param-reassign
    document.mainLanguage = module.exports.getMainLanguage(document.languages);

    if (document.entrances && document.entrances.length > 0) {
      asyncQueue.push(NameService.setNames(document.entrances, 'entrance'));
    }
    asyncQueue.push(module.exports.setAttachedTo(document));
    const allMassifs = document.massifs;
    if (allMassifs.length > 0) {
      asyncQueue.push(NameService.setNames(allMassifs, 'massif'));
    }
    asyncQueue.push(module.exports.setOrganizationNames([document]));

    async function resolveDocument(doc, key) {
      // eslint-disable-next-line no-param-reassign
      doc[key] = (await module.exports.getDocuments([doc[key]]))[0];
    }

    if (document.parent)
      asyncQueue.push(
        module.exports.getParentDocument(document.parent).then((parent) => {
          // eslint-disable-next-line no-param-reassign
          document.parent = parent;
        })
      );
    if (document.authorizationDocument)
      asyncQueue.push(resolveDocument(document, 'authorizationDocument'));

    await Promise.all(asyncQueue);

    return document;
  },

  /**
   * Name the document's cave and resolve the page a link to it must point to
   * (#1735): the entrance of a single-entrance cave, the cave otherwise.
   * Sets `attachedTo` to `{ type, id, name }`, or null without a cave.
   * Mutates the document in place.
   * @param {Object} document whose cave, when set, is a populated TCave
   * @returns {Promise<Object>} the same document
   */
  async setAttachedTo(document) {
    const { cave } = document;
    if (!cave || typeof cave !== 'object') {
      // eslint-disable-next-line no-param-reassign
      document.attachedTo = null;
      return document;
    }
    const [entrances] = await Promise.all([
      TEntrance.find({ cave: cave.id, isDeleted: false }),
      NameService.setNames([cave], 'cave'),
    ]);
    await NameService.setNames(entrances, 'entrance');
    // eslint-disable-next-line no-param-reassign
    document.attachedTo = resolveCaveDisplayTarget(cave, entrances);
    return document;
  },

  async getPopulatedDocument(documentId) {
    const doc = await module.exports.appendPopulateForFullDocument(
      TDocument.findOne(documentId)
    );
    if (!doc) return null;
    await Promise.all([
      module.exports.populateFullDocumentSubEntities(doc),
      module.exports.setValidationStatuses([doc]),
    ]);
    return doc;
  },

  /**
   * Depending on the number of languages, return the document main language.
   * @param {TLanguage[]} languages
   * @returns main language of the document
   */
  getMainLanguage: (languages) => {
    if (!languages) return undefined;
    if (languages.length === 0) return undefined;
    if (languages.length === 1) return languages[0];
    return languages.filter((l) => l.isMain);
  },

  /**
   * Whether a moderator refused the document: a refused submission keeps
   * isValidated false with a dateValidation, a pending one has none (#1907).
   * @param {Object} document
   * @returns {boolean}
   */
  isRefused(document) {
    return document.isValidated === false && document.dateValidation != null;
  },

  /**
   * Whether a document was accepted before its pending modification, so
   * refusing the modification can return it to that state (#1907). Read before
   * a new modification overwrites modifiedDocJson: one already pending has
   * already set isValidated false, so its own flag is carried over. A snapshot
   * stored before the flag existed falls back on the document history: the
   * histo_update_document trigger copies the accepted row into h_document when
   * the modification is submitted, while a new submission has only unvalidated
   * rows there.
   * @param {Object} document the row as it is before the modification
   * @returns {Promise<boolean>}
   */
  async wasValidatedBeforeModification(document) {
    const wasValidated = wasValidatedFromRow(document);
    if (wasValidated !== undefined) return wasValidated;
    const validatedSnapshots = await HDocument.count({
      t_id: document.id,
      isValidated: true,
    });
    return validatedSnapshots > 0;
  },

  /**
   * Set the read-only validationStatus (#2005) of each document, resolved from
   * its row (see api/utils/documentValidationStatus.js). The legacy pending
   * modifications, stored before modifiedDocJson.wasValidated existed, fall
   * back on the history as wasValidatedBeforeModification() does, in one
   * query for the whole list. A document whose selection cannot tell keeps no
   * status. Mutates the documents in place.
   * @param {Object[]} documents t_document rows; other values are skipped
   * @returns {Promise<Object[]>} the same documents
   */
  async setValidationStatuses(documents) {
    const rows = (documents ?? []).filter((d) => d && typeof d === 'object');
    const legacyIds = rows.filter(needsHistoryFallback).map((d) => d.id);
    const acceptedIds = new Set();
    if (legacyIds.length > 0) {
      const accepted = await HDocument.find({
        where: { t_id: [...new Set(legacyIds)], isValidated: true },
        select: ['t_id'],
      });
      accepted.forEach((h) => acceptedIds.add(h.t_id));
    }
    for (const document of rows) {
      const status = resolveDocumentValidationStatus(document, {
        hasValidatedHistory: acceptedIds.has(document.id),
      });
      // eslint-disable-next-line no-param-reassign
      if (status) document.validationStatus = status;
    }
    return documents;
  },

  /**
   * Set the validationStatus of the historical versions of one document: each
   * describes its own version, not the current document. A version holds no
   * modifiedDocJson, so an unvalidated, undecided one is a pending
   * modification when an earlier version was accepted. Mutates in place.
   * @param {Object[]} hDocuments h_document rows of a single document
   * @returns {Object[]} the same rows
   */
  setSnapshotValidationStatuses(hDocuments) {
    const byDate = [...hDocuments].sort(
      (a, b) => new Date(a.id).getTime() - new Date(b.id).getTime()
    );
    let hasEarlierValidatedVersion = false;
    for (const snapshot of byDate) {
      const status = resolveSnapshotValidationStatus(
        snapshot,
        hasEarlierValidatedVersion
      );
      // eslint-disable-next-line no-param-reassign
      if (status) snapshot.validationStatus = status;
      if (snapshot.isValidated === true) hasEarlierValidatedVersion = true;
    }
    return hDocuments;
  },

  async updateDocument({
    documentId,
    reviewerId,
    documentData,
    descriptionData,
    newFiles,
    modifiedFiles,
    deletedFiles,
  } = {}) {
    const document = await TDocument.findOne(documentId);
    if (!document) return null;
    const wasValidated =
      await module.exports.wasValidatedBeforeModification(document);
    return TDocument.updateOne(documentId).set({
      dateReviewed: new Date(), // Avoid an uniqueness error
      isValidated: false,
      dateValidation: null,
      modifiedDocJson: {
        reviewerId,
        wasValidated,
        documentData,
        descriptionData,
        newFiles,
        modifiedFiles,
        deletedFiles,
      },
    });
  },

  createDocument: async (
    req,
    documentData,
    descriptionData,
    shouldDownloadDistantFile = false
  ) => {
    const document = await sails.getDatastore().transaction(async (db) => {
      // Perform some checks
      const docType =
        documentData.type && (await TType.findOne(documentData.type));
      if (docType) {
        // Parent doc is mandatory for articles and issues
        if (
          TYPES_REQUIRING_PARENT.includes(docType.id) &&
          !documentData.parent
        ) {
          throw Error(
            `Your document being an ${docType.name.toLowerCase()}, you must provide a document parent.`
          );
        }
      }

      const createdDocument = await TDocument.create(documentData)
        .fetch()
        .usingConnection(db);

      await TDescription.create({
        dateInscription: descriptionData.dateInscription ?? new Date(),
        dateReviewed: descriptionData?.dateReviewed,
        author: descriptionData.author,
        title: descriptionData.title,
        body: descriptionData.body,
        document: createdDocument.id,
        language: descriptionData.language,
      }).usingConnection(db);

      return createdDocument;
    });

    await RecentChangeService.setNameCreate(
      'document',
      document.id,
      req.token.id,
      descriptionData.title
    );

    const populatedDocuments = await module.exports.getDocuments([document.id]);
    const populatedDocument = populatedDocuments[0];

    const documentType = populatedDocument?.identifierType?.id?.trim() ?? '';
    if (documentType === 'url' && shouldDownloadDistantFile) {
      const url = populatedDocument.identifier;
      sails.log.info(`Downloading ${url}...`);
      const acceptedFileFormats = await TFileFormat.find();
      const allowedExtentions = acceptedFileFormats.map((f) =>
        f.extension.trim()
      );

      const file = await distantFileDownload({
        url,
        allowedExtentions,
      }).catch((err) => {
        sails.log.error(`Failed to download ${url}: ${err}`);
      });

      if (file) {
        await FileService.document.create(file, document.id);
      }
    }

    await NotificationService.notifySubscribers(
      populatedDocument,
      req.token.id,
      NotificationService.NOTIFICATION_TYPES.CREATE,
      NotificationService.NOTIFICATION_ENTITIES.DOCUMENT
    );

    return populatedDocument;
  },

  /**
   * Populate document-like object for a csv duplicate import or a modified document
   * Mainly used for json column that cannot be populated using waterline query language.
   * @param {*} documentData format from getConvertedDataFromClient()
   * @returns populated document
   */
  populateJSON: async (documentId, documentData) => {
    const {
      identifierType,
      author,
      authors,
      authorsOrganization,
      reviewer,
      editor,
      library,
      type,
      subjects,
      license,
      option,
      languages,
      countries,
      isoRegions,
      cave,
      entrances,
      massifs,
      parent,
      authorizationDocument,
      ...otherSimpleData
    } = documentData;

    // Normalize collections and join the tables
    const toIds = (arr) => arr.map(normalizeToId);

    // Join the tables
    const doc = { ...otherSimpleData, id: documentId };
    doc.identifierType = identifierType
      ? await TIdentifierType.findOne(identifierType)
      : null;
    doc.author = author ? await TCaver.findOne(author) : null;
    doc.authors = authors ? await TCaver.find({ id: toIds(authors) }) : [];
    doc.authorsOrganization = authorsOrganization
      ? await TGrotto.find({ id: toIds(authorsOrganization) })
      : [];
    doc.reviewer = reviewer ? await TCaver.findOne(reviewer) : null;
    doc.editor = editor ? await TGrotto.findOne(editor) : null;
    doc.library = library ? await TGrotto.findOne(library) : null;

    doc.type = type ? await TType.findOne(type) : null;
    // descriptions is a special case
    doc.subjects = subjects ? await TSubject.find({ id: toIds(subjects) }) : [];
    doc.license = license ? await TLicense.findOne(license) : null;
    doc.option = option ? await TOption.findOne(option) : null;
    doc.languages = languages
      ? await TLanguage.find({ id: toIds(languages) })
      : [];

    // TODO files ?
    doc.countries = countries
      ? await TCountry.find({ id: toIds(countries) })
      : [];
    doc.isoRegions = isoRegions
      ? await TISO31662.find({ id: toIds(isoRegions) })
      : [];
    doc.cave = cave ? await TCave.findOne(cave) : null;
    doc.entrances = entrances
      ? await TEntrance.find({ id: toIds(entrances) })
      : [];
    doc.massifs = massifs ? await TMassif.find({ id: toIds(massifs) }) : [];
    doc.parent = parent ? await module.exports.getParentDocument(parent) : null;
    // Through getDocuments(), as the stored document's details resolve it, so
    // the preview keeps the same validationStatus (#2005).
    doc.authorizationDocument = authorizationDocument
      ? ((
          await module.exports.getDocuments([
            normalizeToId(authorizationDocument),
          ])
        )[0] ?? null)
      : null;
    return doc;
  },

  /**
   * Get basic informations for a list of document ids
   * The result is intended to be passed to the toSimpleDocument converter
   * @param {Array} documentIds
   * @returns
   */
  getDocuments: async (documentIds) => {
    if (documentIds.length === 0) return [];
    return module.exports.setValidationStatuses(
      await findSimpleDocuments(documentIds)
    );
  },

  // Match the total from PointService.getPointDocuments for each point.
  countByPointIds: async (pointIds) => {
    if (pointIds.length === 0) return new Map();
    const { rows } = await CommonService.query(
      `SELECT id_point, COUNT(*) AS total
       FROM t_document
       WHERE id_point = ANY($1::int[]) AND is_deleted = false
       GROUP BY id_point`,
      [pointIds]
    );
    return new Map(
      rows.map(({ id_point: pointId, total }) => [pointId, Number(total)])
    );
  },

  /**
   * Like getDocuments(), for the parent embedded in a document's details:
   * also populates the identifierType, so the parent's identifier (often the
   * URL of an Issue's PDF) can be exposed by the toParentDocument converter.
   * Kept apart from getDocuments(): createDocument() downloads the identifier
   * when getDocuments() returns a populated `url` type, a download that has
   * stayed disabled since getDocuments() stopped populating it.
   * @param {Number} parentId
   * @returns {Promise<TDocument|undefined>}
   */
  getParentDocument: async (parentId) =>
    (
      await module.exports.setValidationStatuses(
        await findSimpleDocuments([parentId]).populate('identifierType')
      )
    )[0],

  /**
   * Like getDocuments(), but also populates the citation fields
   * (identifierType, authors, authorsOrganization, editor, library) and
   * resolves the parent chain and the organization names, which the
   * associations cannot carry on their own.
   * The result is intended to be passed to the toCitationDocument converter.
   * Kept apart from getDocuments() so that the callers only needing a title
   * and a type don't pay for the extra joins.
   * @param {Array} documentIds
   * @returns
   */
  getDocumentsForCitation: async (documentIds) => {
    if (documentIds.length === 0) return [];
    const documents = await TDocument.find({ id: documentIds })
      .populate('descriptions')
      .populate('type')
      .populate('files', { where: { isValidated: true } })
      .populate('identifierType')
      .populate('authors')
      .populate('authorsOrganization')
      .populate('editor')
      .populate('library');

    // setOrganizationNames mutates the organizations in place; its result is
    // intentionally unused.
    const [parentsById] = await Promise.all([
      resolveCitationParentChain(documents),
      module.exports.setOrganizationNames(documents),
    ]);
    // The documents and their ancestors carry the read-only validationStatus
    // (#2005), resolved together so the history fallback stays one query.
    await module.exports.setValidationStatuses([
      ...documents,
      ...parentsById.values(),
    ]);

    for (const document of documents) {
      document.parent = parentsById.get(document.parent) ?? null;
    }

    return documents;
  },

  /**
   * Total number of non-deleted documents authored by an organization.
   * Unbounded, unlike the capped list the organization payload carries, so the
   * UI can show "10 of 1954" and link out to a filtered search.
   * @param {Integer} organizationId
   * @returns {Promise<Integer>}
   */
  countAuthoredByOrganization: async (organizationId) => {
    const result = await sails.sendNativeQuery(
      COUNT_DOCUMENTS_AUTHORED_BY_GROTTO,
      [organizationId]
    );
    return result.rows[0]?.count ?? 0;
  },

  /**
   * Total number of non-deleted documents authored by a caver.
   * @param {Integer} caverId
   * @returns {Promise<Integer>}
   */
  countAuthoredByCaver: async (caverId) => {
    const result = await sails.sendNativeQuery(
      COUNT_DOCUMENTS_AUTHORED_BY_CAVER,
      [caverId]
    );
    return result.rows[0]?.count ?? 0;
  },

  /**
   * Get the children of a document.
   * Only the ids of the validated files are populated: the result is intended
   * to be passed to the toDocumentChild converter, which only exposes whether
   * a child has a file.
   * @param {Number} documentId
   * @returns
   */
  getDocumentChildren: async (documentId) =>
    module.exports.setValidationStatuses(
      await TDocument.find({ parent: documentId })
        .populate('descriptions')
        .populate('type')
        .populate('files', { where: { isValidated: true }, select: ['id'] })
    ),

  getHDocumentById: async (documentId) =>
    module.exports.setSnapshotValidationStatuses(
      await HDocument.find({ t_id: documentId })
        .populate('author')
        .populate('reviewer')
        .populate('massif')
        .populate('cave')
        .populate('editor')
        .populate('identifierType')
        .populate('library')
        .populate('license')
        .populate('type')
    ),

  populateHDocumentsWithDescription: async (documentId, hDocuments) => {
    const descriptions =
      await DescriptionService.getHDescriptionsOfDocument(documentId);
    hDocuments.forEach((document) => {
      if (Object.keys(descriptions).length > 0) {
        // eslint-disable-next-line no-param-reassign
        document.description = descriptions[0];
        descriptions.forEach((desc) => {
          if (
            // Return true if the description should be associate to this document according to her dateReviewed
            DescriptionService.compareDescriptionDate(
              // Id represents here the dateReviewed like in the H models
              new Date(document.id),
              new Date(desc.id),
              new Date(document.description.id)
            )
          ) {
            // eslint-disable-next-line no-param-reassign
            document.description = desc;
          }
        });
      }
    });
    return hDocuments;
  },

  getIdDocumentByEntranceId: async (entranceId) => {
    if (!entranceId) return [];

    const entrance = await TEntrance.findOne(entranceId).populate('documents');
    if (!entrance) return [];

    return entrance.documents.map((doc) => ({ id: doc.id }));
  },

  /**
   * Check whether setting `proposedParentId` as the parent of `documentId`
   * would create a cycle in the document hierarchy.
   *
   * Returns true when a cycle would be created (i.e. documentId already
   * appears in the ancestor chain of proposedParentId, or they are the same).
   *
   * @param {number} documentId       - the document being updated
   * @param {number} proposedParentId - the candidate new parent
   * @returns {Promise<boolean>}
   */
  checkParentCycle: async (documentId, proposedParentId) => {
    if (documentId === proposedParentId) return true;

    // Walk the ancestor chain of proposedParentId upward.  If documentId
    // appears anywhere along that chain, the assignment would create a cycle.
    const query = `
      WITH RECURSIVE ancestors AS (
        SELECT id, id_parent
        FROM t_document
        WHERE id = $1

        UNION ALL

        SELECT d.id, d.id_parent
        FROM t_document d
        JOIN ancestors a ON d.id = a.id_parent
      )
      CYCLE id SET is_cycle USING path
      SELECT 1
      FROM ancestors
      WHERE id = $2
        AND is_cycle = false
      LIMIT 1
    `;

    const result = await sails.sendNativeQuery(query, [
      proposedParentId,
      documentId,
    ]);
    return result.rows.length > 0;
  },

  /**
   * Validate that setting proposedParentId as the parent of documentId is safe:
   * both ids must be finite integers and the assignment must not create a cycle.
   *
   * Returns an error message string if the assignment is invalid, or null if it
   * is safe to proceed. Controllers call this and return res.badRequest(msg) on
   * a non-null result.
   *
   * @param {number} documentId
   * @param {number} proposedParentId
   * @returns {Promise<string|null>}
   */
  async validateParentAssignment(documentId, proposedParentId) {
    const numDocId = Number(documentId);
    const numParentId = Number(proposedParentId);
    if (!Number.isInteger(numDocId) || !Number.isInteger(numParentId)) {
      return 'Document id and parent id must be integers.';
    }
    const hasCycle = await module.exports.checkParentCycle(
      numDocId,
      numParentId
    );
    if (hasCycle) {
      return 'The proposed parent would create a cycle in the document hierarchy.';
    }
    return null;
  },

  /**
   * If the given type ID does not allow a parent, return null to explicitly
   *
   * Centralises the "type-vs-parent" policy so both update paths enforce the
   * same rule: update.js (via getConvertedDataFromClient) and
   * update-with-new-entities.js (which writes scalarData directly).
   *
   * @param {number|undefined} typeId        - resolved type id (may be undefined)
   * @param {number|null|undefined} parentId - current proposed parent value
   * @returns {number|null|undefined}
   */
  clearParentIfTypeDisallows: (typeId, parentId) => {
    if (typeId != null && !TYPES_ALLOWING_PARENT.includes(typeId)) {
      return null;
    }
    return parentId;
  },

  /**
   * Replace all m2m collections that are explicitly present in collectionData.
   * Fields set to `undefined` are left untouched (not sent by the client).
   * Fields set to an array (including `[]`) replace the current associations.
   *
   * Must be called inside an active Waterline transaction — pass `db` from the
   * surrounding `sails.getDatastore().transaction(async (db) => { ... })` call.
   *
   * @param {number} documentId
   * @param {object} collectionData  — keys are m2m field names, values are
   *                                   id arrays or undefined
   * @param {object} db              — Waterline connection from the active transaction
   */
  async replaceM2MCollections(documentId, collectionData, db) {
    const promises = DOCUMENT_M2M_COLLECTIONS.filter(
      (field) => collectionData[field] !== undefined
    ).map((field) =>
      TDocument.replaceCollection(documentId, field)
        .members(collectionData[field])
        .usingConnection(db)
    );
    await Promise.all(promises);
  },

  /**
   * Check every m2m member against its target table before replaceCollection
   * touches anything, and hand back the members as the database actually stores
   * their keys.
   *
   * Two problems this solves:
   *
   * 1. replaceCollection destroys the existing junction rows and then inserts the
   *    given members, so a member that has been deleted in the meantime surfaces
   *    as a raw foreign-key violation (PostgreSQL 23503) and a 500. That matters
   *    most for modifiedDocJson, which is a snapshot taken at submission time: a
   *    caver, organization or reference-data row named in it may be gone by the
   *    time a moderator validates it, and the document then becomes permanently
   *    unvalidatable.
   * 2. Members arrive in whatever shape they were stored in, which for the
   *    blank-padded key types means '1.0     ' rather than '1.0' (see
   *    normalizeMemberKey). Writing that padding into the junction table makes
   *    the row depend on the column type to still join. The resolved list carries
   *    the keys as read back from the target table, so what gets written is
   *    canonical either way. Duplicates are collapsed at the same time —
   *    replaceCollection would otherwise fail on the junction table's composite
   *    primary key.
   *
   * Fields set to `undefined` are passed through untouched (meaning "not sent —
   * keep existing associations"); an empty array stays an empty array (meaning
   * "clear all").
   *
   * @param {object} collectionData  — keys are m2m field names, values are id
   *                                   arrays or undefined
   * @param {object} [db]            — optional Waterline connection, when called
   *                                   from inside an active transaction
   * @returns {Promise<{missing: Array<{field: string, missing: Array<*>}>, resolved: object}>}
   *          `missing` has one entry per field with at least one unresolvable
   *          member, in DOCUMENT_M2M_COLLECTIONS order, and is empty when
   *          everything resolves. `resolved` is a collectionData-shaped object
   *          safe to pass to replaceM2MCollections; it is only complete when
   *          `missing` is empty.
   */
  async resolveM2MMembers(collectionData, db) {
    const resolved = {};
    const missing = [];

    const results = await Promise.all(
      DOCUMENT_M2M_COLLECTIONS.map(async (field) => {
        const members = collectionData[field];
        if (!Array.isArray(members)) return { field, skip: true };
        if (members.length === 0) return { field, keys: [], missing: [] };

        const Model = getCollectionTargetModel(field);
        if (!Model) {
          // A field in DOCUMENT_M2M_COLLECTIONS with no matching association on
          // TDocument is a programming error, not bad data — replaceCollection
          // would throw on it anyway. Report every member and log loudly, so a
          // caller that inspects `missing` can refuse the write instead of
          // failing mid-transaction.
          sails.log.error(
            `resolveM2MMembers: no TDocument association named "${field}".`
          );
          return { field, keys: [], missing: [...members] };
        }

        const pk = Model.primaryKey;
        const isNumericKey = Model.attributes[pk]?.type === 'number';

        // Members that can never satisfy the foreign key are reported without a
        // round trip.
        //
        // For a numeric key the value must be inside PostgreSQL's int4 domain,
        // not merely finite. The serial-backed primary keys are `integer`, and
        // querying them with a fractional or out-of-range number makes the
        // adapter throw (verified: 1.5, '1.5', 2147483648 and 1e20 all raise
        // AdapterError) — which would turn the 500 this guard exists to prevent
        // into a different 500. isValidId encodes that domain and is the same
        // check the route policies use; it is applied to the numeric coercion so
        // that ids arriving as strings from modifiedDocJson still pass.
        const unusable = [];
        const candidates = [];
        for (const member of members) {
          const key = member == null ? '' : normalizeMemberKey(member);
          if (key === '' || (isNumericKey && !isValidId(Number(key)))) {
            unusable.push(member);
          } else {
            candidates.push(member);
          }
        }

        if (candidates.length === 0)
          return { field, keys: [], missing: unusable };

        let query = Model.find({
          where: { [pk]: [...new Set(candidates.map(normalizeMemberKey))] },
          select: [pk],
        });
        if (db) query = query.usingConnection(db);
        const found = await query;

        // Keyed on the trimmed form so a padded member matches, but holding the
        // value as stored so that is what gets written back.
        const existing = new Map(
          found.map((record) => [normalizeMemberKey(record[pk]), record[pk]])
        );

        const keys = [];
        const unresolved = [];
        for (const member of candidates) {
          const key = normalizeMemberKey(member);
          if (!existing.has(key)) {
            unresolved.push(member);
          } else if (!keys.includes(existing.get(key))) {
            keys.push(existing.get(key));
          }
        }

        return { field, keys, missing: [...unusable, ...unresolved] };
      })
    );

    for (const result of results) {
      if (result.skip) {
        resolved[result.field] = undefined;
      } else {
        resolved[result.field] = result.keys;
        if (result.missing.length > 0) {
          missing.push({ field: result.field, missing: result.missing });
        }
      }
    }

    return { missing, resolved };
  },

  /**
   * Render the `missing` half of resolveM2MMembers as a human-readable list, so
   * the validation and update paths report it with the same wording.
   *
   * @param {Array<{field: string, missing: Array<*>}>} missingMembers
   * @returns {string} e.g. "authors: 23871; subjects: 2.11"
   */
  formatMissingM2MMembers: (missingMembers) =>
    missingMembers
      .map(
        ({ field, missing }) =>
          // String() so a null or empty member is visible in the message rather
          // than rendering as a gap in the list.
          `${field}: ${missing.map((member) => String(member)).join(', ')}`
      )
      .join('; '),

  /**
   * True when an error is a PostgreSQL foreign-key violation (23503).
   *
   * resolveM2MMembers closes the common case, but it necessarily runs before the
   * write transaction opens, so a target row can still be deleted in the window
   * between resolution and the replaceCollection insert. The transaction rolls
   * back in full when that happens (verified: the document's existing
   * associations are left intact), so the caller can safely re-resolve and
   * re-apply — the second pass sees the delete and drops that member like any
   * other that failed to resolve.
   *
   * Waterline wraps the pg error as an AdapterError carrying the code as a
   * string on `raw.code`, which is the shape replaceCollection produces (checked
   * against the running database rather than assumed). sendNativeQuery instead
   * nests it at `raw.error.code` — see MassifService.validatePolygon — so both
   * are accepted: a 23503 is a 23503 whichever way it is wrapped.
   *
   * Deliberately narrow: only 23503. A connection failure or timeout must keep
   * propagating as a 500, because the last-resort auto-rejection behind this
   * check clears modifiedDocJson — treating a transient database fault as "this
   * member is gone" would silently destroy a contributor's pending edit.
   *
   * @param {*} err
   * @returns {boolean}
   */
  isForeignKeyViolation: (err) =>
    String(err?.raw?.code) === '23503' ||
    String(err?.raw?.error?.code) === '23503',

  normalizeToId,
};
