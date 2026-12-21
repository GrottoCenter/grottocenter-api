/**
 * Parser service for the scientific data import pipeline.
 *
 * Decodes a file buffer, splits it into rows, detects the delimiter,
 * applies header/skip rules, parses quoted CSV fields, and filters
 * out excluded columns.
 *
 * The decoded text is read line by line through indices: only the rows
 * returned are kept, and reading stops at the first limit exceeded
 * (see ./limits.js).
 *
 * This is a pure synchronous function — no DB access, no side effects.
 */

const {
  MAX_DATA_ROWS,
  MAX_COLUMNS,
  MAX_CELLS,
  MAX_LINE_LENGTH,
} = require('./limits');

// Node.js encodings supported by Buffer.toString()
const SUPPORTED_ENCODINGS = new Set([
  'utf8',
  'utf-8',
  'ascii',
  'latin1',
  'binary',
  'base64',
  'hex',
  'ucs2',
  'ucs-2',
  'utf16le',
  'utf-16le',
]);

const CR = 13;
const LF = 10;
const QUOTE = '"';

/**
 * Error for a file over one of the import limits. `importCode` is read by
 * ObservationImportService to answer with this code instead of
 * IMPORT_PARSE_ERROR.
 *
 * @param {string} message
 * @returns {Error}
 */
const limitError = (message) =>
  Object.assign(new Error(message), {
    importCode: 'IMPORT_LIMIT_EXCEEDED',
    details: [{ field: 'file', message }],
  });

/**
 * Joins the pieces of one field. Array#join returns a flat string, so a field
 * built from many pieces does not keep a chain of concatenations alive.
 *
 * @param {string[]} parts
 * @returns {string}
 */
const joinParts = (parts) => (parts.length === 1 ? parts[0] : parts.join(''));

/**
 * Splits a raw CSV line into an array of field values, respecting
 * RFC 4180 quoting rules:
 *   - A field may be enclosed in double-quotes.
 *   - Inside a quoted field, "" represents a literal ".
 *   - A quoted field may contain the delimiter character.
 *
 * Text is copied in whole segments (between delimiters and quotes), never
 * character by character.
 *
 * @param {string} line - A single CSV line.
 * @param {string} delimiter - Single-character delimiter.
 * @param {number} [maxFields=Infinity] - Stop once the line has more fields.
 * @returns {string[]|null} Array of field values (quotes stripped, ""
 *   unescaped), or null when the line has more than `maxFields` fields.
 */
function splitLine(line, delimiter, maxFields = Infinity) {
  const fields = [];

  // Without quotes, a field is the text between two delimiters.
  if (line.indexOf(QUOTE) === -1) {
    let start = 0;
    let end = line.indexOf(delimiter);
    while (end !== -1) {
      fields.push(line.slice(start, end));
      if (fields.length >= maxFields) return null;
      start = end + 1;
      end = line.indexOf(delimiter, start);
    }
    fields.push(line.slice(start));
    return fields;
  }

  // With quotes, a field is a sequence of unquoted segments and quoted
  // sections, ended by a delimiter outside the quotes.
  let parts = [];
  let i = 0;
  let delim = line.indexOf(delimiter);
  for (;;) {
    // A delimiter skipped inside a quoted section is not one: search again.
    if (delim !== -1 && delim < i) delim = line.indexOf(delimiter, i);
    const quote = line.indexOf(QUOTE, i);

    if (delim !== -1 && (quote === -1 || delim < quote)) {
      parts.push(line.slice(i, delim));
      fields.push(joinParts(parts));
      if (fields.length >= maxFields) return null;
      parts = [];
      i = delim + 1;
    } else if (quote === -1) {
      parts.push(line.slice(i));
      fields.push(joinParts(parts));
      return fields;
    } else {
      // Quoted section: up to the closing quote, "" being an escaped quote.
      // An unclosed quote runs to the end of the line.
      parts.push(line.slice(i, quote));
      let close = line.indexOf(QUOTE, quote + 1);
      while (close !== -1 && line[close + 1] === QUOTE) {
        close = line.indexOf(QUOTE, close + 2);
      }
      const end = close === -1 ? line.length : close;
      const quoted = line.slice(quote + 1, end);
      parts.push(
        quoted.indexOf('""') === -1 ? quoted : quoted.replace(/""/g, QUOTE)
      );
      i = close === -1 ? line.length : close + 1;
    }
  }
}

/**
 * Counts the occurrences of a character in a string.
 *
 * @param {string} text
 * @param {string} ch - Single character.
 * @returns {number}
 */
const countChar = (text, ch) => {
  let count = 0;
  let i = text.indexOf(ch);
  while (i !== -1) {
    count += 1;
    i = text.indexOf(ch, i + 1);
  }
  return count;
};

/**
 * Detects the best delimiter for the file by examining the first data row.
 * Counts occurrences of comma, semicolon, and tab.
 * Tiebreak order: tab > semicolon > comma.
 *
 * @param {string} firstDataRow - The first row used for detection.
 * @returns {string} The detected delimiter character.
 */
function detectDelimiter(firstDataRow) {
  const commas = countChar(firstDataRow, ',');
  const semicolons = countChar(firstDataRow, ';');
  const tabs = countChar(firstDataRow, '\t');

  // Tiebreak: tab > semicolon > comma
  if (tabs >= semicolons && tabs >= commas) return '\t';
  if (semicolons >= commas) return ';';
  return ',';
}

/**
 * Calls `visit(line, lineIndex)` for each line of `text`, split on \r\n, \r
 * or \n exactly like `text.split(/\r\n|\r|\n/)`, without building the array
 * of lines. Stops early when `visit` returns false.
 *
 * @param {string} text
 * @param {function(string, number): (boolean|void)} visit
 */
const forEachLine = (text, visit) => {
  const { length } = text;
  let start = 0;
  let lineIndex = 0;
  for (;;) {
    let end = start;
    while (end < length) {
      const code = text.charCodeAt(end);
      if (code === LF || code === CR) break;
      end += 1;
    }
    if (visit(text.slice(start, end), lineIndex) === false) return;
    if (end >= length) return;
    start =
      text.charCodeAt(end) === CR && text.charCodeAt(end + 1) === LF
        ? end + 2
        : end + 1;
    lineIndex += 1;
  }
};

const isBlankLine = (line) => line.trim() === '';

/**
 * Number of rows a skip option removes, read like Array.prototype.slice
 * reads its arguments (non-positive or non-numeric → 0, decimals truncated).
 *
 * @param {*} value
 * @returns {number}
 */
const toSkipCount = (value) => (value > 0 ? Math.trunc(Number(value)) : 0);

/**
 * Parses the file buffer into structured rows.
 *
 * @param {Buffer} buffer - Raw file content.
 * @param {Object} profile - Profile with encoding, headerRow, skipFirstRows,
 *   skipLastRows, numberLocale, and columnMappings.
 * @param {Object} [limits] - Overrides of the limits in ./limits.js.
 * @param {number} [limits.maxRows] - Maximum number of data rows.
 * @param {number} [limits.maxColumns] - Maximum number of fields per line.
 * @param {number} [limits.maxCells] - Maximum of data rows × kept columns.
 * @param {number} [limits.maxLineLength] - Maximum characters per line read.
 * @returns {{
 *   rows: string[][],
 *   headerLabels: string[]|null,
 *   columnIndices: number[]
 * }}
 * @throws {Error} for encoding issues, empty file, or out-of-range headerRow.
 * @throws {Error} with `importCode: 'IMPORT_LIMIT_EXCEEDED'` when a limit is
 *   exceeded.
 */
const parse = (buffer, profile, limits = {}) => {
  const {
    encoding = 'utf8',
    headerRow,
    skipFirstRows = 0,
    skipLastRows = 0,
    columnMappings = [],
  } = profile;
  const {
    maxRows = MAX_DATA_ROWS,
    maxColumns = MAX_COLUMNS,
    maxCells = MAX_CELLS,
    maxLineLength = MAX_LINE_LENGTH,
  } = limits;

  // -------------------------------------------------------------------------
  // 2.2 — Buffer decoding
  // -------------------------------------------------------------------------
  const normalizedEncoding = encoding.toLowerCase();
  if (!SUPPORTED_ENCODINGS.has(normalizedEncoding)) {
    throw new Error(
      `Unsupported encoding: '${encoding}'. Supported encodings are: ${[...SUPPORTED_ENCODINGS].join(', ')}.`
    );
  }

  let text;
  try {
    text = buffer.toString(normalizedEncoding);
  } catch (err) {
    throw new Error(
      `Failed to decode file with encoding '${encoding}': ${err.message}`
    );
  }

  // -------------------------------------------------------------------------
  // 2.3 — Line splitting (handle \r\n, \n, \r)
  // First pass: count the lines up to the last non-empty one (trailing empty
  // lines are ignored), without keeping them.
  // -------------------------------------------------------------------------
  let lineCount = 0;
  forEachLine(text, (line, lineIndex) => {
    if (!isBlankLine(line)) lineCount = lineIndex + 1;
  });

  // -------------------------------------------------------------------------
  // 2.5 — headerRow handling (1-based)
  // headerRow is 1-based: row 1 is line index 0.
  // Rows before headerRow are skipped. headerRow itself is the header.
  // Data rows are those AFTER headerRow.
  // If headerRow is not provided, all lines are data rows (no header).
  // -------------------------------------------------------------------------
  if (headerRow != null && headerRow > lineCount) {
    throw new Error(
      `headerRow (${headerRow}) exceeds the total number of lines in the file (${lineCount}).`
    );
  }
  const headerLineIndex = headerRow != null ? headerRow - 1 : -1;
  const dataStart = headerLineIndex + 1;

  // -------------------------------------------------------------------------
  // 2.6 / 2.7 — skipFirstRows and skipLastRows remove lines at both ends of
  //   the data lines (rows immediately after the header, e.g. units row or
  //   metadata, and trailing summary lines).
  // -------------------------------------------------------------------------
  const rowStart = dataStart + toSkipCount(skipFirstRows);
  const rowEnd = Math.max(rowStart, lineCount - toSkipCount(skipLastRows));

  // -------------------------------------------------------------------------
  // 2.8 — Determine which column indices to drop (excluded columns)
  // -------------------------------------------------------------------------
  const excludedIndices = new Set(
    columnMappings
      .filter((m) => m.role === 'excluded')
      .map((m) => m.columnIndex)
  );
  const keepColumns = (fields) =>
    excludedIndices.size > 0
      ? fields.filter((_, idx) => !excludedIndices.has(idx))
      : fields;

  const splitWithinLimit = (line, delimiter, lineIndex) => {
    if (line.length > maxLineLength) {
      throw limitError(
        `Line ${lineIndex + 1} has more than ${maxLineLength} characters; the import accepts at most ${maxLineLength} characters per line.`
      );
    }
    const fields = splitLine(line, delimiter, maxColumns);
    if (fields === null) {
      throw limitError(
        `Line ${lineIndex + 1} has more than ${maxColumns} columns; the import accepts at most ${maxColumns} columns.`
      );
    }
    return fields;
  };

  // -------------------------------------------------------------------------
  // Second pass: header, delimiter and data rows.
  //
  // 2.4 — Delimiter detection (single computation for the whole file), on
  //        the first non-empty data line (rows skipped by skipFirstRows
  //        included). The header is split at that point. Without any data
  //        line, the header is not read and 2.9 throws. numberLocale does
  //        NOT influence delimiter choice — a
  //        French-locale file can use any delimiter (comma, semicolon, tab)
  //        because the RFC 4180 parser handles quoted fields containing
  //        commas. numberLocale only affects decimal parsing in SIConverter.
  // -------------------------------------------------------------------------
  let headerLine = null;
  let headerLabels = null;
  let delimiter = null;
  let totalColumns = 0;
  let cellCount = 0;
  const rows = [];

  forEachLine(text, (line, lineIndex) => {
    if (lineIndex >= rowEnd) return false;
    if (lineIndex === headerLineIndex) headerLine = line;
    if (lineIndex < dataStart || isBlankLine(line)) return true;

    if (delimiter === null) {
      delimiter = detectDelimiter(line);
      // Parse the header with the detected delimiter, before any data row,
      // and filter its labels to the kept column indices
      if (headerLine !== null) {
        headerLabels = keepColumns(
          splitWithinLimit(headerLine, delimiter, headerLineIndex)
        );
      }
    }
    if (lineIndex < rowStart) return true;

    if (rows.length >= maxRows) {
      throw limitError(
        `The file has more than ${maxRows} data rows (line ${lineIndex + 1}); the import accepts at most ${maxRows} data rows.`
      );
    }
    const fields = splitWithinLimit(line, delimiter, lineIndex);
    // Original column count, taken from the first data row
    if (rows.length === 0) totalColumns = fields.length;
    const kept = keepColumns(fields);
    cellCount += kept.length;
    if (cellCount > maxCells) {
      throw limitError(
        `The file has more than ${maxCells} cells (data rows × kept columns, line ${lineIndex + 1}); the import accepts at most ${maxCells} cells.`
      );
    }
    rows.push(kept);
    return true;
  });

  // -------------------------------------------------------------------------
  // 2.9 — Throw error if zero parseable data rows remain
  // -------------------------------------------------------------------------
  if (rows.length === 0) {
    throw new Error(
      'The file contains no parseable data rows after applying header and skip-row rules.'
    );
  }

  const columnIndices = Array.from(
    { length: totalColumns },
    (_, i) => i
  ).filter((i) => !excludedIndices.has(i));

  return { rows, headerLabels, columnIndices };
};

module.exports = { parse };
