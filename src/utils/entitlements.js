const PLAN_IDS = ['free', 'pro'];

const PLAN_LABELS = {
  free: 'Free',
  pro: 'Pro',
};

const FREE_LIMITS = {
  profiles: 1,
  savedFields: 30,
  attachments: 1,
  attachmentMb: 1,
  dragToFill: true,
  encryption: true,
  siteConfirmation: true,
  backup: true,
  prioritySupport: false,
  encryptedSync: false,
};

const PRO_LIMITS = {
  profiles: 'unlimited',
  savedFields: 'unlimited',
  attachments: 10,
  attachmentMb: 2.5,
  dragToFill: true,
  encryption: true,
  siteConfirmation: true,
  backup: true,
  prioritySupport: true,
  encryptedSync: true,
};

const FREE_FEATURES = [
  '1 profile',
  '30 saved fields',
  '1 attachment (up to 1 MB)',
  'Drag-to-fill',
  'AES-GCM encryption, auto-lock and site confirmation',
  'Manual encrypted backup',
];

const PRO_FEATURES = [
  'Unlimited profiles',
  'Unlimited saved fields',
  '10 attachments (up to 2.5 MB each)',
  'All Free features',
  'Priority support and early builds',
  'Encrypted sync (future)',
];

function normalizePlanId(plan) {
  return String(plan || '').trim().toLowerCase() === 'pro' ? 'pro' : 'free';
}

function buildPlan(plan, priceInr) {
  const planId = normalizePlanId(plan);
  const isPro = planId === 'pro';
  return {
    plan: planId,
    label: PLAN_LABELS[planId],
    priceInr: isPro ? Number(priceInr) : 0,
    lifetime: isPro,
    limits: { ...(isPro ? PRO_LIMITS : FREE_LIMITS) },
    features: (isPro ? PRO_FEATURES : FREE_FEATURES).slice(),
  };
}

module.exports = {
  PLAN_IDS,
  PLAN_LABELS,
  FREE_LIMITS,
  PRO_LIMITS,
  FREE_FEATURES,
  PRO_FEATURES,
  normalizePlanId,
  buildPlan,
};
