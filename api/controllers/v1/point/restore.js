const ControllerService = require('../../../services/ControllerService');
const PointService = require('../../../services/PointService');
const { toPoint } = require('../../../services/mapping/converters');

module.exports = async (req, res) => {
  if (!PointService.canManageDeletedPoints(req.token.groups)) {
    return res.forbidden('You are not authorized to restore a point.');
  }

  const pointId = Number(req.param('id'));
  const { notFound } = await PointService.restorePoint(pointId, req.token.id);
  if (notFound) {
    return res.notFound({
      message: `Point of id ${pointId} not found or not deleted.`,
    });
  }

  const restoredPoint = await PointService.getPopulatedPoint(pointId);

  return ControllerService.treatAndConvert(
    req,
    null,
    restoredPoint,
    {
      controllerMethod: 'PointController.restore',
      searchedItem: `Point of id ${pointId}`,
    },
    res,
    (point) => toPoint(point, Boolean(req.token))
  );
};
