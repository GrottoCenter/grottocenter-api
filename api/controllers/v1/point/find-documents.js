const ControllerService = require('../../../services/ControllerService');
const PointService = require('../../../services/PointService');
const { toSimpleDocument } = require('../../../services/mapping/converters');
const readPageParams = require('../../../utils/readPageParams');

// The documents attached to a point, distinct from the documents it is drawn
// on (GET /points/:id/positions).
module.exports = async (req, res) => {
  const pointId = Number(req.param('id'));

  const pagination = readPageParams(req.param('page'), req.param('size'));
  if (pagination.error) return res.badRequest(pagination.error);
  const { page, size, skip } = pagination;

  // Same visibility as GET /points/:id.
  const point = await TPoint.findOne({ id: pointId });
  if (
    !point ||
    (point.isDeleted && !PointService.canManageDeletedPoints(req.token?.groups))
  ) {
    return res.notFound({ message: `Point of id ${pointId} not found.` });
  }

  const { documents, total } = await PointService.getPointDocuments(pointId, {
    skip,
    limit: size,
  });

  return ControllerService.treatAndConvert(
    req,
    null,
    documents,
    {
      controllerMethod: 'PointController.findDocuments',
      searchedItem: `Documents of the point of id ${pointId}`,
    },
    res,
    (data) => ({ documents: data.map(toSimpleDocument), page, size, total })
  );
};
