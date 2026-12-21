/**
 * Unit tests for the CSV Parser service.
 *
 * Covers specific edge cases: empty files, encoding errors, quoted fields,
 * delimiter detection, headerRow handling, skipLastRows, and locale-aware
 * delimiter forcing.
 */
const should = require('should');
const Parser = require('../../../../api/services/observation-import/Parser');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Convert a plain string to a Buffer (UTF-8 by default). */
const toBuffer = (str, encoding = 'utf8') => Buffer.from(str, encoding);

/** Minimal valid profile with no excluded columns and no header. */
const baseProfile = () => ({
  columnMappings: [
    { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
    { columnIndex: 1, role: 'measurement', sensorConfigurationId: 5 },
  ],
});

// ---------------------------------------------------------------------------
// Error cases
// ---------------------------------------------------------------------------

describe('Parser', () => {
  describe('empty / whitespace-only file', () => {
    it('should throw when the file contains only whitespace/newlines', () => {
      const buf = toBuffer('   \n  \n\t\n');
      should(() => Parser.parse(buf, baseProfile())).throw(
        /no parseable data/i
      );
    });

    it('should throw for a completely empty buffer', () => {
      const buf = toBuffer('');
      should(() => Parser.parse(buf, baseProfile())).throw(
        /no parseable data/i
      );
    });
  });

  describe('header-only file (no data rows)', () => {
    it('should throw when the file has only a header row and no data rows', () => {
      const buf = toBuffer('timestamp,value\n');
      const profile = { ...baseProfile(), headerRow: 1 };
      should(() => Parser.parse(buf, profile)).throw(/no parseable data/i);
    });

    it('should throw when skipLastRows removes all data rows', () => {
      const buf = toBuffer('ts,val\n2024-01-01,21.5\n');
      const profile = { ...baseProfile(), headerRow: 1, skipLastRows: 1 };
      should(() => Parser.parse(buf, profile)).throw(/no parseable data/i);
    });

    it('should throw when skipLastRows is larger than the number of data rows', () => {
      const buf = toBuffer('ts,val\na,1\nb,2\n');
      const profile = { ...baseProfile(), headerRow: 1, skipLastRows: 3 };
      should(() => Parser.parse(buf, profile)).throw(/no parseable data/i);
    });
  });

  describe('encoding errors', () => {
    it('should throw for an unsupported encoding string like utf-99', () => {
      const buf = toBuffer('a,b\n1,2\n');
      const profile = { ...baseProfile(), encoding: 'utf-99' };
      should(() => Parser.parse(buf, profile)).throw(/unsupported encoding/i);
    });

    it('should throw for an unsupported encoding string like utf16', () => {
      const buf = toBuffer('a,b\n1,2\n');
      const profile = { ...baseProfile(), encoding: 'utf16' };
      should(() => Parser.parse(buf, profile)).throw(/unsupported encoding/i);
    });
  });

  describe('headerRow out of range', () => {
    it('should throw when headerRow exceeds the total number of lines', () => {
      const buf = toBuffer('ts,val\n2024-01-01,21.5\n');
      const profile = { ...baseProfile(), headerRow: 10 };
      should(() => Parser.parse(buf, profile)).throw(/headerRow.*exceeds/i);
    });

    it('should throw when headerRow equals the total lines but leaves no data rows', () => {
      // headerRow = 2, file has exactly 2 lines → data rows = 0
      const buf = toBuffer('row1\nrow2\n');
      const profile = { ...baseProfile(), headerRow: 2 };
      // 2 lines, headerRow=2 is valid range but leaves no data → no parseable data
      should(() => Parser.parse(buf, profile)).throw(/no parseable data/i);
    });
  });

  // -------------------------------------------------------------------------
  // Correct parsing
  // -------------------------------------------------------------------------

  describe('quoted fields', () => {
    it('should handle a quoted field containing the delimiter (comma)', () => {
      const buf = toBuffer('"hello, world",42\n');
      const { rows } = Parser.parse(buf, baseProfile());
      should(rows).have.length(1);
      should(rows[0][0]).equal('hello, world');
      should(rows[0][1]).equal('42');
    });

    it('should handle a quoted field containing the delimiter (tab)', () => {
      const buf = toBuffer('"hello\tworld"\t42\n');
      const profile = { ...baseProfile() };
      const { rows } = Parser.parse(buf, profile);
      should(rows).have.length(1);
      should(rows[0][0]).equal('hello\tworld');
      should(rows[0][1]).equal('42');
    });

    it('should handle escaped quotes inside quoted fields: say ""hello""', () => {
      const buf = toBuffer('"say ""hello""",42\n');
      const { rows } = Parser.parse(buf, baseProfile());
      should(rows).have.length(1);
      should(rows[0][0]).equal('say "hello"');
    });

    it('should handle a field that is just an escaped quote ""', () => {
      const buf = toBuffer('"",42\n');
      const { rows } = Parser.parse(buf, baseProfile());
      should(rows[0][0]).equal('');
    });
  });

  describe('French locale: semicolon delimiter detected', () => {
    it('should detect semicolons as delimiter for French locale data', () => {
      const buf = toBuffer(
        '2024-01-01 00:00:00;21,5\n2024-01-01 00:15:00;21,7\n'
      );
      const profile = { ...baseProfile(), numberLocale: 'fr' };
      const { rows } = Parser.parse(buf, profile);
      should(rows).have.length(2);
      should(rows[0][0]).equal('2024-01-01 00:00:00');
      should(rows[0][1]).equal('21,5'); // raw string, not parsed as number
      should(rows[1][1]).equal('21,7');
    });
  });

  describe('English locale: comma delimiter detected', () => {
    it('should detect commas as delimiter for en locale', () => {
      const buf = toBuffer('2024-01-01,21.5\n2024-01-01,21.7\n');
      const profile = { ...baseProfile(), numberLocale: 'en' };
      const { rows } = Parser.parse(buf, profile);
      should(rows).have.length(2);
      should(rows[0][0]).equal('2024-01-01');
      should(rows[0][1]).equal('21.5');
    });
  });

  describe('tab delimiter auto-detection', () => {
    it('should detect tabs as delimiter when tabs dominate', () => {
      const buf = toBuffer('2024-01-01\t21.5\n2024-01-02\t22.0\n');
      const { rows } = Parser.parse(buf, baseProfile());
      should(rows).have.length(2);
      should(rows[0][0]).equal('2024-01-01');
      should(rows[0][1]).equal('21.5');
    });
  });

  describe('headerRow handling', () => {
    it('should extract header labels and return only data rows after headerRow', () => {
      const csv = 'ts,val\n2024-01-01,21.5\n2024-01-02,22.0\n';
      const buf = toBuffer(csv);
      const profile = { ...baseProfile(), headerRow: 1 };
      const { rows, headerLabels } = Parser.parse(buf, profile);
      should(headerLabels).deepEqual(['ts', 'val']);
      should(rows).have.length(2);
      should(rows[0][0]).equal('2024-01-01');
    });

    it('should skip rows before headerRow', () => {
      const csv = 'metadata line\nts,val\n2024-01-01,21.5\n';
      const buf = toBuffer(csv);
      const profile = { ...baseProfile(), headerRow: 2 };
      const { rows, headerLabels } = Parser.parse(buf, profile);
      should(headerLabels).deepEqual(['ts', 'val']);
      should(rows).have.length(1);
      should(rows[0][0]).equal('2024-01-01');
    });

    it('should return null headerLabels when headerRow is not specified', () => {
      const buf = toBuffer('2024-01-01,21.5\n');
      const { headerLabels } = Parser.parse(buf, baseProfile());
      should(headerLabels).be.null();
    });
  });

  describe('skipLastRows', () => {
    it('should remove the last N rows from data rows', () => {
      const csv = '2024-01-01,21.5\n2024-01-02,22.0\n2024-01-03,23.0\n';
      const buf = toBuffer(csv);
      const profile = { ...baseProfile(), skipLastRows: 1 };
      const { rows } = Parser.parse(buf, profile);
      should(rows).have.length(2);
      should(rows[0][0]).equal('2024-01-01');
      should(rows[1][0]).equal('2024-01-02');
    });

    it('should remove the last 2 rows', () => {
      const csv = 'a,1\nb,2\nc,3\nd,4\n';
      const buf = toBuffer(csv);
      const profile = { ...baseProfile(), skipLastRows: 2 };
      const { rows } = Parser.parse(buf, profile);
      should(rows).have.length(2);
      should(rows[0][0]).equal('a');
      should(rows[1][0]).equal('b');
    });
  });

  describe('excluded columns', () => {
    it('should filter out columns with role excluded', () => {
      const csv = '2024-01-01,ignored,21.5\n';
      const buf = toBuffer(csv);
      const profile = {
        columnMappings: [
          { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
          { columnIndex: 1, role: 'excluded' },
          { columnIndex: 2, role: 'measurement', sensorConfigurationId: 5 },
        ],
      };
      const { rows, columnIndices } = Parser.parse(buf, profile);
      should(rows[0]).have.length(2);
      should(rows[0][0]).equal('2024-01-01');
      should(rows[0][1]).equal('21.5');
      should(columnIndices).deepEqual([0, 2]);
    });

    it('should return all columns when no column is excluded', () => {
      const csv = 'a,b,c\n';
      const buf = toBuffer(csv);
      const profile = {
        columnMappings: [
          { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
          { columnIndex: 1, role: 'measurement', sensorConfigurationId: 5 },
          { columnIndex: 2, role: 'measurement', sensorConfigurationId: 6 },
        ],
      };
      const { rows, columnIndices } = Parser.parse(buf, profile);
      should(rows[0]).have.length(3);
      should(columnIndices).deepEqual([0, 1, 2]);
    });
  });

  describe('line ending variants', () => {
    it('should handle Windows line endings \\r\\n', () => {
      const buf = toBuffer('a,1\r\nb,2\r\n');
      const { rows } = Parser.parse(buf, baseProfile());
      should(rows).have.length(2);
    });

    it('should handle old Mac line endings \\r', () => {
      const buf = toBuffer('a,1\rb,2\r');
      const { rows } = Parser.parse(buf, baseProfile());
      should(rows).have.length(2);
    });
  });

  describe('line ending variants: equivalence', () => {
    const expected = [
      ['a', '1'],
      ['b', '2'],
      ['c', '3'],
    ];
    [
      ['\\n', 'a,1\nb,2\nc,3\n'],
      ['\\r\\n', 'a,1\r\nb,2\r\nc,3\r\n'],
      ['\\r', 'a,1\rb,2\rc,3\r'],
      ['mixed', 'a,1\r\nb,2\rc,3\n'],
      ['no final line break', 'a,1\nb,2\nc,3'],
      ['blank lines in between', 'a,1\n\r\nb,2\r\r\nc,3\n\n\n'],
    ].forEach(([label, csv]) => {
      it(`returns the same rows with ${label} line endings`, () => {
        const { rows } = Parser.parse(toBuffer(csv), baseProfile());
        should(rows).deepEqual(expected);
      });
    });

    it('returns the same data rows when the file starts with a UTF-8 BOM', () => {
      const csv = 'ts,val\r\n2024-01-01,21.5\r\n2024-01-02,22.0\r\n';
      const profile = { ...baseProfile(), headerRow: 1 };
      const plain = Parser.parse(toBuffer(csv), profile);
      const withBom = Parser.parse(toBuffer(`\uFEFF${csv}`), profile);
      should(withBom.rows).deepEqual(plain.rows);
      should(withBom.columnIndices).deepEqual(plain.columnIndices);
    });

    it('applies skipFirstRows and skipLastRows to the lines of a \\r\\n file', () => {
      const csv = 'ts,val\r\nunits,C\r\na,1\r\nb,2\r\nend,0\r\n\r\n';
      const profile = {
        ...baseProfile(),
        headerRow: 1,
        skipFirstRows: 1,
        skipLastRows: 1,
      };
      const { rows, headerLabels } = Parser.parse(toBuffer(csv), profile);
      should(headerLabels).deepEqual(['ts', 'val']);
      should(rows).deepEqual([
        ['a', '1'],
        ['b', '2'],
      ]);
    });
  });

  describe('size limits', () => {
    /** Builds `count` data lines "<i>,1" after a header line. */
    const csvWithRows = (count) =>
      `ts,val\n${Array.from({ length: count }, (_, i) => `${i},1`).join('\n')}\n`;

    const shouldExceedLimit = (fn, pattern) => {
      let error;
      try {
        fn();
      } catch (err) {
        error = err;
      }
      should(error).be.an.Error();
      should(error.importCode).equal('IMPORT_LIMIT_EXCEEDED');
      should(error.message).match(pattern);
      return error;
    };

    it('accepts 200,000 data rows', () => {
      const profile = { ...baseProfile(), headerRow: 1 };
      const { rows } = Parser.parse(toBuffer(csvWithRows(200000)), profile);
      should(rows).have.length(200000);
      should(rows[199999]).deepEqual(['199999', '1']);
    }).timeout(10000);

    it('rejects 200,001 data rows with IMPORT_LIMIT_EXCEEDED', () => {
      const profile = { ...baseProfile(), headerRow: 1 };
      shouldExceedLimit(
        () => Parser.parse(toBuffer(csvWithRows(200001)), profile),
        /200000 data rows/
      );
    }).timeout(10000);

    it('stops reading a file of short lines at the row limit', () => {
      // 5 million one-character lines (10 MB). Before the row limit, parsing
      // such a file took more than a gigabyte of heap.
      const buf = Buffer.alloc(10 * 1024 * 1024, '1\n');
      const before = process.memoryUsage().heapUsed;
      const error = shouldExceedLimit(
        () => Parser.parse(buf, baseProfile()),
        /200000 data rows/
      );
      const growth = process.memoryUsage().heapUsed - before;
      should(error.message).match(/line 200001/);
      // Loose bound: the rows read up to the limit and the decoded text.
      should(growth).be.below(300 * 1024 * 1024);
    }).timeout(20000);

    it('accepts 100 columns', () => {
      const line = Array.from({ length: 100 }, (_, i) => i).join(',');
      const { rows, columnIndices } = Parser.parse(
        toBuffer(`${line}\n`),
        baseProfile()
      );
      should(rows[0]).have.length(100);
      should(columnIndices).have.length(100);
    });

    it('rejects a data line of 101 columns with IMPORT_LIMIT_EXCEEDED', () => {
      const wide = Array.from({ length: 101 }, (_, i) => i).join(',');
      const error = shouldExceedLimit(
        () => Parser.parse(toBuffer(`a,1\nb,2\n${wide}\n`), baseProfile()),
        /100 columns/
      );
      should(error.message).match(/^Line 3 /);
    });

    it('rejects a header line of 101 columns with IMPORT_LIMIT_EXCEEDED', () => {
      const wide = Array.from({ length: 101 }, (_, i) => `h${i}`).join(',');
      shouldExceedLimit(
        () =>
          Parser.parse(toBuffer(`${wide}\na,1\n`), {
            ...baseProfile(),
            headerRow: 1,
          }),
        /100 columns/
      );
    });

    it('reads the header line over the column limit before the data rows', () => {
      // Also over the row limit: the header, line 1, is reported first
      const wide = Array.from({ length: 101 }, (_, i) => `h${i}`).join(',');
      const rows = Array.from({ length: 200001 }, (_, i) => `${i},1`);
      const error = shouldExceedLimit(
        () =>
          Parser.parse(toBuffer(`${wide}\n${rows.join('\n')}\n`), {
            ...baseProfile(),
            headerRow: 1,
          }),
        /100 columns/
      );
      should(error.message).match(/^Line 1 /);
    }).timeout(10000);

    it('accepts a line of 10,000 characters', () => {
      const line = `"${'x'.repeat(9994)}",123`;
      should(line).have.length(10000);
      const { rows } = Parser.parse(toBuffer(`${line}\n`), baseProfile());
      should(rows[0][0]).equal('x'.repeat(9994));
      should(rows[0][1]).equal('123');
    });

    it('rejects a data line of 10,001 characters with IMPORT_LIMIT_EXCEEDED', () => {
      const line = `"${'x'.repeat(9995)}",123`;
      const error = shouldExceedLimit(
        () => Parser.parse(toBuffer(`a,1\n${line}\n`), baseProfile()),
        /10000 characters/
      );
      should(error.message).match(/^Line 2 /);
    });

    it('rejects a header line of 10,001 characters with IMPORT_LIMIT_EXCEEDED', () => {
      const header = `ts,${'v'.repeat(9998)}`;
      const error = shouldExceedLimit(
        () =>
          Parser.parse(toBuffer(`${header}\na,1\n`), {
            ...baseProfile(),
            headerRow: 1,
          }),
        /10000 characters/
      );
      should(error.message).match(/^Line 1 /);
    });

    it('copies a large quoted field without per-character heap growth', () => {
      // One unclosed quote and 20 MB of text: a single field. Copying it
      // character by character took more than a gigabyte of heap.
      const buf = Buffer.alloc(20 * 1024 * 1024, 'x');
      buf[0] = 0x22;
      const before = process.memoryUsage().heapUsed;
      const { rows } = Parser.parse(buf, baseProfile(), {
        maxLineLength: Infinity,
      });
      const growth = process.memoryUsage().heapUsed - before;
      should(rows[0][0]).have.length(buf.length - 1);
      // Loose bound: the decoded text and the field that slices it.
      should(growth).be.below(200 * 1024 * 1024);
    }).timeout(20000);

    it('unescapes the quotes of a long quoted field', () => {
      const value = `${'ab""'.repeat(2000)}c`;
      const { rows } = Parser.parse(
        toBuffer(`1,"${value}",2\n`),
        baseProfile()
      );
      should(rows[0]).deepEqual(['1', `${'ab"'.repeat(2000)}c`, '2']);
    });

    it('counts quoted delimiters as part of their field, not as columns', () => {
      const quoted = `"${Array.from({ length: 200 }, () => 'x').join(',')}",1`;
      const { rows } = Parser.parse(toBuffer(`${quoted}\n`), baseProfile());
      should(rows[0]).have.length(2);
    });

    it('rejects more than 1,000,000 kept cells with IMPORT_LIMIT_EXCEEDED', () => {
      // 50,000 rows × 21 columns = 1,050,000 cells
      const line = Array.from({ length: 21 }, () => '1').join(',');
      const buf = toBuffer(`${Array(50000).fill(line).join('\n')}\n`);
      shouldExceedLimit(
        () => Parser.parse(buf, baseProfile()),
        /1000000 cells/
      );
    }).timeout(10000);

    it('does not count excluded columns as cells', () => {
      // 50,000 rows × 21 columns, 2 of them excluded: 950,000 kept cells
      const line = Array.from({ length: 21 }, () => '1').join(',');
      const buf = toBuffer(`${Array(50000).fill(line).join('\n')}\n`);
      const profile = {
        columnMappings: [
          ...baseProfile().columnMappings,
          { columnIndex: 19, role: 'excluded' },
          { columnIndex: 20, role: 'excluded' },
        ],
      };
      const { rows, columnIndices } = Parser.parse(buf, profile);
      should(rows).have.length(50000);
      should(rows[0]).have.length(19);
      should(columnIndices).have.length(19);
    }).timeout(10000);
  });

  describe('return value structure', () => {
    it('should always return rows, headerLabels, and columnIndices', () => {
      const buf = toBuffer('2024-01-01,21.5\n');
      const result = Parser.parse(buf, baseProfile());
      should(result).have.property('rows');
      should(result).have.property('headerLabels');
      should(result).have.property('columnIndices');
    });
  });
});
