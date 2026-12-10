# Infotray 2.1.3 — Final QA and Security Report

> **Historical (Infotray 2.1.3).** This copy is retained as the historical 2.1.3 evidence set. The 2.2.0 QA scope is tracked separately in `qa/QA-REPORT.md` section 11.

**Product:** Infotray
**Release:** 2.1.3
**Plan:** Pro lifetime, ₹499 one-time
**Report date:** 2026-12-10
**QA package:** `qa/`
**Final artifact:** `infotray-2.1.3.zip` — 66,866 bytes
**SHA-256:** `65981FC24F32C366A65F156C82CE3CEF363059A7142BEFABE66A7975070C87A5`

---

## 1. Executive summary

The Infotray 2.1.3 release passed the final 250-check static/integration QA pass
with **0 failures**:

| Result | Count |
|---|---:|
| Checks executed | **250** |
| PASS | **230** |
| FIXED (regression fix verified) | **20** |
| N/A-external | **0** |
| FAIL | **0** |

The 250 checks are owned by 250 unique personas across the eight requested
disciplines. Every executed assertion is traceable to a persona, a test row and a
source/HTTP artifact.

The release is **recommended for staging/UAT and static-site distribution**. It is
**not yet recommended for real-money checkout** until the external Atlas, Render,
Google and Razorpay dependencies in §9 are closed. No product source was modified
by this QA pass. Documentation verification counts that still said "43 files" were
corrected to the current 45; that is the only documentation change outside the QA
folder.

The final ZIP hash and size were verified in all three copies and on the served
download path:

- `infotrayextention/dist/infotray-2.1.3.zip`
- `infotray-pro-2.0.0/dist/infotray-2.1.3.zip`
- `website/downloads/infotray-2.1.3.zip`

All three are byte-identical at **66,866 bytes** and
**65981FC24F32C366A65F156C82CE3CEF363059A7142BEFABE66A7975070C87A5**.

---

## 2. Scope

### In scope

- Nine production website pages: index, download, docs, account, checkout,
  contact, privacy, terms and 404.
- All website CSS, JavaScript and image assets referenced by those pages.
- The backend API contract, configuration validation, auth/JWT, CORS, rate limits,
  profile, plan, referral, payment, webhook, admin and audit paths.
- The extension manifest, background worker, content script, glass engine, both
  source copies and the release ZIP.
- The Pinco Infotray proxy route, controller, auth middleware, public UI and
  committed tests.
- Root/component notices, version tracking, deployment and security documentation.
- The 42 PNG screenshots and 20 QA desktop/mobile captures.

### Out of scope / not executed here

- Live MongoDB Atlas, Render, Google OAuth, Razorpay, Vercel, Chrome Web Store and
  Edge Add-ons environments.
- A branded Chrome/Edge browser E2E rerun.
- Pixel-perfect visual review beyond screenshot structure and contrast.
- Re-running the prior 36-test smoke and 52-test backend suites against a live
  database; their prior results are cited in §5.

### Change boundary

No server, website, extension or Pinco source was changed. The only non-QA edits
were documentation verification counts (43 → 45 files) in:

- `README.md`
- `docs/RELEASE-NOTES.md`
- `docs/TESTING-CHECKLIST.md`
- `docs/VERSION-TRACKING.md`
- `server/docs/TESTING-CHECKLIST.md`
- `server/docs/VERSION-TRACKING.md`

---

## 3. Environment

| Item | Value |
|---|---|
| Host | Windows 11 Home Single Language, build 10.0.26300 |
| Node | v24.22.3 |
| Shell | PowerShell 5.1 |
| Runner | `node qa/run-static-qa.js` from `C:\Users\vrush\Desktop\infotray` |
| Static server | Node `http` on an ephemeral `127.0.0.1` port |
| Pinco path | `C:\Users\vrush\Desktop\pinco_15` (read-only, sibling of `infotray`) |
| External services | Not contacted by the runner |
| Secrets | Read in memory only; no value written to any QA artifact |

The runner is dependency-free and does not require `npm install`.

---

## 4. Test design and actual totals

The owner asked for approximately 200 tests from many unique testers. The final
package deliberately exceeds that with **250 unique personas and 250 mapped
checks**, one check per persona.

| Category | Personas | Checks | PASS | FIXED | N/A | FAIL |
|---|---:|---:|---:|---:|---:|---:|
| Security testers | 50 | 50 | 50 | 0 | 0 | 0 |
| Frontend testers | 30 | 30 | 30 | 0 | 0 | 0 |
| Backend testers | 50 | 50 | 50 | 0 | 0 | 0 |
| Functionality testers | 30 | 30 | 30 | 0 | 0 | 0 |
| Bug finders | 20 | 20 | 0 | 20 | 0 | 0 |
| Vulnerability finders | 20 | 20 | 20 | 0 | 0 | 0 |
| Code reviewers | 30 | 30 | 30 | 0 | 0 | 0 |
| Professional designers | 20 | 20 | 20 | 0 | 0 | 0 |
| **Total** | **250** | **250** | **230** | **20** | **0** | **0** |

Personas are not numbered clones: each has a distinct name, role, working style
and a specific focus area. `FIXED` is used only for the 20 checks that verify a
specific previously-found defect; `PASS` is used for all other executed checks.

**Runner bring-up note.** The first execution reported 19 failures. All 19 were
runner-definition defects (wrong source path, regex false positive, stale test-count
matcher, or a check that assumed the wrong implementation detail), not product
failures. Each was corrected and the suite was re-run from scratch. No product
failure was downgraded or suppressed; the only product-adjacent correction was the
documentation verification count (43 → 45 files).

### What the 250 checks cover

| Layer | Representative evidence |
|---|---|
| Website pages/assets | 9/9 pages 200; all CSS/JS/image assets 200 and correct MIME |
| Links/DOM | 400 anchor tags and 454 hrefs audited; 0 broken; 0 duplicate IDs |
| Brand/design | Infotray naming, Sora/Inter, sea-glass tokens, navbar, 5-link rail |
| Release | 66,866 bytes / 65.3 KB / full SHA-256 / ZIP link / JSON-LD fileSize |
| Analytics | Clarity `zq0emqbv1p`, GTM `GTM-PNZ4D9CD`, GA4 `G-THC4FFNXVZ` on 9/9 pages |
| Screenshots | 42 PNGs valid; 20 QA captures; 18 desktop+mobile page captures |
| Backend | 45 JS files; 52 QA tests; 36 smoke tests; route/auth/payment/referral checks |
| Extension | 7-entry ZIP; storage-only; no host permissions; 0 network primitives |
| Pinco | mount order; `pincoAuth` on every route; allow-lists; 401/403→502; XSS escaping |
| Docs/notices | exact clause in notices/llms; version 2.1.3; blocker table present |

---

## 5. Prior-run evidence cited

These suites were executed before this static pass. They are cited as prior-run
evidence, not re-executed by `run-static-qa.js`.

| Area | Prior result | Evidence |
|---|---|---|
| Backend smoke | **36/36** | `server/scripts/smoke-test.js` (36 `await test(` cases); `docs/TESTING-CHECKLIST.md` |
| Backend QA | **52/52** | `server/tests/qa.test.js` (52 line-start `test(` cases) |
| Backend syntax | **45 files** | `npm run check` / `node scripts/check-syntax.js` — re-run by CR-01 in this pass |
| Dependency audit | **0 vulnerabilities** | `npm audit --omit=dev` recorded in `docs/RELEASE-NOTES.md` and `README.md` |
| Website smoke | **9/9 pages** desktop/mobile | `website/qa-*-desktop.png`, `website/qa-*-mobile.png` |
| Link audit | **0 failures** | Current runner: 400 anchor tags / 454 hrefs / 0 broken; earlier record: 430 anchors / 0 failures |
| Account/checkout E2E | **14/14** | `docs/RELEASE-NOTES.md`, `docs/TESTING-CHECKLIST.md` |
| Extension static | **42/42** plus Edge headless E2E | Extension verification records; both source copies and ZIP hashes match |
| Pinco proxy | **33/33** | Pinco prior-run evidence |
| Pinco error mapping | **10/10** | Pinco controller error mapping; prior-run evidence |
| Pinco UI static | **5/5** | Pinco public UI markers; prior-run evidence |
| Pinco existing | **21/21** | `pinco_15/tests/*.test.js` (21 tests; counted by CR-27) |
| Pinco final smoke | **11/11** | Pinco prior-run evidence |

The static runner independently confirms the test counts, route controls, source
hashes, ZIP contents and the absence of network permissions; it cannot recreate a
live Mongo, Razorpay or browser session.

---

## 6. Defect log summary

Twenty product defects and one documentation/metadata correction were found and
fixed before sign-off. Full detail is in `qa/DEFECTS.md`.

| ID | Severity | Area | Fix (file) | Check |
|---|---|---|---|---|
| DEF-01 | High | Mongo URI db name ignored | `server/src/config/env.js` | BUG-01 |
| DEF-02 | Medium | Payment config returned 502 | `server/src/services/razorpayService.js` | BUG-02 |
| DEF-03 | High | Personal referral code race | `server/src/services/referralService.js` | BUG-03 |
| DEF-04 | Medium | Referral apply not idempotent | `server/src/services/referralService.js` | BUG-04 |
| DEF-05 | High | Half-configured Razorpay fallback | `server/src/config/env.js` | BUG-05 |
| DEF-06 | High | Extension page-origin Worker request | `extension/content.js` | BUG-06 |
| DEF-07 | Medium | False profile-success toast | `extension/content.js` | BUG-07 |
| DEF-08 | Medium | Lock modal left open after lock | `extension/content.js` | BUG-08 |
| DEF-09 | Medium | Create-profile failed-save phantom | `extension/content.js` | BUG-09 |
| DEF-10 | Medium | Rename failed-save mismatch | `extension/content.js` | BUG-10 |
| DEF-11 | Medium | Delete/edit/undo failed-save mismatch | `extension/content.js` | BUG-11 |
| DEF-12 | High | Same-user referral claim race | `server/src/services/referralService.js` | BUG-12 |
| DEF-13 | Medium | Live checkout resume lost key ID | `paymentController.js`; `checkout.js` | BUG-13 |
| DEF-14 | Medium | GSI loader could hang | `website/assets/js/auth.js` | BUG-14 |
| DEF-15 | Medium | Razorpay loader could hang | `website/assets/js/checkout.js` | BUG-15 |
| DEF-16 | Medium | Checkout 409 dead-end | `website/assets/js/checkout.js` | BUG-16 |
| DEF-17 | Low | Pinco personal-code labels | `pinco_15/public/js/infotray.js` | BUG-17 |
| DEF-18 | Low | Avatar color contract mismatch | `validation.js`; `account.js` | BUG-18 |
| DEF-19 | Medium | Markdown/preview deploy exposure | `website/.vercelignore`; `.gitignore` | BUG-19 |
| DEF-20 | Low | Index ZIP hash sync | `website/index.html`; `download.html` | BUG-20 |
| DOC-01 | Info | Stale 43-file verification counts | five docs + root README | CR-01/02/15 |

All 20 product defect checks return **FIXED**, meaning the code contains the fix
and the neighboring path was inspected. They are not counted as ordinary PASS.

---

## 7. Release artifact verification

| Property | Expected | Actual | Result |
|---|---|---|---|
| File name | `infotray-2.1.3.zip` | `infotray-2.1.3.zip` | PASS |
| Size | 66,866 bytes | 66,866 bytes | PASS |
| SHA-256 | `65981FC2…C87A5` | `65981FC24F32C366A65F156C82CE3CEF363059A7142BEFABE66A7975070C87A5` | PASS |
| Copy 1 | `infotrayextention/dist` | identical | PASS |
| Copy 2 | `infotray-pro-2.0.0/dist` | identical | PASS |
| Copy 3 | `website/downloads` | identical | PASS |
| Served hash | same as file | same | PASS |
| Manifest root | `manifest.json` at root | yes | PASS |
| ZIP entries | 7 expected | 7 | PASS |
| Manifest name/version | Infotray / 2.1.3 | Infotray / 2.1.3 | PASS |
| Permissions | `storage` only | `["storage"]` | PASS |
| Host permissions | none | none | PASS |
| Network primitives | none | none | PASS |

---

## 8. Evidence locations

| Evidence | Location |
|---|---|
| Machine-readable 250-row results | `qa/results.json` |
| 250-row test matrix | `qa/TEST-MATRIX.md` |
| 250 persona definitions | `qa/PERSONAS.md` |
| Detailed defect log | `qa/DEFECTS.md` |
| This report | `qa/QA-REPORT.md`, `docs/QA-REPORT.md` |
| Release hashes and source freeze | `infotray-pro-2.0.0/BASELINE-LOCK.md` |
| Desktop/mobile captures | `website/qa-*.png` |
| Backend QA/smoke tests | `server/tests/qa.test.js`, `server/scripts/smoke-test.js` |
| Pinco regression tests | `pinco_15/tests/bug-reports.test.js`, `pinco_15/tests/i26-i33-local.test.js` |
| Run command | `node qa/run-static-qa.js` |

---

## 9. Residual risks and go-live dependencies

The static runner is green. The following external or accepted risks remain and
must be closed or explicitly accepted by the owner before real traffic/revenue.

| ID | Risk | Severity | Owner action before go-live |
|---|---|---|---|
| R-01 | MongoDB Atlas allow-list / TLS alert 80 | High | Allow Render egress, verify TLS from the deployed environment, confirm the app connects with the intended database name. |
| R-02 | Render environment not set | High | Set `MONGODB_URI`, `JWT_SECRET`, `ADMIN_API_KEY`, Google client values, `ALLOWED_ORIGINS`, Razorpay keys/webhook secret, `PRO_PRICE_INR`, `PAYMENTS_MODE`. |
| R-03 | Google authorized JavaScript origin not set for `https://infotray.aiplex.app` | High | Add the exact production origin in Google Cloud Console and complete a real sign-in. |
| R-04 | Razorpay live keys and webhook untested | Critical (revenue) | Run one real low-value transaction; deliver a signed webhook; verify Pro activation, replay idempotency and refund handling. |
| R-05 | Chrome branded-browser extension headless unavailable | Medium | Run the packaged ZIP in branded Chrome/Edge; confirm tray, Update profile, drag-to-fill, lock, backup/restore. |
| R-06 | Payment crash window between claim and paid | Medium | Add reconciliation for orders left `processing`; alert on age > threshold; manually settle after verification. |
| R-07 | In-memory rate limits are per instance | Medium | Move to a shared store if Render scales beyond one instance; confirm production thresholds. |
| R-08 | One shared admin key | Medium | Rotate the key, store it in a secret manager, restrict admin access and review audit logs. |
| R-09 | Vendored dormant glass engine remains | Low | Keep the Worker guard; remove the vendored engine in a future release if unused. |
| R-10 | Preview/reference artifacts excluded, not removed | Low | Keep `.vercelignore`/`.gitignore`; `preview.html` intentionally retains an older preview hash and must stay excluded. Confirm the deployed file list has no markdown, preview or QA screenshots. |
| R-11 | CSP allows `unsafe-inline` for approved analytics/auth/payment scripts | Medium | Accept explicitly or migrate to nonces/hashes; keep `frame-ancestors 'none'` and no script wildcard. |
| R-12 | Live Vercel/Render headers not probed | Medium | After deploy, verify CSP/HSTS/nosniff/referrer/permissions headers from the public URL. |
| R-13 | Pinco live proxy not re-run in this pass | Medium | Re-run 33/33 proxy, 10/10 mapping, 5/5 UI and 11/11 smoke against the deployed Pinco instance. |
| R-14 | Screenshots are structural, not pixel-perfect | Low | Human visual sign-off against the approved sea-glass theme. |
| R-15 | Dependency audit was prior-run | Medium | Re-run `npm audit --omit=dev` on the release commit and record the result. |

### Go-live checklist

- [ ] Atlas network access and TLS verified from Render.
- [ ] Render environment complete and validated by `/api/health` plus one signed-in request.
- [ ] Google authorized origin exact; real sign-in succeeds.
- [ ] Razorpay live keys, webhook secret and one real transaction verified.
- [ ] Webhook replay and refund paths verified in live mode.
- [ ] Chrome and Edge branded-browser E2E on the final ZIP.
- [ ] Admin key rotated and stored outside the repository.
- [ ] CSP/HSTS headers verified from the deployed website.
- [ ] Pinco proxy re-run against the deployed admin API.
- [ ] `npm run test:all` and `npm audit --omit=dev` re-run on the release commit.
- [ ] Final ZIP rebuilt (if any source changed) and all three copies re-hashed.
- [ ] Monitoring/alerting owner assigned for 5xx, auth failures and stale `processing` orders.

---

## 10. Release recommendation

**Conditional GO.**

- **GO for staging/UAT and static-site distribution:** all 250 checks passed, the
  website is internally consistent, the extension is storage-only and the final
  ZIP is byte-identical in all three copies.
- **NO-GO for real-money checkout until R-01 through R-04 close.** The code paths
  are tested statically and with prior-run suites, but live Atlas, Google and
  Razorpay behavior has not been exercised in this environment.
- **GO for the extension package after R-05:** the manifest, permissions, ZIP
  layout, source hashes and no-network rules all pass; the remaining gap is a
  branded-browser E2E on the final binary.

No failed checks were suppressed. Every PASS/FIXED row and its evidence is in
`qa/results.json` and `qa/TEST-MATRIX.md`.
