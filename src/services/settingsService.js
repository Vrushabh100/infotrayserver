const Settings = require('../models/Settings');

const DEFAULTS = {
  key: 'global',
  signupsEnabled: true,
  paymentsEnabled: true,
  referralsEnabled: true,
  supportEmail: '',
  maintenanceMessage: '',
  announcement: { active: false, title: '', body: '', updatedAt: null },
  updatedBy: 'system',
};

async function ensureSettings() {
  try {
    return await Settings.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: DEFAULTS },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error && error.code === 11000) return Settings.findOne({ key: 'global' });
    throw error;
  }
}

async function getSettings() {
  return ensureSettings();
}

async function isEnabled(field) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULTS, field)) return true;
  const settings = await getSettings();
  return settings[field] !== false;
}

async function updateSettings(patch, actor = 'admin') {
  await ensureSettings();
  const updates = { ...patch, updatedBy: actor };
  return Settings.findOneAndUpdate({ key: 'global' }, { $set: updates }, { returnDocument: 'after', runValidators: true });
}

function publicSettings(settings) {
  return {
    signupsEnabled: settings.signupsEnabled !== false,
    paymentsEnabled: settings.paymentsEnabled !== false,
    referralsEnabled: settings.referralsEnabled !== false,
    supportEmail: settings.supportEmail || '',
    maintenanceMessage: settings.maintenanceMessage || '',
    announcement: {
      active: Boolean(settings.announcement && settings.announcement.active),
      title: (settings.announcement && settings.announcement.title) || '',
      body: (settings.announcement && settings.announcement.body) || '',
      updatedAt: (settings.announcement && settings.announcement.updatedAt) || null,
    },
    updatedAt: settings.updatedAt || null,
  };
}

module.exports = {
  DEFAULTS,
  ensureSettings,
  getSettings,
  isEnabled,
  updateSettings,
  publicSettings,
};
