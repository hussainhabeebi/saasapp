# Runbooks — what to do when an alert arrives

Alerts reach the operator WhatsApp (`OPS_ALERT_WHATSAPP`, set in `cloudflare-worker/wrangler.toml`):
- instant alerts for platform errors, at most once an hour per kind of error;
- every day at 08:00 UAE, a summary of all accounts and one report per client.

Every client's Health Check shows the same signals under **Reliability (Service Targets)**. The
code is in `cloudflare-worker/ops-events.js` and `cloudflare-worker/reliability.js`.

| Alert / check | First look | Usual fix |
|---|---|---|
| **NocoDB not answering — circuit OPEN** | Admin → 🔔 Alerts (latest errors); open NocoDB (`NOCODB_BASE`) in a browser | Restart NocoDB or its database on the host. Bots keep replying from the D1 copy meanwhile. Leads created during the outage are copied back by `runPendingLeadsDrain` (every minute) once NocoDB answers. |
| **Scheduled job missed: …** | Cloudflare dashboard → Workers → leadvyne-api-proxy → Triggers / Logs | Check that the cron trigger still exists (a `wrangler deploy` with an edited `crons` list removes it), then look for an exception at the start of `scheduled()`. Redeploying from main restores the triggers. |
| **Scheduled job "…" — N task(s) failed** | The error text in the alert; Worker logs filtered to that time | Fix the failing task. The other tasks in the same run are not affected. |
| **Reply-time target** below 99% | Health Check → Response Time; Settings → Logs for slow chats | Usually a slow AI provider. Check its status page and switch provider or model in AI settings. A very long Knowledge Base also slows replies. |
| **Messages answered** below 99% | Settings → Logs (why each chat got no reply) | WhatsApp token expired → reconnect in Settings → Channels. AI errors → check the provider key and quota. |
| **Reply retry queue**: replies lost or waiting | Health Check item detail (last error) | Chatwoot down or its token revoked. Replies are retried for 2 hours and then dropped as stale. |
| **External services** errors | The item list shows which provider | Check that provider's status page. If only one account is affected, its own credentials are the cause (reconnect in Settings). |
| **Platform errors** on one account | The Health Check item list (grouped by kind) | Reproduce in that account. `FIXES.md` lists areas that have broken before. |

**Rolling back a bad deploy:** revert the merge commit on `main` and push. CI then redeploys the
previous Worker. In an emergency, Cloudflare dashboard → Workers → leadvyne-api-proxy → Deployments
→ Rollback works at once.

**Testing alerts:** Admin → Clients → 🔔 Alerts → *Send test alert* / *Send today's report now*.

## Lead backups (R2)

**Where:** Admin → Tools → Backups. The private R2 bucket `leadvyne-backups` holds
`leads/<date>/r<run>/client-<id>/part-NNNN.ndjson.gz` (one lead per line, all fields) and a
`manifest.json` per run (counts, sizes, SHA-256 per part, errors). Daily at the set UAE time when
auto backup is on; 30 days of runs plus the first run of each month for 12 months. Code:
`cloudflare-worker/backups.js`.

| Situation | What to do |
|---|---|
| "Lead backups" check fails / WhatsApp alert | Open Admin → Tools → Backups: a run "Done (some accounts missing)" lists each account and why (hover ⚠). Usually NocoDB not answering for an account not yet on Fast Leads — press **Back up now** once it's back. |
| Storage "not set up" | The deploy creates the bucket. If it can't (API token lacks R2 edit), add that permission to the `CLOUDFLARE_API_TOKEN` secret, or run `npx wrangler r2 bucket create leadvyne-backups` once, then redeploy. |
| Recover one account's leads | Admin → Backups → choose the account → **Download** on the run wanted. The file is `.ndjson.gz` (one JSON lead per line). Restore only what's needed: compare with the CRM, then re-create or patch those leads (never bulk-overwrite a whole account without checking what changed since). |
| Whole-database problem within 30 days | D1 Time Travel: note the current bookmark (`npx wrangler d1 time-travel info <db>`), then `npx wrangler d1 time-travel restore <db> --timestamp=<before the problem>`. It rolls the whole database back in place (later writes are lost; the noted bookmark undoes it). These files are the longer-term, off-database copy. |

## Signup on D1 (Phase 4A)

New clients (home-page signup and first-login provisioning) are created in **D1 first**
(`createClientD1First` in `worker.js`, `cmCreateLocal` in `clients-d1.js`):

- D1 gives the next client number: one above the highest ever seen — in the D1 client copy, in
  `leads_d1` / `conversations` (so a deleted client's number is never reused) and NocoDB's own
  highest Id when it answers. Stored in `clients_meta` (`max_id`).
- The account works at once (login, bot, WhatsApp setup read the D1 copy).
- The row is copied to NocoDB **with the same number** (`cmCopyCreate`): at signup if NocoDB
  answers, else from `clients_pending_creates` every minute (waits 1, 2, 4 … 60 min between tries).
  Saves to that client wait until the create is copied. The 20-minute sync never drops it.
- If NocoDB ignores a chosen number, the stray NocoDB row is deleted, a WhatsApp alert is sent,
  `clients_meta.nc_takes_id` is set to -1 and new signups go back to NocoDB-first while NocoDB
  answers (D1-first only while it's down). The affected client keeps working from D1.
- A number already used in NocoDB by another email is never overwritten: alert, client stays in D1.

Check what's waiting: `SELECT * FROM clients_pending_creates;` · reset the mode after fixing
NocoDB: `UPDATE clients_meta SET v=0 WHERE k='nc_takes_id';`

## Backups: checks, D1 tables and restore

- **What a full backup holds:** every account's leads (`leads/<day>/r<id>/client-<cid>/`) and
  every D1 table (`leads/<day>/r<id>/d1/<table>/part-NNNN.ndjson.gz`, one row per line with
  `_rowid`): client settings (`clients_mirror`), chats and messages, Fast Leads, orders,
  appointments, catalogue … Note the client rows include integration tokens: the bucket is private.
- **Drop alert:** each finished full run is compared with the previous one. Fewer accounts or
  > 5 % fewer leads, an account now empty, or an account down > 20 % → WhatsApp alert naming the
  accounts, a warning in Admin → Tools → Backups and in the health report. Deleted or archived on
  purpose → nothing to do.
- **Restore check:** once a month (and "Check a backup now") one random account's files are read
  back: every file present, checksum as recorded, every line that account's, count as recorded.
  A failure alerts and shows in the health report.
- **Restore one account:** Admin → Tools → Backups → choose the account → **↺ Restore** on a run.
  It first shows how many leads would come back, then adds only leads that are gone (not there by
  Id, and no lead with the same phone — merged duplicates are not "gone"), 200 per request.
  Existing leads are never changed. Leads without a phone are counted, not restored.
  Chats/settings restore is manual from the `d1/` files.

## Phase 4B: client saves D1-first

Every client-row save goes to the D1 copy first, then NocoDB (now, or from the queue when NocoDB is
slow/down): `patchClientFields`, the dashboard and Admin passthroughs, and any `ncFetch` PATCH to
the Clients table (caught in `ncFetch`; `direct:true` is only the copy's own sends). Admin → Clients
reads the list and single clients from D1. A NocoDB refusal (4xx) is shown and the copy goes back
to NocoDB's value. Edits made directly in the NocoDB UI reach the copy at the 20-minute sync.

## Leads: D1 only (Phase 4C, on by default)

For every account on Fast Leads, a lead's edits, deletes and new leads (also through the NocoDB
passthrough) are saved in D1 and copied to NocoDB in the background (`leads_d1_outbox`, ops
`patch` / `create` / `delete`). NocoDB is never asked first, so its refusals — HTTP 400, a column it
lacks (e.g. the Chats handover's `HandoverAt`, `SlaAlerted`), `ERR_DATABASE_OP_FAILED` — can't fail
a save. The copy sends only the fields NocoDB's table has; a refused copy is listed as failed in
Admin → Tools → Fast Leads and **D1 keeps the edit** (D1 is the real lead).

- Reads D1 can't answer yet still go to NocoDB and are listed under "Still going to NocoDB".
- Switch: Admin → Tools → Fast Leads → Switch off / on (`leads_d1_seq` key `d1_only`).
  `LEADS_D1_ONLY` in wrangler.toml overrides it: `0` = off, `1` = strict (those reads are refused too).
- Accounts not on Fast Leads yet are unchanged (NocoDB first).

## Phase 5A: health checks match D1

- **Database Connectivity:** D1 down is critical. NocoDB down for an account whose leads and
  settings are on D1 is `ok` with a note ("Backup copy not answering — your data is saved") and a
  WhatsApp ops alert (`reportOpsError`, once an hour) — no critical email to the client owner.
  Accounts not on Fast Leads yet: NocoDB down is still critical for them.
- **Reliability → External services:** NocoDB is listed as "Backup copy (NocoDB)" and never makes
  the check warn/fail.
- **Lead checks** (creation, assignment, contacts, reports, lead updates, duplicates) read the
  account's leads from D1 (`ldRecent`, `ldDuplicatePhones`), so they run while NocoDB is down.
- **Backup Copy** (new, information only): saves waiting to reach NocoDB and copies the team is
  looking at.

## Phase 5B: module tables D1 only (on by default)

For an account whose orders / products / email / catalogue / appointments table is on D1, a request
D1 can't answer is refused instead of reading or writing the NocoDB backup (Catalogue and
Appointments always worked this way). A copy NocoDB refuses (400/422) is sent once more with only
the table's columns; D1 keeps every field. Switch: Admin → Tools → Module tables
(`ecom_d1_settings` `d1_only`); `MODULES_D1_ONLY` in wrangler.toml overrides (`0` off, `1` on).
Lead copies NocoDB refused for a column it lacks are put back in the queue (`ldReviveFailed`).

## Phase 5C: sign-in and signup from D1 only

Once the D1 copy holds the client list — a complete 20-minute sync has run **at least once**
(`clients_meta.full_sync_at`, any age) or it holds 20+ clients — D1's answer is final (`cmTrusted`).
(Until 2026-12-24 it needed a complete sync in the last 24 h, so while NocoDB kept timing out sign-in
still asked NocoDB and failed with "Account lookup unavailable — NocoDB is not answering".)
- Sign-in, the home-page signup and first-time accounts never call NocoDB: the email lookup is D1
  only ("not in D1" = no account → a new account is made in D1, numbered after every client D1 has
  ever seen), and the new row is copied to NocoDB by the every-minute queue.
- Client lookups (`getClientByIdFresh`, `getClientByAuthentikEmail`) never wait for NocoDB; client
  saves waiting for NocoDB are sent by the every-minute job (`cmFlushAllPending`), not by reads.
- Before a complete sync (a fresh database), NocoDB is still asked, and a NocoDB failure still stops
  a brand-new account from being made (so nobody gets a duplicate).
- `CLIENTS_D1_ONLY=0` in wrangler.toml turns this off; `=1` forces it on.
- A client edited straight in the NocoDB screen reaches D1 at the next 20-minute sync.

## D1 "overloaded" errors (d1-guard.js)

D1 limits the work one database does in any 10-second window; past it, queries fail with "D1 DB is
overloaded. Too many resources consumed within a 10 second window". Such a query was refused before
it ran, so retrying is safe. `d1Guard(env)` wraps every D1 binding at each entry point (fetch, queue,
scheduled, Durable Objects): an overloaded query waits 0.3 s, 1 s, 2 s and tries again. Still refused
after that → the error reads "The database is busy for a moment — please try again in a few
seconds." (never D1's raw text). Other errors pass through unchanged.

Counts (retried / still failed) are kept per UAE day in KV (`d1busy:<day>`, not D1) and appear in the
08:00 ops WhatsApp report. Frequent "still failed" means the heavy jobs need lightening (backup D1
stage, duplicate merge, health checks, every-minute jobs) or chat messages need their own database.

### D1 load (Admin → Tools → D1 load)
`d1-guard.js` also counts every kind of query (numbers and text blanked): runs, rows read / written
(D1's own meta), time and "overloaded" refusals. Each server keeps its counts and stores them in KV
once a minute (`d1load:<UTC hour>:<server>`, kept 2 days); `/admin/d1-load?hours=2` adds them up. The
"Most rows read" list is what to fix first when D1 says overloaded.

Client saves never fall back to NocoDB when D1 is busy: the dashboard passthrough answers 503
`D1_BUSY` and the dashboard (`whenNotBusy`) saves again after 2 s and 4 s. A client read may use
NocoDB's copy while NocoDB is healthy (the bot keeps answering).

### D1 heaviest queries fixed (2026-12-24, from Cloudflare D1 → Queries)
- `UPDATE leads_d1_outbox SET claim…` — 68 % of D1 time, 4.5B of 6B rows read a day (≈2.2M rows per
  run): a correlated NOT EXISTS over the whole copy queue on every drain. Replaced by `ldPickDue`
  (due rows from the (status, next_at) index, ≤ 200, per-lead order checked in code) and the drain
  doesn't run while NocoDB is marked down.
- `SELECT … FROM ip_msgs WHERE wamid=?` — 224M rows a day: the unique index on wamid is partial
  (`WHERE wamid<>''`), which SQLite only uses when the query says so; now `AND wamid<>''`.
  Rule: a query on a column with a partial `<>''` index must repeat that condition.
Check D1 → Queries (sort by Rows read) after a day: rows read should fall from ~6B to ~1B a day.

## Phase 6A: scheduled NocoDB copy (nc-copy.js)

Everything lives in D1; NocoDB is a backup copy. Changes for NocoDB wait in four queues
(`leads_d1_outbox`, `ecom_d1_outbox`, `clients_pending_writes`, `clients_pending_creates`) and are
sent **only in a copy window** — nightly 01:30 UAE by default (wrangler `NC_COPY_MODE="scheduled"`),
weekly / fortnightly / live / off from Admin → Tools → NocoDB copy, or **Copy now**. Outside the window
nothing is sent to NocoDB, so a slow or locked NocoDB (it runs on SQLite) no longer touches the CRM.

- The every-minute cron (`ncCopyTick`) opens the window when due, sends while it is open, and closes it
  when all four queues are empty or after 4 h (whatever is left waits for the next copy).
- Pulls from NocoDB (client list sync, lead reconcile) are unchanged — something outside Leadvyne
  (n8n) may still write there.
- The 08:00 ops report shows "NocoDB copy (nightly): last finished … · N change(s) waiting".
- Mode `live` = every save copied at once, as before. A setup with neither the Admin setting nor
  `NC_COPY_MODE` behaves as live.

### Lead lists sorted by Date (2026-12-25)
The dashboard loads an account's leads `sort=-Date` in pages (100, then 1,000). Date was inside
`data_json`, so every page made D1 read and sort all the account's leads (a temp b-tree) plus a full
COUNT. Now `leads_d1.lead_date` (indexed with client_id, filled once for existing leads, kept on every
write) serves the sort straight from the index (`COVERING INDEX`, no temp sort); Id / CreatedAt /
UpdatedAt / Date sorts are index-friendly (leads without a Date come last); list totals are cached for
15 s per server (cleared on writes) and the last page is a short page.

## Analytical Home (home-summary.js, home-insights.js)

Home shows one small summary instead of the full lead list: `GET /home/summary` → tiles (new today
vs same day last week, this month vs last, won, open / hot, follow-ups due / overdue, chats waiting,
6-month conversion), the last 6 months month by month (leads / won / lost, sources), outcome and
pipeline pies, team, hot / follow-up / newest lists. Built from one compact read of the account's
leads in D1, stored in `home_snapshots` and reused for 6 h ("Refresh" rebuilds at most every 10 min);
staff get their own leads only; `{ready:false}` (leads not on D1 yet) → the old Home.

The dashboard keeps it in localStorage (`lv_home_snap_<client>_<email>`), draws it at once, and asks
the Worker once per session when online — not live, not on a timer. With an overview saved on the
device, Home never downloads the lead list (`_leadsNeeded` in dashboard.html): the first other page,
or a lead opened from anywhere, loads it as before. The first open after the update still loads
leads once (no saved overview yet). Travel accounts land on their own Travel Home (unchanged).

## Light lead refresh (GET /leads/changes, dashboard _leadsDelta)

After one full read of the lead list, the dashboard's refreshes (60 s poll past the 5-min cache,
live updates, back to the tab) ask `GET /leads/changes?since=<cursor>` for the ids written / removed
since the last check, then fetch only those leads by Id through the normal lead list (so staff
visibility applies: an id asked for but not returned leaves that person's list). D1 marks each write
in `leads_d1.changed_at` (indexed per account) and each delete in `leads_d1_removed` (kept 7 days).
The full read still runs at first open, every 30 minutes, and when the Worker answers `{full:true}`
(over 1,500 changes, cursor older than ~a week, account not on D1, D1-only mode off). A busy server
(5xx / timeout) leaves the list as it is until the next refresh — never a full reload.

## D1 speed-ups (Admin → Tools → D1 load → "Speed-ups")

From D1 Queries, 2026-12-27 (top 7 ≈ a third of rows read):
- **Leads account index** `idx_leads_d1(client_id)`: "this account's leads in Id order" (reports,
  recruitment backfill, re-processing a new lead, unsorted lists) sorted every lead of the account
  for each page (26 rows read per row returned). Built only 01:00–05:00 UAE by the every-minute cron
  (D1 is briefly busy while it builds); switching it off drops it at once. Plans of the other lead
  queries (by date, phone, chat, stage, owner, changed-since, Home summary) are unchanged.
- **Chats counters**: one pass over the open chats for every sidebar breakdown (was six queries),
  reused per account + view until a counted field changes — `conv_counts_ver`, bumped by triggers
  on `conversations`, so every write path counts. Off → the earlier six queries, nothing reused.
- **Leads by Id** (`(Id,in,…)` / `(Id,eq,N)`) compare the primary key plainly (no CAST), so the
  light refresh looks leads up directly instead of checking every lead of the account.
Switches live in KV `d1tune` (read every 30 s per server).

## Catalogue / module saves hitting NocoDB ("database is locked", "NocoDB did not answer")

A module table (Catalogue ta_*, orders, Appointments, Email) is on NocoDB until its copy to D1
finishes ("backfilling"), so saves made meanwhile go to NocoDB. Since 2026-12-28:
- An account with nothing of that table in NocoDB (every new / trial account) switches to D1 the
  moment the copy starts (Catalogue opening runs it) — no two passes, no cron wait.
- The 15-minute Catalogue sweep works per table, so tables added to an account later (Visas, Cars,
  fares) move to D1 too.
- Every Worker request to NocoDB retries "database is locked" / SQLITE_BUSY three times (0.4 s,
  1.2 s, 2.5 s) before the error is shown.
- 📦 Catalogue with NocoDB not answering when its copy would start (or an account stuck at the
  start of its copy): D1 takes over at once (opening Catalogue runs a copy step), and `late_copy=1`
  adds NocoDB's older rows in the background once it answers (15-minute cron, ecLateCopyStep) —
  insert only: rows D1 has (same id, or a NocoDB copy of a D1 row via nocodb_id / fast_ecom_id)
  are skipped, nothing is overwritten or deleted. Until then, older items of such an account don't
  show. Admin → Tools → Module tables shows state and last error.

## Phase 6B-1: no live NocoDB for layouts and column adds; "Still using NocoDB" count

- **Count**: every request reaching NocoDB passes ncHttp and is counted (nc-usage.js) by source
  (`page:<file>` from the /nocodb passthrough, `server:…` / `server` for the Worker's own jobs),
  method, path kind (ids blanked; leads / clients tables named) and outcome (ok, http_<n>, timeout,
  fast_fail = breaker open). KV `ncuse:<hour>:<isolate>`, flushed once a minute; Admin → Tools →
  "Still using NocoDB" (GET /admin/nc-usage?hours=24). Goal: no `page:` rows.
- **Table layouts** (passthrough GET meta/tables/:id, meta/bases/:b/tables): answered from D1
  `nc_meta_copy`, refreshed behind the answer when older than 10 min and NocoDB is healthy. First
  read of a path goes to NocoDB once and is kept.
- **Column adds** (passthrough POST meta/tables/:id/columns|fields): already known → OK; NocoDB tried
  for ≤ 5 s; a real 4xx refusal is shown as before; NocoDB down / locked / timing out → kept in D1
  `nc_pending_columns`, shown in the layout copy (`pending:true`) and accepted by the D1 lead store,
  then sent by the 15-minute run (ncColumnsFlush; "already exists" counts as sent).

## Customer photo reading (off by default)

The bot reads a customer's photo with AI only when Admin switched it on for that account
(Admin → Edit client → "Read customer photos with AI", field `image_read_enabled = 'Yes'`,
POST /admin/image-read). Off (default, from 2026-12-29): no download, no AI call — the bot gets
ENGINE_IMAGE_OFF_NOTE and asks the customer what the photo is; the team still sees it in Chats.
Staff-started photo features (cleaning photos, expense receipts, ID scan) are not affected.
Why: account 144's photos were read on the shared Claude key (`image-read` in ai_usage_daily).
