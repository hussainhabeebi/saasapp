# Releasing a feature: staging → one client → everyone

The rule: **nothing reaches clients without being tested on staging, and nothing reaches every
client at once.** Staging set-up: [STAGING.md](STAGING.md).

```
1 Build          feature branch, automatic tests
2 Staging test   the client's set-up copied to staging + made-up customers
3 Client check   big changes only: the client's staff try it on staging
4 One client     live, switched on for that one client first
5 Everyone       after a few quiet days, switched on for all
```

## 1. Build
- [ ] Work on a branch named for the change (`kmc/receipt-reprint`).
- [ ] Tests added or updated for it; `npm test` passes in `cloudflare-worker/` (and `frontend/` if pages changed).
- [ ] **A new feature is off unless a client's switch says on.** Use the account's settings, as the
      existing ones do: `custom_dashboard`, `ta_enabled`, `travel_crm_enabled`, `handover_enabled`,
      `ai_assistant_enabled`, … (Admin → Edit client). Fixes to what clients already have don't need
      a switch.
- [ ] A database change is a new file in `cloudflare-worker/migrations/` that only **adds** (new
      table or column), so the old code keeps working while the deploy rolls out.

## 2. Staging test
- [ ] Pull request into `staging`, merged; the **Deploy STAGING Worker** run is green.
- [ ] The client it's for is on staging with fresh settings:
      `staging-copy-client.mjs export --client <id>` then `push … --demo 20`.
- [ ] Tried on the staging site as that client: on a computer **and** on a phone.
- [ ] Tried as a team member (not the owner) if roles matter.
- [ ] Something that sends messages: it shows "blocked on staging", the expected outcome.
- [ ] Nothing else that client uses broke (open their usual pages once).

## 3. Client check (big changes only)
For a new screen, a changed workflow, money or receipts:
- [ ] The client's staff sign in to the staging site with their normal logins and try it.
- [ ] Their "yes" is written down: who, when, any changes asked for.

## 4. One client
- [ ] Pull request `staging` → `main`, reviewed and merged: production deploys as usual.
- [ ] Switch the feature on **for that one client** only.
- [ ] Watch for **2–3 days**: the client's messages, Admin → health / errors, the Worker logs.
- [ ] **Something wrong?** Switch it off for that client: instant, no redeploy. Fix it on staging,
      then start again at step 2.

## 5. Everyone
- [ ] Switch it on for the other clients it's meant for, a few at a time if it's big.
- [ ] Tell clients what's new (a short message or note in the dashboard).
- [ ] Merge `main` back into `staging` so the two stay level.

## Urgent fixes
A bug hurting clients now: fix branch → pull request into `staging` → a quick check on staging →
`staging` → `main`. Skip steps 3–5; don't skip staging.

## Undo
- A switched feature: switch it off.
- Anything else: revert the merge on `main` (GitHub → the merged pull request → **Revert**): that
  deploys the earlier code. Migrations only add, so the old code still runs on the new database.
