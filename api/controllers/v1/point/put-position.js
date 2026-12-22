const DrawingService = require('../../../services/DrawingService');
const PointService = require('../../../services/PointService');
const { toPointPosition } = require('../../../services/mapping/converters');

module.exports = async (req, res) => {
  const result = await DrawingService.write(
    Number(req.params.id),
    Number(req.params.fileId),
    req.body ?? {}
  );
  if (result.error) return res.badRequest(result.error);
  if (result.notFound) return res.notFound('Point or drawing not found.');
  const [position] = await PointService.withDocumentSummaries([
    result.position,
  ]);
  return res.ok(toPointPosition(position));
};
