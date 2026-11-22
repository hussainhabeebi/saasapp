// Healthcare style "Sahara" (healthcare-sahara.js): language → who → patient / lab / non-patient → handover.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saharaIsStyle, saharaDecide, saharaClassify, saharaLangChoice, saharaDetectLang, saharaRedFlag, saharaHandoverReason,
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

test('the first message\'s intent is remembered through the language pick', ()=>{
  const a=step('is my blood test report ready?');
  assert.equal(a.patch.pre, 'lab');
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
  const d=step('31/02/1990', {stage:'p_dob', lang:'en'});
  assert.equal(d.key, 'ask_dob_again');
  const e=step('14/03/1990', {stage:'p_dob', lang:'en'});
  assert.equal(e.patch.dob, '1990-03-14');
  const f=step('784 1990 1234567 1', {stage:'p_eid', lang:'en'});
  assert.equal(f.patch.eid, '784-1990-1234567-1'); assert.equal(f.save, 'new'); assert.equal(f.key, 'registered');
  const g=step('12345', {stage:'p_eid', lang:'en'});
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
