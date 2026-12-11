const crypto = require('crypto');
const env = require('../config/env');
const User = require('../models/User');
const settingsService = require('../services/settingsService');
const googleAuthService = require('../services/googleAuthService');
const tokenService = require('../services/tokenService');
const planService = require('../services/planService');
const referralService = require('../services/referralService');
const userService = require('../services/userService');
const { ApiError } = require('../utils/errors');
const { normalizeEmail, isValidEmail } = require('../utils/validation');
const { sanitizeErrorForLog } = require('../middlewares/errorHandler');

function parseOptionalDevice(body) {
  let deviceId = null;
  let deviceName = '';
  if (body.deviceId !== undefined && body.deviceId !== null && body.deviceId !== '') {
    if (typeof body.deviceId !== 'string') {
      throw new ApiError('VALIDATION_ERROR', 'deviceId must be a string', 400);
    }
    deviceId = body.deviceId.trim();
    if (!deviceId || deviceId.length > 200) {
      throw new ApiError('VALIDATION_ERROR', 'deviceId is invalid', 400);
    }
  }
  if (body.deviceName !== undefined && body.deviceName !== null) {
    if (typeof body.deviceName !== 'string') {
      throw new ApiError('VALIDATION_ERROR', 'deviceName must be a string', 400);
    }
    deviceName = body.deviceName.trim().slice(0, 100);
  }
  return { deviceId, deviceName };
}

function referralDisabledError() {
  return new ApiError('REFERRALS_DISABLED', 'The referral program is temporarily paused.', 403);
}

async function validateSignupReferral(rawCode) {
  if (rawCode === undefined || rawCode === null || rawCode === '') {
    return { enabled: false, code: '' };
  }
  if (typeof rawCode !== 'string') {
    throw new ApiError('INVALID_REFERRAL', 'Enter a valid referral code.', 400);
  }
  if (!(await settingsService.isEnabled('referralsEnabled'))) throw referralDisabledError();

  const normalized = referralService.normalizeReferralCode(rawCode);
  if (!normalized) throw new ApiError('INVALID_REFERRAL', 'Enter a valid referral code.', 400);
  const codeDoc = await referralService.findCode(normalized);
  const state = referralService.baseState(codeDoc);
  if (!state.valid) throw new ApiError('INVALID_REFERRAL', state.message, 400);
  return { enabled: true, code: normalized, codeDoc };
}

async function newUserFromGoogle(payload, device) {
  const email = normalizeEmail(payload.email);
  if (!isValidEmail(email)) throw new ApiError('INVALID_GOOGLE_TOKEN', 'Google account email is invalid.', 401);
  const signupsEnabled = await settingsService.isEnabled('signupsEnabled');
  if (!signupsEnabled) throw new ApiError('SIGNUPS_DISABLED', 'New signups are temporarily disabled.', 403);

  const username = await userService.uniqueUsername(email);
  return new User({
    googleId: String(payload.sub).trim(),
    email,
    emailVerified: true,
    name: typeof payload.name === 'string' ? payload.name.trim().slice(0, 100) : '',
    username,
    picture: userService.normalizedPicture(payload.picture),
    avatarColor: userService.avatarColorFor(email),
    plan: 'free',
    planLabel: 'Free',
    planSource: 'none',
    planSince: null,
    planExpiresAt: null,
    status: 'active',
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    lastLoginAt: new Date(),
  });
}

async function authResponse(user) {
  const { token, expiresAt } = tokenService.issueToken(user);
  return {
    token,
    expiresAt,
    user: await userService.serializeUser(user),
    plan: planService.planForUser(user),
  };
}

async function cleanupNewUser(user, personalCode) {
  if (personalCode && personalCode._id) {
    await require('../models/ReferralCode').deleteOne({ _id: personalCode._id }).catch(() => {});
  }
  if (user && user._id) await User.deleteOne({ _id: user._id }).catch(() => {});
}

async function loginFromVerifiedPayload(payload, body = {}) {
  const googleId = String(payload.sub || '').trim();
  const email = normalizeEmail(payload.email);
  if (!googleId || !isValidEmail(email)) {
    throw new ApiError('INVALID_GOOGLE_TOKEN', 'Google account identity is incomplete.', 401);
  }
  const device = parseOptionalDevice(body);
  const rawReferral = body.referralCode;
  let referralValidation = { enabled: false, code: '' };
  if (rawReferral !== undefined && rawReferral !== null && rawReferral !== '') {
    referralValidation = await validateSignupReferral(rawReferral);
  }

  let user = await User.findOne({ googleId });
  let byEmail = null;
  if (!user) {
    byEmail = await User.findOne({ email });
    if (byEmail) {
      if (byEmail.googleId && byEmail.googleId !== googleId) {
        throw new ApiError(
          'GOOGLE_ACCOUNT_MISMATCH',
          'This email is already linked to a different Google account. Contact support.',
          409
        );
      }
      user = byEmail;
    }
  }

  let created = false;
  let personalCode = null;

  if (user) {
    const restriction = typeof user.isRestricted === 'function' ? user.isRestricted() : { restricted: false };
    if (restriction.restricted) throw new ApiError('ACCOUNT_RESTRICTED', restriction.message, 403);

    if (user.googleId && user.googleId !== googleId) {
      throw new ApiError('GOOGLE_ACCOUNT_MISMATCH', 'This Google account does not match the linked account.', 409);
    }
    user.googleId = googleId;
    user.emailVerified = true;
    user.picture = userService.normalizedPicture(payload.picture) || user.picture || null;
    if (!user.name && typeof payload.name === 'string') user.name = payload.name.trim().slice(0, 100);
    if (device.deviceId) user.deviceId = device.deviceId;
    if (device.deviceName) user.deviceName = device.deviceName;
    user.lastLoginAt = new Date();
  } else {
    user = await newUserFromGoogle(payload, device);
    created = true;
    try {
      await user.save();
    } catch (error) {
      if (error && error.code === 11000) {
        const raced = await User.findOne({ googleId }).catch(() => null);
        if (raced) {
          user = raced;
          created = false;
          user.lastLoginAt = new Date();
          user.picture = userService.normalizedPicture(payload.picture) || user.picture || null;
          if (!user.name && typeof payload.name === 'string') user.name = payload.name.trim().slice(0, 100);
          if (device.deviceId) user.deviceId = device.deviceId;
          if (device.deviceName) user.deviceName = device.deviceName;
        } else {
          throw new ApiError('SIGNUP_CONFLICT', 'Could not create the account. Try signing in again.', 409);
        }
      } else {
        throw error;
      }
    }
  }

  let referralResult = null;
  try {
    if (created) {
      personalCode = await referralService.ensurePersonalReferralCode(user);
      if (referralValidation.enabled) {
        referralResult = await referralService.redeemCodeForUser(user, referralValidation.code);
      }
    } else {
      await user.save();
      if (referralValidation.enabled) {
        referralResult = await referralService.redeemCodeForUser(user, referralValidation.code);
      }
      personalCode = await referralService.ensurePersonalReferralCode(user);
    }
  } catch (error) {
    if (created) await cleanupNewUser(user, personalCode);
    if (error instanceof ApiError) throw error;
    console.error('[auth] login persistence failed', sanitizeErrorForLog(error && error.message));
    throw error;
  }

  const response = await authResponse(user);
  if (referralResult && referralResult.code) response.appliedReferral = referralResult.code;
  return response;
}

module.exports.googleLogin = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (typeof body.idToken !== 'string' || !body.idToken.trim()) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'idToken is required' } });
    }
    const payload = await googleAuthService.verifyIdToken(body.idToken);
    const result = await loginFromVerifiedPayload(payload, body);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
};

module.exports.googleCodeLogin = async (req, res, next) => {
  try {
    const body = req.body || {};
    const { code, redirectUri, codeVerifier, referralCode } = body;
    if (!code || !redirectUri) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'code and redirectUri are required' } });
    }
    if (!env.isGoogleRedirectAllowed(redirectUri)) {
      throw new ApiError('INVALID_REDIRECT_URI', 'redirectUri is not allowed for this OAuth client.', 400);
    }
    const { payload } = await googleAuthService.exchangeCode({ code, redirectUri, codeVerifier });
    const result = await loginFromVerifiedPayload(payload, {
      referralCode,
      deviceId: body.deviceId,
      deviceName: body.deviceName,
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
};

module.exports.me = async (req, res, next) => {
  try {
    return res.json({
      user: await userService.serializeUser(req.user),
      plan: planService.planForUser(req.user),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.logout = async (req, res, next) => {
  try {
    req.user.tokenVersion = (Number(req.user.tokenVersion) || 0) + 1;
    await req.user.save();
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
};

module.exports.devLogin = async (req, res, next) => {
  try {
    if (!env.devAuthEnabled) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });

    const body = req.body || {};
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'A valid email is required' } });
    }
    if (body.name !== undefined && typeof body.name !== 'string') {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'name must be a string' } });
    }

    let user = await User.findOne({ email });
    if (!user) {
      const signupsEnabled = await settingsService.isEnabled('signupsEnabled');
      if (!signupsEnabled) throw new ApiError('SIGNUPS_DISABLED', 'New signups are temporarily disabled.', 403);
      const googleId = `dev_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 40)}`;
      user = new User({
        googleId,
        email,
        emailVerified: true,
        name: (body.name || '').trim().slice(0, 100),
        username: await userService.uniqueUsername(email),
        avatarColor: userService.avatarColorFor(email),
        plan: 'free',
        planLabel: 'Free',
        planSource: 'none',
        status: 'active',
        lastLoginAt: new Date(),
      });
      await user.save();
    } else {
      const restriction = typeof user.isRestricted === 'function' ? user.isRestricted() : { restricted: false };
      if (restriction.restricted) throw new ApiError('ACCOUNT_RESTRICTED', restriction.message, 403);
      user.lastLoginAt = new Date();
      if (body.name !== undefined) user.name = body.name.trim().slice(0, 100);
      await user.save();
    }

    await referralService.ensurePersonalReferralCode(user);
    return res.json(await authResponse(user));
  } catch (error) {
    return next(error);
  }
};

module.exports._test = { loginFromVerifiedPayload, parseOptionalDevice, validateSignupReferral };
