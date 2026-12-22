# Staging environment

A test copy of Leadvyne where new features are tried before they go live. **Production is not
changed by any of this:** the live site, the live Worker and their deploys work exactly as before.
Staging is made only of new files and new, separately named resources.

```
feature branch ──PR──▶ staging ──auto──▶ staging site + staging Worker     ← test here
                          │
                          └──PR (you approve)──▶ main ──▶ production (unchanged pipeline)
```

| | Production (unchanged) | Staging (new) |
|---|---|---|
| Site | app.leadvyne.com — `frontend/Dockerfile`, `nginx.conf` | e.g. staging.leadvyne.com — `frontend/Dockerfile.staging`, `nginx.staging.conf` |
| Worker | `leadvyne-api-proxy` — `wrangler.toml`, `worker-entry.js` | `leadvyne-api-proxy-staging` — `wrangler.staging.toml`, `worker-staging-entry.js` |
| Deploy | `ci.yml`, `deploy-leadvyne-worker.yml` from `main` | `deploy-staging.yml` from `staging` |
| D1 / KV / R2 / Vectorize / queues / workflows | `leadvyne-…` | `leadvyne-…-staging` (created automatically) |
| NocoDB | production base | a copy of the base (no data), its own API user |
| Login | Authentik app "Leadvyne" | Authentik app "Leadvyne Staging" (same people, same passwords) |
| Data | real customers | demo accounts only |

## What keeps staging away from live data and real people

`cloudflare-worker/staging-guard.js` sits on every outgoing request of the staging Worker:

- **NocoDB:** every production table / base id in a request is swapped for the staging copy's id
  (`STAGING_NOCODB_TABLE_MAP`). The staging Worker's NocoDB token belongs to a user that can open
  only the staging base, so even an id missing from the map is refused by NocoDB itself.
- **No messages to real people:** WhatsApp / Meta (`graph.facebook.com`), the shared Chatwoot
  (`app.aiingo.com`), email (Resend) and Twilio are refused. Inbox Pro's own internal answers still work.
- **Shared Authentik:** sign-in works; the admin API (which creates and deletes real people's
  logins for team management) is refused.
- **Fails closed:** until `STAGING=true` and a valid map are set, the Worker answers **503** to
  everything and its crons do nothing.
- **Safety checks at build / deploy:** the deploy refuses a config that names a production resource
  or the production address; the site build refuses production values and fails if the production
  Worker address is left in any file.
- Every staging page shows a red **STAGING** badge, its tab title starts with `[STAGING]`, and it
  is hidden from search engines.

## One-time setup (about an hour)

Do the steps in this order. Values in `<…>` are yours to fill in.

### 1. Pick the addresses
- Staging site: `https://staging.leadvyne.com` (any address works).
- Staging Worker: `https://leadvyne-api-proxy-staging.leadvyne.workers.dev` (production is on
  `leadvyne.workers.dev`, so the staging Worker gets the same subdomain).

### 2. NocoDB — a copy of the base and a staging-only user
1. Create a NocoDB user, e.g. `staging-bot@…`.
2. On the production base: **Duplicate base**, untick data (structure only). Name it `Leadvyne STAGING`.
3. Share **only** the staging base with `staging-bot` (Creator). Do not share the production base with it.
4. Sign in as `staging-bot` → Account → Tokens → create a token. This is the staging `NOCODB_TOKEN`.
5. Build the table map (read-only; run on any computer with Node 18+, from `cloudflare-worker/`):
   ```sh
   NOCODB_BASE=https://whizz.aiingo.com \
   NOCODB_PROD_TOKEN=<a token that can read the production base> \
   NOCODB_STAGING_TOKEN=<staging-bot's token> \
   PROD_BASE_IDS=<production base id> STAGING_BASE_IDS=<staging base id> \
   node tools/staging-nocodb-map.mjs > staging-map.json
   ```
   It prints what it could not match. "The staging token can read the production base" must not
   appear. Ids "in the code that are not in the map" are tables from another base or old ids: check
   each one and add its base to `PROD_BASE_IDS` / `STAGING_BASE_IDS` if it is used.

### 3. Authentik — the staging login app
1. In `authentik/leadvyne-staging-blueprint.yaml`, replace `CHANGE-ME-STAGING.leadvyne.com` with
   the staging site's address.
2. Authentik Admin → Customization → Blueprints → Create → paste it → Apply.
3. Admin → Applications → Providers → **Leadvyne Staging** → copy the **Client ID**.

The production "Leadvyne" provider is not changed.

### 4. GitHub — switch staging deploys on
Settings → Secrets and variables → Actions → **Variables**:

| Variable | Value |
|---|---|
| `STAGING_APP_ORIGIN` | `https://staging.leadvyne.com` |
| `STAGING_WORKER_URL` | `https://leadvyne-api-proxy-staging.leadvyne.workers.dev` |
| `STAGING_ENABLED` | `true` |

The existing `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets are used. The token needs
permission to create D1, KV, R2, Queues and Vectorize (production's deploy already uses most of them).

### 5. Create the `staging` branch → first deploy
Create a branch `staging` from `main` (GitHub → branches → New branch). The **Deploy STAGING
Worker** workflow creates the `…-staging` resources, applies the D1 migrations to the staging
database and deploys. Its last step warns "not configured yet" (503): expected until step 6.

### 6. Staging Worker secrets
Cloudflare dashboard → Workers → **leadvyne-api-proxy-staging** → Settings → Variables and Secrets
(or `npx wrangler secret put <NAME> --config wrangler.staging.toml` from `cloudflare-worker/`):

| Secret | Value |
|---|---|
| `STAGING_NOCODB_TABLE_MAP` | the contents of `staging-map.json` (step 2) |
| `NOCODB_TOKEN` | **staging-bot's** token — never production's |
| `SESSION_SIGNING_KEY` | a new random value (`openssl rand -hex 32`) — never production's |
| `AI_KEY_ENC_SECRET` | a new random value |
| `LIVE_TRAVEL_CREDENTIALS_KEY` | a new random value |
| `ADMIN_PASSCODE` | a new passcode for the staging admin console |
| `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `SARVAM_API_KEY` | optional: separate keys with low limits, for AI features |
| `STRIPE_SECRET_KEY` / `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | optional: **test-mode** keys only |

**Do not** give staging: `AUTHENTIK_API_TOKEN`, `META_SYSTEM_USER_TOKEN`, `META_APP_SECRET`,
`CHATWOOT_PLATFORM_TOKEN`, `RESEND_API_KEY`, live Stripe / Razorpay keys, `N8N_*`, `OPS_ALERT_*`,
`GOOGLE_SHEETS_SA_JSON`, or any production key. Features that need them show as not set up.

Then re-run the workflow (Actions → Deploy STAGING Worker → Run workflow): the last step should no
longer warn.

### 7. Coolify — the staging site
New application → this repository → branch **`staging`** → build pack Dockerfile:
- Dockerfile: `frontend/Dockerfile.staging` (base directory = repository root, as production).
- Domain: `https://staging.leadvyne.com` (and a DNS record pointing it at the Coolify server).
- Environment variables, each ticked **Build Variable**:
  `STAGING_WORKER_URL`, `STAGING_APP_ORIGIN`, `STAGING_AUTHENTIK_CLIENT_ID` (step 3).
- Auto deploy on push: on.

### 8. First sign-in
Open the staging site and sign in with your normal account. The first sign-in creates an empty
**staging** account for that email. Set up demo clients there (for KMC: Admin → Edit client →
Custom dashboard → KMC, then Install KMC stages). Use made-up customers, never real phone numbers.

## Every day

1. Work on a feature branch (`kmc/receipt-fix`).
2. Open a pull request **into `staging`**. CI runs the tests on it.
3. Merge it: staging's Worker and site update on their own (a few minutes).
4. Test on the staging site.
5. Open a pull request from **`staging` into `main`**, review, merge: production deploys exactly as it
   does today.
6. Keep staging level with live: after a release, merge `main` back into `staging`.

A database change (new file in `cloudflare-worker/migrations/`) is applied to the staging database
on the staging deploy. Production keeps its current way of applying migrations.

## Limits (on purpose)
- WhatsApp, Instagram, Chatwoot and email sends are refused, so a send shows an error on staging.
  To test with a **test** WhatsApp number, add `graph.facebook.com` to a staging Worker **secret** named
  `STAGING_ALLOW_HOSTS` (a secret, because each deploy resets plain variables), use only demo leads with your own phone numbers, and remove it afterwards.
- Flowvyne isn't connected (no service binding). Billing is off unless Stripe test prices are added
  to `wrangler.staging.toml`.
- NocoDB and Authentik are the same servers as production (separate base, separate login app), so
  heavy testing adds a little load to them.
- A few emails and help texts written into the code name `app.leadvyne.com`.

## Remove staging
Delete the Coolify staging app, the Worker `leadvyne-api-proxy-staging`, every Cloudflare resource
whose name ends in `-staging`, the NocoDB staging base and user, the Authentik "Leadvyne Staging"
application, the three GitHub variables and the `staging` branch. Production is unaffected.

## Files
| File | What |
|---|---|
| `cloudflare-worker/wrangler.staging.toml` | staging Worker config (placeholders filled at deploy) |
| `cloudflare-worker/worker-staging-entry.js` | staging entry: production code + the guard |
| `cloudflare-worker/staging-guard.js` (+ `.test.js`) | table-id swap, blocked hosts, fail-closed |
| `cloudflare-worker/tools/staging-resources.sh` | creates `…-staging` resources, writes the deploy config |
| `cloudflare-worker/tools/staging-nocodb-map.mjs` | builds `STAGING_NOCODB_TABLE_MAP` (read-only) |
| `.github/workflows/deploy-staging.yml` | deploys staging from the `staging` branch |
| `frontend/Dockerfile.staging`, `frontend/nginx.staging.conf`, `frontend/tools/staging-build.sh` | staging site |
| `authentik/leadvyne-staging-blueprint.yaml` | staging login app |
