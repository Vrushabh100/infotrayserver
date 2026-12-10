const mongoose = require('mongoose');

const referralCodeSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true, maxlength: 40 },
    type: { type: String, enum: ['invite', 'user'], required: true },
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    planGrant: { type: String, enum: ['pro', null], default: null },
    maxUses: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    usedBy: { type: [mongoose.Schema.Types.ObjectId], ref: 'User', default: [] },
    active: { type: Boolean, default: true },
    expiresAt: { type: Date, default: null },
    note: { type: String, default: '', trim: true, maxlength: 500 },
    createdBy: { type: String, enum: ['admin', 'system'], default: 'system' },
  },
  { timestamps: true }
);

referralCodeSchema.index({ code: 1 }, { unique: true });
referralCodeSchema.index(
  { ownerUserId: 1 },
  { unique: true, partialFilterExpression: { ownerUserId: { $type: 'objectId' } } }
);
referralCodeSchema.index({ type: 1, active: 1, createdAt: -1 });

module.exports = mongoose.model('ReferralCode', referralCodeSchema);
