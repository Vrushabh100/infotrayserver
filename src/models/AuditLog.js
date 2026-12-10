const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema(
  {
    actor: { type: String, default: 'admin', maxlength: 60 },
    action: { type: String, required: true, maxlength: 80, index: true },
    targetType: { type: String, default: '', maxlength: 40 },
    targetId: { type: String, default: '', maxlength: 120, index: true },
    metadata: { type: mongoose.Schema.Types.Mixed, default: null },
    ip: { type: String, default: '', maxlength: 64 },
  },
  { timestamps: true }
);

auditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
