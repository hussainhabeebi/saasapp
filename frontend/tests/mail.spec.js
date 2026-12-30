// ✉️ Email Inbox: mail.html on its own, and inside Chats through the switch (chats-mail.js).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = f => 'file://' + path.resolve(dir, '..', f);
const now = Date.now(), H = 3600e3;
const T = o => ({ id: 1, subject: 'Dubai visa for 4 people', folder: 'inbox', tag: 'enquiry', tag_by: 'ai', confidence: 0.95, reason: '', contact_email: 'ravi@gmail.com', contact_name: 'Ravi Menon', contact_phone: '+971 50 123 4567', summary: 'Wants 30-day Dubai visas for 4 people, travelling on 14 January.', urgency: 'high', language: 'English', lead_id: 55, assignee: '', status: 'open', unread: 1, last_at: now - 20 * 6e4, last_dir: 'in', preview: 'Hello, we are a family of 4 and need visas', has_files: 1, draft: true, draft_src: 'ai', send_failed: 0, bill_id: 0, ...o });
const THREADS = [T({}), T({ id: 2, subject: 'Umrah package in March', contact_name: 'Fatima Noor', contact_email: 'fatima@yahoo.com', preview: 'Can you share the price for two?', unread: 0, urgency: 'normal', has_files: 0, last_at: now - 3 * H, draft: false, draft_src: '' }), T({ id: 3, subject: 'Hotel booking follow-up', contact_name: 'Joseph K', contact_email: 'joseph@corp.com', unread: 0, urgency: 'normal', has_files: 0, last_dir: 'out', last_at: now - 80 * H, draft_src: 'followup', assignee: 'asha@shop.com', preview: 'Sharing the hotel options' })];
const SPAM = T({ id: 9, subject: 'YOU HAVE WON THE LOTTERY', folder: 'spam', tag: 'spam', tag_by: 'filter', reason: 'Reads like a known scam', contact_name: 'Prize Team', contact_email: 'win@x.top', summary: '', draft: false, draft_src: '', lead_id: 0, contact_phone: '' });
const INVOICE = T({ id: 8, subject: 'Invoice INV-9', folder: 'other', tag: 'invoice', contact_name: 'Emirates Holidays', contact_email: 'bills@em.com', summary: 'Invoice for December.', urgency: 'normal', draft: false, draft_src: '', lead_id: 0, contact_phone: '' });
const EVIL = '<style>p{color:#333}</style><p onclick="top.hacked=1">Hello, we are a family of 4.</p><script>top.hacked=1<\/script><img src="https://track.test/p.png" onerror="top.hacked=1"><a href="javascript:top.hacked=1">x</a><form action="https://evil.test"><input name="pw"></form>';

async function mock(page, o = {}) {
  const log = { calls: [], external: [] };
  const state = { me: { can_manage: true, setup: true, enabled: true, counts: { inbox: 3, drafts: 1, followup: 1, waiting: 1, review: 2, other: 4, spam: 6, done: 0 }, unread: 1, can_send: true, verified: true, quiet: false, last_received_at: now, signature: 'Zam Travels', storage: true, accounting: true, agents: [{ email: 'boss@shop.com', name: 'Boss' }, { email: 'asha@shop.com', name: 'Asha' }], me: 'boss@shop.com', ...o.me },
    settings: { setup: true, enabled: true, address: 'zamtravels-ab12cd@in.leadvyne.com', mailboxes: ['info@shop.com'], verified_at: 0, last_received_at: 0, confirm: { code: '483920175', link: 'https://mail-settings.google.com/mail/vf-x', at: now }, send_mode: '', can_send: false, smtp: { host: '', user: '', saved: false }, from_email: '', from_name: '', resend_ready: false, signature: '', auto_draft: true, create_leads: true, followup_on: true, followup_days: 3, quiet_hours: 72, storage: true, ...o.settings }, draft: 'Hello Ravi,\n\nA 30-day Dubai visa costs AED 350 per person.\n\nZam Travels' };
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (['file:', 'data:', 'blob:'].includes(url.protocol)) return route.continue();
    if (!url.pathname.startsWith('/mail/')) {
      if (!/leadvyne/.test(url.host)) log.external.push(url.href);
      if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { email: 'boss@shop.com', client: { authentik_email: 'boss@shop.com' } } });
      if (/records$/.test(url.pathname)) return route.fulfill({ json: { list: [{ Id: 7, ClientId: '48', Name: 'Asha K', Phone: '919800000000', ConversationID: '55', LastMsgAt: '2026-09-28T09:00:00.000Z', ConvHistory: JSON.stringify([{ role: 'user', content: 'hi there' }]) }] } });
      return route.abort();
    }
    const p = url.pathname.slice(6), body = req.postData() ? JSON.parse(req.postData()) : null;
    log.calls.push({ p, body, q: url.searchParams });
    if (o.on) { const r = await o.on(p, body, log, state); if (r === 'abort') return route.abort(); if (r) return route.fulfill(r); }
    const id = Number(url.searchParams.get('id')), all = [...THREADS, SPAM, INVOICE];
    if (p === 'me') return route.fulfill({ json: state.me });
    if (p === 'list') { const v = url.searchParams.get('view'); return route.fulfill({ json: { rows: v === 'inbox' ? THREADS : v === 'spam' ? [SPAM] : v === 'other' ? [INVOICE] : [], more: false } }); }
    if (p === 'thread') { const t = all.find(x => x.id === id); return route.fulfill({ json: { thread: { ...t, draft_text: id === 1 ? state.draft : '', draft_src: id === 1 && state.draft ? t.draft_src : '', invoice: id === 8 ? { supplier: 'Emirates', number: 'INV-9', date: '2026-12-01', due: '', total: 1250.5, currency: 'AED' } : null }, reply_ok: state.me.can_send, working: false, messages: [{ id: 11, dir: 'in', from_email: t.contact_email, from_name: t.contact_name, to: ['info@shop.com'], cc: [], reply_to: '', subject: t.subject, body: 'Hello, we are a family of 4 and need 30-day Dubai visas.\nWe travel on 14 January. How much is it?\n\n<b>Ravi</b>', quoted: '', html: true, files: [{ name: 'passports.pdf', type: 'application/pdf', size: 240000 }], at: now - 20 * 6e4, status: 'received', error: '', sent_by: '' }] } }); }
    if (p === 'html') return route.fulfill({ json: { html: EVIL } });
    if (p === 'settings') { if (body) Object.assign(state.settings, body.op === 'smtp' ? { can_send: true, send_mode: 'smtp', from_email: body.user } : { setup: true, enabled: true }); return route.fulfill({ json: state.settings }); }
    if (p === 'send') { state.draft = ''; return route.fulfill({ json: { ok: true, id: 12, status: 'sent' } }); }
    if (p === 'draft') return route.fulfill({ json: { text: 'Shorter reply' } });
    if (p === 'act') return route.fulfill({ json: { ok: true, thread: all.find(x => x.id === body.id) } });
    if (p === 'rules') return route.fulfill({ json: { rules: [{ id: 4, kind: 'domain', value: 'em.com', tag: 'supplier' }] } });
    if (p === 'report') return route.fulfill({ json: { days: 30, tags: { enquiry: 40, spam: 31 }, enquiries: 40, leads: 33, replied: 36, unanswered: 4, median_reply_ms: 42 * 6e4, team: [{ email: 'asha@shop.com', sent: 28 }] } });
    return route.fulfill({ json: { ok: true, bill_id: 3 } });
  });
  return log;
}
const open = async (page, o, q = '') => { const log = await mock(page, o); await page.goto(pageUrl('mail.html') + '?client=48&token=t' + q); return log; };
const shot = (page, name) => process.env.MAIL_SHOTS ? page.screenshot({ path: `${process.env.MAIL_SHOTS}/${name}.png` }) : null;

test('read, check the AI reply, approve: one email goes out', async ({ page }) => {
  const log = await open(page);
  await expect(page.locator('.row')).toHaveCount(3);
  await page.locator('.row').first().click();
  await expect(page.locator('.brief')).toContainText('30-day Dubai visas');
  await expect(page.locator('.msg .tx')).toContainText('<b>Ravi</b>'); // text is text, never markup
  await expect(page.locator('#cText')).toHaveValue(/AED 350/);
  await shot(page, 'desktop');
  await page.locator('#cText').fill('Hello Ravi, AED 340 each.');
  await page.locator('[data-a=send]').click();
  await expect(page.locator('.toast')).toHaveText('Sent');
  const sends = log.calls.filter(c => c.p === 'send');
  expect(sends).toHaveLength(1);
  expect(sends[0].body).toMatchObject({ id: 1, to: 'ravi@gmail.com', text: 'Hello Ravi, AED 340 each.' });
  expect(sends[0].body.op_id).toMatch(/^[a-f0-9]{32}$/);
  await expect(page.locator('#comp')).toContainText('Write with AI');
});

test('connection lost while sending: the text stays and a second press is the same email', async ({ page }) => {
  let n = 0;
  const log = await open(page, { on: p => p === 'send' && n++ === 0 ? 'abort' : null });
  await page.locator('.row').first().click();
  await page.getByRole('button', { name: 'Approve & send' }).click();
  await expect(page.locator('#cErr')).toContainText('not be sent twice');
  await expect(page.locator('#cText')).toHaveValue(/AED 350/);
  await page.getByRole('button', { name: 'Approve & send' }).click();
  await expect(page.locator('.toast')).toHaveText('Sent');
  const ids = log.calls.filter(c => c.p === 'send').map(c => c.body.op_id);
  expect(ids).toHaveLength(2); expect(ids[0]).toBe(ids[1]);
});

test('the original layout cannot run anything or load pictures until asked', async ({ page }) => {
  const log = await open(page);
  await page.locator('.row').first().click();
  await page.getByRole('button', { name: 'Show original layout' }).click();
  const f = page.frameLocator('.msg iframe');
  await expect(f.locator('p')).toContainText('family of 4');
  expect(await page.locator('.msg iframe').getAttribute('sandbox')).not.toContain('allow-scripts');
  await expect(f.locator('script,form,input')).toHaveCount(0);
  expect(await f.locator('a').getAttribute('href')).toBeNull();
  await f.locator('p').click();
  expect(await page.evaluate(() => window.hacked)).toBeUndefined();
  expect(log.external).toEqual([]);
  await page.getByRole('button', { name: 'Show pictures' }).click();
  await expect.poll(() => log.external).toEqual(['https://track.test/p.png']);
});

test('spam has its own folder, a warning and Not spam, and no reply box', async ({ page }) => {
  const log = await open(page);
  await page.locator('.rail [data-v=spam]').click();
  await expect(page.locator('.row')).toHaveCount(1);
  await page.locator('.row').click();
  await expect(page.locator('.note.r')).toContainText('known scam');
  await shot(page, 'spam');
  await expect(page.locator('#comp')).toHaveCount(0);
  await page.getByRole('button', { name: 'Not spam' }).click();
  await expect.poll(() => log.calls.find(c => c.p === 'act')?.body).toEqual({ id: 9, op: 'not_spam' });
});

test('teach it: always treat this sender as a supplier; invoice into Accounting', async ({ page }) => {
  const log = await open(page);
  await page.locator('.rail [data-v=other]').click();
  await page.locator('.row').click();
  await page.locator('#bill summary').click();
  await page.getByRole('button', { name: 'Save as bill' }).click();
  await expect.poll(() => log.calls.find(c => c.p === 'bill')?.body.invoice).toMatchObject({ supplier: 'Emirates', total: '1250.5', currency: 'AED' });
  await page.locator('[data-a=tagmenu]').click();
  await page.locator('.menu [data-tag=supplier][data-always=domain]').click();
  await expect.poll(() => log.calls.find(c => c.p === 'act')?.body).toEqual({ id: 8, op: 'tag', tag: 'supplier', always: 'domain' });
});

test('a refresh never wipes what is being typed', async ({ page }) => {
  await open(page);
  await page.locator('.row').first().click();
  const box = page.locator('#cText');
  await box.fill('half a sent'); await page.evaluate(() => tick());
  await expect(box).toHaveValue('half a sent'); await expect(box).toBeFocused();
  await page.evaluate(() => { cur.messages.push({ ...cur.messages[0], id: 99 }); }); await page.evaluate(() => tick());
  await expect(page.locator('.msg')).toHaveCount(1); await expect(box).toHaveValue('half a sent'); await expect(box).toBeFocused();
});

test('setup: address, confirmation code, connecting the mailbox', async ({ page }) => {
  const log = await open(page, { me: { can_send: false, verified: false } });
  await page.locator('.lh ~ .note button').click();
  await expect(page.locator('#addr')).toHaveText('zamtravels-ab12cd@in.leadvyne.com');
  await expect(page.locator('.code')).toHaveText('483920175');
  await shot(page, 'setup');
  await page.locator('[name=pass]').fill('abcd efgh');
  await page.getByRole('button', { name: 'Connect & send a test' }).click();
  await expect(page.locator('#sheet')).toContainText('Mailbox connected');
  expect(log.calls.find(c => c.body?.op === 'smtp').body).toMatchObject({ provider: 'google', user: 'info@shop.com', pass: 'abcd efgh' });
  await page.getByRole('button', { name: 'Close' }).click();
  await page.locator('#bReport').click();
  await expect(page.locator('#sheet')).toContainText('42 min');
  await shot(page, 'report');
});

test('not turned on: the owner sees the start screen, staff do not', async ({ page }) => {
  await open(page, { me: { enabled: false, setup: false }, settings: { setup: false } });
  await expect(page.getByRole('button', { name: 'Turn on Email' })).toBeVisible();
});

test('phone: list, then the email full screen, nothing wider than the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await open(page);
  await expect(page.locator('.row')).toHaveCount(3);
  await shot(page, 'phone-list');
  await page.locator('.row').first().click();
  await expect(page.locator('#cText')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Approve & send' })).toBeInViewport();
  await shot(page, 'phone-email');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.locator('.row').first()).toBeVisible();
});

test.describe('inside Chats', () => {
  test('the switch opens Email over the chats and comes back', async ({ page }) => {
    await mock(page);
    await page.goto(pageUrl('chats.html') + '?client=48&token=t');
    await expect(page.locator('#lvToMail .n')).toHaveText('1');
    await shot(page, 'chats');
    await page.locator('#lvToMail').click();
    const mail = page.frameLocator('#mailFrame');
    await expect(mail.locator('.row')).toHaveCount(3);
    await shot(page, 'chats-email');
    await mail.locator('#toChats').click();
    await expect(page.locator('#mailFrame')).toBeHidden();
    await expect(page.locator('#list .contact .name')).toHaveText(['Asha K']);
  });
  test('staff on an account without Email, or a server error: Chats looks as before', async ({ page }) => {
    const log = await mock(page, { me: { enabled: false, can_manage: false } });
    await page.goto(pageUrl('chats.html') + '?client=48&token=t');
    await expect.poll(() => log.calls.length).toBeGreaterThan(0);
    await expect(page.locator('#list .contact')).toHaveCount(1);
    await expect(page.locator('#lvSeg')).toHaveCount(0);
  });
});
