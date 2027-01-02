// 🧩 Campaign builder (campaign-builder-ui.js): list → starter → phone list editor with bottom
// sheets → save / publish, the desktop canvas with its side editor, the stage map, and "Add to
// campaign" from selected leads. The Worker (/followups/v3/builder/*) is answered here.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(__dirname, '../campaign-builder-ui.js');
const BASE = 'https://worker.test';
const STAGES = [{ id: 'new', label: 'New' }, { id: 'contacted', label: 'Contacted' }, { id: 'no_response', label: 'No response' }];
const TEMPLATES = [{ name: 'after_contact_day_1', language: 'en', params: ['name'], body: 'Hi {{1}}, thanks for your time!', ours: true }];

async function mount(page, { width = 390, seqs = [] } = {}) {
  await page.setViewportSize({ width, height: 860 });
  const posts = [];
  let saved = null;
  await page.route(`${BASE}/**`, async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname.replace('/followups/v3/builder', '');
    const body = route.request().method() === 'POST' ? JSON.parse(route.request().postData() || '{}') : null;
    if (body) posts.push({ p, body });
    if (p === '') return route.fulfill({ json: { v3_enabled: true, stages: STAGES, fields: ['Source', 'Destination'], team: ['owner@x.test'], limits: { nodes: 60 }, overlaps: [], sequences: saved ? [{ ...saved, counts: { active: 0 }, sent: 0, replied: 0 }] : seqs } });
    if (p === '/templates') return route.fulfill({ json: { templates: TEMPLATES } });
    if (p === '/save') {
      saved = { ...body, id: 7, status: saved?.status || 'draft', version: saved?.version || 0 };
      const missing = body.nodes.some((n) => n.type === 'template' && !n.template_name);
      return route.fulfill({ json: { ok: true, sequence: saved, check: { errors: missing ? ['Step n2: pick an approved WhatsApp template.'] : [], warnings: [] } } });
    }
    if (p === '/publish') { saved = { ...saved, status: 'published', version: 1 }; return route.fulfill({ json: { ok: true, version: 1, moved: 0 } }); }
    if (p === '/seq') return route.fulfill({ json: { sequence: saved, versions: [{ version: 1, published_at: new Date().toISOString() }], stats: { nodes: {}, enrollments: { at_node: {} }, totals: {} }, check: { errors: [], warnings: [] } } });
    if (p === '/enroll') return route.fulfill({ json: { ok: true, done: body.lead_ids?.length || 0, skipped: [] } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.setContent('<div id="cbPane"></div>');
  await page.addScriptTag({ path: script });
  await page.evaluate((base) => window.CampaignBuilderUI.renderPane(document.getElementById('cbPane'), base, 't'), BASE);
  return posts;
}

test('phone: starter → pick a template in the sheet → save shows what to fix → publish', async ({ page }) => {
  const posts = await mount(page);
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /After contacted/ }).click();
  await expect(page.locator('.cb-node', { hasText: 'Campaign start' })).toBeVisible();
  await expect(page.locator('.cb-wait').first()).toHaveText(/Wait 1 day/);
  await expect(page.locator('.cb-node', { hasText: 'WhatsApp template' }).first()).toContainText('Day 2');
  // Save with templates missing → the check lists them.
  await page.locator('.cb-foot [data-act="save"]').click();
  await expect(page.getByText(/to fix before publishing/).first()).toBeVisible();
  // Fill every template from the sheet.
  for (let i = 0; i < 4; i++) {
    await page.locator('.cb-node', { hasText: 'Pick a template' }).first().click();
    const f = page.locator('#cbSheet [data-nf="template_name"]');
    await f.fill('after_contact_day_1');
    await f.dispatchEvent('change');
    await expect(page.locator('#cbSheet .cb-prev')).toHaveText('Hi {{1}}, thanks for your time!');
    await page.locator('#cbSheet [data-act="close"]').click();
  }
  await page.locator('.cb-foot [data-act="publish"]').click();
  await expect(page.getByText('Published v1 ✓')).toBeVisible();
  const save = posts.filter((x) => x.p === '/save').pop().body;
  expect(save.trigger.stage).toBe('contacted');
  expect(save.nodes.filter((n) => n.type === 'template').map((n) => n.params)).toEqual([['name'], ['name'], ['name'], ['name']]);
  expect(posts.some((x) => x.p === '/publish' && x.body.id === 7)).toBe(true);
});

test('phone: "+" adds a branch with its own Yes / No paths; a message after a message gets a wait', async ({ page }) => {
  await mount(page);
  await page.getByRole('button', { name: '+ New campaign' }).click();
  await page.locator('.cb-plus').last().click();
  await page.locator('#cbSheet [data-t="branch"]').click();
  await page.locator('#cbSheet [data-act="close"]').click();
  await expect(page.locator('.cb-col')).toHaveCount(2);
  await expect(page.locator('.cb-col').first()).toContainText('Yes');
  const before = await page.locator('.cb-wait').count();
  // Template right after the last template (index 2 of root: after n2) → wait inserted too.
  await page.locator('[data-act="add"][data-k="root"][data-i="2"]').click();
  await page.locator('#cbSheet [data-t="template"]').click();
  await page.locator('#cbSheet [data-act="close"]').click();
  await expect(page.locator('.cb-wait')).toHaveCount(before + 1);
});

test('desktop: canvas with the step editor beside it, and the stage map', async ({ page }) => {
  await mount(page, { width: 1360, seqs: [{ id: 3, name: 'Kashmir drip', status: 'published', version: 2, trigger: { stage: 'contacted', filters: [] }, settings: {}, nodes: [{ id: 'n1', type: 'wait', days: 1 }, { id: 'n2', type: 'template', template_name: 'x' }, { id: 'n3', type: 'move_stage', stage: 'no_response' }], counts: { active: 4 }, sent: 9, replied: 3 }] });
  await expect(page.locator('.cb-card', { hasText: 'Kashmir drip' })).toContainText('33.3%');
  await page.getByRole('button', { name: '🗺 Stage map' }).click();
  await expect(page.locator('.cb-stage', { hasText: 'Contacted' })).toContainText('Kashmir drip');
  await expect(page.locator('.cb-stage', { hasText: 'Contacted' })).toContainText('then No response');
  await page.getByRole('button', { name: '+ New campaign' }).click();
  await expect(page.locator('.cb-canvas')).toBeVisible();
  await page.locator('.cb-node', { hasText: 'WhatsApp template' }).click();
  await expect(page.locator('.cb-side [data-nf="template_name"]')).toBeVisible();
  await expect(page.locator('#cbSheet')).toHaveCount(0);
});

test('"Add to campaign" for selected leads', async ({ page }) => {
  const posts = await mount(page, { seqs: [{ id: 3, name: 'Kashmir drip', status: 'published', trigger: { stage: 'contacted' }, nodes: [] }] });
  await page.evaluate((base) => window.CampaignBuilderUI.enrollLeads(base, 't', [11, 12]), BASE);
  await page.locator('#cbSheet [data-cb-go]').click();
  await expect(page.locator('#cbSheet [data-cb-out]')).toHaveText('Added 2.');
  expect(posts.find((x) => x.p === '/enroll').body).toEqual({ id: 3, lead_ids: [11, 12] });
});

test('phone app: the lead card shows its campaign, "Open ›" goes straight into it, Back steps out', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mUrl = 'file://' + path.resolve(__dirname, '../m.html');
  const SEQ = { id: 7, name: 'After contacted', status: 'published', version: 1, trigger: { stage: 'contacted', filters: [] }, settings: { on_reply: 'exit', reentry: 'never', after_finish: 'stop', include_existing: false }, nodes: [{ id: 'n1', type: 'wait', days: 1, hours: 0 }, { id: 'n2', type: 'template', template_name: 'after_contact_day_1', params: ['name'] }] };
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    const p = url.pathname;
    if (p.endsWith('/followups/v3/builder')) return route.fulfill({ json: { v3_enabled: true, stages: STAGES, fields: [], team: [], limits: { nodes: 60 }, overlaps: [], sequences: [{ ...SEQ, counts: { active: 1 }, sent: 0, replied: 0 }] } });
    if (p.endsWith('/followups/v3/builder/templates')) return route.fulfill({ json: { templates: TEMPLATES } });
    if (p.endsWith('/followups/v3/builder/seq')) return route.fulfill({ json: { sequence: SEQ, versions: [], stats: { nodes: {}, enrollments: { at_node: {} }, totals: {} }, check: { errors: [], warnings: [] } } });
    if (p.endsWith('/followups/v3/builder/lead')) return route.fulfill({ json: { list: [{ id: 1, sequence_id: 7, sequence_name: 'After contacted', status: 'active', next_label: 'after_contact_day_1', next_due_at: new Date(Date.now() + 864e5).toISOString() }], campaigns: [{ id: 7, name: 'After contacted' }] } });
    if (p.endsWith('/session/me')) return route.fulfill({ json: { email: 'owner@x.test', client: { authentik_email: 'owner@x.test', client_name: 'Couplo' }, session_token: 'fresh' } });
    if (p.endsWith('/chats/v2/counts')) return route.fulfill({ json: { unread: 0, needs: 0, mine: 0, unassigned: 0 } });
    if (p.endsWith('/chats/v2/list')) return route.fulfill({ json: { rows: [] } });
    if (p.endsWith('/followups/v3/leads')) return route.fulfill({ json: { enabled: false, list: [] } });
    if (/\/nocodb\/api\/v2\/tables\/[^/]+\/records$/.test(p)) return route.fulfill({ json: { list: [{ Id: 1, Name: 'Asha', Phone: '919800000001', ClientId: '48', Stage: 'contacted', Date: new Date().toISOString() }] } });
    return route.abort();
  });
  await page.goto(mUrl);
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('lv_cid', '48'); localStorage.setItem('lv_session', 't'); });
  await page.goto(mUrl);
  // @ts-ignore
  await page.evaluate(() => go('leads'));
  await page.locator('#leadList .lead', { hasText: 'Asha' }).locator('.info').click();
  const panel = page.locator('#lsCb');
  await expect(panel).toContainText('After contacted');
  await expect(panel).toContainText('Running');
  await panel.getByRole('button', { name: 'Open ›' }).click();
  const full = page.locator('#cbFull');
  await expect(full).toBeVisible();
  await expect(page.locator('#leadSheet')).toBeHidden();
  await expect(full.locator('.cb-node', { hasText: 'after_contact_day_1' })).toBeVisible();
  // Back: editor → campaign list → builder closed.
  await page.goBack();
  await expect(full.getByText('After contacted').first()).toBeVisible();
  await expect(full.locator('.cb-node')).toHaveCount(0);
  await page.goBack();
  await expect(full).toBeHidden();
  // From the More tab too.
  // @ts-ignore
  await page.evaluate(() => go('more'));
  await page.getByRole('button', { name: 'Campaign builder' }).click();
  await expect(full).toBeVisible();
  await full.getByRole('button', { name: 'Close' }).click();
  await expect(full).toBeHidden();
});

test('a template step can write a new WhatsApp template, which waits for approval, then shows as approved', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 860 });
  let tplStatus = null;
  const v3posts = [];
  await page.route(`${BASE}/**`, async (route) => {
    const url = new URL(route.request().url());
    const body = route.request().method() === 'POST' ? JSON.parse(route.request().postData() || '{}') : null;
    const p = url.pathname;
    if (p === '/followups/v3/templates') { v3posts.push(body); tplStatus = 'PENDING'; return route.fulfill({ json: { ok: true, template: { name: 'lv_kashmir_day_4', label: body.label, language: 'en', params: body.params, status: 'PENDING' } } }); }
    if (p === '/followups/v3/templates/check') { tplStatus = 'APPROVED'; return route.fulfill({ json: { list: [] } }); }
    const b = p.replace('/followups/v3/builder', '');
    if (b === '') return route.fulfill({ json: { v3_enabled: true, stages: STAGES, fields: [], team: [], limits: { nodes: 60 }, overlaps: [], sequences: [] } });
    if (b === '/templates') return route.fulfill({ json: { templates: tplStatus ? [...TEMPLATES, { name: 'lv_kashmir_day_4', label: 'Kashmir day 4', language: 'en', params: ['name', 'interest'], body: 'Hi {{1}}, more about {{2}}?', ours: true, status: tplStatus }] : TEMPLATES } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.setContent('<div id="cbPane"></div>');
  await page.addScriptTag({ path: script });
  await page.evaluate((base) => window.CampaignBuilderUI.renderPane(document.getElementById('cbPane'), base, 't'), BASE);
  await page.getByRole('button', { name: /After contacted/ }).click();
  await page.locator('.cb-node', { hasText: 'Pick a template' }).first().click();
  const sheet = page.locator('#cbSheet');
  await sheet.getByRole('button', { name: '✍️ Write a new template' }).click();
  await sheet.locator('[data-td="label"]').fill('Kashmir day 4');
  const msg = sheet.locator('[data-td="body"]');
  await msg.fill('Hi {{1}}, more about ');
  await sheet.getByRole('button', { name: '+ What they asked about' }).click();
  await expect(msg).toHaveValue('Hi {{1}}, more about {{2}}');
  await msg.press('End');
  await msg.type('?');
  await expect(sheet.locator('[data-cb-tplprev]')).toHaveText('Hi Asha, more about the Kashmir trip?');
  await sheet.getByRole('button', { name: 'Send to WhatsApp for approval' }).click();
  await expect(sheet.locator('.cb-tplst.wait')).toContainText('Waiting for WhatsApp approval');
  expect(v3posts[0]).toMatchObject({ label: 'Kashmir day 4', body: 'Hi {{1}}, more about {{2}}?', params: ['name', 'interest'], category: 'MARKETING', language: 'en' });
  await expect(sheet.locator('[data-nf="template_name"]')).toHaveValue('lv_kashmir_day_4');
  await expect(page.locator('#cbPane .cb-node', { hasText: 'lv_kashmir_day_4' })).toContainText('Waiting for WhatsApp approval');
  await sheet.getByRole('button', { name: '↻ Check status' }).click();
  await expect(sheet.locator('.cb-tplst')).toHaveCount(0);
  await expect(sheet.locator('.cb-prev')).toHaveText('Hi {{1}}, more about {{2}}?');
});

test('travel: the trigger is a 📌 Status Board stage, and a new campaign starts at First call done', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const BOARD = [{ id: 'new', label: '🆕 New inquiry' }, { id: 'first_call', label: '📞 First call done' }, { id: 'c_interested', label: '✅ Interested - decision pending' }];
  await page.route(`${BASE}/**`, async (route) => {
    const p = new URL(route.request().url()).pathname.replace('/followups/v3/builder', '');
    if (p === '') return route.fulfill({ json: { v3_enabled: true, stages: BOARD, stage_source: 'status_board', fields: [], team: [], limits: { nodes: 60 }, overlaps: [], sequences: [] } });
    if (p === '/templates') return route.fulfill({ json: { templates: TEMPLATES } });
    return route.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.setContent('<div id="cbPane"></div>');
  await page.addScriptTag({ path: script });
  await page.evaluate((base) => window.CampaignBuilderUI.renderPane(document.getElementById('cbPane'), base, 't'), BASE);
  await page.getByRole('button', { name: /New campaign/ }).first().click();
  await page.getByRole('button', { name: /Trigger & rules/ }).click();
  await expect(page.getByText('Starts when a lead enters this 📌 Status Board stage')).toBeVisible();
  const sel = page.locator('select[data-f="stage"]');
  await expect(sel).toHaveValue('first_call');
  await expect(sel.locator('option')).toHaveText(['— choose —', '🆕 New inquiry', '📞 First call done', '✅ Interested - decision pending']);
});
