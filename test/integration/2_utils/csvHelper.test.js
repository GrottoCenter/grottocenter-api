const should = require('should');
const {
  getOrCreateAuthor,
  getCreator,
} = require('../../../api/utils/csvHelper');

describe('csvHelper', () => {
  const createdIds = [];

  afterEach(async () => {
    await TCaver.destroy({ id: createdIds });
    createdIds.length = 0;
  });

  describe('getOrCreateAuthor()', () => {
    it('should find the author it created when the name has a trailing space', async () => {
      const row = { 'dct:rights/cc:attributionName': 'Csvhelper Trailing ' };

      const firstId = await getOrCreateAuthor(row);
      createdIds.push(firstId);
      const secondId = await getOrCreateAuthor(row);
      createdIds.push(secondId);

      should(secondId).equal(firstId);
      should(await TCaver.findOne(firstId)).match({
        nickname: 'Csvhelper Trailing',
        name: 'Csvhelper',
        surname: 'Trailing',
      });
    });
  });

  describe('getCreator()', () => {
    it('should find the creator it created when the URL fragment ends with an underscore', async () => {
      const creator = 'https://ontology.uis-speleo.org/example/#Csvcreator_';

      const first = await getCreator(creator);
      createdIds.push(first.id);
      const second = await getCreator(creator);
      createdIds.push(second.id);

      should(second.id).equal(first.id);
      should(first.nickname).equal('Csvcreator');
    });
  });
});
