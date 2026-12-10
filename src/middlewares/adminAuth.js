const crypto = require('crypto');
const env = require('../config/env');
const { errorPayload } = require('../utils/errors');

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest();
}

function secureCompare(a, b) {
  const left = digest(a);
  const right = digest(b);
  return crypto.timingSafeEqual(left, right);
}

function adminAuth(req, res, next) {
  if (!env.adminApiKey) {
    return res.status(503).json(errorPayload('ADMIN_NOT_CONFIGURED', 'Admin API is not configured'));
  }

  const header = req.headers ? req.headers['x-admin-key'] : '';
  if (typeof header !== 'string' || !header) {
    return res.status(401).json(errorPayload('ADMIN_AUTH_REQUIRED', 'A valid x-admin-key header is required'));
  }

  if (!secureCompare(header.trim(), env.adminApiKey)) {
    return res.status(401).json(errorPayload('INVALID_ADMIN_KEY', 'Invalid admin key'));
  }

  req.admin = { actor: 'admin' };
  return next();
}

module.exports = adminAuth;
