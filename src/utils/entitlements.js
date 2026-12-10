const PLAN_IDS = ['free', 'pro'];

const PLAN_LABELS = {
  free: 'Free',
  pro: 'Pro',
};

const FREE_LIMITS = {
  profiles: 2,
  savedFields: 10,
  attachments: 0,
  attachmentMb: 0,
  dragDrops: 50,
  fileUpload: false,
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
  dragDrops: 'unlimited',
  fileUpload: true,
  dragToFill: true,
  encryption: true,
  siteConfirmation: true,
  backup: true,
  prioritySupport: true,
  encryptedSync: true,
};

const FREE_FEATURES = [
  '2 profiles',
  '10 saved fields',
  '50 drag-to-fill drops',
  'Drag-to-fill',
  'AES-GCM encryption, auto-lock and site confirmation',
  'Manual encrypted backup',
  'No file uploads',
];

const PRO_FEATURES = [
  'Unlimited profiles',
  'Unlimited saved fields',
  'Unlimited drag-to-fill drops',
  'File uploads up to 2.5 MB (10 attachments)',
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
