# Infotray Version Tracking

## v1.0.0 — 2026-12-09

Initial production backend for `infotrayserver-1.onrender.com`, built to the website
API v1 contract. CommonJS, Express 5, Mongoose 9, MongoDB Atlas, Render root
`app.js`.

### Added

- Root `app.js` that exports the Express app, listens only when run directly, binds
  `0.0.0.0`, trusts one proxy hop, and mounts `/api/health` without a DB.
- Environment loader with validation for JWT/admin secrets, payment mode, CORS
  origins, prices, and Google/Razorpay config. `.env.example` contains placeholders
  only; local `.env` is generated and git-ignored.
- MongoDB lazy connection, graceful shutdown, schema indexes and unique constraints.
- Google ID-token verification with `google-auth-library`, verified-email enforcement,
  server-side code exchange, optional device metadata, and email-safe account linking.
- 30-day HS256 bearer JWT, logout revocation via `tokenVersion`, and canonical user
  serializer with referral/payment stats.
- User profile read/update with normalized lowercase usernames, field lengths and safe
  avatar colour validation.
- Free and Pro lifetime entitlements:
  - Free: 1 profile, 30 fields, 1 attachment ≤1 MB.
  - Pro: unlimited profiles/fields, 10 attachments ≤2.5 MB, priority support, future
    encrypted sync.
  - Pro price INR 499 / 49900 paise, lifetime, always `planExpiresAt:null`.
- Referral system:
  - Unique personal `INF-XXXXXX` user codes that record referrals without a plan.
  - Admin invite codes that grant Pro lifetime.
  - Atomic claims, bounded uses, expiry, one code per account, self-referral block,
    idempotent same-code apply, token-safe public validation, personal signup overview.
- Razorpay payments:
  - Server-side orders, exact website checkout URL, amount/plan/currency from server.
  - Live signature verification and raw-body webhook verification.
  - Unique payment IDs and processing claims for idempotent settlement.
  - Entitlement saved before a paid order is finalized.
  - Mock mode, `/api/payments/mock-pay`, public PII-free order summary, status and
    history.
- Admin API with constant-time `x-admin-key`:
  - Health, stats, user search/detail/patch/audited delete.
  - Payments/orders pagination and filters.
  - Referral invite create/update/delete with audit; lifetime grants are retained on
    code deletion.
  - Settings and audit listing.
  - Banned/suspended users blocked with `ACCOUNT_RESTRICTED`.
- Security controls: explicit CORS allow-list with localhost-only dev convenience,
  helmet/HSTS, HTTPS redirect in production, rate limits, body/query Mongo-key
  stripping, JSON size cap, consistent error envelope, sanitized error logs, no secret
  or PII in public order responses.
- Dev-only `POST /api/dev/login`, enabled only outside production with
  `DEV_AUTH_ENABLED=true`; 404 otherwise.
- Documentation:
  - README endpoint/env/Google/Razorpay/CORS/Render guide.
  - DEPLOYMENT.md exact host/domain/env checklist.
  - Testing, version, and security runbooks.
  - Proprietary NOTICE, LICENSE, AGENTS policy, llms.txt, app.js header.
- Runnable smoke test and recursive syntax check (`npm test`, `npm run check`,
  `npm run test:smoke`).

### Verification record

Environment: Windows, Node v24.22.3, npm 11.19.1, `PAYMENTS_MODE=mock`,
`DEV_AUTH_ENABLED=true`.

- `npm install`: completed; `npm audit --omit=dev` reports **0 vulnerabilities**
  (Mongoose 9.13.3 / MongoDB driver 7.9.1; the Mongoose 8 driver advisories
  GHSA-qmhq-mh7j-xr7c and GHSA-77w5-j825-v4qm are resolved by the upgrade).
- `node scripts/check-syntax.js`: passed for 45 JavaScript files at time of check.
- `node app.js` with the provided `.env`: server listened on `0.0.0.0:3000`;
  `GET /api/health` returned HTTP 200.
- Smoke test: **36 passed, 0 failed** using an isolated temporary MongoDB.
  Covered health, CORS allow/deny, unique indexes, dev login, auth/me, profile update,
  referral validation/application/idempotency, self-referral and different-code
  rejection, verified-payload signup through a
  personal code (no Pro grant), Free/Pro plan shape, mock order, public order privacy,
  mock-pay, payment verify (bad/good signature), raw webhook signature/idempotency,
  admin stats/lists/plan/status/delete, referral delete, restriction, audit, and logout
  revocation.
- Direct `node app.js` startup with a local Mongo override: HTTP 200 health, admin
  health 200 with key, 401 without key, and DB connected log.
- Production-mode guard check: `POST /api/dev/login` returned 404 even with
  `DEV_AUTH_ENABLED=true`; `/api/health` returned 200 with HSTS
  `max-age=15552000; includeSubDomains`.
- Invalid Google ID token probe returned 401 `INVALID_GOOGLE_TOKEN`. Google OAuth client
  credentials were accepted by Google's token endpoint for a deliberately malformed
  code (`invalid_grant`, not `invalid_client`); no live ID token/sign-in was tested.
- Test data cleanup: users, referral codes, orders, payments, audit rows and the
  default test settings row removed.
- Atlas: SRV DNS resolved and TCP 27017 was reachable, but authentication failed with
  `MongooseServerSelectionError`; direct TLS handshake produced TLS alert 80. This is
  consistent with Atlas IP access-list rejection or a paused/unavailable cluster, not
  proof of valid credentials. No successful Atlas write was observed.
- Razorpay live and Google live are not verified (no live keys/browser token available).
  Their signature/token verification code is implemented and the mock equivalents were
  tested.

### Compatibility

- Website API v1 base `/api`, JSON, Bearer JWT, error envelope
  `{error:{code,message}}`.
- Extension is currently local-only; this backend does not sync vault contents.
- Public order and plan response semantics are documented in README. Auth/plan
  endpoints return the full plan object; payment/referral result fields use the plan ID
  string.
- Render start `node app.js`; do not add `api/index.js`.

### Deployment notes

- Production requires `NODE_ENV=production`, Atlas network access, exact
  `ALLOWED_ORIGINS`, strong `JWT_SECRET`, strong `ADMIN_API_KEY`, and
  `DEV_AUTH_ENABLED=false`.
- Keep `PAYMENTS_MODE=mock` only for controlled staging. Switch to live keys and
  `PAYMENTS_MODE=live` for real charges.
- Rotate any secret that appears outside `.env`/Render env.
- The owner must verify Atlas, Google, Razorpay, website, and extension on the deployed
  hosts; see DEPLOYMENT.md.

### Upgrade procedure

1. Read `SECURITY-REMEDIATION.md` before changing auth, admin, CORS, payments, or env.
2. Apply code and docs changes.
3. Run `npm install`, `npm run check`, `npm run test:smoke`.
4. Test Google and payment flows in staging.
5. Set new env names/values in Render (never commit).
6. Deploy a reviewed commit.
7. Verify `/api/health`, CORS, a real sign-in, a mock payment, admin stats/audit.
8. Tag the deployment and update this file.

### Known limitations / next version candidates

- Atlas access must be fixed before production writes.
- Google live OAuth end-to-end test and Razorpay live payment/webhook test remain
  owner/deploy-time gates.
- Encrypted sync is an entitlement but not implemented; the extension remains
  local-only.
- No email notifications, invoices, or subscription billing (Pro is one-time lifetime).
- Refund/chargeback events update financial status but do not automatically revoke
  lifetime Pro; use an explicit admin decision.
- No Sentry integration yet; `SENTRY_DSN` is reserved.
- Admin API has no separate role system beyond the single server-side key.

## Version policy

- Patch: bug/security fix, no API contract change.
- Minor: additive API/env feature compatible with website and extension.
- Major: breaking API/env/plan semantics; coordinate website and extension releases.
- Record every deployed version, date, Render deploy id, website build, extension build,
  and migration requirement.

