const path = require('path');
const dotenv = require('dotenv');

dotenv.config({
  path: path.resolve(__dirname, '../../.env'),
  quiet: true,
});

const nodeEnv = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
const isProduction = nodeEnv === 'production';

function parseInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBool(value) {
  return String(value || '').trim().toLowerCase() === 'true';
}

function parseBoolDefault(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return parseBool(value);
}

function parseOrigins(value) {
  return String(value || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function parseDatabaseName(uri, fallback = 'infotray') {
  const match = String(uri || '').match(/^mongodb(?:\+srv)?:\/\/[^/]*\/([^?/]+)/i);
  if (!match) return fallback;
  try {
    const name = decodeURIComponent(match[1]).trim();
    return name || fallback;
  } catch (error) {
    return fallback;
  }
}

function normalizeBaseUrl(value, fallback) {
  const raw = String(value || fallback || '').trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('bad protocol');
    return raw;
  } catch (error) {
    throw new Error('WEBSITE_URL must be an absolute http(s) URL');
  }
}

function normalizeExactRedirectUri(value, field) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.length > 1000) throw new Error(`${field} is too long`);
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new Error(`${field} must be an absolute http(s) URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${field} must be an absolute http(s) URL`);
  }
  return raw;
}

const DEFAULT_EXTENSION_ORIGIN_ID = 'plhfdejgildalnehgcmpiaoajooedgpc';
const DEFAULT_GOOGLE_EXTENSION_REDIRECT_URI =
  'https://plhfdejgildalnehgcmpiaoajooedgpc.chromiumapp.org/';

const jwtSecret = String(process.env.JWT_SECRET || '').trim();
const adminApiKey = String(process.env.ADMIN_API_KEY || '').trim();
const mongoUri = String(process.env.MONGODB_URI || '').trim();
const websiteUrl = normalizeBaseUrl(process.env.WEBSITE_URL, 'https://infotray.aiplex.app');
const allowedOrigins = parseOrigins(process.env.ALLOWED_ORIGINS);
const allowExtensionOrigins = parseBoolDefault(process.env.ALLOW_EXTENSION_ORIGINS, true);
const extensionOriginId = String(process.env.EXTENSION_ORIGIN_ID || DEFAULT_EXTENSION_ORIGIN_ID)
  .trim()
  .toLowerCase();
if (!/^[a-p]{32}$/.test(extensionOriginId)) {
  throw new Error('EXTENSION_ORIGIN_ID must be a 32-character Chrome extension id (letters a-p).');
}
const extensionOrigin = `chrome-extension://${extensionOriginId}`;
const allowInsecureProductionMockPayments = parseBoolDefault(
  process.env.ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS,
  false
);

if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET is required and must be at least 32 characters.');
}
if (adminApiKey.length < 24) {
  throw new Error('ADMIN_API_KEY is required and must be at least 24 characters.');
}
if (isProduction && !mongoUri) {
  throw new Error('MONGODB_URI is required in production.');
}
if (isProduction && allowedOrigins.length === 0) {
  throw new Error('ALLOWED_ORIGINS must list at least one explicit website origin in production.');
}
if (allowedOrigins.some((origin) => origin === '*' || origin.includes('*'))) {
  throw new Error('ALLOWED_ORIGINS must contain exact origins. Wildcards are not allowed.');
}

const razorpayKeyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
const razorpayKeySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
const razorpayWebhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();

function resolvePaymentsMode() {
  const explicit = String(process.env.PAYMENTS_MODE || '').trim().toLowerCase();
  if (!explicit) return razorpayKeyId && razorpayKeySecret ? 'live' : 'mock';
  if (explicit !== 'mock' && explicit !== 'live') {
    throw new Error('PAYMENTS_MODE must be "mock" or "live" when set.');
  }
  return explicit;
}

const paymentsMode = resolvePaymentsMode();
if (Boolean(razorpayKeyId) !== Boolean(razorpayKeySecret)) {
  throw new Error('RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set together.');
}
if (paymentsMode === 'live' && (!razorpayKeyId || !razorpayKeySecret)) {
  throw new Error('PAYMENTS_MODE=live requires RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.');
}
if (paymentsMode === 'live' && !razorpayWebhookSecret) {
  throw new Error('PAYMENTS_MODE=live requires RAZORPAY_WEBHOOK_SECRET.');
}
if (isProduction && paymentsMode === 'live' && /^rzp_test_/i.test(razorpayKeyId)) {
  throw new Error('Production live mode does not accept Razorpay test keys (rzp_test_...).');
}
if (!isProduction && paymentsMode === 'live' && /^rzp_live_/i.test(razorpayKeyId)) {
  // Non-fatal: useful local live-key testing is allowed, but the owner must be
  // deliberate about it. Secrets never appear in this message.
  console.warn('[config] Live Razorpay keys are configured outside production.');
}
if (isProduction && paymentsMode !== 'live' && !allowInsecureProductionMockPayments) {
  throw new Error(
    'PAYMENTS_MODE must be "live" in production. Refusing to start with mock payments; ' +
      'set PAYMENTS_MODE=live with Razorpay live keys, or set ' +
      'ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS=true only for an isolated staging deployment.'
  );
}
if (isProduction && paymentsMode === 'mock' && allowInsecureProductionMockPayments) {
  console.warn(
    '[config] Payments are running in MOCK mode in production because ' +
      'ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS is enabled. POST /api/payments/mock-pay ' +
      'will activate Pro for testers. Disable this override for any real deployment.'
  );
}

const jwtExpiresDays = Math.min(
  Math.max(parseInteger(process.env.JWT_EXPIRES_DAYS, 30), 1),
  90
);

const proPriceInr = parseInteger(process.env.PRO_PRICE_INR, 499);
if (proPriceInr < 1 || proPriceInr > 1000000) {
  throw new Error('PRO_PRICE_INR must be an integer between 1 and 1000000.');
}

const devAuthEnabled = !isProduction && parseBool(process.env.DEV_AUTH_ENABLED);

const port = parseInteger(process.env.PORT, 3000);
if (port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const googleExtensionRedirectUri = normalizeExactRedirectUri(
  process.env.GOOGLE_EXTENSION_REDIRECT_URI || DEFAULT_GOOGLE_EXTENSION_REDIRECT_URI,
  'GOOGLE_EXTENSION_REDIRECT_URI'
);
const googleWebsiteRedirectUri = normalizeExactRedirectUri(
  process.env.GOOGLE_REDIRECT_URI,
  'GOOGLE_REDIRECT_URI'
);
const googleAllowedRedirectUris = [...new Set(
  [googleExtensionRedirectUri, googleWebsiteRedirectUri].filter(Boolean)
)];

function isGoogleRedirectAllowed(redirectUri) {
  if (typeof redirectUri !== 'string') return false;
  const value = redirectUri.trim();
  if (!value || value.length > 1000) return false;
  let parsed;
  try {
    parsed = new URL(value);
  } catch (error) {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (!googleAllowedRedirectUris.includes(value)) return false;
  if (isProduction) {
    const host = parsed.hostname.toLowerCase();
    const insecureHost =
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '127.0.0.1' ||
      host.startsWith('127.') ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host === '::1';
    if (parsed.protocol !== 'https:' || insecureHost) return false;
  }
  return true;
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  if (allowExtensionOrigins && typeof origin === 'string' && origin.toLowerCase() === extensionOrigin) {
    return true;
  }
  if (!isProduction && /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(origin)) {
    return true;
  }
  return false;
}

const env = {
  nodeEnv,
  isProduction,
  port,
  mongoUri,
  dbName: parseDatabaseName(mongoUri),
  jwtSecret,
  jwtExpiresDays,
  adminApiKey,
  google: {
    clientId: String(process.env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: String(process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    redirectUri: googleWebsiteRedirectUri,
    extensionRedirectUri: googleExtensionRedirectUri,
    allowedRedirectUris: googleAllowedRedirectUris.slice(),
  },
  razorpay: {
    keyId: razorpayKeyId,
    keySecret: razorpayKeySecret,
    webhookSecret: razorpayWebhookSecret,
  },
  paymentsMode,
  proPriceInr,
  websiteUrl,
  allowedOrigins,
  allowExtensionOrigins,
  extensionOriginId,
  extensionOrigin,
  allowInsecureProductionMockPayments,
  devAuthEnabled,
  devAuthConfigured: parseBool(process.env.DEV_AUTH_ENABLED),
  sentryDsn: String(process.env.SENTRY_DSN || '').trim(),
  isOriginAllowed,
  isGoogleRedirectAllowed,
  isMockPayments() {
    return paymentsMode === 'mock';
  },
};

module.exports = env;
