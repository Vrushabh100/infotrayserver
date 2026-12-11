const Order = require('../models/Order');
const Payment = require('../models/Payment');
const User = require('../models/User');
const { ApiError } = require('../utils/errors');
const { sanitizeErrorForLog } = require('../middlewares/errorHandler');

const BLOCKED_STATUSES = new Set(['failed', 'cancelled', 'refunded']);

function sanitizeRaw(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const allowed = ['id', 'order_id', 'payment_id', 'amount', 'currency', 'status', 'method', 'created_at'];
  const clean = {};
  for (const key of allowed) {
    if (raw[key] !== undefined && raw[key] !== null) clean[key] = raw[key];
  }
  return clean;
}

function assertOrderIntegrity(order, entity) {
  if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
  if (entity) {
    if (entity.order_id && String(entity.order_id) !== String(order.orderId)) {
      throw new ApiError('PAYMENT_MISMATCH', 'Payment does not match this order.', 400);
    }
    if (entity.amount !== undefined && Number(entity.amount) !== Number(order.amount)) {
      throw new ApiError('PAYMENT_MISMATCH', 'Payment amount does not match this order.', 400);
    }
    if (entity.currency && String(entity.currency) !== String(order.currency)) {
      throw new ApiError('PAYMENT_MISMATCH', 'Payment currency does not match this order.', 400);
    }
  }
}

async function upsertPaymentRecord(order, paymentId, raw, source, status = 'paid') {
  const now = new Date();
  const update = {
    userId: order.userId,
    orderId: order.orderId,
    amount: order.amount,
    currency: order.currency,
    plan: order.plan,
    status,
    mode: order.mode,
    source: source || 'payment',
    raw: sanitizeRaw(raw),
  };
  if (status === 'paid') update.paidAt = now;
  if (status === 'failed') update.failedAt = now;
  if (status === 'refunded') update.refundedAt = now;

  return Payment.findOneAndUpdate(
    { paymentId },
    { $set: update, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: true }
  );
}

async function releaseProcessing(orderId, paymentId) {
  await Order.findOneAndUpdate(
    { orderId, status: 'processing', paymentId },
    { $set: { status: 'created', paymentId: null, processingAt: null } }
  ).catch((error) => {
    console.error('[payments] could not release processing order', sanitizeErrorForLog(error && error.message));
  });
}

async function applyPurchaseEntitlement(userId, orderId) {
  const now = new Date();
  const result = await User.updateOne(
    { _id: userId },
    [
      {
        $set: {
          plan: 'pro',
          planLabel: 'Pro',
          planSource: 'purchase',
          planGrantedBy: null,
          planExpiresAt: null,
          planSince: {
            $cond: [
              {
                $and: [
                  { $eq: ['$plan', 'pro'] },
                  { $ne: [{ $ifNull: ['$planSince', null] }, null] },
                ],
              },
              '$planSince',
              now,
            ],
          },
          entitlementRefs: {
            $setUnion: [{ $ifNull: ['$entitlementRefs', []] }, [String(orderId)]],
          },
        },
      },
    ],
    { updatePipeline: true }
  );
  return result.matchedCount > 0;
}

async function settlePaidOrder({ orderId, paymentId, raw, source, mode, user }) {
  if (!orderId || !paymentId) {
    throw new ApiError('VALIDATION_ERROR', 'orderId and paymentId are required', 400);
  }

  let order = await Order.findOne({ orderId });
  if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
  if (user && String(order.userId) !== String(user._id)) {
    throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
  }
  if (mode && order.mode !== mode) {
    throw new ApiError('ORDER_MODE_MISMATCH', 'This order cannot be settled in the current payment mode.', 409);
  }

  if (order.status === 'paid') {
    if (order.paymentId === paymentId) {
      await upsertPaymentRecord(order, paymentId, raw, source, 'paid');
    }
    return {
      status: 'paid',
      plan: order.plan,
      applied: false,
      alreadyPaid: true,
      paymentId: order.paymentId,
      order,
    };
  }
  if (BLOCKED_STATUSES.has(order.status)) {
    throw new ApiError('ORDER_NOT_PAYABLE', `This order is ${order.status} and cannot be paid.`, 409);
  }

  const existingPayment = await Payment.findOne({ paymentId }).lean();
  if (existingPayment && String(existingPayment.orderId) !== String(order.orderId)) {
    throw new ApiError('PAYMENT_ALREADY_USED', 'This payment is already linked to another order.', 409);
  }

  const claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      status: { $in: ['created', 'processing'] },
      $or: [{ paymentId: null }, { paymentId: { $exists: false } }, { paymentId }],
    },
    { $set: { status: 'processing', paymentId, processingAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!claimed) {
    order = await Order.findOne({ orderId });
    if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
    if (order.status === 'paid') {
      if (order.paymentId === paymentId) await upsertPaymentRecord(order, paymentId, raw, source, 'paid');
      return {
        status: 'paid',
        plan: order.plan,
        applied: false,
        alreadyPaid: true,
        paymentId: order.paymentId,
        order,
      };
    }
    throw new ApiError('ORDER_SETTLEMENT_CONFLICT', 'This order is already being processed.', 409);
  }

  const applied = await applyPurchaseEntitlement(claimed.userId, claimed.orderId);
  if (!applied) {
    await releaseProcessing(claimed.orderId, paymentId);
    throw new ApiError('USER_NOT_FOUND', 'The user for this order no longer exists.', 404);
  }

  order = await Order.findOneAndUpdate(
    { _id: claimed._id, status: 'processing', paymentId },
    { $set: { status: 'paid', paidAt: new Date(), entitlementAppliedAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!order) {
    order = await Order.findOne({ orderId });
    if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
  }

  await upsertPaymentRecord(order, paymentId, raw, source, 'paid');

  return {
    status: 'paid',
    plan: 'pro',
    applied: true,
    alreadyPaid: false,
    paymentId,
    order,
  };
}

async function markOrderFailed(order, paymentId, raw, source) {
  if (!order) return false;
  if (order.status === 'paid' || order.status === 'refunded') return false;
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: 'created' },
    { $set: { status: 'failed', paymentId: paymentId || order.paymentId || null, failedAt: now } },
    { returnDocument: 'after' }
  );
  if (updated && paymentId) {
    await upsertPaymentRecord(updated, paymentId, raw, source || 'webhook', 'failed').catch(() => {});
  }
  return Boolean(updated);
}

async function revokePurchaseIfNoPaidPayments(userId, orderId) {
  if (!userId) return null;
  const stillPaid = await Payment.exists({ userId, status: 'paid' });
  if (stillPaid) return null;

  const user = await User.findOneAndUpdate(
    { _id: userId, plan: 'pro', planSource: 'purchase' },
    {
      $set: {
        plan: 'free',
        planLabel: 'Free',
        planSource: 'none',
        planSince: null,
        planExpiresAt: null,
        planGrantedBy: null,
        entitlementRefs: [],
      },
    },
    { returnDocument: 'after' }
  );
  if (!user) return null;
  return { userId: user._id, orderId: orderId || null };
}

async function resolveRefundTarget(entity) {
  if (!entity || typeof entity !== 'object') return { order: null, paymentId: null };

  const orderId = typeof entity.order_id === 'string' ? entity.order_id.trim() : '';
  let paymentId = typeof entity.payment_id === 'string' ? entity.payment_id.trim() : '';
  let order = null;

  if (orderId) order = await Order.findOne({ orderId });
  if (!paymentId && typeof entity.id === 'string' && /^pay_/i.test(entity.id.trim())) {
    paymentId = entity.id.trim();
  }
  if (paymentId) {
    const payment = await Payment.findOne({ paymentId }).lean();
    if (payment) {
      if (order && String(payment.orderId) !== String(order.orderId)) {
        return { order: null, paymentId };
      }
      if (!order) order = await Order.findOne({ orderId: payment.orderId });
    }
    if (!order) order = await Order.findOne({ paymentId });
  }

  return { order, paymentId: paymentId || null };
}

async function markOrderRefunded(order, paymentId, raw, source) {
  if (!order) return { refunded: false, revoked: null, order: null, paymentId: null };
  const now = new Date();
  let updated = order;

  if (order.status !== 'refunded') {
    const set = { status: 'refunded', refundedAt: now };
    if (paymentId) set.paymentId = paymentId;
    updated = await Order.findOneAndUpdate(
      { _id: order._id, status: { $ne: 'refunded' } },
      { $set: set },
      { returnDocument: 'after' }
    );
    if (!updated) {
      updated = await Order.findOne({ _id: order._id });
      if (!updated) return { refunded: false, revoked: null, order: null, paymentId: null };
    }
  }

  const resolvedPaymentId = paymentId || updated.paymentId || null;
  if (resolvedPaymentId) {
    await upsertPaymentRecord(updated, resolvedPaymentId, raw, source || 'webhook', 'refunded');
  } else {
    await Payment.updateMany(
      { orderId: updated.orderId },
      { $set: { status: 'refunded', refundedAt: now } }
    );
  }

  const revoked = await revokePurchaseIfNoPaidPayments(updated.userId, updated.orderId);
  return { refunded: true, revoked, order: updated, paymentId: resolvedPaymentId };
}

async function findOrderForUser(orderId, userId) {
  if (!orderId) throw new ApiError('VALIDATION_ERROR', 'orderId is required', 400);
  const order = await Order.findOne({ orderId, userId }).lean();
  if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
  return order;
}

async function orderPaymentStatus(orderId, userId) {
  if (!orderId) throw new ApiError('VALIDATION_ERROR', 'orderId is required', 400);
  const [order, payment] = await Promise.all([
    Order.findOne({ orderId, userId }).lean(),
    Payment.findOne({ orderId, userId }).sort({ createdAt: -1 }).lean(),
  ]);
  if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
  return {
    status: (payment && payment.status) || order.status,
    order,
    payment,
  };
}

module.exports = {
  BLOCKED_STATUSES,
  sanitizeRaw,
  assertOrderIntegrity,
  upsertPaymentRecord,
  settlePaidOrder,
  markOrderFailed,
  revokePurchaseIfNoPaidPayments,
  resolveRefundTarget,
  markOrderRefunded,
  findOrderForUser,
  orderPaymentStatus,
};
