// Settings → 📇 People & Contacts: the prompt section and the invented phone/email check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bcNormalize, bcPromptBlock, bcFindInventedContact, bcStripInvented, bcAllowedSource, bcPhoneKey, bcPhonesIn, bcEmpty, bcHasContent, bcParse } from './business-contacts.js';

const data=bcNormalize({
  identity:{official_name:'Tripcode Travels LLC', address:'Office 12, Deira, Dubai', phone:'+971 52 931 9100', email:'Hello@Tripcode.ae'},
  departments:[
    {name:'Sales', person:'Rahul', phone:'+971 52 931 9100', handles:'packages, bookings', is_default:true},
    {name:'Visa', person:'Anu', phone:'+971 50 111 2222', handles:'visa status'},
    {name:'Accounts', person:'Owner', phone:'+971 55 999 8888', public:false},
  ],
}).data;
const block=bcPromptBlock(data);
const source=bcAllowedSource(data, 'You are the assistant for Tripcode Travels.'+block);

test('the screenshot case: an invented second number is caught, the real one passes', () => {
  const reply='നിങ്ങൾക്ക് ഈ നമ്പറുകളിൽ ബന്ധപ്പെടാം:\n\n📞 +971 52 795 3891\n📞 +971 52 931 9100';
  assert.equal(bcFindInventedContact(reply, source), '+971 52 795 3891');
  const cleaned=bcStripInvented(reply, source);
  assert.ok(cleaned.includes('+971 52 931 9100'));
  assert.ok(!cleaned.includes('795'));
  assert.equal(bcFindInventedContact(cleaned, source), null);
});

test('the real number written other ways still passes', () => {
  for(const p of ['+971529319100', '052 931 9100', '00971 52 931 9100', '(052) 931-9100'])
    assert.equal(bcFindInventedContact(`Call ${p} please`, source), null, p);
});

test('hidden departments are not in the prompt and their number counts as invented', () => {
  assert.ok(!block.includes('Accounts'));
  assert.ok(!block.includes('999 8888'));
  assert.equal(bcFindInventedContact('Call +971 55 999 8888', bcAllowedSource(data, block)), '+971 55 999 8888');
});

test('prices, dates, times and references are not treated as phone numbers', () => {
  for(const t of ['Package is AED 12500 per person', 'Travel on 2026-11-06 to 2026-11-12', 'Flight at 09:15', 'Booking ref 45829173', 'PNR 12345678', 'Total ₹ 1,29,900', 'Order #102938475'])
    assert.equal(bcFindInventedContact(t, source), null, t);
  assert.deepEqual(bcPhonesIn('Call 3891\n9100'), []);
});

test('invented email addresses are caught, real ones pass', () => {
  assert.equal(bcFindInventedContact('Mail hello@tripcode.ae', source), null);
  assert.equal(bcFindInventedContact('Mail support@tripcode.ae', source), 'support@tripcode.ae');
});

test('a number the customer gave is allowed back', () => {
  const s=bcAllowedSource(data, block, 'my number is 9846012345');
  assert.equal(bcFindInventedContact('We will call you on 9846012345', s), null);
});

test('prompt section: details, one default, rules, and nothing when empty', () => {
  assert.ok(block.includes('## Official business details'));
  assert.ok(block.includes('Official name: Tripcode Travels LLC'));
  assert.ok(block.includes('Email: hello@tripcode.ae'));
  assert.equal(block.split('\n').filter(l=>l.startsWith('- ')&&l.endsWith('[DEFAULT]')).length, 1);
  assert.match(block, /- Sales \(packages, bookings\): Rahul — \+971 52 931 9100.*\[DEFAULT\]/);
  assert.ok(block.includes('Never invent'));
  assert.equal(bcPromptBlock(bcEmpty()), '');
  assert.equal(bcPromptBlock(null), '');
  assert.equal(bcHasContent(bcEmpty()), false);
});

test('normalize: validation, one default, hidden rows never default, bad links dropped', () => {
  const r=bcNormalize({identity:{email:'nope', website:'javascript:alert(1)', logo_url:'http://x/y.png'},
    departments:[{name:'A', phone:'12', public:false, is_default:true}, {name:'B', email:'b@x.com'}, {name:'b'}]});
  assert.ok(r.errors.some(e=>/Main email/.test(e)));
  assert.ok(r.errors.some(e=>/Website/.test(e)));
  assert.ok(r.errors.some(e=>/A: phone/.test(e)));
  assert.ok(r.errors.some(e=>/same name/.test(e)));
  assert.equal(r.data.identity.website, '');
  assert.equal(r.data.identity.logo_url, '');
  assert.deepEqual(r.data.departments.map(d=>d.is_default), [false, true, false]);
  assert.equal(bcPhoneKey('+971 52 931 9100'), bcPhoneKey('0529319100'));
  assert.equal(bcParse('not json'), null);
  assert.equal(bcParse(JSON.stringify(data)).identity.official_name, 'Tripcode Travels LLC');
});

import { bcPickDepartment, bcContactCard, bcLogoForPages, bcLogoForPdf } from './business-contacts.js';

test('hand-over: the department the message is about, else the default; hidden ones never', () => {
  assert.equal(bcPickDepartment(data, 'What is my visa status?').name, 'Visa');
  assert.equal(bcPickDepartment(data, 'I want to book the Bali package').name, 'Sales');
  assert.equal(bcPickDepartment(data, 'എനിക്ക് സഹായം വേണം').name, 'Sales');   // no match → default
  assert.equal(bcPickDepartment(data, 'accounts refund').name, 'Sales');      // Accounts is hidden
});

test('hand-over card: copied exactly from settings, off when switched off', () => {
  const card=bcContactCard(data, 'visa status please');
  assert.equal(card, '👤 Visa — Anu\n📞 +971 50 111 2222 (call / WhatsApp)');
  assert.equal(bcFindInventedContact(card, source), null);
  assert.equal(bcContactCard({...data, handover_contact:false}, 'visa'), '');
  assert.equal(bcContactCard(null, 'visa'), '');
  const noDepts=bcNormalize({identity:{official_name:'Tripcode', phone:'+971 52 931 9100', email:'hi@tripcode.ae'}, departments:[]}).data;
  assert.equal(bcContactCard(noDepts, 'hi'), '🏢 Tripcode\n📞 +971 52 931 9100\n✉️ hi@tripcode.ae');
});

test('logo: uploaded logo first, http Quotation logo as fallback, data URIs kept off pages', () => {
  const withLogo={identity:{logo_url:'https://w/brand/logo/a.png', logo_print_url:'https://w/brand/logo/p.jpg'}};
  assert.equal(bcLogoForPages(withLogo, {quote_logo_url:'https://old/logo.png'}), 'https://w/brand/logo/a.png');
  assert.equal(bcLogoForPages(null, {quote_logo_url:'https://old/logo.png'}), 'https://old/logo.png');
  assert.equal(bcLogoForPages(null, {quote_logo_url:'data:image/png;base64,AAAA'}), '');
  assert.equal(bcLogoForPdf(withLogo, {quote_logo_url:'https://old/logo.png'}), 'https://w/brand/logo/p.jpg');
  assert.equal(bcLogoForPdf(null, {quote_logo_url:'https://old/logo.png'}), 'https://old/logo.png');
  assert.equal(bcNormalize({identity:{logo_print_url:'https://w/p.jpg'}}).data.identity.logo_print_url, 'https://w/p.jpg');
});

import { bcIsContactRequest, bcContactAskOnly, bcContactReply } from './business-contacts.js';

test('contact requests from the screenshot (and other languages) are recognised', () => {
  for(const t of ["I'm in dubai give me a staff member contact", 'Contact number', 'Talk to human', 'I want to talk to staff member',
    'phone no pls', 'can I speak to someone', 'നിങ്ങളുടെ നമ്പർ തരൂ', 'ആളുമായി സംസാരിക്കണം', 'ممكن رقم الهاتف', 'नंबर दो', 'send your email'])
    assert.equal(bcIsContactRequest(t), true, t);
});

test('ordinary messages and customers sharing their own number are not contact requests', () => {
  for(const t of ['Bali package price?', 'my number is 9846012345', 'call me on +971 50 123 4567', 'I will contact you later', 'Hi', 'Do you have visa for Thailand?', ''])
    assert.equal(bcIsContactRequest(t), false, t);
});

test('a product question that only names WhatsApp / phone / mobile / agent is not a contact request', () => {
  // Real case: this got the contact card instead of an answer, because "WhatsApp" alone matched.
  for(const t of ['What is the cost of WhatsApp Business API Platform without AI Replay?', 'Does it work with WhatsApp?',
    'Does it support WhatsApp?', 'Can I use it on mobile?', 'Mobile app available?', 'WhatsApp API pricing',
    'Do you have an AI agent feature?', 'Do you have agents?', 'Is there a human handover option?', 'How many staff can use it?',
    'Phone case price?', 'Do you have email support?', 'Can I send email from the platform?', 'Do you have a contact form integration?',
    'Can I get a number for my business?', 'I need the number of users allowed', 'Do you have WhatsApp number verification?'])
    assert.equal(bcIsContactRequest(t), false, t);
});

test('real asks for a contact are still recognised', () => {
  for(const t of ['Can I get your contact number?', 'what is your whatsapp number', 'give me your WhatsApp number', 'share contact details',
    'need the phone number', 'I want to talk to someone', 'connect me with your team', 'customer care number', 'Contact?', 'Human please', 'Agent'])
    assert.equal(bcIsContactRequest(t), true, t);
});

test('a contact request gets the default card when no department word matches', () => {
  assert.equal(bcContactCard(data, 'Contact number'), '👤 Sales — Rahul\n📞 +971 52 931 9100 (call / WhatsApp)');
});

test('company profile: tagline, bio with line breaks, licence and brand colour', async()=>{
  const {bcNormalize, bcPromptBlock, bcAboutLine, bcClientFields, bcHasContent}=await import('./business-contacts.js');
  const {data, errors}=bcNormalize({identity:{official_name:'Kerala Holidays LLP', tagline:'Kerala, handpicked', licence:'IATA 14-3 1234',
    brand_color:'#0369A1', about:'We plan Kerala trips.\r\n\r\n\r\nSince 2009.  \nFamily run.', address:'MG Road, Kochi', phone:'+91 98470 00000',
    whatsapp:'+91 98470 00001', email:'Hello@KH.in', website:'https://kh.in/'}});
  assert.deepEqual(errors, []);
  assert.equal(data.identity.about, 'We plan Kerala trips.\n\nSince 2009.\nFamily run.');
  assert.equal(data.identity.brand_color, '#0369a1');
  assert.equal(bcHasContent({identity:{about:'Hi'}}), true);
  const block=bcPromptBlock(data);
  assert.match(block, /About the business: We plan Kerala trips\. Since 2009\. Family run\./);
  assert.match(block, /Licence \/ registration: IATA 14-3 1234/);
  assert.equal(bcNormalize({identity:{brand_color:'blue'}}).errors[0], 'Brand colour must be a hex colour like #0369a1.');
  assert.equal(bcAboutLine('One. Two three four. '+'x'.repeat(50), 30), 'One. Two three four.');

  const f=bcClientFields(data);
  assert.equal(f.quote_footer_address, 'MG Road, Kochi\n+91 98470 00000 · WhatsApp +91 98470 00001 · hello@kh.in · kh.in');
  assert.equal(f.brand_color, '#0369a1'); assert.equal(f.quote_accent_color, '#0369a1');
  assert.equal(f.business_name, 'Kerala Holidays LLP');
  assert.equal(f.business_tagline, 'Kerala, handpicked');
  assert.equal(f.business_about, data.identity.about);
  assert.equal(f.google_maps_url, '');
  assert.equal(bcClientFields(bcNormalize({identity:{map_url:'https://maps.app.goo.gl/abc'}}).data).google_maps_url, 'https://maps.app.goo.gl/abc');
  // An empty profile never wipes the PDF address or colour set elsewhere.
  const empty=bcClientFields(bcNormalize({identity:{}}).data);
  assert.equal('quote_footer_address' in empty, false); assert.equal('brand_color' in empty, false); assert.equal('business_name' in empty, false);
});

test('only the ask → the fixed contact reply; a question plus the ask → the AI answers first', () => {
  for(const t of ['Contact number', 'Contact?', "I'm in dubai give me a staff member contact", 'can you please send me your whatsapp number sir',
    'Contact number for Bali package', 'I want to talk to someone', 'നിങ്ങളുടെ നമ്പർ തരൂ', 'ممكن رقم الهاتف'])
    assert.equal(bcContactAskOnly(t), true, t);
  for(const t of ['What is the cost of the gold plan? also send your number', 'Does the API support broadcast campaigns? give me your contact',
    'How long does the visa take, and can I talk to someone'])
    assert.equal(bcContactAskOnly(t), false, t);
});

test('the contact reply reads like a person: who will help, then only the saved number', () => {
  const tech={departments:[{name:'Tech support', person:'Askhay', phone:'+91 92920 78140', whatsapp:true, public:true, is_default:true}]};
  const r=bcContactReply(tech, 'Contact number');
  assert.match(r.lead, /Askhay from our Tech support team/);
  assert.doesNotMatch(r.lead, /Here is who to contact/);
  assert.equal(r.lines, '📞 +91 92920 78140 (call or WhatsApp)');
  // The wording changes with the message, so asking again doesn't get the very same sentence.
  const leads=new Set(['Contact number', 'can I get your number', 'talk to someone', 'phone no pls', 'Human please'].map(t=>bcContactReply(tech, t).lead));
  assert.ok(leads.size>=2, [...leads].join(' | '));
  for(const l of leads) assert.match(l, /^(Of course|Sure|Happy to help)! /);
  // No person saved / the name already ends in "team" / only the main details.
  assert.match(bcContactReply({departments:[{name:'Sales', phone:'+971 52 931 9100', public:true}]}, 'Contact number').lead, /our Sales team/i);
  assert.doesNotMatch(bcContactReply({departments:[{name:'Support team', email:'help@x.com', public:true}]}, 'Contact number').lead, /team team/);
  assert.equal(bcContactReply({identity:{official_name:'Acme', phone:'+91 98470 00000'}}, 'Contact number').lines, '🏢 Acme\n📞 +91 98470 00000');
  assert.equal(bcContactReply({identity:{}}, 'Contact number'), null);
  assert.equal(bcContactReply({...tech, handover_contact:false}, 'Contact number'), null);
});
