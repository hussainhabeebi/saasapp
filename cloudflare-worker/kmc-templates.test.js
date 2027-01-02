// 🏔️ KMC Message Library: templates listed with their approval, edited in place, resubmitted, sent from a message.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './umrah-test-env.js';
import {handleKmc} from './kmc-trips.js';
import {fakeMeta} from './kmc-templates-fake.js';

const BOSS='boss@kmc.org', ACC='acc@kmc.org';
const C={Id:9,client_name:'KMC',industry:'travel',ta_enabled:'Yes',custom_dashboard:'kmc',authentik_email:BOSS,team_emails:ACC};
const tpl=(id,name,status,text,more={})=>({id,name,language:'en',category:'MARKETING',status,components:[{type:'BODY',text}],...more});
function setup(t,list=[],crm={}){
  const env={DB:sqliteD1()}, meta=fakeMeta(list), real=globalThis.fetch;
  globalThis.fetch=meta.fetch; t.after(()=>{ globalThis.fetch=real; });
  const deps={requireSession:async q=>({cid:'9',email:q.headers.get('Authorization').slice(7)}),getClient:async()=>C,json:(d,s=200)=>new Response(JSON.stringify(d),{status:s}),crm:{templateCreds:async()=>meta.creds,...crm}};
  const call=async(path,body,who=BOSS)=>{ const r=await handleKmc(new Request('https://w.test/kmc/templates'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+who},...(body?{body:JSON.stringify(body)}:{})}),env,deps); return {status:r.status,...await r.json()}; };
  const row=name=>env.DB.prepare(`SELECT * FROM followup_v3_templates WHERE client_id=9 AND name=?`).bind(name).first();
  return {env,meta,call,row};
}
const MSG={key:'kmc_new_1_en',label:'New Enquiry 1 (English)',body:'Hello! Are you still planning a trip?',category:'MARKETING'};

test('a library message: sent, kept for the Drip Builder, status follows WhatsApp', async t=>{
  const s=setup(t);
  assert.equal((await s.call('/submit',MSG,ACC)).status,403,'admin only');
  assert.equal((await s.call('/submit',{...MSG,key:'../x'})).status,404);
  assert.equal((await s.call('/submit',{...MSG,body:'short'})).status,400);
  assert.equal(s.meta.posts.length,0);
  assert.equal((await s.call('/submit',MSG)).name,'lv_kmc_new_1_en');
  assert.equal((await s.call('/submit',MSG)).status,409,'not twice');
  assert.equal((await s.row('lv_kmc_new_1_en')).status,'PENDING');
  assert.match((await s.call('')).list[0].locked,/still reviewing/);
  s.meta.list[0].status='APPROVED';
  assert.equal((await s.call('',null,ACC)).list[0].status,'APPROVED','everyone sees the status');
  assert.equal((await s.row('lv_kmc_new_1_en')).status,'APPROVED');
  const ml=await s.call('/submit',{...MSG,key:'kmc_new_1_ml',body:'നമസ്കാരം! യാത്ര പ്ലാൻ ചെയ്യുന്നുണ്ടോ?'});
  assert.equal(ml.status,'PENDING'); assert.equal(s.meta.list[1].language,'ml');
});

test('a name WhatsApp still holds after a delete: the next one is used', async t=>{
  const s=setup(t); s.meta.fetch.taken=['lv_kmc_new_1_en'];
  assert.equal((await s.call('/submit',MSG)).name,'lv_kmc_new_1_en_v2');
});

test('rejected: fixed in place under the same name, type can change', async t=>{
  const s=setup(t,[tpl('2','old_offer','REJECTED','Offer offer offer',{rejected_reason:'INVALID_FORMAT',components:[{type:'BODY',text:'Offer offer offer'},{type:'FOOTER',text:'KMC'}]})]);
  assert.equal((await s.call('')).list[0].error,'invalid format');
  assert.equal((await s.call('/edit',{id:'2',name:'old_offer',body:'Hi {{1}}, the Kashmir trip is open.',category:'UTILITY'})).ok,true);
  const [p]=s.meta.posts; assert.equal(p.path,'2'); assert.equal(p.b.category,'UTILITY');
  assert.deepEqual(p.b.components,[{type:'BODY',text:'Hi {{1}}, the Kashmir trip is open.',example:{body_text:[['Asha']]}},{type:'FOOTER',text:'KMC'}]);
  assert.equal((await s.call('/edit',{id:'2',name:'old_offer',body:'Another wording here.'})).status,409,'in review now');
});

test('approved: wording only, same variables; pictures and other accounts are refused', async t=>{
  const s=setup(t,[tpl('1','hello','APPROVED','Hi {{1}}, welcome to KMC.'),tpl('3','pic','APPROVED','See our trips here',{components:[{type:'HEADER',format:'IMAGE'},{type:'BODY',text:'See our trips here'}]})]);
  const edit=body=>s.call('/edit',{id:'1',name:'hello',body});
  assert.match((await edit('Hi {{1}}, welcome to KMC.')).error,/Nothing has changed/);
  assert.match((await edit('Hi {{1}}, {{2}} welcomes you.')).error,/Keep the same/);
  assert.equal((await edit('Hi {{1}}, hello.')).ok,true);
  assert.equal(s.meta.posts[0].b.category,undefined);
  assert.equal((await s.call('/edit',{id:'3',name:'pic',body:'New words for the picture'})).status,409);
  assert.equal((await s.call('/edit',{id:'777',name:'hello',body:'Someone else entirely'})).status,404);
  assert.equal((await s.call('/edit',{id:'3',name:'pic',body:'New words for it'},ACC)).status,403);
});

test('refused by WhatsApp: reason shown, can be sent again; not connected says so', async t=>{
  const s=setup(t); s.meta.fail('Account restricted');
  const real=s.meta.creds.waba_id;
  assert.equal((await s.call('')).error,'Account restricted');
  s.meta.fail('');
  await s.call('/submit',MSG); // creates the row
  await s.env.DB.prepare(`UPDATE followup_v3_templates SET status='ERROR', error='Bad words'`).run(); s.meta.list.length=0;
  const f=(await s.call('')).list[0]; assert.equal(f.error,'Bad words'); assert.equal(f.kind,'custom_kmc_new_1_en');
  assert.equal((await s.call('/submit',{kind:f.kind,body:'Hello! A better message.'})).status,'PENDING');
  s.meta.creds.waba_id=''; const d=await s.call(''); assert.equal(d.connected,false); assert.match(d.error,/Connect/);
  assert.equal((await s.call('/submit',MSG)).status,400); s.meta.creds.waba_id=real;
});
