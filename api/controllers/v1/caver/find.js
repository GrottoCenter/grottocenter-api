const CaverService = require('../../../services/CaverService');
const ControllerService = require('../../../services/ControllerService');
const DocumentService = require('../../../services/DocumentService');
const RightService = require('../../../services/RightService');
const { toCaver } = require('../../../services/mapping/converters');

module.exports = async (req, res) => {
  const caverId = Number(req.params.id);

  const params = { searchedItem: `Caver of id ${caverId}` };

  const isAdmin =
    req.token &&
    RightService.hasGroup(req.token.groups, RightService.G.ADMINISTRATOR);

  const caverFound = await CaverService.getCaver(caverId, {
    withAccountDetails: Boolean(isAdmin),
  });
  if (!caverFound)
    return res.notFound({ error: `${params.searchedItem} not found` });

  caverFound.documents = await DocumentService.getDocumentsForCitation(
    caverFound.documents.map((d) => d.id)
  );

  res.set('Cache-Control', 'private, no-store');
  return ControllerService.treatAndConvert(
    req,
    null,
    caverFound,
    params,
    res,
    (source, meta) => toCaver(source, { ...meta, isAdmin })
  );
};
