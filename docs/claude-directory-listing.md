# Claude directory listing

Everything to paste into <https://claude.ai/directory/manage> → Submit new → MCP connector. Rules as read on
2 January 2027: [submission](https://claude.com/docs/connectors/building/submission),
[review criteria](https://claude.com/docs/connectors/building/review-criteria),
[policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy).

## Before you submit

- [ ] **Decide the address.** Use your own, such as `https://mcp.leadvyne.com/mcp`. Their policy wants the address to
      match the service, and may re-review a listing when it changes. Cloudflare → Workers → `leadvyne-api-proxy` →
      Settings → Domains & Routes → Add → Custom domain. Then change the address in `frontend/claude-connector.html`,
      `claudeConnectionsLoad` in `frontend/dashboard.html`, `SETUP.md` and here.
- [ ] **Submit from the right Claude account.** It needs a paid plan, and the listing stays with that account. On Team
      or Enterprise, an owner submits.
- [ ] **Open the public pages:** <https://leadvyne.com/claude-connector.html> and <https://leadvyne.com/privacy.html>.
- [ ] **Run every tool in Claude yourself** (list below). The form asks you to confirm this.
- [ ] **Make a test account** (below). Don't put its password in the form; a reviewer emails you if they need it.

## Listing

| Field | Text |
|---|---|
| Name | Leadvyne |
| One line (200 max) | Ask about your WhatsApp and Instagram leads, chats, meetings and tasks in Leadvyne CRM, and update them if you allow it. |
| Link name (permanent) | `leadvyne` |
| Categories (1 to 5) | Pick the closest to: sales and CRM, customer support, communication |
| Help page | https://leadvyne.com/claude-connector.html |
| Privacy policy | https://leadvyne.com/privacy.html |
| Support | info@aiingo.com |
| Icon | `frontend/icons/icon-512.png` |
| Company / website | Aiingo (Leadvyne) / https://leadvyne.com |
| Server address | `https://leadvyne-api-proxy.leadvyne.workers.dev/mcp`, or your own once it is set up. Same for every customer. |

**Description (2,000 max)**

> Leadvyne is a CRM for businesses that sell over WhatsApp and Instagram. This connector lets your team work with it in Claude.
>
> Ask in plain words:
> • How many leads came in this month, and which source brings the most?
> • Which customers have been waiting longest for a reply?
> • Summarise my chat with a customer and suggest a reply.
>
> With your permission, Claude can also add and edit leads, write team notes, sort and assign chats, schedule meetings, manage tasks and reply to customers.
>
> You stay in control:
> • Each person connects with their own Leadvyne login, and Claude sees only what that person can see. Pages you hide from a teammate stay hidden in Claude.
> • You choose View only or View and make changes when you connect.
> • Claude can't delete anything.
> • You can disconnect at any time in Leadvyne.
>
> You need a Leadvyne account.

## Use cases

1. **Know where sales stand.** "How many leads came in this month, and which source brings the most?" Reads.
2. **Answer waiting customers.** "Which customers have been waiting longest? Draft a reply to the first one." Reads; writes if you send it.
3. **Keep the CRM up to date.** "Mark Ravi's lead as won, and add a task to send the invoice on Friday." Writes.

Needed first: a Leadvyne account. Access: reads and writes.

## Other answers

- **Sign-in:** required. OAuth 2.0 with dynamic client registration and PKCE. No client ID or secret to give.
- **Whose API:** our own. Leadvyne sends replies through Meta's official WhatsApp and Instagram APIs, using the
  customer's own connected number or page. Say this plainly; their pages don't cover it.
- **Personal health data:** answer for your real customers. Leadvyne has healthcare customers, so chats and leads can
  contain it.
- **Sponsored content:** none. The connector has no broadcast or campaign tool; it replies to one customer at a time.
- **Policy confirmations:** read each one before ticking. No tool moves money, makes images, video or audio, or reads
  Claude's memory or chat history.

## Test account

Use a separate Leadvyne account with made-up people and a WhatsApp number your team owns. Never a customer's account.

- an owner login that signs in with email and password, without a code sent to your phone
- 15 or more leads over several stages, scores and sources, some unassigned, and one extra teammate
- 5 or more chats, one with a customer message from the last 24 hours on the day of the review (replies need it)
- a coming meeting, a past one, and a few tasks

## Try every tool

Connect with *View and make changes* to the test account, then ask:

| Ask Claude | Tool |
|---|---|
| Who is on my team and what are my lead stages? | `get_account` |
| How is this month going? | `get_summary` |
| Find leads called … / open the first one | `search_leads`, `get_lead` |
| Who is waiting for a reply? / find chats about … / read it | `list_chats`, `search_chats`, `get_chat` |
| What meetings and tasks do I have? | `list_meetings`, `list_tasks` |
| Add a lead … / set it to Hot / note that … | `create_lead`, `update_lead`, `add_note` |
| Resolve the chat / assign it to … / label it VIP / let a person answer | `set_chat_status`, `assign_chat`, `label_chat`, `set_chat_handler` |
| Reply "…" to (your own phone) | `send_message` |
| Book a meeting tomorrow at 3 / add a task / mark it done | `schedule_meeting`, `create_task`, `update_task` |
