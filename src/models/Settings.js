const mongoose = require('mongoose');

const announcementSchema = new mongoose.Schema(
  {
    active: { type: Boolean, default: false },
    title: { type: String, default: '', maxlength: 120 },
    body: { type: String, default: '', maxlength: 2000 },
    updatedAt: { type: Date, default: null },
  },
  { _id: false }
);

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: 'global' },
    signupsEnabled: { type: Boolean, default: true },
    paymentsEnabled: { type: Boolean, default: true },
    referralsEnabled: { type: Boolean, default: true },
    supportEmail: { type: String, default: '', maxlength: 254 },
    maintenanceMessage: { type: String, default: '', maxlength: 500 },
    announcement: { type: announcementSchema, default: () => ({}) },
    updatedBy: { type: String, default: 'system', maxlength: 40 },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Settings', settingsSchema);
