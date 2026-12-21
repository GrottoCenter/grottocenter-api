/**
 * Size limits of POST /api/v1/observations/import.
 *
 * The whole file is held in memory and converted synchronously, so every
 * limit bounds the heap and the time one import can take:
 *
 * - MAX_FILE_SIZE_BYTES: a data row of a sensor log is a timestamp plus a few
 *   values, 30 to 100 bytes. 20 MB holds MAX_DATA_ROWS rows of up to about
 *   100 bytes.
 * - MAX_DATA_ROWS: 200,000 rows is about four years of a logger sampling
 *   every 10 minutes, and twice the largest import in production (about
 *   97,000 rows). A longer or denser series is imported in several files.
 * - MAX_COLUMNS: fields per line (header included), excluded columns
 *   counted. Loggers export a timestamp and a handful of channels.
 * - MAX_CELLS: data rows × kept (non-excluded) columns. Each kept cell becomes
 *   a parsed value and, for a measurement column, a converted measurement;
 *   this bounds them when a file is both long and wide.
 */
module.exports = {
  MAX_FILE_SIZE_BYTES: 20 * 1024 * 1024,
  MAX_DATA_ROWS: 200000,
  MAX_COLUMNS: 100,
  MAX_CELLS: 1000000,
};
