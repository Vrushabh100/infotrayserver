/*
 * Infotray persistent backend + security QA suite.
 *
 * Requires a local MongoDB. Default URI:
 *   mongodb://127.0.0.1:27018/infotray_qa
 * Override with QA_MONGODB_URI. The database is wiped when its name ends in _qa
 * or _test before the run, and all data created by this file is removed afterwards.
 *
 * Run:
 *   npm run test:qa
 *   npm run test:all
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const jwt = require('jsonwebtoken');

const ROOT = path.resolve(__dirname, '..');
const QA_MONGO = process.env.QA_MONGODB_URI || 'mongodb://127.0.0.1:27018/infotray_qa';
const TEST_JWT_SECRET = 'qa-test-jwt-secret-0123456789abcdef0123456789abcdef';
const TEST_ADMIN_KEY = 'qa-test-admin-key-0123456789abcdef';
const TEST_WEBHOOK_SECRET = 'qa-test-webhook-secret-0123456789abcdef';

Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGODB_URI: QA_MONGO,
  JWT_SECRET: TEST_JWT_SECRET,
  JWT_EXPIRES_DAYS: '30',
  ADMIN_API_KEY: TEST_ADMIN_KEY,
  PAYMENTS_MODE: 'mock',
  PRO_PRICE_INR: '499',
  DEV_AUTH_ENABLED: 'true',
  WEBSITE_URL: 'https://infotray.aiplex.app',
  ALLOWED_ORIGINS: 'http://localhost:8090,https://infotray.aiplex.app',
  GOOGLE_CLIENT_ID: ' ',
  GOOGLE_CLIENT_SECRET: ' ',
  GOOGLE_REDIRECT_URI: 'https://infotray.aiplex.app/auth/google/callback',
  RAZORPAY_KEY_ID: ' ',
  RAZORPAY_KEY_SECRET: ' ',
  RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
});

const env = require('../src/config/env');
const app = require('../app');
const { connectDB, closeDB, mongoose } = require('../src/db');
const User = require('../src/models/User');
const ReferralCode = require('../src/models/ReferralCode');
const Order = require('../src/models/Order');
const Payment = require('../src/models/Payment');
const AuditLog = require('../src/models/AuditLog');
const Settings = require('../src/models/Settings');
const BugReport = require('../src/models/BugReport');
const razorpayService = require('../src/services/razorpayService');
const googleAuthService = require('../src/services/googleAuthService');
const tokenService = require('../src/services/tokenService');
const authController = require('../src/controllers/authController');
const { ApiError } = require('../src/utils/errors');
const { errorHandler, sanitizeErrorForLog } = require('../src/middlewares/errorHandler');
const { parsePagination, MAX_PAGE } = require('../src/utils/validation');
const bugReportController = require('../src/controllers/bugReportController');

const runId = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
const state = {
  startedAt: new Date(),
  users: new Set(),
  userEmails: new Set(),
  orders: new Set(),
  referrals: new Set(),
  bugReports: new Set(),
  settingsExisted: false,
  wiped: false,
};

let server = null;
let baseUrl = '';
let A = null;
let B = null;

function uniqueEmail(label) {
  return `qa.${label}.${runId}@infotray.test`;
}

function uniqueEmailFor(label) {
  return uniqueEmail(label);
}

function uniqueUsername(label) {
  return `qa-${label}-${runId}`.toLowerCase().slice(0, 30);
}

function trackUser(user, email) {
  if (user && user.id) state.users.add(String(user.id));
  if (email) state.userEmails.add(email);
}

function trackOrder(orderId) {
  if (orderId) state.orders.add(String(orderId));
}

async function request(method, apiPath, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.adminKey) headers['x-admin-key'] = options.adminKey;

  let body;
  if (options.rawBody !== undefined) {
    if (options.contentType !== null) headers['Content-Type'] = options.contentType || 'application/json';
    body = options.rawBody;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${baseUrl}${apiPath}`, {
    method,
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(options.timeoutMs || 30000),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (error) {
    json = null;
  }
  const code = json && json.error && json.error.code ? ` code=${json.error.code}` : '';
  if (!options.quiet) console.log(`[qa] ${method} ${apiPath} -> ${response.status}${code}`);
  return { status: response.status, json, text, headers: response.headers };
}

async function adminRequest(method, apiPath, options = {}) {
  return request(method, apiPath, {
    ...options,
    headers: { ...(options.headers || {}), 'x-admin-key': env.adminApiKey },
  });
}

function expectStatus(res, status, label) {
  assert.equal(res.status, status, `${label}: expected HTTP ${status}, got ${res.status}: ${res.text.slice(0, 300)}`);
}

function expectError(res, status, code, label) {
  expectStatus(res, status, label);
  assert.ok(res.json && res.json.error, `${label}: error envelope missing`);
  assert.equal(res.json.error.code, code, `${label}: expected code ${code}, got ${res.json.error.code}`);
  assert.equal(typeof res.json.error.message, 'string', `${label}: error message missing`);
}

function assertNoStack(res, label) {
  assert.ok(!/stack/i.test(res.text), `${label}: response leaked a stack`);
  assert.ok(!res.text.includes('node_modules'), `${label}: response leaked a server path`);
  assert.ok(!res.text.includes(env.jwtSecret), `${label}: response leaked the JWT secret`);
  assert.ok(!res.text.includes(env.adminApiKey), `${label}: response leaked the admin key`);
}

async function devLogin(label, name) {
  const email = uniqueEmail(label);
  const res = await request('POST', '/dev/login', { body: { email, name: name || `QA ${label}` } });
  expectStatus(res, 200, `dev login ${label}`);
  assert.ok(res.json && typeof res.json.token === 'string', `dev login ${label}: token missing`);
  assert.ok(res.json.user && res.json.user.email === email, `dev login ${label}: user mismatch`);
  trackUser(res.json.user, email);
  return { email, token: res.json.token, user: res.json.user };
}

async function loginExisting(email) {
  const res = await request('POST', '/dev/login', { body: { email } });
  expectStatus(res, 200, `dev login existing ${email}`);
  trackUser(res.json.user, email);
  return { email, token: res.json.token, user: res.json.user };
}

function signJwt(payload, secret, options = {}) {
  return jwt.sign(payload, secret, { algorithm: 'HS256', ...options });
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

async function runProbe(args, overrides = {}) {
  const probePath = path.join(__dirname, 'helpers', 'config-probe.js');
  const child = spawn(process.execPath, [probePath, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      MONGODB_URI: QA_MONGO,
      JWT_SECRET: TEST_JWT_SECRET,
      ADMIN_API_KEY: TEST_ADMIN_KEY,
      PAYMENTS_MODE: 'mock',
      DEV_AUTH_ENABLED: 'true',
      ALLOWED_ORIGINS: 'http://localhost:8090,https://infotray.aiplex.app',
      WEBSITE_URL: 'https://infotray.aiplex.app',
      GOOGLE_CLIENT_ID: ' ',
      GOOGLE_CLIENT_SECRET: ' ',
      RAZORPAY_KEY_ID: ' ',
      RAZORPAY_KEY_SECRET: ' ',
      RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      ...overrides,
    },
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Config probe timed out: ${args.join(' ')}`));
    }, 90000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });

  let json = null;
  if (result.stdout) {
    const line = result.stdout.split(/\r?\n/).filter(Boolean).pop();
    try {
      json = JSON.parse(line);
    } catch (error) {
      json = null;
    }
  }
  return { ...result, json };
}

function hmacHex(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function webhookEvent(orderId, paymentId, userId, overrides = {}) {
  return {
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: orderId,
          amount: 49900,
          currency: 'INR',
          status: 'captured',
          method: 'card',
          notes: {
            product: 'infotray',
            userId,
            plan: 'pro',
          },
          ...overrides.entity,
        },
      },
    },
    ...overrides.event,
  };
}

async function webhook(rawEvent, signature) {
  const rawBody = typeof rawEvent === 'string' ? rawEvent : JSON.stringify(rawEvent);
  return request('POST', '/payments/webhook', {
    rawBody,
    headers: {
      'x-razorpay-signature':
        signature === undefined ? hmacHex(rawBody, env.razorpay.webhookSecret) : signature,
    },
  });
}

async function cleanup() {
  try {
    if (mongoose.connection.readyState !== 0) {
      const userIds = [...state.users];
      const orderIds = [...state.orders];
      const referralIds = [...state.referrals];

      const extraUsers = await User.find({
        $or: [{ _id: { $in: userIds } }, { email: { $in: [...state.userEmails] } }],
      })
        .select('_id')
        .lean();
      for (const user of extraUsers) userIds.push(String(user._id));

      const extraOrders = await Order.find({
        $or: [{ userId: { $in: userIds } }, { orderId: { $in: orderIds } }],
      })
        .select('orderId')
        .lean();
      for (const order of extraOrders) orderIds.push(String(order.orderId));

      const extraReferrals = await ReferralCode.find({ ownerUserId: { $in: userIds } }).select('_id').lean();
      for (const referral of extraReferrals) referralIds.push(String(referral._id));

      await Payment.deleteMany({ $or: [{ userId: { $in: userIds } }, { orderId: { $in: orderIds } }] });
      await Order.deleteMany({ $or: [{ userId: { $in: userIds } }, { orderId: { $in: orderIds } }] });
      await BugReport.deleteMany({
        $or: [{ userId: { $in: userIds } }, { _id: { $in: [...state.bugReports] } }],
      });
      await ReferralCode.deleteMany({
        $or: [
          { _id: { $in: referralIds } },
          { ownerUserId: { $in: userIds } },
          { note: `qa:${runId}` },
        ],
      });
      await AuditLog.deleteMany(
        state.wiped
          ? { createdAt: { $gte: state.startedAt } }
          : {
              $or: [
                { targetId: { $in: [...userIds, ...referralIds] } },
                { targetType: 'settings', targetId: 'global', createdAt: { $gte: state.startedAt } },
              ],
            }
      );
      await User.deleteMany({ $or: [{ _id: { $in: userIds } }, { email: { $in: [...state.userEmails] } }] });

      if (state.settingsExisted) {
        await Settings.findOneAndUpdate(
          { key: 'global' },
          {
            $set: {
              signupsEnabled: true,
              paymentsEnabled: true,
              referralsEnabled: true,
              supportEmail: '',
              maintenanceMessage: '',
              announcement: { active: false, title: '', body: '', updatedAt: null },
            },
          }
        );
      } else {
        await Settings.deleteMany({ key: 'global' });
      }

      const leftovers = await User.countDocuments({ email: { $in: [...state.userEmails] } });
      const leftoverOrders = await Order.countDocuments({ orderId: { $in: [...state.orders] } });
      if (leftovers || leftoverOrders) {
        console.warn(`[qa] cleanup warning: users=${leftovers} orders=${leftoverOrders}`);
      } else {
        console.log('[qa] cleanup removed QA users, codes, orders, payments, audit rows and settings');
      }
    }
  } catch (error) {
    console.error('[qa] cleanup failed:', error && error.message);
  }
}

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  try {
    await connectDB();
  } catch (error) {
    throw new Error(
      `QA MongoDB is unavailable at ${QA_MONGO}. Start a local mongod on port 27018 ` +
        `(or set QA_MONGODB_URI) and run again. Original error: ${error.message}`
    );
  }

  const dbName = mongoose.connection.name;
  if (/(_qa|_test)$/i.test(dbName)) {
    await Promise.all([
      Payment.deleteMany({}),
      Order.deleteMany({}),
      ReferralCode.deleteMany({}),
      AuditLog.deleteMany({}),
      Settings.deleteMany({}),
      BugReport.deleteMany({}),
      User.deleteMany({}),
    ]);
    state.wiped = true;
  } else {
    console.warn(`[qa] refusing to wipe non-QA database "${dbName}"; using unique run data only`);
  }
  state.settingsExisted = (await Settings.countDocuments({ key: 'global' })) > 0;

  await Promise.all([
    User.init(),
    ReferralCode.init(),
    Order.init(),
    Payment.init(),
    Settings.init(),
    AuditLog.init(),
    BugReport.init(),
  ]);
  console.log(`[qa] base ${baseUrl} db=${dbName} run=${runId} wiped=${state.wiped}`);
});

after(async () => {
  await cleanup();
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB().catch(() => {});
});

test('environment: the URI database name is honored and unique indexes exist', async () => {
  assert.equal(mongoose.connection.name, env.dbName);
  assert.equal(env.dbName, 'infotray_qa');
  const [userIndexes, referralIndexes, orderIndexes, paymentIndexes] = await Promise.all([
    User.collection.indexes(),
    ReferralCode.collection.indexes(),
    Order.collection.indexes(),
    Payment.collection.indexes(),
  ]);
  const uniqueOn = (indexes, field) => indexes.some((index) => index.unique && index.key && index.key[field] === 1);
  assert.ok(uniqueOn(userIndexes, 'googleId'), 'googleId unique index missing');
  assert.ok(uniqueOn(userIndexes, 'email'), 'email unique index missing');
  assert.ok(uniqueOn(userIndexes, 'username'), 'username unique index missing');
  assert.ok(uniqueOn(referralIndexes, 'code'), 'referral code unique index missing');
  assert.ok(uniqueOn(orderIndexes, 'orderId'), 'orderId unique index missing');
  assert.ok(uniqueOn(paymentIndexes, 'paymentId'), 'paymentId unique index missing');
});

test('health, helmet headers and no x-powered-by', async () => {
  const res = await request('GET', '/health');
  expectStatus(res, 200, 'health');
  assert.equal(res.json.ok, true);
  assert.equal(res.json.service, 'infotray-server');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
});

test('webhook route has a dedicated limiter and keeps the 1MB raw body parser', async () => {
  const appSource = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const limiterSource = fs.readFileSync(path.join(ROOT, 'src', 'middlewares', 'rateLimiter.js'), 'utf8');
  assert.match(limiterSource, /const webhookLimiter = limiter\(/);
  assert.match(limiterSource, /\bwebhookLimiter,/, 'webhookLimiter must be exported');
  assert.match(
    appSource,
    /app\.post\(\s*'\/api\/payments\/webhook',\s*webhookLimiter,\s*express\.raw\(\{\s*type:\s*'\*\/\*',\s*limit:\s*'1mb'\s*\}\)/s,
    'webhook limiter must run before the raw body parser'
  );
});

test('CORS allows configured origins and rejects unknown ones', async () => {
  const allowed = await request('GET', '/health', { headers: { Origin: 'https://infotray.aiplex.app' } });
  expectStatus(allowed, 200, 'allowed CORS');
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://infotray.aiplex.app');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
  assert.notEqual(allowed.headers.get('access-control-allow-origin'), '*');

  const blocked = await request('GET', '/health', { headers: { Origin: 'https://evil.example' } });
  expectError(blocked, 403, 'CORS_FORBIDDEN', 'blocked CORS');
});

test('CORS preflight succeeds for allowed origins and fails for unknown origins', async () => {
  const allowed = await request('OPTIONS', '/profile', {
    headers: {
      Origin: 'https://infotray.aiplex.app',
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  expectStatus(allowed, 204, 'allowed preflight');
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://infotray.aiplex.app');
  assert.match(allowed.headers.get('access-control-allow-methods') || '', /PATCH/);
  assert.match(allowed.headers.get('access-control-allow-headers') || '', /Authorization/i);

  const blocked = await request('OPTIONS', '/profile', {
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'PATCH' },
  });
  expectStatus(blocked, 403, 'blocked preflight');
});

test('CORS accepts only the pinned Chrome extension origin and rejects other extension origins', async () => {
  assert.equal(env.allowExtensionOrigins, true, 'extension origin support must be enabled by default');
  assert.equal(env.extensionOriginId, 'plhfdejgildalnehgcmpiaoajooedgpc');
  const extensionOrigin = env.extensionOrigin;

  const allowed = await request('GET', '/health', { headers: { Origin: extensionOrigin } });
  expectStatus(allowed, 200, 'pinned extension origin CORS');
  assert.equal(allowed.headers.get('access-control-allow-origin'), extensionOrigin);
  assert.notEqual(allowed.headers.get('access-control-allow-origin'), '*');

  const preflight = await request('OPTIONS', '/profile', {
    headers: {
      Origin: extensionOrigin,
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  expectStatus(preflight, 204, 'pinned extension origin preflight');
  assert.equal(preflight.headers.get('access-control-allow-origin'), extensionOrigin);

  for (const origin of [
    `chrome-extension://${'a'.repeat(32)}`,
    `chrome-extension://${'b'.repeat(32)}`,
    `chrome-extension://${'a'.repeat(31)}`,
    `chrome-extension://${'z'.repeat(32)}`,
    `${extensionOrigin}/extra`,
  ]) {
    const blocked = await request('GET', '/health', { headers: { Origin: origin } });
    expectStatus(blocked, 403, `unexpected extension origin ${origin}`);
  }
});

test('dev auth login works in test mode and reuses the same account', async () => {
  A = await devLogin('alice', 'QA Alice');
  B = await devLogin('bob', 'QA Bob');
  assert.equal(A.user.plan, 'free');
  assert.match(A.user.referralCode, /^INF-[A-Z0-9]{6}$/);
  assert.equal(B.user.plan, 'free');
  const again = await loginExisting(A.email);
  assert.equal(again.user.id, A.user.id);
  assert.equal(again.user.referralCode, A.user.referralCode);
});

test('dev auth returns 404 in production and when DEV_AUTH_ENABLED is false', async () => {
  const prod = await runProbe(['dev-login', uniqueEmail('probe-disabled')], {
    NODE_ENV: 'production',
    DEV_AUTH_ENABLED: 'true',
    ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS: 'true',
  });
  assert.equal(prod.code, 0, prod.stderr);
  assert.equal(prod.json.healthStatus, 200);
  assert.ok(prod.json.hsts, 'production must send HSTS');
  assert.match(prod.json.hsts, /max-age=/);
  assert.equal(prod.json.xPoweredBy, null);
  assert.equal(prod.json.loginStatus, 404);
  assert.equal(prod.json.loginCode, 'NOT_FOUND');
  assertNoStack({ text: prod.stdout }, 'production dev login');

  const disabled = await runProbe(['dev-login', uniqueEmail('probe-off')], {
    NODE_ENV: 'test',
    DEV_AUTH_ENABLED: 'false',
  });
  assert.equal(disabled.code, 0, disabled.stderr);
  assert.equal(disabled.json.healthStatus, 200);
  assert.equal(disabled.json.loginStatus, 404);
  assert.equal(disabled.json.loginCode, 'NOT_FOUND');
});

test('live payments without keys fail config clearly and create-order fails with 503', async () => {
  const startup = await runProbe(['env'], {
    PAYMENTS_MODE: 'live',
    RAZORPAY_KEY_ID: ' ',
    RAZORPAY_KEY_SECRET: ' ',
  });
  assert.notEqual(startup.code, 0, 'live mode without keys must not start silently');
  assert.match(startup.stderr, /PAYMENTS_MODE=live requires RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET/);
  assert.ok(!startup.stderr.includes('undefined'));

  const partial = await runProbe(['env'], {
    PAYMENTS_MODE: 'mock',
    RAZORPAY_KEY_ID: 'rzp_test_partial_only',
    RAZORPAY_KEY_SECRET: '',
  });
  assert.notEqual(partial.code, 0, 'a half-configured Razorpay key pair must not start silently');
  assert.match(partial.stderr, /RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set together/);

  const saved = { mode: env.paymentsMode, keyId: env.razorpay.keyId, keySecret: env.razorpay.keySecret };
  try {
    env.paymentsMode = 'live';
    env.razorpay.keyId = '';
    env.razorpay.keySecret = '';
    const res = await request('POST', '/payments/create-order', {
      token: A.token,
      body: { plan: 'pro' },
    });
    expectError(res, 503, 'PAYMENTS_NOT_CONFIGURED', 'live create-order without keys');
    assertNoStack(res, 'live create-order');
  } finally {
    env.paymentsMode = saved.mode;
    env.razorpay.keyId = saved.keyId;
    env.razorpay.keySecret = saved.keySecret;
  }
});

test('production refuses mock payments unless the explicit unsafe override is set, and live requires a webhook secret', async () => {
  const refused = await runProbe(['env'], {
    NODE_ENV: 'production',
    PAYMENTS_MODE: 'mock',
    ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS: 'false',
  });
  assert.notEqual(refused.code, 0, 'production mock payments must not start by default');
  assert.match(refused.stderr, /PAYMENTS_MODE must be "live" in production/);
  assert.ok(!refused.stderr.includes('undefined'), 'startup failure leaked an undefined value');

  const overridden = await runProbe(['env'], {
    NODE_ENV: 'production',
    PAYMENTS_MODE: 'mock',
    ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS: 'true',
  });
  assert.equal(overridden.code, 0, overridden.stderr);
  assert.equal(overridden.json.paymentsMode, 'mock');

  const liveWithoutWebhook = await runProbe(['env'], {
    NODE_ENV: 'production',
    PAYMENTS_MODE: 'live',
    RAZORPAY_KEY_ID: 'rzp_live_qa_placeholder_key',
    RAZORPAY_KEY_SECRET: 'qa-placeholder-key-secret-value',
    RAZORPAY_WEBHOOK_SECRET: ' ',
  });
  assert.notEqual(liveWithoutWebhook.code, 0, 'live mode without a webhook secret must not start');
  assert.match(liveWithoutWebhook.stderr, /PAYMENTS_MODE=live requires RAZORPAY_WEBHOOK_SECRET/);
  assert.ok(!liveWithoutWebhook.stderr.includes('qa-placeholder-key-secret-value'));
});

test('Google endpoint rejects missing and invalid ID tokens and unverified emails', async () => {
  const missing = await request('POST', '/auth/google', { body: {} });
  expectError(missing, 400, 'VALIDATION_ERROR', 'missing Google ID token');

  const emptyToken = await request('POST', '/auth/google', { body: { idToken: '' } });
  expectError(emptyToken, 400, 'VALIDATION_ERROR', 'empty Google ID token');

  const { OAuth2Client } = require('google-auth-library');
  const originalVerify = OAuth2Client.prototype.verifyIdToken;
  const savedGoogle = { clientId: env.google.clientId, clientSecret: env.google.clientSecret };
  try {
    env.google.clientId = 'qa-fake.apps.googleusercontent.com';
    env.google.clientSecret = 'qa-fake-secret';

    OAuth2Client.prototype.verifyIdToken = async () => {
      throw new Error('invalid token');
    };
    const invalid = await request('POST', '/auth/google', { body: { idToken: 'not-a-real-token' } });
    expectError(invalid, 401, 'INVALID_GOOGLE_TOKEN', 'invalid Google ID token');
    assertNoStack(invalid, 'invalid Google ID token');

    OAuth2Client.prototype.verifyIdToken = async () => ({
      getPayload: () => ({
        sub: `qa-google-${runId}`,
        email: uniqueEmail('unverified'),
        email_verified: false,
      }),
    });
    const unverified = await request('POST', '/auth/google', { body: { idToken: 'valid-shape-token' } });
    expectError(unverified, 403, 'EMAIL_NOT_VERIFIED', 'unverified Google email');
  } finally {
    OAuth2Client.prototype.verifyIdToken = originalVerify;
    env.google.clientId = savedGoogle.clientId;
    env.google.clientSecret = savedGoogle.clientSecret;
  }

  const cases = [
    [{}, 'INVALID_GOOGLE_TOKEN'],
    [{ sub: 'x', email: 'a@b.co' }, 'EMAIL_NOT_VERIFIED'],
    [{ sub: 'x', email: 'a@b.co', email_verified: true }, null],
    [{ email: 'a@b.co', email_verified: true }, 'INVALID_GOOGLE_TOKEN'],
    [{ sub: 'x', email_verified: true }, 'INVALID_GOOGLE_TOKEN'],
  ];
  for (const [payload, code] of cases) {
    if (!code) {
      assert.doesNotThrow(() => googleAuthService.assertVerifiedPayload(payload));
    } else {
      assert.throws(
        () => googleAuthService.assertVerifiedPayload(payload),
        (error) => error instanceof ApiError && error.code === code,
        `payload ${JSON.stringify(payload)} should fail with ${code}`
      );
    }
  }
  await assert.rejects(
    () => googleAuthService.verifyIdToken(''),
    (error) => error.code === 'INVALID_GOOGLE_TOKEN' && error.status === 400
  );
  await assert.rejects(
    () => googleAuthService.verifyIdToken(123),
    (error) => error.code === 'INVALID_GOOGLE_TOKEN' && error.status === 400
  );
});

test('Google code exchange accepts only the pinned extension and configured website redirect URIs', async () => {
  const originalExchange = googleAuthService.exchangeCode;
  const calls = [];
  googleAuthService.exchangeCode = async ({ code, redirectUri, codeVerifier }) => {
    calls.push({ code, redirectUri, codeVerifier });
    return {
      payload: {
        sub: `qa-google-redirect-${runId}`,
        email: uniqueEmail('redirect'),
        email_verified: true,
        name: 'QA Redirect',
      },
      tokens: {},
    };
  };
  try {
    assert.equal(env.google.extensionRedirectUri, 'https://plhfdejgildalnehgcmpiaoajooedgpc.chromiumapp.org/');
    assert.ok(env.google.allowedRedirectUris.includes(env.google.extensionRedirectUri));
    assert.ok(env.google.allowedRedirectUris.includes(env.google.redirectUri));

    for (const redirectUri of [
      'https://evil.example/oauth/callback',
      'http://localhost:3000/oauth/callback',
      'http://127.0.0.1:3000/oauth/callback',
      'https://plhfdejgildalnehgcmpiaoajooedgpc.chromiumapp.org/extra',
      'https://plhfdejgildalnehgcmpiaoajooedgpc.chromiumapp.org',
      'not-a-url',
    ]) {
      const res = await request('POST', '/auth/google/code', {
        body: { code: 'qa-code', redirectUri, codeVerifier: 'qa-verifier' },
      });
      expectError(res, 400, 'INVALID_REDIRECT_URI', `blocked redirect ${redirectUri}`);
      assertNoStack(res, `blocked redirect ${redirectUri}`);
    }
    assert.equal(calls.length, 0, 'blocked redirects must not reach Google');

    const extension = await request('POST', '/auth/google/code', {
      body: {
        code: 'qa-code',
        redirectUri: env.google.extensionRedirectUri,
        codeVerifier: 'qa-verifier',
      },
    });
    expectStatus(extension, 200, 'pinned extension redirect');
    assert.ok(extension.json.token, 'extension redirect token missing');
    trackUser(extension.json.user, extension.json.user.email);

    const website = await request('POST', '/auth/google/code', {
      body: {
        code: 'qa-code',
        redirectUri: env.google.redirectUri,
        codeVerifier: 'qa-verifier',
      },
    });
    expectStatus(website, 200, 'configured website redirect');

    assert.deepEqual(calls.map((call) => call.redirectUri), [
      env.google.extensionRedirectUri,
      env.google.redirectUri,
    ]);
    assert.ok(calls.every((call) => call.codeVerifier === 'qa-verifier'), 'PKCE verifier must be forwarded');
  } finally {
    googleAuthService.exchangeCode = originalExchange;
  }
});

test('production OAuth redirect allowlist rejects http, localhost and 127.0.0.1 even when configured', async () => {
  for (const insecure of [
    'http://localhost:3000/oauth/callback',
    'http://127.0.0.1:3000/oauth/callback',
  ]) {
    const probe = await runProbe(['redirects'], {
      NODE_ENV: 'production',
      ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS: 'true',
      GOOGLE_REDIRECT_URI: insecure,
    });
    assert.equal(probe.code, 0, probe.stderr);
    assert.equal(probe.json.websiteRedirectUri, insecure);
    assert.equal(probe.json.checks[insecure], false, `${insecure} must be rejected in production`);
    assert.equal(
      probe.json.checks['https://plhfdejgildalnehgcmpiaoajooedgpc.chromiumapp.org/'],
      true,
      'the pinned extension redirect must remain valid in production'
    );
    assert.equal(
      probe.json.checks['https://evil.example/oauth/callback'],
      false,
      'unknown production redirect hosts must be rejected'
    );
    assert.equal(
      probe.json.checks[`${probe.json.extensionRedirectUri}extra`],
      false,
      'non-exact redirect matches must be rejected'
    );
  }
});

test('JWT: valid token works; missing, malformed, tampered, expired, wrong-secret and alg-none are 401', async () => {
  const valid = await request('GET', '/auth/me', { token: A.token });
  expectStatus(valid, 200, 'valid JWT');
  assert.equal(valid.json.user.id, A.user.id);

  const missing = await request('GET', '/auth/me');
  expectError(missing, 401, 'AUTH_REQUIRED', 'missing JWT');

  const malformed = await request('GET', '/auth/me', { token: 'not.a.jwt' });
  expectError(malformed, 401, 'INVALID_TOKEN', 'malformed JWT');

  const tampered = `${A.token.slice(0, -1)}${A.token.endsWith('a') ? 'b' : 'a'}`;
  const tamperedRes = await request('GET', '/auth/me', { token: tampered });
  expectError(tamperedRes, 401, 'INVALID_TOKEN', 'tampered JWT');

  const expired = signJwt(
    { sub: A.user.id, uid: A.user.id, tv: 0, iss: 'infotray-server', exp: Math.floor(Date.now() / 1000) - 10 },
    env.jwtSecret
  );
  const expiredRes = await request('GET', '/auth/me', { token: expired });
  expectError(expiredRes, 401, 'INVALID_TOKEN', 'expired JWT');

  const wrongSecret = signJwt(
    { sub: A.user.id, uid: A.user.id, tv: 0, iss: 'infotray-server' },
    'qa-wrong-secret-0123456789abcdef0123456789abcdef'
  );
  const wrongSecretRes = await request('GET', '/auth/me', { token: wrongSecret });
  expectError(wrongSecretRes, 401, 'INVALID_TOKEN', 'wrong-secret JWT');

  const algNone = `${base64urlJson({ alg: 'none', typ: 'JWT' })}.${base64urlJson({
    sub: A.user.id,
    uid: A.user.id,
    tv: 0,
    iss: 'infotray-server',
  })}.`;
  const algNoneRes = await request('GET', '/auth/me', { token: algNone });
  expectError(algNoneRes, 401, 'INVALID_TOKEN', 'alg-none JWT');

  const wrongIssuer = signJwt(
    { sub: A.user.id, uid: A.user.id, tv: 0, iss: 'evil-issuer' },
    env.jwtSecret
  );
  const wrongIssuerRes = await request('GET', '/auth/me', { token: wrongIssuer });
  expectError(wrongIssuerRes, 401, 'INVALID_TOKEN', 'wrong-issuer JWT');

  const wrongAlgorithm = jwt.sign(
    { sub: A.user.id, uid: A.user.id, tv: 0, iss: 'infotray-server' },
    env.jwtSecret,
    { algorithm: 'HS384' }
  );
  const wrongAlgorithmRes = await request('GET', '/auth/me', { token: wrongAlgorithm });
  expectError(wrongAlgorithmRes, 401, 'INVALID_TOKEN', 'HS384 JWT');

  const badSubject = signJwt(
    { sub: 'not-an-object-id', uid: 'not-an-object-id', tv: 0, iss: 'infotray-server' },
    env.jwtSecret
  );
  const badSubjectRes = await request('GET', '/auth/me', { token: badSubject });
  expectError(badSubjectRes, 401, 'INVALID_TOKEN', 'invalid-subject JWT');

  const revokedVersion = signJwt(
    { sub: A.user.id, uid: A.user.id, tv: 999, iss: 'infotray-server' },
    env.jwtSecret
  );
  const revokedVersionRes = await request('GET', '/auth/me', { token: revokedVersion });
  expectError(revokedVersionRes, 401, 'TOKEN_REVOKED', 'stale token version');

  const rejected = [
    missing,
    malformed,
    tamperedRes,
    expiredRes,
    wrongSecretRes,
    algNoneRes,
    wrongIssuerRes,
    wrongAlgorithmRes,
    badSubjectRes,
    revokedVersionRes,
  ];
  for (const res of rejected) assertNoStack(res, 'JWT rejection');
});

test('logout increments tokenVersion and revokes every existing token', async () => {
  const session = await devLogin('logout', 'QA Logout');
  const me = await request('GET', '/auth/me', { token: session.token });
  expectStatus(me, 200, 'logout precheck');
  const logout = await request('POST', '/auth/logout', { token: session.token });
  expectStatus(logout, 200, 'logout');
  assert.equal(logout.json.ok, true);
  const revoked = await request('GET', '/auth/me', { token: session.token });
  expectError(revoked, 401, 'TOKEN_REVOKED', 'token after logout');
});

test('banned and suspended users are blocked from every authenticated plane; warned users are allowed', async () => {
  const routes = [
    ['GET', '/auth/me'],
    ['GET', '/profile'],
    ['GET', '/plan'],
    ['GET', '/payments/history'],
    ['GET', '/referral/me'],
    ['POST', '/payments/create-order', { body: { plan: 'pro' } }],
  ];

  for (const status of ['suspended', 'banned']) {
    const update = await adminRequest('PATCH', `/admin/users/${B.user.id}`, { body: { status } });
    expectStatus(update, 200, `set ${status}`);
    for (const [method, apiPath, options] of routes) {
      const res = await request(method, apiPath, { ...(options || {}), token: B.token });
      expectError(res, 403, 'ACCOUNT_RESTRICTED', `${status} ${method} ${apiPath}`);
      assertNoStack(res, `${status} restriction`);
    }
    const login = await request('POST', '/dev/login', { body: { email: B.email } });
    expectError(login, 403, 'ACCOUNT_RESTRICTED', `${status} dev login`);
  }

  const warned = await adminRequest('PATCH', `/admin/users/${B.user.id}`, { body: { status: 'warned' } });
  expectStatus(warned, 200, 'set warned');
  const me = await request('GET', '/auth/me', { token: B.token });
  expectStatus(me, 200, 'warned auth/me');
  assert.equal(me.json.user.status, 'warned');
  const profile = await request('GET', '/profile', { token: B.token });
  expectStatus(profile, 200, 'warned profile');

  const active = await adminRequest('PATCH', `/admin/users/${B.user.id}`, { body: { status: 'active' } });
  expectStatus(active, 200, 'restore active');
});

test('profile rejects unauthenticated reads and writes', async () => {
  const read = await request('GET', '/profile');
  expectError(read, 401, 'AUTH_REQUIRED', 'unauth profile GET');
  const write = await request('PATCH', '/profile', { body: { name: 'Nope' } });
  expectError(write, 401, 'AUTH_REQUIRED', 'unauth profile PATCH');
});

test('profile validates field lengths and enums', async () => {
  const cases = [
    { name: 'x'.repeat(101) },
    { bio: 'x'.repeat(301) },
    { company: 'x'.repeat(101) },
    { country: 'x'.repeat(61) },
    { username: 'ab' },
    { username: 'x'.repeat(31) },
    { username: 'bad name!' },
    { username: 123 },
    { avatarColor: 'red' },
    { avatarColor: '#12' },
    { avatarColor: '#12345' },
    { avatarColor: '#GGGGGG' },
    { avatarColor: 'url(javascript:alert(1))' },
  ];
  for (const body of cases) {
    const res = await request('PATCH', '/profile', { token: A.token, body });
    expectError(res, 400, 'VALIDATION_ERROR', `profile invalid ${JSON.stringify(body)}`);
  }

  const color = await request('PATCH', '/profile', { token: A.token, body: { avatarColor: '#abc' } });
  expectStatus(color, 200, 'short hex colour');
  assert.equal(color.json.user.avatarColor, '#abc');
});

test('profile username is lowercase, unique and case-insensitively protected', async () => {
  const usernameA = uniqueUsername('alice');
  const updateA = await request('PATCH', '/profile', { token: A.token, body: { username: usernameA } });
  expectStatus(updateA, 200, 'set username A');
  assert.equal(updateA.json.user.username, usernameA);

  const conflict = await request('PATCH', '/profile', {
    token: B.token,
    body: { username: usernameA.toUpperCase() },
  });
  expectError(conflict, 409, 'USERNAME_TAKEN', 'case-insensitive username conflict');

  const usernameB = uniqueUsername('bob');
  const updateB = await request('PATCH', '/profile', { token: B.token, body: { username: usernameB.toUpperCase() } });
  expectStatus(updateB, 200, 'uppercase username normalized');
  assert.equal(updateB.json.user.username, usernameB);
});

test('profile ignores mass assignment, protects other users and strips Mongo operators', async () => {
  const originalA = await request('GET', '/auth/me', { token: A.token });
  expectStatus(originalA, 200, 'A before mass assignment');

  const mass = await request('PATCH', '/profile', {
    token: A.token,
    body: {
      name: 'Mass Assign Safe',
      plan: 'pro',
      status: 'banned',
      googleId: 'attacker-google-id',
      email: 'attacker@example.com',
      entitlementRefs: ['injected'],
      $set: { plan: 'pro' },
      'nested.key': 'ignored',
    },
  });
  expectStatus(mass, 200, 'profile mass assignment');
  assert.equal(mass.json.user.name, 'Mass Assign Safe');
  assert.equal(mass.json.user.plan, 'free');
  assert.equal(mass.json.user.status, 'active');
  assert.equal(mass.json.user.googleId, originalA.json.user.googleId);
  assert.equal(mass.json.user.email, A.email);

  const forbiddenOnly = await request('PATCH', '/profile', {
    token: A.token,
    body: { plan: 'pro', status: 'banned', googleId: 'x' },
  });
  expectError(forbiddenOnly, 400, 'VALIDATION_ERROR', 'forbidden-only profile body');

  const operatorName = await request('PATCH', '/profile', {
    token: A.token,
    body: { name: { $ne: null } },
  });
  expectError(operatorName, 400, 'VALIDATION_ERROR', 'operator in profile value');

  const operatorOnly = await request('PATCH', '/profile', {
    token: A.token,
    body: { $set: { name: 'Injected' } },
  });
  expectError(operatorOnly, 400, 'VALIDATION_ERROR', 'operator-only profile body');

  const cross = await request('PATCH', '/profile', {
    token: A.token,
    body: { id: B.user.id, userId: B.user.id, name: 'A only' },
  });
  expectStatus(cross, 200, 'IDOR-style body');
  assert.equal(cross.json.user.id, A.user.id);
  const bNow = await request('GET', '/auth/me', { token: B.token });
  expectStatus(bNow, 200, 'B after cross update');
  assert.equal(bNow.json.user.name, 'QA Bob');
});

test('profile stores and returns XSS strings as data, not markup', async () => {
  const payload = {
    name: '<script>alert(1)</script>',
    bio: '<img src=x onerror=alert(2)>',
    company: '<svg onload=alert(3)>',
    country: '<b>IN</b>',
  };
  const res = await request('PATCH', '/profile', { token: A.token, body: payload });
  expectStatus(res, 200, 'XSS profile update');
  assert.equal(res.json.user.name, payload.name);
  assert.equal(res.json.user.bio, payload.bio);
  assert.equal(res.json.user.company, payload.company);
  assert.equal(res.json.user.country, payload.country);
  assert.ok(res.text.includes('\\u003c'), 'JSON response must escape < as data');

  const stored = await User.findById(A.user.id).lean();
  assert.equal(stored.name, payload.name);
  assert.equal(stored.bio, payload.bio);

  const fetched = await request('GET', '/profile', { token: A.token });
  expectStatus(fetched, 200, 'XSS profile fetch');
  assert.equal(fetched.json.user.name, payload.name);

  const reset = await request('PATCH', '/profile', {
    token: A.token,
    body: { name: 'QA Alice', bio: 'QA bio', company: 'QA', country: 'IN' },
  });
  expectStatus(reset, 200, 'reset profile');
});

test('referrals: validation distinguishes personal, invite, inactive, expired and maxed codes', async () => {
  const invalid = await request('POST', '/referral/validate', { body: { code: `NOPE-${runId}` } });
  expectStatus(invalid, 200, 'invalid referral validation');
  assert.equal(invalid.json.valid, false);

  const personal = await request('POST', '/referral/validate', { body: { code: A.user.referralCode } });
  expectStatus(personal, 200, 'personal referral validation');
  assert.equal(personal.json.valid, true);
  assert.equal(personal.json.type, 'user');
  assert.equal(personal.json.plan, null);
  assert.equal(personal.json.usesLeft, null);

  const created = await adminRequest('POST', '/admin/referrals', {
    body: { planGrant: 'pro', maxUses: 2, note: `qa:${runId}:invite1` },
  });
  expectStatus(created, 200, 'admin invite create');
  const invite = created.json.referral;
  state.referrals.add(String(invite.id));
  assert.equal(invite.type, 'invite');
  assert.equal(invite.planGrant, 'pro');
  assert.equal(invite.maxUses, 2);
  assert.equal(invite.usesLeft, 2);

  const validInvite = await request('POST', '/referral/validate', { body: { code: invite.code } });
  expectStatus(validInvite, 200, 'valid invite validation');
  assert.equal(validInvite.json.valid, true);
  assert.equal(validInvite.json.type, 'invite');
  assert.equal(validInvite.json.plan, 'pro');
  assert.equal(validInvite.json.usesLeft, 2);

  const inactive = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 5, note: `qa:${runId}:inactive` },
  });
  expectStatus(inactive, 200, 'inactive invite create');
  state.referrals.add(String(inactive.json.referral.id));
  const deactivate = await adminRequest('PATCH', `/admin/referrals/${inactive.json.referral.id}`, {
    body: { active: false },
  });
  expectStatus(deactivate, 200, 'deactivate invite');
  const inactiveCheck = await request('POST', '/referral/validate', { body: { code: inactive.json.referral.code } });
  expectStatus(inactiveCheck, 200, 'inactive invite validate');
  assert.equal(inactiveCheck.json.valid, false);
  assert.match(inactiveCheck.json.message, /inactive/i);

  const expired = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 5, expiresAt: new Date(Date.now() - 60000).toISOString(), note: `qa:${runId}:expired` },
  });
  expectStatus(expired, 200, 'expired invite create');
  state.referrals.add(String(expired.json.referral.id));
  const expiredCheck = await request('POST', '/referral/validate', { body: { code: expired.json.referral.code } });
  expectStatus(expiredCheck, 200, 'expired invite validate');
  assert.equal(expiredCheck.json.valid, false);
  assert.match(expiredCheck.json.message, /expired/i);
});

test('referrals: self-referral blocked, personal code records signup without Pro, one code per account', async () => {
  const self = await request('POST', '/referral/apply', { token: A.token, body: { code: A.user.referralCode } });
  expectError(self, 400, 'SELF_REFERRAL', 'self referral');

  const applyPersonal = await request('POST', '/referral/apply', { token: B.token, body: { code: A.user.referralCode } });
  expectStatus(applyPersonal, 200, 'apply personal code');
  assert.equal(applyPersonal.json.applied, true);
  assert.equal(applyPersonal.json.plan, 'free');

  const bMe = await request('GET', '/auth/me', { token: B.token });
  expectStatus(bMe, 200, 'B after personal referral');
  assert.equal(bMe.json.user.referredBy, A.user.referralCode);
  assert.equal(bMe.json.user.plan, 'free');
  assert.equal(bMe.json.user.planSource, 'none');

  const aOverview = await request('GET', '/referral/me', { token: A.token });
  expectStatus(aOverview, 200, 'A referral overview');
  assert.equal(aOverview.json.code, A.user.referralCode);
  assert.equal(aOverview.json.signups, 1);
  assert.equal(aOverview.json.recent[0].name, 'QA Bob');
  assert.ok(!aOverview.text.includes(B.user.referralCode), 'A overview leaked B code');

  const bOverview = await request('GET', '/referral/me', { token: B.token });
  expectStatus(bOverview, 200, 'B referral overview');
  assert.equal(bOverview.json.code, B.user.referralCode);
  assert.ok(!bOverview.text.includes(A.user.referralCode), 'B overview leaked A code');

  const idempotent = await request('POST', '/referral/apply', { token: B.token, body: { code: A.user.referralCode } });
  expectStatus(idempotent, 200, 'idempotent personal referral');
  assert.equal(idempotent.json.applied, true);

  const different = await request('POST', '/referral/apply', { token: B.token, body: { code: B.user.referralCode } });
  expectError(different, 409, 'REFERRAL_ALREADY_APPLIED', 'different code after referral');

  const C = await devLogin('carol', 'QA Carol');
  const other = await request('POST', '/referral/apply', { token: C.token, body: { code: B.user.referralCode } });
  expectStatus(other, 200, 'C applies B personal code');
  assert.equal(other.json.plan, 'free');
});

test('referrals: invite grants Pro lifetime, same-code idempotency, max uses and different-code 409', async () => {
  const created = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 2, note: `qa:${runId}:grant` },
  });
  expectStatus(created, 200, 'grant invite create');
  const invite = created.json.referral;
  state.referrals.add(String(invite.id));

  const C = await devLogin('carol2', 'QA Carol Two');
  const apply = await request('POST', '/referral/apply', { token: C.token, body: { code: invite.code } });
  expectStatus(apply, 200, 'C applies invite');
  assert.equal(apply.json.applied, true);
  assert.equal(apply.json.plan, 'pro');

  const me = await request('GET', '/auth/me', { token: C.token });
  expectStatus(me, 200, 'C auth/me after invite');
  assert.equal(me.json.user.plan, 'pro');
  assert.equal(me.json.user.planSource, 'referral');
  assert.equal(me.json.user.planExpiresAt, null);
  assert.equal(me.json.plan.lifetime, true);

  const again = await request('POST', '/referral/apply', { token: C.token, body: { code: invite.code } });
  expectStatus(again, 200, 'idempotent invite apply');
  assert.equal(again.json.applied, true);
  let codeDoc = await ReferralCode.findById(invite.id).lean();
  assert.equal(codeDoc.usedCount, 1, 'idempotent apply must not double count');

  const D = await devLogin('dave', 'QA Dave');
  const second = await request('POST', '/referral/apply', { token: D.token, body: { code: invite.code } });
  expectStatus(second, 200, 'D applies second invite use');
  assert.equal(second.json.plan, 'pro');
  codeDoc = await ReferralCode.findById(invite.id).lean();
  assert.equal(codeDoc.usedCount, 2);

  const maxed = await request('POST', '/referral/validate', { body: { code: invite.code } });
  expectStatus(maxed, 200, 'maxed invite validate');
  assert.equal(maxed.json.valid, false);
  assert.equal(maxed.json.usesLeft, 0);

  const E = await devLogin('erin', 'QA Erin');
  const exhausted = await request('POST', '/referral/apply', { token: E.token, body: { code: invite.code } });
  expectError(exhausted, 400, 'INVALID_REFERRAL', 'apply maxed invite');

  const lowerMax = await adminRequest('PATCH', `/admin/referrals/${invite.id}`, { body: { maxUses: 1 } });
  expectError(lowerMax, 400, 'VALIDATION_ERROR', 'maxUses below usedCount');

  const different = await request('POST', '/referral/apply', { token: C.token, body: { code: D.user.referralCode } });
  expectError(different, 409, 'REFERRAL_ALREADY_APPLIED', 'different referral after invite');

  const DMe = await request('GET', '/auth/me', { token: D.token });
  expectStatus(DMe, 200, 'D remains Pro');
  assert.equal(DMe.json.user.plan, 'pro');
});

test('referrals: inactive, expired and revoked invites cannot be applied', async () => {
  const E = await devLogin('erin2', 'QA Erin Two');
  const inactive = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 5, note: `qa:${runId}:inactive-apply` },
  });
  expectStatus(inactive, 200, 'inactive apply invite create');
  state.referrals.add(String(inactive.json.referral.id));
  await adminRequest('PATCH', `/admin/referrals/${inactive.json.referral.id}`, { body: { active: false } });
  const inactiveApply = await request('POST', '/referral/apply', {
    token: E.token,
    body: { code: inactive.json.referral.code },
  });
  expectError(inactiveApply, 400, 'INVALID_REFERRAL', 'apply inactive invite');

  const expired = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 5, expiresAt: new Date(Date.now() - 60000).toISOString(), note: `qa:${runId}:expired-apply` },
  });
  expectStatus(expired, 200, 'expired apply invite create');
  state.referrals.add(String(expired.json.referral.id));
  const expiredApply = await request('POST', '/referral/apply', {
    token: E.token,
    body: { code: expired.json.referral.code },
  });
  expectError(expiredApply, 400, 'INVALID_REFERRAL', 'apply expired invite');

  const revoked = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 5, note: `qa:${runId}:revoked` },
  });
  expectStatus(revoked, 200, 'revocation invite create');
  const revokedId = revoked.json.referral.id;
  const revokedCode = revoked.json.referral.code;
  state.referrals.add(String(revokedId));

  const F = await devLogin('frank', 'QA Frank');
  const apply = await request('POST', '/referral/apply', { token: F.token, body: { code: revokedCode } });
  expectStatus(apply, 200, 'F applies revoked-later invite');
  assert.equal(apply.json.plan, 'pro');

  const deactivate = await adminRequest('PATCH', `/admin/referrals/${revokedId}`, { body: { active: false } });
  expectStatus(deactivate, 200, 'deactivate granted invite');
  assert.equal(deactivate.json.revokedUsers, 1, 'deactivation must revoke the linked referral grant');
  const afterDeactivate = await request('POST', '/referral/validate', { body: { code: revokedCode } });
  expectStatus(afterDeactivate, 200, 'validate deactivated invite');
  assert.equal(afterDeactivate.json.valid, false);

  const fMe = await request('GET', '/auth/me', { token: F.token });
  expectStatus(fMe, 200, 'F after deactivation');
  assert.equal(fMe.json.user.plan, 'free');
  assert.equal(fMe.json.user.planSource, 'none');

  const del = await adminRequest('DELETE', `/admin/referrals/${revokedId}`);
  expectStatus(del, 200, 'delete granted invite');
  assert.ok(del.json.auditId);
  assert.equal(del.json.revokedUsers, 0, 'already revoked users must not be revoked twice');
  state.referrals.delete(String(revokedId));

  const afterDelete = await request('POST', '/referral/validate', { body: { code: revokedCode } });
  expectStatus(afterDelete, 200, 'validate deleted invite');
  assert.equal(afterDelete.json.valid, false);
  const fAfterDelete = await request('GET', '/auth/me', { token: F.token });
  expectStatus(fAfterDelete, 200, 'F after invite deletion');
  assert.equal(fAfterDelete.json.user.plan, 'free');
});

test('referral signup path applies a personal code and invalid signup referrals do not create users', async () => {
  const email = uniqueEmail('grace');
  const result = await authController._test.loginFromVerifiedPayload(
    { sub: `qa-google-${runId}-grace`, email, email_verified: true, name: 'QA Grace' },
    { referralCode: A.user.referralCode }
  );
  assert.ok(result.token, 'signup token missing');
  assert.equal(result.user.email, email);
  assert.equal(result.user.referredBy, A.user.referralCode);
  assert.equal(result.user.plan, 'free');
  assert.equal(result.appliedReferral, A.user.referralCode);
  trackUser(result.user, email);

  const overview = await request('GET', '/referral/me', { token: A.token });
  expectStatus(overview, 200, 'A overview after signup');
  assert.equal(overview.json.signups, 2);
  assert.equal(overview.json.recent[0].name, 'QA Grace');

  const badEmail = uniqueEmail('heidi');
  await assert.rejects(
    () =>
      authController._test.loginFromVerifiedPayload(
        { sub: `qa-google-${runId}-heidi`, email: badEmail, email_verified: true, name: 'QA Heidi' },
        { referralCode: `NOPE-${runId}` }
      ),
    (error) => error instanceof ApiError && error.code === 'INVALID_REFERRAL'
  );
  assert.equal(await User.exists({ email: badEmail }), null);
});

test('referrals: applying after an admin Pro grant does not downgrade or overwrite the source', async () => {
  const J = await devLogin('judy', 'QA Judy');
  const grant = await adminRequest('PATCH', `/admin/users/${J.user.id}`, { body: { plan: 'pro' } });
  expectStatus(grant, 200, 'admin grant J Pro');
  const apply = await request('POST', '/referral/apply', { token: J.token, body: { code: A.user.referralCode } });
  expectStatus(apply, 200, 'J applies personal code while Pro');
  assert.equal(apply.json.plan, 'pro');
  const me = await request('GET', '/auth/me', { token: J.token });
  expectStatus(me, 200, 'J auth/me');
  assert.equal(me.json.user.plan, 'pro');
  assert.equal(me.json.user.planSource, 'admin');
  assert.equal(me.json.user.planExpiresAt, null);
});

test('referrals disabled: validation reports paused and apply returns 403, then re-enable', async () => {
  const off = await adminRequest('PATCH', '/admin/settings', { body: { referralsEnabled: false } });
  expectStatus(off, 200, 'disable referrals');
  assert.equal(off.json.settings.referralsEnabled, false);

  const E = await loginExisting(uniqueEmailFor('erin2'));
  const validate = await request('POST', '/referral/validate', { body: { code: A.user.referralCode } });
  expectStatus(validate, 200, 'validate while referrals disabled');
  assert.equal(validate.json.valid, false);
  assert.match(validate.json.message, /paused/i);

  const apply = await request('POST', '/referral/apply', { token: E.token, body: { code: A.user.referralCode } });
  expectError(apply, 403, 'REFERRALS_DISABLED', 'apply while referrals disabled');

  const on = await adminRequest('PATCH', '/admin/settings', { body: { referralsEnabled: true } });
  expectStatus(on, 200, 're-enable referrals');
});

test('settings: disabling signups blocks new accounts but not existing sessions', async () => {
  const off = await adminRequest('PATCH', '/admin/settings', { body: { signupsEnabled: false } });
  expectStatus(off, 200, 'disable signups');
  assert.equal(off.json.settings.signupsEnabled, false);

  const newEmail = uniqueEmail('blocked-signup');
  const blocked = await request('POST', '/dev/login', { body: { email: newEmail, name: 'Blocked' } });
  expectError(blocked, 403, 'SIGNUPS_DISABLED', 'new signup while disabled');
  assert.equal(await User.exists({ email: newEmail }), null);

  const existing = await request('POST', '/dev/login', { body: { email: A.email } });
  expectStatus(existing, 200, 'existing login while signups disabled');

  const on = await adminRequest('PATCH', '/admin/settings', { body: { signupsEnabled: true } });
  expectStatus(on, 200, 're-enable signups');
});

test('referral concurrency: max uses is atomic and same-code retries are idempotent', async () => {
  const invite = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 1, note: `qa:${runId}:race-limit` },
  });
  expectStatus(invite, 200, 'race maxUses invite create');
  state.referrals.add(String(invite.json.referral.id));
  const K = await devLogin('kate', 'QA Kate');
  const L = await devLogin('liam', 'QA Liam');
  const [kr, lr] = await Promise.all([
    request('POST', '/referral/apply', { token: K.token, body: { code: invite.json.referral.code }, quiet: true }),
    request('POST', '/referral/apply', { token: L.token, body: { code: invite.json.referral.code }, quiet: true }),
  ]);
  const statuses = [kr.status, lr.status].sort();
  assert.deepEqual(statuses, [200, 400], `race maxUses statuses: ${statuses}`);
  const codeDoc = await ReferralCode.findById(invite.json.referral.id).lean();
  assert.equal(codeDoc.usedCount, 1, 'max uses must increment exactly once');

  const invite2 = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 2, note: `qa:${runId}:race-idempotent` },
  });
  expectStatus(invite2, 200, 'race idempotent invite create');
  state.referrals.add(String(invite2.json.referral.id));
  const M = await devLogin('mona', 'QA Mona');
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      request('POST', '/referral/apply', {
        token: M.token,
        body: { code: invite2.json.referral.code },
        quiet: true,
      })
    )
  );
  assert.deepEqual(results.map((row) => row.status), [200, 200, 200, 200, 200]);
  const codeDoc2 = await ReferralCode.findById(invite2.json.referral.id).lean();
  assert.equal(codeDoc2.usedCount, 1);
  const mUser = await User.findById(M.user.id).lean();
  assert.equal(mUser.referredBy, invite2.json.referral.code);
  assert.equal(mUser.plan, 'pro');
});

test('referral concurrency: a same-user claim is reused and applied exactly once', async () => {
  const invite = await adminRequest('POST', '/admin/referrals', {
    body: { maxUses: 2, note: `qa:${runId}:preclaimed` },
  });
  expectStatus(invite, 200, 'preclaimed invite create');
  state.referrals.add(String(invite.json.referral.id));

  const P = await devLogin('preclaim', 'QA Preclaim');
  await ReferralCode.updateOne(
    { _id: invite.json.referral.id },
    { $inc: { usedCount: 1 }, $addToSet: { usedBy: new mongoose.Types.ObjectId(P.user.id) } }
  );

  const applied = await request('POST', '/referral/apply', {
    token: P.token,
    body: { code: invite.json.referral.code },
  });
  expectStatus(applied, 200, 'preclaimed referral apply');
  assert.equal(applied.json.applied, true);

  const codeDoc = await ReferralCode.findById(invite.json.referral.id).lean();
  assert.equal(codeDoc.usedCount, 1, 'an existing claim must not be counted twice');
  const fresh = await User.findById(P.user.id).lean();
  assert.equal(fresh.referredBy, invite.json.referral.code);
  assert.equal(fresh.plan, 'pro');
});

test('referral concurrency: concurrent first personal-code requests return one code', async () => {
  const email = uniqueEmail('racecode');
  const user = await User.create({
    googleId: `qa-racecode-${runId}`,
    email,
    emailVerified: true,
    name: 'QA Race Code',
    username: uniqueUsername('racecode'),
    plan: 'free',
    planLabel: 'Free',
    planSource: 'none',
    status: 'active',
  });
  trackUser({ id: String(user._id) }, email);
  const { token } = tokenService.issueToken(user);

  const results = await Promise.all(
    Array.from({ length: 5 }, () => request('GET', '/referral/me', { token, quiet: true }))
  );
  assert.deepEqual(results.map((row) => row.status), [200, 200, 200, 200, 200]);
  const codes = new Set(results.map((row) => row.json.code));
  assert.equal(codes.size, 1, 'concurrent requests returned different codes');
  const code = [...codes][0];
  assert.match(code, /^INF-[A-Z0-9]{6}$/);
  assert.equal(await ReferralCode.countDocuments({ ownerUserId: user._id, type: 'user' }), 1);
});

test('plans: Free and Pro limits are exact', async () => {
  const free = await request('GET', '/plan', { token: A.token });
  expectStatus(free, 200, 'free plan');
  assert.equal(free.json.plan.plan, 'free');
  assert.equal(free.json.plan.label, 'Free');
  assert.equal(free.json.plan.priceInr, 0);
  assert.equal(free.json.plan.lifetime, false);
  assert.equal(free.json.plan.limits.profiles, 2);
  assert.equal(free.json.plan.limits.savedFields, 10);
  assert.equal(free.json.plan.limits.attachments, 0);
  assert.equal(free.json.plan.limits.attachmentMb, 0);
  assert.equal(free.json.plan.limits.dragDrops, 50);
  assert.equal(free.json.plan.limits.fileUpload, false);
  assert.equal(free.json.plan.limits.prioritySupport, false);
  assert.equal(free.json.plan.limits.encryptedSync, false);
  assert.equal(free.json.plan.limits.dragToFill, true);
  assert.equal(free.json.plan.limits.encryption, true);
  assert.equal(free.json.plan.limits.siteConfirmation, true);
  assert.equal(free.json.plan.limits.backup, true);
  assert.ok(free.json.plan.features.includes('2 profiles'));
  assert.ok(free.json.plan.features.includes('No file uploads'));

  const C = await loginExisting(uniqueEmailFor('carol2'));
  const pro = await request('GET', '/plan', { token: C.token });
  expectStatus(pro, 200, 'pro plan');
  assert.equal(pro.json.plan.plan, 'pro');
  assert.equal(pro.json.plan.label, 'Pro');
  assert.equal(pro.json.plan.priceInr, 499);
  assert.equal(pro.json.plan.lifetime, true);
  assert.equal(pro.json.plan.limits.profiles, 'unlimited');
  assert.equal(pro.json.plan.limits.savedFields, 'unlimited');
  assert.equal(pro.json.plan.limits.attachments, 10);
  assert.equal(pro.json.plan.limits.attachmentMb, 2.5);
  assert.equal(pro.json.plan.limits.dragDrops, 'unlimited');
  assert.equal(pro.json.plan.limits.fileUpload, true);
  assert.equal(pro.json.plan.limits.prioritySupport, true);
  assert.equal(pro.json.plan.limits.encryptedSync, true);
  assert.equal(pro.json.plan.limits.dragToFill, true);
  assert.equal(pro.json.plan.limits.encryption, true);
  assert.equal(pro.json.plan.limits.siteConfirmation, true);
  assert.equal(pro.json.plan.limits.backup, true);
  assert.ok(Array.isArray(pro.json.plan.features) && pro.json.plan.features.length >= 5);
});

test('payments: create-order requires auth, rejects invalid plans and keeps the amount server-side', async () => {
  const unauth = await request('POST', '/payments/create-order', { body: { plan: 'pro' } });
  expectError(unauth, 401, 'AUTH_REQUIRED', 'unauth create-order');

  for (const body of [{}, { plan: 'free' }, { plan: 'PRO' }, { plan: 'gold' }]) {
    const res = await request('POST', '/payments/create-order', { token: A.token, body });
    expectError(res, 400, 'INVALID_PLAN', `invalid plan ${JSON.stringify(body)}`);
  }

  const N = await devLogin('nora', 'QA Nora');
  const created = await request('POST', '/payments/create-order', {
    token: N.token,
    body: { plan: 'pro', amount: 1, currency: 'USD', keyId: 'client-key' },
  });
  expectStatus(created, 200, 'create mock order');
  assert.equal(created.json.amount, 49900);
  assert.equal(created.json.currency, 'INR');
  assert.equal(created.json.mode, 'mock');
  assert.equal(created.json.keyId, null);
  assert.equal(created.json.status, 'created');
  assert.equal(created.json.plan, 'pro');
  assert.equal(
    created.json.checkoutUrl,
    `${baseUrl}/payments/checkout?orderId=${encodeURIComponent(created.json.orderId)}`
  );
  trackOrder(created.json.orderId);

  const stored = await Order.findOne({ orderId: created.json.orderId }).lean();
  assert.equal(stored.amount, 49900);
  assert.equal(stored.currency, 'INR');
  assert.equal(String(stored.userId), N.user.id);
});

test('payments: checkout URLs honor forwarded proto and the checkout page is static HTML', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const created = await request('POST', '/payments/create-order', {
    token: N.token,
    body: { plan: 'pro' },
    headers: { 'x-forwarded-proto': 'https' },
  });
  expectStatus(created, 200, 'forwarded-proto order create');
  trackOrder(created.json.orderId);
  const origin = new URL(baseUrl).host;
  assert.equal(
    created.json.checkoutUrl,
    `https://${origin}/api/payments/checkout?orderId=${encodeURIComponent(created.json.orderId)}`
  );

  const page = await request('GET', `/payments/checkout?orderId=${encodeURIComponent(created.json.orderId)}`);
  expectStatus(page, 200, 'checkout page');
  assert.match(page.headers.get('content-type') || '', /^text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const csp = page.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /checkout\.razorpay\.com/);
  assert.match(csp, /connect-src 'self'/);
  assert.ok(page.text.includes('/api/payments/order/'), 'checkout page must fetch the public order summary');
  assert.ok(page.text.includes('/api/payments/confirm'), 'checkout page must confirm live payments');
  assert.ok(page.text.includes('/api/payments/mock-confirm'), 'checkout page must offer mock confirmation');
  assert.ok(!page.text.includes('@infotray.test'), 'checkout page leaked an email');
  assert.ok(!page.text.includes(created.json.orderId), 'checkout page must not interpolate the order id');

  const missing = await request('GET', '/payments/checkout');
  expectStatus(missing, 200, 'checkout page without order');
  assert.match(missing.headers.get('content-type') || '', /^text\/html/);
  assert.ok(missing.text.includes('Missing order'), 'checkout page must explain a missing order');

  const invalid = await request('GET', '/payments/checkout?orderId=does-not-exist');
  expectStatus(invalid, 200, 'checkout page with invalid order');
  assert.ok(!invalid.text.includes('@infotray.test'), 'invalid checkout page leaked an email');
});

test('payments: public order summary is PII-free and unknown orders are 404', async () => {
  const orderId = [...state.orders][0];
  const res = await request('GET', `/payments/order/${encodeURIComponent(orderId)}`);
  expectStatus(res, 200, 'public order');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.json.orderId, orderId);
  assert.equal(res.json.plan, 'pro');
  assert.equal(res.json.planLabel, 'Pro');
  assert.equal(res.json.amount, 49900);
  assert.equal(res.json.currency, 'INR');
  assert.equal(res.json.status, 'created');
  assert.equal(res.json.mode, 'mock');
  assert.deepEqual(
    Object.keys(res.json).sort(),
    ['amount', 'createdAt', 'currency', 'mode', 'orderId', 'plan', 'planLabel', 'status'].sort()
  );
  for (const forbidden of ['email', 'user', 'userId', 'paymentId', 'signature', 'token', 'name']) {
    assert.ok(!Object.prototype.hasOwnProperty.call(res.json, forbidden), `public order leaked ${forbidden}`);
  }
  assert.ok(!res.text.includes('@infotray.test'), 'public order leaked an email');

  const missing = await request('GET', '/payments/order/does-not-exist');
  expectError(missing, 404, 'ORDER_NOT_FOUND', 'unknown public order');
});

test('payments: a live public order exposes the public key id needed to resume checkout', async () => {
  const orderId = `qa_live_public_${runId}`;
  await Order.create({
    userId: A.user.id,
    orderId,
    plan: 'pro',
    amount: 49900,
    currency: 'INR',
    status: 'created',
    mode: 'live',
  });
  trackOrder(orderId);

  const saved = { mode: env.paymentsMode, keyId: env.razorpay.keyId };
  try {
    env.paymentsMode = 'live';
    env.razorpay.keyId = 'rzp_test_qa_public_key';
    const res = await request('GET', `/payments/order/${encodeURIComponent(orderId)}`);
    expectStatus(res, 200, 'live public order');
    assert.equal(res.json.mode, 'live');
    assert.equal(res.json.keyId, 'rzp_test_qa_public_key');
    assert.equal(res.json.amount, 49900);
    for (const forbidden of ['email', 'user', 'userId', 'paymentId', 'signature', 'token', 'name']) {
      assert.ok(!Object.prototype.hasOwnProperty.call(res.json, forbidden), `live public order leaked ${forbidden}`);
    }
  } finally {
    env.paymentsMode = saved.mode;
    env.razorpay.keyId = saved.keyId;
  }
});

test('payments: status/history are per-user and mock-pay only settles the owner order', async () => {
  const orderId = [...state.orders][0];
  const N = await loginExisting(uniqueEmailFor('nora'));
  const status = await request('GET', `/payments/status?orderId=${encodeURIComponent(orderId)}`, { token: N.token });
  expectStatus(status, 200, 'own payment status');
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.equal(status.json.status, 'created');

  const foreign = await request('GET', `/payments/status?orderId=${encodeURIComponent(orderId)}`, { token: A.token });
  expectError(foreign, 404, 'ORDER_NOT_FOUND', 'foreign payment status');

  const foreignPay = await request('POST', '/payments/mock-pay', { token: A.token, body: { orderId } });
  expectError(foreignPay, 404, 'ORDER_NOT_FOUND', 'foreign mock-pay');

  const pay = await request('POST', '/payments/mock-pay', { token: N.token, body: { orderId } });
  expectStatus(pay, 200, 'own mock-pay');
  assert.equal(pay.json.status, 'paid');
  assert.equal(pay.json.plan, 'pro');

  const me = await request('GET', '/auth/me', { token: N.token });
  expectStatus(me, 200, 'N after mock-pay');
  assert.equal(me.json.user.plan, 'pro');
  assert.equal(me.json.user.planSource, 'purchase');
  assert.equal(me.json.user.planExpiresAt, null);
  assert.equal(me.json.plan.lifetime, true);

  const repeat = await request('POST', '/payments/mock-pay', { token: N.token, body: { orderId } });
  expectStatus(repeat, 200, 'repeat mock-pay');
  assert.equal(repeat.json.status, 'paid');
  const payments = await Payment.find({ userId: N.user.id, orderId }).lean();
  assert.equal(payments.length, 1, 'repeat mock-pay must not create a second payment');

  const history = await request('GET', '/payments/history', { token: N.token });
  expectStatus(history, 200, 'N history');
  assert.equal(history.json.payments.length, 1);
  assert.equal(history.json.payments[0].orderId, orderId);
  assert.equal(history.json.payments[0].status, 'paid');
  assert.equal(history.json.payments[0].raw, undefined);

  const aHistory = await request('GET', '/payments/history', { token: A.token });
  expectStatus(aHistory, 200, 'A history');
  assert.ok(!aHistory.text.includes(orderId), 'A history leaked N order');
});

test('payments: verify rejects bad signatures, wrong orders, wrong users and replay', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const order = await request('POST', '/payments/create-order', { token: N.token, body: { plan: 'pro' } });
  expectStatus(order, 200, 'verify order create');
  const orderId = order.json.orderId;
  trackOrder(orderId);
  const paymentId = `pay_qa_${runId}_verify`;

  const bad = await request('POST', '/payments/verify', {
    token: N.token,
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: '0'.repeat(64),
    },
  });
  expectError(bad, 400, 'INVALID_SIGNATURE', 'bad payment signature');

  const otherOrderId = [...state.orders].find((id) => id !== orderId);
  const mismatch = await request('POST', '/payments/verify', {
    token: N.token,
    body: {
      orderId,
      razorpay_order_id: otherOrderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: razorpayService.signPaymentSignature(orderId, paymentId),
    },
  });
  expectError(mismatch, 400, 'ORDER_MISMATCH', 'order id mismatch');

  const wrongUser = await request('POST', '/payments/verify', {
    token: A.token,
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: razorpayService.signPaymentSignature(orderId, paymentId),
    },
  });
  expectError(wrongUser, 404, 'ORDER_NOT_FOUND', 'verify with wrong user');

  const good = await request('POST', '/payments/verify', {
    token: N.token,
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: razorpayService.signPaymentSignature(orderId, paymentId),
    },
  });
  expectStatus(good, 200, 'valid verify');
  assert.equal(good.json.status, 'paid');
  assert.equal(good.json.plan, 'pro');

  const replayOrder = await request('POST', '/payments/create-order', { token: N.token, body: { plan: 'pro' } });
  expectStatus(replayOrder, 200, 'replay order create');
  const replayOrderId = replayOrder.json.orderId;
  trackOrder(replayOrderId);
  const replay = await request('POST', '/payments/verify', {
    token: N.token,
    body: {
      orderId: replayOrderId,
      razorpay_order_id: replayOrderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: razorpayService.signPaymentSignature(replayOrderId, paymentId),
    },
  });
  expectError(replay, 409, 'PAYMENT_ALREADY_USED', 'replayed provider payment');

  const differentPayment = `pay_qa_${runId}_second`;
  const alreadyPaid = await request('POST', '/payments/verify', {
    token: N.token,
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: differentPayment,
      razorpay_signature: razorpayService.signPaymentSignature(orderId, differentPayment),
    },
  });
  expectStatus(alreadyPaid, 200, 'verify already-paid order');
  assert.equal(alreadyPaid.json.status, 'paid');
  assert.equal(await Payment.countDocuments({ paymentId: differentPayment }), 0);

  const history = await request('GET', '/payments/history', { token: N.token });
  expectStatus(history, 200, 'history after verify');
  assert.ok(history.json.payments.some((row) => row.paymentId === paymentId && row.status === 'paid'));
});

test('payments: public confirm requires a valid signature, matches the order and is idempotent', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const created = await request('POST', '/payments/create-order', { token: N.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'confirm order create');
  const orderId = created.json.orderId;
  trackOrder(orderId);
  const paymentId = `pay_qa_${runId}_confirm`;

  const missing = await request('POST', '/payments/confirm', { body: {} });
  expectError(missing, 400, 'VALIDATION_ERROR', 'confirm without fields');

  const bad = await request('POST', '/payments/confirm', {
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: '0'.repeat(64),
    },
  });
  expectError(bad, 400, 'INVALID_SIGNATURE', 'confirm bad signature');

  const mismatch = await request('POST', '/payments/confirm', {
    body: {
      orderId,
      razorpay_order_id: `other_${runId}`,
      razorpay_payment_id: paymentId,
      razorpay_signature: razorpayService.signPaymentSignature(orderId, paymentId),
    },
  });
  expectError(mismatch, 400, 'ORDER_MISMATCH', 'confirm order mismatch');

  const signature = razorpayService.signPaymentSignature(orderId, paymentId);
  const first = await request('POST', '/payments/confirm', {
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    },
  });
  expectStatus(first, 200, 'public confirm valid signature');
  assert.equal(first.json.status, 'paid');
  assert.equal(first.json.plan, 'pro');

  const repeat = await request('POST', '/payments/confirm', {
    body: {
      orderId,
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    },
  });
  expectStatus(repeat, 200, 'public confirm idempotent retry');
  assert.equal(repeat.json.status, 'paid');
  assert.equal(repeat.json.plan, 'pro');
  assert.equal(await Payment.countDocuments({ orderId }), 1);

  const order = await Order.findOne({ orderId }).lean();
  assert.equal(order.status, 'paid');
  assert.equal(String(order.userId), N.user.id);

  const liveOrderId = `qa_confirm_live_${runId}`;
  await Order.create({
    userId: N.user.id,
    orderId: liveOrderId,
    plan: 'pro',
    amount: 49900,
    currency: 'INR',
    status: 'created',
    mode: 'live',
  });
  trackOrder(liveOrderId);
  const livePaymentId = `pay_qa_${runId}_liveconfirm`;
  const modeMismatch = await request('POST', '/payments/confirm', {
    body: {
      orderId: liveOrderId,
      razorpay_order_id: liveOrderId,
      razorpay_payment_id: livePaymentId,
      razorpay_signature: razorpayService.signPaymentSignature(liveOrderId, livePaymentId),
    },
  });
  expectError(modeMismatch, 409, 'ORDER_MODE_MISMATCH', 'confirm order mode mismatch');
});

test('payments: public mock-confirm is mock-only and settles with a synthetic payment id', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const created = await request('POST', '/payments/create-order', { token: N.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'mock-confirm order create');
  const orderId = created.json.orderId;
  trackOrder(orderId);

  const saved = { mode: env.paymentsMode };
  try {
    env.paymentsMode = 'live';
    const live = await request('POST', '/payments/mock-confirm', { body: { orderId } });
    expectError(live, 404, 'NOT_FOUND', 'mock-confirm in live mode');
  } finally {
    env.paymentsMode = saved.mode;
  }

  const pay = await request('POST', '/payments/mock-confirm', { body: { orderId } });
  expectStatus(pay, 200, 'public mock-confirm');
  assert.equal(pay.json.status, 'paid');
  assert.equal(pay.json.plan, 'pro');

  const payment = await Payment.findOne({ orderId }).lean();
  assert.ok(payment, 'mock-confirm payment missing');
  assert.match(payment.paymentId, /^mockpay_[a-f0-9]{16,}$/);
  assert.equal(payment.source, 'checkout_mock_confirm');

  const repeat = await request('POST', '/payments/mock-confirm', { body: { orderId } });
  expectStatus(repeat, 200, 'repeat mock-confirm');
  assert.equal(repeat.json.status, 'paid');
  assert.equal(await Payment.countDocuments({ orderId }), 1);

  const missing = await request('POST', '/payments/mock-confirm', { body: {} });
  expectError(missing, 400, 'VALIDATION_ERROR', 'mock-confirm without order');
  const unknown = await request('POST', '/payments/mock-confirm', { body: { orderId: `missing_${runId}` } });
  expectError(unknown, 404, 'ORDER_NOT_FOUND', 'mock-confirm unknown order');
});

test('payments: webhook verifies HMAC, rejects mismatches and settles idempotently', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const order = await request('POST', '/payments/create-order', { token: N.token, body: { plan: 'pro' } });
  expectStatus(order, 200, 'webhook order create');
  const orderId = order.json.orderId;
  trackOrder(orderId);
  const paymentId = `pay_qa_${runId}_wh`;

  const bad = await webhook(webhookEvent(orderId, paymentId, N.user.id), '0'.repeat(64));
  expectError(bad, 400, 'INVALID_SIGNATURE', 'bad webhook signature');

  const foreign = await webhook(
    webhookEvent(orderId, `pay_qa_${runId}_foreign`, N.user.id, {
      entity: { notes: { product: 'other', userId: N.user.id, plan: 'pro' } },
    })
  );
  expectStatus(foreign, 200, 'foreign product webhook');
  assert.equal(foreign.json.ignored, true);

  const unknown = await webhook(webhookEvent(`missing_${runId}`, `pay_qa_${runId}_unknown`, N.user.id));
  expectStatus(unknown, 200, 'unknown order webhook');
  assert.equal(unknown.json.ignored, true);

  const amount = await webhook(
    webhookEvent(orderId, `pay_qa_${runId}_amount`, N.user.id, { entity: { amount: 100 } })
  );
  expectError(amount, 400, 'PAYMENT_MISMATCH', 'webhook amount tamper');

  const currency = await webhook(
    webhookEvent(orderId, `pay_qa_${runId}_currency`, N.user.id, { entity: { currency: 'USD' } })
  );
  expectError(currency, 400, 'PAYMENT_MISMATCH', 'webhook currency tamper');

  const userMismatch = await webhook(webhookEvent(orderId, `pay_qa_${runId}_user`, B.user.id));
  expectError(userMismatch, 400, 'PAYMENT_MISMATCH', 'webhook user mismatch');

  const event = webhookEvent(orderId, paymentId, N.user.id);
  const rawBody = JSON.stringify(event);
  const independentSignature = hmacHex(rawBody, env.razorpay.webhookSecret);
  assert.equal(independentSignature, hmacHex(rawBody, TEST_WEBHOOK_SECRET));
  const first = await webhook(event, independentSignature);
  expectStatus(first, 200, 'valid webhook first delivery');
  assert.equal(first.json.ok, true);
  assert.equal(first.json.applied, true);
  assert.equal(first.json.alreadyPaid, false);

  const second = await webhook(event, independentSignature);
  expectStatus(second, 200, 'valid webhook retry');
  assert.equal(second.json.alreadyPaid, true);
  assert.equal(await Payment.countDocuments({ paymentId }), 1);

  const me = await request('GET', '/auth/me', { token: N.token });
  expectStatus(me, 200, 'N after webhook');
  assert.equal(me.json.user.plan, 'pro');
  assert.equal(me.json.user.planSource, 'purchase');
  assert.equal(me.json.user.planExpiresAt, null);
});

function refundEvent(paymentId, orderId, overrides = {}) {
  return {
    event: 'payment.refunded',
    payload: {
      refund: {
        entity: {
          id: `rfnd_${runId}_${crypto.randomBytes(3).toString('hex')}`,
          payment_id: paymentId,
          ...(orderId ? { order_id: orderId } : {}),
          amount: 49900,
          currency: 'INR',
          status: 'processed',
          ...overrides,
        },
      },
    },
  };
}

test('payments: refund webhook resolves by payment id, revokes a sole purchase, and is idempotent', async () => {
  const Y = await devLogin('yara', 'QA Yara');
  const created = await request('POST', '/payments/create-order', { token: Y.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'refund order create');
  const orderId = created.json.orderId;
  trackOrder(orderId);

  const pay = await request('POST', '/payments/mock-pay', { token: Y.token, body: { orderId } });
  expectStatus(pay, 200, 'refund precondition mock-pay');
  const payment = await Payment.findOne({ orderId }).lean();
  assert.ok(payment, 'refund precondition payment missing');

  const event = refundEvent(payment.paymentId, null);
  const res = await webhook(event);
  expectStatus(res, 200, 'refund webhook');
  assert.equal(res.json.refunded, true);
  assert.equal(res.json.revoked, true, 'a refunded sole purchase must revoke Pro');
  const order = await Order.findOne({ orderId }).lean();
  const refundedPayment = await Payment.findOne({ orderId }).lean();
  assert.equal(order.status, 'refunded');
  assert.equal(refundedPayment.status, 'refunded');

  const me = await request('GET', '/auth/me', { token: Y.token });
  expectStatus(me, 200, 'Y after refund');
  assert.equal(me.json.user.plan, 'free');
  assert.equal(me.json.user.planSource, 'none');
  assert.equal(me.json.user.planLabel, 'Free');
  assert.equal(me.json.user.planExpiresAt, null);
  assert.equal(me.json.plan.lifetime, false);

  const duplicate = await webhook(event);
  expectStatus(duplicate, 200, 'duplicate refund webhook');
  assert.equal(duplicate.json.refunded, true);
  assert.equal(await Order.countDocuments({ orderId }), 1);
  assert.equal(await Payment.countDocuments({ orderId }), 1);
  const afterDuplicate = await User.findById(Y.user.id).lean();
  assert.equal(afterDuplicate.plan, 'free');
  assert.equal(afterDuplicate.planSource, 'none');

  const audit = await AuditLog.findOne({
    action: 'payment.refund.revoke',
    targetId: String(Y.user.id),
  }).lean();
  assert.ok(audit, 'refund revocation audit entry missing');
  assert.equal(audit.metadata.orderId, orderId);
});

test('payments: refund keeps Pro when another paid payment remains', async () => {
  const U = await devLogin('umar', 'QA Umar');
  const first = await request('POST', '/payments/create-order', { token: U.token, body: { plan: 'pro' } });
  expectStatus(first, 200, 'multi-payment first order');
  const firstOrderId = first.json.orderId;
  trackOrder(firstOrderId);
  const firstPay = await request('POST', '/payments/mock-pay', {
    token: U.token,
    body: { orderId: firstOrderId },
  });
  expectStatus(firstPay, 200, 'multi-payment first mock-pay');

  const second = await request('POST', '/payments/create-order', { token: U.token, body: { plan: 'pro' } });
  expectStatus(second, 200, 'multi-payment second order');
  const secondOrderId = second.json.orderId;
  trackOrder(secondOrderId);
  const secondPay = await request('POST', '/payments/mock-pay', {
    token: U.token,
    body: { orderId: secondOrderId },
  });
  expectStatus(secondPay, 200, 'multi-payment second mock-pay');

  const firstPayment = await Payment.findOne({ orderId: firstOrderId }).lean();
  const res = await webhook(refundEvent(firstPayment.paymentId, null));
  expectStatus(res, 200, 'multi-payment refund');
  assert.equal(res.json.revoked, false);
  const me = await request('GET', '/auth/me', { token: U.token });
  expectStatus(me, 200, 'U after partial refund');
  assert.equal(me.json.user.plan, 'pro');
  assert.equal(me.json.user.planSource, 'purchase');
  assert.equal((await Order.findOne({ orderId: firstOrderId }).lean()).status, 'refunded');
  assert.equal((await Order.findOne({ orderId: secondOrderId }).lean()).status, 'paid');
});

test('payments: refund leaves non-purchase referral/admin entitlements intact', async () => {
  const V = await devLogin('vera', 'QA Vera');
  const created = await request('POST', '/payments/create-order', { token: V.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'non-purchase refund order');
  const orderId = created.json.orderId;
  trackOrder(orderId);
  await request('POST', '/payments/mock-pay', { token: V.token, body: { orderId } });
  const payment = await Payment.findOne({ orderId }).lean();

  const grant = await adminRequest('PATCH', `/admin/users/${V.user.id}`, { body: { plan: 'pro' } });
  expectStatus(grant, 200, 'admin re-grant before refund');
  assert.equal(grant.json.user.planSource, 'admin');

  const res = await webhook(refundEvent(payment.paymentId, null));
  expectStatus(res, 200, 'non-purchase refund webhook');
  assert.equal(res.json.revoked, false);
  const me = await request('GET', '/auth/me', { token: V.token });
  expectStatus(me, 200, 'V after non-purchase refund');
  assert.equal(me.json.user.plan, 'pro');
  assert.equal(me.json.user.planSource, 'admin');
});

test('payments: out-of-order refund blocks a later capture from granting Pro', async () => {
  const W = await devLogin('walt', 'QA Walt');
  const created = await request('POST', '/payments/create-order', { token: W.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'out-of-order refund order');
  const orderId = created.json.orderId;
  trackOrder(orderId);
  const paymentId = `pay_qa_${runId}_refund_first`;

  const refund = await webhook(refundEvent(paymentId, orderId));
  expectStatus(refund, 200, 'refund before capture');
  assert.equal((await Order.findOne({ orderId }).lean()).status, 'refunded');
  assert.equal((await Payment.findOne({ orderId }).lean()).status, 'refunded');

  const captured = await webhook(webhookEvent(orderId, paymentId, W.user.id));
  expectStatus(captured, 200, 'capture after refund');
  assert.equal(captured.json.ignored, true);
  assert.equal(captured.json.reason, 'refunded');
  const me = await request('GET', '/auth/me', { token: W.token });
  expectStatus(me, 200, 'W after out-of-order refund');
  assert.equal(me.json.user.plan, 'free');
});

test('payments: mock-pay is 404 in live mode; payments can be disabled', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const saved = { mode: env.paymentsMode, keyId: env.razorpay.keyId, keySecret: env.razorpay.keySecret };
  try {
    env.paymentsMode = 'live';
    env.razorpay.keyId = '';
    env.razorpay.keySecret = '';
    const res = await request('POST', '/payments/mock-pay', { token: N.token, body: { orderId: 'anything' } });
    expectError(res, 404, 'NOT_FOUND', 'mock-pay in live mode');
  } finally {
    env.paymentsMode = saved.mode;
    env.razorpay.keyId = saved.keyId;
    env.razorpay.keySecret = saved.keySecret;
  }

  const off = await adminRequest('PATCH', '/admin/settings', { body: { paymentsEnabled: false } });
  expectStatus(off, 200, 'disable payments');
  const orderBlocked = await request('POST', '/payments/create-order', { token: N.token, body: { plan: 'pro' } });
  expectError(orderBlocked, 503, 'PAYMENTS_DISABLED', 'create-order while disabled');
  const payBlocked = await request('POST', '/payments/mock-pay', { token: N.token, body: { orderId: 'anything' } });
  expectError(payBlocked, 503, 'PAYMENTS_DISABLED', 'mock-pay while disabled');
  const on = await adminRequest('PATCH', '/admin/settings', { body: { paymentsEnabled: true } });
  expectStatus(on, 200, 're-enable payments');
});

test('payments: concurrent verification and mock-pay never double-grant', async () => {
  const Z = await devLogin('zoe', 'QA Zoe');
  const created = await request('POST', '/payments/create-order', { token: Z.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'concurrent order create');
  const orderId = created.json.orderId;
  trackOrder(orderId);
  const paymentId = `pay_qa_${runId}_concurrent`;
  const signature = razorpayService.signPaymentSignature(orderId, paymentId);
  const results = await Promise.all(
    Array.from({ length: 3 }, () =>
      request('POST', '/payments/verify', {
        token: Z.token,
        body: {
          orderId,
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
        },
        quiet: true,
      })
    )
  );
  assert.ok(results.every((row) => row.status === 200), `concurrent verify statuses: ${results.map((r) => r.status)}`);
  assert.equal(await Payment.countDocuments({ orderId }), 1);
  const order = await Order.findOne({ orderId }).lean();
  assert.equal(order.status, 'paid');

  const created2 = await request('POST', '/payments/create-order', { token: Z.token, body: { plan: 'pro' } });
  expectStatus(created2, 200, 'concurrent mock order create');
  const orderId2 = created2.json.orderId;
  trackOrder(orderId2);
  const pays = await Promise.all(
    Array.from({ length: 3 }, () =>
      request('POST', '/payments/mock-pay', { token: Z.token, body: { orderId: orderId2 }, quiet: true })
    )
  );
  assert.ok(
    pays.every((row) => row.status === 200 || row.status === 409),
    `concurrent mock-pay statuses: ${pays.map((r) => r.status)}`
  );
  assert.equal(await Payment.countDocuments({ orderId: orderId2 }), 1);
  const me = await request('GET', '/auth/me', { token: Z.token });
  expectStatus(me, 200, 'Z after concurrent payments');
  assert.equal(me.json.user.plan, 'pro');
});

test('bug reports: require auth, validate input, persist and appear in the admin list', async () => {
  const description = `QA bug ${runId}: saved fields disappear after the extension restarts.`;
  const unauth = await request('POST', '/bug-reports', { body: { description } });
  expectError(unauth, 401, 'AUTH_REQUIRED', 'unauth bug report');

  const short = await request('POST', '/bug-reports', { token: A.token, body: { description: 'too short' } });
  expectError(short, 400, 'VALIDATION_ERROR', 'short bug report');

  const long = await request('POST', '/bug-reports', { token: A.token, body: { description: 'x'.repeat(4001) } });
  expectError(long, 400, 'VALIDATION_ERROR', 'long bug report');

  const badSource = await request('POST', '/bug-reports', {
    token: A.token,
    body: { description, source: 'desktop' },
  });
  expectError(badSource, 400, 'VALIDATION_ERROR', 'invalid bug report source');

  const longVersion = await request('POST', '/bug-reports', {
    token: A.token,
    body: { description, appVersion: 'v'.repeat(41) },
  });
  expectError(longVersion, 400, 'VALIDATION_ERROR', 'long app version');

  const created = await request('POST', '/bug-reports', {
    token: A.token,
    body: {
      description,
      appVersion: '1.4.0',
      platform: 'Chrome 140 / Windows 11',
      source: 'extension',
    },
  });
  expectStatus(created, 200, 'bug report create');
  assert.equal(created.json.ok, true);
  assert.match(created.json.id, /^[a-f0-9]{24}$/);
  state.bugReports.add(String(created.json.id));
  assertNoStack(created, 'bug report create');

  const stored = await BugReport.findById(created.json.id).lean();
  assert.ok(stored, 'bug report row missing');
  assert.equal(String(stored.userId), A.user.id);
  assert.equal(stored.description, description);
  assert.equal(stored.appVersion, '1.4.0');
  assert.equal(stored.platform, 'Chrome 140 / Windows 11');
  assert.equal(stored.source, 'extension');
  assert.equal(stored.status, 'open');
  assert.equal(stored.adminNote, '');

  const hostile = await request('POST', '/bug-reports', {
    token: A.token,
    body: {
      description: `QA hostile metadata ${runId}: the page rendered an unexpected element.`,
      appVersion: '1.4.0<b>\u0000',
      platform: 'Chrome <script>alert(1)</script> 140\u0001 / Windows',
      source: 'extension',
    },
  });
  expectStatus(hostile, 200, 'sanitized bug metadata');
  state.bugReports.add(String(hostile.json.id));
  const hostileStored = await BugReport.findById(hostile.json.id).lean();
  assert.equal(hostileStored.appVersion, '1.4.0b');
  assert.equal(hostileStored.platform, 'Chrome scriptalert(1)/script 140 / Windows');
  assert.ok(!/[<>]/.test(hostileStored.appVersion), 'appVersion retained angle brackets');
  assert.ok(!/[<>]/.test(hostileStored.platform), 'platform retained angle brackets');
  assert.ok(!/[\u0000-\u001F\u007F-\u009F]/.test(hostileStored.platform), 'platform retained control characters');
  assert.equal(bugReportController._test.sanitizeMetadataText('a\u0000<b>c'), 'abc');

  const missingAdmin = await request('GET', '/admin/bug-reports');
  expectError(missingAdmin, 401, 'ADMIN_AUTH_REQUIRED', 'bug report admin list without key');

  const list = await adminRequest('GET', '/admin/bug-reports?status=open&page=1&limit=10');
  expectStatus(list, 200, 'admin bug report list');
  assert.ok(Array.isArray(list.json.reports));
  assert.ok(list.json.reports.some((row) => row.id === created.json.id));
  assert.equal(list.json.page, 1);
  assert.equal(list.json.limit, 10);
  assert.ok(list.json.total >= 1);
  assert.ok(list.json.pages >= 1);
  const row = list.json.reports.find((entry) => entry.id === created.json.id);
  assert.equal(row.source, 'extension');
  assert.equal(row.status, 'open');
  assert.ok(!('adminKey' in row), 'admin list leaked a key field');
  assertNoStack(list, 'admin bug report list');

  const badStatus = await adminRequest('GET', '/admin/bug-reports?status=unknown');
  expectError(badStatus, 400, 'VALIDATION_ERROR', 'invalid bug report status filter');
});

test('admin: missing and wrong keys return 401 JSON and never echo the key', async () => {
  const missing = await request('GET', '/admin/health');
  expectError(missing, 401, 'ADMIN_AUTH_REQUIRED', 'missing admin key');
  assertNoStack(missing, 'missing admin key');

  const wrong = await request('GET', '/admin/health', { adminKey: 'wrong-admin-key-0123456789abcdef' });
  expectError(wrong, 401, 'INVALID_ADMIN_KEY', 'wrong admin key');
  assertNoStack(wrong, 'wrong admin key');
  assert.ok(!wrong.text.includes('wrong-admin-key'), 'wrong key echoed');

  const queryKey = await request('GET', `/admin/health?x-admin-key=${encodeURIComponent(env.adminApiKey)}`);
  expectError(queryKey, 401, 'ADMIN_AUTH_REQUIRED', 'key in query string');
  assert.ok(!queryKey.text.includes(env.adminApiKey), 'admin key echoed from query');

  const health = await adminRequest('GET', '/admin/health');
  expectStatus(health, 200, 'admin health');
  assert.equal(health.json.ok, true);
});

test('admin: stats reflect users, orders, revenue and 30-day series', async () => {
  const res = await adminRequest('GET', '/admin/stats');
  expectStatus(res, 200, 'admin stats');
  assert.ok(res.json.users.total >= 5, 'user total');
  assert.ok(res.json.users.pro >= 3, 'pro total');
  assert.ok(res.json.users.free >= 1, 'free total');
  assert.ok(res.json.users.banned >= 0);
  assert.ok(res.json.users.suspended >= 0);
  assert.ok(res.json.users.warned >= 0);
  assert.ok(res.json.revenuePaise >= 49900, 'revenue missing');
  assert.ok(res.json.orders.total >= 1);
  assert.ok(res.json.orders.paid >= 1);
  assert.ok(Array.isArray(res.json.signupsByDay) && res.json.signupsByDay.length === 30);
  assert.ok(Array.isArray(res.json.revenueByDay) && res.json.revenueByDay.length === 30);
  assert.ok(Array.isArray(res.json.recentUsers) && res.json.recentUsers.length >= 1);
  assert.ok(Array.isArray(res.json.recentPayments) && res.json.recentPayments.length >= 1);
  assertNoStack(res, 'admin stats');
});

test('admin: user list supports search, filters, pagination and caps limits', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const search = await adminRequest('GET', `/admin/users?search=${encodeURIComponent(N.email)}&page=1&limit=10`);
  expectStatus(search, 200, 'admin user search');
  assert.ok(search.json.users.some((user) => user.email === N.email));
  assert.ok(search.json.total >= 1);

  const pro = await adminRequest('GET', '/admin/users?plan=pro&limit=100');
  expectStatus(pro, 200, 'admin plan filter');
  assert.ok(pro.json.users.length >= 1);
  assert.ok(pro.json.users.every((user) => user.plan === 'pro'));

  const active = await adminRequest('GET', '/admin/users?status=active&limit=5');
  expectStatus(active, 200, 'admin status filter');
  assert.ok(active.json.users.every((user) => user.status === 'active'));

  const paged = await adminRequest('GET', '/admin/users?page=1&limit=2');
  expectStatus(paged, 200, 'admin pagination');
  assert.equal(paged.json.limit, 2);
  assert.ok(paged.json.users.length <= 2);
  const capped = await adminRequest('GET', '/admin/users?limit=1000');
  expectStatus(capped, 200, 'admin limit cap');
  assert.equal(capped.json.limit, 100);
});

test('pagination caps page and offset instead of accepting unbounded skips', async () => {
  assert.equal(MAX_PAGE, 10000);
  const capped = parsePagination({ page: '999999999', limit: '25' });
  assert.equal(capped.page, MAX_PAGE);
  assert.equal(capped.limit, 25);
  assert.equal(capped.skip, (MAX_PAGE - 1) * 25);
  assert.equal(parsePagination({ page: '-7', limit: '0' }).page, 1);
  assert.equal(parsePagination({ page: 'not-a-number' }).page, 1);

  const res = await adminRequest('GET', '/admin/users?page=999999999&limit=10');
  expectStatus(res, 200, 'huge page request');
  assert.equal(res.json.page, MAX_PAGE);
  assert.equal(res.json.skip, undefined);
  assert.ok(Array.isArray(res.json.users));
});

test('admin: user detail exposes note and recent payments/orders; updates are audited', async () => {
  const N = await loginExisting(uniqueEmailFor('nora'));
  const before = await adminRequest('GET', `/admin/users/${N.user.id}`);
  expectStatus(before, 200, 'admin user detail');
  assert.equal(before.json.user.id, N.user.id);
  assert.ok(Array.isArray(before.json.recentPayments));
  assert.ok(Array.isArray(before.json.recentOrders));

  const note = await adminRequest('PATCH', `/admin/users/${N.user.id}`, {
    body: { note: 'QA reviewed account' },
  });
  expectStatus(note, 200, 'admin note update');
  const after = await adminRequest('GET', `/admin/users/${N.user.id}`);
  expectStatus(after, 200, 'admin user detail after note');
  assert.equal(after.json.adminNote, 'QA reviewed account');

  const planUpdate = await adminRequest('PATCH', `/admin/users/${B.user.id}`, {
    body: { plan: 'pro', note: 'QA temporary grant' },
  });
  expectStatus(planUpdate, 200, 'admin plan update');
  assert.equal(planUpdate.json.user.plan, 'pro');
  assert.equal(planUpdate.json.user.planSource, 'admin');
  const BPro = await request('GET', '/auth/me', { token: B.token });
  expectStatus(BPro, 200, 'B sees admin grant');
  assert.equal(BPro.json.user.plan, 'pro');

  const restore = await adminRequest('PATCH', `/admin/users/${B.user.id}`, {
    body: { plan: 'free', status: 'active', note: 'QA restored' },
  });
  expectStatus(restore, 200, 'admin restore B');
  assert.equal(restore.json.user.plan, 'free');

  const audit = await adminRequest('GET', '/admin/audit?action=user.update&targetType=user');
  expectStatus(audit, 200, 'admin user update audit');
  assert.ok(audit.json.audit.some((row) => String(row.targetId) === B.user.id));
  assertNoStack(audit, 'admin audit');

  const badEnum = await adminRequest('PATCH', `/admin/users/${B.user.id}`, { body: { plan: 'gold' } });
  expectError(badEnum, 400, 'VALIDATION_ERROR', 'invalid admin plan');
  const badStatus = await adminRequest('PATCH', `/admin/users/${B.user.id}`, { body: { status: 'deleted' } });
  expectError(badStatus, 400, 'VALIDATION_ERROR', 'invalid admin status');
  const longNote = await adminRequest('PATCH', `/admin/users/${B.user.id}`, { body: { note: 'x'.repeat(1001) } });
  expectError(longNote, 400, 'VALIDATION_ERROR', 'long admin note');
  const invalidId = await adminRequest('GET', '/admin/users/not-an-object-id');
  expectError(invalidId, 400, 'VALIDATION_ERROR', 'invalid object id');
  const missingId = await adminRequest('GET', '/admin/users/000000000000000000000000');
  expectError(missingId, 404, 'USER_NOT_FOUND', 'missing user id');
});

test('admin: deleting a user removes their code, keeps financial rows and updates referral counts', async () => {
  const X = await devLogin('xena', 'QA Xena');
  const apply = await request('POST', '/referral/apply', { token: X.token, body: { code: A.user.referralCode } });
  expectStatus(apply, 200, 'X applies A code');
  const ACount = await request('GET', '/referral/me', { token: A.token });
  expectStatus(ACount, 200, 'A count before X deletion');
  const countBefore = ACount.json.signups;

  const created = await request('POST', '/payments/create-order', { token: X.token, body: { plan: 'pro' } });
  expectStatus(created, 200, 'X order create');
  const orderId = created.json.orderId;
  trackOrder(orderId);
  const paid = await request('POST', '/payments/mock-pay', { token: X.token, body: { orderId } });
  expectStatus(paid, 200, 'X mock-pay');
  const payment = await Payment.findOne({ orderId }).lean();
  assert.ok(payment, 'X payment missing');

  const del = await adminRequest('DELETE', `/admin/users/${X.user.id}`);
  expectStatus(del, 200, 'delete X');
  assert.ok(del.json.auditId);
  const gone = await adminRequest('GET', `/admin/users/${X.user.id}`);
  expectError(gone, 404, 'USER_NOT_FOUND', 'X detail after delete');

  const retained = await Payment.findOne({ orderId }).lean();
  assert.ok(retained, 'financial payment row must be retained');
  assert.equal(String(retained.userId), X.user.id);
  const adminPayments = await adminRequest('GET', '/admin/payments?limit=100');
  expectStatus(adminPayments, 200, 'admin payments after delete');
  assert.ok(adminPayments.json.payments.some((row) => row.orderId === orderId));

  const codeCheck = await request('POST', '/referral/validate', { body: { code: X.user.referralCode } });
  expectStatus(codeCheck, 200, 'X personal code after delete');
  assert.equal(codeCheck.json.valid, false);

  const AAfter = await request('GET', '/referral/me', { token: A.token });
  expectStatus(AAfter, 200, 'A count after X deletion');
  assert.equal(AAfter.json.signups, countBefore - 1);

  const audit = await adminRequest('GET', '/admin/audit?action=user.delete');
  expectStatus(audit, 200, 'delete audit');
  assert.ok(audit.json.audit.some((row) => String(row.targetId) === X.user.id));

  state.users.delete(String(X.user.id));
});

test('admin: referral create/update/delete are validated and audited', async () => {
  const created = await adminRequest('POST', '/admin/referrals', {
    body: { code: `qa-ref-${runId}`.slice(0, 40), maxUses: 3, note: `qa:${runId}:admin-ref` },
  });
  expectStatus(created, 200, 'admin referral create');
  const referral = created.json.referral;
  state.referrals.add(String(referral.id));
  assert.equal(referral.code, `qa-ref-${runId}`.toUpperCase().slice(0, 40));
  assert.equal(referral.maxUses, 3);

  const invalidMax = await adminRequest('POST', '/admin/referrals', { body: { maxUses: 0 } });
  expectError(invalidMax, 400, 'VALIDATION_ERROR', 'invalid maxUses');
  const invalidGrant = await adminRequest('POST', '/admin/referrals', { body: { planGrant: 'free' } });
  expectError(invalidGrant, 400, 'VALIDATION_ERROR', 'invalid planGrant');
  const duplicate = await adminRequest('POST', '/admin/referrals', { body: { code: referral.code } });
  expectError(duplicate, 409, 'REFERRAL_CODE_EXISTS', 'duplicate referral code');

  const update = await adminRequest('PATCH', `/admin/referrals/${referral.id}`, {
    body: { active: false, maxUses: 2, note: 'QA updated', expiresAt: null },
  });
  expectStatus(update, 200, 'admin referral update');
  assert.equal(update.json.referral.active, false);
  assert.equal(update.json.referral.maxUses, 2);

  const list = await adminRequest('GET', '/admin/referrals?type=invite&limit=100');
  expectStatus(list, 200, 'admin referral list');
  assert.ok(list.json.referrals.some((row) => row.id === referral.id));

  const audit = await adminRequest('GET', '/admin/audit?action=referral.update');
  expectStatus(audit, 200, 'referral update audit');
  assert.ok(audit.json.audit.some((row) => String(row.targetId) === referral.id));

  const del = await adminRequest('DELETE', `/admin/referrals/${referral.id}`);
  expectStatus(del, 200, 'admin referral delete');
  assert.ok(del.json.auditId);
  state.referrals.delete(String(referral.id));
  const missing = await adminRequest('PATCH', '/admin/referrals/000000000000000000000000', {
    body: { active: false },
  });
  expectError(missing, 404, 'REFERRAL_NOT_FOUND', 'missing referral');
});

test('admin: settings validate, persist and audit', async () => {
  const before = await adminRequest('GET', '/admin/settings');
  expectStatus(before, 200, 'admin settings read');
  assert.equal(typeof before.json.settings.signupsEnabled, 'boolean');

  const update = await adminRequest('PATCH', '/admin/settings', {
    body: {
      supportEmail: 'support@infotray.test',
      maintenanceMessage: 'QA maintenance',
      announcement: { active: true, title: 'QA', body: 'QA announcement' },
    },
  });
  expectStatus(update, 200, 'admin settings update');
  assert.equal(update.json.settings.supportEmail, 'support@infotray.test');
  assert.equal(update.json.settings.announcement.active, true);
  assert.equal(update.json.settings.announcement.title, 'QA');

  const badEmail = await adminRequest('PATCH', '/admin/settings', { body: { supportEmail: 'not-an-email' } });
  expectError(badEmail, 400, 'VALIDATION_ERROR', 'invalid support email');
  const badBool = await adminRequest('PATCH', '/admin/settings', { body: { signupsEnabled: 'false' } });
  expectError(badBool, 400, 'VALIDATION_ERROR', 'invalid settings boolean');
  const empty = await adminRequest('PATCH', '/admin/settings', { body: {} });
  expectError(empty, 400, 'VALIDATION_ERROR', 'empty settings update');

  const audit = await adminRequest('GET', '/admin/audit?action=settings.update');
  expectStatus(audit, 200, 'settings audit');
  assert.ok(audit.json.audit.length >= 1);

  const restore = await adminRequest('PATCH', '/admin/settings', {
    body: {
      supportEmail: '',
      maintenanceMessage: '',
      announcement: { active: false, title: '', body: '' },
      signupsEnabled: true,
      paymentsEnabled: true,
      referralsEnabled: true,
    },
  });
  expectStatus(restore, 200, 'restore settings');
});

test('admin: audit list paginates and filters', async () => {
  const page = await adminRequest('GET', '/admin/audit?limit=2&page=1');
  expectStatus(page, 200, 'admin audit page');
  assert.equal(page.json.limit, 2);
  assert.ok(page.json.audit.length <= 2);
  assert.ok(page.json.total >= 1);
  const byTarget = await adminRequest('GET', '/admin/audit?targetType=referral');
  expectStatus(byTarget, 200, 'admin audit target filter');
  assert.ok(byTarget.json.audit.every((row) => row.targetType === 'referral'));
  const byAction = await adminRequest('GET', '/admin/audit?action=user.delete');
  expectStatus(byAction, 200, 'admin audit action filter');
  assert.ok(byAction.json.audit.every((row) => row.action === 'user.delete'));
});

test('security: malformed JSON, oversized bodies and wrong content types fail safely', async () => {
  const malformed = await request('POST', '/dev/login', { rawBody: '{"email":' });
  expectError(malformed, 400, 'INVALID_JSON', 'malformed JSON');
  assertNoStack(malformed, 'malformed JSON');

  const oversizedBody = JSON.stringify({ email: `${'a'.repeat(1024 * 1024 + 128)}@infotray.test` });
  const oversized = await request('POST', '/dev/login', { rawBody: oversizedBody, timeoutMs: 30000 });
  expectError(oversized, 413, 'PAYLOAD_TOO_LARGE', 'oversized JSON');

  const wrongType = await request('POST', '/dev/login', {
    rawBody: JSON.stringify({ email: A.email }),
    contentType: 'text/plain',
  });
  expectError(wrongType, 400, 'VALIDATION_ERROR', 'wrong content type');
});

test('security: Mongo operator injection in body and query does not bypass filters', async () => {
  const emailOperator = await request('POST', '/dev/login', { body: { email: { $ne: null } } });
  expectError(emailOperator, 400, 'VALIDATION_ERROR', 'email $ne injection');

  const emailRegex = await request('POST', '/dev/login', { body: { email: { $regex: '^qa' } } });
  expectError(emailRegex, 400, 'VALIDATION_ERROR', 'email $regex injection');

  const codeOperator = await request('POST', '/referral/validate', { body: { code: { $gt: '' } } });
  expectError(codeOperator, 400, 'VALIDATION_ERROR', 'referral $gt injection');

  const profileOperator = await request('PATCH', '/profile', {
    token: A.token,
    body: { name: { $gt: '' } },
  });
  expectError(profileOperator, 400, 'VALIDATION_ERROR', 'profile $gt injection');

  const adminOperator = await adminRequest('PATCH', `/admin/users/${B.user.id}`, {
    body: { $set: { plan: 'pro' } },
  });
  expectError(adminOperator, 400, 'VALIDATION_ERROR', 'admin $set injection');

  const searchLiteral = await adminRequest('GET', `/admin/users?search=${encodeURIComponent('{"$ne":null}')}`);
  expectStatus(searchLiteral, 200, 'literal operator search');
  assert.equal(searchLiteral.json.total, 0, 'operator string must be treated as a literal search');

  const bracketSearch = await adminRequest('GET', '/admin/users?search[$ne]=x');
  assert.ok([200, 400].includes(bracketSearch.status), `bracket search status: ${bracketSearch.status}`);
  if (bracketSearch.status === 200) {
    assert.ok(Array.isArray(bracketSearch.json.users));
    assert.ok(bracketSearch.json.users.every((user) => typeof user.email === 'string'));
  }

  const bracketStatus = await adminRequest('GET', '/admin/users?status[$ne]=banned');
  assert.ok([200, 400].includes(bracketStatus.status), `bracket status: ${bracketStatus.status}`);

  const redosStart = Date.now();
  const redos = await adminRequest('GET', `/admin/users?search=${encodeURIComponent('(a+)+$')}`);
  expectStatus(redos, 200, 'ReDoS-style search');
  assert.ok(Date.now() - redosStart < 3000, 'escaped search regex must not backtrack');
});

test('security: prototype pollution payloads are stripped', async () => {
  const payload =
    '{"name":"Pollution Safe","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}}}';
  const res = await request('PATCH', '/profile', {
    token: A.token,
    rawBody: payload,
  });
  expectStatus(res, 200, 'prototype pollution body');
  assert.equal(res.json.user.name, 'Pollution Safe');
  assert.equal({}.polluted, undefined, 'Object.prototype was polluted');
  assert.equal({}.polluted2, undefined, 'Object.prototype constructor path was polluted');
  const health = await request('GET', '/health');
  expectStatus(health, 200, 'health after pollution attempt');
});

test('security: path traversal and malformed object ids do not expose files', async () => {
  const encodedTraversal = await request('GET', '/api/payments/order/%2e%2e%2f%2e%2e%2fpackage.json');
  assert.ok([400, 404].includes(encodedTraversal.status), `traversal status ${encodedTraversal.status}`);
  assert.ok(!encodedTraversal.text.includes('"infotray-server"'), 'traversal exposed package.json');
  assert.ok(!encodedTraversal.text.includes('"dependencies"'), 'traversal exposed package metadata');

  const apiTraversal = await request('GET', '/api/%2e%2e/package.json');
  assert.equal(apiTraversal.status, 404);
  assert.ok(!apiTraversal.text.includes('"infotray-server"'));

  const rootPackage = await request('GET', '/package.json');
  expectError(rootPackage, 404, 'NOT_FOUND', 'root package.json');

  const dollarId = await adminRequest('GET', '/admin/users/%24ne');
  expectError(dollarId, 400, 'VALIDATION_ERROR', 'operator-looking object id');
});

test('security: error handler hides stacks and sanitizes logs and messages', async () => {
  const logs = [];
  const originalError = console.error;
  console.error = (...args) => {
    logs.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
  try {
    let captured = {};
    const res = {
      headersSent: false,
      status(code) {
        captured.status = code;
        return res;
      },
      json(body) {
        captured.body = body;
        return res;
      },
    };
    errorHandler(
      new Error('boom mongodb://user:pass@db.example/infotray token=abc123 user@example.com'),
      { method: 'GET', originalUrl: '/api/x' },
      res,
      () => {}
    );
    assert.equal(captured.status, 500);
    assert.equal(captured.body.error.code, 'INTERNAL_ERROR');
    assert.equal(captured.body.error.message, 'Internal server error');
    assert.ok(!JSON.stringify(captured.body).includes('stack'));
    assert.ok(!JSON.stringify(captured.body).includes('mongodb'));
    const log = logs.join('\n');
    assert.match(log, /\[redacted-uri\]/);
    assert.ok(!log.includes('user:pass'));
    assert.ok(!log.includes('user@example.com'));
    assert.ok(!log.includes('token=abc123'));

    captured = {};
    errorHandler(
      new ApiError('VALIDATION_ERROR', 'bad token=supersecret user@example.com', 400),
      { method: 'PATCH', originalUrl: '/api/profile' },
      res,
      () => {}
    );
    assert.equal(captured.status, 400);
    assert.equal(captured.body.error.code, 'VALIDATION_ERROR');
    assert.ok(!captured.body.error.message.includes('user@example.com'));
    assert.ok(!captured.body.error.message.includes('supersecret'));
  } finally {
    console.error = originalError;
  }

  const sanitized = sanitizeErrorForLog(
    'Authorization: Bearer abc.def.ghi password=hunter2 https://user:pass@example.com/?token=secret&email=a@b.co'
  );
  assert.ok(!sanitized.includes('abc.def.ghi'));
  assert.ok(!sanitized.includes('hunter2'));
  assert.ok(!sanitized.includes('a@b.co'));
});

test('security: auth and referral rate limits return 429 in production', async () => {
  const probe = await runProbe(['rate-limits'], {
    NODE_ENV: 'production',
    ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS: 'true',
  });
  assert.equal(probe.code, 0, probe.stderr);
  assert.ok(probe.json, 'rate-limit probe produced no JSON');
  assert.equal(probe.json.auth.length, 31);
  assert.equal(probe.json.authFirst429, 30, `auth statuses: ${probe.json.auth.join(',')}`);
  assert.equal(probe.json.auth429Count, 1);
  assert.equal(probe.json.referral.length, 41);
  assert.equal(probe.json.referralFirst429, 40, `referral statuses: ${probe.json.referral.join(',')}`);
  assert.equal(probe.json.referral429Count, 1);
});

test('security: no hardcoded secrets, eval/exec, dynamic requires or tracked .env', async () => {
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gitignore, /^\s*\.env\s*$/m, '.gitignore must ignore .env');

  const ignored = new Set(['node_modules', '.git', '.env', 'package-lock.json']);
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ignored.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  walk(ROOT);

  const testsDir = `${path.join(ROOT, 'tests')}${path.sep}`;
  const text = files
    .filter((file) => !file.startsWith(testsDir))
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n');
  assert.doesNotMatch(text, /rzp_(?:live|test)_[A-Za-z0-9]{16,}/, 'hardcoded Razorpay key');
  assert.doesNotMatch(text, /AIza[0-9A-Za-z_-]{30,}/, 'hardcoded Google key');
  assert.doesNotMatch(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key material');
  assert.doesNotMatch(text, /mongodb(?:\+srv)?:\/\/[^<\s"'`]+:[^<\s"'`]+@/, 'MongoDB credentials in a file');

  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.match(envExample, /replace-with-a-long-random-secret/);
  assert.match(envExample, /replace-with-a-long-random-admin-key/);
  assert.doesNotMatch(envExample, /rzp_live_/);

  const runtimeFiles = files.filter(
    (file) => file === path.join(ROOT, 'app.js') || file.startsWith(`${path.join(ROOT, 'src')}${path.sep}`)
  );
  const runtime = runtimeFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(runtime, /\beval\s*\(/, 'eval in runtime code');
  assert.doesNotMatch(runtime, /new\s+Function\s*\(/, 'new Function in runtime code');
  assert.doesNotMatch(runtime, /child_process/, 'child_process in runtime code');
  assert.doesNotMatch(runtime, /\bexec(?:Sync)?\s*\(/, 'exec in runtime code');
  assert.doesNotMatch(runtime, /require\s*\(\s*[^'"]/, 'dynamic require in runtime code');
});





