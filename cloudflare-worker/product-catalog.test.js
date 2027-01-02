// Products & Services (General accounts): item cleaning, the bot's "which item was named" match,
// its details card / media plan / AI context, and Chats → 📑 AI Proposal (prompt, parse, totals, PDF).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pcIsOn,pcIsDriveLink,pcVideoLinkText,pcCleanItem,pcFindItemsInText,pcItemCard,pcItemSummary,pcWantsDetails,pcShortReply,PC_SHORT_REPLY_RULE,pcStripPrices,pcHasPrice,pcMaskPrices,PC_PRICE_IN_PROPOSAL_LINE,pcMediaPlan,pcContextBlock,pcPriceText,pcMoney,pcTranscript,pcSelection,
  pcProposalPrompt,pcParseProposal,pcProposalDraft,pcCleanProposal,pcProposalTotals,pcProposalPdfName,pcBuildProposalPdf,
  pcCleanCustomer,pcProposalStatus,pcProposalRef,pcProposalValidUntil} from './product-catalog.js';

const HEATER={id:1,kind:'product',name:'Solar Water Heater',category:'Solar',short_description:'Rooftop solar water heater for homes.',
  details:'Stainless steel tank, 5-year warranty.',features:'200 litre tank\nWorks on cloudy days',keywords:'geyser, solar heater',
  price:42000,currency:'INR',price_unit:'',image_url_1:'https://drive.google.com/file/d/img1/view',image_url_2:'',
  voice_note_url:'https://drive.google.com/file/d/voice1/view',brochure_url:'https://drive.google.com/file/d/pdf1/view',status:'active'};
const HEATER_XL={...HEATER,id:2,name:'Solar Water Heater 300L',keywords:'',price:55000};
const AMC={id:3,kind:'service',name:'Annual Maintenance',short_description:'Yearly service visit.',price:2500,currency:'INR',price_unit:'year',status:'active'};
const SURVEY={id:4,kind:'service',name:'Site Survey',price:null,status:'active'};
const OLD={id:5,kind:'product',name:'Old Panel',status:'inactive'};

test('General accounts only: general, blank and unknown industries; not industries with their own catalogue', ()=>{
  assert.equal(pcIsOn({industry:'general'}), true);
  assert.equal(pcIsOn({industry:''}), true);
  assert.equal(pcIsOn({}), true);
  assert.equal(pcIsOn({industry:'Marketing Agency'}), true);
  assert.equal(pcIsOn({industry:'ecommerce'}), false);
  assert.equal(pcIsOn({industry:'Hospitality'}), false);
  assert.equal(pcIsOn(null), false);
});

test('cleaning an item: name required, prices are numbers, media must be links', ()=>{
  assert.deepEqual(pcCleanItem({name:'  '}), {error:'Name is required'});
  assert.equal(pcCleanItem({name:'X',price:'abc'}).error, 'Price must be a number');
  assert.match(pcCleanItem({name:'X',voice_note_url:'my drive'}).error, /voice note url must be a link/);
  const c=pcCleanItem({name:' Solar  Heater ',kind:'SERVICE',price:'42,000',currency:'aed',auto_send:false});
  assert.equal(c.name, 'Solar Heater');
  assert.equal(c.kind, 'service');
  assert.equal(c.price, 42000);
  assert.equal(c.currency, 'AED');
  assert.equal(c.auto_send, 0);
  assert.equal(c.status, 'active');
  assert.equal(pcCleanItem({name:'X',kind:'other'}).kind, 'product');
  assert.equal(pcCleanItem({name:'X',price:''}).price, null);
  // An update only writes what it was given.
  assert.deepEqual(pcCleanItem({status:'inactive'},{partial:true}), {status:'inactive'});
});

test('prices read naturally', ()=>{
  assert.equal(pcMoney(42000,'INR'), 'INR 42,000');
  assert.equal(pcMoney(1234567.5,'AED'), 'AED 1,234,567.50');
  assert.equal(pcPriceText(HEATER), 'INR 42,000');
  assert.equal(pcPriceText(AMC), 'INR 2,500 / year');
  assert.equal(pcPriceText({...AMC,price_unit:'per visit'}), 'INR 2,500 per visit');
  assert.equal(pcPriceText(SURVEY), '');
});

test('the bot finds the item the customer named — whole words, longest name first, never inactive', ()=>{
  const items=[HEATER,HEATER_XL,AMC,SURVEY,OLD];
  assert.deepEqual(pcFindItemsInText(items,'Price of solar water heater?').map(i=>i.id), [1]);
  assert.deepEqual(pcFindItemsInText(items,'do you have the solar water heater 300L').map(i=>i.id), [2]);
  assert.deepEqual(pcFindItemsInText(items,'need a geyser').map(i=>i.id), [1]);
  assert.deepEqual(pcFindItemsInText(items,'Heater and annual maintenance please').map(i=>i.id), [3]);
  assert.deepEqual(pcFindItemsInText(items,'solar heater + annual maintenance').map(i=>i.id), [1,3]);
  assert.deepEqual(pcFindItemsInText(items,'old panel'), []);
  assert.deepEqual(pcFindItemsInText(items,'Site surveys'), []);
  assert.deepEqual(pcFindItemsInText(items,''), []);
});

test('details card, then photos and voice note — never the brochure PDF', ()=>{
  const card=pcItemCard(HEATER);
  assert.match(card, /^📦 \*Solar Water Heater\*/);
  assert.doesNotMatch(card, /💰|INR 42,000/, 'no price in chat — only in the custom proposal');
  assert.match(card, /Stainless steel tank/);
  assert.match(card, /• 200 litre tank\n• Works on cloudy days/);
  assert.match(pcItemCard(AMC), /^🛠️ \*Annual Maintenance\*/);
  // HEATER has a brochure_url, but General clients only ever get a custom proposal.
  assert.deepEqual(pcMediaPlan(HEATER).map(m=>m.kind), ['image','voice']);
  assert.ok(!pcMediaPlan(HEATER).some(m=>m.url===HEATER.brochure_url));
  assert.doesNotMatch(pcContextBlock([HEATER]), /voice note or brochure are sent/);
  assert.match(pcContextBlock([HEATER]), /Never send or promise a brochure/);
  assert.equal(pcMediaPlan(HEATER)[0].caption, '📷 Solar Water Heater');
  assert.deepEqual(pcMediaPlan(AMC), []);
});

test('the AI context lists active items without prices and never inactive ones', ()=>{
  const ctx=pcContextBlock([HEATER,AMC,SURVEY,OLD]);
  assert.match(ctx, /VERIFIED PRODUCTS & SERVICES/);
  assert.match(ctx, /### Products\n- \*\*Solar Water Heater\*\* \| Category: Solar \| Price: only in the custom proposal/);
  assert.doesNotMatch(ctx, /INR \d/);
  assert.match(ctx, /### Services/);
  assert.match(ctx, /Site Survey\*\* \| Price: only in the custom proposal/);
  assert.doesNotMatch(ctx, /Old Panel/);
  assert.equal(pcContextBlock([]), '');
});

test('transcript keeps the newest messages when long', ()=>{
  const rows=[{role:'user',content:'Hi'},{role:'assistant',content:'Hello! How can I help?'},{role:'user',content:'Need a solar heater for 5 people'},{role:'user',content:''}];
  assert.equal(pcTranscript(rows), 'Customer: Hi\nBusiness: Hello! How can I help?\nCustomer: Need a solar heater for 5 people');
  assert.equal(pcTranscript(rows,{maxChars:45}), 'Customer: Need a solar heater for 5 people');
});

test('selection keeps the agent order, merges duplicates, drops unknown and inactive items', ()=>{
  const sel=pcSelection([{id:'3',qty:2},{id:1},{id:'99'},{id:5},{id:3,qty:1}],[HEATER,AMC,OLD]);
  assert.deepEqual(sel.map(s=>[s.item.id,s.qty]), [[3,3],[1,1]]);
});

test('the proposal prompt carries the items, notes and chat, and forbids prices', ()=>{
  const selection=pcSelection([{id:1,qty:2},{id:3}],[HEATER,AMC]);
  const {system,user}=pcProposalPrompt({business:'Sunrise Solar',customer:'Asha',selection,transcript:'Customer: Need hot water for 6 people',notes:'Mention free installation'});
  assert.match(system, /sales consultant at Sunrise Solar/);
  assert.match(system, /Never write any price/);
  assert.match(system, /never add, swap or rename an item/);
  assert.match(user, /- id: 1\n  name: Solar Water Heater\n  type: product\n  quantity: 2/);
  assert.match(user, /highlights: 200 litre tank; Works on cloudy days/);
  assert.match(user, /Agent's notes \(follow these\): Mention free installation/);
  assert.match(user, /Customer: Need hot water for 6 people/);
  assert.doesNotMatch(user, /42000|42,000/);
});

test('parsing the draft: every selected item once, catalogue prices, the AI wording', ()=>{
  const selection=pcSelection([{id:1,qty:2},{id:3}],[HEATER,AMC]);
  const raw='```json\n'+JSON.stringify({title:'Hot water for the Nair family',summary:'You need hot water for 6.',
    items:[{id:'3',description:'Keeps it running.'},{id:'1',description:'Fits a family of 6.',price:1},{id:'77',description:'invented'}],
    benefits:['Local team'],next_steps:['Book a site visit'],terms:['Valid 15 days'],closing:'Thank you!'})+'\n```';
  const p=pcParseProposal(raw,selection);
  assert.equal(p.title, 'Hot water for the Nair family');
  assert.deepEqual(p.items.map(i=>[i.id,i.qty,i.unit_price,i.description]), [['1',2,42000,'Fits a family of 6.'],['3',1,2500,'Keeps it running.']]);
  assert.deepEqual(p.benefits, ['Local team']);
  // An item the AI skipped keeps its own short description.
  const q=pcParseProposal(JSON.stringify({summary:'ok',items:[]}),selection);
  assert.equal(q.items[0].description, 'Rooftop solar water heater for homes.');
  assert.equal(q.title, 'Business Proposal');
  assert.match(pcParseProposal('not json',selection).error, /not valid JSON/);
  assert.match(pcParseProposal('{"title":"x"}',selection).error, /no summary/);
});

test('the draft retries once on an unusable reply and reports a provider error', async ()=>{
  const selection=pcSelection([{id:1}],[HEATER]);
  let calls=0;
  const ok=await pcProposalDraft({selection},async()=>{calls++;return calls===1?'oops':JSON.stringify({summary:'Good fit.'});});
  assert.equal(calls, 2);
  assert.equal(ok.summary, 'Good fit.');
  const bad=await pcProposalDraft({selection},async()=>({error:'quota exceeded'}));
  assert.equal(bad.error, 'quota exceeded');
  assert.match((await pcProposalDraft({selection:[]},async()=>'')).error, /Pick at least one/);
});

test('the reviewed proposal is re-checked, and totals add up', ()=>{
  const p=pcCleanProposal({title:' Offer ',summary:'S',items:[{id:'1',qty:'2',unit_price:'40000',description:'D'},{id:'3',qty:0},{id:'4'},{id:'99'}],
    benefits:'Fast\nLocal',discount_pct:'5',tax_pct:18,tax_label:'GST',valid_days:'15'},[HEATER,AMC,SURVEY]);
  assert.equal(p.title, 'Offer');
  assert.deepEqual(p.items.map(i=>[i.id,i.qty,i.unit_price]), [['1',2,40000],['3',1,2500],['4',1,null]]);
  assert.deepEqual(p.benefits, ['Fast','Local']);
  assert.equal(p.valid_days, 15);
  const t=pcProposalTotals(p);
  assert.deepEqual(t, {currency:'INR',subtotal:82500,discount:4125,tax:14107.5,total:92482.5,priced:2,unpriced:1});
  assert.equal(pcProposalPdfName(p,'Asha Nair'), 'Proposal-Asha-Nair.pdf');
  assert.equal(pcProposalPdfName(p,''), 'Proposal-Offer.pdf');
});

test('the proposal PDF has the title, customer, items, totals and sections', ()=>{
  const p=pcCleanProposal({title:'Hot Water Proposal',summary:'You need hot water for 6 people.',items:[{id:'1',qty:2,description:'Fits a family.'},{id:'4'}],
    benefits:['Local service team'],next_steps:['Site visit'],terms:['Valid for 15 days'],closing:'Thank you.',tax_pct:18,tax_label:'GST',valid_days:15},[HEATER,SURVEY]);
  const bytes=pcBuildProposalPdf(p,{business:'Sunrise Solar',phone:'+91 98000 00000',customer:'Asha',now:new Date('2026-11-14T00:00:00Z')});
  const s=new TextDecoder('latin1').decode(bytes);
  assert.match(s, /^%PDF-1\.4/);
  assert.match(s, /%%EOF\n$/);
  for(const t of ['Hot Water Proposal','PREPARED FOR','Asha','14 Nov 2026','Valid until','29 Nov 2026','OVERVIEW','Solar Water Heater','INR 84,000','INR 42,000','On request',
    'COMMERCIAL SUMMARY','GST \\(18%\\)','INR 99,120','TOTAL','WHY SUNRISE SOLAR','NEXT STEPS','TERMS & CONDITIONS','ACCEPTANCE','Authorised Signatory','1 item is priced on request','Page 1 of'])
    assert.ok(s.includes(t), `PDF has ${t}`);
});

test('the proposal PDF carries the business address, GSTIN, number and the customer address', ()=>{
  const p=pcCleanProposal({title:'Offer',summary:'S',items:[{id:'1',qty:1}],valid_days:15,
    customer:{name:' Asha Nair ',company:'Nair Residence',phone:'+91 98470 12345',email:'asha@example.com',address:'TC 12/345, Pattom\n\nThiruvananthapuram 695004',gstin:'32abcde1234f1z5'}},[HEATER]);
  assert.deepEqual(p.customer, {name:'Asha Nair',company:'Nair Residence',phone:'+91 98470 12345',email:'asha@example.com',address:'TC 12/345, Pattom\nThiruvananthapuram 695004',gstin:'32ABCDE1234F1Z5'});
  const bytes=pcBuildProposalPdf(p,{business:'Sunrise Solar',address:'Galaxy Towers, MG Road\nKochi 682016',phone:'+91 98000 00000',email:'hello@sunrise.in',
    website:'https://sunrise.in/',gstin:'32ZZZZZ1234F1Z5',preparedBy:'Rahul',ref:'PRP-2026-0007',now:new Date('2026-11-14T00:00:00Z')});
  const s=new TextDecoder('latin1').decode(bytes);
  for(const t of ['Galaxy Towers, MG Road','Kochi 682016','sunrise.in','GSTIN: 32ZZZZZ1234F1Z5','PRP-2026-0007','Asha Nair','Nair Residence','TC 12/345, Pattom',
    'Thiruvananthapuram 695004','Phone: +91 98470 12345','Email: asha@example.com','GSTIN: 32ABCDE1234F1Z5','Contact: Rahul','Accepted by Asha Nair'])
    assert.ok(s.includes(t), `PDF has ${t}`);
  assert.ok(!s.includes('https://sunrise.in'));
});

test('proposal status: agent-set, expired after validity, revised when a newer one went out', ()=>{
  const now=new Date('2026-11-20T00:00:00Z');
  assert.equal(pcProposalStatus({status:'sent',valid_until:'2026-11-29T00:00:00Z'},{now}), 'sent');
  assert.equal(pcProposalStatus({status:'negotiating',valid_until:'2026-11-10T00:00:00Z'},{now}), 'expired');
  assert.equal(pcProposalStatus({status:'sent',valid_until:''},{now}), 'sent');
  assert.equal(pcProposalStatus({status:'sent'},{now,newerSent:true}), 'revised');
  assert.equal(pcProposalStatus({status:'accepted',valid_until:'2026-11-10T00:00:00Z'},{now,newerSent:true}), 'accepted');
  assert.equal(pcProposalStatus({status:'rejected'},{now}), 'rejected');
  assert.equal(pcProposalStatus({status:'bogus'},{now}), 'sent');
  assert.equal(pcProposalRef(7,new Date('2026-01-02T00:00:00Z')), 'PRP-2026-0007');
  assert.equal(pcProposalValidUntil({valid_days:15},new Date('2026-11-14T00:00:00Z')), '2026-11-29T00:00:00.000Z');
  assert.equal(pcProposalValidUntil({valid_days:0}), '');
  assert.deepEqual(pcCleanCustomer(null), {name:'',company:'',phone:'',email:'',address:'',gstin:''});
});

test('video link: Drive videos go as a file (worker falls back to the link), other links as a link', ()=>{
  assert.match(pcCleanItem({name:'X',video_url:'not a link'}).error, /video url must be a link/);
  assert.equal(pcCleanItem({name:'X',video_url:' https://youtu.be/abc '}).video_url, 'https://youtu.be/abc');
  assert.equal(pcIsDriveLink('https://drive.google.com/file/d/v1/view'), true);
  assert.equal(pcIsDriveLink('https://www.youtube.com/watch?v=abc'), false);
  // Photos first, then the video, then the voice note (never the brochure).
  const plan=pcMediaPlan({...HEATER,video_url:'https://drive.google.com/file/d/vid1/view'});
  assert.deepEqual(plan.map(m=>m.kind), ['image','video','voice']);
  assert.deepEqual(plan[1], {url:'https://drive.google.com/file/d/vid1/view',kind:'video',drive:true,caption:'🎬 Solar Water Heater'});
  assert.equal(pcMediaPlan({...AMC,video_url:'https://youtu.be/abc'})[0].drive, false);
  assert.equal(pcVideoLinkText(HEATER,'https://youtu.be/abc'), '🎬 Watch the Solar Water Heater video: https://youtu.be/abc');
});

test('inclusions & exclusions: cleaned per item, in the bot card and AI context, carried into proposals', ()=>{
  const it=pcCleanItem({name:'Heater',inclusions:'- Installation\n\n• Stand; Warranty',exclusions:'Civil work'});
  assert.equal(it.inclusions, 'Installation\nStand\nWarranty');
  assert.equal(it.exclusions, 'Civil work');
  assert.ok(!('inclusions' in pcCleanItem({name:'X'},{partial:true})));
  const item={...HEATER,inclusions:'Installation\nStand',exclusions:'Civil work'};
  assert.match(pcItemCard(item), /What's included\*\n• Installation\n• Stand/);
  assert.match(pcItemCard(item), /Not included\*\n• Civil work/);
  assert.match(pcContextBlock([item]), /Included: Installation; Stand \| NOT included: Civil work/);
  const sel=pcSelection([{id:'1',qty:1}],[item]);
  assert.match(pcProposalPrompt({selection:sel}).user, /included: Installation; Stand\n {2}not included: Civil work/);
  const draft=pcParseProposal(JSON.stringify({summary:'ok'}),sel);
  assert.deepEqual([draft.items[0].inclusions,draft.items[0].exclusions,draft.inclusions], [['Installation','Stand'],['Civil work'],[]]);
  // Review edits win; a proposal without lists falls back to the catalogue.
  const edited=pcCleanProposal({summary:'S',items:[{id:'1',inclusions:['Only installation'],exclusions:[]}],inclusions:['Transport'],exclusions:'Permits'},[item]);
  assert.deepEqual([edited.items[0].inclusions,edited.items[0].exclusions,edited.inclusions,edited.exclusions], [['Only installation'],[],['Transport'],['Permits']]);
  assert.deepEqual(pcCleanProposal({summary:'S',items:[{id:'1'}]},[item]).items[0].inclusions, ['Installation','Stand']);
});

test('the PDF puts inclusions & exclusions on a Scope of Work page of its own, only when there are any', ()=>{
  const item={...HEATER,inclusions:'Roof mounting stand',exclusions:'Civil work and roof repairs'};
  const p=pcCleanProposal({title:'Offer',summary:'S',items:[{id:'1'},{id:'3'}],exclusions:['Permits']},[item,AMC]);
  const s=new TextDecoder('latin1').decode(pcBuildProposalPdf(p,{business:'Sunrise Solar'}));
  for(const t of ['Scope of Work','INCLUDED','NOT INCLUDED','1. Solar Water Heater','Roof mounting stand','Civil work and roof repairs','General - applies to the whole proposal','Permits','Nothing listed'])
    assert.ok(s.includes(t), `PDF has ${t}`);
  const count=t=>s.split(t).length-1;
  assert.equal(count('1. Solar Water Heater'), 2, 'item card + scope block');
  assert.equal(count('2. Annual Maintenance'), 1, 'items without lists are left off the scope page');
  const pages=n=>Number(/\/Count (\d+)/.exec(n)[1]);
  const plain=new TextDecoder('latin1').decode(pcBuildProposalPdf(pcCleanProposal({title:'Offer',summary:'S',items:[{id:'3'}]},[AMC]),{business:'Sunrise Solar'}));
  assert.ok(!plain.includes('Scope of Work'));
  assert.ok(pages(s)>pages(plain));
});

test('proposal link template: Meta-safe body, filled parameters, private token, preview bots', async ()=>{
  const {PC_PROPOSAL_TEMPLATE:T,pcProposalTemplateParams,pcProposalTemplateText,pcShareToken,pcIsPreviewBot}=await import('./product-catalog.js');
  assert.equal(T.name, 'leadvyne_proposal_link');
  assert.equal(T.category, 'UTILITY');
  assert.ok(!/^\s*\{\{/.test(T.body) && !/\}\}\s*$/.test(T.body), 'body neither starts nor ends with a variable');
  assert.deepEqual([...T.body.matchAll(/\{\{(\d)\}\}/g)].map(m=>m[1]), ['1','2','3']);
  assert.equal(T.example.length, 3);
  const params=pcProposalTemplateParams({customer:'Asha Nair',title:'Solar\nHot  Water',link:'https://x.test/p/abc'});
  assert.deepEqual(params, ['Asha','Solar Hot  Water','https://x.test/p/abc']);
  assert.deepEqual(pcProposalTemplateParams({}).slice(0,2), ['there','Business Proposal']);
  assert.equal(pcProposalTemplateParams({title:'a        b'})[1], 'a   b');
  assert.match(pcProposalTemplateText(params), /^Hi Asha, please find attached our proposal "Solar Hot  Water"\. You can view and download the PDF here: https:\/\/x\.test\/p\/abc\n\nPlease reply/);
  const t=pcShareToken();
  assert.match(t, /^[A-Za-z0-9]{22}$/);
  assert.notEqual(pcShareToken(), t);
  assert.ok(pcIsPreviewBot('WhatsApp/2.23.20.0 A'));
  assert.ok(pcIsPreviewBot('facebookexternalhit/1.1'));
  assert.ok(!pcIsPreviewBot('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'));
});

test('first mention: a short human summary — short lines, top 3 highlights, no included / not-included lists', ()=>{
  const item={...HEATER,short_description:'AI sales desk for travel agencies that answers every holiday enquiry on WhatsApp, Instagram and website chat in under 60 seconds and qualifies each lead.',
    features:'Answers enquiries around the clock on every channel you use\nQualifies leads automatically\nBranded PDF quotes\nSmart handover',
    inclusions:'3 WhatsApp numbers\n8 users',exclusions:'Meta message charges\nERP setup'};
  const s=pcItemSummary(item);
  assert.match(s, /^📦 \*Solar Water Heater\*\n\n/);
  assert.doesNotMatch(s, /💰|INR/);
  for(const l of s.split('\n').filter(l=>l&&!/^[📦💰✔]/u.test(l))) assert.ok(l.split(' ').length<=6, `line too long: ${l}`);
  assert.match(s, /✔️ Answers enquiries around the clock on…\n/);
  assert.match(s, /✔️ Qualifies leads automatically\n/);
  assert.match(s, /✔️ Branded PDF quotes/);
  assert.doesNotMatch(s, /Smart handover|WhatsApp numbers|Meta message|included/i);
  assert.match(s, /Just reply \*details\* 😊$/);
  // Nothing more to show → no "details" prompt.
  assert.doesNotMatch(pcItemSummary(AMC), /details/);
  assert.equal(pcItemSummary(AMC), '🛠️ *Annual Maintenance*\n\nYearly service visit.');
});

test('the full details go only when the customer asks for them', ()=>{
  for(const t of ['details','Send full details please','what are the features?','What is included?','whats not included','tell me more','more info']) assert.equal(pcWantsDetails(t), true, t);
  for(const t of ['hi','price of solar water heater?','ok thanks','book a demo','']) assert.equal(pcWantsDetails(t), false, t);
});

test('General accounts: a paragraph reply becomes a short summary in short lines', ()=>{
  const para='We set up the CRM, WhatsApp API and AI agent for your agency. It answers enquiries in under a minute. It also qualifies leads, sends quotes and follows up automatically so your team only talks to hot leads. Would you like a demo?';
  const r=pcShortReply(para);
  assert.equal(r, 'We set up the CRM,\nWhatsApp API and AI agent\nfor your agency.\nIt answers enquiries in under a minute.\n\nWould you like a demo?');
  for(const l of r.split('\n')) assert.ok(l.split(' ').length<=7, l);
  // One long sentence → cut at its first clause, with an offer of more.
  assert.equal(pcShortReply('Leadvyne is an AI sales desk that works around the clock: it answers every holiday enquiry on WhatsApp, Instagram and website chat in under 60 seconds.'),
    'Leadvyne is an AI sales\ndesk that works around the clock.\n\nWant the full details? 😊');
  // Already short → unchanged.
  assert.equal(pcShortReply('Sure! Plans start at ₹899/month.\nWould you like a demo?'), 'Sure!\nPlans start at ₹899/month.\nWould you like a demo?');
  // Asked for details → everything kept, list markers gone, still short lines; links never split.
  const d=pcShortReply('**Highlights**\n• AI sales desk that works around the clock on WhatsApp and Instagram\n• Qualifies leads\n• See https://example.com/plans for every plan and price', {wantsDetails:true});
  assert.match(d, /^Highlights\nAI sales desk that works\naround the clock on WhatsApp\nand Instagram\nQualifies leads\n/);
  assert.match(d, /https:\/\/example\.com\/plans/);
  assert.match(PC_SHORT_REPLY_RULE, /4–6 words/);
});

test('a plain yes to "Want the full details?" counts as asking for them', ()=>{
  assert.equal(pcWantsDetails('yes', {lastReply:'Leadvyne is an AI sales desk.\n\nWant the full details? 😊'}), true);
  assert.equal(pcWantsDetails('Yes please', {lastReply:'Want the full details? 😊'}), true);
  assert.equal(pcWantsDetails('yes', {lastReply:'Would you like a demo?'}), false);
  assert.equal(pcWantsDetails('yes'), false);
});

test('General accounts: no price in any bot reply — only in the custom proposal', ()=>{
  // The replies from the Firoz chat (Dec 2026): three different prices went out in chat.
  assert.equal(pcStripPrices('Leadvyne AI Pro handles travel enquiries, quotes, itineraries, bookings, and visa tracking on WhatsApp.\n\n💰 AED 399 / Month\n\nShall we set up a quick demo to see it in action?'),
    `Leadvyne AI Pro handles travel enquiries, quotes, itineraries, bookings, and visa tracking on WhatsApp.\n\n${PC_PRICE_IN_PROPOSAL_LINE}\n\nShall we set up a quick demo to see it in action?`);
  assert.equal(pcStripPrices('Aiingo AI captures enquiries from WhatsApp and Instagram.\n\nAED 77 / Month'),
    `Aiingo AI captures enquiries from WhatsApp and Instagram.\n\n${PC_PRICE_IN_PROPOSAL_LINE}`);
  assert.equal(pcStripPrices('It costs ₹5,999 per month. Want a demo?'), `${PC_PRICE_IN_PROPOSAL_LINE}\n\nWant a demo?`);
  for(const t of ['Rs.500 only','399 dirhams a month','INR 5,999','$49','5999 INR','AED 1.5k']) assert.ok(pcHasPrice(t), t);
  // Not prices: phone numbers, hours, quantities.
  for(const t of ['Call +971 50 123 4567','Open 24/7','For 3 users','Plan 2 of 3']){ assert.equal(pcHasPrice(t), false, t); assert.equal(pcStripPrices(t), t); }
  // Already says the proposal is coming → no extra line.
  assert.equal(pcStripPrices('Price is AED 399.\nYour custom proposal is on its way 😊'), 'Your custom proposal is on its way 😊');
  assert.equal(pcMaskPrices('Starts at AED 399 a month'), 'Starts at (price in proposal) a month');
  assert.match(PC_SHORT_REPLY_RULE, /never write any price/);
});
