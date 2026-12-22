const ControllerService = require('../../../services/ControllerService');
const DocumentService = require('../../../services/DocumentService');
const { toDocument } = require('../../../services/mapping/converters');
const FileService = require('../../../services/FileService');
const {
  TYPES_ALLOWING_ISSUE,
} = require('../../../../config/constants/document');

module.exports = async (req, res) => {
  // Validate required language fields
  const hasDescriptionLanguage = Boolean(
    req.body.titleAndDescriptionLanguage?.id ?? req.body.mainLanguage
  );
  if (!hasDescriptionLanguage) {
    return res.badRequest(
      'Missing required field: titleAndDescriptionLanguage.'
    );
  }

  const documentData = await DocumentService.getConvertedDataFromClient(
    req.body
  );
  const descriptionData = DocumentService.getDescriptionDataFromClient(
    req.body,
    req.token.id
  );

  // Overlong strings would fail Waterline's validation with a 500 (#1903)
  const lengthErrors = DocumentService.validateFieldLengths(
    documentData,
    descriptionData
  );
  if (lengthErrors.length > 0) {
    return res.badRequest({
      message: lengthErrors.map((e) => e.message).join(' '),
      errors: lengthErrors,
    });
  }

  // Validate that the issue field is only set for types that support it
  if (
    documentData.issue != null &&
    !TYPES_ALLOWING_ISSUE.includes(documentData.type)
  ) {
    return res.badRequest(
      'The "issue" field is only allowed for documents of type Book or Issue. ' +
        'Articles should be linked to a parent document of type Issue instead.'
    );
  }

  // PDF page offsets are checked before anything is written (#1936)
  const identifierOffset = DocumentService.resolveIdentifierPdfPageOffset(
    req.body.identifierPdfPageOffset,
    documentData
  );
  if (identifierOffset.error) return res.badRequest(identifierOffset.error);
  const uploadedFiles = req.files?.files ?? [];
  if (
    Object.values(req.body.newFilesMetadata ?? {}).some(
      (entry) =>
        entry?.positionStrategy !== undefined ||
        entry?.replacesFileId !== undefined
    )
  ) {
    return res.badRequest('File replacement metadata is only valid on update.');
  }
  const newFileOffsets = await DocumentService.readNewFileOffsets(
    req.body.newFilesMetadata,
    uploadedFiles
  );
  if (newFileOffsets.error) return res.badRequest(newFileOffsets.error);
  // Panorama flags are read from the original files, before any write (#2007)
  const newFilePanoramas = await DocumentService.readNewFilePanoramas(
    req.body.newFilesMetadata,
    uploadedFiles
  );
  if (newFilePanoramas.error)
    return res.badRequest(
      DocumentService.toBadRequestBody(req, newFilePanoramas)
    );

  const cleanedData = {
    ...documentData,
    identifierPdfPageOffset: identifierOffset.value,
    author: req.token.id,
    dateInscription: new Date(),
  };

  const createdDocument = await DocumentService.createDocument(
    req,
    cleanedData,
    descriptionData
  );
  const errorFiles = [];
  if (uploadedFiles.length > 0) {
    try {
      await Promise.all(
        uploadedFiles.map(async (file, index) => {
          await FileService.document.create(
            file,
            createdDocument.id,
            false,
            true,
            null,
            newFileOffsets.offsets[index],
            newFilePanoramas.panoramas[index]
          );
        })
      );
    } catch (err) {
      errorFiles.push({
        fileName: err.fileName,
        error: err.message,
      });
    }
  }

  const newDoc = await ControllerService.populateCreated(
    createdDocument,
    DocumentService.getPopulatedDocument,
    'DocumentController.create'
  );

  const out = {
    document: toDocument(newDoc),
    status:
      errorFiles.length > 0
        ? {
            errorCode: 'FileNotImported',
            errorString: 'Some files were not imported.',
            content: errorFiles,
          }
        : undefined,
  };

  return ControllerService.treat(
    req,
    null,
    out,
    { controllerMethod: 'DocumentController.create' },
    res
  );
};
