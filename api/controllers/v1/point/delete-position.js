const DrawingService = require('../../../services/DrawingService');

module.exports = async (req, res) => {
  if (req.query.pageNumber !== undefined && req.query.pageNumber !== '1')
    return res.badRequest('Only page 1 is supported.');
  const result = await DrawingService.write(
    Number(req.params.id),
    Number(req.params.fileId),
    null
  );
  if (result.error) return res.badRequest(result.error);
  return result.notFound ? res.notFound('Position not found.') : res.ok();
};
