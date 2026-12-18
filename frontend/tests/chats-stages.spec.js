// Inbox lead stages (chats.html): each row shows its lead stage as a coloured chip, the row is tinted
// in that stage's colour with a coloured left edge, and the stage strip (counts from
// /chats/v2/counts by_stage) filters the list by sending ?stage= to /chats/v2/list.
// Hermetic file:// setup like the other specs; the v2 API is faked in page.route.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatsUrl = 'file://' + path.resolve(__dirname, '../chats.html') + '?client=48&token=t';
const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();
const ME = 'owner@x.test';
const conv = (id, over = {}) => ({ lead_id: id, client_id: 48, channel: 'whatsapp', name: `Lead ${id}`, phone: `91980000${String(id).padStart(4, '0')}`, conv_id: String(500 + id), inbox_id: '9',
  status: 'open', handover: 'No', handover_by: '', assignee_email: '', priority: 0, labels: '', labels_key: ',', pinned: 0, unread_count: 0, last_read_at: minsAgo(9999),
  last_message_id: id, last_message_at: minsAgo(id * 7), last_message_preview: `hello ${id}`, last_message_dir: 'in', last_sender: 'customer', last_customer_at: minsAgo(id),
  waiting_since: null, synced: 1, updated_at: minsAgo(60), stage: '', ...over });

async function open(page) {
  const lists = [];
  const rows = [
    conv(1, { name: 'sudheer pulikkal', stage: 'new', labels: 'Agra delhi- kashmir', labels_key: ',agra delhi- kashmir,', unread_count: 1 }),
    conv(2, { name: 'Mujeeb S', stage: 'lost', last_message_preview: 'പ്രിയപ്പെട്ട Mujeeb S, ❤️ താങ്കളുടെ അന്വേഷണ...' }),
    conv(3, { name: 'Sheeja', stage: 'proposal_sent', last_message_preview: 'Feb 13 kashmir winter trip join cheyyan' }),
    conv(4, { name: 'Vijayakumaran nair', stage: 'contacted' }),
    conv(5, { name: 'Gifty Shaji', stage: 'won' }),
    conv(6, { name: 'No stage yet' }),
    conv(7, { name: 'Aiingo Hussain', labels: 'No Answer, Trial Started', labels_key: ',no answer,trial started,' }),
  ];
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.protocol === 'file:') return route.continue();
    const p = url.pathname;
    if (p.endsWith('/session/me')) return route.fulfill({ json: { email: ME, client: { Id: 48, authentik_email: ME, flow_json: JSON.stringify({ pipeline: [{ id: 'proposal_sent', label: 'Quote sent' }] }) } } });
    if (p.endsWith('/chats/v2/bootstrap')) return route.fulfill({ json: { version: 'v1', me: { email: ME, staff: false, locked: false }, agents: [], labels: [], inboxes: [], canned: [], settings: {}, views: [], macros: [] } });
    if (p.endsWith('/chats/v2/counts')) {
      const by_stage = {};
      for (const r of rows) (by_stage[r.stage] ||= { whatsapp: 0, instagram: 0 }).whatsapp++;
      return route.fulfill({ json: { all: rows.length, unread: 1, needs: 0, mine: 0, unassigned: rows.length, pending: 0, snoozed: 0, resolved: 0, unread_by_channel: { whatsapp: 1, instagram: 0 }, by_stage } });
    }
    if (p.endsWith('/chats/v2/list')) {
      const q = Object.fromEntries(url.searchParams); lists.push(q);
      if (q.updated_since !== undefined) return route.fulfill({ json: { rows: [] } });
      const rs = q.stage ? rows.filter(r => r.stage === (q.stage === '__none' ? '' : q.stage)) : rows;
      return route.fulfill({ json: { rows: rs, cursor: null } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(chatsUrl);
  await expect(page.locator('.contact')).toHaveCount(7);
  return lists;
}

test('rows show a coloured stage chip and tint; the stage strip filters', async ({ page }) => {
  await page.setViewportSize(process.env.STAGE_W ? { width: +process.env.STAGE_W, height: 700 } : { width: 393, height: 820 });
  const lists = await open(page);
  const row = name => page.locator('.contact', { hasText: name });
  await expect(row('sudheer').locator('.lbl.stg')).toHaveText('New enquiry');
  await expect(row('Mujeeb').locator('.lbl.stg')).toHaveText('Lost');
  await expect(row('Sheeja').locator('.lbl.stg')).toHaveText('Quote sent'); // the account's own pipeline label
  await expect(row('No stage yet')).not.toHaveClass(/\bstg\b/);
  const edge = n => row(n).evaluate(e => getComputedStyle(e).boxShadow);
  expect(await edge('Mujeeb')).toContain('rgb(220, 38, 38)'); // lost = red
  expect(await edge('sudheer')).toContain('rgb(22, 163, 74)'); // new = green
  expect(await edge('Gifty')).toContain('rgb(4, 120, 87)'); // won = deep green
  // No Stage, but tags: tag chips are coloured and the row takes its first tag's colour.
  expect(await edge('Aiingo')).toContain('rgb(2, 132, 199)'); // "No Answer" = follow-up blue
  await expect(row('Aiingo').locator('.lbl.tagc')).toHaveCount(2);
  const strip = page.locator('#stageRow');
  await expect(strip).toBeVisible();
  await expect(strip.locator('.stp').first()).toContainText('All stages7');
  if (process.env.STAGE_SHOT) await page.screenshot({ path: process.env.STAGE_SHOT });
  await strip.locator('.stp', { hasText: 'Lost' }).click();
  await expect(page.locator('.contact')).toHaveCount(1);
  expect(lists.some(q => q.stage === 'lost')).toBe(true);
  await strip.locator('.stp', { hasText: 'All stages' }).click();
  await expect(page.locator('.contact')).toHaveCount(7);
});
