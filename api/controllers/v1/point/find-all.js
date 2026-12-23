const ControllerService = require('../../../services/ControllerService');
const DocumentService = require('../../../services/DocumentService');
const PointService = require('../../../services/PointService');
const { toSimplePoint } = require('../../../services/mapping/converters');
const readPageParams = require('../../../utils/readPageParams');

// Search the non-deleted points; every filter is optional and they combine
// (PointService.readSearchParams()).
module.exports = async (req, res) => {
  const pagination = readPageParams(req.param('page'), req.param('size'));
  if (pagination.error) return res.badRequest(pagination.error);
  const { page, size, skip } = pagination;

  const { filters, error } = PointService.readSearchParams(req);
  if (error) return res.badRequest(error);

  // Sorted by id, unique: a page always holds the same points.
  const { points, total } = await PointService.searchPoints(filters, {
    skip,
    limit: size,
  });
  const documentCounts = await DocumentService.countByPointIds(
    points.map((point) => point.id)
  );

  return ControllerService.treatAndConvert(
    req,
    null,
    points,
    {
      controllerMethod: 'PointController.findAll',
      searchedItem: 'All points',
    },
    res,
    (data) => ({
      points: data.map((point) => ({
        ...toSimplePoint(point),
        documentCount: documentCounts.get(point.id) ?? 0,
      })),
      page,
      size,
      total,
    })
  );
};
