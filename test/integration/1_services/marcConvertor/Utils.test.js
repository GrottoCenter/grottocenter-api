const should = require('should');
const Utils = require('../../../../api/services/marcConvertor/Utils');

describe('marcConvertor/Utils', () => {
  describe('extractIdentifier', () => {
    it('should extract identifier by type', () => {
      const identifiers = [
        'isbn:123456',
        'issn:789012',
        'url:http://example.com',
      ];
      should(Utils.extractIdentifier(identifiers, 'isbn')).equal('123456');
      should(Utils.extractIdentifier(identifiers, 'issn')).equal('789012');
      should(Utils.extractIdentifier(identifiers, 'url')).equal(
        'http://example.com'
      );
    });

    it('should return null if identifier not found', () => {
      const identifiers = ['isbn:123456'];
      should(Utils.extractIdentifier(identifiers, 'doi')).be.null();
    });

    it('should return null if identifiers is null', () => {
      should(Utils.extractIdentifier(null, 'isbn')).be.null();
    });

    it('should return null if identifiers is not an array', () => {
      should(Utils.extractIdentifier('not-array', 'isbn')).be.null();
    });
  });

  describe('formatDateForMarc', () => {
    it('should format date correctly', () => {
      const date = new Date('2024-03-15T10:30:45');
      const formatted = Utils.formatDateForMarc(date);
      should(formatted).match(/^20240315\d{6}\.0$/);
    });

    it('should handle string date', () => {
      const formatted = Utils.formatDateForMarc('2024-01-01T00:00:00');
      should(formatted).match(/^20240101\d{6}\.0$/);
    });
  });

  describe('getFileFormat', () => {
    it('should return correct format for pdf', () => {
      should(Utils.getFileFormat('document.pdf')).equal('application/pdf');
    });

    it('should return correct format for xml', () => {
      should(Utils.getFileFormat('data.xml')).equal('application/xml');
    });

    it('should return correct format for doc', () => {
      should(Utils.getFileFormat('file.doc')).equal('application/msword');
    });

    it('should return correct format for docx', () => {
      should(Utils.getFileFormat('file.docx')).equal(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    });

    it('should return null for unknown format', () => {
      should(Utils.getFileFormat('file.unknown')).be.null();
    });

    it('should handle uppercase extensions', () => {
      should(Utils.getFileFormat('document.PDF')).equal('application/pdf');
    });
  });

  describe('classifyCoverage', () => {
    it('should classify two letters as an ISO 3166-1 alpha-2 country', () => {
      should(Utils.classifyCoverage('FR')).eql({ kind: 'country', code: 'FR' });
      should(Utils.classifyCoverage('us')).eql({ kind: 'country', code: 'US' });
    });

    it('should classify XX-... as an ISO 3166-2 subdivision', () => {
      should(Utils.classifyCoverage('FR-ARA')).eql({
        kind: 'subdivision',
        code: 'FR-ARA',
      });
      should(Utils.classifyCoverage('FR-75')).eql({
        kind: 'subdivision',
        code: 'FR-75',
      });
      should(Utils.classifyCoverage(' us-ca ')).eql({
        kind: 'subdivision',
        code: 'US-CA',
      });
    });

    it('should return null for anything else', () => {
      should(Utils.classifyCoverage('FRA')).be.null();
      should(Utils.classifyCoverage('Coverage')).be.null();
      should(Utils.classifyCoverage('FR-')).be.null();
      should(Utils.classifyCoverage('')).be.null();
      should(Utils.classifyCoverage(null)).be.null();
    });
  });

  describe('determineBibliographicLevel', () => {
    it('should return s for collection', () => {
      should(Utils.determineBibliographicLevel('collection')).equal('s');
      should(Utils.determineBibliographicLevel('COLLECTION')).equal('s');
    });

    it('should return a for article', () => {
      should(Utils.determineBibliographicLevel('article')).equal('a');
      should(Utils.determineBibliographicLevel('ARTICLE')).equal('a');
    });

    it('should return m for other types', () => {
      should(Utils.determineBibliographicLevel('book')).equal('m');
      should(Utils.determineBibliographicLevel('report')).equal('m');
      should(Utils.determineBibliographicLevel('unknown')).equal('m');
    });

    it('should return m without a type', () => {
      should(Utils.determineBibliographicLevel(null)).equal('m');
      should(Utils.determineBibliographicLevel(undefined)).equal('m');
    });
  });

  describe('determineTypeDocument', () => {
    it('should return a for text types', () => {
      should(Utils.determineTypeDocument(['text'])).equal('a');
      should(Utils.determineTypeDocument(['article'])).equal('a');
      should(Utils.determineTypeDocument(['book'])).equal('a');
      should(Utils.determineTypeDocument(['report'])).equal('a');
    });

    it('should return e for map types', () => {
      should(Utils.determineTypeDocument(['map'])).equal('e');
      should(Utils.determineTypeDocument(['topographic drawing'])).equal('e');
      should(Utils.determineTypeDocument(['topographic data'])).equal('e');
    });

    it('should return g for moving image', () => {
      should(Utils.determineTypeDocument(['moving image'])).equal('g');
    });

    it('should return i for sound', () => {
      should(Utils.determineTypeDocument(['sound'])).equal('i');
    });

    it('should return k for image', () => {
      should(Utils.determineTypeDocument(['image'])).equal('k');
      should(Utils.determineTypeDocument(['still image'])).equal('k');
    });

    it('should return l for interactive resource', () => {
      should(Utils.determineTypeDocument(['interactive resource'])).equal('l');
      should(Utils.determineTypeDocument(['dataset'])).equal('l');
      should(Utils.determineTypeDocument(['software'])).equal('l');
    });

    it('should return a for collection, issue and authorization to publish', () => {
      should(Utils.determineTypeDocument(['collection'])).equal('a');
      should(Utils.determineTypeDocument(['issue'])).equal('a');
      should(Utils.determineTypeDocument(['authorization to publish'])).equal(
        'a'
      );
    });

    it('should return r for physical object', () => {
      should(Utils.determineTypeDocument(['physical object'])).equal('r');
    });

    it('should return a for unknown types', () => {
      should(Utils.determineTypeDocument(['unknown'])).equal('a');
    });

    it('should return null for null types', () => {
      should(Utils.determineTypeDocument(null)).be.null();
    });

    it('should return null for empty array', () => {
      should(Utils.determineTypeDocument([])).be.null();
    });

    it('should return null for non-array', () => {
      should(Utils.determineTypeDocument('not-array')).be.null();
    });

    it('should handle uppercase types', () => {
      should(Utils.determineTypeDocument(['TEXT'])).equal('a');
      should(Utils.determineTypeDocument(['MAP'])).equal('e');
    });
  });

  describe('getTypeWithListSets', () => {
    it('should extract type from listSets', () => {
      const listSets = ['set1', 'grottocenter:article'];
      should(Utils.getTypeWithListSets(listSets)).equal('article');
    });

    it('should return null if listSets is null', () => {
      should(Utils.getTypeWithListSets(null)).be.null();
    });

    it('should return null if listSets is not an array', () => {
      should(Utils.getTypeWithListSets('not-array')).be.null();
    });

    it('should return null if listSets has 1 or fewer elements', () => {
      should(Utils.getTypeWithListSets(['set1'])).be.null();
      should(Utils.getTypeWithListSets([])).be.null();
    });

    it('should handle uppercase in listSets', () => {
      const listSets = ['set1', 'grottocenter:ARTICLE'];
      should(Utils.getTypeWithListSets(listSets)).equal('article');
    });
  });

  describe('formatDateYYYYMMDD', () => {
    it('should format a date', () => {
      should(Utils.formatDateYYYYMMDD(new Date(2012, 2, 14))).equal('20120314');
    });
    it('should return null for a missing or invalid date', () => {
      should(Utils.formatDateYYYYMMDD(null)).be.null();
      should(Utils.formatDateYYYYMMDD('not a date')).be.null();
    });
  });

  describe('cleanText', () => {
    it('should trim, including trailing blank lines', () => {
      should(Utils.cleanText('text\n\n  ')).equal('text');
    });
    it('should strip control characters before trimming', () => {
      should(Utils.cleanText('foo \x1E')).equal('foo');
    });
    it('should drop a value made only of control characters', () => {
      should(Utils.cleanText('\x01')).be.null();
    });
    it('should return null when nothing is left', () => {
      should(Utils.cleanText(' \n ')).be.null();
      should(Utils.cleanText(null)).be.null();
    });
  });

  describe('cleanLanguages', () => {
    it('should drop the undefined language 000 and invalid codes', () => {
      should(Utils.cleanLanguages(['000', 'fre', 'FRE', 'x', ' eng '])).eql([
        'fre',
        'eng',
      ]);
    });
    it('should return an empty array for a non-array', () => {
      should(Utils.cleanLanguages(undefined)).eql([]);
    });
  });

  describe('splitName', () => {
    it('should split SURNAME Forename', () => {
      should(Utils.splitName('CAILLAULT Serge')).eql({
        surname: 'CAILLAULT',
        forename: 'Serge',
      });
    });
    it('should accept a forename written as initials', () => {
      should(Utils.splitName('MARTEL E.-A.')).eql({
        surname: 'MARTEL',
        forename: 'E.-A.',
      });
      should(Utils.splitName('DE JOLY R.')).eql({
        surname: 'DE JOLY',
        forename: 'R.',
      });
      should(Utils.splitName('DUPONT J.')).eql({
        surname: 'DUPONT',
        forename: 'J.',
      });
    });
    it('should accept two initials such as J.P.', () => {
      should(Utils.splitName('DUPONT J.P.')).eql({
        surname: 'DUPONT',
        forename: 'J.P.',
      });
    });
    it('should accept abbreviated hyphenated forenames', () => {
      should(Utils.splitName('DUPONT J.-Cl.')).eql({
        surname: 'DUPONT',
        forename: 'J.-Cl.',
      });
      should(Utils.splitName('DUPONT J.-P.-M.')).eql({
        surname: 'DUPONT',
        forename: 'J.-P.-M.',
      });
    });
    it('should not treat a dotted acronym as initials', () => {
      should(Utils.splitName('GSM C.A.F.')).be.null();
    });
    it('should keep a compound upper-case surname', () => {
      should(Utils.splitName('DE LA TOUR Jean Paul')).eql({
        surname: 'DE LA TOUR',
        forename: 'Jean Paul',
      });
    });
    it('should return null when the name has no such pattern', () => {
      should(Utils.splitName('speleo42')).be.null();
      should(Utils.splitName('SPELEO CLUB')).be.null();
      should(Utils.splitName('Serge Caillault')).be.null();
    });
    it('should not split an acronym followed by something that is not a forename', () => {
      should(Utils.splitName('CDS 74 Comité')).be.null();
    });
  });
});
