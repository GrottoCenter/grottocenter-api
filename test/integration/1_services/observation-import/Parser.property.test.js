/* eslint-disable func-names */
/**
 * Property-based tests for the CSV Parser service.
 *
 * Uses fast-check to verify correctness properties that must hold across all
 * valid inputs, not just the specific examples in the unit test file.
 *
 * The Parser is a pure synchronous function — no DB access, no stubs needed.
 */
const should = require('should');
const fc = require('fast-check');
const Parser = require('../../../../api/services/observation-import/Parser');

// ---------------------------------------------------------------------------
// Shared arbitraries
// ---------------------------------------------------------------------------

/**
 * Generates a safe CSV cell value: printable ASCII, no double-quotes,
 * no commas, no semicolons, no tabs, no newlines (those are delimiters/special).
 * Allows empty strings.
 */
const safeCellArb = fc.stringMatching(/^[^",;\t\r\n]{0,20}$/);

/**
 * Generates a matrix (2D array) of safe cell strings.
 *
 * @param {number} minRows
 * @param {number} maxRows
 * @param {number} numCols
 */
const matrixArb = (minRows, maxRows, numCols) =>
  fc.array(fc.array(safeCellArb, { minLength: numCols, maxLength: numCols }), {
    minLength: minRows,
    maxLength: maxRows,
  });

/**
 * Serializes a matrix of string cells into a CSV string using the given delimiter.
 */
const matrixToCsv = (matrix, delimiter) =>
  `${matrix.map((row) => row.join(delimiter)).join('\n')}\n`;

// ---------------------------------------------------------------------------
// Property 3: Row filtering preserves correct data rows
//
// For any file with T total rows, headerRow H (1-based), and skipLastRows S,
// the parser SHALL output exactly T - H - S data rows, with columns marked
// excluded removed from each row.
//
// Validates: Requirements 3.2, 3.3, 3.7
// ---------------------------------------------------------------------------

/**
 * Property 3: Row filtering preserves correct data rows
 * Validates: Requirements 3.2, 3.3, 3.7
 */
describe('Parser - Property 3: Row filtering preserves correct data rows', () => {
  it('should output exactly T - H - S data rows for any valid T, H, S combination', async function () {
    this.timeout(30000);

    await fc.assert(
      fc.property(
        // numCols and T (total rows), then H and S, then the rows themselves,
        // all drawn from the arbitrary so a failure is seeded and shrinkable
        fc
          .tuple(
            fc.integer({ min: 2, max: 5 }), // numCols
            fc.integer({ min: 3, max: 20 }) // T: total rows
          )
          .chain(([numCols, T]) =>
            fc
              .integer({ min: 1, max: T - 1 }) // H: headerRow (1-based)
              .chain((H) => {
                const dataRowCount = T - H;
                return fc.record({
                  numCols: fc.constant(numCols),
                  T: fc.constant(T),
                  H: fc.constant(H),
                  dataRowCount: fc.constant(dataRowCount),
                  S: fc.integer({ min: 0, max: dataRowCount - 1 }), // skipLastRows
                  preHeaderRows:
                    H > 1 ? matrixArb(H - 1, H - 1, numCols) : fc.constant([]),
                  headerRow: fc.array(safeCellArb, {
                    minLength: numCols,
                    maxLength: numCols,
                  }),
                  dataRows: matrixArb(dataRowCount, dataRowCount, numCols),
                });
              })
          ),
        ({
          numCols,
          T,
          H,
          S,
          dataRowCount,
          preHeaderRows,
          headerRow,
          dataRows,
        }) => {
          // H rows before+including header, then dataRowCount data rows
          const allRows = [...preHeaderRows, headerRow, ...dataRows];
          const csvText = matrixToCsv(allRows, ',');
          const buf = Buffer.from(csvText, 'utf8');

          const profile = {
            headerRow: H,
            skipLastRows: S,
            columnMappings: Array.from({ length: numCols }, (_, i) => ({
              columnIndex: i,
              role: i === 0 ? 'timestamp' : 'measurement',
              timestampType: i === 0 ? 'datetime' : undefined,
              sensorConfigurationId: i === 0 ? undefined : i,
            })),
          };

          // Expected number of data rows
          const expectedRows = dataRowCount - S;

          const result = Parser.parse(buf, profile);

          should(result.rows.length).equal(
            expectedRows,
            `Expected ${expectedRows} rows (T=${T}, H=${H}, S=${S}, dataRowCount=${dataRowCount}), got ${result.rows.length}.\nCSV:\n${csvText}`
          );
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should remove only excluded columns from every row', async function () {
    this.timeout(30000);

    await fc.assert(
      fc.property(
        fc
          .integer({ min: 3, max: 6 }) // numCols
          .chain((numCols) => {
            const maxExcluded = numCols - 2;
            return fc
              .tuple(
                fc.constant(numCols),
                fc.integer({ min: 1, max: 10 }), // numDataRows
                fc.uniqueArray(fc.integer({ min: 2, max: numCols - 1 }), {
                  maxLength: maxExcluded,
                })
              )
              .chain(([cols, numDataRows, excludedIndicesArr]) =>
                matrixArb(numDataRows, numDataRows, cols).map((dataRows) => ({
                  numCols: cols,
                  numDataRows,
                  excludedIndicesArr,
                  dataRows,
                }))
              );
          }),
        ({ numCols, excludedIndicesArr, dataRows }) => {
          const excludedSet = new Set(excludedIndicesArr);

          const csvText = matrixToCsv(dataRows, ',');
          const buf = Buffer.from(csvText, 'utf8');

          const columnMappings = Array.from({ length: numCols }, (_, i) => {
            if (excludedSet.has(i)) return { columnIndex: i, role: 'excluded' };
            if (i === 0)
              return {
                columnIndex: i,
                role: 'timestamp',
                timestampType: 'datetime',
              };
            return {
              columnIndex: i,
              role: 'measurement',
              sensorConfigurationId: i + 1,
            };
          });

          const profile = { columnMappings };
          const result = Parser.parse(buf, profile);

          const expectedColCount = numCols - excludedSet.size;

          result.rows.forEach((row, rowIdx) => {
            should(row.length).equal(
              expectedColCount,
              `Row ${rowIdx} has ${row.length} columns but expected ${expectedColCount}. excludedIndices=${[...excludedSet]}`
            );
          });

          // Verify the kept values match the original data
          const keptIndices = Array.from(
            { length: numCols },
            (_, i) => i
          ).filter((i) => !excludedSet.has(i));
          result.rows.forEach((row, rowIdx) => {
            keptIndices.forEach((origIdx, newIdx) => {
              should(row[newIdx]).equal(
                dataRows[rowIdx][origIdx],
                `Row ${rowIdx} col ${newIdx} (orig ${origIdx}): expected '${dataRows[rowIdx][origIdx]}' got '${row[newIdx]}'`
              );
            });
          });
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property 4: Locale-aware delimiter and decimal parsing
//
// For numeric values formatted in French locale (semicolons as delimiters,
// commas as decimals), the parser produces the correct raw string values.
//
// Validates: Requirements 3.4, 3.5, 3.6
// ---------------------------------------------------------------------------

/**
 * Generates a numeric string formatted for a given locale.
 *   - 'fr': integer part + "," + decimal part (e.g., "21,5")
 *   - 'en': integer part + "." + decimal part (e.g., "21.5")
 */
const numericValueArb = (locale) =>
  fc
    .record({
      intPart: fc.integer({ min: -9999, max: 9999 }),
      decPart: fc.integer({ min: 0, max: 9999 }),
    })
    .map(({ intPart, decPart }) => {
      const sep = locale === 'fr' ? ',' : '.';
      return `${intPart}${sep}${decPart}`;
    });

/**
 * A safe timestamp-like string: alphanumeric + spaces + dashes + colons,
 * but NO commas, semicolons, tabs or newlines (those are delimiters/specials).
 */
const safeTimestampArb = fc.stringMatching(/^[A-Za-z0-9 :_-]{1,20}$/);

/**
 * Property 4: Locale-aware delimiter and decimal parsing
 * Validates: Requirements 3.4, 3.5, 3.6
 */
describe('Parser - Property 4: Locale-aware delimiter and decimal parsing', () => {
  it('should correctly split French locale rows using semicolons as delimiter', async function () {
    this.timeout(30000);

    await fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 10 }) // number of data rows
          .chain((numRows) =>
            fc.tuple(
              fc.array(safeTimestampArb, {
                minLength: numRows,
                maxLength: numRows,
              }),
              fc.array(numericValueArb('fr'), {
                minLength: numRows,
                maxLength: numRows,
              })
            )
          ),
        ([tsValues, numValues]) => {
          const numRows = tsValues.length;

          // Build CSV with semicolons (French locale)
          const lines = `${tsValues.map((ts, i) => `${ts};${numValues[i]}`).join('\n')}\n`;
          const buf = Buffer.from(lines, 'utf8');

          const profile = {
            numberLocale: 'fr',
            columnMappings: [
              { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
              { columnIndex: 1, role: 'measurement', sensorConfigurationId: 5 },
            ],
          };

          const result = Parser.parse(buf, profile);

          should(result.rows.length).equal(numRows);
          result.rows.forEach((row, i) => {
            should(row).have.length(2);
            should(row[0]).equal(tsValues[i], `Row ${i} timestamp mismatch`);
            should(row[1]).equal(
              numValues[i],
              `Row ${i} numeric value mismatch`
            );
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should correctly split English locale rows using commas as delimiter', async function () {
    this.timeout(30000);

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }).chain((numRows) =>
          fc.tuple(
            fc.array(safeTimestampArb, {
              minLength: numRows,
              maxLength: numRows,
            }),
            fc.array(numericValueArb('en'), {
              minLength: numRows,
              maxLength: numRows,
            })
          )
        ),
        ([tsValues, numValues]) => {
          const numRows = tsValues.length;

          // Build CSV with commas (English locale)
          const lines = `${tsValues.map((ts, i) => `${ts},${numValues[i]}`).join('\n')}\n`;
          const buf = Buffer.from(lines, 'utf8');

          const profile = {
            numberLocale: 'en',
            columnMappings: [
              { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
              { columnIndex: 1, role: 'measurement', sensorConfigurationId: 5 },
            ],
          };

          const result = Parser.parse(buf, profile);

          should(result.rows.length).equal(numRows);
          result.rows.forEach((row, i) => {
            should(row).have.length(2);
            should(row[0]).equal(tsValues[i], `Row ${i} timestamp mismatch`);
            should(row[1]).equal(
              numValues[i],
              `Row ${i} numeric value mismatch`
            );
          });
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should not split French numeric values (commas as decimals, not delimiter)', async function () {
    this.timeout(30000);

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }).chain((numRows) =>
          fc.tuple(
            fc.array(safeTimestampArb, {
              minLength: numRows,
              maxLength: numRows,
            }),
            fc.array(numericValueArb('fr'), {
              minLength: numRows,
              maxLength: numRows,
            })
          )
        ),
        ([tsValues, numValues]) => {
          // Use semicolons as delimiters (fr locale)
          const lines = `${tsValues.map((ts, i) => `${ts};${numValues[i]}`).join('\n')}\n`;
          const buf = Buffer.from(lines, 'utf8');

          const profile = {
            numberLocale: 'fr',
            columnMappings: [
              { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
              { columnIndex: 1, role: 'measurement', sensorConfigurationId: 5 },
            ],
          };

          const result = Parser.parse(buf, profile);

          // Each row should have exactly 2 fields (comma in decimal value NOT treated as delimiter)
          result.rows.forEach((row, i) => {
            should(row).have.length(
              2,
              `Row ${i} should have 2 fields but got ${row.length}: ${JSON.stringify(row)}. ` +
                `French decimal value '${numValues[i]}' should not be split.`
            );
            should(row[1]).equal(
              numValues[i],
              `French decimal value should be preserved as-is`
            );
          });
        }
      ),
      { numRuns: 100 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property: line breaks and blank lines do not change the rows
//
// For any matrix of cells written one row per line, each line ended by \n,
// \r\n or \r (mixed freely, the last one optional) and with blank lines
// (empty, spaces or tabs) between rows, the parser SHALL return exactly the
// matrix: one row per non-blank line, in order, cells unchanged.
// ---------------------------------------------------------------------------

const lineBreakArb = fc.constantFrom('\n', '\r\n', '\r');
const blankLineArb = fc.stringMatching(/^[ \t]{0,3}$/);

/** One matrix row with what follows it: its line break and blank lines. */
const rowLayoutArb = (numCols) =>
  fc.record({
    cells: fc.array(safeCellArb, { minLength: numCols, maxLength: numCols }),
    lineBreak: lineBreakArb,
    blankLines: fc.array(fc.tuple(blankLineArb, lineBreakArb), {
      maxLength: 2,
    }),
  });

const layoutToCsv = (layout, finalBreak) =>
  layout
    .map(({ cells, lineBreak, blankLines }, i) => {
      const isLast = i === layout.length - 1;
      const line = cells.join(',');
      if (isLast) return finalBreak ? `${line}${lineBreak}` : line;
      return `${line}${lineBreak}${blankLines.map(([b, br]) => `${b}${br}`).join('')}`;
    })
    .join('');

describe('Parser - Property: line breaks and blank lines do not change the rows', () => {
  it('returns the written matrix for any mix of \\n, \\r\\n and \\r', async () => {
    await fc.assert(
      fc.property(
        fc
          .integer({ min: 2, max: 5 })
          .chain((numCols) =>
            fc.array(rowLayoutArb(numCols), { minLength: 1, maxLength: 30 })
          ),
        fc.boolean(),
        (layout, finalBreak) => {
          const csv = layoutToCsv(layout, finalBreak);
          const profile = {
            columnMappings: [
              { columnIndex: 0, role: 'timestamp', timestampType: 'datetime' },
            ],
          };

          const { rows, columnIndices } = Parser.parse(
            Buffer.from(csv, 'utf8'),
            profile
          );

          should(rows).deepEqual(layout.map(({ cells }) => cells));
          should(columnIndices).deepEqual(layout[0].cells.map((_, i) => i));
        }
      ),
      { numRuns: 200 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property: quoted fields round-trip
//
// For any matrix of cells (commas, quotes and spaces included, no line
// breaks), written with RFC 4180 quoting where a cell needs it and optionally
// elsewhere, the parser SHALL return the cells unchanged.
// ---------------------------------------------------------------------------

const anyCellArb = fc
  .array(fc.constantFrom('a', '1', ' ', '"', ',', '.'), { maxLength: 12 })
  .map((chars) => chars.join(''));

const quoteCell = (cell, forceQuotes) =>
  forceQuotes || /[",]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;

describe('Parser - Property: quoted fields round-trip', () => {
  it('returns the written cells for any mix of quoted and unquoted cells', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 5 }).chain((numCols) =>
          fc.array(
            fc.array(fc.tuple(anyCellArb, fc.boolean()), {
              minLength: numCols,
              maxLength: numCols,
            }),
            { minLength: 1, maxLength: 20 }
          )
        ),
        (matrix) => {
          // Cells hold no semicolon or tab, so the comma is the detected
          // delimiter
          const header = matrix[0].map((_, i) => `c${i}`).join(',');
          const csv = `${header}\n${matrix
            .map((row) =>
              row.map(([cell, force]) => quoteCell(cell, force)).join(',')
            )
            .join('\n')}\n`;
          const { rows } = Parser.parse(Buffer.from(csv, 'utf8'), {
            headerRow: 1,
            columnMappings: [],
          });
          should(rows).deepEqual(
            matrix.map((row) => row.map(([cell]) => cell))
          );
        }
      ),
      { numRuns: 300 }
    );
  });
});

// ---------------------------------------------------------------------------
// Property: the row limit is exact
//
// For any number of data rows N and row limit L, the parser SHALL return the
// N rows when N <= L, and SHALL reject the file with IMPORT_LIMIT_EXCEEDED,
// naming the first line over the limit, when N > L. Blank lines between rows
// are not data rows.
// ---------------------------------------------------------------------------

describe('Parser - Property: the row limit is exact', () => {
  it('accepts up to the limit and rejects one row more', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.integer({ min: 1, max: 60 }),
        fc.array(fc.boolean(), { minLength: 60, maxLength: 60 }),
        (rowCount, maxRows, blankAfter) => {
          const lines = [];
          let lineOfRowAfterLimit = null;
          for (let i = 0; i < rowCount; i += 1) {
            lines.push(`${i},1`);
            if (i === maxRows) lineOfRowAfterLimit = lines.length;
            if (blankAfter[i]) lines.push('');
          }
          const buf = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
          const profile = { columnMappings: [] };

          if (rowCount <= maxRows) {
            const { rows } = Parser.parse(buf, profile, { maxRows });
            should(rows).have.length(rowCount);
            return;
          }
          let error;
          try {
            Parser.parse(buf, profile, { maxRows });
          } catch (err) {
            error = err;
          }
          should(error).be.an.Error();
          should(error.importCode).equal('IMPORT_LIMIT_EXCEEDED');
          should(error.message).containEql(`(line ${lineOfRowAfterLimit})`);
        }
      ),
      { numRuns: 200 }
    );
  });
});
