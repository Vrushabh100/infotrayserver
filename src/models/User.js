const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    googleId: { type: String, required: true, trim: true, maxlength: 128 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    emailVerified: { type: Boolean, default: false },
    name: { type: String, default: '', trim: true, maxlength: 100 },
    username: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      minlength: 3,
      maxlength: 30,
      match: /^[a-z0-9._-]{3,30}$/,
    },
    picture: { type: String, default: null, maxlength: 1000 },
    avatarColor: { type: String, default: '#6B7280', match: /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/ },
    bio: { type: String, default: '', trim: true, maxlength: 300 },
    company: { type: String, default: '', trim: true, maxlength: 100 },
    country: { type: String, default: '', trim: true, maxlength: 60 },

    plan: { type: String, enum: ['free', 'pro'], default: 'free' },
    planLabel: { type: String, default: 'Free' },
    planSource: { type: String, enum: ['none', 'purchase', 'referral', 'admin'], default: 'none' },
    planGrantedBy: { type: String, default: null, uppercase: true, trim: true, maxlength: 40 },
    planSince: { type: Date, default: null },
    planExpiresAt: { type: Date, default: null },
    entitlementRefs: { type: [String], default: [] },

    status: { type: String, enum: ['active', 'warned', 'suspended', 'banned'], default: 'active' },
    suspendedUntil: { type: Date, default: null },

    referralCode: { type: String, default: undefined, uppercase: true, trim: true, maxlength: 40 },
    referredBy: { type: String, default: null, uppercase: true, trim: true, maxlength: 40 },
    referredByUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    deviceId: { type: String, default: null, maxlength: 200 },
    deviceName: { type: String, default: '', maxlength: 100 },
    lastLoginAt: { type: Date, default: null },
    tokenVersion: { type: Number, default: 0, min: 0 },

    adminNote: { type: String, default: '', maxlength: 1000 },
  },
  { timestamps: true }
);

userSchema.index({ googleId: 1 }, { unique: true });
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ username: 1 }, { unique: true });
userSchema.index({ referralCode: 1 }, { unique: true, partialFilterExpression: { referralCode: { $type: 'string' } } });
userSchema.index({ referredByUserId: 1 });
userSchema.index({ planSource: 1, planGrantedBy: 1 });
userSchema.index({ status: 1, createdAt: -1 });
userSchema.index({ createdAt: -1 });

userSchema.methods.isRestricted = function isRestricted() {
  if (this.status === 'banned') {
    return {
      restricted: true,
      reason: 'banned',
      message: 'Your account has been permanently banned. Contact support if you believe this is a mistake.',
    };
  }
  if (this.status === 'suspended') {
    return {
      restricted: true,
      reason: 'suspended',
      message: 'Your account is suspended. Contact support if you believe this is a mistake.',
    };
  }
  return { restricted: false };
};

module.exports = mongoose.model('User', userSchema);
