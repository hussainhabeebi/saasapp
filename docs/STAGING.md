# Staging environment

A test copy of Leadvyne where new features are tried before they go live. **Production is not
changed by any of this:** the live site, the live Worker and their deploys work exactly as before.
Staging is made only of new files and new, separately named resources. How a feature goes from
staging to every client: [RELEASE.md](RELEASE.md).

```
feature branch ──PR──▶ staging ──auto──▶ staging site + staging Worker     ← test here
                          │
                          └──PR (you approve)──▶ main ──▶ production (unchanged pipeline)
```

| | Production (unchanged) | Staging (new) |
|---|---|---|
| Site | app.leadvyne.com: `frontend/Dockerfile`, `nginx.conf` | e.g. staging.leadvyne.com: `frontend/Dockerfile.staging`, `nginx.staging.conf` |
| Worker | `leadvyne-api-proxy`: `wrangler.toml`, `worker-entry.js` | `leadvyne-api-proxy-staging`: `wrangler.staging.toml`, `worker-staging-entry.js` |
| Deploy | `ci.yml`, `deploy-leadvyne-worker.yml` from `main` | `deploy-staging.yml` from `staging` |
| Data | NocoDB + `leadvyne-d1` | **only the D1 database `leadvyne-d1-staging`**: no NocoDB at all |
| Other storage | `leadvyne-…` KV / R2 / Vectorize / queues / workflows | `…-staging` versions (created automatically) |
| Login | Authentik app "Leadvyne" | Authentik app "Leadvyne Staging" (same people, same passwords) |
| Customers | real | made up (`+91 555…` numbers, `@example.com` emails) |

## How staging keeps away from live data and real people

- **Test data lives in its own D1 database only.** On staging, `NOCODB_BASE` is a made-up address
  (`https://nocodb.staging.invalid`). Every request the code sends there is answered from the
  `leadvyne-d1-staging` database (`staging-nocodb-d1.js`), so every feature works as it does live,
  but on staging's own records. The real NocoDB server is blocked, and so is a NocoDB request to
  any other server. Staging has no NocoDB password at all.
- **No messages to real people:** WhatsApp / Meta (`graph.facebook.com`), the shared Chatwoot
  (`app.aiingo.com`), email (Resend) and Twilio are blocked. Inbox Pro's own internal answers still work.
- **Shared Authentik:** sign-in works; its admin API, which creates and deletes real people's
  logins for team management, is blocked.
- **Fails closed:** unless `STAGING=true`, the D1 database is bound and `NOCODB_BASE` is the made-up
  address, the Worker answers **503** to everything and its scheduled jobs do nothing.
- **Checks at deploy and build:** the deploy refuses a config that names a production resource, the
  real NocoDB server or the production address. The site build refuses production values and fails
  if the production Worker address is left in any file.
- Every staging page shows a red **STAGING** badge, its tab title starts with `[STAGING]`, and it
  is hidden from search engines.

## One-time setup (about 45 minutes)

Do the steps in this order. Values in `<…>` are yours to fill in.

### 1. Pick the addresses
- Staging site: `https://staging.leadvyne.com` (any address works).
- Staging Worker: `https://leadvyne-api-proxy-staging.leadvyne.workers.dev` (production is on
  `leadvyne.workers.dev`, so the staging Worker gets the same subdomain).

### 2. Authentik: the staging login app
1. In `authentik/leadvyne-staging-blueprint.yaml`, replace `CHANGE-ME-STAGING.leadvyne.com` with
   the staging site's address.
2. Authentik Admin → Customization → Blueprints → Create → paste it → Apply.
3. Admin → Applications → Providers → **Leadvyne Staging** → copy the **Client ID**.

The production "Leadvyne" provider is not changed.

### 3. GitHub: switch staging deploys on
Settings → Secrets and variables → Actions → **Variables**:

| Variable | Value |
|---|---|
| `STAGING_APP_ORIGIN` | `https://staging.leadvyne.com` |
| `STAGING_WORKER_URL` | `https://leadvyne-api-proxy-staging.leadvyne.workers.dev` |
| `STAGING_ENABLED` | `true` |

The existing `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets are used. The token needs
permission to create D1, KV, R2, Queues and Vectorize (production's deploy already uses most of them).

### 4. Create the `staging` branch: the first deploy
Create a branch `staging` from `main` (GitHub → branches → New branch). The **Deploy STAGING
Worker** workflow creates the `…-staging` resources, applies the D1 migrations to the staging
database (`leadvyne-d1-staging` only) and deploys.

### 5. Staging Worker secrets
Cloudflare dashboard → Workers → **leadvyne-api-proxy-staging** → Settings → Variables and Secrets
(or `npx wrangler secret put <NAME> --config wrangler.staging.toml` from `cloudflare-worker/`):

| Secret | Value |
|---|---|
| `SESSION_SIGNING_KEY` | a new random value (`openssl rand -hex 32`), never production's |
| `STAGING_ADMIN_KEY` | a new random value: the key for copying clients in (step 7) |
| `AI_KEY_ENC_SECRET` | a new random value |
| `LIVE_TRAVEL_CREDENTIALS_KEY` | a new random value |
| `ADMIN_PASSCODE` | a new passcode for the staging admin console |
| `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `SARVAM_API_KEY` | optional: separate keys with low limits, for AI features |
| `STRIPE_SECRET_KEY` / `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | optional: **test-mode** keys only |

**Do not** give staging: `NOCODB_TOKEN` (staging has no NocoDB; the config's placeholder is all it
needs), `AUTHENTIK_API_TOKEN`, `META_SYSTEM_USER_TOKEN`, `META_APP_SECRET`,
`CHATWOOT_PLATFORM_TOKEN`, `RESEND_API_KEY`, live Stripe / Razorpay keys, `N8N_*`, `OPS_ALERT_*`,
`GOOGLE_SHEETS_SA_JSON`, or any production key. Features that need them show as not set up.

### 6. Coolify: the staging site
New application → this repository → branch **`staging`** → build pack Dockerfile:
- Dockerfile: `frontend/Dockerfile.staging` (base directory = repository root, as production).
- Domain: `https://staging.leadvyne.com` (and a DNS record pointing it at the Coolify server).
- Environment variables, each ticked **Build Variable**:
  `STAGING_WORKER_URL`, `STAGING_APP_ORIGIN`, `STAGING_AUTHENTIK_CLIENT_ID` (step 2).
- Auto deploy on push: on.

### 7. Copy a client's set-up to staging (each client you want to test with)
Staging starts empty. For a client like KMC, copy **its set-up, never its customers**, then add
made-up customers. Run on your computer, from `cloudflare-worker/` (Node 18+):

```sh
# 1. Read from production and clean (read-only on production).
#    Writes staging-exports/staging-client-9.json.
NOCODB_BASE=https://whizz.aiingo.com NOCODB_TOKEN=<a production NocoDB token> \
  node tools/staging-copy-client.mjs export --client 9 --kmc

# 2. Check the list it printed (and the file if you like), then send it to staging with
#    20 made-up customers.
STAGING_WORKER_URL=https://leadvyne-api-proxy-staging.leadvyne.workers.dev STAGING_ADMIN_KEY=<step 5> \
  node tools/staging-copy-client.mjs push staging-exports/staging-client-9.json --demo 20
```

| Copied | Never copied |
|---|---|
| the client's settings: dashboard (KMC skin), stages, modules on/off, travel set-up, message templates, drips | leads / customers, chats, passengers, payments, receipts, expenses |
| the owner's and team's sign-in emails, so their staff can sign in to staging | tokens, keys, passwords, webhook addresses, payment / bank / tax details (**removed**) |
| table structure (column names, no rows) | WhatsApp number ids, Chatwoot inbox, Meta pages, sheets, shop links (**cleared**) |
| `--kmc`: KMC settings, trips, departure batches | real phone numbers (**replaced** with `+91 555…` made-up ones) |

- `export` only reads: it sends GET requests to NocoDB and `SELECT` to production D1 (`--kmc`,
  through your `wrangler` login). It prints every field it removed, cleared or replaced.
- The staging Worker cleans the copy a second time when it arrives, and accepts no customer rows.
- `push` refuses any address that isn't the staging Worker.
- Re-run both steps whenever the client's set-up changes on live. More commands:
  `demo --client 9 --leads 50` · `reset --client 9` (removes test customers; `--all` also removes
  the client) · `status`.
- The exported files are kept in `cloudflare-worker/staging-exports/`, which git ignores (they
  hold staff emails). Delete them when you no longer need them.

### 8. First sign-in
Open the staging site and sign in. An email that belongs to a copied client opens that client's
staging copy; any other email gets a new, empty staging account.

## Every day

1. Work on a feature branch (`kmc/receipt-fix`).
2. Open a pull request **into `staging`**. CI runs the tests on it.
3. Merge it: staging's Worker and site update on their own (a few minutes).
4. Test on the staging site, with the copied client and its made-up customers.
5. Open a pull request from **`staging` into `main`**, review, merge: production deploys exactly as it
   does today. Then roll it out as [RELEASE.md](RELEASE.md) says.
6. Keep staging level with live: after a release, merge `main` back into `staging`.

A database change (new file in `cloudflare-worker/migrations/`) is applied to the staging database
on the staging deploy. Production keeps its current way of applying migrations.

## Limits (on purpose)
- WhatsApp, Instagram, Chatwoot and email sends are blocked, so a send shows an error on staging.
  To test with a **test** WhatsApp number, add `graph.facebook.com` to a staging Worker **secret**
  named `STAGING_ALLOW_HOSTS` (a secret, because each deploy resets plain variables), use only demo
  leads with your own phone numbers, and remove it afterwards. The real NocoDB server can't be allowed.
- Staging's NocoDB stand-in is made for test-sized data (a few thousand records per table) and
  accepts any new field. NocoDB views, formulas, links and lookups aren't there: a feature that
  needs a formula's value shows it empty on staging.
- Flowvyne isn't connected (no service binding). Billing is off unless Stripe test prices are added
  to `wrangler.staging.toml`.
- Authentik is the same server as production (separate login app).
- A few emails and help texts written into the code name `app.leadvyne.com`.

## Remove staging
Delete the Coolify staging app, the Worker `leadvyne-api-proxy-staging`, every Cloudflare resource
whose name ends in `-staging`, the Authentik "Leadvyne Staging" application, the three GitHub
variables and the `staging` branch. Production is unaffected.

## Files
| File | What |
|---|---|
| `cloudflare-worker/wrangler.staging.toml` | staging Worker config (placeholders filled at deploy) |
| `cloudflare-worker/worker-staging-entry.js` | staging entry: production code + the guard + `/staging/…` |
| `cloudflare-worker/staging-guard.js` | blocked hosts, NocoDB to D1, fails closed |
| `cloudflare-worker/staging-nocodb-d1.js` | NocoDB's API answered from the staging D1 |
| `cloudflare-worker/staging-admin.js` | `/staging/import`, `/staging/demo`, `/staging/reset`, `/staging/status` |
| `cloudflare-worker/staging-sanitize.js` | removes secrets, clears outside links, fakes phones |
| `cloudflare-worker/staging-guard.test.js` | tests for all of the above, end to end |
| `cloudflare-worker/tools/staging-copy-client.mjs` | copy a client's set-up + made-up customers |
| `cloudflare-worker/tools/staging-resources.sh` | creates `…-staging` resources, writes the deploy config |
| `.github/workflows/deploy-staging.yml` | deploys staging from the `staging` branch |
| `frontend/Dockerfile.staging`, `frontend/nginx.staging.conf`, `frontend/tools/staging-build.sh` | staging site |
| `authentik/leadvyne-staging-blueprint.yaml` | staging login app |
