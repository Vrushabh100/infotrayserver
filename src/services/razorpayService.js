const crypto = require('crypto');
const Razorpay = require('razorpay');
const env = require('../config/env');
const { ApiError } = require('../utils/errors');

function isMock() {
  return env.paymentsMode === 'mock';
}

function isLive() {
  return env.paymentsMode === 'live';
}

function isTestKey(keyId) {
  return /^rzp_test_/i.test(String(keyId || '').trim());
}

function derivedMockSecret(label) {
  return crypto.createHmac('sha256', env.jwtSecret).update(`infotray:${label}:v1`).digest('hex');
}

function paymentSecret() {
  if (isMock()) return derivedMockSecret('payment');
  return env.razorpay.keySecret || '';
}

function webhookSecret() {
  if (env.razorpay.webhookSecret) return env.razorpay.webhookSecret;
  if (isMock()) return derivedMockSecret('webhook');
  return env.razorpay.keySecret || '';
}

function getInstance() {
  if (!isLive()) throw new ApiError('PAYMENTS_MOCK_MODE', 'Razorpay is disabled in mock payments mode.', 400);
  if (!env.razorpay.keyId || !env.razorpay.keySecret) {
    throw new ApiError('PAYMENTS_NOT_CONFIGURED', 'Razorpay is not configured on the server.', 503);
  }
  if (env.isProduction && isTestKey(env.razorpay.keyId)) {
    throw new ApiError('PAYMENTS_NOT_CONFIGURED', 'Razorpay test keys are not accepted in production live mode.', 503);
  }
  return new Razorpay({
    key_id: env.razorpay.keyId,
    key_secret: env.razorpay.keySecret,
  });
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hmacHex(value, secret) {
  return crypto.createHmac('sha256', String(secret || '')).update(String(value || '')).digest('hex');
}

function verifyPaymentSignature({ orderId, paymentId, signature }) {
  if (!orderId || !paymentId || !signature) return false;
  const secret = paymentSecret();
  if (!secret) return false;
  const expected = hmacHex(`${orderId}|${paymentId}`, secret);
  return safeEqual(expected, String(signature));
}

function signPaymentSignature(orderId, paymentId) {
  const secret = paymentSecret();
  if (!secret) throw new ApiError('PAYMENTS_NOT_CONFIGURED', 'Payments are not configured.', 503);
  return hmacHex(`${orderId}|${paymentId}`, secret);
}

function verifyWebhookSignature(rawBody, signature) {
  if (!signature) return false;
  const secret = webhookSecret();
  if (!secret) return false;
  const expected = hmacHex(rawBody, secret);
  return safeEqual(expected, String(signature));
}

function signWebhookBody(rawBody) {
  const secret = webhookSecret();
  if (!secret) throw new ApiError('WEBHOOK_NOT_CONFIGURED', 'Webhook signing secret is not configured.', 503);
  return hmacHex(rawBody, secret);
}

module.exports = {
  isMock,
  isLive,
  isTestKey,
  getInstance,
  paymentSecret,
  webhookSecret,
  verifyPaymentSignature,
  signPaymentSignature,
  verifyWebhookSignature,
  signWebhookBody,
};
