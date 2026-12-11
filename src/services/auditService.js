const AuditLog = require('../models/AuditLog');
const { sanitizeErrorForLog } = require('../middlewares/errorHandler');

async function record(req, entry) {
  try {
    return await AuditLog.create({
      actor: entry.actor || 'admin',
      action: entry.action,
      targetType: entry.targetType || '',
      targetId: entry.targetId ? String(entry.targetId) : '',
      metadata: entry.metadata || null,
      ip: req && req.ip ? String(req.ip).slice(0, 64) : '',
    });
  } catch (error) {
    console.error('[audit] failed to write audit entry', sanitizeErrorForLog(error && error.message));
    throw error;
  }
}

module.exports = { record };
