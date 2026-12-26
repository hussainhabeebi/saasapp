// Landing page + the four plan pages: separate SEO per plan, prices in step with the pricing
// cards, and sign-up with just an email without leaving the page.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => readFileSync(path.join(root, f), 'utf8');
const PLANS = [
  ['whatsapp-broadcast', 'basic', '₹699', 'AED 49'],
  ['whatsapp-ai-chatbot', 'standard', '₹1,999', 'AED 99'],
  ['travel-crm', 'business_intelligence', '₹5,999', 'AED 399'],
  ['enterprise-whatsapp-crm', 'marketing_pro', '₹9,999', 'AED 499'],
];

// Everything but local files is blocked; POST /signup answers with `reply` ('down' = no connection).
async function open(page, file, reply = { status: 200, json: { ok: true } }) {
  const posts = [];
  await page.route('**/*', route => {
    const req = route.request();
    if (req.url().startsWith('file:')) return route.continue();
    if (req.url().endsWith('/signup') && req.method() === 'POST') {
      posts.push(req.postDataJSON());
      return reply === 'down' ? route.abort() : route.fulfill({ ...reply, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
    return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
  });
  await page.goto('file://' + path.join(root, file), { waitUntil: 'domcontentloaded' });
  return posts;
}

test('every page has its own title, description, canonical and share image, and is in the sitemap', () => {
  const seen = { title: new Set(), desc: new Set(), h1: new Set() };
  for (const [file, url] of [['index.html', '/'], ...PLANS.map(p => [p[0] + '.html', '/' + p[0]])]) {
    const html = read(file);
    seen.title.add(html.match(/<title>(.*?)<\/title>/)[1]);
    const desc = html.match(/<meta name="description" content="(.*?)"/)[1];
    expect(desc.length).toBeLessThanOrEqual(165);
    seen.desc.add(desc);
    expect(html.match(/<h1/g)).toHaveLength(1);
    seen.h1.add(html.match(/<h1>(.*?)<\/h1>/)[1]);
    expect(html).toContain(`<link rel="canonical" href="https://leadvyne.com${url}">`);
    readFileSync(path.join(root, html.match(/og:image" content="https:\/\/leadvyne\.com\/(.*?)"/)[1]));
    expect(read('sitemap.xml')).toContain(`<loc>https://leadvyne.com${url}</loc>`);
    JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  }
  for (const s of Object.values(seen)) expect(s.size).toBe(5);
});

test('plan pages show the same prices as the pricing cards, and both nginx configs route them', () => {
  const home = read('index.html');
  for (const [slug, tier, inr, aed] of PLANS) {
    const card = home.split('<div class="pc').find(c => c.includes(`data-signup="${tier}"`));
    const page = read(slug + '.html');
    for (const price of [inr, aed]) { expect(card).toContain(price); expect(page.split('class="price"')[1].split('</div>')[0]).toContain(price); }
    expect(card).toContain(`href="/${slug}"`);
    for (const conf of ['nginx.conf', 'nginx.staging.conf']) expect(read(conf)).toContain(slug);
  }
});

test('sign-up from a plan card: one email field, then "check your inbox" on the same page', async ({ page }) => {
  const posts = await open(page, 'index.html');
  await page.locator('.pc a[data-signup="standard"]').click();
  await expect(page.locator('.su-plan')).toContainText('AI Starter');
  await page.locator('.su-dialog input').fill('asha@gmail.com');
  await page.locator('.su-dialog button[type=submit]').click();
  await expect(page.locator('.su-dialog .signup-done')).toContainText('asha@gmail.com');
  await expect(page.locator('.su-dialog .signup-done a')).toHaveAttribute('href', 'https://mail.google.com/');
  expect(posts).toEqual([{ email: 'asha@gmail.com' }]);
});

test('sign-up from the page: a mistyped domain is corrected before sending', async ({ page }) => {
  const posts = await open(page, 'travel-crm.html');
  await page.locator('.hero input').fill('asha@gmial.com');
  await page.locator('.hero button[type=submit]').click();
  await page.locator('.hero .signup-msg button').click();
  await expect(page.locator('.hero .signup-done')).toContainText('asha@gmail.com');
  expect(posts).toEqual([{ email: 'asha@gmail.com' }]);
});

test('sign-up: an existing account is offered Sign in', async ({ page }) => {
  await open(page, 'index.html', { status: 409, json: { exists: true } });
  await page.locator('#heroSignupForm input').fill('old@shop.com');
  await page.locator('#heroSignupBtn').click();
  await expect(page.locator('#heroSignupMsg a')).toHaveText('Sign in');
  await expect(page.locator('#heroSignupBtn')).toBeEnabled();
});

test('sign-up: when the API can’t be reached the app takes over', async ({ page }) => {
  await open(page, 'index.html', 'down');
  await page.locator('#heroSignupForm input').fill('new@shop.com');
  await page.locator('#heroSignupBtn').click();
  await page.waitForURL(/app\.leadvyne\.com\/dashboard\.html\?autoSignup=1&email=new%40shop\.com/);
});

test('scrolling: the booking story changes the screen and the guides light up', async ({ page }) => {
  await open(page, 'index.html');
  await page.locator('.story-step').nth(3).evaluate(e => window.scrollTo({ top: e.getBoundingClientRect().top + scrollY - innerHeight * 0.2, behavior: 'instant' }));
  await expect(page.locator('.scene').nth(3)).toHaveClass(/\bon\b/);
  await expect(page.locator('.scene.on')).toHaveCount(1);
  await expect(page.locator('#journey .guide .w:not(.lit)')).toHaveCount(0);
});

test('reduced motion: explanations are plain, fully readable text', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'index.html');
  await expect(page.locator('.guide .w')).toHaveCount(0);
});
