// Writes the four plan pages and sitemap.xml. Run after changing anything below:
//   node frontend/tools/build-plan-pages.mjs
// The output is committed (the image build has no Node). Prices and limits here must match the
// pricing cards in index.html and CONFIG.BILLING_PRICE_LIST in dashboard.html;
// tests/landing-plan-pages.spec.js checks the pages against index.html.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://leadvyne.com';
const APP = 'https://app.leadvyne.com/dashboard.html';
const h = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const PLANS = [
  {
    slug: 'whatsapp-broadcast', tier: 'basic', name: 'Broadcast', inr: 699, tax: 'incl. GST', aed: 49,
    users: '1', numbers: '1', channels: 'WhatsApp only', ai: 'No',
    title: 'WhatsApp Broadcast Software with CRM, ₹699/mo | Leadvyne',
    desc: 'Send WhatsApp template broadcasts, follow up and organise contacts in one inbox. For shops, salons, gyms and local services. ₹699 incl. GST / AED 49 a month.',
    h1: 'WhatsApp broadcasts for shops and local businesses',
    sub: 'Send your offer to your customer list, answer replies in one inbox and remember who to follow up. You write every reply yourself: this plan has no AI.',
    vis: `<div class="b out card"><b>Weekend offer</b><ul><li>20% off all cotton sarees</li><li>Saturday and Sunday only</li></ul><strong>Show this message in store</strong></div>
        <div class="b in">Is the maroon one still there?</div>
        <div class="line"><b>Follow up with Priya</b><span>Tomorrow</span></div>`,
    feats: [
      ['Template broadcasts', 'Write an offer once, get it approved as a WhatsApp template and send it to the contacts you choose.'],
      ['WhatsApp API inbox with CRM', 'Replies land in one inbox. Each customer has a card with their chat, notes and details beside it.'],
      ['Follow-ups', 'Set a follow-up on a customer so a “let me think about it” doesn’t get forgotten.'],
      ['Contact and lead organisation', 'Sort people into groups, so the next offer goes only to those who care about it.'],
      ['1 user, 1 WhatsApp number', 'Made for an owner or one person at the counter. Extra users can be added later.'],
    ],
    whoTitle: 'Suitable for businesses that sell with offers',
    who: [
      ['Retail and textile shops', 'New stock, festival sales and end-of-season clearances.'],
      ['Salons', 'Quiet-day offers and reminders to come back.'],
      ['Gyms', 'Membership renewals and new batch timings.'],
      ['Supermarkets', 'Weekly deals sent to your regular customers.'],
      ['Local services', 'Service reminders and seasonal offers.'],
    ],
    faq: [
      ['How much is the Broadcast plan?', '₹699 per month including GST in India, or AED 49 per month elsewhere.'],
      ['Does it reply to customers automatically?', 'No. Broadcast has no AI replies. If you want a chatbot that answers day and night, choose AI Starter.'],
      ['How many users and numbers do I get?', 'One user and one WhatsApp number. You can add extra users and channels from Settings → Billing.'],
      ['Can I move to a bigger plan later?', 'Yes. Upgrading adds features and removes nothing.'],
    ],
    guide: 'Got a list of customers and something to tell them? That’s all you need for this plan. Start with your email.',
  },
  {
    slug: 'whatsapp-ai-chatbot', tier: 'standard', name: 'AI Starter', inr: 1999, tax: '+ GST', aed: 99,
    users: '10', numbers: '3', channels: 'Any 3', ai: 'Yes, 24/7',
    title: 'WhatsApp AI Chatbot for Business, ₹1,999/mo | Leadvyne',
    desc: 'A 24/7 AI chatbot for WhatsApp, Instagram, Facebook or website chat, with CRM pipeline and automatic follow-ups. ₹1,999 + GST / AED 99 a month.',
    h1: 'An AI chatbot that answers your customers 24/7',
    sub: 'It replies on WhatsApp, Instagram, Facebook or your website, puts each enquiry in your pipeline and follows up when people go quiet. Your team steps in when it matters.',
    vis: `<div class="b in">Hi, is the houseboat free on 14 March?</div>
        <div class="b out">Hello! For how many guests, and would you like one night or two?</div>
        <div class="b in">4 of us, one night</div>
        <div class="line"><b>New lead · 4 guests · 14 Mar</b><span>In pipeline</span></div>`,
    feats: [
      ['24/7 AI chatbot', 'It answers from the information you give it, at midnight and on holidays too.'],
      ['Any 3 channels', 'Pick three from WhatsApp, Instagram, Facebook and website chat. Every message arrives in the same inbox.'],
      ['CRM pipeline', 'See each enquiry move from new to won, and who on your team is looking after it.'],
      ['Automated follow-ups', 'When a customer stops replying, a reminder goes out without anyone having to remember.'],
      ['Voice notes converted to text', 'Read a voice note instead of playing it, even in a noisy front office.'],
      ['Up to 10 users and 3 WhatsApp numbers', 'Give sales, bookings and support their own logins and numbers.'],
      ['Everything in Broadcast', 'Template broadcasts, the WhatsApp API inbox and contact organisation are included.'],
    ],
    whoTitle: 'Suitable for teams that get the same questions all day',
    who: [
      ['Houseboats, resorts and homestays', 'Dates, guests and rates are asked and answered while you host.'],
      ['Holiday makers', 'Collect destination, dates and budget before an agent calls.'],
      ['Clinics and skincare', 'Answer timing, service and appointment questions after hours.'],
      ['Education and recruitment', 'Reply to every admission or job enquiry, then follow up.'],
      ['Insurance, real estate and interiors', 'Find out what people need and keep long decisions moving.'],
      ['Online stores', 'Handle product questions from Instagram, WhatsApp and your site together.'],
    ],
    faq: [
      ['How much is AI Starter?', '₹1,999 per month plus 18% GST in India (₹2,358 in total), or AED 99 per month elsewhere.'],
      ['Which channels can I connect?', 'Any three in total from WhatsApp, Instagram, Facebook and website chat, with up to three WhatsApp numbers.'],
      ['Can my team take over from the chatbot?', 'Yes. Chats are in a shared inbox, so a person can step in and reply.'],
      ['I run a travel agency. Is this the right plan?', 'It works well for stays and holiday enquiries. If you need packages, itineraries and quotations, choose AI Pro (Travel CRM).'],
    ],
    guide: 'Tell me about your business once and I’ll handle the repeat questions, day and night. Start with your email.',
  },
  {
    slug: 'travel-crm', tier: 'business_intelligence', name: 'AI Pro (Travel CRM)', inr: 5999, tax: 'incl. GST', aed: 399,
    users: '20', numbers: '5', channels: '5, including Email', ai: 'Yes, 24/7',
    title: 'Travel CRM with AI Itineraries & Quotes, ₹5,999/mo | Leadvyne',
    desc: 'Travel agency CRM on WhatsApp: packages, itineraries, quotations and AI proposals in about 5 minutes. For agencies, DMCs and Umrah operators. ₹5,999 / AED 399.',
    h1: 'The travel CRM that writes the proposal in about 5 minutes',
    sub: 'Packages, itineraries and quotations sit inside the chat. The AI replies to the traveller, drafts the proposal and leaves your agent to check it and close.',
    vis: `<div class="b in">Baku for 4, end of March. What would it cost?</div>
        <div class="b card"><b>Baku Family Trip · 4N/5D</b><ul><li>Day 1 · Arrive, Old City walk</li><li>Day 2 · Gobustan mud volcanoes</li><li>Day 3 · Shahdag cable car</li></ul><strong>Proposal ready to send</strong></div>
        <div class="line"><b>4 travellers · 27 Mar</b><span>Quoted</span></div>`,
    feats: [
      ['Package, itinerary and quotation modules', 'Keep your packages in one place, turn one into a day-by-day plan and send the quote from the same screen.'],
      ['AI proposals in about 5 minutes', 'The AI builds a proposal from the conversation and your packages. You review it before it goes out.'],
      ['WhatsApp Coexistence', 'Keep using the WhatsApp Business app on your phone while the same number works in Leadvyne.'],
      ['Meta Ads Conversion Optimisation', 'Tell Meta which enquiries turned into bookings, so your ads look for more people like them.'],
      ['5 channels, including Email', 'WhatsApp, Instagram, Facebook, website chat and email in one team inbox.'],
      ['Up to 20 users and 5 WhatsApp numbers', 'Separate numbers for holidays, visas or Umrah, with one shared view.'],
      ['Everything in AI Starter', 'The 24/7 chatbot, CRM pipeline, automated follow-ups and voice-to-text are included.'],
    ],
    extra: ['Optional add-ons', [
      ['Supplier API', 'Connect TripJack or Akbar, with 500 searches a month.'],
      ['Branded booking portal', 'Your own booking website, in your name and colours. ₹40,000.'],
    ]],
    whoTitle: 'Suitable for businesses that sell trips',
    who: [
      ['Travel agencies', 'Quote holidays from the chat while the traveller is still interested.'],
      ['Tour operators', 'Reuse packages and adjust the itinerary for each group.'],
      ['DMCs', 'Answer partner agents quickly with a clear day-by-day plan.'],
      ['Umrah and Hajj operators', 'Handle package questions in the season without extra phone staff.'],
    ],
    faq: [
      ['How much is the travel CRM?', '₹5,999 per month including GST in India, or AED 399 per month elsewhere.'],
      ['Is the supplier API included?', 'It is an optional add-on in AI Pro: TripJack or Akbar with 500 searches a month. It is included in Enterprise.'],
      ['Can I get my own booking website?', 'Yes. The branded booking portal is an optional add-on at ₹40,000.'],
      ['Do I have to give up the WhatsApp Business app?', 'No. With WhatsApp Coexistence you keep the app on your phone and use the same number in Leadvyne.'],
      ['How many people can use it?', 'Up to 20 users and 5 WhatsApp numbers. Extra users and channels can be added from Settings → Billing.'],
    ],
    guide: 'Bring me your packages and I’ll help you send the first proposal today. Start with your email.',
  },
  {
    slug: 'enterprise-whatsapp-crm', tier: 'marketing_pro', name: 'Enterprise', inr: 9999, tax: 'incl. GST', aed: 499,
    users: '30', numbers: '10', channels: '10', ai: 'Yes, plus voice',
    title: 'Enterprise WhatsApp CRM with Voice AI, ₹9,999/mo | Leadvyne',
    desc: 'WhatsApp CRM for multi-branch groups: Voice-to-Voice AI, custom workflows, supplier API and a dedicated account manager. ₹9,999 incl. GST / AED 499 a month.',
    h1: 'One WhatsApp CRM for all your branches',
    sub: 'Up to 30 people, 10 WhatsApp numbers and 10 channels, with voice AI, workflows built around how you work and an account manager who knows your setup.',
    vis: `<div class="wave">${[30, 55, 80, 45, 95, 60, 35, 75, 100, 50, 85, 40, 65, 90, 30, 70, 45, 25].map(x => `<i style="height:${x * .7}%"></i>`).join('')}</div>
        <div class="line"><b>Kochi branch</b><span>Voice reply sent</span></div>
        <div class="line"><b>Dubai branch</b><span>Manager approval</span></div>
        <div class="line"><b>Calicut branch</b><span>Assigned to sales</span></div>`,
    feats: [
      ['Voice-to-Voice AI', 'A customer sends a voice note and hears a natural voice back.'],
      ['Custom workflow and SOP automation', 'Your approval steps, handovers and rules, set up to run by themselves.'],
      ['Supplier API included', 'The TripJack or Akbar connection, an add-on in AI Pro, comes with this plan.'],
      ['Up to 30 users, 10 WhatsApp numbers and 10 channels', 'Give each branch or department its own number while head office sees everything.'],
      ['Dedicated account manager', 'One person to call who already knows your setup.'],
      ['Priority support', 'Your requests go to the front of the queue.'],
      ['Everything in AI Pro', 'Travel modules, AI proposals, WhatsApp Coexistence and Meta Ads Conversion Optimisation are included.'],
    ],
    whoTitle: 'Suitable for groups with many teams',
    who: [
      ['Multi-branch travel groups', 'Every branch quotes the same way, with its own number.'],
      ['Hotel and resort chains', 'Enquiries for each property reach the right front desk.'],
      ['Hospital and clinic chains', 'Route patients to the right location and department.'],
      ['Large trading companies', 'Follow your own order and approval steps from the first message.'],
    ],
    faq: [
      ['How much is Enterprise?', '₹9,999 per month including GST in India, or AED 499 per month elsewhere.'],
      ['What if we have more than 30 users?', 'Extra users and channels can be added from Settings → Billing.'],
      ['What is Voice-to-Voice AI?', 'The customer speaks in a voice note and the AI answers with a voice note.'],
      ['Is the supplier API extra?', 'No. It is included in Enterprise.'],
    ],
    guide: 'Create the first login with your email, then bring in your branches one at a time.',
  },
];

const inr = p => '₹' + p.inr.toLocaleString('en-IN');
const cur = (a, b) => `<span class="cur-inr">${a}</span><span class="cur-aed">${b}</span>`;
const form = `<form class="signup-form"><input type="email" class="signup-input" placeholder="Your email" required autocomplete="email" aria-label="Your email"><button type="submit" class="btn-primary">Start free</button></form>
        <div class="signup-msg" aria-live="polite"></div>`;

function jsonLd(p) {
  const url = `${SITE}/${p.slug}`;
  const offer = (price, c) => ({ '@type': 'Offer', url, price: String(price), priceCurrency: c,
    priceSpecification: { '@type': 'UnitPriceSpecification', price: String(price), priceCurrency: c, unitCode: 'MON', ...(c === 'INR' ? { valueAddedTaxIncluded: p.tax.startsWith('incl') } : {}) } });
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': [
    { '@type': 'SoftwareApplication', name: `Leadvyne ${p.name}`, url, description: p.desc, image: `${SITE}/site/og-${p.slug}.jpg`, applicationCategory: 'BusinessApplication', operatingSystem: 'Web, Android',
      publisher: { '@type': 'Organization', '@id': `${SITE}/#org`, name: 'Leadvyne', url: `${SITE}/` }, featureList: p.feats.map(f => f[0]), offers: [offer(p.inr, 'INR'), offer(p.aed, 'AED')] },
    { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Leadvyne', item: `${SITE}/` }, { '@type': 'ListItem', position: 2, name: p.name, item: url }] },
    { '@type': 'FAQPage', mainEntity: p.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ] }).replace(/</g, '\\u003c');
}

const list = rows => rows.map(([t, d]) => `<li><h3>${h(t)}</h3><p>${h(d)}</p></li>`).join('\n      ');
const compare = p => {
  const cell = (q, v) => `<td${q === p ? ' class="me"' : ''}>${v}</td>`;
  const row = (label, f) => `<tr><th scope="row">${label}</th>${PLANS.map(q => cell(q, f(q))).join('')}</tr>`;
  return `<table>
        <thead><tr><td></td>${PLANS.map(q => `<th scope="col"${q === p ? ' class="me"' : ''}>${q === p ? h(q.name) : `<a href="/${q.slug}">${h(q.name)}</a>`}</th>`).join('')}</tr></thead>
        <tbody>
          ${row('Per month', q => cur(`${inr(q)} ${q.tax}`, `AED ${q.aed}`))}
          ${row('Users', q => q.users)}
          ${row('WhatsApp numbers', q => q.numbers)}
          ${row('Channels', q => q.channels)}
          ${row('AI replies', q => q.ai)}
        </tbody>
      </table>`;
};

const page = p => `<!DOCTYPE html>
<!-- Written by tools/build-plan-pages.mjs. Edit that file, not this one. -->
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${h(p.title)}</title>
<meta name="description" content="${h(p.desc)}">
<link rel="canonical" href="${SITE}/${p.slug}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Leadvyne">
<meta property="og:title" content="${h(p.title)}">
<meta property="og:description" content="${h(p.desc)}">
<meta property="og:url" content="${SITE}/${p.slug}">
<meta property="og:image" content="${SITE}/site/og-${p.slug}.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" sizes="48x48" href="site/favicon-48.png">
<link rel="icon" type="image/png" sizes="192x192" href="site/favicon-192.png">
<link rel="apple-touch-icon" href="site/apple-touch-icon.png">
<meta name="theme-color" content="#061419">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="site/plan.css">
<link rel="stylesheet" href="site/site.css">
<script type="application/ld+json">${jsonLd(p)}</script>
<script>/* Visitors in India (time zone Asia/Kolkata) see INR prices; everyone else sees AED. */
try{if(/^Asia\\/(Kolkata|Calcutta)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone||''))document.documentElement.classList.add('cur-in');}catch(e){}</script>
</head>
<body>
<div class="scroll-bar" aria-hidden="true"></div>
<nav>
  <div class="wrap">
    <a href="/" class="brand"><img src="icons/leadvyne-mark.png" width="26" height="26" alt="">Leadvyne</a>
    <div class="nav-r"><a href="/#pricing">All plans</a><a href="${APP}">Sign in</a><a class="nav-cta" href="${APP}?signup=1&amp;plan=${p.tier}" data-signup="${p.tier}">Start free</a></div>
  </div>
</nav>
<main>
<section class="hero">
  <div class="wrap">
    <div class="crumb"><a href="/">Leadvyne</a> / ${h(p.name)}</div>
    <div class="hero-g">
      <div>
        <h1>${h(p.h1)}</h1>
        <p class="sub">${h(p.sub)}</p>
        <div class="price">${cur(inr(p), `AED ${p.aed}`)}<small>per month${cur((p.tax[0] === '+' ? ' ' : ', ') + p.tax, '')}</small></div>
        ${form}
        <p class="note">Free to start. No credit card.</p>
      </div>
      <div class="vis"><img src="site/mascot.webp" width="560" height="656" alt="Leadvyne’s mascot, a smiling green sprout, waving hello">
        <div class="vis-in" aria-hidden="true">
        ${p.vis}
        </div>
      </div>
    </div>
  </div>
</section>
<section class="s">
  <div class="wrap">
    <h2>What you get with ${h(p.name)}</h2>
    <ul class="feats">
      ${list(p.feats)}
    </ul>
${p.extra ? `    <h2 style="margin-top:72px">${p.extra[0]}</h2>
    <ul class="feats">
      ${list(p.extra[1])}
    </ul>
` : ''}  </div>
</section>
<section class="s alt">
  <div class="wrap">
    <h2>${h(p.whoTitle)}</h2>
    <div class="who">
      ${p.who.map(([t, d]) => `<div><h3>${h(t)}</h3><p>${h(d)}</p></div>`).join('\n      ')}
    </div>
  </div>
</section>
<section class="s">
  <div class="wrap">
    <h2>How it compares</h2>
    <div class="tbl">
      ${compare(p)}
    </div>
    <p class="fine">On every plan, extra users and channels can be added from Settings → Billing. <a href="/#pricing">See the full comparison</a></p>
  </div>
</section>
<section class="s alt">
  <div class="wrap faq">
    <h2 style="margin-bottom:20px">Questions about ${h(p.name)}</h2>
    ${p.faq.map(([q, a], i) => `<details${i ? '' : ' open'}><summary>${h(q)}</summary><p>${h(a)}</p></details>`).join('\n    ')}
  </div>
</section>
</main>
<section class="final">
  <div class="wrap">
    <div class="in">
      <h2>Start with your email</h2>
      <div class="guide on-dark"><img src="site/mascot-small.webp" width="84" height="99" alt="" loading="lazy"><p>${h(p.guide)}</p></div>
      <div>
        ${form}
      </div>
    </div>
  </div>
</section>
<footer>
  <div class="wrap">
    <a href="/">Home</a>
    ${PLANS.filter(q => q !== p).map(q => `<a href="/${q.slug}">${h(q.name)}</a>`).join('\n    ')}
    <a href="about.html">About &amp; Contact</a>
    <a href="privacy.html">Privacy Policy</a>
    <a href="terms.html">Terms &amp; Conditions</a>
    <a href="refund-policy.html">Refund &amp; Cancellation</a>
    <a href="${APP}">Sign in</a>
    <p>© 2026 Leadvyne · Powered by Aiingo · Made in Kerala</p>
  </div>
</footer>
<script src="site/site.js"></script>
</body>
</html>
`;

for (const p of PLANS) writeFileSync(path.join(OUT, p.slug + '.html'), page(p));
const urls = ['/', ...PLANS.map(p => '/' + p.slug), '/about.html', '/claude-connector.html', '/privacy.html', '/terms.html', '/refund-policy.html'];
writeFileSync(path.join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url><loc>${SITE}${u}</loc></url>`).join('\n')}
</urlset>
`);
console.log('wrote', PLANS.length, 'plan pages and sitemap.xml');
for (const p of PLANS) console.log(p.slug, 'title', p.title.length, 'desc', p.desc.length);
