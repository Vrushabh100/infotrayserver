/*
 * Spawned by tests/qa.test.js to exercise configuration-dependent behavior in a
 * fresh process (env.js is memoized per process). Prints one JSON object to stdout.
 */

const mode = process.argv[2] || '';

function jsonRequest(base, method, apiPath, body) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  return fetch(`${base}${apiPath}`, { method, headers, body: payload, redirect: 'manual' }).then(async (res) => {
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (error) {
      json = null;
    }
    return { status: res.status, json };
  });
}

async function withServer(fn) {
  const app = require('../../app');
  const { closeDB } = require('../../src/db');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    return await fn(base, server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeDB().catch(() => {});
  }
}

async function devLoginProbe() {
  const email = process.argv[3];
  return withServer(async (base) => {
    const health = await fetch(`${base}/health`);
    const login = await jsonRequest(base, 'POST', '/dev/login', { email, name: 'Config Probe' });
    if (login.status === 200) {
      const User = require('../../src/models/User');
      const ReferralCode = require('../../src/models/ReferralCode');
      await ReferralCode.deleteMany({ ownerUserId: login.json && login.json.user && login.json.user.id });
      await User.deleteMany({ email });
    }
    return {
      healthStatus: health.status,
      hsts: health.headers.get('strict-transport-security'),
      xPoweredBy: health.headers.get('x-powered-by'),
      loginStatus: login.status,
      loginCode: login.json && login.json.error ? login.json.error.code : null,
    };
  });
}

async function rateLimitProbe() {
  return withServer(async (base) => {
    const auth = [];
    for (let i = 0; i < 31; i += 1) {
      const res = await jsonRequest(base, 'POST', '/auth/google', {});
      auth.push(res.status);
    }
    const referral = [];
    for (let i = 0; i < 41; i += 1) {
      const res = await jsonRequest(base, 'POST', '/referral/validate', { code: 'NOPE-QA' });
      referral.push(res.status);
    }
    return {
      auth,
      authFirst429: auth.indexOf(429),
      auth429Count: auth.filter((status) => status === 429).length,
      referral,
      referralFirst429: referral.indexOf(429),
      referral429Count: referral.filter((status) => status === 429).length,
    };
  });
}

function redirectProbe() {
  const env = require('../../src/config/env');
  const candidates = [
    env.google.extensionRedirectUri,
    env.google.redirectUri,
    'https://evil.example/oauth/callback',
    'http://localhost:3000/oauth/callback',
    'http://127.0.0.1:3000/oauth/callback',
    `${env.google.extensionRedirectUri}extra`,
  ];
  return {
    extensionRedirectUri: env.google.extensionRedirectUri,
    websiteRedirectUri: env.google.redirectUri,
    allowedRedirectUris: env.google.allowedRedirectUris,
    checks: Object.fromEntries(candidates.map((value) => [value, env.isGoogleRedirectAllowed(value)])),
  };
}

(async () => {
  let result;
  if (mode === 'dev-login') {
    result = await devLoginProbe();
  } else if (mode === 'rate-limits') {
    result = await rateLimitProbe();
  } else if (mode === 'redirects') {
    result = redirectProbe();
  } else if (mode === 'env') {
    const env = require('../../src/config/env');
    result = {
      nodeEnv: env.nodeEnv,
      dbName: env.dbName,
      devAuthEnabled: env.devAuthEnabled,
      paymentsMode: env.paymentsMode,
    };
  } else {
    throw new Error(`Unknown probe mode: ${mode}`);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
})().catch((error) => {
  process.stderr.write(`${error && error.message ? error.message : String(error)}\n`);
  process.exit(1);
});
