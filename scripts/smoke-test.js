/*
 * Infotray end-to-end smoke test.
 *
 * Run:
 *   npm run test:syntax
 *   npm run test:smoke
 *
 * Uses the MONGODB_URI in .env. For an isolated sandbox, set:
 *   $env:SMOKE_MONGODB_URI="mongodb://127.0.0.1:27018/infotray"
 *
 * Requires NODE_ENV != production, DEV_AUTH_ENABLED=true and PAYMENTS_MODE=mock.
 * The test creates two uniquely-named users, exercises auth, profile, referral,
 * plan, mock checkout, signed webhook, admin and restriction paths, then removes
 * its own users, codes, orders, payments and audit rows.
 */

const path = require('path');
const assert = require('assert');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(root, '.env'), quiet: true });

if (process.env.SMOKE_MONGODB_URI) {
  process.env.MONGODB_URI = process.env.SMOKE_MONGODB_URI;
}

const env = require('../src/config/env');
if (env.isProduction) {
  console.error('Refusing to run smoke tests with NODE_ENV=production.');
  process.exit(1);
}
if (!env.devAuthEnabled) {
  console.error('DEV_AUTH_ENABLED must be true for the smoke test.');
  process.exit(1);
}
if (env.paymentsMode !== 'mock') {
  console.error('The smoke test expects PAYMENTS_MODE=mock.');
  process.exit(1);
}
if (!process.env.MONGODB_URI) {
  console.error('MONGODB_URI is not configured.');
  process.exit(1);
}

const app = require('../app');
const { mongoose, closeDB, connectDB } = require('../src/db');
const User = require('../src/models/User');
const ReferralCode = require('../src/models/ReferralCode');
const Order = require('../src/models/Order');
const Payment = require('../src/models/Payment');
const AuditLog = require('../src/models/AuditLog');
const Settings = require('../src/models/Settings');
const BugReport = require('../src/models/BugReport');
const razorpayService = require('../src/services/razorpayService');
const authController = require('../src/controllers/authController');

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const emailA = `smoke.a.${runId}@infotray.test`;
const emailB = `smoke.b.${runId}@infotray.test`;
const emailC = `smoke.c.${runId}@infotray.test`;
const createdUserIds = new Set();
const createdOrderIds = new Set();
const createdReferralIds = new Set();
let server;
let baseUrl;
let passed = 0;
let failed = 0;
let adminInviteCode = null;
let tokenA = null;
let tokenB = null;
let userA = null;
let userB = null;
let settingsWasAbsent = false;

function pass(label) {
  passed += 1;
  console.log(`PASS ${label}`);
}

function fail(label, error) {
  failed += 1;
  console.error(`FAIL ${label}`);
  if (error) console.error(error.stack || error.message || String(error));
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(method, apiPath, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.adminKey) headers['x-admin-key'] = options.adminKey;

  let body;
  if (options.rawBody !== undefined) {
    headers['Content-Type'] = options.contentType || 'application/json';
    body = options.rawBody;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${baseUrl}${apiPath}`, { method, headers, body });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (error) {
    json = null;
  }
  const code = json && json.error && json.error.code ? ` code=${json.error.code}` : '';
  console.log(`${method} ${apiPath} -> ${response.status}${code}`);
  return { status: response.status, json, text, headers: response.headers };
}

async function test(name, fn) {
  try {
    await fn();
    pass(name);
  } catch (error) {
    fail(name, error);
    throw error;
  }
}

async function cleanup() {
  try {
    if (mongoose.connection.readyState !== 0) {
      const users = await User.find({ email: { $in: [emailA, emailB, emailC] } }).select('_id').lean();
      for (const user of users) createdUserIds.add(String(user._id));
      if (userA && userA.id) createdUserIds.add(String(userA.id));
      if (userB && userB.id) createdUserIds.add(String(userB.id));
      const userIds = [...createdUserIds];

      const codes = await ReferralCode.find({
        $or: [
          { ownerUserId: { $in: userIds } },
          { note: `smoke:${runId}` },
        ],
      }).select('_id').lean();
      for (const code of codes) createdReferralIds.add(String(code._id));

      await ReferralCode.deleteMany({
        $or: [
          { ownerUserId: { $in: userIds } },
          { _id: { $in: [...createdReferralIds] } },
          { note: `smoke:${runId}` },
        ],
      });
      await Payment.deleteMany({ userId: { $in: userIds } });
      await Order.deleteMany({ userId: { $in: userIds } });
      await BugReport.deleteMany({ userId: { $in: userIds } });
      await AuditLog.deleteMany({
        targetId: { $in: [...userIds, ...createdReferralIds] },
      });
      await User.deleteMany({ _id: { $in: userIds } });
      if (settingsWasAbsent) {
        await Settings.deleteOne({ key: 'global' });
      }

      const leftoverUsers = await User.countDocuments({ email: { $in: [emailA, emailB, emailC] } });
      const leftoverCodes = await ReferralCode.countDocuments({ note: `smoke:${runId}` });
      const leftoverOrders = await Order.countDocuments({ orderId: { $in: [...createdOrderIds] } });
      if (leftoverUsers || leftoverCodes || leftoverOrders) {
        console.warn(`Cleanup warning: users=${leftoverUsers} codes=${leftoverCodes} orders=${leftoverOrders}`);
      } else {
        console.log('CLEANUP test users, referral codes, orders, payments, audit rows and default test settings removed');
      }
    }
  } catch (error) {
    console.error('CLEANUP failed:', error.message);
  }
}

async function main() {
  server = app.listen(0, '127.0.0.1', () => {
    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}/api`;
    console.log(`SMOKE base ${baseUrl}`);
  });
  await new Promise((resolve) => server.once('listening', resolve));

  await test('health is available without a database', async () => {
    const res = await request('GET', '/health');
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json && res.json.ok === true, 'health.ok is false');
    expect(res.json && res.json.service === 'infotray-server', 'wrong service name');
  });

  await test('CORS accepts the website and pinned extension origin, rejects unknown origins', async () => {
    const allowed = await request('GET', '/health', { headers: { Origin: env.websiteUrl } });
    expect(allowed.status === 200, `allowed origin expected 200, got ${allowed.status}`);
    const extension = await request('GET', '/health', { headers: { Origin: env.extensionOrigin } });
    expect(extension.status === 200, `pinned extension origin expected 200, got ${extension.status}`);
    const otherExtension = `chrome-extension://${'a'.repeat(32)}`;
    const extensionBlocked = await request('GET', '/health', { headers: { Origin: otherExtension } });
    expect(extensionBlocked.status === 403, `unpinned extension expected 403, got ${extensionBlocked.status}`);
    const blocked = await request('GET', '/health', { headers: { Origin: 'https://evil.example' } });
    expect(blocked.status === 403, `blocked origin expected 403, got ${blocked.status}`);
    expect(blocked.json.error.code === 'CORS_FORBIDDEN', 'wrong CORS error code');
  });

  await test('unique indexes exist for identity, referral, order and payment keys', async () => {
    await connectDB();
    settingsWasAbsent = (await Settings.countDocuments({ key: 'global' })) === 0;
    await Promise.all([User.init(), ReferralCode.init(), Order.init(), Payment.init()]);
    const [userIndexes, referralIndexes, orderIndexes, paymentIndexes] = await Promise.all([
      User.collection.indexes(),
      ReferralCode.collection.indexes(),
      Order.collection.indexes(),
      Payment.collection.indexes(),
    ]);
    const uniqueOn = (indexes, field) => indexes.some((index) => index.unique && index.key && index.key[field] === 1);
    expect(uniqueOn(userIndexes, 'googleId'), 'googleId unique index missing');
    expect(uniqueOn(userIndexes, 'email'), 'email unique index missing');
    expect(uniqueOn(userIndexes, 'username'), 'username unique index missing');
    expect(uniqueOn(referralIndexes, 'code'), 'referral code unique index missing');
    expect(uniqueOn(orderIndexes, 'orderId'), 'orderId unique index missing');
    expect(uniqueOn(paymentIndexes, 'paymentId'), 'paymentId unique index missing');
  });

  await test('dev auth login creates user A with a plan object', async () => {
    const res = await request('POST', '/dev/login', {
      body: { email: emailA, name: 'Smoke Alpha' },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json && typeof res.json.token === 'string', 'token missing');
    expect(res.json && res.json.user && res.json.user.email === emailA, 'wrong user email');
    expect(res.json.user.plan === 'free', 'new user should be free');
    expect(res.json.plan && res.json.plan.plan === 'free', 'plan object missing/free');
    expect(res.json.user.referralCode && /^INF-[A-Z0-9]{6}$/.test(res.json.user.referralCode), 'personal code missing');
    tokenA = res.json.token;
    userA = res.json.user;
    createdUserIds.add(String(userA.id));
  });

  await test('dev auth login creates user B', async () => {
    const res = await request('POST', '/dev/login', {
      body: { email: emailB, name: 'Smoke Beta' },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    tokenB = res.json.token;
    userB = res.json.user;
    createdUserIds.add(String(userB.id));
    expect(userB.plan === 'free', 'new user should be free');
  });

  await test('auth/me returns the canonical user and plan', async () => {
    const res = await request('GET', '/auth/me', { token: tokenA });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.user.id === userA.id, 'user id mismatch');
    expect(res.json.plan.limits.profiles === 2, 'free profiles limit wrong');
    expect(res.json.plan.limits.savedFields === 10, 'free saved fields limit wrong');
    expect(res.json.plan.limits.attachments === 0, 'free attachments limit wrong');
    expect(res.json.plan.limits.attachmentMb === 0, 'free attachment size wrong');
    expect(res.json.plan.limits.dragDrops === 50, 'free drag drops limit wrong');
    expect(res.json.plan.limits.fileUpload === false, 'free file upload should be disabled');
    expect(res.json.user.planExpiresAt === null, 'free plan expiry should be null');
  });

  await test('self-referral is rejected', async () => {
    const res = await request('POST', '/referral/apply', {
      token: tokenA,
      body: { code: userA.referralCode },
    });
    expect(res.status === 400, `self-referral expected 400, got ${res.status}`);
    expect(res.json.error.code === 'SELF_REFERRAL', 'wrong self-referral code');
  });

  await test('missing auth, invalid referral and unknown code fail safely', async () => {
    const noAuth = await request('GET', '/auth/me');
    expect(noAuth.status === 401, `missing auth expected 401, got ${noAuth.status}`);
    expect(noAuth.json.error.code === 'AUTH_REQUIRED', 'wrong missing-auth code');

    const unknown = await request('POST', '/referral/validate', {
      body: { code: `NOPE-${runId}` },
    });
    expect(unknown.status === 200, `invalid validate expected 200, got ${unknown.status}`);
    expect(unknown.json.valid === false, 'unknown code should be invalid');

    const apply = await request('POST', '/referral/apply', {
      token: tokenB,
      body: { code: `NOPE-${runId}` },
    });
    expect(apply.status === 400, `invalid apply expected 400, got ${apply.status}`);
    expect(apply.json.error.code === 'INVALID_REFERRAL', 'wrong invalid-referral code');
  });

  await test('profile update validates and persists', async () => {
    const username = `smokea${runId.slice(-8)}`.toLowerCase().slice(0, 30);
    const res = await request('PATCH', '/profile', {
      token: tokenA,
      body: {
        username,
        bio: 'Smoke test bio',
        company: 'InfoTray QA',
        country: 'IN',
        avatarColor: '#1D4ED8',
      },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.user.username === username, 'username not updated');
    expect(res.json.user.avatarColor === '#1D4ED8', 'avatar colour not updated');
  });

  await test('public personal referral validation returns type=user and no plan', async () => {
    const res = await request('POST', '/referral/validate', {
      body: { code: userA.referralCode },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.valid === true, 'personal code should be valid');
    expect(res.json.type === 'user', 'expected user code type');
    expect(res.json.plan === null, 'personal code must not grant a plan');
  });

  await test('referral/me returns the personal code and zero signups', async () => {
    const res = await request('GET', '/referral/me', { token: tokenA });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.code === userA.referralCode, 'personal code mismatch');
    expect(res.json.signups === 0, 'new personal code should have zero signups');
    expect(Array.isArray(res.json.recent), 'recent should be an array');
  });

  await test('verified-payload signup with a personal code records the referral without Pro', async () => {
    const result = await authController._test.loginFromVerifiedPayload(
      {
        sub: `smoke-google-${runId}`,
        email: emailC,
        email_verified: true,
        name: 'Smoke Gamma',
      },
      { referralCode: userA.referralCode }
    );
    expect(result.token, 'signup token missing');
    expect(result.user.email === emailC, 'signup email mismatch');
    expect(result.user.referredBy === userA.referralCode, 'signup referredBy missing');
    expect(result.user.plan === 'free', 'personal referral must not grant Pro');
    expect(result.appliedReferral === userA.referralCode, 'appliedReferral missing');
    createdUserIds.add(String(result.user.id));

    const overview = await request('GET', '/referral/me', { token: tokenA });
    expect(overview.status === 200, `referral overview expected 200, got ${overview.status}`);
    expect(overview.json.signups === 1, 'referrer signup count should be 1');
    expect(overview.json.recent[0] && overview.json.recent[0].name === 'Smoke Gamma', 'recent referral name wrong');
    expect(overview.json.recent[0] && overview.json.recent[0].plan === 'free', 'recent referral plan wrong');
  });

  await test('admin health accepts x-admin-key', async () => {
    const res = await request('GET', '/admin/health', { adminKey: env.adminApiKey });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.ok === true, 'admin health not ok');
  });

  await test('admin creates an invite code that grants Pro lifetime', async () => {
    const res = await request('POST', '/admin/referrals', {
      adminKey: env.adminApiKey,
      body: {
        planGrant: 'pro',
        maxUses: 1,
        note: `smoke:${runId}`,
      },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.referral && res.json.referral.type === 'invite', 'invite not created');
    expect(res.json.referral.planGrant === 'pro', 'invite plan grant wrong');
    adminInviteCode = res.json.referral.code;
    createdReferralIds.add(String(res.json.referral.id));
  });

  await test('public invite validation reports Pro and uses left', async () => {
    const res = await request('POST', '/referral/validate', {
      body: { code: adminInviteCode },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.valid === true, 'invite should be valid');
    expect(res.json.type === 'invite', 'invite type wrong');
    expect(res.json.plan === 'pro', 'invite plan wrong');
    expect(res.json.usesLeft === 1, 'invite uses left wrong');
  });

  await test('referral/apply grants Pro to A', async () => {
    const res = await request('POST', '/referral/apply', {
      token: tokenA,
      body: { code: adminInviteCode },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.applied === true, 'referral not applied');
    expect(res.json.plan === 'pro', 'A should be Pro after invite');
  });

  await test('a different referral is rejected after one is applied', async () => {
    const res = await request('POST', '/referral/apply', {
      token: tokenA,
      body: { code: userB.referralCode },
    });
    expect(res.status === 409, `different referral expected 409, got ${res.status}`);
    expect(res.json.error.code === 'REFERRAL_ALREADY_APPLIED', 'wrong different-referral code');
  });

  await test('referral/apply is idempotent for the same code', async () => {
    const res = await request('POST', '/referral/apply', {
      token: tokenA,
      body: { code: adminInviteCode },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.applied === true, 'same code should return applied true');
  });

  await test('plan endpoint exposes Pro limits and features', async () => {
    const res = await request('GET', '/plan', { token: tokenA });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.plan.plan === 'pro', 'A should be Pro');
    expect(res.json.plan.lifetime === true, 'Pro should be lifetime');
    expect(res.json.plan.priceInr === 499, 'Pro price should be INR 499');
    expect(res.json.plan.limits.profiles === 'unlimited', 'Pro profiles should be unlimited');
    expect(res.json.plan.limits.savedFields === 'unlimited', 'Pro fields should be unlimited');
    expect(res.json.plan.limits.attachments === 10, 'Pro attachments should be 10');
    expect(res.json.plan.limits.attachmentMb === 2.5, 'Pro attachment MB should be 2.5');
    expect(Array.isArray(res.json.plan.features) && res.json.plan.features.length >= 5, 'features missing');
  });

  await test('auth/me records referral plan source', async () => {
    const res = await request('GET', '/auth/me', { token: tokenA });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.user.planSource === 'referral', 'A planSource should be referral');
    expect(res.json.user.referredBy === adminInviteCode, 'A referredBy code missing');
  });

  let orderIdB = null;
  await test('create-order returns the exact mock contract', async () => {
    const res = await request('POST', '/payments/create-order', {
      token: tokenB,
      body: { plan: 'pro' },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.amount === 49900, 'amount must be 49900 paise');
    expect(res.json.currency === 'INR', 'currency must be INR');
    expect(res.json.mode === 'mock', 'mode must be mock');
    expect(res.json.keyId === null, 'mock keyId must be null');
    expect(res.json.status === 'created', 'order status must be created');
    expect(res.json.plan === 'pro', 'order plan must be pro');
    expect(
      res.json.checkoutUrl === `${baseUrl}/payments/checkout?orderId=${encodeURIComponent(res.json.orderId)}`,
      'checkoutUrl mismatch'
    );
    orderIdB = res.json.orderId;
    createdOrderIds.add(orderIdB);
  });

  await test('checkout page is no-store and cannot be framed', async () => {
    const res = await request('GET', `/payments/checkout?orderId=${encodeURIComponent(orderIdB)}`);
    expect(res.status === 200, `checkout expected 200, got ${res.status}`);
    expect(res.headers.get('cache-control') === 'no-store', 'checkout must not be cached');
    const csp = res.headers.get('content-security-policy') || '';
    expect(csp.includes("frame-ancestors 'none'"), 'checkout CSP must forbid framing');
    expect(res.text.includes('/api/payments/order/'), 'checkout must fetch the public order summary');
  });

  await test('public order summary is PII-free and non-cacheable', async () => {
    const res = await request('GET', `/payments/order/${encodeURIComponent(orderIdB)}`);
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.headers.get('cache-control') === 'no-store', 'public order must not be cached');
    expect(res.json.orderId === orderIdB, 'order id mismatch');
    expect(res.json.plan === 'pro' && res.json.planLabel === 'Pro', 'order plan labels wrong');
    expect(!Object.prototype.hasOwnProperty.call(res.json, 'user'), 'public order leaked a user field');
    expect(!JSON.stringify(res.json).includes(emailB), 'public order leaked email');
  });

  await test('mock-pay settles B and activates Pro', async () => {
    const res = await request('POST', '/payments/mock-pay', {
      token: tokenB,
      body: { orderId: orderIdB },
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.status === 'paid', 'mock payment status should be paid');
    expect(res.json.plan === 'pro', 'mock payment should activate Pro');
  });

  await test('payment status and history reflect the paid order', async () => {
    const status = await request('GET', `/payments/status?orderId=${encodeURIComponent(orderIdB)}`, {
      token: tokenB,
    });
    expect(status.status === 200, `status expected 200, got ${status.status}`);
    expect(status.json.status === 'paid', 'payment status should be paid');
    expect(status.json.plan === 'pro', 'payment plan should be pro');

    const history = await request('GET', '/payments/history', { token: tokenB });
    expect(history.status === 200, `history expected 200, got ${history.status}`);
    expect(Array.isArray(history.json.payments) && history.json.payments.length >= 1, 'history empty');
    expect(history.json.payments[0].orderId === orderIdB, 'history order mismatch');
    expect(history.json.payments[0].status === 'paid', 'history status wrong');
  });

  await test('payment verify rejects a bad signature and accepts the server signature', async () => {
    const created = await request('POST', '/payments/create-order', {
      token: tokenB,
      body: { plan: 'pro' },
    });
    expect(created.status === 200, `verify order expected 200, got ${created.status}`);
    const orderId = created.json.orderId;
    createdOrderIds.add(orderId);
    const paymentId = `pay_verify_${runId}`;

    const bad = await request('POST', '/payments/verify', {
      token: tokenB,
      body: {
        orderId,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: '0'.repeat(64),
      },
    });
    expect(bad.status === 400, `bad signature expected 400, got ${bad.status}`);
    expect(bad.json.error.code === 'INVALID_SIGNATURE', 'wrong bad-signature code');

    const signature = razorpayService.signPaymentSignature(orderId, paymentId);
    const good = await request('POST', '/payments/verify', {
      token: tokenB,
      body: {
        orderId,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      },
    });
    expect(good.status === 200, `valid verify expected 200, got ${good.status}`);
    expect(good.json.status === 'paid', 'verify status should be paid');
    expect(good.json.plan === 'pro', 'verify plan should be pro');
  });

  let webhookOrderId = null;
  await test('signed Razorpay webhook settles idempotently', async () => {
    const created = await request('POST', '/payments/create-order', {
      token: tokenA,
      body: { plan: 'pro' },
    });
    expect(created.status === 200, `create order expected 200, got ${created.status}`);
    webhookOrderId = created.json.orderId;
    createdOrderIds.add(webhookOrderId);

    const event = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_smoke_${runId}`,
            order_id: webhookOrderId,
            amount: 49900,
            currency: 'INR',
            status: 'captured',
            method: 'card',
            notes: {
              product: 'infotray',
              userId: userA.id,
              plan: 'pro',
            },
          },
        },
      },
    };
    const rawBody = JSON.stringify(event);
    const signature = razorpayService.signWebhookBody(rawBody);

    const first = await request('POST', '/payments/webhook', {
      rawBody,
      headers: { 'x-razorpay-signature': signature },
    });
    expect(first.status === 200, `webhook expected 200, got ${first.status}`);
    expect(first.json.ok === true, 'webhook ok missing');
    expect(first.json.applied === true, 'webhook did not apply entitlement');

    const second = await request('POST', '/payments/webhook', {
      rawBody,
      headers: { 'x-razorpay-signature': signature },
    });
    expect(second.status === 200, `webhook retry expected 200, got ${second.status}`);
    expect(second.json.alreadyPaid === true, 'webhook was not idempotent');

    const bad = await request('POST', '/payments/webhook', {
      rawBody,
      headers: { 'x-razorpay-signature': '0'.repeat(64) },
    });
    expect(bad.status === 400, `bad webhook signature expected 400, got ${bad.status}`);
    expect(bad.json.error.code === 'INVALID_SIGNATURE', 'wrong webhook signature error');
  });

  await test('webhook payment updates the plan source to purchase', async () => {
    const res = await request('GET', '/auth/me', { token: tokenA });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.user.plan === 'pro', 'A should remain Pro');
    expect(res.json.user.planSource === 'purchase', 'A planSource should be purchase');
  });

  await test('admin stats exposes totals, revenue and daily series', async () => {
    const res = await request('GET', '/admin/stats', { adminKey: env.adminApiKey });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.users && res.json.users.total >= 2, 'admin user total missing');
    expect(res.json.users.pro >= 2, 'admin pro total missing');
    expect(res.json.revenuePaise >= 149700, 'admin revenue should include three Pro orders');
    expect(res.json.orders && res.json.orders.paid >= 3, 'admin paid order count missing');
    expect(Array.isArray(res.json.signupsByDay) && res.json.signupsByDay.length === 30, 'signup series wrong');
    expect(Array.isArray(res.json.revenueByDay) && res.json.revenueByDay.length === 30, 'revenue series wrong');
    expect(Array.isArray(res.json.recentUsers), 'recent users missing');
    expect(Array.isArray(res.json.recentPayments), 'recent payments missing');
  });

  await test('admin can explicitly downgrade and re-grant a plan', async () => {
    const downgrade = await request('PATCH', `/admin/users/${userB.id}`, {
      adminKey: env.adminApiKey,
      body: { plan: 'free', note: 'smoke plan downgrade' },
    });
    expect(downgrade.status === 200, `plan downgrade expected 200, got ${downgrade.status}`);
    expect(downgrade.json.user.plan === 'free', 'admin downgrade failed');

    const upgrade = await request('PATCH', `/admin/users/${userB.id}`, {
      adminKey: env.adminApiKey,
      body: { plan: 'pro', note: 'smoke plan re-grant' },
    });
    expect(upgrade.status === 200, `plan upgrade expected 200, got ${upgrade.status}`);
    expect(upgrade.json.user.plan === 'pro', 'admin upgrade failed');
    expect(upgrade.json.user.planSource === 'admin', 'admin grant source wrong');
  });

  await test('admin user search returns the test user', async () => {
    const res = await request('GET', `/admin/users?search=${encodeURIComponent(emailB)}&page=1&limit=10`, {
      adminKey: env.adminApiKey,
    });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    expect(res.json.users.some((user) => user.email === emailB), 'test user missing from admin list');
    expect(res.json.total >= 1, 'admin list total missing');
  });

  await test('admin payments, orders, referrals, settings and audit are readable', async () => {
    const paths = ['/admin/payments', '/admin/orders', '/admin/referrals', '/admin/settings', '/admin/audit'];
    for (const apiPath of paths) {
      const res = await request('GET', apiPath, { adminKey: env.adminApiKey });
      expect(res.status === 200, `${apiPath} expected 200, got ${res.status}`);
    }
  });

  await test('admin suspension blocks the user with ACCOUNT_RESTRICTED', async () => {
    const suspend = await request('PATCH', `/admin/users/${userB.id}`, {
      adminKey: env.adminApiKey,
      body: { status: 'suspended', note: 'smoke test suspension' },
    });
    expect(suspend.status === 200, `suspend expected 200, got ${suspend.status}`);

    const blocked = await request('GET', '/auth/me', { token: tokenB });
    expect(blocked.status === 403, `restricted auth expected 403, got ${blocked.status}`);
    expect(blocked.json.error.code === 'ACCOUNT_RESTRICTED', 'wrong restriction error code');
  });

  await test('admin reactivation restores access, then logout revokes the token', async () => {
    const activate = await request('PATCH', `/admin/users/${userB.id}`, {
      adminKey: env.adminApiKey,
      body: { status: 'active', note: 'smoke test reactivation' },
    });
    expect(activate.status === 200, `activate expected 200, got ${activate.status}`);

    const me = await request('GET', '/auth/me', { token: tokenB });
    expect(me.status === 200, `active auth expected 200, got ${me.status}`);

    const logout = await request('POST', '/auth/logout', { token: tokenB });
    expect(logout.status === 200, `logout expected 200, got ${logout.status}`);
    expect(logout.json.ok === true, 'logout ok missing');

    const revoked = await request('GET', '/auth/me', { token: tokenB });
    expect(revoked.status === 401, `revoked token expected 401, got ${revoked.status}`);
  });

  await test('admin DELETE removes the test user with an audit entry', async () => {
    const del = await request('DELETE', `/admin/users/${userB.id}`, { adminKey: env.adminApiKey });
    expect(del.status === 200, `delete expected 200, got ${del.status}`);
    expect(del.json.ok === true && del.json.auditId, 'delete did not return an audit id');

    const gone = await request('GET', `/admin/users/${userB.id}`, { adminKey: env.adminApiKey });
    expect(gone.status === 404, `deleted user expected 404, got ${gone.status}`);

    const audit = await request('GET', '/admin/audit?action=user.delete', { adminKey: env.adminApiKey });
    expect(audit.status === 200, `audit expected 200, got ${audit.status}`);
    expect(audit.json.audit.some((row) => String(row.targetId) === String(userB.id)), 'user.delete audit missing');
  });

  await test('admin referral deletion is audited and does not revoke lifetime Pro', async () => {
    const inviteId = [...createdReferralIds][0];
    const del = await request('DELETE', `/admin/referrals/${inviteId}`, { adminKey: env.adminApiKey });
    expect(del.status === 200, `referral delete expected 200, got ${del.status}`);
    expect(del.json.ok === true && del.json.auditId, 'referral delete audit missing');

    const invalid = await request('POST', '/referral/validate', { body: { code: adminInviteCode } });
    expect(invalid.status === 200, `deleted code validation expected 200, got ${invalid.status}`);
    expect(invalid.json.valid === false, 'deleted invite should be invalid');

    const me = await request('GET', '/auth/me', { token: tokenA });
    expect(me.status === 200, `A lifetime Pro expected 200, got ${me.status}`);
    expect(me.json.user.plan === 'pro', 'deleting invite should not revoke lifetime Pro');
  });

  await test('logout revokes A token', async () => {
    const logout = await request('POST', '/auth/logout', { token: tokenA });
    expect(logout.status === 200, `logout expected 200, got ${logout.status}`);
    const me = await request('GET', '/auth/me', { token: tokenA });
    expect(me.status === 401, `old token expected 401, got ${me.status}`);
  });
}

(async () => {
  try {
    await main();
  } catch (error) {
    fail('SMOKE ABORTED', error);
  } finally {
    await cleanup();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await closeDB().catch(() => {});
    console.log(`\nSUMMARY ${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  }
})();
