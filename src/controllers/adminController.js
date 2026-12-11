const User = require('../models/User');
const ReferralCode = require('../models/ReferralCode');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const AuditLog = require('../models/AuditLog');
const userService = require('../services/userService');
const planService = require('../services/planService');
const referralService = require('../services/referralService');
const settingsService = require('../services/settingsService');
const auditService = require('../services/auditService');
const { ApiError } = require('../utils/errors');
const { PLAN_LABELS } = require('../utils/entitlements');
const {
  isObjectId,
  escapeRegex,
  parsePagination,
  parseDate,
  isValidEmail,
  asString,
} = require('../utils/validation');

const USER_STATUSES = ['active', 'warned', 'suspended', 'banned'];
const PLANS = ['free', 'pro'];
const PAYMENT_STATUSES = ['created', 'paid', 'failed', 'refunded'];
const ORDER_STATUSES = ['created', 'processing', 'paid', 'failed', 'cancelled', 'refunded'];

function requireId(value) {
  if (!isObjectId(value)) throw new ApiError('VALIDATION_ERROR', 'Invalid id', 400);
  return value;
}

function optionalEnum(value, allowed, field) {
  if (value === undefined || value === null || value === '') return null;
  const normalized = String(value).trim().toLowerCase();
  if (!allowed.includes(normalized)) throw new ApiError('VALIDATION_ERROR', `${field} is invalid`, 400);
  return normalized;
}

function pageMeta(page, limit, total) {
  return {
    page,
    limit,
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
}

function userSummary(user) {
  if (!user) return null;
  return {
    id: String(user._id || user.id || ''),
    email: user.email || '',
    name: user.name || '',
    username: user.username || '',
  };
}

function paymentObject(payment, user) {
  return {
    id: String(payment._id || ''),
    orderId: payment.orderId,
    paymentId: payment.paymentId,
    amount: payment.amount,
    currency: payment.currency,
    plan: payment.plan,
    planLabel: PLAN_LABELS[payment.plan] || payment.plan,
    status: payment.status,
    mode: payment.mode,
    source: payment.source,
    userId: payment.userId ? String(payment.userId) : null,
    user: userSummary(user),
    createdAt: payment.createdAt || null,
    paidAt: payment.paidAt || null,
    failedAt: payment.failedAt || null,
    refundedAt: payment.refundedAt || null,
  };
}

function orderObject(order, user) {
  return {
    id: String(order._id || ''),
    orderId: order.orderId,
    amount: order.amount,
    currency: order.currency,
    plan: order.plan,
    planLabel: PLAN_LABELS[order.plan] || order.plan,
    status: order.status,
    mode: order.mode,
    userId: order.userId ? String(order.userId) : null,
    user: userSummary(user),
    createdAt: order.createdAt || null,
    paidAt: order.paidAt || null,
    failedAt: order.failedAt || null,
    refundedAt: order.refundedAt || null,
  };
}

function referralObject(codeDoc, owner) {
  return {
    id: String(codeDoc._id),
    code: codeDoc.code,
    type: codeDoc.type,
    planGrant: codeDoc.planGrant || null,
    maxUses: codeDoc.maxUses,
    usedCount: codeDoc.usedCount || 0,
    usesLeft: referralService.usesLeft(codeDoc),
    active: Boolean(codeDoc.active),
    expiresAt: codeDoc.expiresAt || null,
    note: codeDoc.note || '',
    owner: owner ? userSummary(owner) : null,
    createdAt: codeDoc.createdAt || null,
    updatedAt: codeDoc.updatedAt || null,
  };
}

function lastThirtyDayKeys() {
  const keys = [];
  const now = new Date();
  for (let offset = 29; offset >= 0; offset -= 1) {
    const date = new Date(now);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - offset);
    keys.push(date.toISOString().slice(0, 10));
  }
  return keys;
}

module.exports.health = async (req, res) => {
  return res.json({ ok: true, service: 'infotray-admin', time: new Date().toISOString() });
};

module.exports.stats = async (req, res, next) => {
  try {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - 29);

    const [
      totalUsers,
      proUsers,
      freeUsers,
      bannedUsers,
      suspendedUsers,
      warnedUsers,
      totalOrders,
      paidOrders,
      pendingOrders,
      failedOrders,
      revenueAgg,
      recentUserDocs,
      recentPaymentDocs,
      signupRows,
      revenueRows,
    ] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ plan: 'pro' }),
      User.countDocuments({ plan: 'free' }),
      User.countDocuments({ status: 'banned' }),
      User.countDocuments({ status: 'suspended' }),
      User.countDocuments({ status: 'warned' }),
      Order.countDocuments({}),
      Order.countDocuments({ status: 'paid' }),
      Order.countDocuments({ status: { $in: ['created', 'processing'] } }),
      Order.countDocuments({ status: { $in: ['failed', 'cancelled'] } }),
      Order.aggregate([{ $match: { status: 'paid' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      User.find().sort({ createdAt: -1 }).limit(5).lean(),
      Payment.find()
        .sort({ createdAt: -1 })
        .limit(8)
        .select('orderId paymentId userId amount currency plan status mode source createdAt paidAt failedAt refundedAt')
        .lean(),
      User.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
          },
        },
      ]),
      Order.aggregate([
        {
          $match: {
            status: 'paid',
            $or: [{ paidAt: { $gte: since } }, { paidAt: null, createdAt: { $gte: since } }],
          },
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: { $ifNull: ['$paidAt', '$createdAt'] },
              },
            },
            paise: { $sum: '$amount' },
          },
        },
      ]),
    ]);

    const recentPaymentUserIds = [...new Set(recentPaymentDocs.map((row) => String(row.userId)))];
    const recentPaymentUsers = await User.find({ _id: { $in: recentPaymentUserIds } })
      .select('email name username')
      .lean();
    const userMap = new Map(recentPaymentUsers.map((user) => [String(user._id), user]));
    const recentUsers = await userService.serializeUsers(recentUserDocs);

    const keys = lastThirtyDayKeys();
    const signupMap = new Map(signupRows.map((row) => [row._id, row.count || 0]));
    const revenueMap = new Map(revenueRows.map((row) => [row._id, row.paise || 0]));

    return res.json({
      users: {
        total: totalUsers,
        pro: proUsers,
        free: freeUsers,
        banned: bannedUsers,
        suspended: suspendedUsers,
        warned: warnedUsers,
      },
      revenuePaise: (revenueAgg[0] && revenueAgg[0].total) || 0,
      orders: {
        total: totalOrders,
        paid: paidOrders,
        pending: pendingOrders,
        failed: failedOrders,
      },
      recentUsers,
      recentPayments: recentPaymentDocs.map((row) => paymentObject(row, userMap.get(String(row.userId)))),
      signupsByDay: keys.map((date) => ({ date, count: signupMap.get(date) || 0 })),
      revenueByDay: keys.map((date) => ({ date, revenuePaise: revenueMap.get(date) || 0 })),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.listUsers = async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const search = req.query.search === undefined ? '' : String(req.query.search).trim().slice(0, 100);
    const plan = optionalEnum(req.query.plan, PLANS, 'plan');
    const status = optionalEnum(req.query.status, USER_STATUSES, 'status');

    const query = {};
    if (plan) query.plan = plan;
    if (status) query.status = status;
    if (search) {
      const regex = new RegExp(escapeRegex(search), 'i');
      query.$or = [{ email: regex }, { username: regex }, { name: regex }, { googleId: regex }];
    }

    const [total, users] = await Promise.all([
      User.countDocuments(query),
      User.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ]);
    const serialized = await userService.serializeUsers(users);
    return res.json({ users: serialized, ...pageMeta(page, limit, total) });
  } catch (error) {
    return next(error);
  }
};

module.exports.getUser = async (req, res, next) => {
  try {
    const id = requireId(req.params.id);
    const user = await User.findById(id).lean();
    if (!user) throw new ApiError('USER_NOT_FOUND', 'User not found', 404);

    const [recentPayments, recentOrders] = await Promise.all([
      Payment.find({ userId: user._id }).sort({ createdAt: -1 }).limit(5).lean(),
      Order.find({ userId: user._id }).sort({ createdAt: -1 }).limit(5).lean(),
    ]);

    return res.json({
      user: await userService.serializeUser(user),
      adminNote: user.adminNote || '',
      recentPayments: recentPayments.map((row) => paymentObject(row, user)),
      recentOrders: recentOrders.map((row) => orderObject(row, user)),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.updateUser = async (req, res, next) => {
  try {
    const id = requireId(req.params.id);
    const body = req.body || {};
    const plan = optionalEnum(body.plan, PLANS, 'plan');
    const status = optionalEnum(body.status, USER_STATUSES, 'status');
    let note;
    if (body.note !== undefined) {
      if (typeof body.note !== 'string') throw new ApiError('VALIDATION_ERROR', 'note must be a string', 400);
      note = body.note.trim();
      if (note.length > 1000) throw new ApiError('VALIDATION_ERROR', 'note is too long', 400);
    }
    if (!plan && !status && note === undefined) {
      throw new ApiError('VALIDATION_ERROR', 'Provide plan, status or note', 400);
    }

    const user = await User.findById(id);
    if (!user) throw new ApiError('USER_NOT_FOUND', 'User not found', 404);

    const changes = {};
    if (plan) {
      planService.setAdminPlan(user, plan);
      changes.plan = plan;
    }
    if (status) {
      user.status = status;
      user.suspendedUntil = null;
      changes.status = status;
    }
    if (note !== undefined) {
      user.adminNote = note;
      changes.note = note;
    }
    await user.save();

    await auditService.record(req, {
      action: 'user.update',
      targetType: 'user',
      targetId: user._id,
      metadata: changes,
    });

    return res.json({ user: await userService.serializeUser(user) });
  } catch (error) {
    return next(error);
  }
};

module.exports.deleteUser = async (req, res, next) => {
  try {
    const id = requireId(req.params.id);
    const user = await User.findById(id);
    if (!user) throw new ApiError('USER_NOT_FOUND', 'User not found', 404);

    const snapshot = {
      id: String(user._id),
      email: user.email,
      name: user.name,
      username: user.username,
      plan: user.plan,
      planSource: user.planSource,
      status: user.status,
      createdAt: user.createdAt,
    };
    const audit = await auditService.record(req, {
      action: 'user.delete',
      targetType: 'user',
      targetId: user._id,
      metadata: { snapshot },
    });

    await ReferralCode.deleteMany({ ownerUserId: user._id, type: 'user' });
    await User.deleteOne({ _id: user._id });

    return res.json({ ok: true, deletedId: String(user._id), auditId: String(audit._id) });
  } catch (error) {
    return next(error);
  }
};

module.exports.listPayments = async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const status = optionalEnum(req.query.status, PAYMENT_STATUSES, 'status');
    const query = status ? { status } : {};
    const [total, rows] = await Promise.all([
      Payment.countDocuments(query),
      Payment.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select('orderId paymentId userId amount currency plan status mode source createdAt paidAt failedAt refundedAt')
        .lean(),
    ]);

    const userIds = [...new Set(rows.map((row) => String(row.userId)))];
    const users = await User.find({ _id: { $in: userIds } }).select('email name username').lean();
    const map = new Map(users.map((user) => [String(user._id), user]));

    return res.json({
      payments: rows.map((row) => paymentObject(row, map.get(String(row.userId)))),
      ...pageMeta(page, limit, total),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.listOrders = async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const status = optionalEnum(req.query.status, ORDER_STATUSES, 'status');
    const query = status ? { status } : {};
    const [total, rows] = await Promise.all([
      Order.countDocuments(query),
      Order.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .select('orderId userId amount currency plan status mode createdAt paidAt failedAt refundedAt')
        .lean(),
    ]);

    const userIds = [...new Set(rows.map((row) => String(row.userId)))];
    const users = await User.find({ _id: { $in: userIds } }).select('email name username').lean();
    const map = new Map(users.map((user) => [String(user._id), user]));

    return res.json({
      orders: rows.map((row) => orderObject(row, map.get(String(row.userId)))),
      ...pageMeta(page, limit, total),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.listReferrals = async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const type = optionalEnum(req.query.type, ['invite', 'user'], 'type');
    const query = type ? { type } : {};
    const [total, rows] = await Promise.all([
      ReferralCode.countDocuments(query),
      ReferralCode.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ]);

    const ownerIds = [...new Set(rows.filter((row) => row.ownerUserId).map((row) => String(row.ownerUserId)))];
    const owners = await User.find({ _id: { $in: ownerIds } }).select('email name username').lean();
    const map = new Map(owners.map((owner) => [String(owner._id), owner]));

    return res.json({
      referrals: rows.map((row) => referralObject(row, map.get(String(row.ownerUserId)))),
      ...pageMeta(page, limit, total),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.createReferral = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (body.planGrant !== undefined && body.planGrant !== 'pro') {
      throw new ApiError('VALIDATION_ERROR', 'planGrant must be pro', 400);
    }

    let maxUses = 1;
    if (body.maxUses !== undefined && body.maxUses !== null && body.maxUses !== '') {
      maxUses = Number(body.maxUses);
      if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000000) {
        throw new ApiError('VALIDATION_ERROR', 'maxUses must be an integer from 1 to 1000000', 400);
      }
    }

    let expiresAt = null;
    if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
      expiresAt = parseDate(body.expiresAt, 'expiresAt');
    }

    let note = '';
    if (body.note !== undefined) {
      if (typeof body.note !== 'string') throw new ApiError('VALIDATION_ERROR', 'note must be a string', 400);
      note = body.note.trim();
      if (note.length > 500) throw new ApiError('VALIDATION_ERROR', 'note is too long', 400);
    }

    let code;
    if (body.code !== undefined && body.code !== null && body.code !== '') {
      if (typeof body.code !== 'string') throw new ApiError('VALIDATION_ERROR', 'code must be a string', 400);
      code = referralService.normalizeReferralCode(body.code);
      if (!code) throw new ApiError('VALIDATION_ERROR', 'code must be 4-40 characters using A-Z, 0-9 and hyphens', 400);
      if (await ReferralCode.exists({ code })) {
        throw new ApiError('REFERRAL_CODE_EXISTS', 'That referral code already exists.', 409);
      }
    } else {
      code = await referralService.generateUniqueCode('invite');
    }

    const referralCode = await ReferralCode.create({
      code,
      type: 'invite',
      ownerUserId: null,
      planGrant: 'pro',
      maxUses,
      usedCount: 0,
      active: true,
      expiresAt,
      note,
      createdBy: 'admin',
    });

    await auditService.record(req, {
      action: 'referral.create',
      targetType: 'referral',
      targetId: referralCode._id,
      metadata: { code, maxUses, expiresAt, note },
    });

    return res.json({ referral: referralObject(referralCode, null) });
  } catch (error) {
    return next(error);
  }
};

module.exports.updateReferral = async (req, res, next) => {
  try {
    const id = requireId(req.params.id);
    const body = req.body || {};
    const referralCode = await ReferralCode.findById(id);
    if (!referralCode) throw new ApiError('REFERRAL_NOT_FOUND', 'Referral code not found', 404);

    const changes = {};
    if (body.active !== undefined) {
      if (typeof body.active !== 'boolean') throw new ApiError('VALIDATION_ERROR', 'active must be a boolean', 400);
      referralCode.active = body.active;
      changes.active = body.active;
    }
    if (body.maxUses !== undefined) {
      const maxUses = Number(body.maxUses);
      if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000000) {
        throw new ApiError('VALIDATION_ERROR', 'maxUses must be an integer from 1 to 1000000', 400);
      }
      if (maxUses < Number(referralCode.usedCount || 0)) {
        throw new ApiError('VALIDATION_ERROR', 'maxUses cannot be lower than the number already used', 400);
      }
      referralCode.maxUses = maxUses;
      changes.maxUses = maxUses;
    }
    if (body.expiresAt !== undefined) {
      referralCode.expiresAt = body.expiresAt === null || body.expiresAt === '' ? null : parseDate(body.expiresAt, 'expiresAt');
      changes.expiresAt = referralCode.expiresAt;
    }
    if (body.note !== undefined) {
      if (typeof body.note !== 'string') throw new ApiError('VALIDATION_ERROR', 'note must be a string', 400);
      referralCode.note = body.note.trim();
      if (referralCode.note.length > 500) throw new ApiError('VALIDATION_ERROR', 'note is too long', 400);
      changes.note = referralCode.note;
    }
    if (!Object.keys(changes).length) throw new ApiError('VALIDATION_ERROR', 'No referral fields were provided', 400);

    await referralCode.save();
    const revocation =
      changes.active === false
        ? await referralService.revokeGrantsForCode(referralCode.code)
        : { revokedCount: 0, revokedUserIds: [] };
    await auditService.record(req, {
      action: 'referral.update',
      targetType: 'referral',
      targetId: referralCode._id,
      metadata: {
        ...changes,
        revokedUsers: revocation.revokedCount,
        revokedUserIds: revocation.revokedUserIds,
      },
    });

    const owner = referralCode.ownerUserId
      ? await User.findById(referralCode.ownerUserId).select('email name username').lean()
      : null;
    return res.json({
      referral: referralObject(referralCode, owner),
      revokedUsers: revocation.revokedCount,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.deleteReferral = async (req, res, next) => {
  try {
    const id = requireId(req.params.id);
    const referralCode = await ReferralCode.findById(id);
    if (!referralCode) throw new ApiError('REFERRAL_NOT_FOUND', 'Referral code not found', 404);

    const revocation = await referralService.revokeGrantsForCode(referralCode.code);
    const audit = await auditService.record(req, {
      action: 'referral.delete',
      targetType: 'referral',
      targetId: referralCode._id,
      metadata: {
        code: referralCode.code,
        type: referralCode.type,
        usedCount: referralCode.usedCount,
        revokedUsers: revocation.revokedCount,
        revokedUserIds: revocation.revokedUserIds,
      },
    });
    await referralCode.deleteOne();
    return res.json({
      ok: true,
      deletedId: String(id),
      auditId: String(audit._id),
      revokedUsers: revocation.revokedCount,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.getSettings = async (req, res, next) => {
  try {
    const settings = await settingsService.getSettings();
    return res.json({ settings: settingsService.publicSettings(settings) });
  } catch (error) {
    return next(error);
  }
};

module.exports.updateSettings = async (req, res, next) => {
  try {
    const body = req.body || {};
    const patch = {};
    for (const field of ['signupsEnabled', 'paymentsEnabled', 'referralsEnabled']) {
      if (body[field] !== undefined) {
        if (typeof body[field] !== 'boolean') {
          throw new ApiError('VALIDATION_ERROR', `${field} must be a boolean`, 400);
        }
        patch[field] = body[field];
      }
    }
    if (body.supportEmail !== undefined) {
      if (typeof body.supportEmail !== 'string') {
        throw new ApiError('VALIDATION_ERROR', 'supportEmail must be a string', 400);
      }
      const email = body.supportEmail.trim();
      if (email && !isValidEmail(email)) {
        throw new ApiError('VALIDATION_ERROR', 'supportEmail is invalid', 400);
      }
      patch.supportEmail = email;
    }
    if (body.maintenanceMessage !== undefined) {
      patch.maintenanceMessage = asString(body.maintenanceMessage, 'maintenanceMessage', 500, { allowEmpty: true });
    }
    if (body.announcement !== undefined) {
      if (!body.announcement || typeof body.announcement !== 'object' || Array.isArray(body.announcement)) {
        throw new ApiError('VALIDATION_ERROR', 'announcement must be an object', 400);
      }
      const announcement = body.announcement;
      const title = announcement.title === undefined ? '' : announcement.title;
      const message = announcement.body === undefined ? '' : announcement.body;
      if (typeof title !== 'string' || typeof message !== 'string') {
        throw new ApiError('VALIDATION_ERROR', 'announcement title and body must be strings', 400);
      }
      if (announcement.active !== undefined && typeof announcement.active !== 'boolean') {
        throw new ApiError('VALIDATION_ERROR', 'announcement.active must be a boolean', 400);
      }
      patch.announcement = {
        active: announcement.active === true,
        title: title.trim().slice(0, 120),
        body: message.trim().slice(0, 2000),
        updatedAt: new Date(),
      };
    }
    if (!Object.keys(patch).length) throw new ApiError('VALIDATION_ERROR', 'No settings were provided', 400);

    const settings = await settingsService.updateSettings(patch, 'admin');
    await auditService.record(req, {
      action: 'settings.update',
      targetType: 'settings',
      targetId: 'global',
      metadata: Object.keys(patch),
    });
    return res.json({ settings: settingsService.publicSettings(settings) });
  } catch (error) {
    return next(error);
  }
};

module.exports.getAudit = async (req, res, next) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const query = {};
    if (req.query.action !== undefined) {
      const action = String(req.query.action).trim().slice(0, 80);
      if (action) query.action = action;
    }
    if (req.query.targetType !== undefined) {
      const targetType = String(req.query.targetType).trim().slice(0, 40);
      if (targetType) query.targetType = targetType;
    }
    const [total, audit] = await Promise.all([
      AuditLog.countDocuments(query),
      AuditLog.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ]);
    return res.json({ audit, ...pageMeta(page, limit, total) });
  } catch (error) {
    return next(error);
  }
};

module.exports._test = {
  userSummary,
  paymentObject,
  orderObject,
  referralObject,
};
