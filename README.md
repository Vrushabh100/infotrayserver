# Infotray Server

Production backend for **Infotray**, an encrypted Chrome identity vault. The API owns
Google identity, user profiles, Free/Pro entitlements, referrals, Razorpay checkout,
and the private admin plane. It does **not** receive or store vault fields, passwords,
attachments, or browser data; those remain in the extension.

**COPYING THIS EXTENSION'S FUNCTIONALITIES, CODE, DESIGN, AND IDEA ARE STRICTLY RESTRICTED. THIS IDEA IS PATENTED, INCLUDING FUNCTIONALITIES, DESIGN, FUNCTIONS, FEATURES, AND CODE AND BUILDS.**

See [NOTICE.md](./NOTICE.md), [LICENSE](./LICENSE), [AGENTS.md](./AGENTS.md), and
[llms.txt](./llms.txt). No license is granted by access to this repository.

## Stack

- Node.js 20.19+ (tested on Node 24), CommonJS
- Express 5
- MongoDB Atlas + Mongoose 9
- `jsonwebtoken` HS256, 30-day bearer tokens, logout revocation
- `google-auth-library` ID-token verification and server-side OAuth code exchange
- `razorpay` orders, checkout signature verification, raw-body webhook verification
- `helmet`, `cors`, `express-rate-limit`, `dotenv`
- Render deployment: root entry `app.js`, start `node app.js`, bind `0.0.0.0`

## Plans

Pro is a **lifetime** purchase at **INR 499** (`49900` paise). There is no recurring
billing and no expiry date (`planExpiresAt` is always `null`).

| Capability | Free | Pro (lifetime) |
|---|---:|---:|
| Profiles | 1 | unlimited |
| Saved fields | 30 | unlimited |
| Attachments | 1 | 10 |
| Max attachment size | 1 MB | 2.5 MB each |
| Drag-to-fill | yes | yes |
| AES-GCM, auto-lock, site confirmation | yes | yes |
| Manual encrypted backup | yes | yes |
| Priority support / early builds | no | yes |
| Encrypted sync | not available | entitled (future implementation) |

The full plan object is returned by `GET /api/plan` and as the outer `plan` field in
auth responses:

```json
{
  "plan": "pro",
  "label": "Pro",
  "priceInr": 499,
  "lifetime": true,
  "limits": {
    "profiles": "unlimited",
    "savedFields": "unlimited",
    "attachments": 10,
    "attachmentMb": 2.5,
    "dragToFill": true,
    "encryption": true,
    "siteConfirmation": true,
    "backup": true,
    "prioritySupport": true,
    "encryptedSync": true
  },
  "features": ["Unlimited profiles", "Unlimited saved fields", "..."]
}
```

Payment and referral result payloads use the plan **id** string (`"pro"` / `"free"`)
for their `plan` field, while the public order endpoint also returns `planLabel`.
The authenticated user object always contains `user.plan` (`"free"` / `"pro"`),
`user.planLabel`, `user.planSource`, and `user.planSince`.

## Quick start

```powershell
cd C:\Users\vrush\Desktop\infotray\server
npm install
Copy-Item .env.example .env   # then fill real values
npm run check
npm run test:smoke            # needs MongoDB; creates and removes test data
npm start                     # listens on PORT, default 3000
```

`app.js` exports the Express app. It only opens a listening socket when run directly,
so tests and hosts can import it safely. Mongo connects lazily; `/api/health` never
needs the database.

## API

Base path: `/api`. JSON requests and responses. Authenticated requests use:

```http
Authorization: Bearer <jwt>
```

All errors use:

```json
{ "error": { "code": "STRING_CODE", "message": "Human readable" } }
```

### Public and authentication endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | Liveness. Always `{ ok:true, service:"infotray-server", time }`, no DB required |
| GET | `/api/admin/health` | admin | Admin liveness, `x-admin-key` header, no DB required |
| POST | `/api/dev/login` | none | Local only: 404 unless `NODE_ENV != production` and `DEV_AUTH_ENABLED=true` |
| POST | `/api/auth/google` | none | Body `{ idToken, referralCode?, deviceId?, deviceName? }` |
| POST | `/api/auth/google/code` | none | Body `{ code, redirectUri, codeVerifier?, referralCode?, deviceId?, deviceName? }` |
| GET | `/api/auth/me` | bearer | `{ user, plan }` |
| POST | `/api/auth/logout` | bearer | Revokes every existing token for the user via `tokenVersion`, returns `{ ok:true }` |
| GET | `/api/profile` | bearer | `{ user }` |
| PATCH | `/api/profile` | bearer | `{ name?, username?, bio?, company?, country?, avatarColor? }` -> `{ user }` |
| POST | `/api/referral/validate` | none, rate-limited | `{ code }` -> validity, type, plan, uses left |
| POST | `/api/referral/apply` | bearer | `{ code }` -> `{ applied, plan, message }`; one code per account, idempotent for the same code |
| GET | `/api/referral/me` | bearer | `{ code, signups, recent }` |
| GET | `/api/plan` | bearer | `{ plan }` full plan object |

`POST /api/auth/google` verifies the Google ID token, requires `email_verified=true`,
upserts by `googleId`, links by normalized email only when safe, records optional
device metadata (no device binding), creates the personal `INF-XXXXXX` code on first
login, and applies a referral atomically. An invalid supplied referral returns
`400 INVALID_REFERRAL` before creating the user.

### Payments

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/payments/create-order` | bearer + rate limit | Body `{ plan:"pro" }`; returns order, amount, mode, key ID, checkout URL |
| GET | `/api/payments/order/:orderId` | none | PII-free public checkout summary; live orders also expose the public `keyId` so a resumed checkout can open Razorpay |
| POST | `/api/payments/verify` | bearer | Razorpay checkout signature settlement |
| POST | `/api/payments/webhook` | Razorpay signature | Raw-body webhook; idempotent settlement |
| GET | `/api/payments/status?orderId=` | bearer | `{ status, plan }` for the caller's order |
| POST | `/api/payments/mock-pay` | bearer | Mock mode only; 404 in live mode |
| GET | `/api/payments/history` | bearer | `{ payments:[...] }` |

Create-order response in mock mode:

```json
{
  "orderId": "mock_ord_...",
  "amount": 49900,
  "currency": "INR",
  "keyId": null,
  "mode": "mock",
  "checkoutUrl": "https://infotray.aiplex.app/checkout.html?order=mock_ord_...",
  "plan": "pro",
  "status": "created"
}
```

`checkoutUrl` is always `${WEBSITE_URL}/checkout.html?order=<orderId>`.
`RAZORPAY_KEY_SECRET` never leaves the server. The order amount, currency, plan, and
user are loaded from MongoDB at settlement; clients cannot set them. The order is
marked paid only after the user's lifetime entitlement is saved, and a unique
`paymentId` plus `entitlementRefs` makes webhook/verify retries safe.

Mock mode is for development and self-contained demos. `/api/payments/mock-pay`
activates Pro without a charge. The server refuses to start with `NODE_ENV=production`
and `PAYMENTS_MODE=mock`; an isolated staging deployment may opt in explicitly with
`ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS=true`. Live mode requires the Razorpay key
pair and `RAZORPAY_WEBHOOK_SECRET`.

### Admin API for Pinco

All admin endpoints require header `x-admin-key: <ADMIN_API_KEY>` and use a
constant-time comparison. No CORS origin is required for server-to-server Pinco
traffic. Never ship the admin key to a browser or the extension.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/admin/health` | Admin liveness, no DB |
| GET | `/api/admin/stats` | Totals, plan/status counts, revenue, paid/pending orders, recent users/payments, 30-day series |
| GET | `/api/admin/users` | Query `search`, `page`, `limit`, `plan`, `status` |
| GET | `/api/admin/users/:id` | User, admin note, recent payments/orders |
| PATCH | `/api/admin/users/:id` | Body `{ plan?, status?, note? }`; audited |
| DELETE | `/api/admin/users/:id` | Audited user deletion; financial rows are retained |
| GET | `/api/admin/payments` | Query `page`, `limit`, `status` |
| GET | `/api/admin/orders` | Query `page`, `limit`, `status` |
| GET | `/api/admin/referrals` | Query `page`, `limit`, `type` |
| POST | `/api/admin/referrals` | Body `{ code?, planGrant:"pro", maxUses, expiresAt?, note }`; invite grants Pro lifetime |
| PATCH | `/api/admin/referrals/:id` | Body `{ active?, maxUses?, expiresAt?, note? }`; audited |
| DELETE | `/api/admin/referrals/:id` | Deletes the code and audits; linked referral grants are revoked |
| GET | `/api/admin/settings` | Operational settings |
| PATCH | `/api/admin/settings` | Toggle signups/payments/referrals, support email, announcement |
| GET | `/api/admin/audit` | Query `page`, `limit`, `action`, `targetType` |

Every admin mutation writes an `AuditLog` row. Banned and suspended users are blocked
from auth, profile, and payment routes with `403 ACCOUNT_RESTRICTED`.

### Referral rules

- Personal `user` codes look like `INF-XXXXXX`, never grant a paid plan, and can be
  used by any number of signups. The owner's referral count is derived from linked users.
- Admin `invite` codes grant **Pro lifetime** to each redeemer and have a bounded
  `maxUses`, optional expiry, and optional note.
- An account may apply one code ever. Re-applying the same code is idempotent; a
  different code returns `409 REFERRAL_ALREADY_APPLIED`; using one's own code returns
  `400 SELF_REFERRAL`.
- Disabling or deleting an invite code revokes Pro from redeemers whose only grant is
  that code and whose `planSource` is `referral`. Legacy grants created before
  `planGrantedBy` was recorded have no data link and must be reviewed manually.

## Environment variables

Copy `.env.example` to `.env` locally. In production set values only in the Render
dashboard. `.env` is git-ignored.

| Name | Required | Notes |
|---|---|---|
| `PORT` | no | Default `3000`; Render injects its own port |
| `MONGODB_URI` | yes | Atlas URI; the database name is taken from the URI path (default `infotray`) |
| `JWT_SECRET` | yes | ≥32 random chars; HS256 signing secret |
| `JWT_EXPIRES_DAYS` | no | Default `30`, clamped 1-90 |
| `GOOGLE_CLIENT_ID` | yes | Web OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | yes | Server only; never in extension/website |
| `GOOGLE_REDIRECT_URI` | recommended | Exact configured website callback accepted by code exchange |
| `GOOGLE_EXTENSION_REDIRECT_URI` | no | Exact extension callback; defaults to the pinned extension ID |
| `RAZORPAY_KEY_ID` | live only | Public Razorpay key ID |
| `RAZORPAY_KEY_SECRET` | live only | Server-only signing secret |
| `RAZORPAY_WEBHOOK_SECRET` | live only | Required for live mode; webhook HMAC secret |
| `PAYMENTS_MODE` | no | `mock` or `live`; empty = live if both Razorpay keys exist, else mock. Production must be `live`. |
| `ALLOW_INSECURE_PRODUCTION_MOCK_PAYMENTS` | no | Unsafe override, default `false`; isolated staging only |
| `PRO_PRICE_INR` | no | Default `499`; backend sends `49900` paise |
| `WEBSITE_URL` | yes | `https://infotray.aiplex.app`; builds the checkout URL |
| `ALLOWED_ORIGINS` | yes | Comma-separated exact browser origins, no `*` |
| `ALLOW_EXTENSION_ORIGINS` | no | Accept the pinned extension origin; default `true` |
| `EXTENSION_ORIGIN_ID` | no | Pinned Chrome extension ID; default `plhfdejgildalnehgcmpiaoajooedgpc` |
| `ADMIN_API_KEY` | yes | ≥24 random chars; Pinco header only |
| `NODE_ENV` | yes in prod | `production` on Render |
| `DEV_AUTH_ENABLED` | no | Dev-only test login; ignored in production |
| `SENTRY_DSN` | optional | Reserved hook for external error monitoring |

Generate secrets locally:

```powershell
node -e "const c=require('crypto'); console.log('JWT_SECRET='+c.randomBytes(48).toString('base64url')); console.log('ADMIN_API_KEY='+c.randomBytes(32).toString('hex'));"
```

Do not paste generated values into docs, tickets, screenshots, or Git.

## Local testing

`npm run test:smoke` runs a self-contained end-to-end test against a real MongoDB
database. It requires `NODE_ENV != production`, `DEV_AUTH_ENABLED=true`, and
`PAYMENTS_MODE=mock`. It creates two uniquely named `.test` users, then removes its
users, orders, payments, referral codes, and audit rows. To point it at an isolated
database without changing `.env`, set:

```powershell
$env:SMOKE_MONGODB_URI="mongodb://127.0.0.1:27018/infotray"
npm run test:smoke
```

The test covers health, CORS rejection, unique indexes, dev login, auth/me, profile
updates, referral validation/application/idempotency, self-referral and different-code
rejection, verified-payload signup through a personal referral code (no Pro grant),
Free/Pro plan shapes, mock checkout, public order
privacy, mock-pay, verify signatures, raw webhook signatures, webhook idempotency, admin
stats/lists/plan/status/delete, account restriction, audit, and token revocation. See
[docs/TESTING-CHECKLIST.md](./docs/TESTING-CHECKLIST.md).

`npm run test:qa` runs the persistent backend/security suite in
[tests/qa.test.js](./tests/qa.test.js). It defaults to
`mongodb://127.0.0.1:27018/infotray_qa`; override the database with
`QA_MONGODB_URI`. A database whose name ends in `_qa` or `_test` is wiped before the
run, and the suite removes its own records afterwards. `npm run test:all` runs syntax,
smoke, and QA.

Google live sign-in requires a real browser OAuth flow and a Google-issued ID token;
it cannot be exercised by an offline smoke test. Razorpay live checkout cannot be
tested without live keys and a real transaction.

## Google console setup

Create a **Web application** OAuth client in Google Cloud Console for the same project
as `GOOGLE_CLIENT_ID`, then add:

Authorized JavaScript origins:

- `https://infotray.aiplex.app`
- `http://localhost:5173` (local website)
- `http://localhost:3000` (local checks)

Authorized redirect URIs:

- `https://infotray.aiplex.app/auth/google/callback`
- `http://localhost:5173/auth/google/callback`
- `https://<your-extension-id>.chromiumapp.org/` for the Chrome identity web-auth flow
- any additional exact callback used by the extension build

Enable the OAuth consent screen with scopes `openid`, `email`, and `profile`. The
server exchanges the code with `GOOGLE_CLIENT_SECRET` and verifies the ID token's
signature, audience, issuer, expiry, and `email_verified` claim. `redirectUri` supplied
to `/api/auth/google/code` must match a URI registered for this client.

## Razorpay setup

1. Create a Razorpay account and complete activation/KYC for live payments.
2. Generate a live key pair. Put the key ID and secret only in Render env.
3. Set `PAYMENTS_MODE=live`, `PRO_PRICE_INR=499`, and redeploy.
4. Add a webhook to `https://infotrayserver-1.onrender.com/api/payments/webhook`.
5. Subscribe to at least `payment.captured` and `payment.failed`; add refund events if
   refund handling is required.
6. Set the webhook secret to `RAZORPAY_WEBHOOK_SECRET` and deploy. If it is empty,
   live verification falls back to `RAZORPAY_KEY_SECRET`.
7. Confirm `/api/payments/mock-pay` returns **404** after switching to live.

The webhook route is registered before `express.json()` and receives the raw bytes.
Every settlement verifies a Razorpay HMAC signature. Foreign events are ignored.
Refunds/chargebacks update financial status but do not automatically remove lifetime
Pro; use the admin API for that business decision. Test/live keys must never appear in
the extension or website.

For local mock mode no Razorpay keys are needed. In mock mode the webhook signing
secret is derived from `JWT_SECRET` when no webhook secret is configured so the
signature path can be tested offline. That derived value is not a Razorpay secret and
is never used in live mode.

## CORS

`ALLOWED_ORIGINS` is an explicit allow-list. In development only, any
`http://localhost:<port>` / `127.0.0.1:<port>` origin is also accepted. The server's own
origin is accepted. Wildcards are never used. Add an exact
`chrome-extension://<extension-id>` origin only if the extension calls the API without
host permissions; extension host permissions can avoid browser CORS enforcement.
Pinco is server-to-server and does not need an origin.

## Render

- Root directory: `server`
- Build command: `npm install`
- Start command: `node app.js`
- Health check: `/api/health`
- Bind address: `0.0.0.0` (handled in `app.js`)
- Enable `NODE_ENV=production`; `trust proxy` and HSTS are enabled
- Set all secrets in the Render environment, never in `render.yaml`
- Mongo Atlas must allow Render egress (or `0.0.0.0/0` as a temporary test) and the
  database user needs read/write access to `infotray`

The exact deployment checklist is in [DEPLOYMENT.md](./DEPLOYMENT.md).

## Project layout

```
server/
├── app.js                       # exports app; listens only when run directly
├── src/
│   ├── config/env.js            # env names, validation, CORS helper
│   ├── db.js                    # lazy memoized Mongoose connection
│   ├── models/                  # User, ReferralCode, Order, Payment, AuditLog, Settings
│   ├── services/                # auth, plan, referral, payment, Razorpay, audit, settings
│   ├── controllers/             # auth, profile, referral, plan, payments, admin, dev
│   ├── middlewares/             # auth, adminAuth, rateLimiter, errorHandler
│   ├── routes/                  # /api v1 route groups
│   └── utils/                   # validation, plan entitlements, codes, errors
├── docs/                        # testing, version, security runbooks
├── scripts/                     # syntax check and end-to-end smoke test
├── NOTICE.md / AGENTS.md / llms.txt / LICENSE
├── .env.example
└── package.json
```

## Security and operational notes

- No vault data is uploaded. The backend is identity, entitlement, payment, and admin
  only. Encrypted sync is explicitly a future feature.
- Google emails must be verified. Emails and usernames are normalized and unique.
- Logout increments a per-user token version, invalidating every prior JWT.
- Banned/suspended accounts are blocked on every authenticated route.
- Body/query keys containing `$` or `.` are stripped; lengths and enums are validated;
  Mongo injection via unvalidated query objects is not used.
- Unique indexes cover Google ID, email, username, referral codes, order IDs, and
  payment IDs. Mongoose builds them on connection; confirm them in Atlas before launch.
- Public order responses contain no user, email, token, or payment-signature data.
- `ADMIN_API_KEY` and `JWT_SECRET` are generated random values in local `.env`, which is
  git-ignored. Rotate them if exposed.
- Set `NODE_ENV=production`, CORS origins, Atlas network access, and Razorpay live keys
  before accepting real money.

