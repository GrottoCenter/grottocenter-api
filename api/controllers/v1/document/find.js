const DrawingService = require('../../../services/DrawingService');
const ControllerService = require('../../../services/ControllerService');
const DocumentService = require('../../../services/DocumentService');
const RightService = require('../../../services/RightService');
const {
  toDocument,
  toDeletedEntity,
  toDocumentDescriptions,
} = require('../../../services/mapping/converters');
const readBoolParam = require('../../../utils/readBoolParam');

async function getModifiedDocumentData(documentId, canViewDeleted) {
  const source = await TDocument.findOne(documentId);
  // The pending snapshot predates deletion. Fall back to the ordinary
  // redacted response before resolving any pending attachments.
  if (!source || (source.isDeleted && !canViewDeleted)) return null;
  const { id, modifiedDocJson, identifierPdfPageOffset, cave } = source;
  if (modifiedDocJson === null) return null;

  const {
    // reviewerId,
    documentData,
    descriptionData,
    newFiles,
    modifiedFiles,
    deletedFiles,
  } = modifiedDocJson;

  const populatedDoc = await DocumentService.populateJSON(
    documentId,
    documentData
  );
  populatedDoc.isDeleted = source.isDeleted;
  populatedDoc.descriptions = [descriptionData];
  // A document update leaves the cave to the cave linking endpoint, so the
  // pending change has none: keep the stored cave to resolve the link (#1735).
  if (documentData.cave === undefined && cave)
    populatedDoc.cave = await TCave.findOne(cave);
  await DocumentService.setAttachedTo(populatedDoc);
  // An offset the modification does not change keeps its stored value; an
  // explicit clear is stored as null and shown as such (#1936).
  if (documentData.identifierPdfPageOffset === undefined)
    populatedDoc.identifierPdfPageOffset = identifierPdfPageOffset;

  // Files retrieval
  const filesCriterias = {
    document: id,
    isValidated: true,
  };
  // Don't retrieve files which are modified, new or deleted (because we already have them).
  // New are those which have isValidated = false
  const filesToIgnore = [].concat(
    newFiles ?? [],
    modifiedFiles ?? [],
    deletedFiles ?? []
  );
  if (filesToIgnore.length > 0) {
    const filesToIgnoreId = filesToIgnore.map((file) => file.id);
    filesCriterias.id = { '!=': filesToIgnoreId };
  }

  populatedDoc.files = await TFile.find(filesCriterias);
  // The pending change only holds what it modifies or deletes: complete it
  // with the stored file, so an omitted pdfPageOffset shows its current value
  // (#1936) and a deleted file keeps its stored isPanorama (#2007).
  const changedFiles = [
    ...(newFiles ?? []),
    ...(modifiedFiles ?? []),
    ...(deletedFiles ?? []),
  ];
  const storedChangedFiles =
    changedFiles.length > 0
      ? await TFile.find({
          id: changedFiles.map((f) => Number(f.id)),
          document: id,
        })
      : [];
  const storedById = new Map(storedChangedFiles.map((f) => [f.id, f]));
  // Pending edits capture the upload before its asynchronous poster exists.
  // Only refresh server-owned paths, leaving the submitted metadata intact.
  populatedDoc.newFiles = newFiles?.map((file) => {
    const stored = storedById.get(Number(file.id));
    if (!stored || stored.path !== file.path) return file;
    const { thumbnailSmall, thumbnailMedium, thumbnailLarge } = stored;
    return { ...file, thumbnailSmall, thumbnailMedium, thumbnailLarge };
  });
  const withStored = (f) => ({ ...storedById.get(Number(f.id)), ...f });
  populatedDoc.modifiedFiles = modifiedFiles?.map(withStored);
  populatedDoc.deletedFiles = deletedFiles?.map(withStored);

  // The proposed snapshot holds no moderation metadata: the preview keeps the
  // status of the stored document, pending or modificationPending (#2005).
  await DrawingService.setCounts([
    ...populatedDoc.files,
    ...(populatedDoc.modifiedFiles ?? []),
    ...(populatedDoc.deletedFiles ?? []),
  ]);
  await DocumentService.setValidationStatuses([source]);
  populatedDoc.validationStatus = source.validationStatus;

  return populatedDoc;
}

module.exports = async (req, res) => {
  const documentId = Number(req.param('id'));

  const canViewDeleted = RightService.canViewDeleted(req.token?.groups);

  const { value: requireUpdate, error: requireUpdateError } = readBoolParam(
    req,
    'requireUpdate',
    false
  );
  if (requireUpdateError) return res.badRequest(requireUpdateError);

  let document;
  // Get the modified document
  if (requireUpdate)
    document = await getModifiedDocumentData(documentId, canViewDeleted);

  // Get the base document
  if (!document)
    document = await DocumentService.getPopulatedDocument(documentId);

  const params = {
    controllerMethod: 'DocumentController.find',
    searchedItem: `Document of id ${documentId}`,
  };
  if (!document) return res.notFound(`${params.searchedItem} not found`);

  if (document.isDeleted) {
    document = {
      ...document,
      ...toDocumentDescriptions(document.descriptions),
    };
  }

  return ControllerService.treatAndConvert(
    req,
    null,
    document,
    params,
    res,
    document.isDeleted && !canViewDeleted ? toDeletedEntity : toDocument
  );
};
