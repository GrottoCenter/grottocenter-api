/**
 * parseMultipart
 *
 * @module      :: Policy
 * @description :: Parses the multipart body of an action that accepts files,
 *                 within the limits sails.config.multipartUploads sets for it.
 *                 Listed after tokenAuth, so nothing is read for a caller who
 *                 is not authenticated.
 * @docs        :: http://sailsjs.org/#!documentation/policies
 *
 */
const parseMultipartUpload = require('../utils/parseMultipartUpload');

module.exports = (req, res, next) => {
  const action = req.options?.action;
  const upload = sails.config.multipartUploads?.[action];
  if (!upload) {
    sails.log.error('No multipart upload limits configured for', action);
    return res.serverError();
  }
  return parseMultipartUpload(upload, req, res, next);
};
