const ControllerService = require('../../../services/ControllerService');
const EntranceService = require('../../../services/EntranceService');
const RightService = require('../../../services/RightService');
const { toEntranceDuplicate } = require('../../../services/mapping/converters');

module.exports = async (req, res) => {
  const hasRight = RightService.hasGroup(
    req.token.groups,
    RightService.G.MODERATOR
  );
  if (!hasRight) {
    return res.forbidden(
      'You are not authorized to find an entrance duplicate.'
    );
  }

  const id = Number(req.param('id'));

  const duplicateFound =
    await TEntranceDuplicate.findOne(id).populate('author');
  if (!duplicateFound) {
    return res.badRequest(`Could not find duplicate with id ${id}.`);
  }

  duplicateFound.entrance = await TEntrance.findOne(duplicateFound.entrance)
    .populate('author')
    .populate('cave')
    .populate('names')
    .populate('descriptions')
    .populate('geology')
    .populate('locations')
    .populate('documents')
    .populate('riggings')
    .populate('comments');

  // Coordinates and location text of a sensitive entrance are for
  // Administrators only, as on GET /entrances/:id.
  const isHidden = EntranceService.isDuplicateContentHidden(
    req.token.groups,
    duplicateFound.entrance?.isSensitive,
    duplicateFound.content
  );
  const content = isHidden
    ? EntranceService.withoutDuplicateLocationData(duplicateFound.content)
    : duplicateFound.content;

  // Populate the duplicate
  const duplicateEntrance = content.entrance;
  const { description, location, name } = content.nameDescLoc;
  const popDuplicate = await EntranceService.populateJSON(duplicateEntrance);
  if (isHidden) {
    popDuplicate.locations = [];
    // The cave's own (deprecated) coordinates are those of its entrances
    if (popDuplicate.cave) {
      popDuplicate.cave = {
        ...popDuplicate.cave,
        latitude: null,
        longitude: null,
      };
    }
  }
  if (description) {
    description.author = await TCaver.findOne(description.author);
    popDuplicate.descriptions = [description];
  }
  if (location) {
    popDuplicate.locations = [location];
  }
  if (name) {
    name.name = name.text;
    popDuplicate.names = [name];
  }

  duplicateFound.content = popDuplicate;

  return ControllerService.treatAndConvert(
    req,
    null,
    duplicateFound,
    { searchedItem: `Entrance Duplicate of id ${duplicateFound.id}` },
    res,
    toEntranceDuplicate
  );
};
