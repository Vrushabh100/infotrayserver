const mongoose = require('mongoose');

const bugReportSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    description: { type: String, required: true, trim: true, minlength: 10, maxlength: 4000 },
    appVersion: { type: String, default: '', trim: true, maxlength: 40 },
    platform: { type: String, default: '', trim: true, maxlength: 120 },
    source: { type: String, enum: ['extension', 'website', 'other'], default: 'other' },
    status: { type: String, enum: ['open', 'reviewing', 'resolved', 'closed'], default: 'open' },
    adminNote: { type: String, default: '', trim: true, maxlength: 2000 },
  },
  { timestamps: true }
);

bugReportSchema.index({ createdAt: -1 });
bugReportSchema.index({ status: 1, createdAt: -1 });
bugReportSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('BugReport', bugReportSchema);
