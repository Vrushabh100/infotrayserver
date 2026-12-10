# Security Remediation and Release Hardening — 2026-12-09

Scope: Infotray backend (`infotrayserver-1.onrender.com`), website
(`infotray.aiplex.app`), and Chrome extension. Adapted from the Keypress security
runbook. This document contains **no secret values**.

Status: initial backend release hardening. The code includes the controls below; the
deployment is **not** cleared for real payments until Atlas, Google, Razorpay, website,
and extension checks in DEPLOYMENT.md are complete.

---

## 1. Current security posture

### Present controls

- Passwordless Google identity. ID tokens verified with `google-auth-library` against
  `GOOGLE_CLIENT_ID`; `email_verified=true` enforced.
- Emails normalized and unique; usernames normalized lowercase and unique.
- 30-day HS256 JWT. Logout increments `tokenVersion` and invalidates all prior tokens.
- No device binding for website tokens; device metadata is optional and non-authoritative.
- Banned/suspended accounts rejected with `403 ACCOUNT_RESTRICTED` on every
  authenticated route.
- Admin uses a single server-side `x-admin-key` header, SHA-256-derived constant-time
  comparison, rate limiting, and no browser cookie/session.
- CORS is an explicit origin allow-list. Wildcards are not used. Localhost convenience
  applies only outside production.
- Helmet security headers, HSTS and HTTPS redirect in production, `trust proxy=1`,
  JSON/raw body limits, consistent error envelope, sanitized log messages.
- Mongo operators/dotted keys stripped from body/query input; controllers never pass
  raw query objects into Mongoose.
- Unique indexes: Google ID, email, username, referral code, order ID, payment ID.
- Razorpay payment and webhook signatures verified. Amount/currency/plan/user come from
  the server-side order. Orders are marked paid only after entitlement is saved.
  Unique payment IDs and processing claims provide idempotency.
- Public order responses contain no PII. Secrets and raw provider payloads are not
  returned.
- Referral claims are atomic and bounded by active state, expiry, usage, and
  already-used membership.
- Audit rows for every admin mutation. User deletion is audited and financial rows are
  retained.
- `.env` is git-ignored; `.env.example` contains placeholders only; no secrets in
  source/docs. Local generated JWT/admin values are reported to the owner out-of-band,
  not committed.
- The extension is local-only: the backend receives no vault fields, master password,
  attachments, or browsing data.

### Current gaps / deployment blockers

- Atlas authentication failed from the build environment with a server-selection
  timeout/TLS alert 80. Access-list or cluster availability must be fixed and verified.
- Google live login and Razorpay live checkout/webhook have not been exercised.
- No Sentry/monitoring integration yet (`SENTRY_DSN` reserved).
- One shared admin API key, no roles, no IP allow-list/VPN requirement. For a larger
  team, put Pinco behind Cloudflare Access/VPN and split admin keys.
- Refund events do not automatically revoke lifetime Pro.
- Encrypted sync is not implemented.

---

## 2. Secret inventory and exposure rules

Never print values into tickets, logs, chat, docs, screenshots, or commits.

| Secret | Stored in | Rotation impact |
|---|---|---|
| `MONGODB_URI` (credentials) | Render env / local `.env` | Restart; rotate Atlas DB user password |
| `JWT_SECRET` | Render env / local `.env` | All user sessions invalidated |
| `ADMIN_API_KEY` | Render env / local `.env` | All Pinco server calls must update |
| `GOOGLE_CLIENT_SECRET` | Render env / local `.env` | Google login breaks until updated |
| `RAZORPAY_KEY_SECRET` | Render env / local `.env` | Live payments/signature verification break |
| `RAZORPAY_WEBHOOK_SECRET` | Render env / local `.env` | Webhooks fail until Razorpay and Render match |
| `SENTRY_DSN` (optional) | Render env | Monitoring only |

The Google client ID and Razorpay key ID are public identifiers, but the secret pair
must remain server-only. Never place the admin key or payment secrets in the extension
or website.

If any secret has been pasted into a shared chat, issue tracker, screenshot, commit, CI
log, build artifact, or local file with broad ACLs, treat it as compromised and rotate
it. Passing credentials to a local test `.env` does not authorize reuse in production.

---

## 3. Immediate actions before production

### 3.1 Freeze and preserve

- [ ] Pause production deploys while rotating environment values.
- [ ] Confirm no `.env`, `node_modules`, logs, or credentials are tracked:
      `git status`, `git ls-files`, `.gitignore`.
- [ ] Preserve a secret-free evidence record (names, dates, commit IDs only).

### 3.2 Rotate high-risk values

- [ ] **MongoDB Atlas**: create a new database user/password; grant `readWrite` only on
      `infotray`; update Render; then remove the old user.
- [ ] **JWT_SECRET**: generate 48+ random bytes; update Render. Notify users they must
      sign in again.
- [ ] **ADMIN_API_KEY**: generate 32 random bytes; update Render and Pinco.
- [ ] **Google client secret**: create a new secret, update Render, verify login, delete
      the old secret. Review redirect URIs/origins.
- [ ] **Razorpay**: rotate live key pair and webhook secret; audit orders/refunds for
      unknown activity; update Render and the webhook endpoint.
- [ ] **Sentry/CI/Render/GitHub tokens**: revoke any token that could read env or repos.

Generate names only (do not paste output into this file):

```powershell
node -e "const c=require('crypto'); console.log('JWT_SECRET='+c.randomBytes(48).toString('base64url')); console.log('ADMIN_API_KEY='+c.randomBytes(32).toString('hex'));"
```

Use interactive/secure entry for any credential the CLI prints. Clear shell history if
a value was displayed.

### 3.3 Git and repository hygiene

- [ ] `.env` is ignored and untracked.
- [ ] `.env.example` only contains placeholders.
- [ ] Secret scanning/push protection and Dependabot are enabled.
- [ ] Branch protection requires review and passing checks.
- [ ] No build output, logs, screenshots with env values, or local database dumps.
- [ ] If a secret is in Git history, rotate first, then plan a history rewrite with
      owner approval and a verified mirror. History cleanup does not replace rotation.

### 3.4 Restrict the admin plane

- [ ] The single admin key is stored only in Render and the Pinco environment.
- [ ] Pinco server-to-server calls use HTTPS.
- [ ] Rate limiting is enabled (server and edge).
- [ ] Restrict Pinco egress/ingress by VPN, IP allow-list, or Cloudflare Access if
      possible.
- [ ] Verify public `GET /api/admin/health` without a key → 401.
- [ ] Verify wrong key → 401 and no timing or config clues.
- [ ] Never expose a Pinco browser UI publicly with the key embedded.

### 3.5 Harden Render and domains

- [ ] `NODE_ENV=production`.
- [ ] `DEV_AUTH_ENABLED=false`.
- [ ] `PAYMENTS_MODE=live` only when keys/webhook are ready; otherwise controlled mock
      staging with no real customers.
- [ ] `ALLOWED_ORIGINS` exact; no `*`; include website and only needed extension
      origins.
- [ ] `WEBSITE_URL=https://infotray.aiplex.app`.
- [ ] HSTS/HTTPS verified globally; no mixed content.
- [ ] Auto-deploy policy and rollback owner defined.
- [ ] Starter plan (or higher) for reliable webhook delivery; free sleep is not safe
      for live payments.
- [ ] Render logs do not print secrets, raw JWTs, Google tokens, webhook signatures, or
      PII.

### 3.6 Atlas hardening

- [ ] Cluster running; network access restricted to Render/static egress or temporary
      `0.0.0.0/0` during setup only.
- [ ] Database user least privilege; no admin/root user in app.
- [ ] Encryption at rest/backups and Atlas audit/monitoring enabled as available.
- [ ] Unique indexes confirmed.
- [ ] No test users left from smoke runs.
- [ ] Connection string never logged or committed.

### 3.7 Payments

- [ ] Amount/plan/currency always server-side (`PRO_PRICE_INR`, `49900` paise).
- [ ] `RAZORPAY_KEY_SECRET` server-only; no checkout secret in website/extension.
- [ ] Webhook receives raw bytes before `express.json()`.
- [ ] Signature verification uses constant-time compare.
- [ ] Unknown product/order is ignored safely.
- [ ] Duplicate `payment.captured` and duplicate verify are idempotent.
- [ ] Lifetime Pro has no expiry; a failed save does not leave order paid.
- [ ] `/api/payments/mock-pay` returns 404 in live mode.
- [ ] Test the live webhook in Razorpay dashboard and confirm delivery retries.
- [ ] Refund/chargeback playbook includes explicit admin entitlement action.

### 3.8 Extension and website

- [ ] No server secret in extension/website source, bundle, config, storage, or logs.
- [ ] Website API base URL points to `https://infotrayserver-1.onrender.com`; no HTTP.
- [ ] Extension uses only its public Google client ID; vault stays local.
- [ ] No remote code, eval, analytics, or unreviewed network calls added to extension
      without a privacy/security review.
- [ ] Master password and vault key never transmitted; AES-GCM/auto-lock/site
      confirmation unchanged.
- [ ] Extension/website do not expose admin endpoints.
- [ ] CORS from official origin verified; unknown origin denied.

---

## 4. Verification commands (secret-free)

Use placeholders, not actual keys.

```powershell
curl.exe -sS -o NUL -w "health=%{http_code}`n" https://infotrayserver-1.onrender.com/api/health

curl.exe -sS -o NUL -w "admin_no_key=%{http_code}`n" https://infotrayserver-1.onrender.com/api/admin/health

curl.exe -sS -o NUL -w "admin_bad_key=%{http_code}`n" -H "x-admin-key: wrong" https://infotrayserver-1.onrender.com/api/admin/health

curl.exe -sS -o NUL -w "cors_bad=%{http_code}`n" -H "Origin: https://evil.example" https://infotrayserver-1.onrender.com/api/health
```

Expected: health `200`; admin without/bad key `401`; bad origin `403`.

Also verify:

- [ ] `GET /api/payments/order/:id` has no email/user/token.
- [ ] Missing/invalid JWT returns 401.
- [ ] Logout then the old token returns 401 `TOKEN_REVOKED`.
- [ ] Banned/suspended user returns 403 `ACCOUNT_RESTRICTED`.
- [ ] Admin mutation appears in `/api/admin/audit`.
- [ ] `git ls-files` contains no `.env`, `node_modules`, `*.log`, credentials, keys.
- [ ] `npm audit` has no high/critical vulnerabilities.

---

## 5. Incident response

1. **Contain**: pause deploys; if admin/payment compromise is suspected, rotate
   `ADMIN_API_KEY`, Razorpay keys/webhook, and JWT secret; disable affected integrations.
2. **Preserve**: save secret-free logs, commit IDs, deploy IDs, timestamps, and
   screenshots to private storage.
3. **Assess**: identify which secret, time window, access path, and affected users or
   payments. Do not dump full PII.
4. **Rotate**: replace all potentially exposed secrets; update Render/Pinco/Razorpay/
   Google; confirm old credentials fail.
5. **Audit**: review admin audit rows, orders, payments, referral grants, and account
   changes for the exposure window.
6. **Notify**: follow applicable legal/contractual notification requirements.
7. **Recover**: redeploy a reviewed commit; verify health, auth, payments, CORS, admin
   access, and audit.
8. **Prevent**: add detection/rate limits/tests, remove secret from history, tighten ACLs,
   improve logging without PII.

Banned/suspended users must not be silently deleted. Use audited state changes for
account restrictions. Backups and financial records must not be destroyed during an
incident.

---

## 6. Go/no-go checklist

| Area | Requirement | Status |
|---|---|---|
| Secrets | Generated, unique, not in Git/logs | |
| Atlas | Auth works from Render; least privilege; indexes | |
| Render | Production env; HTTPS/HSTS; start `node app.js` | |
| Auth | Google live verified; JWT logout revocation | |
| Admin | Key server-only; rate-limited; audit works | |
| CORS | Exact origins; unknown origin denied | |
| Payments mock | Create-order, mock-pay, verify, webhook idempotent | |
| Payments live | Keys/webhook tested with real transaction | |
| Refunds | Business policy documented | |
| Website | Official origin, API base HTTPS, no secrets | |
| Extension | Local vault, no secrets, no unexpected network | |
| Monitoring | Health/logs/error alerts assigned | |
| Release | Reviewed commit and rollback owner | |

Do **not** mark this release production-ready until every Critical/High row is complete
and the owner accepts the residual risks. Backend code passing tests does not prove the
cloud account, OAuth client, Razorpay account, website deploy, or extension package is
correctly configured.
