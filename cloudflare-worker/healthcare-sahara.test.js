// Healthcare style "Sahara" (healthcare-sahara.js): language → who → patient / lab / non-patient → handover.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saharaIsStyle, saharaDecide, saharaStaffContext, saharaClassify, saharaLangChoice, saharaDetectLang, saharaRedFlag, saharaHandoverReason,
  saharaParseEmiratesId, saharaParseDob, saharaParseName, saharaParseFileOrMobile, saharaLabType, saharaPayChoice,
  saharaMatchInsurance, saharaInOfficeHours, saharaText, saharaCardSummary, saharaCardLabels, saharaRating,
  saharaAttachmentKind, saharaWhoOptions, saharaPromptRules, SAHARA_TEXT } from './healthcare-sahara.js';

const now=new Date('2026-11-22T08:00:00Z'); // 12:00 in Dubai
const step=(text, ctx={}, o={})=>saharaDecide({text, ctx, now, ...o});

test('Sahara needs the Healthcare module (or industry) and the style', ()=>{
  assert.equal(saharaIsStyle({healthcare_enabled:'Yes', healthcare_style:'sahara'}), true);
  assert.equal(saharaIsStyle({industry:'healthcare', healthcare_style:'sahara'}), true);
  assert.equal(saharaIsStyle({healthcare_enabled:'No', industry:'general', healthcare_style:'sahara'}), false);
  assert.equal(saharaIsStyle({healthcare_enabled:'Yes', healthcare_style:''}), false);
  assert.equal(saharaIsStyle(null), false);
});

test('1. a first message gets the welcome and the language buttons', ()=>{
  const a=step('hi');
  assert.equal(a.type, 'reply'); assert.equal(a.key, 'greeting');
  assert.deepEqual(a.options.map(o=>o.value), ['SAHARA_LANG:en','SAHARA_LANG:ar','SAHARA_LANG:ml','SAHARA_LANG:hi']);
  assert.equal(a.patch.stage, 'lang');
  assert.match(saharaText('greeting','en'), /Sahara's AI assistant/);
});

test('a first message that says what it is about skips the language buttons; a greeting\'s intent is remembered through the pick', ()=>{
  const a=step('is my blood test report ready?');
  assert.equal(a.key, 'lab_intro'); assert.equal(a.patch.category, 'lab'); assert.equal(a.patch.lang, 'en');
  const b=step('SAHARA_LANG:en', {stage:'lang', pre:'lab'});
  assert.equal(b.key, 'lab_intro'); assert.equal(b.patch.stage, 'l_name'); assert.equal(b.patch.lang, 'en');
});

test('language: taps, typed names and the script of a typed message', ()=>{
  assert.equal(saharaLangChoice('SAHARA_LANG:ar'), 'ar');
  assert.equal(saharaLangChoice('Arabic'), 'ar');
  assert.equal(saharaLangChoice('العربية'), 'ar');
  assert.equal(saharaLangChoice('മലയാളം'), 'ml');
  assert.equal(saharaLangChoice('hindi'), 'hi');
  assert.equal(saharaLangChoice('book appointment'), '');
  assert.equal(saharaDetectLang('أريد موعد'), 'ar');
  assert.equal(saharaDetectLang('എനിക്ക് ഡോക്ടറെ കാണണം'), 'ml');
  assert.equal(saharaDetectLang('मुझे डॉक्टर चाहिए'), 'hi');
  assert.equal(saharaDetectLang('enikku doctor ne kananam'), 'en');
  // Typing instead of tapping: Arabic text picks Arabic and is read as the ask.
  const a=step('أريد حجز موعد مع طبيب', {stage:'lang'});
  assert.equal(a.lang, 'ar'); assert.equal(a.key, 'ask_patient_type'); assert.equal(a.patch.category, 'patient');
});

test('2. the who-is-messaging buttons', ()=>{
  const a=step('SAHARA_LANG:en', {stage:'lang'});
  assert.equal(a.key, 'who');
  assert.deepEqual(a.options.map(o=>o.title), ['Patient / Appointment','Lab Test / Reports','Job / CV','HR / Staff matter','Supplier / Business','Other']);
  for(const o of saharaWhoOptions('en')) assert.ok(o.title.length<=24);
  for(const o of saharaWhoOptions('ar')) assert.ok(o.title.length<=24);
});

test('2. typed first messages are classified', ()=>{
  const cases=[
    ['I want to book with a dermatologist', 'patient'], ['my son has fever, which doctor?', 'patient'],
    ['is my report ready?', 'lab'], ['what time does the lab open', 'lab'], ['home sample collection please', 'lab'],
    ['I want to send my CV for nurse job', 'job'], ['any vacancies?', 'job'],
    ['my salary is not credited, I work at Sahara', 'hr'], ['annual leave request', 'hr'],
    ['we are a medical supplies supplier, proposal for tie-up', 'business'],
    ['asdf', ''],
  ];
  for(const [t, want] of cases) assert.equal(saharaClassify(t), want, t);
  assert.equal(saharaClassify('', {attachment:'cv'}), 'job');
  assert.equal(saharaClassify('Lab Test / Reports'), 'lab');
  assert.equal(saharaClassify('تحاليل / تقارير'), 'lab');
  assert.equal(saharaClassify('does my insurance apply for dental?'), 'patient');
  assert.equal(saharaAttachmentKind('document', 'John_CV.pdf'), 'cv');
  assert.equal(saharaAttachmentKind('document', 'invoice.pdf'), 'document');
  assert.equal(saharaAttachmentKind('image'), 'image');
});

test('2. unclear → asked once, then handed over', ()=>{
  const a=step('hmm', {stage:'who', lang:'en'});
  assert.equal(a.key, 'ask_unclear'); assert.equal(a.patch.unclear, 1);
  assert.deepEqual(a.options.map(o=>o.value), ['SAHARA_WHO:patient','SAHARA_ELSE']);
  const b=step('SAHARA_ELSE', {stage:'who', lang:'en', unclear:1});
  assert.equal(b.key, 'who_else'); assert.ok(!b.options.some(o=>o.value==='SAHARA_WHO:patient'));
  const c=step('hmm again', {stage:'who', lang:'en', unclear:1});
  assert.equal(c.type, 'handover'); assert.equal(c.card.reason, 'not_understood'); assert.equal(c.patch.stage, 'handed_over');
});

test('2A. existing patient matched on the WhatsApp number skips straight to payment', ()=>{
  const a=step('SAHARA_WHO:patient', {stage:'who', lang:'en'}, {known:{name:'Fatima', file_no:'SMC1001'}});
  assert.equal(a.key, 'welcome_back'); assert.equal(a.patch.stage, 'p_pay'); assert.equal(a.patch.file_no, 'SMC1001');
  assert.match(saharaText('welcome_back','en',{name:'Fatima'}), /Welcome back, Fatima/);
  assert.match(saharaText('welcome_back','en',{name:''}), /^Welcome back 😊/);
});

test('2A. existing patient not matched → file number → payment', ()=>{
  const a=step('SAHARA_WHO:patient', {stage:'who', lang:'en'});
  assert.equal(a.key, 'ask_patient_type');
  const b=step('SAHARA_PT:existing', {stage:'p_type', lang:'en', category:'patient'});
  assert.equal(b.key, 'ask_file');
  const c=step('my file no is SMC-20431', {stage:'p_file', lang:'en'});
  assert.equal(c.key, 'ask_payment'); assert.equal(c.save, 'existing'); assert.equal(c.patch.file_no, 'SMC-20431');
});

test('2A. new patient: consent first (timestamped), then name, date of birth, Emirates ID', ()=>{
  const a=step('New patient', {stage:'p_type', lang:'en'});
  assert.equal(a.key, 'consent'); assert.equal(a.patch.stage, 'p_consent');
  const b=step('SAHARA_CONSENT:yes', {stage:'p_consent', lang:'en'});
  assert.equal(b.patch.consent_at, now.toISOString()); assert.equal(b.key, 'ask_full_name');
  const c=step('My name is Rahul Nair', {stage:'p_name', lang:'en'});
  assert.equal(c.patch.name, 'Rahul Nair'); assert.equal(c.key, 'ask_dob');
  const d=step('31/02/1990', {stage:'p_dob', lang:'en', name:'Rahul Nair'});
  assert.equal(d.key, 'ask_dob_again');
  const e=step('14/03/1990', {stage:'p_dob', lang:'en', name:'Rahul Nair'});
  assert.equal(e.patch.dob, '1990-03-14');
  const f=step('784 1990 1234567 1', {stage:'p_eid', lang:'en', name:'Rahul Nair', dob:'1990-03-14'});
  assert.equal(f.patch.eid, '784-1990-1234567-1'); assert.equal(f.save, 'new'); assert.equal(f.key, 'registered');
  const g=step('12345', {stage:'p_eid', lang:'en', name:'Rahul Nair', dob:'1990-03-14'});
  assert.equal(g.key, 'ask_eid_again'); assert.equal(g.save, undefined);
});

test('2A. declining consent stores nothing and the patient can still ask', ()=>{
  const a=step('No, thanks', {stage:'p_consent', lang:'en'});
  assert.equal(a.key, 'consent_declined'); assert.equal(a.patch.stage, 'p_ready'); assert.equal(a.save, undefined);
});

test('parsers', ()=>{
  assert.equal(saharaParseEmiratesId('784-1985-7654321-2'), '784-1985-7654321-2');
  assert.equal(saharaParseEmiratesId('٧٨٤١٩٨٥٧٦٥٤٣٢١٢'), '784-1985-7654321-2');
  assert.equal(saharaParseEmiratesId('123-1985-7654321-2'), '');
  assert.equal(saharaParseDob('1990-03-14', now), '1990-03-14');
  assert.equal(saharaParseDob('14 March 1990', now), '1990-03-14');
  assert.equal(saharaParseDob('March 14, 1990', now), '1990-03-14');
  assert.equal(saharaParseDob('14/03/2030', now), '');
  assert.equal(saharaParseName('I am Aisha'), 'Aisha');
  assert.equal(saharaParseName('0501234567'), '');
  assert.deepEqual(saharaParseFileOrMobile('+971 50 123 4567'), {mobile:'+971501234567', file_no:''});
  assert.deepEqual(saharaParseFileOrMobile('file SMC1001'), {file_no:'SMC1001', mobile:''});
  assert.equal(saharaParseFileOrMobile('dunno'), null);
});

test('4. cash or insurance', ()=>{
  const ins=[{provider_name:'Daman', plan_name:'Enhanced', preapproval_required:0, covered_services:'Consultations'},
    {provider_name:'Thiqa', preapproval_required:1}];
  assert.equal(saharaPayChoice('SAHARA_PAY:cash'), 'cash');
  assert.equal(saharaPayChoice('I have Daman'), 'insurance');
  const a=step('Cash / Card', {stage:'p_pay', lang:'en'});
  assert.equal(a.key, 'cash_ok'); assert.equal(a.patch.stage, 'p_ready');
  const b=step('Insurance', {stage:'p_pay', lang:'en'}, {insurers:ins});
  assert.equal(b.key, 'ask_insurance'); assert.equal(b.patch.stage, 'p_ins');
  const c=step('Daman enhanced', {stage:'p_ins', lang:'en'}, {insurers:ins});
  assert.equal(c.key, 'insurance_ok'); assert.equal(c.insurance[0].provider_name, 'Daman');
  const d=step('thiqa', {stage:'p_ins', lang:'en'}, {insurers:ins});
  assert.equal(d.type, 'handover'); assert.equal(d.card.reason, 'insurance');
  const e=step('[photo of an insurance card]', {stage:'p_ins', lang:'en'}, {insurers:ins, attachment:'image', attachmentUrl:'https://x/card.jpg'});
  assert.equal(e.type, 'handover'); assert.equal(e.patch.attachment, 'https://x/card.jpg');
  const f=step('Some Unknown Insurer', {stage:'p_ins', lang:'en'}, {insurers:ins});
  assert.equal(f.type, 'handover'); assert.equal(f.patch.insurer, 'Some Unknown Insurer');
  assert.equal(saharaMatchInsurance('my card is daman', ins).length, 1);
  // A question while payment is asked: the AI answers it.
  assert.equal(step('where do I park?', {stage:'p_pay', lang:'en'}).type, 'pass');
});

test('2B. lab: name → file / mobile → request type → handover (results are priority)', ()=>{
  const a=step('SAHARA_WHO:lab', {stage:'who', lang:'en'});
  assert.equal(a.key, 'lab_intro');
  const b=step('Mohammed Ali', {stage:'l_name', lang:'en', category:'lab'});
  assert.equal(b.key, 'lab_ask_id'); assert.equal(b.options[0].value, 'SAHARA_THIS_NUMBER');
  const c=step('SAHARA_THIS_NUMBER', {stage:'l_id', lang:'en', category:'lab', name:'Mohammed Ali'});
  assert.equal(c.key, 'lab_ask_type'); assert.equal(c.patch.mobile, 'whatsapp');
  const d=step('SAHARA_LAB:result', {stage:'l_type', lang:'en', category:'lab', name:'Mohammed Ali', mobile:'whatsapp'});
  assert.equal(d.type, 'handover'); assert.equal(d.card.category, 'lab'); assert.equal(d.card.priority, 1); assert.equal(d.key, 'lab_thanks');
  const e=step('Home sample collection', {stage:'l_type', lang:'en', category:'lab'});
  assert.equal(e.card.priority, 0);
  assert.equal(saharaLabType('is it ready?'), 'status');
  assert.equal(saharaLabType('what does high cholesterol mean'), 'result');
  assert.match(saharaText('lab_thanks','en',{eta:''}), /^Thank you, our lab team will assist you shortly/);
});

test('2C. non-patient: name → purpose (or attachment) → handover', ()=>{
  const a=step('SAHARA_WHO:job', {stage:'who', lang:'en'});
  assert.equal(a.key, 'np_intro'); assert.equal(a.patch.category, 'job');
  const b=step('Priya', {stage:'n_name', lang:'en', category:'job'});
  assert.equal(b.key, 'np_ask_purpose');
  const c=step('', {stage:'n_purpose', lang:'en', category:'job', name:'Priya'}, {attachment:'cv', attachmentUrl:'https://x/cv.pdf'});
  assert.equal(c.type, 'handover'); assert.equal(c.card.category, 'job'); assert.equal(c.patch.attachment, 'https://x/cv.pdf');
  assert.equal(c.key, 'np_thanks');
  // The first message already says what it is about: only the name is asked.
  const d=step('we are a medical supplies supplier, proposal for tie-up', {stage:'who', lang:'en'});
  assert.equal(d.key, 'np_intro'); assert.ok(d.patch.purpose.includes('supplier'));
  const e=step('Ahmed', {stage:'n_name', lang:'en', category:'business', purpose:'proposal'});
  assert.equal(e.type, 'handover'); assert.equal(e.card.category, 'business');
});

test('3. red flags at any step → emergency + urgent card', ()=>{
  for(const t of ['I have chest pain', 'my father cannot breathe', 'heavy bleeding after delivery', 'ألم في الصدر']){
    const a=step(t, {stage:'p_ready', lang:'en', category:'patient'});
    assert.equal(a.type, 'emergency', t); assert.equal(a.card.reason, 'emergency'); assert.equal(a.card.priority, 1);
  }
  assert.equal(step('chest pain').type, 'emergency');
  assert.equal(saharaRedFlag('I want a chest x-ray appointment'), false);
  assert.match(saharaText('emergency','en'), /998/);
});

test('8. handover rules once in the patient flow', ()=>{
  const ctx={stage:'p_ready', lang:'en', category:'patient'};
  assert.equal(step('can I talk to a person', ctx).card.reason, 'human_request');
  assert.equal(step('please call me', ctx).card.reason, 'human_request');
  assert.equal(step('Which tablet should I take for fever and what dose?', ctx).card.reason, 'medical');
  assert.equal(step('I was charged twice, I want a refund', ctx).card.reason, 'complaint');
  assert.equal(step('corporate health package for 50 employees', ctx).card.reason, 'vip');
  // Lab questions later in a patient chat go to the lab path.
  assert.equal(step('is my report ready?', ctx).key, 'lab_intro');
  // Ordinary questions are answered by the AI.
  for(const t of ['Is reception open on Friday?', 'where can I park', 'which doctor speaks Malayalam?', 'is there a female doctor?'])
    assert.equal(step(t, ctx).type, 'pass', t);
  assert.equal(saharaHandoverReason(''), '');
});

test('after staff close the card: patients continue, others are asked again', ()=>{
  const a=step('which doctor speaks Malayalam?', {stage:'closed', lang:'en', category:'patient'});
  assert.equal(a.type, 'pass'); assert.equal(a.patch.stage, 'p_ready');
  const b=step('hello', {stage:'closed', lang:'en', category:'job'});
  assert.equal(b.key, 'who');
});

test('handover cards and labels', ()=>{
  const s=saharaCardSummary({name:'Mohammed', mobile:'whatsapp', lab_type:'result', category:'lab'}, {category:'lab', reason:'lab'},
    [{role:'user', content:'is my report ready'}, {role:'assistant', content:'...'}]);
  assert.match(s, /Category: Lab \/ Reports/); assert.match(s, /Lab request: Question about a result/); assert.match(s, /is my report ready/);
  assert.deepEqual(saharaCardLabels({category:'lab', priority:1}), ['human-requested','sahara-lab','priority']);
  assert.ok(saharaCardLabels({category:'patient', reason:'emergency', priority:1}).includes('urgent'));
});

test('office hours (Dubai time)', ()=>{
  const s={office_open:'08:00', office_close:'21:00', office_days:'0,1,2,3,4,5,6'};
  assert.equal(saharaInOfficeHours(s, new Date('2026-11-22T08:00:00Z')), true);  // 12:00
  assert.equal(saharaInOfficeHours(s, new Date('2026-11-22T18:30:00Z')), false); // 22:30
  assert.equal(saharaInOfficeHours({...s, office_days:'1,2,3,4,5,6'}, new Date('2026-11-22T08:00:00Z')), false); // Sunday
});

test('9. rating replies', ()=>{
  assert.deepEqual(saharaRating('5'), {n:5, band:'high'});
  assert.deepEqual(saharaRating('SAHARA_RATE:2'), {n:2, band:'low'});
  assert.equal(saharaRating('5 doctors'), null);
});

test('Arabic copy exists for every English step', ()=>{
  for(const k of Object.keys(SAHARA_TEXT.en)) assert.ok(SAHARA_TEXT.ar[k]!==undefined, k);
  assert.match(saharaPromptRules('en'), /Let me check with our team/);
  assert.match(saharaPromptRules('en'), /Never give medical advice/);
});

// Real chat (Dec 2026): the customer answered "what time" at the name step, sent the date of birth,
// then swipe-replied to the name question with the full name — and was asked for the date again.
test('2A. details in any order: a time is noted, a name correction never re-asks the date of birth', ()=>{
  const a=step('Around 3pm between 4pm or after 9 any time', {stage:'p_name', lang:'en'});
  assert.equal(a.key, 'ask_name_next'); assert.equal(a.lead, 'noted_time'); assert.equal(a.patch.stage, 'p_name');
  assert.match(a.patch.pref_time, /3pm/);
  const b=step('Ali Imran', {stage:'p_name', lang:'en', pref_time:a.patch.pref_time});
  assert.equal(b.patch.name, 'Ali Imran'); assert.equal(b.key, 'ask_dob');
  const c=step('24/05/1989', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(c.patch.dob, '1989-05-24'); assert.equal(c.key, 'ask_eid');
  // The name correction after the date: the name is updated and the next question is the Emirates ID.
  const d=step('Ali Imran Farman Ali', {stage:'p_eid', lang:'en', name:'Ali Imran', dob:'1989-05-24'});
  assert.equal(d.patch.name, 'Ali Imran Farman Ali'); assert.equal(d.lead, 'name_updated'); assert.equal(d.key, 'ask_eid');
  // …and the same correction while the date question is still open (date + name in one burst, or the name first).
  const e=step('24/05/1989\nAli Imran Farman Ali', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(e.patch.dob, '1989-05-24'); assert.equal(e.patch.name, 'Ali Imran Farman Ali'); assert.equal(e.key, 'ask_eid');
  const f=step('Ali Imran Farman Ali', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(f.key, 'ask_dob'); assert.equal(f.lead, 'name_updated'); assert.notEqual(f.key, 'ask_dob_again');
  // A date of birth that arrived earlier without an answer is used, not asked for again.
  const g=saharaDecide({text:'Ali Imran Farman Ali', ctx:{stage:'p_dob', lang:'en', name:'Ali Imran'}, now, pending:['24/05/1989']});
  assert.equal(g.patch.dob, '1989-05-24'); assert.equal(g.key, 'ask_eid');
});

test('2A. everything in one message registers at once; a wrong date is explained once, then asked plainly', ()=>{
  const a=step('Ali Imran, 24/05/1989, 784-1989-1234567-1', {stage:'p_name', lang:'en'});
  assert.deepEqual([a.patch.name, a.patch.dob, a.patch.eid, a.key, a.save], ['Ali Imran', '1989-05-24', '784-1989-1234567-1', 'registered', 'new']);
  const b=step('I don\'t know', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(b.key, 'ask_dob_again'); assert.equal(b.patch.name, undefined);
  const c=step('not sure', {stage:'p_dob', lang:'en', name:'Ali Imran', dob_tries:1});
  assert.equal(c.key, 'ask_dob_example');
  // A weekday or "next week" is the visit day, noted — never "Sorry, I could not read that date".
  const w=step('Monday evening', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(w.lead, 'noted_time'); assert.equal(w.key, 'ask_dob'); assert.match(w.patch.pref_time, /Monday/);
  // A different person's name at the date step is not taken as a correction.
  const d=step('Fatima Noor', {stage:'p_dob', lang:'en', name:'Ali Imran'});
  assert.equal(d.patch.name, undefined);
  // Already-given details are never asked again.
  const e=step('784199012345671', {stage:'p_eid', lang:'en', name:'Ali', dob:'1990-01-01'});
  assert.equal(e.key, 'registered');
  assert.match(saharaText('name_updated', 'en', {name:'Ali Imran Farman Ali'}), /Ali Imran Farman Ali/);
});

test('no question twice: the same question again → only the acknowledgement, then the team takes over', ()=>{
  // The name was asked; the patient sends a time → the time is noted, the name question is not repeated.
  const a=step('Around 3pm any time', {stage:'p_name', lang:'en', last_ask:'name'});
  assert.equal(a.type, 'reply'); assert.equal(a.key, 'noted_time'); assert.equal(a.lead, undefined);
  assert.match(a.patch.pref_time, /3pm/);
  // Still no name → no second "What is the name?": handed to the team.
  const b=step('hmm', {stage:'p_name', lang:'en', last_ask:'name'});
  assert.equal(b.type, 'handover'); assert.equal(b.key, 'handover_no_answer'); assert.equal(b.card.reason, 'no_answer');
  assert.equal(b.patch.stage, 'handed_over');
  // A wrong date after the date question → the team, not "Sorry, I could not read that date" again and again.
  const c=step('no idea', {stage:'p_dob', lang:'en', name:'Ali', last_ask:'dob'});
  assert.equal(c.type, 'handover');
  // A name correction while the Emirates ID question is open: acknowledged, the ID question is not repeated.
  const d=step('Ali Imran Farman Ali', {stage:'p_eid', lang:'en', name:'Ali Imran', dob:'1989-05-24', last_ask:'eid'});
  assert.equal(d.key, 'name_updated'); assert.equal(d.patch.name, 'Ali Imran Farman Ali'); assert.equal(d.type, 'reply');
  // A real answer moves on and remembers the new question.
  const e=step('24/05/1989', {stage:'p_dob', lang:'en', name:'Ali', last_ask:'dob'});
  assert.equal(e.key, 'ask_eid'); assert.equal(e.patch.last_ask, 'eid');
  // Unclear twice at "who" is unchanged: one rephrase, then the team.
  assert.equal(step('blah', {stage:'who', lang:'en', last_ask:'who'}).type, 'handover');
});

test('staff in the chat: the bot reads them, saves what the patient says and does not talk over them', ()=>{
  const ts=new Date(now.getTime()-5*60000).toISOString();
  const history=[
    {role:'assistant', content:'Thank you. What is the patient\'s full name?'},
    {role:'assistant', by:'agent', agent:'Reception', content:'can you possible at 3pm', ts},
  ];
  const staff=saharaStaffContext(history, {now});
  assert.deepEqual([staff.active, staff.text], [true, 'can you possible at 3pm']);
  // Older than 3 hours, or the bot spoke after the staff → not active.
  assert.equal(saharaStaffContext([{...history[1], ts:new Date(now.getTime()-2*3600000).toISOString()}], {now}).active, true);
  assert.equal(saharaStaffContext([{...history[1], ts:new Date(now.getTime()-181*60000).toISOString()}], {now}).active, false);
  assert.equal(saharaStaffContext([...history, {role:'assistant', content:'bot'}], {now}).active, false);
  // "Ok" to the staff's time: saved as the agreed time, no bot reply.
  const a=step('Ok', {stage:'p_eid', lang:'en', name:'Ali', dob:'1989-05-24', last_ask:'eid'}, {staff});
  assert.equal(a.type, 'quiet'); assert.match(a.patch.pref_time, /3pm \(agreed with Reception\)/);
  // An answer to the staff's question: quiet (no repeated name question while staff is talking).
  const b=step('Around 3pm between 4pm or after 9 any time', {stage:'p_name', lang:'en', last_ask:'name'}, {staff});
  assert.equal(b.type, 'quiet'); assert.match(b.patch.pref_time, /3pm/);
  // The patient's details are saved, but no consent / date-of-birth prompt while staff is talking.
  const c=step('Ali Imran', {stage:'p_name', lang:'en', last_ask:'name'}, {staff});
  assert.equal(c.type, 'quiet'); assert.equal(c.patch.name, 'Ali Imran'); assert.equal(c.patch.stage, 'p_dob');
  // A general question while staff is talking: the staff answers it, not the AI.
  assert.equal(step('is the doctor available?', {stage:'p_ready', lang:'en'}, {staff}).type, 'quiet');
  // A red flag always gets the emergency reply.
  assert.equal(step('chest pain and cannot breathe', {stage:'p_name', lang:'en'}, {staff}).type, 'emergency');
});
