const {
  needsHistoryFallback,
  resolveDocumentValidationStatus,
} = require('../utils/documentValidationStatus');

// Shared by document responses and drawing access checks, including under lock.
async function setStatuses(rows, db) {
  const legacyIds = rows.filter(needsHistoryFallback).map((d) => d.id);
  const acceptedIds = new Set();
  if (legacyIds.length > 0) {
    const query = HDocument.find({
      where: { t_id: [...new Set(legacyIds)], isValidated: true },
      select: ['t_id'],
    });
    const accepted = await (db ? query.usingConnection(db) : query);
    accepted.forEach((h) => acceptedIds.add(h.t_id));
  }
  for (const document of rows) {
    const status = resolveDocumentValidationStatus(document, {
      hasValidatedHistory: acceptedIds.has(document.id),
    });
    // eslint-disable-next-line no-param-reassign
    if (status) document.validationStatus = status;
  }
}

module.exports = { setStatuses };
