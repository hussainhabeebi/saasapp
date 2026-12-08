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
