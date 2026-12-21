const ControllerService = require('../../../services/ControllerService');
const EntranceService = require('../../../services/EntranceService');
const RightService = require('../../../services/RightService');
const { toEntranceDuplicate } = require('../../../services/mapping/converters');
const { toListFromController } = require('../../../services/mapping/utils');
const {
  VALIDATION_ERROR,
  validateSortParams,
} = require('../../../utils/validateSortParams');

const SORTABLE_COLUMNS = ['id', 'dateInscription'];

module.exports = async (req, res) => {
  const hasRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  if (!hasRight) {
    return res.forbidden(
      'You are not authorized to find all entrance duplicates.'
    );
  }

  const sortResult = validateSortParams(req, res, SORTABLE_COLUMNS, {
    sortParam: 'sortBy',
    orderParam: 'orderBy',
    defaultSort: 'dateInscription',
  });
  if (sortResult === VALIDATION_ERROR) return null;
  const sort = `${sortResult.sort} ${sortResult.order.toUpperCase()}`;
  const limit = req.param('limit', 50);
  const skip = req.param('skip', 0);

  const duplicates = await TEntranceDuplicate.find()
    .skip(skip)
    .limit(limit)
    .sort(sort)
    .populate('author');
  const totalNb = await TEntranceDuplicate.count();

  const visibleDuplicates = await EntranceService.hideSensitiveDuplicateContent(
    duplicates,
    req.token.groups
  );

  const params = {
    controllerMethod: 'EntranceDuplicateController.findAll',
    limit,
    searchedItem: 'Entrance duplicates',
    skip,
    total: totalNb,
    url: req.originalUrl,
  };

  return ControllerService.treatAndConvert(
    req,
    null,
    visibleDuplicates,
    params,
    res,
    (data, meta) =>
      toListFromController('duplicates', data, toEntranceDuplicate, { meta })
  );
};
