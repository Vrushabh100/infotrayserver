const crypto = require('crypto');
const env = require('../config/env');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const settingsService = require('../services/settingsService');
const razorpayService = require('../services/razorpayService');
const paymentService = require('../services/paymentService');
const planService = require('../services/planService');
const auditService = require('../services/auditService');
const { ApiError, errorPayload } = require('../utils/errors');
const { sanitizeErrorForLog } = require('../middlewares/errorHandler');
const { PLAN_LABELS } = require('../utils/entitlements');
const { CHECKOUT_HTML } = require('../views/checkout');

function randomMockOrderId() {
  return `mock_ord_${crypto.randomBytes(12).toString('hex')}`;
}

function randomMockPaymentId() {
  return `mock_pay_${crypto.randomBytes(12).toString('hex')}`;
}

function randomCheckoutMockPaymentId() {
  return `mockpay_${crypto.randomBytes(12).toString('hex')}`;
}

function requestProtocol(req) {
  const forwarded = req.headers && req.headers['x-forwarded-proto'];
  if (forwarded) {
    const proto = String(forwarded).split(',')[0].trim().toLowerCase();
    if (proto === 'https' || proto === 'http') return proto;
  }
  return req.protocol === 'https' ? 'https' : 'http';
}

function checkoutUrl(req, orderId) {
  const host = req.get('host');
  const origin = `${requestProtocol(req)}://${host}`;
  return `${origin}/api/payments/checkout?orderId=${encodeURIComponent(orderId)}`;
}

function requiredString(value, field, maxLength = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new ApiError('VALIDATION_ERROR', `${field} is required`, 400);
  }
  return value.trim();
}

module.exports.createOrder = async (req, res, next) => {
  try {
    if (!(await settingsService.isEnabled('paymentsEnabled'))) {
      throw new ApiError('PAYMENTS_DISABLED', 'Payments are temporarily disabled.', 503);
    }
    const requestedPlan = req.body && req.body.plan;
    if (requestedPlan !== 'pro') {
      throw new ApiError('INVALID_PLAN', 'Only the Pro lifetime plan can be purchased.', 400);
    }

    const amount = env.proPriceInr * 100;
    const mode = env.paymentsMode;
    let orderId;
    let receipt;

    if (mode === 'mock') {
      orderId = randomMockOrderId();
      receipt = orderId;
    } else {
      if (env.isProduction && razorpayService.isTestKey(env.razorpay.keyId)) {
        throw new ApiError('PAYMENTS_NOT_CONFIGURED', 'Razorpay test keys cannot be used in production live mode.', 503);
      }
      receipt = `infotray_${String(req.user._id).slice(-6)}_${Date.now().toString(36)}`;
      const client = razorpayService.getInstance();
      let providerOrder;
      try {
        providerOrder = await client.orders.create({
          amount,
          currency: 'INR',
          receipt,
          notes: {
            product: 'infotray',
            userId: String(req.user._id),
            plan: 'pro',
          },
        });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        console.error('[payments] Razorpay order creation failed', sanitizeErrorForLog(error && error.message));
        throw new ApiError('PAYMENT_PROVIDER_ERROR', 'Could not create a payment order. Try again.', 502);
      }
      if (!providerOrder || typeof providerOrder.id !== 'string') {
        throw new ApiError('PAYMENT_PROVIDER_ERROR', 'Could not create a payment order. Try again.', 502);
      }
      orderId = providerOrder.id;
    }

    await Order.create({
      userId: req.user._id,
      orderId,
      plan: 'pro',
      amount,
      currency: 'INR',
      status: 'created',
      mode,
      receipt,
      expiresAt: null,
    });

    return res.json({
      orderId,
      amount,
      currency: 'INR',
      keyId: mode === 'live' ? env.razorpay.keyId : null,
      mode,
      checkoutUrl: checkoutUrl(req, orderId),
      plan: 'pro',
      status: 'created',
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.getOrder = async (req, res, next) => {
  try {
    const orderId = req.params.orderId;
    if (typeof orderId !== 'string' || !orderId.trim() || orderId.length > 120) {
      throw new ApiError('VALIDATION_ERROR', 'orderId is invalid', 400);
    }
    const order = await Order.findOne({ orderId }).lean();
    if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);

    const summary = {
      orderId: order.orderId,
      plan: order.plan,
      planLabel: PLAN_LABELS[order.plan] || order.plan,
      amount: order.amount,
      currency: order.currency || 'INR',
      status: order.status,
      mode: order.mode,
      createdAt: order.createdAt || null,
    };
    if (order.mode === 'live' && env.paymentsMode === 'live' && env.razorpay.keyId) {
      summary.keyId = env.razorpay.keyId;
    }
    res.set('Cache-Control', 'no-store');
    return res.json(summary);
  } catch (error) {
    return next(error);
  }
};

module.exports.checkoutPage = async (req, res, next) => {
  try {
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline' https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com; style-src 'unsafe-inline'; img-src 'self' data: https://*.razorpay.com; connect-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://lumberjack.razorpay.com https://*.razorpay.com; frame-src https://api.razorpay.com https://checkout.razorpay.com https://*.razorpay.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    return res.status(200).send(CHECKOUT_HTML);
  } catch (error) {
    return next(error);
  }
};

module.exports.verify = async (req, res, next) => {
  try {
    const body = req.body || {};
    const orderId = requiredString(body.orderId, 'orderId', 120);
    const razorpayOrderId = requiredString(body.razorpay_order_id, 'razorpay_order_id', 120);
    const razorpayPaymentId = requiredString(body.razorpay_payment_id, 'razorpay_payment_id', 120);
    const signature = requiredString(body.razorpay_signature, 'razorpay_signature', 512);

    if (orderId !== razorpayOrderId) {
      throw new ApiError('ORDER_MISMATCH', 'The Razorpay order does not match this order.', 400);
    }
    if (!razorpayService.verifyPaymentSignature({ orderId, paymentId: razorpayPaymentId, signature })) {
      throw new ApiError('INVALID_SIGNATURE', 'Payment signature verification failed.', 400);
    }

    const order = await Order.findOne({ orderId, userId: req.user._id });
    if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
    paymentService.assertOrderIntegrity(order);
    if (order.mode !== env.paymentsMode) {
      throw new ApiError('ORDER_MODE_MISMATCH', 'This order cannot be settled in the current payment mode.', 409);
    }

    const result = await paymentService.settlePaidOrder({
      orderId,
      paymentId: razorpayPaymentId,
      raw: { mode: env.paymentsMode, source: 'verify' },
      source: 'verify',
      mode: env.paymentsMode,
      user: req.user,
    });

    return res.json({ status: result.status, plan: result.plan });
  } catch (error) {
    return next(error);
  }
};

module.exports.confirm = async (req, res, next) => {
  try {
    const body = req.body || {};
    const orderId = requiredString(body.orderId, 'orderId', 120);
    const razorpayOrderId = requiredString(body.razorpay_order_id, 'razorpay_order_id', 120);
    const razorpayPaymentId = requiredString(body.razorpay_payment_id, 'razorpay_payment_id', 120);
    const signature = requiredString(body.razorpay_signature, 'razorpay_signature', 512);

    if (orderId !== razorpayOrderId) {
      throw new ApiError('ORDER_MISMATCH', 'The Razorpay order does not match this order.', 400);
    }
    if (!razorpayService.verifyPaymentSignature({ orderId, paymentId: razorpayPaymentId, signature })) {
      throw new ApiError('INVALID_SIGNATURE', 'Payment signature verification failed.', 400);
    }

    const order = await Order.findOne({ orderId });
    if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
    paymentService.assertOrderIntegrity(order);
    if (order.mode !== env.paymentsMode) {
      throw new ApiError('ORDER_MODE_MISMATCH', 'This order cannot be settled in the current payment mode.', 409);
    }

    const result = await paymentService.settlePaidOrder({
      orderId,
      paymentId: razorpayPaymentId,
      raw: { mode: env.paymentsMode, source: 'checkout_confirm' },
      source: 'checkout_confirm',
      mode: env.paymentsMode,
      user: null,
    });

    return res.json({ status: result.status, plan: result.plan });
  } catch (error) {
    return next(error);
  }
};

module.exports.mockConfirm = async (req, res, next) => {
  try {
    if (env.paymentsMode !== 'mock') {
      return res.status(404).json(errorPayload('NOT_FOUND', 'Not found'));
    }
    if (!(await settingsService.isEnabled('paymentsEnabled'))) {
      throw new ApiError('PAYMENTS_DISABLED', 'Payments are temporarily disabled.', 503);
    }
    const orderId = requiredString(req.body && req.body.orderId, 'orderId', 120);
    const order = await Order.findOne({ orderId });
    if (!order) throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
    if (order.mode !== 'mock') {
      throw new ApiError('ORDER_MODE_MISMATCH', 'This is not a mock order.', 409);
    }
    paymentService.assertOrderIntegrity(order);

    const result = await paymentService.settlePaidOrder({
      orderId,
      paymentId: randomCheckoutMockPaymentId(),
      raw: { mode: 'mock', source: 'checkout_mock_confirm' },
      source: 'checkout_mock_confirm',
      mode: 'mock',
      user: null,
    });
    return res.json({ status: result.status, plan: result.plan });
  } catch (error) {
    return next(error);
  }
};

module.exports.webhook = async (req, res, next) => {
  try {
    const signature = req.headers['x-razorpay-signature'];
    if (typeof signature !== 'string' || !signature) {
      throw new ApiError('INVALID_SIGNATURE', 'Missing Razorpay webhook signature.', 400);
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (!rawBody) throw new ApiError('INVALID_WEBHOOK', 'Webhook body is required.', 400);
    if (!razorpayService.verifyWebhookSignature(rawBody, signature)) {
      throw new ApiError('INVALID_SIGNATURE', 'Invalid Razorpay webhook signature.', 400);
    }

    let event;
    try {
      event = JSON.parse(rawBody);
    } catch (error) {
      throw new ApiError('INVALID_WEBHOOK', 'Webhook body is not valid JSON.', 400);
    }

    const eventName = String(event.event || '');
    const paymentEntity = event.payload && event.payload.payment && event.payload.payment.entity;
    const notes = paymentEntity && paymentEntity.notes;
    if (notes && notes.product && notes.product !== 'infotray') {
      return res.json({ ok: true, ignored: true });
    }

    if (eventName === 'payment.captured' || eventName === 'order.paid') {
      if (!paymentEntity || !paymentEntity.order_id) return res.json({ ok: true, ignored: true });
      const order = await Order.findOne({ orderId: paymentEntity.order_id });
      if (!order) return res.json({ ok: true, ignored: true, reason: 'unknown-order' });
      if (order.mode !== env.paymentsMode) {
        return res.json({ ok: true, ignored: true, reason: 'mode-mismatch' });
      }
      if (order.status === 'refunded') {
        return res.json({ ok: true, ignored: true, reason: 'refunded' });
      }
      if (!notes || notes.product !== 'infotray') {
        throw new ApiError('PAYMENT_MISMATCH', 'Payment does not belong to Infotray.', 400);
      }
      if (String(notes.userId || '') !== String(order.userId) || String(notes.plan || '') !== String(order.plan)) {
        throw new ApiError('PAYMENT_MISMATCH', 'Payment notes do not match this order.', 400);
      }
      paymentService.assertOrderIntegrity(order, paymentEntity);

      const result = await paymentService.settlePaidOrder({
        orderId: order.orderId,
        paymentId: paymentEntity.id,
        raw: paymentEntity,
        source: 'webhook',
        mode: order.mode,
        user: null,
      });
      return res.json({
        ok: true,
        applied: Boolean(result.applied),
        alreadyPaid: Boolean(result.alreadyPaid),
      });
    }

    if (eventName === 'payment.failed') {
      if (!paymentEntity || !paymentEntity.order_id) return res.json({ ok: true, ignored: true });
      const order = await Order.findOne({ orderId: paymentEntity.order_id });
      if (order && order.mode === env.paymentsMode) {
        paymentService.assertOrderIntegrity(order, paymentEntity);
        await paymentService.markOrderFailed(order, paymentEntity.id, paymentEntity, 'webhook');
      }
      return res.json({ ok: true });
    }

    if (/refund|chargeback|dispute/i.test(eventName)) {
      const entity =
        (event.payload && event.payload.refund && event.payload.refund.entity) ||
        (event.payload && event.payload.dispute && event.payload.dispute.entity) ||
        (event.payload && event.payload.payment && event.payload.payment.entity) ||
        null;
      if (!entity) return res.json({ ok: true, ignored: true });

      const target = await paymentService.resolveRefundTarget(entity);
      if (!target.order || target.order.mode !== env.paymentsMode) {
        return res.json({ ok: true, ignored: true, reason: 'unknown-order' });
      }

      const result = await paymentService.markOrderRefunded(
        target.order,
        target.paymentId,
        entity,
        'webhook'
      );
      if (result.revoked) {
        await auditService
          .record(req, {
            actor: 'webhook',
            action: 'payment.refund.revoke',
            targetType: 'user',
            targetId: result.revoked.userId,
            metadata: {
              orderId: target.order.orderId,
              paymentId: target.paymentId || null,
              plan: 'free',
            },
          })
          .catch((error) =>
            console.error('[payments] refund revocation audit failed', sanitizeErrorForLog(error && error.message))
          );
      }
      return res.json({
        ok: true,
        refunded: Boolean(result.refunded),
        revoked: Boolean(result.revoked),
      });
    }

    return res.json({ ok: true, ignored: true });
  } catch (error) {
    return next(error);
  }
};

module.exports.status = async (req, res, next) => {
  try {
    const orderId = req.query && req.query.orderId;
    if (typeof orderId !== 'string' || !orderId.trim() || orderId.length > 120) {
      throw new ApiError('VALIDATION_ERROR', 'orderId is required', 400);
    }
    const result = await paymentService.orderPaymentStatus(orderId.trim(), req.user._id);
    res.set('Cache-Control', 'no-store');
    return res.json({
      status: result.status,
      plan: planService.planIdForUser(req.user),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports.mockPay = async (req, res, next) => {
  try {
    if (env.paymentsMode !== 'mock') {
      return res.status(404).json(errorPayload('NOT_FOUND', 'Not found'));
    }
    if (!(await settingsService.isEnabled('paymentsEnabled'))) {
      throw new ApiError('PAYMENTS_DISABLED', 'Payments are temporarily disabled.', 503);
    }
    const orderId = requiredString(req.body && req.body.orderId, 'orderId', 120);
    const order = await Order.findOne({ orderId });
    if (!order || String(order.userId) !== String(req.user._id)) {
      throw new ApiError('ORDER_NOT_FOUND', 'Order not found', 404);
    }
    if (order.mode !== 'mock') {
      throw new ApiError('ORDER_MODE_MISMATCH', 'This is not a mock order.', 409);
    }
    paymentService.assertOrderIntegrity(order);

    const result = await paymentService.settlePaidOrder({
      orderId,
      paymentId: randomMockPaymentId(),
      raw: { mode: 'mock', source: 'mock_pay' },
      source: 'mock_pay',
      mode: 'mock',
      user: req.user,
    });
    return res.json({ status: result.status, plan: result.plan });
  } catch (error) {
    return next(error);
  }
};

module.exports.history = async (req, res, next) => {
  try {
    const rows = await Payment.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100)
      .select('orderId paymentId amount currency plan status mode source createdAt paidAt failedAt refundedAt')
      .lean();
    return res.json({
      payments: rows.map((row) => ({
        orderId: row.orderId,
        paymentId: row.paymentId,
        amount: row.amount,
        currency: row.currency,
        plan: row.plan,
        planLabel: PLAN_LABELS[row.plan] || row.plan,
        status: row.status,
        mode: row.mode,
        source: row.source,
        createdAt: row.createdAt || null,
        paidAt: row.paidAt || null,
        failedAt: row.failedAt || null,
        refundedAt: row.refundedAt || null,
      })),
    });
  } catch (error) {
    return next(error);
  }
};

module.exports._test = {
  checkoutUrl,
  requestProtocol,
};
