const crypto = require('crypto');
const ReferralCode = require('../models/ReferralCode');
const User = require('../models/User');
const planService = require('./planService');
const { ApiError } = require('../utils/errors');
const { normalizeCode } = require('../utils/validation');
const { generatePersonalReferralCode, generateInviteCode } = require('../utils/codes');

const MAX_CODE_LENGTH = 40;
const CODE_RE = /^[A-Z0-9-]{4,40}$/;

function normalizeReferralCode(value) {
  const code = normalizeCode(value);
  if (!code || code.length > MAX_CODE_LENGTH || !CODE_RE.test(code)) return '';
  return code;
}

function codeExpired(codeDoc, now = Date.now()) {
  return Boolean(codeDoc && codeDoc.expiresAt && new Date(codeDoc.expiresAt).getTime() <= now);
}

function usesLeft(codeDoc) {
  if (!codeDoc) return 0;
  if (codeDoc.maxUses === null || codeDoc.maxUses === undefined) return null;
  return Math.max(0, Number(codeDoc.maxUses) - Number(codeDoc.usedCount || 0));
}

function baseState(codeDoc) {
  if (!codeDoc || !codeDoc.active) {
    return { valid: false, status: 400, code: 'INVALID_REFERRAL', message: 'Invalid or inactive referral code.' };
  }
  if (codeExpired(codeDoc)) {
    return { valid: false, status: 400, code: 'INVALID_REFERRAL', message: 'This referral code has expired.' };
  }
  if (codeDoc.maxUses !== null && codeDoc.maxUses !== undefined) {
    if (Number(codeDoc.usedCount || 0) >= Number(codeDoc.maxUses)) {
      return { valid: false, status: 400, code: 'INVALID_REFERRAL', message: 'This referral code has reached its usage limit.' };
    }
  }
  return { valid: true };
}

async function findCode(rawCode) {
  const code = normalizeReferralCode(rawCode);
  if (!code) return null;
  return ReferralCode.findOne({ code });
}

function publicValidation(rawCode, codeDoc) {
  const code = normalizeReferralCode(rawCode);
  if (!codeDoc) {
    return {
      valid: false,
      code: code || String(rawCode || '').trim().toUpperCase(),
      type: null,
      plan: null,
      usesLeft: 0,
      message: 'Referral code not found.',
    };
  }
  const state = baseState(codeDoc);
  return {
    valid: state.valid,
    code: codeDoc.code,
    type: codeDoc.type,
    plan: codeDoc.planGrant || null,
    usesLeft: usesLeft(codeDoc),
    message: state.valid
      ? codeDoc.type === 'invite'
        ? 'Invite code is valid and grants Pro lifetime.'
        : 'Personal referral code is valid. It records the referral without granting a paid plan.'
      : state.message,
  };
}

async function generateUniqueCode(type) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = type === 'invite' ? generateInviteCode() : generatePersonalReferralCode();
    if (!(await ReferralCode.exists({ code }))) return code;
  }
  return `INF-${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

async function ensurePersonalReferralCode(user) {
  if (!user || !user._id) throw new Error('A user is required to create a personal referral code');

  if (user.referralCode) {
    const existing = await ReferralCode.findOne({
      code: normalizeReferralCode(user.referralCode),
      type: 'user',
      ownerUserId: user._id,
    });
    if (existing) return existing;
  }

  let preferred = normalizeReferralCode(user.referralCode) || null;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const code = preferred || (await generateUniqueCode('user'));
    preferred = null;
    try {
      const codeDoc = await ReferralCode.create({
        code,
        type: 'user',
        ownerUserId: user._id,
        planGrant: null,
        maxUses: null,
        usedCount: 0,
        active: true,
        note: 'Personal referral code',
        createdBy: 'system',
      });
      await User.updateOne({ _id: user._id }, { $set: { referralCode: code } });
      user.referralCode = code;
      return codeDoc;
    } catch (error) {
      if (error && error.code === 11000) {
        const existing = await ReferralCode.findOne({ ownerUserId: user._id, type: 'user' });
        if (existing) {
          if (user.referralCode !== existing.code) {
            await User.updateOne({ _id: user._id }, { $set: { referralCode: existing.code } });
            user.referralCode = existing.code;
          }
          return existing;
        }
        continue;
      }
      throw error;
    }
  }
  throw new ApiError('REFERRAL_CODE_FAILED', 'Could not create a referral code. Try again.', 500);
}

function previewForApply(rawCode, user) {
  const normalized = normalizeReferralCode(rawCode);
  if (!normalized) {
    throw new ApiError('INVALID_REFERRAL', 'Enter a valid referral code.', 400);
  }
  if (user && user.referredBy) {
    if (String(user.referredBy).toUpperCase() === normalized) {
      return { alreadyReferred: true, code: normalized };
    }
    throw new ApiError('REFERRAL_ALREADY_APPLIED', 'This account has already used a referral code.', 409);
  }
  return { alreadyReferred: false, code: normalized };
}

async function claimCode(codeDoc, userId) {
  const now = new Date();
  const filter = {
    _id: codeDoc._id,
    active: true,
    usedBy: { $ne: userId },
    $and: [
      { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
      {
        $or: [
          { maxUses: null },
          { maxUses: { $exists: false } },
          { $expr: { $lt: [{ $ifNull: ['$usedCount', 0] }, '$maxUses'] } },
        ],
      },
    ],
  };
  return ReferralCode.findOneAndUpdate(
    filter,
    { $inc: { usedCount: 1 }, $addToSet: { usedBy: userId } },
    { returnDocument: 'after' }
  );
}

async function releaseClaim(codeDoc, userId) {
  if (!codeDoc || !userId) return;
  await ReferralCode.updateOne(
    { _id: codeDoc._id, usedBy: userId },
    { $inc: { usedCount: -1 }, $pull: { usedBy: userId } }
  ).catch(() => {});
}

async function redeemCodeForUser(user, rawCode) {
  if (!user || !user._id) throw new ApiError('AUTH_REQUIRED', 'Authentication is required', 401);

  const preview = previewForApply(rawCode, user);
  if (preview.alreadyReferred) {
    return {
      applied: true,
      alreadyReferred: true,
      planGranted: false,
      plan: planService.planIdForUser(user),
      message: 'This referral code is already applied to this account.',
      code: preview.code,
    };
  }

  const codeDoc = await findCode(preview.code);
  if (!codeDoc) throw new ApiError('INVALID_REFERRAL', 'Invalid referral code.', 400);
  if (codeDoc.ownerUserId && String(codeDoc.ownerUserId) === String(user._id)) {
    throw new ApiError('SELF_REFERRAL', 'You cannot use your own referral code.', 400);
  }

  const state = baseState(codeDoc);
  if (!state.valid) throw new ApiError(state.code, state.message, state.status);

  let claimed = await claimCode(codeDoc, user._id);
  let alreadyClaimed = false;
  if (!claimed) {
    // A concurrent request may have already claimed this code for the same user.
    // Reuse that claim so both requests can converge on one idempotent outcome.
    const existingClaim = await ReferralCode.findOne({ _id: codeDoc._id, usedBy: user._id });
    if (!existingClaim) {
      const fresh = await User.findById(user._id).lean();
      if (!fresh) throw new ApiError('USER_NOT_FOUND', 'User not found', 404);
      const freshCode = normalizeReferralCode(fresh.referredBy);
      if (freshCode && freshCode === preview.code) {
        return {
          applied: true,
          alreadyReferred: true,
          planGranted: false,
          plan: planService.planIdForUser(fresh),
          message: 'This referral code is already applied to this account.',
          code: freshCode,
        };
      }
      if (freshCode) {
        throw new ApiError('REFERRAL_ALREADY_APPLIED', 'This account has already used a referral code.', 409);
      }
      throw new ApiError('INVALID_REFERRAL', 'This referral code is not available.', 400);
    }
    claimed = existingClaim;
    alreadyClaimed = true;
  }

  const planGranted = claimed.planGrant === 'pro' && user.plan !== 'pro';
  const now = new Date();
  const set = {
    referredBy: claimed.code,
    referredByUserId: claimed.ownerUserId || null,
  };

  if (claimed.planGrant === 'pro') {
    set.plan = 'pro';
    set.planLabel = 'Pro';
    set.planExpiresAt = null;
    set.planGrantedBy = {
      $cond: [{ $eq: ['$plan', 'pro'] }, { $ifNull: ['$planGrantedBy', null] }, claimed.code],
    };
    set.planSource = {
      $cond: [
        { $eq: ['$plan', 'pro'] },
        {
          $cond: [
            { $in: [{ $ifNull: ['$planSource', 'none'] }, ['purchase', 'referral', 'admin']] },
            { $ifNull: ['$planSource', 'admin'] },
            'admin',
          ],
        },
        'referral',
      ],
    };
    set.planSince = {
      $cond: [
        { $eq: ['$plan', 'pro'] },
        { $ifNull: ['$planSince', now] },
        now,
      ],
    };
  }

  let updated;
  try {
    updated = await User.findOneAndUpdate(
      {
        _id: user._id,
        $or: [{ referredBy: null }, { referredBy: '' }, { referredBy: { $exists: false } }],
      },
      [{ $set: set }],
      { returnDocument: 'after', updatePipeline: true }
    );
  } catch (error) {
    if (!alreadyClaimed) await releaseClaim(claimed, user._id);
    throw error;
  }

  if (!updated) {
    const fresh = await User.findById(user._id).lean();
    if (!fresh) {
      if (!alreadyClaimed) await releaseClaim(claimed, user._id);
      throw new ApiError('USER_NOT_FOUND', 'User not found', 404);
    }
    const freshCode = normalizeReferralCode(fresh.referredBy);
    if (freshCode && freshCode === preview.code) {
      return {
        applied: true,
        alreadyReferred: true,
        planGranted: false,
        plan: planService.planIdForUser(fresh),
        message: 'This referral code is already applied to this account.',
        code: freshCode,
      };
    }
    if (!alreadyClaimed) await releaseClaim(claimed, user._id);
    if (freshCode) {
      throw new ApiError('REFERRAL_ALREADY_APPLIED', 'This account has already used a referral code.', 409);
    }
    throw new ApiError('REFERRAL_ALREADY_APPLIED', 'This account has already used a referral code.', 409);
  }

  user.referredBy = updated.referredBy;
  user.referredByUserId = updated.referredByUserId;
  user.plan = updated.plan;
  user.planLabel = updated.planLabel;
  user.planSource = updated.planSource;
  user.planSince = updated.planSince;
  user.planExpiresAt = updated.planExpiresAt;

  return {
    applied: true,
    alreadyReferred: false,
    planGranted,
    plan: planService.planIdForUser(user),
    message: planGranted
      ? 'Invite applied. Pro lifetime is now active.'
      : 'Referral applied. Your account is linked to the person who invited you.',
    code: claimed.code,
    type: claimed.type,
  };
}

async function revokeGrantsForCode(rawCode) {
  const code = normalizeReferralCode(rawCode) || String(rawCode || '').trim().toUpperCase();
  if (!code) return { code: '', revokedUserIds: [], revokedCount: 0 };
  const marker = `referral:${code}`;
  const linkFilter = {
    $or: [{ planGrantedBy: code }, { entitlementRefs: code }, { entitlementRefs: marker }],
  };
  const candidates = await User.find({
    plan: 'pro',
    planSource: 'referral',
    ...linkFilter,
  })
    .select('_id planGrantedBy entitlementRefs')
    .lean();

  const revokedUserIds = [];
  for (const candidate of candidates) {
    const refs = Array.isArray(candidate.entitlementRefs) ? candidate.entitlementRefs.map(String) : [];
    const linkedByTarget =
      candidate.planGrantedBy === code || refs.includes(code) || refs.includes(marker);
    const linkedElsewhere =
      (candidate.planGrantedBy && candidate.planGrantedBy !== code) ||
      refs.some((ref) => ref !== code && ref !== marker);
    if (!linkedByTarget || linkedElsewhere) continue;

    const updated = await User.updateOne(
      { _id: candidate._id, plan: 'pro', planSource: 'referral', ...linkFilter },
      {
        $set: {
          plan: 'free',
          planLabel: 'Free',
          planSource: 'none',
          planSince: null,
          planExpiresAt: null,
          planGrantedBy: null,
        },
        $pull: { entitlementRefs: { $in: [code, marker] } },
      }
    );
    if (updated.modifiedCount) revokedUserIds.push(String(candidate._id));
  }

  return { code, revokedUserIds, revokedCount: revokedUserIds.length };
}

async function personalOverview(user) {
  const codeDoc = await ensurePersonalReferralCode(user);
  const [signups, recentUsers] = await Promise.all([
    User.countDocuments({ referredByUserId: user._id }),
    User.find({ referredByUserId: user._id })
      .sort({ createdAt: -1 })
      .limit(10)
      .select('name username plan createdAt')
      .lean(),
  ]);

  return {
    code: codeDoc.code,
    signups,
    recent: recentUsers.map((item) => ({
      name: item.name || item.username || 'Infotray user',
      at: item.createdAt || null,
      plan: planService.planIdForUser(item),
    })),
  };
}

module.exports = {
  MAX_CODE_LENGTH,
  CODE_RE,
  normalizeReferralCode,
  codeExpired,
  baseState,
  findCode,
  publicValidation,
  generateUniqueCode,
  ensurePersonalReferralCode,
  previewForApply,
  redeemCodeForUser,
  revokeGrantsForCode,
  personalOverview,
  usesLeft,
};
