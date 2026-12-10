# Infotray Deployment Checklist

Targets:

| Component | Production URL |
|---|---|
| Backend (Render) | `https://infotrayserver-1.onrender.com` |
| Website (Vercel/domain) | `https://infotray.aiplex.app` |
| Checkout page | `https://infotray.aiplex.app/checkout.html?order=<orderId>` |
| Razorpay webhook | `https://infotrayserver-1.onrender.com/api/payments/webhook` |

Do not commit real values. All secret values below are placeholders or instructions to
set values in the Render dashboard. The backend entry point is **root `app.js`**; do
not deploy `api/index.js`.

---

## 1. MongoDB Atlas

- [ ] Cluster is running (not paused).
- [ ] Database name `infotray`.
- [ ] Atlas database user exists with `readWrite` on `infotray`.
- [ ] Network Access allows Render egress. For initial setup, `0.0.0.0/0` is the
      simplest temporary allow-list; replace with Render static egress IPs when fixed
      egress is available.
- [ ] Local IP is allow-listed if running `npm run test:smoke` from this machine.
- [ ] `MONGODB_URI` includes `/infotray` and `retryWrites=true&w=majority`.
- [ ] After first boot, confirm unique indexes on `googleId`, `email`, `username`,
      referral `code`, order `orderId`, and payment `paymentId`.

If Atlas returns a server-selection timeout or `TLSV1_ALERT_INTERNAL_ERROR`/TLS alert
80 from local or Render, check the Atlas access list, cluster pause state, IP, and
TLS-capable network path. TCP reachability alone does not prove authentication works.

## 2. Generate production secrets

Generate locally and paste directly into Render. Do not write values into this file.

```powershell
node -e "const c=require('crypto'); console.log('JWT_SECRET='+c.randomBytes(48).toString('base64url')); console.log('ADMIN_API_KEY='+c.randomBytes(32).toString('hex'));"
```

- [ ] `JWT_SECRET` is at least 32 random characters.
- [ ] `ADMIN_API_KEY` is at least 24 random characters.
- [ ] Values are stored in a password manager or Render env only.
- [ ] Local `.env` is not tracked: `git check-ignore -v .env`.

## 3. Render service

- [ ] Create a **Web Service** from the repository.
- [ ] Root directory: `server` (if the repository contains the whole Infotray product).
- [ ] Runtime: Node.
- [ ] Build command: `npm install`.
- [ ] Start command: `node app.js`.
- [ ] Health check path: `/api/health`.
- [ ] Instance: Starter or higher for reliable webhook delivery. Free instances sleep
      and can miss/timeout Razorpay webhook retries.
- [ ] Region: choose the closest region to the Atlas cluster (typically Singapore for
      the existing Mumbai cluster).
- [ ] Auto-deploy policy matches the owner's release process; turn it off while testing
      a risky environment change.

### Render environment

Set these in **Dashboard → Service → Environment**:

| Key | Value/instruction |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | Leave unset; Render provides `PORT` |
| `MONGODB_URI` | Atlas URI for database `infotray` |
| `JWT_SECRET` | Generated random value |
| `JWT_EXPIRES_DAYS` | `30` |
| `GOOGLE_CLIENT_ID` | Google Web OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google client secret (server only) |
| `GOOGLE_REDIRECT_URI` | `https://infotray.aiplex.app/auth/google/callback` (plus extension/registered variants) |
| `RAZORPAY_KEY_ID` | Empty for staging mock mode; live key for production |
| `RAZORPAY_KEY_SECRET` | Empty for staging mock mode; live secret for production |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook secret for live mode |
| `PAYMENTS_MODE` | `mock` for staging; `live` after Razorpay activation |
| `PRO_PRICE_INR` | `499` |
| `WEBSITE_URL` | `https://infotray.aiplex.app` |
| `ALLOWED_ORIGINS` | `https://infotray.aiplex.app` plus exact extension origin(s) if needed |
| `ADMIN_API_KEY` | Generated admin key, Pinco/server-to-server only |
| `DEV_AUTH_ENABLED` | `false` |
| `SENTRY_DSN` | Optional; leave empty until monitoring is wired |

- [ ] No secret is placed in `render.yaml`, GitHub, build logs, or screenshots.
- [ ] `DEV_AUTH_ENABLED` is `false` in production; even if set true, the server returns
      404 in production.
- [ ] `PAYMENTS_MODE=mock` is acceptable only for controlled staging. Anyone with an
      account can self-activate Pro with `/api/payments/mock-pay` in mock mode.
- [ ] Deploy once, then check logs for config or Atlas errors without printing secrets.

## 4. Google OAuth

Google Cloud Console → APIs & Services → Credentials → OAuth client (Web application):

Authorized JavaScript origins:

- `https://infotray.aiplex.app`
- `http://localhost:5173`
- `http://localhost:3000`

Authorized redirect URIs:

- `https://infotray.aiplex.app/auth/google/callback`
- `http://localhost:5173/auth/google/callback`
- `https://<extension-id>.chromiumapp.org/` for Chrome identity web auth
- Any exact local/extension callback the clients actually use

- [ ] OAuth consent screen configured; scopes `openid email profile`.
- [ ] App publishing status and test users set appropriately.
- [ ] Google client secret exists only in Render/local `.env`.
- [ ] `GOOGLE_CLIENT_ID` matches the client that issued extension/website ID tokens.
- [ ] `/api/auth/google` accepts a real ID token; email_verified is enforced.

## 5. Vercel website

The website is separate from this backend and is not modified by this repository.

- [ ] Import the website repository/project into Vercel.
- [ ] Set the website's API base URL variable (for example
      `NEXT_PUBLIC_API_BASE_URL` or the project's equivalent) to
      `https://infotrayserver-1.onrender.com`.
- [ ] Ensure the checkout page reads the public order:
      `GET https://infotrayserver-1.onrender.com/api/payments/order/<orderId>`.
- [ ] Ensure the checkout URL generated by the backend
      (`https://infotray.aiplex.app/checkout.html?order=<orderId>`) exists and handles
      Razorpay checkout + `POST /api/payments/verify`.
- [ ] In mock staging, the website must call authenticated
      `POST /api/payments/mock-pay` after the tester confirms the sandbox checkout.
- [ ] Rebuild/redeploy the website after changing the API base URL.
- [ ] No Google client secret, Razorpay secret, admin key, JWT secret, or Mongo URI is
      present in website source or public environment variables.

## 6. Domain, TLS and CORS

- [ ] Vercel custom domain `infotray.aiplex.app` is verified and HTTPS works.
- [ ] Render host `https://infotrayserver-1.onrender.com` serves HTTPS.
- [ ] `ALLOWED_ORIGINS` exactly matches the website origin.
- [ ] If the extension fetches without host permissions, add the exact
      `chrome-extension://<id>` origin. Otherwise use extension host permissions.
- [ ] Browser preflight from `https://infotray.aiplex.app` succeeds.
- [ ] Browser request from an unknown origin gets `403 CORS_FORBIDDEN`.
- [ ] No wildcard origin is configured.
- [ ] HSTS is active in production and HTTP is redirected to HTTPS at the proxy.

## 7. Razorpay

For staging:

- [ ] `PAYMENTS_MODE=mock`; no Razorpay key required.
- [ ] `POST /api/payments/create-order` returns `mode:"mock"`, `keyId:null`, amount
      `49900`, and the website checkout URL.
- [ ] `POST /api/payments/mock-pay` settles and grants Pro.
- [ ] `/api/plan` shows lifetime Pro.

For live:

- [ ] Razorpay account/KYC approved.
- [ ] Live key pair generated; add `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` to Render.
- [ ] Set `PAYMENTS_MODE=live`; redeploy.
- [ ] Webhook URL `https://infotrayserver-1.onrender.com/api/payments/webhook`.
- [ ] Webhook events: `payment.captured`, `payment.failed`; add refund events if used.
- [ ] Webhook secret set as `RAZORPAY_WEBHOOK_SECRET` (recommended) and deployed.
- [ ] Live checkout signature verifies.
- [ ] Webhook is delivered successfully and a retry is idempotent.
- [ ] `/api/payments/mock-pay` returns 404.
- [ ] Amount is ₹499 / 49900 paise from the server, never client-supplied.
- [ ] Payment secrets never appear in the extension or website.
- [ ] Refund policy is defined: refunds/chargebacks change financial status; lifetime Pro
      is not automatically revoked. Use admin action if entitlement removal is required.

## 8. Post-deploy verification

```powershell
curl.exe -sS -i https://infotrayserver-1.onrender.com/api/health
# expect HTTP 200 and {"ok":true,"service":"infotray-server","time":"..."}

curl.exe -sS -i -H "x-admin-key: <ADMIN_API_KEY>" https://infotrayserver-1.onrender.com/api/admin/health
# expect HTTP 200

curl.exe -sS -i -H "x-admin-key: wrong" https://infotrayserver-1.onrender.com/api/admin/health
# expect HTTP 401 and INVALID_ADMIN_KEY

curl.exe -sS -i -H "Origin: https://evil.example" https://infotrayserver-1.onrender.com/api/health
# expect HTTP 403 CORS_FORBIDDEN
```

Authenticated checks after a real website login:

- [ ] `GET /api/auth/me` returns the canonical user and plan object.
- [ ] `PATCH /api/profile` persists allowed fields only.
- [ ] `GET /api/referral/me` returns the personal `INF-XXXXXX` code.
- [ ] `GET /api/plan` returns Free or lifetime Pro limits.
- [ ] `POST /api/payments/create-order` with `{ "plan":"pro" }` returns checkout URL.
- [ ] Public `GET /api/payments/order/:id` returns no PII.
- [ ] Mock or live payment reaches `paid`; `/api/payments/status` returns paid.
- [ ] Pro is lifetime (`planExpiresAt: null`).
- [ ] Logout then old JWT gets `401 TOKEN_REVOKED`.
- [ ] Admin stats, user search, payment/order/referral/settings/audit reads work.
- [ ] Admin ban/suspension causes `403 ACCOUNT_RESTRICTED` for that account.
- [ ] Admin mutations appear in `/api/admin/audit`.

## 9. Go-live gate

Block live customer traffic until:

- [ ] Atlas connections work from Render **and** the database backup policy is known.
- [ ] All production secrets are strong, unique, and absent from Git history.
- [ ] Google OAuth live sign-in succeeds from the published website/extension.
- [ ] Razorpay live key pair is active and webhook signature validation succeeds.
- [ ] Test payment creates exactly one lifetime Pro entitlement.
- [ ] Duplicate webhook/verify cannot double-grant or double-record payment.
- [ ] `ALLOWED_ORIGINS` is exact and `DEV_AUTH_ENABLED=false`.
- [ ] Admin key is server-only and rate limiting is active.
- [ ] Health checks and error logs are monitored.
- [ ] Website and extension point to the same backend/API contract.

## 10. Rollback

- Revert the Render service to the previous successful deploy.
- Keep `PAYMENTS_MODE=mock` disabled in production unless intentionally testing.
- If a bad JWT/admin secret is suspected, rotate it in Render and redeploy; this logs
  out all users (JWT) or invalidates the old admin key.
- Do not delete payment/order/audit records during rollback. Use the audited admin
  actions for user changes.

## Known verification notes (2026-12-08/09)

- Backend code and local end-to-end tests passed against a temporary MongoDB.
- The supplied Atlas URI could not be authenticated from this machine. TCP 27017 was
  reachable, but the TLS handshake returned SSL alert 80 / driver server-selection
  timeout. Add the current/Render egress IP to Atlas Network Access and ensure the
  cluster is not paused before using the supplied credentials.
- Razorpay live checkout and live webhook delivery were not tested because live keys
  are not available. Mock checkout, verify signatures, and webhook signatures were
  exercised locally.
- Google live OAuth was not tested end to end because no browser-issued Google ID token
  or authorization code was available. Token verification code uses
  `google-auth-library` with the configured audience and verified-email enforcement.
