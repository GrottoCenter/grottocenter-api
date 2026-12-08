const ControllerService = require('../../../services/ControllerService');
const PointService = require('../../../services/PointService');
const RightService = require('../../../services/RightService');
const { toPoint } = require('../../../services/mapping/converters');
const readBoolParam = require('../../../utils/readBoolParam');

module.exports = async (req, res) => {
  if (!PointService.canManageDeletedPoints(req.token.groups)) {
    return res.forbidden('You are not authorized to delete a point.');
  }

  // Read before any write: an invalid value must not leave a half-done delete.
  const { value: isPermanent, error: isPermanentError } = readBoolParam(
    req,
    'isPermanent',
    false
  );
  if (isPermanentError) return res.badRequest(isPermanentError);
  if (
    isPermanent &&
    !RightService.hasGroup(req.token.groups, RightService.G.ADMINISTRATOR)
  ) {
    return res.forbidden(
      'You are not authorized to permanently delete a point.'
    );
  }

  const pointId = Number(req.param('id'));
  const notFound = () =>
    res.notFound({ message: `Point of id ${pointId} not found.` });

  let deletedPoint;
  if (isPermanent) {
    // Read before the row is gone, as the other permanent deletes do.
    deletedPoint = await PointService.getPopulatedPoint(pointId);
    if (!deletedPoint) return notFound();
    const result = await PointService.permanentlyDeletePoint(pointId);
    if (result.notFound) return notFound();
    if (result.conflict) {
      return res.conflict(
        sails.helpers.formatStructuredError(
          req,
          'This point cannot be permanently deleted while observations, riggings or histories reference it: reassign or delete them first. Nothing was deleted.',
          'E_POINT_HAS_DEPENDENCIES',
          result.conflict
        )
      );
    }
    // What the response describes is what the delete left: positions,
    // descriptions and names removed, documents detached.
    Object.assign(deletedPoint, {
      isDeleted: true,
      positions: [],
      positionCount: 0,
      documents: [],
      descriptions: [],
      descriptionCount: 0,
      names: [],
    });
  } else {
    const result = await PointService.softDeletePoint(pointId, req.token.id);
    if (result.notFound) return notFound();
    deletedPoint = await PointService.getPopulatedPoint(pointId);
  }

  return ControllerService.treatAndConvert(
    req,
    null,
    deletedPoint,
    {
      controllerMethod: 'PointController.delete',
      searchedItem: `Point of id ${pointId}`,
    },
    res,
    toPoint
  );
};
