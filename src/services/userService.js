const crypto = require('crypto');
const User = require('../models/User');
const Payment = require('../models/Payment');
const planService = require('./planService');
const { isValidUsername, normalizeUsername, isHttpUrl } = require('../utils/validation');

const AVATAR_COLORS = [
  '#0F766E',
  '#1D4ED8',
  '#7C3AED',
  '#BE123C',
  '#B45309',
  '#15803D',
  '#0369A1',
  '#9D174D',
  '#4D7C0F',
  '#6D28D9',
];

function avatarColorFor(seed) {
  const hash = crypto.createHash('sha256').update(String(seed || 'infotray')).digest();
  return AVATAR_COLORS[hash[0] % AVATAR_COLORS.length];
}

function normalizedPicture(value) {
  if (typeof value !== 'string') return null;
  const picture = value.trim();
  if (!picture || picture.length > 1000 || !isHttpUrl(picture)) return null;
  return picture;
}

function baseUsername(email) {
  const local = String(email || '').split('@')[0] || 'user';
  let base = normalizeUsername(local.replace(/[^a-zA-Z0-9._-]/g, ''));
  base = base.replace(/^[._-]+|[._-]+$/g, '').slice(0, 22);
  if (base.length < 3) base = `${base || 'user'}user`.slice(0, 22);
  return isValidUsername(base) ? base : 'user';
}

async function uniqueUsername(email) {
  const base = baseUsername(email);
  if (!(await User.exists({ username: base }))) return base;

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const suffix = crypto.randomBytes(2).toString('hex');
    const stem = base.slice(0, Math.max(3, 30 - suffix.length - 1));
    const candidate = `${stem}-${suffix}`;
    if (isValidUsername(candidate) && !(await User.exists({ username: candidate }))) return candidate;
  }

  return `user-${Date.now().toString(36).slice(-8)}`;
}

function statsForUserSync(user, stats) {
  return {
    referrals: Number(stats && stats.referrals) || 0,
    payments: Number(stats && stats.payments) || 0,
  };
}

function userObject(user, stats) {
  const plan = planService.planIdForUser(user);
  const planSource = planService.planSourceForUser(user);
  const planDetails = planService.planObject(plan);
  return {
    id: String(user._id),
    googleId: user.googleId || null,
    email: user.email || '',
    emailVerified: Boolean(user.emailVerified),
    name: user.name || '',
    username: user.username || '',
    picture: user.picture || null,
    avatarColor: user.avatarColor || avatarColorFor(user.email),
    bio: user.bio || '',
    company: user.company || '',
    country: user.country || '',
    plan,
    planLabel: planDetails.label,
    planSource,
    planSince: user.planSince || null,
    planExpiresAt: null,
    status: user.status || 'active',
    referralCode: user.referralCode || null,
    referredBy: user.referredBy || null,
    createdAt: user.createdAt || null,
    lastLoginAt: user.lastLoginAt || null,
    stats: statsForUserSync(user, stats),
  };
}

async function batchStats(users) {
  const ids = users.map((user) => user._id).filter(Boolean);
  const referralMap = new Map();
  const paymentMap = new Map();
  if (!ids.length) return { referralMap, paymentMap };

  const [referralRows, paymentRows] = await Promise.all([
    User.aggregate([
      { $match: { referredByUserId: { $in: ids } } },
      { $group: { _id: '$referredByUserId', count: { $sum: 1 } } },
    ]),
    Payment.aggregate([
      { $match: { userId: { $in: ids }, status: 'paid' } },
      { $group: { _id: '$userId', count: { $sum: 1 } } },
    ]),
  ]);

  for (const row of referralRows) referralMap.set(String(row._id), row.count || 0);
  for (const row of paymentRows) paymentMap.set(String(row._id), row.count || 0);
  return { referralMap, paymentMap };
}

async function serializeUsers(users) {
  const { referralMap, paymentMap } = await batchStats(users);
  return users.map((user) =>
    userObject(user, {
      referrals: referralMap.get(String(user._id)) || 0,
      payments: paymentMap.get(String(user._id)) || 0,
    })
  );
}

async function serializeUser(user) {
  const [result] = await serializeUsers([user]);
  return result;
}

module.exports = {
  AVATAR_COLORS,
  avatarColorFor,
  normalizedPicture,
  uniqueUsername,
  userObject,
  serializeUser,
  serializeUsers,
};
