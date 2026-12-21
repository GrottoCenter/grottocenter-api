const LocationService = require('../../../services/LocationService');
const RelevanceService = require('../../../services/RelevanceService');

module.exports = async (req, res) => {
  const id = Number(req.params.id);
  const direction = Number(req.body.direction);

  // An unknown location is left to moveRelevance, which answers 404.
  const location = await TLocation.findOne({
    where: { id },
    select: ['entrance'],
  });
  if (
    location &&
    (await LocationService.isHiddenFrom(location.entrance, req.token.groups))
  ) {
    return res.forbidden(
      'You are not authorized to reorder the locations of a sensitive entrance.'
    );
  }

  try {
    const result = await RelevanceService.moveRelevance(
      'location',
      id,
      direction
    );
    return res.ok(result);
  } catch (err) {
    if (err.status === 404) return res.notFound({ message: err.message });
    return res.badRequest({ message: err.message });
  }
};
