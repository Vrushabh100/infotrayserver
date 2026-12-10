const jwt = require('jsonwebtoken');
const env = require('../config/env');
const User = require('../models/User');
const planService = require('../services/planService');
const { errorPayload } = require('../utils/errors');
const { isObjectId } = require('../utils/validation');

function bearerToken(req) {
  const header = req.headers && req.headers.authorization;
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function auth(req, res, next) {
  try {
    const token = bearerToken(req);
    if (!token) {
      return res.status(401).json(errorPayload('AUTH_REQUIRED', 'Authentication is required'));
    }

    let decoded;
    try {
      decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'], issuer: 'infotray-server' });
    } catch (error) {
      return res.status(401).json(errorPayload('INVALID_TOKEN', 'Invalid or expired token'));
    }

    const userId = decoded && (decoded.sub || decoded.uid);
    if (!userId || !isObjectId(userId)) {
      return res.status(401).json(errorPayload('INVALID_TOKEN', 'Invalid or expired token'));
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(401).json(errorPayload('INVALID_TOKEN', 'Invalid or expired token'));
    }

    const tokenVersion = Number(decoded.tv) || 0;
    const currentVersion = Number(user.tokenVersion) || 0;
    if (tokenVersion !== currentVersion) {
      return res.status(401).json(errorPayload('TOKEN_REVOKED', 'This session has been signed out. Sign in again.'));
    }

    const restriction = typeof user.isRestricted === 'function' ? user.isRestricted() : { restricted: false };
    if (restriction.restricted) {
      return res.status(403).json(errorPayload('ACCOUNT_RESTRICTED', restriction.message));
    }

    const before = {
      plan: user.plan,
      planSource: user.planSource,
      planSince: user.planSince,
      planExpiresAt: user.planExpiresAt,
      planLabel: user.planLabel,
    };
    planService.normalizeUserPlan(user);
    if (
      before.plan !== user.plan ||
      before.planSource !== user.planSource ||
      String(before.planSince) !== String(user.planSince) ||
      String(before.planExpiresAt) !== String(user.planExpiresAt) ||
      before.planLabel !== user.planLabel
    ) {
      await user.save();
    }

    req.user = user;
    req.auth = decoded;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = auth;
module.exports.bearerToken = bearerToken;
