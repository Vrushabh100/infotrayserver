const BugReport = require('../models/BugReport');
const { ApiError } = require('../utils/errors');
const { parsePagination } = require('../utils/validation');

const BUG_REPORT_SOURCES = ['extension', 'website', 'other'];
const BUG_REPORT_STATUSES = ['open', 'reviewing', 'resolved', 'closed'];

function sanitizeMetadataText(value) {
  return String(value)
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function optionalText(value, field, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new ApiError('VALIDATION_ERROR', `${field} must be a string`, 400);
  }
  if (value.length > maxLength) {
    throw new ApiError('VALIDATION_ERROR', `${field} is too long`, 400);
  }
  return sanitizeMetadataText(value).slice(0, maxLength);
}

function pageMeta(page, limit, total) {
  return {
    page,
    limit,
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
}

function reportObject(report) {
  return {
    id: String(report._id),
    userId: report.userId ? String(report.userId) : null,
    description: report.description,
    appVersion: report.appVersion || '',
    platform: report.platform || '',
    source: report.source,
    status: report.status,
    adminNote: report.adminNote || '',
    createdAt: report.createdAt || null,
    updatedAt: report.updatedAt || null,
  };
}

module.exports.create = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (typeof body.description !== 'string') {
      throw new ApiError('VALIDATION_ERROR', 'description must be a string', 400);
    }
    const description = body.description.trim();
    if (description.length < 10 || description.length > 4000) {
      throw new ApiError('VALIDATION_ERROR', 'description must be between 10 and 4000 characters', 400);
    }

    const appVersion = optionalText(body.appVersion, 'appVersion', 40);
    const platform = optionalText(body.platform, 'platform', 120);

    let source = 'other';
    if (body.source !== undefined && body.source !== null && String(body.source).trim() !== '') {
      if (typeof body.source !== 'string') {
        throw new ApiError('VALIDATION_ERROR', 'source is invalid', 400);
      }
      source = body.source.trim().toLowerCase();
      if (!BUG_REPORT_SOURCES.includes(source)) {
        throw new ApiError('VALIDATION_ERROR', 'source is invalid', 400);
      }
    }

    const report = await BugReport.create({
      userId: req.user._id,
      description,
      appVersion,
      platform,
      source,
      status: 'open',
    });

    return res.json({ ok: true, id: String(report._id) });
  } catch (error) {
    return next(error);
  }
};

module.exports.adminList = async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    let status = null;
    if (req.query.status !== undefined && req.query.status !== null && String(req.query.status).trim() !== '') {
      if (typeof req.query.status !== 'string') {
        throw new ApiError('VALIDATION_ERROR', 'status is invalid', 400);
      }
      status = req.query.status.trim().toLowerCase();
      if (!BUG_REPORT_STATUSES.includes(status)) {
        throw new ApiError('VALIDATION_ERROR', 'status is invalid', 400);
      }
    }

    const query = status ? { status } : {};
    const [total, reports] = await Promise.all([
      BugReport.countDocuments(query),
      BugReport.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ]);

    return res.json({
      reports: reports.map(reportObject),
      ...pageMeta(page, limit, total),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports._test = {
  BUG_REPORT_SOURCES,
  BUG_REPORT_STATUSES,
  reportObject,
  sanitizeMetadataText,
};
