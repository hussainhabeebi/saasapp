# Fixes Log

A chronological record of real, production-observed bugs fixed in this repo — what broke, what
changed, and why it must not be casually reverted. This is the index; the full reasoning for each
fix also lives as an inline comment right above the code it touches (this repo's existing
convention) — read that for the complete story, use this file to find it and to check "has this
area already burned someone before" before you start editing.

**Rule: before modifying any function or file listed below, read its entry first.** If your change
would undo what's described here, you're about to reintroduce a bug a real customer already hit.

Automated coverage for the entries below: `cloudflare-worker/worker.test.js` (`npm test` from
`cloudflare-worker/`) and `frontend/tests/*.spec.js` (`npm test` from `frontend/`, needs
`npx playwright install chromium` once). Both run in CI on every PR — see
`.github/workflows/ci.yml`.

---

### 1 — [backend] Anti-loop threshold tightened from 3 identical replies to 2
**Area:** `engineGetLeadState` (`cloudflare-worker/worker.js`)
**Broke:** A WhatsApp customer got the exact same scripted reply sent 3 times in a row before the
bot's loop detector escalated to a human — detection itself required 3 identical assistant replies
to already be in `ConvHistory` before the *next* turn would force a handover.
**Fix:** Requires only 2 identical replies now, halving how many duplicates a stuck customer sees.
**Don't revert:** Raising this back to 3 (or higher) directly increases how many duplicate replies
a real customer sees before the bot gives up and hands off.

### 2 — [backend] Ecom FAQ: stop repeating clarifying questions, ground options to catalog
**Area:** `engineBuildFaqSystemPrompt`, ecommerce branch (`cloudflare-worker/worker.js`)
**Broke:** A customer asked about "REPOSE" (a brand with several models), got asked "which model?",
replied "any"/"only 1" (real answers, not a model name), and got the identical clarifying question
back twice more instead of a recommendation.
**Fix:** Added an explicit instruction: if the customer's reply to a product-choice question is a
vague non-answer, stop asking and recommend one real catalog product instead. Also: never name an
option that isn't literally in the catalog.
**Don't revert:** Removing this reintroduces the exact repeat-question loop for every industry using
the ecommerce FAQ branch.

### 3 — [backend] Ecom: send product description on any product match, not just on explicit ask
**Area:** `engineMaybeSendProductDescription`, `handleEngineWebhook` (`cloudflare-worker/worker.js`)
**Broke:** The verbatim product Description field only ever sent when the customer's own wording
matched a keyword regex ("more details", "full description", etc.), with no dedup — inconsistent
and easy to never trigger at all.
**Fix:** Now sends whenever a product is confidently matched (same trigger the photo/media bundle
uses), capped to once per (lead, product, calendar day) via the same
`engineClaimProductImageForToday` claim the photo already uses.
**Don't revert:** Reintroducing the keyword gate silently stops the description from ever reaching
most customers, since "tell me about X" rarely contains the exact regex keywords.

### 4 — [backend] Ecom: description sent before the photo/media bundle, not after
**Area:** `handleEngineWebhook`, order-detection branches (`cloudflare-worker/worker.js`)
**Broke:** The description (fix #3) was appended at the very end of the turn, after
testimonials/promos — arriving well after the photos/audio/video/PDF it's supposed to introduce.
**Fix:** Moved inline, sent immediately before the extra-media bundle at each order-detection
branch — customer now sees description → images → audio → video → PDF, in that order.
**Don't revert:** Moving the description send back to end-of-turn re-separates it from the media it
describes.

### 5 — [backend] WhatsApp list rows: carry the untruncated label in a description field
**Area:** `engineSendChatwootQuickReply` (`cloudflare-worker/worker.js`)
**Broke:** A long option name ("Semi Medicated Orthopedic Mattress") truncates to "Semi
Medicated…" in the 24-char WhatsApp list-row title limit — a hard platform cap, not something this
app can raise.
**Fix:** WhatsApp list rows (not plain reply buttons) carry a separate ~72-char `description` line;
whenever a title is actually truncated, the fuller text now goes there too.
**Don't revert:** `engineTruncateButtonTitle`'s cap (20 for buttons, 24 for lists) is a real Meta
API limit — do not raise it; a payload exceeding it gets silently rejected by Meta, not gracefully
truncated.
**Tested:** `worker.test.js` → `engineTruncateButtonTitle`.

### 6 — [backend] Deterministic quick-reply tap resolution
**Area:** `handleEngineWebhook`, right after `engineResolveUserText` (`cloudflare-worker/worker.js`)
**Broke:** Several quick-reply call sites gave an item a `value` longer/different from its
necessarily-short `title` (e.g. title `"🛒 Order this"`, value `"I want to order <full product
name>"`), assuming `value` is what a tap sends back. It isn't — WhatsApp/Chatwoot echoes the
tapped item's **title**. A tap landed as just the short title, leaving the AI to re-guess a
product from a fragment, unreliably.
**Fix:** `engineBuildLeadUpsertBody` already records each turn's own quick-reply `options`
(title+value) onto its ConvHistory entry — a reply that exactly matches one of the *previous*
turn's option titles now gets swapped back to that option's fuller `value` before
`detectOrderSignal`/`engineClassifyIntent` ever run.
**Don't revert:** Without this, every quick-reply flow degrades to hoping the AI classifier
correctly re-infers intent from a bare, truncated title.

### 7 — [backend] Deterministic brand-level picker
**Area:** `detectOrderSignal`, category-enquiry branch of `handleEngineWebhook`
(`cloudflare-worker/worker.js`)
**Broke:** A category with multiple brands (Mattress: Cloudnine Hybrid / PEPS / REPOSE) had no
deterministic path for the brand itself — a bare brand name has no `category` for the classifier to
key off, so it fell to the free-form FAQ LLM, which doesn't reliably attach buttons. Real failure:
"Are you interested in Cloudnine Hybrid, or PEPS or REPOSE?" as plain text, and a bare "REPOSE"
reply afterward getting a generic FAQ answer instead of a model list.
**Fix:** `detectOrderSignal` now also recognizes a bare brand name from context; a category with
2+ real brands offers them as a tappable picker first, then the existing variant/model picker runs
against just that brand's products.
**Don't revert:** Removing the `brand` field from `detectOrderSignal`'s schema silently drops this
entire path back to the free-text failure mode.

### 8 — [backend + frontend] Qualifying questions can have real tappable choices
**Area:** `engineQualQuestionOptions`, `handleEngineWebhook`'s `qualify`/`qualify_next` routes,
`engineBuildNativeFormFlowJson` (`cloudflare-worker/worker.js`); qualifying-questions editor
(`frontend/dashboard.html`)
**Broke:** A business-configured qualifying question phrased as a choice ("Do you need a mattress,
a wooden bed, or something else?") had no way to become buttons — `qual_questions` entries only
ever supported `{text, optional}`, no structured choices.
**Fix:** Entries can now carry `options: string[]`; `dashboard.html` gained a "Choices" field
(comma-separated, blank = unchanged free-text behavior) per question. When set, both qualifying
routes send it as a real picker; Native Forms renders it as a `RadioButtonsGroup` instead of a
`TextInput`.
**Don't revert:** Removing the `options` field from the qual_questions shape, or the Choices input
in the editor, silently breaks any client who has configured one.
**Tested:** `worker.test.js` → `engineQualQuestion*`, `engineRouteFlow` qualify_next; `frontend/tests/qual-questions.spec.js`.

### 9 — [backend] Fix: stored quick-reply options didn't match what was actually sent
**Area:** `engineSendChatwootQuickReply` and all 7 of its call sites (`cloudflare-worker/worker.js`)
**Broke:** The send function computed its own truncated/deduped `{title, value}` list internally
but never returned it — every call site stored its **own pre-truncation** `items` as
`routing.quickReplies`. A long title got stored one way (full label) while WhatsApp displayed and
echoed back the truncated version — fix #6's tap resolution could never match, so a tap on "Semi
Orthopedic…" re-sent the whole picker instead of resolving that product.
**Fix:** `engineSendChatwootQuickReply` now returns what it actually sent (or `null` on any
fallback-to-plain-text path); every call site sets `routing.quickReplies` from that return value.
**Don't revert:** Any call site that goes back to building its own `items` for `routing.quickReplies`
independently of this function's return value reopens the exact mismatch.

### 10 — [backend] FAQ: extract plain-English choice questions when OPTIONS: marker is missing
**Area:** `engineExtractPlainOptionsFromReply`, FAQ dispatch in `handleEngineWebhook`
(`cloudflare-worker/worker.js`)
**Broke:** The `OPTIONS:` marker is the FAQ LLM's own choice to tag a reply as a menu, and it
doesn't reliably remember to — even for the exact "skincare, wellness, or diet plan options
today?" phrasing given as the textbook example in its own instructions. Sent as plain prose with
nothing to tap.
**Fix:** A small, focused classification call reads the already-generated reply and extracts a
plain-English "X, Y, or Z?" question into option labels — any industry, last resort only, gated
behind a cheap `?`/`؟` pre-check so most non-question replies skip the extra call entirely.
**Don't revert:** Removing this drops button coverage back to "only when the AI remembers the
marker," which real testing showed is unreliable.

### 11 — [backend] value length cap, qual-option localization, extraction for unconfigured questions
**Area:** `engineSendChatwootQuickReply`, `engineLocalizeOptions`, `qualify`/`qualify_next` routes
(`cloudflare-worker/worker.js`)
**Broke three things:**
1. `value` becomes a list row's/button's own `id` in the real Meta payload (200/256-char limits) —
   several callers deliberately build a longer `value` than the title (e.g. "I want to order
   \<full product name\>"), so an unusually long product name was an uncapped risk of silent Meta
   rejection.
2. A client's own `qual_questions[i].options` were typed once in the business's language, same as
   the question text (already localized) — the choices weren't.
3. The *original* Cloudnine Beddings failure was never actually closed: `qual_questions[0]` was
   phrased as a choice but never had `options` filled in (it's opt-in/manual, predates the field).
**Fix:** (1) `value` capped at 200 chars, same defensive treatment as `title`. (2)
`engineLocalizeOptions` batches every option through one translation call. (3) Both qualifying
routes fall back to fix #10's extraction on the actual text about to be sent whenever no
`options` are configured.
**Don't revert:** Removing the `value` cap reopens a silent-rejection risk; removing the
extraction fallback reopens its original failure. **Superseded in part by fix #19:**
`engineLocalizeOptions` (point 2 above) was later removed entirely — translating button/list
*titles* into the customer's language turned out to cause a worse problem (a non-English tap reply
can get silently rejected by Chatwoot's own inbound webhook). The question *text* is still
localized as this fix intended; only the tappable option labels are no longer translated.

### 12 — [backend] Fix Malayalam (and other complex-script) button taps never resolving
**Area:** Tap-resolution comparison in `handleEngineWebhook`, collision check in
`engineSendChatwootQuickReply` (`cloudflare-worker/worker.js`)
**Broke:** A tap on a translated (fix #11) Malayalam option never resolved, even though the tapped
title was visibly, correctly displayed and identical to what was sent. Complex scripts can encode
the exact same visible text as different Unicode code point sequences (precomposed vs. decomposed
conjuncts/vowel signs) — a plain string comparison sees those as different strings. Invisible with
English/Latin text.
**Fix:** Both comparisons call `.normalize('NFC')` on each side before comparing.
**Don't revert:** Removing the `.normalize()` calls silently breaks every non-Latin-script quick
reply again, in a way that won't show up in English-only testing.

### 13 — [backend] Detect near-duplicate bot replies, not just byte-identical, for anti-loop
**Area:** `engineTextSimilarity`, `engineGetLeadState`'s `looping` check
(`cloudflare-worker/worker.js`)
**Broke:** A customer replied "yes" to a product pitch ending in a question; the FAQ LLM
regenerated essentially the same pitch/question with slightly different wording each time. Fix
#1's loop detector required byte-identical text, which AI-generated text almost never is even when
saying the same thing — it never fired; this specific, common failure had **zero** safety net.
**Fix:** `engineTextSimilarity` (cheap word-overlap ratio, no extra LLM call) — `looping` now fires
at ≥70% similarity instead of requiring exact equality.
**Don't revert:** Reverting to exact-equality-only silently removes loop protection for the most
common real-world case (reworded AI repeats), while looking identical to fix #1 in a diff.
**Tested:** `worker.test.js` → `engineTextSimilarity`, `engineRouteFlow` anti-loop escalation.

### 14 — [backend] Root-cause prompt fix + proactive alerting for loop escalations
**Area:** `engineBuildFaqSystemPrompt` (shared instructions), `engineRouteFlow`'s `loopDetected`,
`handleEngineWebhook`/`handleInstagramWebhook` (`cloudflare-worker/worker.js`)
**Broke:** Fix #13 is a safety net for *after* a loop starts — it doesn't stop one from starting.
Every fix in this entire log started from a business owner manually screenshotting a stuck
conversation; by the time that happens, other customers may have hit the same thing silently.
**Fix:** Two additions, at two different levels — (1) a new shared FAQ instruction: if the model's
own previous message asked permission to share more ("would you like to know more?") and the
reply is a plain affirmative, give the details instead of repeating the offer. (2) `engineRouteFlow`
returns `loopDetected` (purely additive — never folded into `humanReason`, which already has
specific meaning elsewhere); both webhook handlers report it to the existing `reportOpsError`
operator channel (Slack/email) whenever it fires.
**Don't revert:** Removing the prompt instruction reopens the specific, common way loops start;
removing the alert means loops go back to being invisible until someone screenshots one. **Needs
`OPS_ALERT_WEBHOOK_URL` and/or `OPS_ALERT_EMAIL`/`RESEND_API_KEY` actually set** to deliver — check
this is configured, not just that the code is present.
**Tested:** `worker.test.js` → `engineRouteFlow` anti-loop escalation (`loopDetected`).

### 15 — [backend] Retry a near-duplicate reply before it's ever sent, not just after
**Area:** `engineCallLlmAvoidingRepeat` (new), its 5 call sites in `handleEngineWebhook`/
`handleInstagramWebhook` (FAQ/ecom_faq/travel_faq/saas_faq route, objection route, product-enquiry
route) (`cloudflare-worker/worker.js`)
**Broke:** Fix #14's prompt instruction is a request, not a guarantee — the exact same Wellness
Virtue case recurred after #14 shipped: "would you like to know more?" → customer says "ok" →
essentially the same pitch/question comes back. Fix #13's `looping` flag can only detect this
*after* both near-duplicate messages already exist in history (it looks backward at the START of a
turn), so it can escalate on the 3rd customer turn but can't stop the 2nd bot message — the one the
customer actually sees repeated — from going out in the first place.
**Fix:** `engineCallLlmAvoidingRepeat` wraps `engineCallLlm`: generate the reply, compare it against
the bot's own immediately-preceding message with `engineTextSimilarity` (same ≥0.7 threshold as fix
#13's `looping`), and if it's a near-duplicate, retry once with an explicit instruction quoting the
rejected text and demanding new information or a different question. Fully fail-open — any retry
failure just falls back to the original reply rather than blocking the turn.
**Don't revert:** This is the only check that runs *before* a reply is sent, not after — removing it
reopens the specific recurring failure #13/#14 were both written to close, even with both of those
still in place.
**Tested:** `engineTextSimilarity` (the comparison it relies on) already covered in
`worker.test.js`; `engineCallLlmAvoidingRepeat` itself calls the network (Gemini/OpenRouter) and is
intentionally left out of the pure-logic suite, consistent with this file's existing scope.

### 16 — [backend] Diagnostic logging for an unresolved quick-reply tap
**Area:** Tap-resolution block in `handleEngineWebhook`, right where fix #12's comparison runs
(`cloudflare-worker/worker.js`)
**Broke (a gap, not a bug):** "The button tap didn't do anything" was reported multiple times
(fixes #6, #9, #12 all came from this same class of report), and each time there was no way to
tell, from a screenshot alone, whether the tap (a) reached this webhook but didn't match any
offered option, or (b) never reached Chatwoot/this webhook at all — those two failure modes need
completely different fixes (one is a bug in this repo, the other is a Chatwoot/Meta delivery
issue outside it), and guessing which one happened wastes a round of speculative fixes.
**Fix:** Whenever a picker was just shown and the reply doesn't match any of its options (even
after fix #12's normalization), log it (`engine_event_log`, reason `quick-reply-not-matched`,
Settings → Logs) — diagnostic only, never blocks or alters the turn. If a report comes in and
**nothing** appears in Settings → Logs for that phone/time (not even this entry), the problem is
upstream of this codebase — check Chatwoot's own conversation view and Meta's delivery logs next,
not another code fix here.
**Don't revert:** Removing this reopens the exact "which layer failed?" guessing game.

### 17 — [backend] "✓ Replied" in Settings → Logs didn't mean the message was actually delivered
**Area:** `engineSendChatwootReply`, `engineSendChatwootImageReply`, `engineSendChatwootAudioReply`,
`engineSendChatwootQuickReply`, `engineDeliverReply` (`cloudflare-worker/worker.js`)
**Broke:** Following up on fix #16's diagnostic: a real case where a customer's tap genuinely
reached the engine (a `✓ Replied / ecom_faq` row was logged, matching timestamp, 8.4s round trip)
but nothing arrived on WhatsApp. Root cause: `engineLogAnalytics` (the source of every "Replied"
row) is called **unconditionally** at the end of a turn, regardless of whether the actual Chatwoot
send succeeded — every one of the 4 send functions already caught its own failures and reported
them to `reportOpsError` (operator-only Slack/email), but that's invisible in the client-facing
Settings → Logs a business owner actually checks. Same gap for `bot_reply_disabled='Yes'`
(Settings → Bot Auto-Reply off): `engineDeliverReply` intentionally suppresses the send for that
client, but the turn still finishes and still logs "Replied."
**Fix:** All 4 send functions now return `true`/`false` reflecting whether something actually went
out (not just "didn't throw"), and log a specific reason to `engine_event_log`
(`send-failed`/`send-skipped-no-setup`/`bot-reply-disabled`) whenever they don't deliver — visible
in Settings → Logs right alongside (not instead of) the still-present "Replied" analytics row, so a
business owner can now see *why* nothing arrived instead of just seeing an unexplained "Replied."
`engineSendChatwootQuickReply` distinguishes `false` (nothing delivered at all) from `null` (fell
back to plain text successfully — not a failure, just not buttons) so its existing
`routing.quickReplies` contract (fix #9) is unaffected.
**Don't revert:** Making these functions return `undefined` again (or dropping the `logEngineSkip`
calls) silently brings back "Replied" as an untrustworthy signal — this was a real, confirmed cause
of at least one "button didn't do anything" report, not a hypothetical.
**Not yet done:** `engineLogAnalytics`'s own `IsError` field still doesn't reflect delivery failure
— it's a separate, larger change (threading a success signal through ~15 different reply-dispatch
branches in `handleEngineWebhook`) that was deliberately scoped out here to ship the diagnostic
value now at low risk. The new `logEngineSkip` rows are the actual fix; "Replied" itself is still
just "didn't crash," so keep reading both columns together.
**Tested:** `worker.test.js` → `engineSendChatwootReply` return value (mocked `fetch`).

### 18 — [backend] The rate limiter measured time since the bot's own reply, not since the customer's message
**Area:** Rate-limit check in `handleEngineWebhook`, `engineGetLeadState`, `engineBuildLeadUpsertBody`
call site (`cloudflare-worker/worker.js`)
**Broke:** With Bot Auto-Reply confirmed on and no `quick-reply-not-matched` or `send-failed` row in
Settings → Logs for the tap (ruling out fixes #16 and #17), some button taps still got zero
response. Root cause: the rate limiter compared `Date.now()` against `LEADS.LastMsgAt`, but
`LastMsgAt` is stamped with "now" unconditionally at the end of **every** turn — including the
bot's own reply, which real logs show taking 8+ seconds (LLM + NocoDB round trips). So the clock
this check measured was "time since the last activity of either party," not "time since the
customer last wrote in." A customer tapping a quick-reply button they're already looking at (no
typing needed, often well under the 4s default `rate_limit_ms`) could land inside the cooldown
window the bot's *own* prior reply had just reset, and get silently skipped
(`rate-limited` in `engine_event_log`) with nothing sent — this matches "Bot replay on but some
replays from button not reaching to Bot or Chatwoot" exactly.
**Fix:** Added `LEADS.LastCustomerMsgAt`, a separate column stamped only from the customer's own
message arrival time (`startMs`, captured at the very top of `handleEngineWebhook`, before any
LLM/NocoDB work) — never from the bot's reply. `engineGetLeadState` now returns
`lastCustomerMsgAt`, and the rate-limit check reads that instead of `lastMsgAt`. `LastMsgAt` itself
is untouched and still reflects the most recent activity for any other code that relies on it.
**Don't revert:** Switching the rate-limit check back to `state.lastMsgAt` reopens the exact race:
the bot's own reply resets the clock the customer's immediate next tap gets measured against.
**Not yet done:** No direct unit test — the check lives inline in `handleEngineWebhook`, which
isn't a pure/exported function. If it's ever extracted, add a test asserting the rate limit is
measured against the customer's last message time, not the bot's.

### 19 — [backend] Button/list titles were translated into the customer's language — WhatsApp echoes them back on tap
**Area:** `engineBuildFaqSystemPrompt`'s OPTIONS: instruction, `engineExtractPlainOptionsFromReply`,
the `qualify`/`qualify_next` routes in `handleEngineWebhook`, `engineLocalizeOptions` (removed)
(`cloudflare-worker/worker.js`)
**Broke:** A Chatwoot server log showed a genuinely different failure mode than fixes #16-#18: a
plain-typed Malayalam text message from a customer was rejected outright by Chatwoot's own inbound
WhatsApp webhook with `Filter chain halted as :verify_meta_signature!` → `401 Unauthorized` — never
even reaching this engine, let alone the bot or CRM. The exact same phone number's ASCII `"Hi"`
moments earlier passed the same check fine, and the same failure reproduced for an unrelated
client/account too, pointing at something in front of the whole Chatwoot deployment (proxy/WAF/CDN)
mishandling non-ASCII UTF-8 request bodies specifically — outside this repo, not fixable here.
What IS controllable from this side: WhatsApp echoes a button/list item's exact `title` back as the
message body when a customer taps it. Every Malayalam-language quick-reply button this engine had
ever sent (qual_questions options translated via `engineLocalizeOptions`, and FAQ-route OPTIONS:
menus the LLM wrote directly in the customer's language) turned a tap into exactly the kind of
non-ASCII inbound webhook body that trips this bug — a very plausible explanation for every "button
tap didn't do anything" report involving Malayalam specifically.
**Fix:** Button/list titles are now pinned to English everywhere they're built, regardless of the
customer's detected language — only the surrounding message *text* (the question itself) stays
localized: (1) `engineLocalizeOptions` (translated configured qual_questions options into replyLang)
removed entirely — `firstQOptions`/`qualNextOptions` are sent as configured, untranslated; (2) both
qual-question extraction-fallback call sites (`engineExtractPlainOptionsFromReply`) now read the
pre-localization English source text (`firstQ` / the next question's pre-localization text) instead
of the already-localized `sentText`; (3) `engineExtractPlainOptionsFromReply`'s own LLM prompt now
explicitly requires English output regardless of the input reply's language, fixing the FAQ route's
extraction fallback too; (4) `engineBuildFaqSystemPrompt`'s OPTIONS: instruction now tells the model
to write option labels in English even while writing the rest of the reply in the customer's
language.
**Don't revert:** Re-adding a translation step for button/list titles (or reverting the FAQ
system prompt's OPTIONS: instruction back to "in the customer's language") reopens this exact class
of silently-dropped tap. If a genuinely localized button label is wanted again, it needs a real fix
on the Chatwoot/infra side (why non-ASCII inbound webhook bodies get 401'd) first — this fix is a
mitigation for the button/tap subset of the problem, not a cure; free-typed non-English text
messages (not button taps) are unaffected by anything in this repo and will keep failing until the
infra issue is fixed.
**Tested:** `worker.test.js` → asserts `engineBuildFaqSystemPrompt`'s OPTIONS: instruction requires
English labels (and that the old "customer's language" wording is gone), and that
`engineExtractPlainOptionsFromReply`'s own LLM prompt does the same (mocked `fetch`).

### 20 — [backend] Durable customer facts, not just raw transcript + a summary
**Area:** `engineMaybeExtractCustomerFacts`, `engineCustomerFactsBlock` (new), `engineGetLeadState`'s
`customerFacts`, both lead-upsert call sites in `handleEngineWebhook`/`handleInstagramWebhook`
(`cloudflare-worker/worker.js`)
**Broke:** Nothing broke — this is the requested follow-up to #13-#15: "memory like a human" and
"connection between each chat." Before this, the only durable memory was raw ConvHistory (last 40
turns) and `ConvSummary`, a rolling prose summary that only ever runs once a conversation crosses 40
messages — the vast majority of real conversations never do, so most customers got no durable memory
at all beyond the raw recent-turns window. A human rep doesn't re-read a transcript before replying —
they recall specific facts (allergies, budget, preferred language, "already told them X") instantly.
**Fix:** `engineMaybeExtractCustomerFacts` runs every 6 turns starting almost immediately (not gated
behind the 40-turn threshold), re-reading the last 20 messages, merging with whatever was already
extracted (so a later contradiction updates/drops a fact instead of both coexisting), and persists a
capped JSON array of short fact strings in a new `Customer Facts` lead column (self-healing, same
pattern as `ConvSummary`/`OrderCollect`/`Last Product Sku`). `engineCustomerFactsBlock` injects a
"## What We Know About This Customer" section into all three reply prompts (FAQ/objection/enquiry),
paired with an explicit instruction not to ask for or repeat what's already known there. Because this
lives on the same lead row as `ConvHistory`, it survives a Resolve/Reopen cycle and an opt-out/resub
(neither clears it) — continuity across separate conversation sessions on the same channel, without
needing new infrastructure.
**Known limitation:** This does not unify identity *across channels* — a customer on WhatsApp and
Instagram to the same business is two separate lead rows (keyed by phone vs. IgId) with no shared
identifier to merge them on; that would need the customer to provide a matching identifier (email/
phone) in some form, which isn't reliably available today.
**Don't revert:** Removing this reopens the exact "memory like a human" gap this session's fixes were
building toward, and weakens the anti-repeat instructions in the FAQ/enquiry/objection prompts, which
now lean on it to know what's already been established.
**Tested:** Not covered in `worker.test.js` — `engineMaybeExtractCustomerFacts` calls the network
(same reasoning as #15's `engineCallLlmAvoidingRepeat`); `engineCustomerFactsBlock` is a small pure
formatter without its own documented failure case, consistent with this file's per-bug (not
per-helper) test scope.

### 21 — [backend] Reject a hallucinated link before it's ever sent
**Area:** `engineFindHallucinatedLink` (new), `engineCallLlmAvoidingRepeat`'s extended signature
(now also takes `allowedLinks`), its 3 ecom call sites (product-enquiry route, ecom_faq route —
WhatsApp and Instagram), plus a new general "only state a fact literally in the catalog" instruction
in `engineBuildFaqSystemPrompt`'s ecommerce branch (`cloudflare-worker/worker.js`)
**Broke:** A customer picked a pack size from a real, catalog-driven quick-reply list, then the bot
replied "You can order them directly from our Shopify store here:
https://thevirtues.in/collections/glutathione-collection" — a fully invented, plausible-looking URL.
`engineBuildFaqSystemPrompt`'s ecommerce branch already had an explicit "never invent a link"
instruction (added well before this fix) and the product-enquiry prompt already had its own version
too — neither stopped it. Same class of gap as #15: an instruction is a request, not a guarantee.
**Fix:** `engineFindHallucinatedLink(replyText, allowedLinks)` scans a generated reply for any
`https?://` URL and checks it against the specific real links the model was actually handed that
turn (the enquiry/checkout link, the client's catalog order link) — a prefix/suffix match tolerates
trailing slashes/punctuation without requiring byte-exact equality. `engineCallLlmAvoidingRepeat`
now checks this alongside its existing near-duplicate check in the same pass (at most one retry
total, not two stacked ones) and forces a retry with an explicit correction quoting the invented
URL when it fires; if the retry is still bad, a last-resort string-replace strips the fabricated
link rather than ever knowingly sending one a customer could click. Also added a general
"only state a product fact literally in the catalog above" instruction (supply duration, ingredient,
certification, etc.) to both the FAQ ecommerce branch and the product-enquiry prompt, alongside the
link-specific ones — the same hallucination risk isn't unique to URLs.
**Don't revert:** Removing the deterministic check reopens a real, already-observed failure mode
that the softer prompt instructions demonstrably did not prevent on their own, even with those
instructions still in place.
**Tested:** `worker.test.js` → `engineFindHallucinatedLink`, including the exact Wellness Virtue
case as a named test.

### 22 — [backend] Voice notes at the final funnel stage wrongly triggered human handoff
**Area:** `engineRouteFlow` (`cloudflare-worker/worker.js`)
**Broke:** A customer who sent a voice note in reply to the bot's final-stage question (e.g. "Are
you free tomorrow evening?") received "Sure 🙏 connecting you to our advisor now" immediately —
even when the voice note couldn't be transcribed (returned the `(sent a voice note)` placeholder).
The `isFinalStage + POSITIVE` heuristic was firing because the AI classifier, given the context
of the previous yes/no question, was returning `AFFIRMATIVE` or `SHORT_NEUTRAL` for the opaque
placeholder text, and both are in the `POSITIVE` set that triggers the heuristic.
**Fix:** `engineRouteFlow` now accepts an optional `mediaType` parameter (default `'text'`).
The `isFinalStage + POSITIVE` human-handoff heuristic is skipped entirely when `mediaType ===
'voice'`. Only an explicit `WANTS_HUMAN` intent (resolved from a successful transcription) still
routes voice-note senders to a human — the ambiguous-intent heuristic no longer fires on them.
Both main call sites (`handleEngineWebhook` and the Instagram batch handler) pass `mediaType`
through.
**Don't revert:** Reverting restores the false-positive handoff for every voice note sent at the
final stage, which was observed triggering the `human-requested` Chatwoot label and pulling a
human agent into the conversation prematurely.
**Tested:** `worker.test.js` → `engineRouteFlow — voice notes do not trigger isFinalStage+POSITIVE handoff`
(three cases: text affirmative after 5 turns still hands off, voice note does not, explicit WANTS_HUMAN from voice still hands off).

### 23 — [backend] Initial phase of conversation must be handled by bot prompt/industry module
**Area:** `engineRouteFlow` (`cloudflare-worker/worker.js`)
**Broke:** The bot was automatically routing to human too early — final-stage-positive heuristic,
low-confidence escalation, or frustrated-sentiment detection could all trigger human handoff in
the very first few exchanges, before the bot had a chance to engage the customer through its
configured prompt and industry module (travel_faq, ecom_faq, faq, etc.).
**Fix:** After all routing decisions are resolved, a final guard checks `botTurnCount` — the number
of assistant turns already in `state.history`. If fewer than 5, any non-explicit human route is
overridden back to the industry FAQ route. Only `humanReason='explicit'` (a genuine
`WANTS_HUMAN` intent from the customer) bypasses this gate — customers who explicitly ask for a
human are always connected regardless of where the conversation stands. After 5 bot turns, all
handoff paths proceed as before.
**Don't revert:** Removing this guard restores premature automatic handoffs during the initial
phase of every conversation, bypassing the configured bot prompt and industry knowledge base
before the customer has even been engaged properly.
**Tested:** `worker.test.js` → `engineRouteFlow — initial phase (< 5 bot turns) handled by industry module`
(four cases: 0 turns → FAQ, 4 turns → FAQ, 5 turns → human allowed, explicit WANTS_HUMAN on turn 1 → human).


### 24 — [backend] Greetings and language preferences never trigger an anti-loop handover
**Area:** `engineIsNonHandoverSmallTalk`, `engineGetLeadState` (looping), `engineClassifyIntent`,
`engineRouteFlow` (`cloudflare-worker/worker.js`)
**Broke:** Couplo (baby care ecom): "Hi" then "Hy" each correctly got the same welcome, which the
anti-loop detector (fix #1) read as a stuck bot. The next message ("Hy", "Only English/Hindi") was
force-routed to a human ("connecting you to our advisor"). With handover silence on, the bot then
went quiet. The AI classifier also sometimes labelled "Only English/Hindi" as WANTS_HUMAN.
**Fix:** Two similar bot replies to two greetings don't count as a loop. A loop never escalates a
greeting or language-preference message, and the classifier's WANTS_HUMAN is ignored for those.
Explicit keyword asks ("talk to a person", "agent", …) and the 2-reply threshold are unchanged.
**Don't revert:** Removing any one guard re-opens the path from a greeting to a silent bot.
**Tested:** `handover-small-talk.test.js`.

### 25 — [backend] Photo asks for the whole range send real images
**Area:** `ecomIsPhotoRequest`, `ecomPlanGallery`, `engineMaybeSendEcomGallery`, `handleEngineWebhook`
(`cloudflare-worker/worker.js`)
**Broke:** "send all photos" / "I want to see photos" matched no photo regex, so they reached the
FAQ LLM or the catalogue list: product names, no images.
**Fix:** Such asks send one photo per category (Ecom → Categories image, else that category's first
product photo), then a category picker. Naming a category ("photos of frocks") sends that category's
photos plus its products with name + price. A named product, or a bare "Pictures" right after a
product, still goes to the product flow (fix for #783).
**Tested:** `ecom-photo-request.test.js` → `ecomPlanGallery`.

### 26 — [backend] Product style fields: repair a missing or mis-titled NocoDB column
**Area:** `ecomRepairFieldType`, `ecomVerifyProductWrite` (`cloudflare-worker/worker.js`)
**Broke:** "Age group" / "Set includes" reported "didn't stick" on every save. The repair only
converted a column's type. It did nothing when the column was missing, or when it existed under
another title (e.g. a hand-made "Age Group"). In that case ensureEcomProductStyleFields' create
also fails on the duplicate column_name, and NocoDB silently ignores writes keyed by an unknown title.
**Fix:** The column is matched by normalised title/column_name and retitled to the exact key, or
created if missing. The retry waits out NocoDB's schema-cache lag, and the per-isolate "ensured"
memo is cleared when a field is dropped.

### 27 — [frontend] Standalone Chats: staff see only their routed chats
**Area:** `staffLocked`/`baseLeads`/`loadLeads` (`frontend/chats.html`)
**Broke:** chats.html listed every lead for the client, whoever was signed in. Only the dashboard's
Leads tab locked staff to their own leads when Lead Routing is on.
**Fix:** A non-owner never sees a chat whose Owner is someone else, whether Lead Routing set the owner
or someone assigned it by hand in the Leads panel. Unassigned chats are hidden while routing is on
and shown while it's off, matching the Leads tab. The query is also narrowed by Owner so the
200-row cap can't hide their chats. The account owner sees everything.
(A first version locked staff only when routing was on, so manually assigned chats still showed to
every teammate.)
Teammates with the Admin or General Manager role (`team_permissions[email].role`) see every chat,
same as the owner. If the Owner-narrowed query fails, loadLeads retries without it and filters in
the page, so the chat list never goes blank over a filter error (it did after the change above).
**Tested:** also covers admin roles and the fallback.
**Tested:** `frontend/tests/chats-staff-scope.spec.js`.


### 28 — [backend] Opt-in "Always send photos" (Ecom → Settings → Image Send Settings)
**Area:** `ecomPhotosUnrestricted`, `handleEngineWebhook` product branches, `engineMaybeSendEcomCategoryMedia`
(`cloudflare-worker/worker.js`); `frontend/ecom.html`
**What:** `bot_config.ecom_photos_unrestricted` (off by default). When on, a product's main photo goes
out on every mention or photo ask, even inside the 5-hour tier window and on branches that answer
via the FAQ LLM (Baby Care product questions, follow-ups). Category photos go out every time a
category is named, with no once-per-customer dedup and no text nudge in their place. The tier
window still governs the full media bundle.
**Don't:** make it default-on. Every existing gate must behave exactly as before while it's off.
**Tested:** `ecom-photo-request.test.js` → `"Always send photos" is only on when explicitly enabled`.


### 29 — [backend] No link → take the order in the chat, conversationally (no handover)
**Area:** `ecomChatOrderSeed`/`ecomChatOrderSystemPrompt`/`ecomApplyChatOrderTurn`/`engineHandleChatOrder`,
stage `chat_order`, enquiry + Baby Care product branches in `handleEngineWebhook` (`cloudflare-worker/worker.js`)
**Broke:** Couplo: a product with no product/store link got "An online product link is not available.
I'll connect you with our team." plus a human handover, which ended the conversation. The only
in-chat ordering was a fixed two-question ladder, or Baby Care's button-only Custom Order flow.
**Fix:** The card now offers "Would you like to order this? I can take your order right here 😊"
(Baby Care adds an "Order this 🛒" button). Only when the customer wants to order (order intent or
the button) does stage `chat_order` start. There, an LLM talks like a shop assistant: it asks only
what the product's description calls for (e.g. baby's name), answers side questions from the
product row, and summarises before asking for confirmation. Code-enforced guards: no order is saved
without a summary shown first, then an explicit yes, plus a name and address. Off-topic messages
leave the order and route normally, and an explicit ask for a person still hands over.
"Talk to sales team" (`ecom_order_link_enabled='Human'`) keeps its handover. Fashion, Electronics
and Medical keep their own order flows.
**Tested:** `chat-order.test.js`.


### 30 — [backend] Category enquiry: answer what was asked first, product picker second
**Area:** `engineEcomCategoryAnswer`, `engineSendAnswerThenPicker`, category branch in `handleEngineWebhook`
(`cloudflare-worker/worker.js`)
**Broke:** Couplo: "New born baby aanu" and then "23 days aayittulloo" each got only "Please choose
a product from Premium Baby Set:" plus a picker. The deterministic category branch never produced
an answer at all.
**Fix:** The AI first replies to what the customer actually said (business prompt + verified
catalogue only), sent as its own message. The verified product choices then follow as a short,
separate picker ("Tap a set to see details and photos 👇"). Kept separate because WhatsApp caps an
interactive body at 1024 chars. If the AI fails, it falls back to the old picker intro.
**Tested:** `answer-then-picker.test.js`.


### 31 — [backend] Baby Care: product summary follow-up ~30 min after the customer goes quiet (opt-in)
**Area:** `babyCareSummaryDue`, `babyCareWriteSummary`, `runBabyCareSummaryFollowupsForAllClients`
(15-min cron) (`cloudflare-worker/worker.js`); Ecom → Settings toggle in `frontend/ecom.html`
**What:** `bot_config.baby_care_summary_followup_enabled` (off by default) and `_mins` (default 30).
A Baby Care customer who asked about a product and went quiet gets ONE warm recap: the product,
its price, and anything they told us. It comes with "Order this 🛒" / "Talk to Us 💬" buttons, or
no buttons while an in-chat order is in progress. The recap is AI-written from the product row +
conversation only, with a plain template fallback.
**Guards (tested):** it sends only when the bot had the last word, no staff replied after the
customer, the chat isn't handed over / opted out / won, it's inside WhatsApp's 24h window, and at
most once per 24h. It never sends right after an in-chat order (`routing.orderPlaced` stamps
`ProductSummarySentAt`). The lead is claimed before sending, so overlapping ticks can't double-send.
The message is appended to ConvHistory with its options, so button taps resolve.
**Tested:** `baby-summary-followup.test.js`.


### 32 — [backend] Product question: answer first, then the product card + photo
**Area:** `ecomIsProductQuestion`, `engineEcomProductAnswer`, Baby Care card branch and generic enquiry
branch in `handleEngineWebhook` (`cloudflare-worker/worker.js`)
**Broke:** Couplo: "Ith oru jodi alliyo" ("isn't this a pair?") about Kids T-Shirt V2 got only the
verbatim product card + order offer, with no answer, so staff had to reply "it's only a T-shirt".
Baby Care instead sent first-time product questions to the FAQ LLM with no photo at all.
**Fix:** When the message names a product (not a follow-up via Last Product Sku) and asks something
(English / Manglish / Hindi / Malayalam-script markers), the AI first answers from that product's
own row + the business prompt only. If a fact isn't stated, it says the team will confirm. Then
the product card + photo go out. A bare product name/tap, a photo ask, or a sent image still gets
just the card. Follow-up questions about the same product stay answer-only.
**Tested:** `product-question.test.js`.


### 33 — [backend] A customer photo that can't be read never becomes "I can't see images"
**Area:** `engineGeminiDescribeImage`, `engineImageMimeType`, `ENGINE_IMAGE_UNREADABLE_NOTE`,
`engineResolveUserText`, `engineBuildFaqSystemPrompt` (`cloudflare-worker/worker.js`)
**Broke:** Couplo: a customer sent a photo, then "Pic sent", and the bot replied "I can't see images
here, but I can help you if you describe the item". When image reading failed (silently: nothing
logged), the photo reached the LLM as a bare "(image received)". The OpenRouter fallback was also
called even with no key.
**Fix:** Chatwoot/S3's `application/octet-stream` is sent to Gemini as `image/jpeg`, with one retry
on 429/5xx. Every failure is reported to the ops log. The OpenRouter fallback is skipped without a
key. An unreadable photo becomes a SYSTEM NOTE telling the bot to ask which product it is or to
resend, never to claim it can't see images. Every FAQ prompt now forbids saying images can't be
seen, received or sent.
**Tested:** `image-read.test.js`.

### 34 — [frontend + backend] Chats loads faster: delta poll, batched D1 inserts
**Area:** `loadLeads`/`fetchLeads`/`boot` (`frontend/chats.html`); `d1InsertLeadMessages`,
`handleGetChatMessages`, `chatsBackfillChatwootMedia`, `engineRecordOutgoingChatwootMedia`
(`cloudflare-worker/worker.js`)
**Broke:** Chats was slow. Every 12s the page downloaded all 200 leads again, each one with its
full `ConvHistory`. The first open of a chat also wrote its history and backfilled photos into D1
one INSERT at a time.
**Fix:** The 12s poll asks only for leads with `LastMsgAt` ≥ the newest one already loaded and
merges them into the list. First load, the Refresh button and every 5th tick (~1 min) still do a
full reload, which also picks up pin, resolve and owner changes, and a delta that fails falls back
to a full reload. D1 message writes for seeding and media backfill go through `env.DB.batch` in
chunks of 100. If a batch fails, the rows are written one by one.
**Tested:** `frontend/tests/chats-delta-poll.spec.js`, `chat-media.test.js`.

### 35 — [frontend + backend] Chats: manual "Take over from bot"; Matrimonial link removed
**Area:** `menuHtml`/`toggleHandover`/`updateHandoverBar` (`frontend/chats.html`);
`handleChatHandover`, `engineManualTakeoverActive`, `handleEngineWebhook`, Instagram `inboxReason`
(`cloudflare-worker/worker.js`)
**Broke:** Staff could not stop the bot from Chats to reply themselves. A handover only silenced
the bot when Settings → "Silence bot after handover" was on. The ⋮ menu also linked to the
Matrimonial profile, which doesn't belong in Chats.
**Fix:** The ⋮ menu has "Take over from bot" / "Hand back to bot" (POST `/chat/handover`). Taking
over sets `Handover='Yes'`, a new `HandoverBy` (staff email) and `HandoverAt`, and sets `SlaAlerted='Yes'` so no
"waiting for a human" alert fires. While `HandoverBy` is set and `Handover='Yes'`, the WhatsApp and
Instagram engines stay silent on that lead whatever the silence setting says, but the customer's
message is still saved to the Chats thread and bumps `LastMsgAt`. Stage is not changed, so handing
back clears both fields and the bot resumes where the lead was. A bar in the thread shows while a
chat is handed over, with a Hand back button. A bot-triggered handover (`HandoverBy` blank) behaves
as before. The Matrimonial menu item and `goMatrimonial` are removed.
**Tested:** `frontend/tests/chats-handover.spec.js`, `manual-takeover.test.js`.


### 36 — [frontend + backend] Baby Care: half-taken chat orders show on the Orders tab and follow the chat
**Area:** `engineTrackBabyCareChatOrder`, `engineSyncDraftChatOrder`, `ecomDraftOrderFields`,
`engineMaybeApplyCustomerOrderUpdate`, `engineSilentBabyCareOrderUpdate`, `finalizeChatOrder`,
`POST /ecom/orders/sync-chats`, `POST /ecom/orders/from-chat` (`cloudflare-worker/worker.js`);
Orders tab in `frontend/ecom.html`
**Broke:** A Baby Care customer who showed order intent but hadn't confirmed yet (stage `chat_order`
or any `baby_*` custom-set step) left nothing on the Orders tab, so staff couldn't see or follow up
on it. Orders couldn't be edited, and a customer changing their address/name/items after ordering
never reached the order.
**Fix:** Every order-taking turn upserts one `draft` order row ("Draft (in chat)"), its row Id kept
on the `OrderCollect` seed as `draftOrderId`. Only fields whose chat-derived value changed that turn
are written, so staff edits survive. On confirmation `finalizeChatOrder` turns that row into the
`pending` order (keeps its order id, staff notes and a staff-entered total) instead of adding a
second row. A restarted order reuses the customer's latest draft from the last 7 days. Outside the
order steps, a text message from a customer with an open order (draft/pending/received/processing,
last 30 days) is checked by the LLM for a change; real changes are patched and a dated
"Customer update via chat: …" line is appended to notes. That also runs while the bot is silent
(handover silence, manual takeover). Orders tab: ✏️ Edit order (all fields, any status),
"💬 Fill from chat" (reads the conversation, fills the modal, nothing saved until Save), and
"🔄 Sync from chats" (creates/refreshes drafts for leads already partway through an order).
Drafts are left out of Revenue.
**Don't:** let any of this change what the customer is sent. It runs after the reply, never throws,
and the change check runs in `ctx.waitUntil`.
**Tested:** `chat-order-draft.test.js`, `frontend/tests/ecom-chat-orders.spec.js`.

### 37 — [frontend + backend] Leads: one lead, one staff member
**Area:** `seesAllLeads`/`leadVisibleToMe`/`applyLeadsViewFilter`/`claimLeadIfUnowned`
(`frontend/dashboard.html`); `engineNextRoundRobinSlot`/`engineAssignLeadOwner`
(`cloudflare-worker/worker.js`), migration `0111_lead_rr_counter.sql`
**Broke:** The same leads showed in several staff members' lists. Staff were scoped to "mine +
unassigned", so every unassigned lead showed to the whole team even with Lead Routing on. With
routing off, staff could also flip the Mine/All toggle and see everyone's leads. Two teammates
acting on the same unassigned lead both "claimed" it, and the second overwrote the first. And two
leads arriving together could read the same round-robin `rrIndex` and go to the same rep.
**Fix:** A teammate never sees a lead owned by someone else. Unassigned leads show to staff only
while routing is off, same rule as Chats (fix #27). The account owner and Admin/General Manager
roles can see everything. Everyone except the account owner opens on "👤 My leads" (assigned to
them only). The toggle widens it: to every lead for owner/Admin/GM, and to "mine + unassigned" for
staff while routing is off. Staff never get the owner filter, and get no toggle with routing on.
The old Mine checkbox is gone (saved views' `mineOnly` now sets the toggle). An empty My leads list
offers "Show all" in place. Tab counts follow the toggle. The claim re-reads Owner from NocoDB first and backs
off if someone else got there. Round-robin takes its slot from one atomic D1 UPSERT…RETURNING.
Until the migration is applied, it falls back to the old NocoDB pointer.
**Don't revert:** Going back to "mine + unassigned" for staff shows every unassigned lead to every
teammate again.
**Tested:** `frontend/tests/leads-staff-scope.spec.js`; `worker.test.js` "engineResolveLeadOwner
round-robin".

### 38 — [frontend] Phones: light Home · Chats · More app; photos from a phone actually send
**Area:** `m.html` (new), phone redirect + `?page=` + bottom-nav hook (`frontend/dashboard.html`);
`shrinkImage`/`withType`/`uploadFile`/`sendFileMessage`, `#fileInput`, parent `close`/`filter`
messages (`frontend/chats.html`)
**Broke:** On a phone the Chats tab sometimes didn't work and photos sometimes didn't send. Chats
ran inside the full dashboard (several MB of page + CDN libraries), and Android often killed that
tab while the gallery/camera was open, so the picked photo was lost. Photos that did get through
were 3–12 MB camera files: slow on mobile data, and over WhatsApp's 5 MB image limit. Some gallery
apps hand over files with no type, so a photo went as a "document".
**Fix:** A signed-in phone opening dashboard.html (no query params) is sent to `m.html`: Home
(chat counts, recent chats, quick links), Chats (chats.html, full-screen while a chat is open, phone
Back closes it) and More (every other page, opened as `dashboard.html?full=1&page=<page>`). Photos
over 900 KB are resized to 1600 px JPEG before upload (falls back to the original if it can't be
decoded); a missing file type is filled from the extension; an upload gives up after 2 min and
shows Retry; the file input is off-screen instead of `display:none`.
**Don't revert:** Putting phones back on the full dashboard brings back the lost-photo reloads;
dropping the shrink brings back photos WhatsApp refuses.
**Tested:** `frontend/tests/mobile-app.spec.js`.

### 39 — [backend] 4L Fashion: real size availability, photos only when asked, related products not categories
**Area:** `four-l.js` (`fourLAskedSizes`, `fourLSizeCheck`, `fourLSizeReply`), `engineFourLSizeTurn`,
the 4L FAQ menu + photo blocks, `engineFourLProductTurn`, `engineFourLVariantChooser`,
`ecomChatOrderSeed` / `ecomChatOrderSystemPrompt` (`cloudflare-worker/worker.js`), `wsProductFields`
(`cloudflare-worker/website-sync.js`)
**Broke:** (1) A Kurti stocked only in XL was offered in 3XL; products with sizes "3, 4, 5, XL" were
offered in sizes never added — the AI decided availability. (2) Up to 4–5 photos of products the
customer never asked about went out (AI-named products, search results, colour variants) plus the
extra gallery with every card. (3) Every 4L product answer had the category menu appended.
**Fix:** A size ask is answered deterministically from the product's own `size` list and `stock`
(XXL = 2XL, "Extra Large" = XL, …); not available → says so, lists the sizes that are and offers only
same-category products that have that size. The in-chat order prompt gets the size list and may not
take any other size. Website Sync no longer lists sizes whose variant has stock 0. Photos go out only
when the customer asks for photos (max 3); a product card keeps its one main photo; the order tap
doesn't resend it. Under a 4L answer the buttons are the products it's about, else View Collection /
Talk to Us — never the category list.
**Don't revert:** Letting the AI judge size availability, or re-adding photos to every list/answer,
brings back exactly what the client reported.

### 44 — [backend] 503 "circuit open" while NocoDB itself was healthy
**Symptom:** Edit Lead and other saves failed with HTTP 503 and bot steps stalled, on every account,
for a minute at a time, while NocoDB's own status page showed it healthy.
**Cause:** The NocoDB circuit breaker (worker.js ncHttp) opened for 60 s, for all accounts and all
Worker instances, after a single timeout or connection error. One heavy request (a big list or report
taking more than 25 s) was enough. The dashboard passthrough calls also didn't pass `env`, so their
successes couldn't clear the shared KV "down" mark.
**Fix:** The breaker opens only after 3 failures within 30 s with no successful answer in between.
Any answer resets the count, a failed probe while open re-opens it, and the first probe waits
NC_PROBE_MS. All ncHttp calls pass `env`. Opening logs `[nocodb] circuit OPEN …` and other
failures log `[nocodb] request failed:` to Cloudflare logs.
**Don't revert:** Going back to a single-failure trip makes one slow query take the whole CRM down
for a minute.

### 43 — [backend] Leads panel showed only the new D1 leads while NocoDB was down

**Problem:** with NocoDB not answering, the Leads list (phone `m.html` and dashboard, both through
`/nocodb/*`) showed only the few leads created in D1 that day. Fix #42 answered a failed list with
those leads alone, which also hid the error that used to make the page fall back.

**Fix (`worker.js` `leadsListWhenDown`, `leads-d1.js` `ldFallbackList`):** when a Leads list read gets
5xx/429 or no answer from NocoDB:
1. the saved copy of that exact read (`nc-read-copy.js`), with the new D1 leads put on top;
2. no saved copy: every lead D1 holds for the account (the Fast Leads copy, even while still being
   made, plus leads created in D1), plus customers from the Chats copy (`conversations`: Id, name,
   phone, last message time) for leads D1 doesn't hold yet. The request's filter, sort, page and
   fields are applied; a row a filter can't be checked on is left out, so a staff member's own-leads
   filter never shows someone else's lead. Header `x-leads-store: d1-partial`;
3. D1 has nothing → NocoDB's error, as before.
With NocoDB answering, nothing changes: its list with unsent D1 leads on top. The saved copy served
first (`x-nc-copy-first`) also gets the new D1 leads.

**Limit:** Chats-only rows carry just name, phone and dates (`Date` = last customer message); the
full rows come back with NocoDB or the Fast Leads copy.

### 42 — [backend] New leads are created in D1 for every client; NocoDB is their backup copy
**Why:** A new customer's lead used to exist only once NocoDB answered the create; with NocoDB down
(2026-12-08) there was no lead Id, so nothing about the chat could be saved and every message looked
like a first message.
**Now:** `ncCreateLead` → `ncCreateLeadD1` for one lead with ClientId + Phone, every client. Looks
for the customer first (a D1-created lead for that phone, the Fast Leads copy when complete, NocoDB
when it answers in 6 s), else `ldCreateLocal`: Id from `leads_d1_seq` (from 10,000,000, so never a
NocoDB Id), row in `leads_d1` with `origin='d1'`, outbox op `create`. `ldServe` reads / edits such
leads from D1 for any client; `engineGetLeadState` finds them (`ldFindLocal`). `ldDrain` POSTs the
lead to NocoDB with the same Id (edits folded in); edits wait behind an unsent create; NocoDB already
having a lead for that phone → no second lead, outbox `failed` + ops alert "merge"; a create is never
"refreshed" from NocoDB and a NocoDB 404 never deletes an unsent D1 lead. Leads-table layout is kept
in D1 (`leads_d1_cols`) for when NocoDB can't give it. `LEADS_D1_CREATE=0` = create in NocoDB.
Dashboard Add lead / import (passthrough POST, every row with a phone) → D1 too, own account only.
**Old leads:** every account is copied into D1 (auto-rollout, 20 copying at a time,
`LEADS_D1_MAX_COPYING`); a copied account's reads / edits are D1's. A read D1 can't answer yet is
counted in `leads_d1_misses`; `LEADS_D1_ONLY=1` refuses those (501) instead of asking NocoDB, and
takes the cross-account duplicate check from D1. `GET /admin/leads-d1-overview` (admin): copied /
copying / not started, the misses, the outbox.
**Not yet D1:** accounts whose copy isn't finished (needs NocoDB up), leads with no phone
(Instagram-only), and the read types listed in `leads_d1_misses`. Tests: `leads-d1-create.test.js`.
**Don't revert:** with NocoDB as the only place a lead can be born, one NocoDB outage loses leads.
**Then:** Cloudnine's new chats showed "Unknown" (the Chats row asked NocoDB, which didn't have the
D1 lead yet, for its name), new leads were missing from Leads (list from NocoDB), and Recover missed
leads stopped at the first NocoDB failure. Now: Chats rows fill from D1 first (`ldGetMany`,
`deps.d1Leads`); the Leads list's first page adds unsent D1 leads matching the filter (`ldUnsentFor`;
alone when NocoDB can't answer; a filter D1 can't check leaves them out); recovery looks in D1 first
(chat rows, D1 leads, claims) and a NocoDB failure is "not found" → the lead is created in D1.

---

### 41 — [backend] NocoDB slow or down: the bot re-sent the welcome intro to every message
**Broke:** 2026-12-08, every account: existing customers got only the intro ("Welcome to …! How can
I help you today?", or the agency's first greeting again) for "Yes", "Ai accounting", a button tap…
`engineGetLeadState` looked the lead up by phone alone, a query Fast Leads (D1) can't answer, so it
always went to NocoDB; NocoDB timed out (504), the empty answer was read as "no lead", and every
turn ran as a brand-new lead with no history.
**Fix:** Lookup scoped to the client first (`(ClientId,eq,…)~and(Phone,eq,…)`, answered from D1 for
Fast Leads accounts); the unscoped lookup only when not found (keeps IsDuplicate). A failed read is
`lookupFailed`, never "no lead". NocoDB down → a lead parked in D1 (`plPeek`) supplies the chat and
counts as existing (`state.parked`). Nothing at all → no bot reply, message parked, Logs line
`lead-lookup-failed`. Test: `lead-lookup-failed.test.js`.
**Don't revert:** Treating a failed lookup as "new lead" re-greets every existing customer.
**Then (same day):** bots — Fast Leads accounts too — stopped replying at all. Every other NocoDB
call on the reply path (Leads column checks on every message, claims, saves…) waited its full
25–45 s, in sequence, so the turn ran out of time before sending. `ncHttp` is now a circuit breaker:
after a timeout / unreachable NocoDB, calls fail at once (503) for 60 s, one probe per 15 s, the
"down" mark shared through KV (`nocodb_down_until`). A quick answer, even an error, closes it.
`ensureLeadsColumns` remembers known columns for 10 min and never treats a failed layout read as
"no columns". **Don't revert:** without the breaker one NocoDB outage silences every bot.
**And:** an account not on Fast Leads stayed silent while NocoDB was down. `engineLeadFromD1Chats`
now recognises the customer from the chats D1 keeps for every account (`conversations` phone →
lead, `lead_messages` last 30 messages): an existing customer carries on their chat (no intro), a
phone with no chat in D1 is a new customer. Only if D1 can't be read is the reply skipped. Such a
lead's save never writes ConvHistory / QualAnswers / ConvSummary / Customer Facts (partial copies).

---

### 40 — [backend + frontend] NocoDB slow or down: no lost leads, no endless "Loading…"
**Broke:** With NocoDB answering slowly (Cloudnine, 2026-12-08) a customer's "Hi" got the bot reply
~4 minutes later and the customer never appeared in Chats or Leads. The new-lead POST timed out
(45 s); with no lead Id nothing else could be saved (Chats rows and messages are keyed on it) and
nothing tried again — the lead was gone. Messages written without an Id landed under lead 0. The
phone Home's chat list waited up to 2×25 s on NocoDB to fill new rows; the dashboard Home's first
request downloaded every transcript and showed skeletons forever if it failed.
**Fix:** `ncCreateLead` parks a lead NocoDB refuses in D1 (`pending-leads.js`, table
`pending_leads`), with the turn's messages; the every-minute cron reuses the lead if NocoDB has one
for that phone by then, else creates it, replays the messages into Chats and records the
`lead_create_claims` Id (backoff 1 → 30 min, 7 days, ops alert after 3 tries). While NocoDB is
marked unhealthy the POST waits 12 s, not 45. `d1InsertLeadMessage` refuses lead 0. Chats list:
`fillUnsynced` skips NocoDB while unhealthy, 5 s limit, no second try after a 5xx. Dashboard Home:
first page without ConvHistory, 20 s limit, then a "Try again" card and one auto-retry.
**Don't revert:** Returning to "POST once and move on" loses real customers whenever NocoDB hiccups.

### 45 — [backend+frontend] Edit Lead: "Could not save the lead: ERR_DATABASE_OP_FAILED"
**Area:** `servePatch` / `ldQueueRefused` / `ldDrain` (`cloudflare-worker/leads-d1.js`),
`handleNocodbPassthrough` (`cloudflare-worker/worker.js`), `saveLeadNow` / `ncPatch`
(`frontend/dashboard.html`)
**Broke:** (2026-12-09) Saving an imported lead (Id 10000616+, created in D1) showed NocoDB's raw
`ERR_DATABASE_OP_FAILED` and the edit was lost. Edits that D1 could not judge (a field missing
from NocoDB's table, e.g. `CompanyDomain`) were handed to NocoDB, even for leads NocoDB didn't have
yet. Any write NocoDB's own database failed came back as that code, while reads kept working. The
outbox treated that 400 as a final refusal and reverted D1. Edit Lead also reset the lead's `Date`
(its arrival date) and `Language` (what the bot replies in) on every save.
**Fix:** A lead created in D1 is always edited in D1 (an unknown field is kept, a computed one
dropped). A lead PATCH NocoDB refuses with 5xx/429/no answer/`ERR_DATABASE_OP_FAILED` is kept in
D1 (if held) and the outbox (`x-leads-store: queued`, only the signed-in account's own leads),
overlaid on NocoDB reads, sent when NocoDB recovers, and reported to the ops alerts. The outbox
retries `ERR_DATABASE_OP_FAILED` instead of reverting, and reports real refusals and edits that
give up. The page says "Saved ✓ … will sync" or a plain sentence instead of the code. `Date` and
`Language` are only sent for a new lead.
**Don't revert:** Passing D1 leads' edits to NocoDB, or treating `ERR_DATABASE_OP_FAILED` as a
verdict on the edit, loses staff's saves whenever NocoDB's database struggles. Sending `Date` /
`Language` on edit moves old leads to "new today" and switches the bot's language.
Tests: `cloudflare-worker/leads-d1-refused.test.js`, `frontend/tests/lead-edit-save.spec.js`.

### 46 — [backend] Leads created in D1: NocoDB files them under its own Id
**Area:** `ldPushCreate` / `ldDrain` / `ldIngest` / `refreshFromNoco` (`cloudflare-worker/leads-d1.js`)
**Broke:** (2026-12-08 →) NocoDB ignores the Id sent with a new lead and gives its own. Admin → Fast
Leads showed ~2,500 copies "failed" ("NocoDB gave the lead Id #, not #", then "NocoDB already has
lead # for this phone") and ~870 edits "waiting for the lead to reach NocoDB" for ever. The NocoDB copy
existed under NocoDB's Id, and the reconcile read it back into D1 as a second lead of the customer.
**Fix:** `leads_d1.nc_id` links a D1 lead to NocoDB's Id: set from the POST's answer, or from NocoDB's
lead for that phone (then only edits made since are sent — an older lead's own values are kept; an ops
alert when D1 holds that older lead too). Edits and refreshes go to `nc_id`; NocoDB's copy read back
updates the D1 lead (unless D1 holds that NocoDB lead as a lead of its own). A NocoDB 404 never deletes
a lead created in D1. Copies that failed with either message are put back in the queue.
**Don't revert:** Treating a different Id as failure leaves edits stuck and doubles leads in D1.
Tests: `cloudflare-worker/leads-d1-ncid.test.js`, `cloudflare-worker/leads-d1-create.test.js`.

### 47 — [backend] Hospitality audit: dates, memory, rates, owners, follow-ups, duplicates
**Area:** `hospitality-bot-context.js` (new), `engineBuildFaqSystemPrompt`, `hospAiContextBlock`,
`engineResolveLeadOwner`, `assignUnassignedProcessClient`, `chatHandoverCore`, `bhTesterReply`
(`worker.js`); `followup-v3.js`; `hpClaimPayment`; `hilloraDecide`; `rv1Decide`.
**Broke:** (Dec 2026, resort client, same paths for every hospitality client) a "6 Feb" enquiry
in December got the wrong year and weekday (the prompt held a bare UTC date, and only for resort
and H3); the bot re-asked dates, rooms, children and guests (the old date rule said to ask the dates
"afresh"); a "no" to "any children?" was read as declining; hotel and houseboat clients' room rates
never reached the AI, so "share the cost" got "the team will follow up"; 131 leads had no owner
(the account owner is never routable, and routing and the unassigned sweep are off by default);
the same "payment noted" message, intro or picker went out twice; the 🤖 Bot health tester ran
with no stays data, so hospitality test questions failed.
**Fix:** `hospBotPromptBlock` (every hospitality style) gives today's date and the weekday and
weekend flag of each night in IST, the year rule, the details the guest already gave (read from
the last 21 days of the chat plus the lead's fields), and rules for short replies, cost questions
and tone. Hotel, houseboat and unset styles read the same verified rooms and rates as resort.
Hospitality leads that routing leaves unowned go to a teammate in rotation, else the account
owner; the unassigned sweep is on for hospitality unless switched off. A hand-back moves the
stage off `human_handover`. Follow-up V3 uses stay wording for nudges 1–2 and waits while Pro
recovery is active. Payment claims, the Hillora and Resorts V1 intros, and the AI picker are no
longer sent twice. The tester uses the same context as live replies.
**Don't revert:** Bringing back "ask the dates afresh" or a bare `toISOString()` date brings back
the repeated questions and the wrong-year and weekday rates.
`lead_routing.fallbackOwner:false` / `assignUnassigned.enabled:false` are the per-client opt-outs.
Tests: `hospitality-bot-context.test.js`, `followup-v3-hospitality.test.js`,
`assign-unassigned.test.js`, `hospitality-hillora.test.js`, `hospitality-resorts-v1.test.js`.

---

## Data contracts (frontend ⇄ backend)

Shapes agreed on implicitly between `dashboard.html` (writes) and `worker.js` (reads) — nothing
enforces these stay in sync besides this note and the tests above. Check both sides before changing
either.

- **`CLIENTS.qual_questions`** (JSON string) — array of either a plain string (legacy, always
  required, no choices) or `{text: string, optional: boolean, options: string[]}`. `options` empty
  or absent = free text. See fix #8, #11.

### 48 — [backend] Every kind of inbound WhatsApp media reaches the Chats thread as itself
**Area:** `chatwootAttachmentKind`, `chatwootMediaRows`, `engineParseChatwootPayload`,
`engineInboundMediaFields`, `enginePersistFirstGreetingTurn`, `handleEngineWebhook` D1 dual-write
(`cloudflare-worker/worker.js`)
**Broke:** Customer media arriving live from WhatsApp often did not show correctly in the CRM:
a video whose stored file had no extension showed as a "Document"; every audio file showed as a
voice note; a shared location or contact card was dropped as "not-actionable" and never saved;
a file or video sent without a caption had no text, so it was never written to the thread. Turns
saved through `enginePersistFirstGreetingTurn` (intro, reaction, buyer handoff…) also lost the
customer's media.
**Fix:** One kind helper reads Chatwoot's `file_type` (and `meta.is_recorded_audio` / extension
for voice vs audio, sticker → image). The parser keeps the attachment (`mediaAtt`); a location or
contact becomes a readable line for the bot plus a map / contact card in the thread. The media
row is written even with no caption, and on every path that saves the turn.
**Tested:** `chat-media.test.js`.

### 49 — [backend] Messages and photos sent from the WhatsApp Business app went missing in Chats
**Area:** `wa-message-guard.js`, `travelCrmSaveEcho` / `travelCrmEchoSeen` (`travel-crm.js`),
`d1InsertLeadMessage(s)`, `leadMessageClashInsert`, `engineStaffCopyRows`, `engineAppendAgentReply`,
`engineRecordOutgoingChatwootMedia` (`worker.js`), `ipWebhook`, `ipInbound`, `ipDrainMirror` (`inbox-pro.js`)
**Broke:** Only part of what was sent from the phone showed. (1) `lead_messages` is unique on lead +
time + role and WhatsApp times are whole seconds, so of several photos sent together only the first
was kept. (2) A repeated short reply ("Ok") was taken for a copy of the earlier one. (3) No lead yet,
NocoDB/D1 busy or a stopped Worker dropped the message, after Meta had already been told "OK".
(4) A photo's caption from the phone was left out. (5) Unsupported types vanished silently.
**Fix:** A clash with a different message moves on by a millisecond; copies are matched by message id
(text only for a row with no id, close in time); every message is held in D1 before Meta is answered
and retried until it is in the chat; files are copied to storage on arrival and retried.
**Don't revert:** matching on text alone, or answering Meta before the hold, loses messages again.
**Tested:** `wa-message-guard.test.js`, `inbox-pro.test.js`, `chatwoot-history.test.js`.

### 50 — [backend] Photos sent from Chats failed with "Sent to an out-of-date conversation"
**Area:** `wa-window-guard.js`, `chatOpenRoute`, `chatSendWithRecovery`, `chatSendFileWithRecovery` (`worker.js`)
**Broke:** Chatwoot accepts a reply to an old conversation and refuses it afterwards ("24-hour window
closed") although the customer just wrote. The automatic resend covered text only, never photos,
voice notes or files; and after a rescue straight to WhatsApp the chat kept pointing at the dead
conversation, so the next message (and Retry) failed the same way.
**Fix:** Before sending, an open window with Chatwoot's `can_reply:false` (or a refusal in the last
day, `wa_stale_convs`) sends to the customer's current conversation, else straight to WhatsApp.
A chat that began in Chatwoot on a number now on Leadvyne direct is moved to its direct
conversation on the next send (`chatDirectConvId`), so Chatwoot is not involved at all.
An overloaded D1 no longer reads as "not on Leadvyne direct" (which sent replies to Chatwoot for
30 s): the last known answer is kept, else the send stops with "busy — Retry" and nothing goes out.
The resend after a refusal now covers one-file messages too. A timeout is never sent twice.
**Tested:** `wa-window-guard.test.js`, `chat-send-recovery.test.js`, `inbox-pro.test.js`.

### 51 — [backend] "Show me offers" got question after question instead of the offers
**Area:** `lead-memory.js`, `engineAmendLeadMemory`, `engineLeadMemoryPromptBlock`, `engineRouteFlow`,
`engineMaybeSendPromoOffer` (`worker.js`). Ecommerce and General accounts only.
**Broke:** A customer who tapped "Show me offers" was asked their industry, then the type, then the
subject, and saw no offer. Customer Facts were only updated every 6 turns, so a short chat left
nothing behind and the same questions came back on the next visit.
**Fix:** An offers ask is answered with the offers at once (never routed to a qualifying question),
using what is known about the lead. Customer Facts (Leads table) are amended after every customer
message; an empty or unreadable AI answer never wipes them and staff promises are kept.
**Tested:** `lead-memory.test.js`.

### 52 — [backend] A bot reply that hung or crashed left the customer with no reply, and blocked their next messages
**Area:** `ClientUpdatesHub` (`alarm`, `recoverTurns`, `runTurn`), `engineTurnGaveUp`, `engineCfAiGenerate` (`worker.js`),
`graphJson`, `ipInstallFetch` (`inbox-pro.js`), `wa-errors.js`
**Broke:** A travel customer answered "1 Adult", then wrote "Update" 7 minutes later: no reply to either and
nothing in Conversation Logs but "No reply sent within 75 s". The live cause was not seen in server logs; two
faults give exactly this. WhatsApp sends and Workers AI had no time limit, and a customer's messages run one
after another, so one hung call blocked the chat. And a message left storage before it was answered, so
a crash or deploy mid-reply lost it.
**Fix:** Both calls have a 20 s limit. A turn holds up the next message for at most 2 minutes (voice / media 4).
Each message stays in storage (`turn:*`) until answered; a cut-off one is tried once more, unless something already
reached the customer. If that fails too, the customer gets a short "our team will check this" (never when the bot
is off, taken over or set to stay silent), the team a note on the chat, and the log says which step it stopped at.
**Don't revert:** deleting the message before the turn ends, or retrying without `engineTurnReplied` (double replies).
**Tested:** `bot-turn-guard.test.js`.

### 53 — [backend] Tripcod: Desert Safari details, Farm Stay options, bot silent after "Hand back to bot"
**Area:** `tripcod.js` and the `tcOn(c)` branches in `worker.js` (`engineHandleAirIndiaCore`, `chatHandoverCore`,
`airOnHandBack`, `engineHandoverSilenceTurn`, `ltPortalListings`). One account only, matched by its client name.
**Broke:** (1) A reply of 300+ characters sent again within 2 minutes is dropped as a duplicate, so "Desert Safari"
typed again got nothing; a teammate's manual message kept the bot quiet for 2 hours, menu taps included; a full
sentence or a Malayalam voice note did not match the package; details sent as a PDF caption depend on that file
being delivered. (2) Farm Stay sent only a count and "View list". (3) Hand back cleared Handover but left the lead
on stage `human_handover`, which the Airindia flow reads as "with the team": silent for good.
**Fix:** the package group is recognised in any sentence and language, its details go as their own full text message
every time, lists are written out and can be picked by number, and hand back moves the lead to `contacted`. Chats
already stuck (Handover 'No' on `human_handover`) recover on the next message. "Take over" still silences the bot.
**Tested:** `tripcod.test.js` (also checks that another account on the same flow is unchanged).

### 54 — [backend] A task without a project could not be saved in Projects
**Area:** `PM_TABLES.tasks`, `handlePmCreate`, `handlePmUpdate` (`cloudflare-worker/worker.js`)
**Broke:** `/pm/tasks` answered with a server error for a task without a project, such as the copy the dashboard's
New task makes: an empty `position` was refused by the table, and project automation then ran on a task that has none.
**Fix:** `position` is 0 unless given; automation is skipped when `pmTaskRow` finds no project.
**Don't revert:** the Claude connector's tasks (`mcp-server.js`) are made the same way.
**Tested:** `mcp.test.js` ("tasks and meetings").

### 55 — [backend] Tripcod: choosing one Farm Stay did not work
**Area:** `tripcod.js` (`tcListRows`, `tcListText`, `tcListPick`, `tcRowKind`, `tcVideoType`), the `tc` branches of
`catalogueTurn`, `ltPortalListings` and `taSendPackageMediaItem` in `worker.js`; `full` / `many` options in `live-travel-wa-menu.js`.
**Broke:** WhatsApp cuts a list row to 24 characters and sends back only that text. Farms whose names start alike
became the same row, so a tap re-sent the whole list or opened the wrong farm, and no videos followed. After one
option was opened, the next number was ignored. All details were sent at once (entry 53). A farm with "safari" in its
name was left out of the list. Notes were cut at 700 characters; two links in the video field sent nothing.
**Fix:** rows are numbered and drop the words they share; the list shows names and prices only, and the option picked
comes with its full details and files. Numbers keep working after an option is opened, but not during a booking.
**Don't revert:** the number at the start of each row is what keeps two farms apart.
**Tested:** `tripcod.test.js` ("Farm Stay").

### 56 — [backend] Tripcod: voice notes got "typing…" and no reply
**Area:** `tripcod.js` (`tcHeard`, `tcWhisper`, `tcVoiceFallback`), `tcVoiceTurn` / `engineHandleAirIndia` and
`engineTranscribeVoiceNote` in `worker.js`.
**Broke:** the Airindia flow answers a voice note that could not be transcribed, or whose words it did not understand,
with silence and a private team note. Which of the two happened on the live account was not confirmed from here.
**Fix (Tripcod only):** Workers AI listens when Sarvam and Gemini both give nothing; package names as speech-to-text
writes them ("form stay", "dessert safari") are recognised; anything still unanswered gets a short reply with the Menu.
Silent as before when the team has the chat, a teammate just wrote, or it is a partner.
**Tested:** `tripcod.test.js` ("voice notes", and a recording through the whole webhook).

### 57 — [both] Tripcod: weekday and weekend fares on packages
**Area:** package form and card in `travel-agency.html` (`pkgDayFaresOn`, `pkgDayFares`); `tcDayFares` (`tripcod.js`), used by
`ltPortalRows` (`full`) and the bot's package facts in `worker.js`.
**Change (asked for, Tripcod only):** two optional fares per package. The bot shows both instead of the sell price; with one
filled, the sell price stands for the other. Other accounts get no fields, no columns and the same messages.
**Tested:** `tripcod.test.js` ("weekday / weekend fares"), `tests/tripcod-day-fares.spec.js`.

### 58 — [backend] Tripcod: customers from an ad got the general options, not the advertised package
**Area:** `tcAdTurn` in `engineHandleAirIndiaCore` and `state.adRef` in `worker.js`; `tcAdOpener`, `tcAdTexts`, `tcAdMatch` in `tripcod.js`.
**Broke:** Meta's ready-made message ("Can I get more info on this?") names no package, and the Airindia flow never read the
ad behind it, so it ended at "Which of these can we help you with?".
**Fix (Tripcod only):** the ad's headline, greeting and text (else its name in the ads report) are matched to the packages,
allowing for misspellings: one match → its details and files; a farm / safari / dhow ad → that list; unknown → the packages to
choose from, with a team note.
**Tested:** `tripcod.test.js` ("a customer from an ad").
