const env = require('../config/env');
const { buildPlan, normalizePlanId } = require('../utils/entitlements');

const VALID_SOURCES = ['none', 'purchase', 'referral', 'admin'];

function planObject(plan) {
  return buildPlan(normalizePlanId(plan), env.proPriceInr);
}

function planForUser(user) {
  return planObject(user && user.plan);
}

function planSourceForUser(user) {
  if (!user || user.plan !== 'pro') return 'none';
  return VALID_SOURCES.includes(user.planSource) && user.planSource !== 'none' ? user.planSource : 'admin';
}

function planIdForUser(user) {
  return normalizePlanId(user && user.plan);
}

function setAdminPlan(user, plan) {
  const nextPlan = normalizePlanId(plan);
  if (nextPlan === 'free') {
    user.plan = 'free';
    user.planLabel = 'Free';
    user.planSource = 'none';
    user.planGrantedBy = null;
    user.planSince = null;
    user.planExpiresAt = null;
    return;
  }
  if (user.plan !== 'pro') user.planSince = new Date();
  user.plan = 'pro';
  user.planLabel = 'Pro';
  user.planSource = 'admin';
  user.planExpiresAt = null;
}

function normalizeUserPlan(user) {
  if (!user) return;
  if (user.plan !== 'pro') {
    user.plan = 'free';
    user.planLabel = 'Free';
    user.planSource = 'none';
    user.planGrantedBy = null;
    user.planSince = null;
    user.planExpiresAt = null;
    return;
  }
  user.planLabel = 'Pro';
  user.planExpiresAt = null;
  if (!VALID_SOURCES.includes(user.planSource) || user.planSource === 'none') {
    user.planSource = 'admin';
  }
}

module.exports = {
  VALID_SOURCES,
  planObject,
  planForUser,
  planSourceForUser,
  planIdForUser,
  setAdminPlan,
  normalizeUserPlan,
};
