const DrawingService = require('../../../services/DrawingService');

module.exports = async (req, res) => {
  if (req.query.pageNumber !== undefined && req.query.pageNumber !== '1')
    return res.badRequest('Only page 1 is supported.');
  const data = await DrawingService.read(Number(req.params.fileId));
  return data ? res.ok(data) : res.notFound('Drawing not found.');
};
