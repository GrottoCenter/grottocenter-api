const safeCode = (code) =>
  typeof code === 'string' && /^[A-Z0-9_]{1,48}$/.test(code) ? code : undefined;

module.exports = (error, message) => {
  const details = { message, code: safeCode(error?.code) };
  const causeCode = safeCode(error?.raw?.error?.code);
  if (causeCode) details.cause = { code: causeCode };

  // Waterline can include query values in the error message. Remove the
  // entire stack header, including any continuation lines from that message.
  if (error instanceof Error && typeof error.stack === 'string') {
    const header = `${Error.prototype.toString.call(error)}\n`;
    if (error.stack.startsWith(`${header}    at `)) {
      details.stack = error.stack.slice(header.length);
    }
  }
  return details;
};
