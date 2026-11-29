const BibliographicMetadataService = require('../../../services/BibliographicMetadataService');
const ControllerService = require('../../../services/ControllerService');
const MarcConvertorService = require('../../../services/MarcConvertorService');
const readIdListParam = require('../../../utils/readIdListParam');

// Each id is converted to MARC in the same request
const MAX_IDS_PER_REQUEST = 100;

/**
 * Get Bibliographic metadata by ID and format
 * GET /bibliographic-metadata/:id/format/:format
 *
 * `:id` is one id or up to 100 comma-separated ids; a malformed id or a longer list
 * answers 400. With several ids the answer is an array with one entry per requested id,
 * in the request order (a duplicated id appears twice). An id that does not exist gets
 * `{ id, metadata: null, format, country: null, error: 'Record not found' }`; the call answers 404 only when
 * none of the ids exists.
 */
module.exports = async (req, res) => {
  try {
    const { id, format } = req.params;

    if (!id || !format) {
      return res.badRequest({
        message: 'ID and format parameters are required',
      });
    }

    // Transform by the format selected: <marc>[-<country>], case-insensitive
    const [marcFormat, country] = format.toLowerCase().split('-');

    const supportedFormats = MarcConvertorService.getSupportedFormats();
    if (!supportedFormats.includes(marcFormat)) {
      return res.badRequest({
        message: `Unsupported format: ${format.split('-')[0]}. Supported formats: ${supportedFormats.join(
          ', '
        )}`,
      });
    }

    const { ids, error } = readIdListParam(id, MAX_IDS_PER_REQUEST);
    if (error) return res.badRequest({ message: error });

    const isMultipleIds = ids.length > 1;
    const bibliographicMetadata =
      await BibliographicMetadataService.getMetadata(ids);

    if (!bibliographicMetadata || bibliographicMetadata.length === 0) {
      return res.notFound({
        message: `Record with ID ${id} not found`,
      });
    }

    // One entry per requested id, in the request order: a client pairs the
    // records with the ids it sent. The database returns each record once and
    // in no particular order, and nothing for an unknown id.
    const documentsById = new Map(
      bibliographicMetadata.map((document) => [document.id, document])
    );
    const convertedById = new Map();
    await Promise.all(
      [...documentsById.values()].map(async (document) => {
        const [marcRecord, countrySelected] =
          await MarcConvertorService.documentToMarc(
            document,
            marcFormat,
            country
          );
        convertedById.set(document.id, {
          id: document.id,
          metadata: marcRecord,
          format: marcFormat,
          country: countrySelected,
        });
      })
    );
    const response = ids.map(
      (requestedId) =>
        convertedById.get(requestedId) || {
          id: requestedId,
          metadata: null,
          format: marcFormat,
          country: null,
          error: 'Record not found',
        }
    );

    const params = {
      controllerMethod: 'RecordController.getRecordByFormat',
      searchedItem: `Record ${id} in format ${format}`,
      notFoundMessage: `Record ${id} not found in format ${format}`,
    };

    // Return an array only if several ids were requested
    return ControllerService.treat(
      req,
      null,
      isMultipleIds ? response : response[0],
      params,
      res
    );
  } catch (error) {
    sails.log.error('Error in get-record-format controller:', error);
    return res.serverError({
      message: 'Internal server error while converting the record',
      error: error.message,
    });
  }
};
