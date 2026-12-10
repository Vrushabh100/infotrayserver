# Infotray Testing Checklist

Version: backend v1.0.0  
Owner: Infotray  
Targets: extension + website + backend  
Last updated: 2026-12-09

Use this checklist for local QA, pre-deploy verification, and release sign-off. Tick
every applicable box. The backend must not be treated as release-ready while any
Critical or High item is open.

---

## 0. Test setup

- [ ] Work from `C:\Users\vrush\Desktop\infotray\server`.
- [ ] `npm install` completes with 0 vulnerabilities.
- [ ] Copy `.env.example` to `.env`; fill real values locally and never commit `.env`.
- [ ] Local env has `NODE_ENV=development`, `PAYMENTS_MODE=mock`,
      `DEV_AUTH_ENABLED=true`.
- [ ] `MONGODB_URI` points at a test database or Atlas cluster allowed from this IP.
- [ ] `JWT_SECRET` and `ADMIN_API_KEY` are strong unique values.
- [ ] Do not point tests at production data unless explicitly approved.
- [ ] Smoke data is uniquely tagged and removed after each run.
- [ ] Keep a record of date, commit/build, tester, environment, and database.

Record baseline before testing:

| Field | Value |
|---|---|
| Date/time | |
| Backend commit | |
| Website build | |
| Extension build | |
| Database | |
| API base URL | |
| Payment mode | |
| Tester | |

---

## 1. Automated backend gates

Run:

```powershell
npm install
node --check app.js
npm run check
npm run test:smoke
```

- [ ] `node --check` passes for `app.js`.
- [ ] `npm run check` recursively runs `node --check` on every `.js` file and passes
      (45 files at the current check).
- [ ] `npm run test:smoke` prints `SUMMARY <N> passed, 0 failed`.
- [ ] Last local backend run: **36 passed, 0 failed** (2026-12-09).
- [ ] Smoke cleanup prints that test users, referral codes, orders, payments, and audit
      rows were removed.
- [ ] `npm audit` has no known vulnerabilities.

Smoke uses `.env` unless `SMOKE_MONGODB_URI` points to an isolated database. It requires
`NODE_ENV != production`, `DEV_AUTH_ENABLED=true`, and `PAYMENTS_MODE=mock`. It also
exercises the internal verified-Google-payload signup path with a personal referral (no
Pro grant). It is not a substitute for Google live login, Razorpay live payment, website
UI, or extension UI QA.

---

## 2. Backend API contract

For every item, verify HTTP status and JSON shape. Errors must be
`{ "error": { "code": "...", "message": "..." } }`.

### Health and configuration

- [ ] `GET /api/health` → 200, no DB required, exact fields
      `{ ok:true, service:"infotray-server", time }`.
- [ ] `GET /` → 200 status payload with health link.
- [ ] `PAYMENTS_MODE=mock` resolves in `/api/payments/create-order`.
- [ ] `PAYMENTS_MODE=live` with missing keys fails startup with a clear error (no values).
- [ ] CORS from `ALLOWED_ORIGINS` succeeds.
- [ ] CORS from `https://evil.example` → 403 `CORS_FORBIDDEN`.
- [ ] Unknown `/api/...` route → 404 `NOT_FOUND`.
- [ ] Malformed JSON body → 400 `INVALID_JSON`.
- [ ] Oversized JSON body → 413 `PAYLOAD_TOO_LARGE`.

### Auth and user shape

- [ ] `POST /api/auth/google` rejects missing/invalid ID token → 401.
- [ ] Google email must have `email_verified=true`; unverified → 403.
- [ ] First valid Google login creates a user, unique username, `INF-XXXXXX` personal
      code, last login, and returns `{ token, expiresAt, user, plan }`.
- [ ] Re-login with the same `googleId` does not duplicate the user or personal code.
- [ ] An existing email with a different Google subject is not silently merged.
- [ ] Invalid supplied `referralCode` on signup → 400 `INVALID_REFERRAL`.
- [ ] Valid invite referral on signup applies Pro lifetime atomically.
- [ ] `GET /api/auth/me` → `{ user, plan }` with the full canonical user.
- [ ] User has `id`, `googleId`, `email`, `emailVerified`, `name`, `username`, `picture`,
      `avatarColor`, `bio`, `company`, `country`, `plan`, `planLabel`, `planSource`,
      `planSince`, `planExpiresAt:null`, `status`, `referralCode`, `referredBy`,
      `createdAt`, `lastLoginAt`, `stats:{referrals,payments}`.
- [ ] `planSource` is `none` for Free and `purchase` / `referral` / `admin` for Pro.
- [ ] JWT expiry is 30 days by default; `JWT_EXPIRES_DAYS` is clamped 1-90.
- [ ] `POST /api/auth/logout` → `{ ok:true }`; every previous token → 401
      `TOKEN_REVOKED`.
- [ ] Missing token → 401 `AUTH_REQUIRED`.
- [ ] Malformed/garbage token → 401 `INVALID_TOKEN`.
- [ ] Banned user → 403 `ACCOUNT_RESTRICTED`.
- [ ] Suspended user → 403 `ACCOUNT_RESTRICTED`.
- [ ] Warned/active user can authenticate.
- [ ] Optional `deviceId`/`deviceName` are recorded but do not bind website JWT auth.
- [ ] Google code exchange: valid code/redirect/verifier works; wrong redirect fails.

### Profile

- [ ] `GET /api/profile` → `{ user }`.
- [ ] `PATCH /api/profile` updates `name`, `username`, `bio`, `company`, `country`,
      `avatarColor`.
- [ ] Username is lowercase 3-30 chars; duplicate → 409 `USERNAME_TAKEN`.
- [ ] Invalid avatar colour is rejected.
- [ ] Oversize name/bio/company/country is rejected.
- [ ] Email/googleId/plan/status are not changeable through the profile endpoint.
- [ ] `$` keys and dotted Mongo keys in body are ignored/stripped.

### Referral

- [ ] Personal code format `INF-XXXXXX`, unique, one active code per user.
- [ ] `POST /api/referral/validate` valid personal code → `valid:true`,
      `type:"user"`, `plan:null`, unlimited `usesLeft:null`.
- [ ] Valid invite code → `valid:true`, `type:"invite"`, `plan:"pro"`, correct uses left.
- [ ] Invalid/disabled/expired/exhausted code → `valid:false` (HTTP 200 public validation).
- [ ] `POST /api/referral/apply` invalid code → 400 `INVALID_REFERRAL`.
- [ ] Own personal code → 400 `SELF_REFERRAL`.
- [ ] One code per account; same code idempotent; different code → 409
      `REFERRAL_ALREADY_APPLIED`.
- [ ] Personal user code links referral but does not grant Pro.
- [ ] Invite code grants Pro lifetime, source `referral`.
- [ ] Applying after a Pro purchase/admin grant does not downgrade the plan.
- [ ] `GET /api/referral/me` → `{ code, signups, recent:[{name,at,plan}] }`.
- [ ] Rate limit returns 429 after the configured threshold.

### Plan

- [ ] `GET /api/plan` Free → 1 profile, 30 fields, 1 attachment, 1 MB.
- [ ] `GET /api/plan` Pro → unlimited profiles/fields, 10 attachments, 2.5 MB,
      priority support and encrypted-sync entitlement.
- [ ] Free/Pro include drag-to-fill, encryption, site confirmation, manual backup.
- [ ] Pro price is ₹499, lifetime true, `planExpiresAt:null`.
- [ ] Plan object returns `plan`, `label`, `priceInr`, `lifetime`, `limits`, `features`.
- [ ] Unlimited values are the string `"unlimited"` for profiles/savedFields.

### Payments

- [ ] `POST /api/payments/create-order` requires auth and `{ plan:"pro" }`.
- [ ] Wrong plan → 400 `INVALID_PLAN`.
- [ ] Amount is always `49900` paise from server config; client cannot set amount.
- [ ] Mock response has `mode:"mock"`, `keyId:null`, status `created`, website
      `checkoutUrl` with `?order=<orderId>`.
- [ ] Live response has real `keyId`, mode live, provider order.
- [ ] `GET /api/payments/order/:orderId` → public plan/amount/status/mode/createdAt;
      no email, user, token, signature, or other PII.
- [ ] Unknown order → 404.
- [ ] `POST /api/payments/verify` with wrong signature → 400 `INVALID_SIGNATURE`.
- [ ] Verify checks server-side order/user/amount/currency/mode.
- [ ] Valid verify settles once; repeated verify cannot double-grant.
- [ ] `POST /api/payments/webhook` requires raw body + valid signature.
- [ ] Webhook invalid signature → 400.
- [ ] Foreign `notes.product` → ignored 200.
- [ ] Unknown order → ignored 200.
- [ ] Duplicate `payment.captured` is idempotent.
- [ ] Amount/currency/user/plan mismatch is rejected.
- [ ] `GET /api/payments/status?orderId=` requires auth; other user's order → 404.
- [ ] `POST /api/payments/mock-pay` works in mock mode only; 404 in live.
- [ ] `GET /api/payments/history` is scoped to the caller; no raw provider PII.
- [ ] Pro purchase never sets an expiry.
- [ ] Refund/chargeback event marks financial status; no silent entitlement deletion.

### Admin Pinco API

All requests send `x-admin-key`; wrong/missing key → 401, never 200.

- [ ] `GET /api/admin/health` works without DB.
- [ ] `GET /api/admin/stats` totals users, pro/free/banned/suspended/warned, revenue
      paise, paid/pending/failed orders, recent users/payments, 30-day signup/revenue.
- [ ] `GET /api/admin/users` filters by search, plan, status; pagination capped.
- [ ] `GET /api/admin/users/:id` returns user + note + recent payments/orders.
- [ ] `PATCH /api/admin/users/:id` sets plan and/or status and/or note.
- [ ] Banned/suspended status takes effect immediately on the next JWT request.
- [ ] `DELETE /api/admin/users/:id` writes audit first, removes personal code, returns
      audit id; financial rows remain.
- [ ] `GET /api/admin/payments` and `/orders` paginate and filter status.
- [ ] `GET /api/admin/referrals` lists invite/user codes with owner and usage.
- [ ] `POST /api/admin/referrals` creates invite with optional code, max uses, expiry,
      note; grants Pro lifetime.
- [ ] `PATCH /api/admin/referrals/:id` changes active/maxUses/expiresAt/note, blocks
      maxUses below usedCount.
- [ ] `DELETE /api/admin/referrals/:id` audits and does not revoke already-granted Pro.
- [ ] `GET/PATCH /api/admin/settings` toggles signups/payments/referrals, support email,
      announcement, with validation.
- [ ] `GET /api/admin/audit` is paginated/filterable.
- [ ] Every admin mutation writes an audit row with target id and safe metadata.
- [ ] Admin API is not exposed to browser CORS reasons and never uses a cookie session.
- [ ] Constant-time key comparison; no timing/length shortcut.

---

## 3. Google live authentication

- [ ] Google Cloud OAuth client is Web application type.
- [ ] Authorized JS origins include website and local dev.
- [ ] Authorized redirect URIs include website callback, local callback, extension
      `https://<id>.chromiumapp.org/` as applicable.
- [ ] Consent screen / test users configured.
- [ ] Website/extension obtains a real Google ID token and posts to
      `/api/auth/google`; new account is created.
- [ ] Code flow posts real `code`, `redirectUri`, optional `codeVerifier` to
      `/api/auth/google/code`; server exchange works.
- [ ] Account with unverified email cannot sign in.
- [ ] Disable/rotate the OAuth client secret in a test project and confirm server login
      fails safely without leaking the secret.

---

## 4. Payments live test (requires live keys)

No real customer charge during QA without owner approval.

- [ ] Razorpay account activated; live key pair in Render only.
- [ ] `PAYMENTS_MODE=live`, redeploy, `/api/payments/mock-pay` → 404.
- [ ] Create a ₹1 or approved test payment if permitted; verify amount/plan source.
- [ ] Razorpay checkout returns `razorpay_order_id`, `razorpay_payment_id`,
      `razorpay_signature`; verify → paid.
- [ ] Razorpay dashboard webhook delivery succeeds and duplicate delivery is idempotent.
- [ ] Lifetime Pro remains after 24h and after redeploy.
- [ ] Test failed payment does not grant Pro.
- [ ] Test refund per owner policy; financial status changes and admin is alerted if
      entitlement must be removed.
- [ ] Confirm no PII or secrets in public order response or logs.

---

## 5. Website QA (website built in parallel)

Do not modify the website from this repository; use this checklist against its build.

- [ ] Website points to `https://infotrayserver-1.onrender.com` (or local API in dev).
- [ ] Pricing shows Free and Pro ₹499 lifetime; features match plan object.
- [ ] Google sign-in succeeds; API error codes render friendly messages.
- [ ] Session token persists appropriately and logout revokes it.
- [ ] Profile edit works; duplicate username error is clear.
- [ ] Referral entry is optional; invalid code shows an error; valid code applies.
- [ ] Personal referral link/code and signup count display.
- [ ] Checkout page reads `/api/payments/order/:orderId` without login.
- [ ] Mock checkout/test mode clearly labelled; mock-pay only in mock staging.
- [ ] Live Razorpay checkout integrates `RAZORPAY_KEY_ID` and order id; no secret in page.
- [ ] Success verifies, then polls status/plan until Pro; refresh preserves state.
- [ ] Payment failure/cancel shows retry and does not imply Pro.
- [ ] Account restrictions show support path, not a blank page.
- [ ] Mobile (360×640), tablet, desktop; keyboard focus; reduced motion.
- [ ] Network offline/API timeout shows a retry.
- [ ] Unknown-origin/preflight errors don't occur on the official website.
- [ ] No admin key or service secret in website source, bundle, localStorage, logs.
- [ ] Website never receives or stores extension vault data.

---

## 6. Extension QA (local vault + backend integration)

The current extension is an offline local vault. Confirm backend changes do not imply
cloud sync and that no vault data is transmitted.

- [ ] Extension build loads unpacked; `Alt+I` opens tray.
- [ ] Master password unlock; wrong password rejected; key only in session memory.
- [ ] AES-GCM encryption at rest; lock and 5-minute auto-lock clear key.
- [ ] Device-bound IndexedDB key remains; backup restore behavior documented.
- [ ] Site confirmation on first credential drop per page load.
- [ ] Drag-to-fill text/file inputs; no unintended controls.
- [ ] Free: 1 profile, 30 fields, 1 attachment ≤1 MB.
- [ ] Pro: unlimited profiles/fields, 10 attachments ≤2.5 MB each.
- [ ] Referral/purchase/the backend plan object changes extension entitlement UI.
- [ ] Encrypted sync is presented as future/unavailable, never as active.
- [ ] Manual encrypted backup/export/import works with correct password.
- [ ] Extension does not send vault fields, master password, or attachments to backend.
- [ ] Google login/identity token flow matches registered redirect/origin.
- [ ] Staging/mock purchase cannot be presented as a real live charge.
- [ ] No admin key, Razorpay secret, JWT secret, or Google client secret in extension.
- [ ] Chrome Web Store/Edge package unchanged unless separately authorized.

---

## 7. Deployment verification

- [ ] `GET https://infotrayserver-1.onrender.com/api/health` → 200.
- [ ] Admin health with correct key → 200; wrong key → 401.
- [ ] Atlas writes work from Render.
- [ ] Unique indexes visible in Atlas.
- [ ] CORS from `https://infotray.aiplex.app` succeeds.
- [ ] `NODE_ENV=production`, `DEV_AUTH_ENABLED=false`, HSTS/HTTPS, `trust proxy`.
- [ ] No `api/index.js` or serverless rewrite is required by Render.
- [ ] Start command is exactly `node app.js`; service binds `0.0.0.0`.
- [ ] Webhook URL reachable and signed.
- [ ] Logs contain no secrets/no emails/no raw payment payload PII.
- [ ] Render instance does not sleep through payment webhooks (use Starter for live).
- [ ] Rollback deploy tested.

---

## 8. Failure evidence

Capture without secrets:

1. Date/time and API/extension/website build IDs.
2. Endpoint/method and expected vs actual HTTP status.
3. Error `code` and message.
4. Request id/order id with sensitive portions redacted.
5. Sanitized server log tail (no JWT, admin key, webhook signature, Atlas URI, emails if
   public).
6. Screenshot/video for UI.
7. Database collection/document id (not full PII dump).
8. Whether the issue reproduces after cleanup/retry.

Never paste raw `.env`, JWT, Google token, Razorpay signature, payment payload with PII,
admin key, or Atlas URI into tickets or chat.

---

## 9. Quick smoke subset (10 minutes)

- [ ] `npm run check`.
- [ ] `/api/health`.
- [ ] Dev login.
- [ ] `/api/auth/me`.
- [ ] Referral code validate/apply.
- [ ] Plan object.
- [ ] Create mock order → mock-pay → status/history.
- [ ] Admin stats/user search.
- [ ] Logout revocation.
- [ ] Cleanup.

## 10. Release sign-off

| Gate | Status | Evidence |
|---|---|---|
| Syntax + smoke | | |
| API contract | | |
| Google live | | |
| Payment mock | | |
| Payment live | | |
| Admin/audit | | |
| Website | | |
| Extension | | |
| Atlas + Render | | |
| Security checklist | | |
| Owner approval | | |

Release status: **PASS / CONDITIONAL / FAIL**

Known caveats at v1.0.0:

- Local environment verification used a temporary MongoDB because the supplied Atlas
  URI could not authenticate (TLS alert/server selection; access-list or cluster state
  likely). Add the tester/Render egress IP and confirm the cluster is running.
- Razorpay live and Google live flows were not executed without live keys/browser
  credentials.
- The extension is currently local-only; backend Pro entitlements and encrypted sync are
  separate from vault storage.

