// Sahara copy in all four languages (healthcare-sahara.js SAHARA_TEXT).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAHARA_TEXT, SAHARA_LANGS, saharaText, saharaDecide, saharaClassify, saharaPatientType, saharaPayChoice, saharaLabType,
  saharaFormatDate, saharaFormatTime, saharaApptDetail, saharaHasCopy, saharaWhoOptions } from './healthcare-sahara.js';

const vars=(s)=>[...String(s).matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort().join(',');
const len=(s)=>[...String(s)].length;

test('every language has every message, with the same placeholders as English', ()=>{
  for(const lang of SAHARA_LANGS){
    assert.ok(saharaHasCopy(lang), lang);
    for(const [k, en] of Object.entries(SAHARA_TEXT.en)){
      const v=SAHARA_TEXT[lang][k];
      assert.notEqual(v, undefined, `${lang}.${k}`);
      if(typeof en==='object'){
        for(const sub of Object.keys(en)) assert.ok(String(v[sub]||'').trim(), `${lang}.${k}.${sub}`);
      }else{
        if(k!=='insurance_ok') assert.ok(String(v).trim(), `${lang}.${k}`);
        assert.equal(vars(v), vars(en), `${lang}.${k} placeholders`);
      }
    }
  }
});

test('button and list titles fit WhatsApp (20 for buttons, 24 for list rows) in every language', ()=>{
  for(const lang of SAHARA_LANGS){
    const T=SAHARA_TEXT[lang];
    for(const k of Object.keys(T).filter(k=>k.startsWith('btn_'))) assert.ok(len(T[k])<=20, `${lang}.${k}: ${T[k]}`);
    for(const t of Object.values(T.journey_btn)) assert.ok(len(t)<=20, `${lang} journey: ${t}`);
    for(const t of Object.values(T.who_options)) assert.ok(len(t)<=24, `${lang} who: ${t}`);
    for(const t of Object.values(T.lab_types)) assert.ok(len(t)<=24, `${lang} lab: ${t}`);
  }
});

test('the consent and emergency messages carry the facts in every language', ()=>{
  for(const lang of SAHARA_LANGS){
    assert.match(saharaText('emergency', lang), /998/, lang);
    assert.match(saharaText('consent', lang), /UAE|الإمارات/, lang);
    assert.match(saharaText('ask_eid', lang), /784-XXXX-XXXXXXX-X/, lang);
  }
});

test('typed button titles in Malayalam and Hindi are understood', ()=>{
  for(const lang of ['ml','hi']){
    const T=SAHARA_TEXT[lang];
    assert.equal(saharaClassify(T.who_options.lab), 'lab', lang);
    assert.equal(saharaClassify(T.who_options.job), 'job', lang);
    assert.equal(saharaPatientType(T.btn_new), 'new', lang);
    assert.equal(saharaPayChoice(T.btn_insurance), 'insurance', lang);
    assert.equal(saharaLabType(T.lab_types.home), 'home', lang);
    assert.deepEqual(saharaWhoOptions(lang).map(o=>o.title), Object.values(T.who_options));
  }
});

test('an unclear answer in Malayalam / Hindi gets the written question (it used to crash)', ()=>{
  for(const lang of ['ml','hi']){
    const a=saharaDecide({text:'hmm', ctx:{stage:'who', lang}});
    assert.equal(a.key, 'ask_unclear');
    assert.deepEqual(a.options.map(o=>o.title), [SAHARA_TEXT[lang].btn_patient, SAHARA_TEXT[lang].btn_else]);
    const b=saharaDecide({text:SAHARA_TEXT[lang].btn_else, ctx:{stage:'who', lang, unclear:1}});
    assert.notEqual(b.type, undefined);
  }
});

test('dates, times and appointment details in the patient\'s language', ()=>{
  assert.equal(saharaFormatDate('2099-01-10', 'en'), 'Sat, 10 Jan 2099');
  assert.equal(saharaFormatTime('14:05', 'en'), '2:05 PM');
  assert.match(saharaFormatDate('2099-01-10', 'ar'), /يناير/);
  assert.match(saharaFormatDate('2099-01-10', 'ml'), /ജനു/);
  assert.match(saharaFormatDate('2099-01-10', 'hi'), /जन/);
  for(const lang of ['ar','ml','hi']) assert.match(saharaFormatDate('2099-01-10', lang), /10/);
  assert.equal(saharaFormatDate('soon', 'ml'), 'soon');
  assert.equal(saharaApptDetail({doctor_name:'Dr Asha', service_name:'Dental'}, 'ml'), ' (Dr Asha, Dental)');
  assert.equal(saharaApptDetail({}, 'hi'), '');
  assert.equal(saharaText('reminder_24h', 'hi', {name:'Rahul', date:'शनि, 10 जन॰ 2099', time:'10:00 am', detail:' (Dr Asha)'}),
    'नमस्ते, Rahul 👋 याद दिला दें कि कल, शनि, 10 जन॰ 2099 को 10:00 am पर सहारा मेडिकल सेंटर में आपका अपॉइंटमेंट (Dr Asha) है। क्या आप आ पाएँगे?');
});
