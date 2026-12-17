const ControllerService = require('../../../services/ControllerService');
const SearchService = require('../../../services/SearchService');
const {
  handleTypesenseError,
} = require('../../../services/TypesenseErrorService');
const { toSearchResult } = require('../../../services/mapping/converters');
const readBoolParam = require('../../../utils/readBoolParam');
const readSearchFilter = require('../../../utils/readSearchFilter');

module.exports = async (req, res) => {
  const query = req.param('query');
  if (!query) {
    res.badRequest('You must provide a query');
    return;
  }
  const entities = req.param('entities');

  if (entities !== undefined && !Array.isArray(entities)) {
    res.badRequest('entities must be an array of entity names');
    return;
  }

  const {
    value: includePendingDocuments,
    error: includePendingDocumentsError,
  } = readBoolParam(req, 'includePendingDocuments', false);
  if (includePendingDocumentsError) {
    res.badRequest(includePendingDocumentsError);
    return;
  }

  const { filter, error: filterError } = readSearchFilter(req);
  if (filterError) {
    res.badRequest(filterError);
    return;
  }

  // Search on multiple entities but with no pagging and sort
  let results;
  try {
    results = await SearchService.multiCollectionsSearch({
      query,
      entities,
      filter,
      includePendingDocuments,
    });
  } catch (error) {
    if (handleTypesenseError(res, error)) return;
    throw error;
  }

  ControllerService.treatAndConvert(
    req,
    undefined,
    results,
    {},
    res,
    toSearchResult
  );
};
