// The FMCG order flow end to end on an in-memory D1: chat → order → payment → shipped → delivered → review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fmTurn, fmObserve, fmOnStaff, fmCron, fmOnWebOrder, fmOnOrderStatus, fmRoute, FM_SCHEMA } from './ecom-fmcg-store.js';

function d1(db){ const prepare=sql=>{ let a=[]; const st={ bind(...v){ a=v.map(x=>x===undefined?null:x); return st; }, async run(){ const r=db.prepare(sql).run(...a); return {meta:{changes:Number(r.changes)}}; }, async all(){ return {results:db.prepare(sql).all(...a)}; }, async first(){ return db.prepare(sql).get(...a)||null; } }; return st; }; return {prepare}; }
const WA='919800000001', DAY=864e5;
const DETAILS='Asha, Rose villa, Kollam 691001';
const noon=(()=>{ const d=new Date(); d.setUTCHours(6,30,0,0); return d.getTime(); })();   // 12:00 in India

async function harness(config={}, client={}){
  const env={DB:d1(new DatabaseSync(':memory:'))}, h={env, sent:[], rows:[], tpl:[], stages:[], errors:[], money:{}, window:true, image:'', imageOn:true, ai:null, aiCalls:0, lead:{Id:5,Phone:WA,Stage:'new',Name:'Asha',ConversationID:'42'}, reviews:[]};
  h.products=[['Biriyani Masala 100g',150,20],['Biriyani Masala 200g',300,5],['Mandi Masala 100g',150,9]].map(([name,price,stock],i)=>({Id:i+1,name,price,stock,status:'active',currency:'INR'}));
  h.c={Id:7,client_name:'Our Store',industry:'ecommerce',...client};
  const push=(k,to,text,opt)=>{ h.sent.push({k,text,opt,to}); return opt||null; };
  h.deps={ json:(d,s=200)=>({d,s}), requireSession:async()=>({cid:7,email:h.me||'owner@x.y'}), getClient:async()=>h.c, isEcom:()=>true, fullAccess:(c,me)=>me==='owner@x.y', report:async(e,w,err)=>{ h.errors.push(w+': '+err.message); },
    visibleOrders:async(e,v,id,rows)=>rows.filter(()=>false), products:async()=>h.products.map(p=>({...p})), getLead:async()=>h.lead, recentOrders:async()=>h.rows.slice().reverse(),
    createOrder:async(e,c,f)=>{ if(h.failOrder) throw new Error('down'); const r={Id:100+h.rows.length,CreatedAt:new Date().toISOString(),...f}; h.rows.push(r); return r; }, patchOrder:async(e,c,id,f)=>{ Object.assign(h.rows.find(r=>r.Id===id)||{},f); },
    adjustStock:async(e,c,id,d)=>{ const p=h.products.find(x=>x.Id===id); if(p.stock+d<0) return {short:true,left:p.stock}; p.stock+=d; return {ok:true}; }, markPaid:async(e,c,id,v)=>{ h.money[id]=v; },
    moveStage:async(e,c,l,s)=>{ h.stages.push(s); h.lead.Stage=s; }, kb:async()=>'', ai:async()=>{ h.aiCalls++; return h.ai&&JSON.stringify(h.ai); }, imageOn:()=>h.imageOn, readImage:async()=>h.image, transcribe:async()=>h.voice||'', windowOpen:async()=>h.window, label:async()=>{},
    reviewLink:async()=>'', markReviewed:async(e,c,l)=>{ h.reviews.push(l); }, sendText:async(e,c,to,t)=>push('text',to,t), sendOptions:async(e,c,to,t,o)=>push('options',to,t,o.map(x=>({title:x.title,value:x.value}))), sendPhotoKey:async(e,c,to,k,t)=>push('photo:'+k,to,t), saveBotMessage:async()=>{},
    sendTemplate:async(e,c,x)=>{ h.tpl.push(x); return {ok:true}; }, statusTemplate:async()=>true, listTemplates:async()=>({ok:true,templates:[]}), createTemplate:async()=>({ok:true,status:'PENDING'}), getFile:async()=>null, putFile:async(e,k)=>{ h.qr=k; return true; } };
  const route=(path,body,method='POST')=>fmRoute({method,json:async()=>body,formData:async()=>body},env,h.deps,new URL('https://w.example/fmcg'+path));
  h.route=route;
  const r=await route('/config',{config:{enabled:true,shipping_fee:50,upi_id:'shop@okicici',review_link:'https://g.page/r/x/review',...config}}); assert.equal(r.s,200);
  await env.DB.prepare(`UPDATE fmcg_config SET config_json=json_set(config_json,'$.qr_key','fmcgqr/7/abcdef123456.png')`).run();
  await route('/config',{config:{}});
  let n=0;
  // One customer message, as handleEngineWebhook runs it. Returns what was sent.
  h.say=async(text,x={})=>{ const from=h.sent.length, r=await fmTurn(env,h.deps,h.c,{phone:WA,convId:'42',name:'Asha',text,mediaType:x.image?'image':x.voice?'voice':'text',media:x.image?[{type:'image',url:'https://p/'+(++n)}]:[],stage:h.lead.Stage,lead:h.lead,onStage:s=>{ h.lead.Stage=s; }});
    if(r?.turn){ r.turn.shown=await r.turn.deliver(); if(r.turn.leadFields) Object.assign(h.lead,r.turn.leadFields); h.saved=r.turn.next; await r.turn.afterSave(5); } return {...r, out:h.sent.slice(from), text:h.sent.slice(from).map(s=>s.text).join('\n')}; };
  h.orders=async()=>(await env.DB.prepare('SELECT * FROM fmcg_orders ORDER BY placed_at').all()).results;
  h.chat=async()=>env.DB.prepare('SELECT * FROM fmcg_chats').first();
  h.order=async()=>{ await h.say('FMV:2'); await h.say('2'); await h.say('FMA:no'); await h.say(DETAILS); return h.say('Confirm ✅'); };
  return h;
}

test('the migration file and the tables made on first use are the same', ()=>{
  const sql=['0170_ecom_fmcg','0172_fmcg_live'].map(f=>readFileSync(new URL(`./migrations/${f}.sql`,import.meta.url),'utf8')).join('\n').split('\n').filter(l=>l.startsWith('CREATE')).map(l=>l.replace(/;$/,''));
  assert.deepEqual(sql,FM_SCHEMA);
});

test('order → QR → screenshot → shipped by our team in the chat → delivered → review', async()=>{
  const h=await harness(); let r=await h.order();
  assert.equal(r.out.length,1); assert.equal(r.out[0].k,'photo:fmcgqr/7/abcdef123456.png'); assert.match(r.text,/₹650/); assert.match(r.text,/shop@okicici/);
  assert.equal(h.rows.length,1); assert.equal(h.rows[0].total,650); assert.equal(h.rows[0].items,'2x Biriyani Masala 200g'); assert.match(h.rows[0].delivery_address,/691001/); assert.equal(h.products[1].stock,3); assert.deepEqual(h.stages,['order_placed']);
  // The same Confirm again (a double tap): no second order, no second QR. Asked for, it comes again.
  r=await h.say('FMC:confirm'); assert.equal(h.rows.length,1); assert.equal(r.why,'same-reply'); assert.equal(r.out.length,0);
  r=await h.say('send QR code'); assert.match(r.out[0].k,/photo/);
  assert.match((await h.say('payment done')).text,/screenshot/);
  h.image='{"payment":true,"status":"success","amount":650,"ref":"412345678901","to":"Our Store"}';
  r=await h.say('',{image:true}); assert.match(r.text,/Payment details കിട്ടി/); assert.equal(h.saved,'payment_done'); assert.equal(h.rows[0].status,'processing'); assert.equal(h.money[100],true);
  let o=(await h.orders())[0]; assert.deepEqual([o.stage,o.pay,o.pay_ref,o.pay_amount],['payment_done','claimed','412345678901',650]);
  assert.equal(await fmOnStaff(h.env,h.deps,h.c,{phone:WA,convId:'42',text:`Order ${o.order_no}: will ship tomorrow`,images:[],lead:h.lead}),'');
  assert.equal(await fmOnStaff(h.env,h.deps,h.c,{phone:WA,convId:'42',text:`Order ${o.order_no} shipped, DTDC tracking no M12345678`,images:[],lead:h.lead}),'shipped');
  assert.equal(h.rows[0].status,'shipped'); assert.equal(h.rows[0].tracking_number,'M12345678'); assert.equal(h.stages.at(-1),'shipped');
  r=await h.say('order evide?'); assert.match(r.text,/M12345678/);
  // 6 days: nothing. 7 days: asked once.
  const from=h.sent.length; await fmCron(h.env,h.deps,noon+6*DAY-DAY/2); assert.equal(h.sent.length,from);
  await fmCron(h.env,h.deps,noon+8*DAY); await fmCron(h.env,h.deps,noon+8*DAY+60000); assert.equal(h.sent.length,from+1); assert.match(h.sent.at(-1).text,/കിട്ടിയോ/);
  r=await h.say('കിട്ടി ✅'); assert.match(r.text,/g\.page\/r\/x\/review/); assert.deepEqual(h.stages.slice(-2),['delivered','review_requested']); assert.equal(h.rows[0].status,'delivered'); assert.deepEqual(h.reviews,[5]);
  o=(await h.orders())[0]; assert.equal(o.stage,'review_requested'); assert.deepEqual(h.errors,[]);
});

test('after 24 hours the delivery check uses the approved template, and its button is understood', async()=>{
  const h=await harness({tpl:{delivery_check:{name:'order_delivered_check_ml',lang:'ml'}}}); await h.order(); await h.say('UTR 412345678901'); await fmOnStaff(h.env,h.deps,h.c,{phone:WA,text:'അയച്ചു DTDC M12345678',images:[],lead:h.lead});
  h.window=false; await fmCron(h.env,h.deps,noon+8*DAY); assert.equal(h.tpl.length,1); assert.equal(h.tpl[0].name,'order_delivered_check_ml'); assert.equal(h.tpl[0].params.length,3);
  h.lead.LastAgentMsgAt=new Date().toISOString();
  const r=await h.say('കിട്ടിയില്ല'); assert.match(r.text,/ക്ഷമിക്കണം/); assert.equal(h.lead.Handover,'Yes'); assert.match((await h.chat()).needs_why,/not received/); assert.equal((await h.orders())[0].stage,'shipped');
});

test('no template chosen: our team is asked to check, nothing is sent', async()=>{
  const h=await harness(); await h.order(); await h.say('UTR 412345678901'); await h.route('/order',{id:100,action:'ship',courier:'DTDC',tracking:'M12345678'});
  h.window=false; const n=h.sent.length; await fmCron(h.env,h.deps,noon+8*DAY); assert.equal(h.sent.length,n); assert.match((await h.chat()).needs_why,/choose a WhatsApp template/);
});

test('one reminder after an hour, never a second one', async()=>{
  const h=await harness(); await h.say('hi'); assert.equal((await h.chat()).remind_at,null);   // only looked around: no reminder
  await h.say('FMV:2'); await h.say('FMQ:1'); let n=h.sent.length;
  await fmCron(h.env,h.deps,Date.now()+50*60000); assert.equal(h.sent.length,n);
  await fmCron(h.env,h.deps,Date.now()+61*60000); assert.equal(h.sent.length,n+1); assert.match(h.sent.at(-1).text,/പൂർത്തിയായിട്ടില്ല/);
  await h.say('FMA:no'); n=h.sent.length; await fmCron(h.env,h.deps,Date.now()+3*3600e3); await fmCron(h.env,h.deps,Date.now()+20*3600e3); assert.equal(h.sent.length,n);
});
test('no reminder once the order is paid, or when our team is in the chat', async()=>{
  const h=await harness(); await h.order(); await h.say('UTR 412345678901'); let n=h.sent.length; await fmCron(h.env,h.deps,Date.now()+61*60000); assert.equal(h.sent.length,n);
  const k=await harness(); await k.say('FMV:2'); await fmOnStaff(k.env,k.deps,k.c,{phone:WA,text:'Hello, how can I help?',images:[],lead:k.lead}); n=k.sent.length; await fmCron(k.env,k.deps,Date.now()+61*60000); assert.equal(k.sent.length,n);
});

test('known question answered, unknown one left silent for the team', async()=>{
  const h=await harness(); await h.say('FMV:2'); h.ai={known:true,answer:'200g ₹300 ആണ്.',lines:[],kind:'question'};
  let r=await h.say('200g price ethra?'); assert.equal(r.text,'200g ₹300 ആണ്.'); assert.equal((await h.chat()).step,'qty');
  h.ai={known:false,answer:'',lines:[],kind:'question'}; r=await h.say('Kuwait-ൽ delivery undo?'); assert.equal(r.silent,true); assert.equal(r.out.length,0); assert.match((await h.chat()).needs_text,/Kuwait/);
  h.ai=null; r=await h.say('ethra divasam edukkum?'); assert.equal(r.silent,true);
  assert.equal((await h.say('1')).out.length,1);      // the order goes on from the same step
  assert.equal((await h.say('ok thanks')).silent,true);
});

test('a complaint goes to a person once; the bot then stays out, but a payment still counts', async()=>{
  const h=await harness(); await h.order(); let r=await h.say('ഇന്നലെ വന്ന packet പൊട്ടി'); assert.match(r.text,/ടീം/); assert.equal(h.lead.Handover,'Yes');
  r=await h.say('hello?'); assert.equal(r.silent,true); assert.equal(r.out.length,0);
  r=await h.say('UTR 412345678901'); assert.equal(r.out.length,0); assert.equal((await h.orders())[0].stage,'payment_done');
});

test('screenshots that do not fit are for our team: too little, failed, used before', async()=>{
  const h=await harness(); await h.order();
  h.image='{"payment":true,"status":"success","amount":300,"ref":"412345678901"}'; let r=await h.say('',{image:true}); assert.match(r.text,/check/); assert.equal((await h.orders())[0].stage,'order_placed');
  h.image='{"payment":true,"status":"failed","amount":650,"ref":""}'; r=await h.say('',{image:true}); assert.match(r.text,/പൂർത്തിയായിട്ടില്ല/);
  h.image='{"payment":true,"status":"success","amount":650,"ref":"412345678901"}'; await h.say('',{image:true}); assert.equal((await h.orders())[0].stage,'payment_done');
  await h.say('FMV:1'); await h.say('FMQ:1'); await h.say('FMA:no'); await h.say('FMC:confirm'); assert.equal(h.rows.length,2);
  h.image='{"payment":true,"status":"success","amount":200,"ref":"412345678901"}'; await h.say('',{image:true});
  const o=(await h.orders()).find(x=>x.order_row_id===101); assert.equal(o.stage,'order_placed'); assert.match(o.pay_note,/already used/);
});
test('photo reading off: the screenshot is taken as payment and marked to check', async()=>{
  const h=await harness(); await h.order(); h.imageOn=false; await h.say('',{image:true}); const o=(await h.orders())[0]; assert.deepEqual([o.stage,o.pay],['payment_done','claimed']); assert.match(o.pay_note,/not read/);
});

test('an order form typed in the chat: QR at once, no product questions', async()=>{
  const h=await harness(); const r=await h.say('Name: Asha\nAddress: Rose villa, Kollam\nPincode: 691001\nProduct: Biriyani Masala 200g\nQty: 1'); assert.equal(r.out.length,1); assert.match(r.out[0].k,/photo/); assert.match(r.text,/₹350/); assert.equal(h.rows.length,1);
});
test('website order: shipping added, QR sent when the chat is open, and when they write if it was not', async()=>{
  const h=await harness(), row={Id:55,order_id:'ORD-1',customer_name:'Asha',customer_phone:'9800000001',items:'Biriyani Masala 200g',total:300,currency:'INR',delivery_address:'Rose villa, Kollam 691001',status:'pending',CreatedAt:new Date().toISOString()};
  h.rows.push(row); let p=await fmOnWebOrder(h.env,h.deps,h.c,row); assert.equal(p.total,350); assert.equal(p.upi_id,'shop@okicici'); assert.match(p.qr,/^\/fmcg\/qr\/7\//); assert.match(h.sent[0].k,/photo/); assert.equal(row.total,350);
  const k=await harness(); k.lead=null; const row2={...row,total:300}; k.rows.push(row2); k.deps.getLead=async()=>null;
  assert.equal((await fmOnWebOrder(k.env,k.deps,k.c,row2)).sent,false); k.lead={Id:5,Stage:'new',Phone:WA}; const r=await k.say('hi'); assert.match(r.text,/₹350/); assert.match(r.out[0].k,/photo/);
});

test('someone else took the last packs between the summary and Confirm', async()=>{
  const h=await harness(); await h.say('FMV:2'); await h.say('4'); await h.say('FMA:no'); await h.say(DETAILS); const real=h.deps.adjustStock; h.deps.adjustStock=async()=>({short:true,left:2});
  const r=await h.say('FMC:confirm'); assert.equal(h.rows.length,0); assert.match(r.text,/2 pack/); h.deps.adjustStock=real;
  await h.say('2'); await h.say('FMC:confirm'); assert.equal(h.rows.length,1); assert.equal(h.products[1].stock,3);
});
test('an order that cannot be saved gives the stock back and goes to a person', async()=>{
  const h=await harness(); h.failOrder=true; const r=await h.order(); assert.match(r.text,/ടീം/); assert.equal(h.products[1].stock,5); assert.equal(h.lead.Handover,'Yes');
});

test('taken-over chat: payment and shipping still move the order, nothing is sent', async()=>{
  const h=await harness(); await h.order(); const n=h.sent.length; h.image='{"payment":true,"status":"success","amount":650,"ref":"R1"}';
  assert.equal(await fmObserve(h.env,h.deps,h.c,{phone:WA,convId:'42',text:'',media:[{type:'image',url:'https://p/1'}],lead:h.lead}),true); assert.equal((await h.orders())[0].stage,'payment_done'); assert.equal(h.sent.length,n);
});
test('a sale our team made by hand: payment and tracking are still followed', async()=>{
  const h=await harness(); h.image='{"payment":true,"status":"success","amount":900,"ref":"R9"}'; await h.say('',{image:true}); let o=(await h.orders())[0]; assert.ok(o.order_row_id<0); assert.equal(o.stage,'payment_done'); assert.equal(h.stages.at(-1),'payment_done');
  assert.equal(await fmOnStaff(h.env,h.deps,h.c,{phone:WA,text:'Delhivery AWB 1234567890123',images:[],lead:h.lead}),'shipped'); assert.equal((await h.orders())[0].stage,'shipped');
});
test('while our team is talking the bot does not answer questions', async()=>{
  const h=await harness(); h.lead.LastAgentMsgAt=new Date().toISOString(); h.ai={known:true,answer:'Yes',kind:'question'}; const r=await h.say('is it spicy?'); assert.equal(r.silent,true); assert.equal(h.aiCalls,0);
});

const ago=ms=>new Date(Date.now()-ms).toISOString(), HOUR=3600e3;
const FORM='Name: Asha\nAddress: Rose villa, Kollam\nPincode: 691001\nProduct: Biriyani Masala 200g\nQty: 1';
test('after a teammate wrote, "ok" / "2" / "hi" answers the teammate, never the bot', async()=>{
  const h=await harness(); await h.say('FMV:2'); await h.say('2'); await h.say('FMA:no'); await h.say(DETAILS); assert.equal((await h.chat()).step,'confirm');
  await fmOnStaff(h.env,h.deps,h.c,{phone:WA,text:'200g stock kuravaanu, 100g mathiyo?',images:[],lead:h.lead});
  for(const t of ['ok','yes','2','hi','sheri','evide ninna?']){ const r=await h.say(t); assert.equal(r.silent,true,t); assert.equal(r.out.length,0,t); }
  assert.equal(h.rows.length,0); assert.equal(h.aiCalls,0);
  assert.equal((await h.say('FMC:confirm')).out.length,1); assert.equal(h.rows.length,1);        // the button is for the bot
});
test('a teammate\'s photo or voice note counts too, and so does the Chats thread', async()=>{
  const h=await harness(); await h.say('FMV:2'); await fmOnStaff(h.env,h.deps,h.c,{phone:WA,text:'',images:[],lead:h.lead}); assert.equal((await h.say('2')).silent,true);
  const k=await harness(); await k.say('FMV:2'); k.deps.staffAt=async()=>new Date(Date.now()+5).toISOString(); assert.equal((await k.say('2')).silent,true);
});
test('our team went quiet: only what the bot can surely answer; after a day it is normal again', async()=>{
  const h=await harness(); await h.say('FMV:2'); const old=x=>h.env.DB.prepare(`UPDATE fmcg_chats SET state_json=json_set(state_json,'$.at',?)`).bind(ago(x)).run();
  await old(5*HOUR); h.lead.LastAgentMsgAt=ago(3*HOUR);
  h.ai={known:false,answer:'',lines:[],kind:'other'}; let r=await h.say('appo naale ayakkumo?'); assert.equal(r.silent,true); assert.equal(h.aiCalls,1); assert.match((await h.chat()).needs_why,/Waiting for your reply/);
  h.ai={known:true,answer:'',lines:[],kind:'browse'}; assert.equal((await h.say('okay then tell me')).silent,true); assert.equal((await h.say('hi')).silent,true);
  h.ai={known:true,answer:'200g ₹300 ആണ്.',lines:[],kind:'question'}; assert.equal((await h.say('200g price ethra?')).text,'200g ₹300 ആണ്.');
  const k=await harness(); k.lead.LastAgentMsgAt=ago(25*HOUR); assert.equal((await k.say('hi')).out.length,1);
  const o=await harness(); o.lead.LastAgentMsgAt=ago(60e3); assert.match((await o.say(FORM)).out[0].k,/photo/);      // a complete order is always for the bot
});
test('a teammate answers while the bot is thinking: the bot says nothing, a new order is still kept', async()=>{
  const h=await harness(); let n=0; h.deps.staffAt=async()=>n++?new Date().toISOString():''; let r=await h.say('hi'); assert.equal(r.why,'staff-replied-first'); assert.equal(h.sent.length,0);
  const k=await harness(); k.deps.staffReplied=async()=>true; r=await k.say(FORM); assert.equal(r.why,'staff-replied-first'); assert.equal(k.sent.length,0);
  assert.equal(k.rows.length,1); assert.equal(k.stages.at(-1),'order_placed'); const c=await k.chat(); assert.equal(c.step,'pay'); assert.equal(c.remind_at,null); assert.match(c.needs_why,/send the payment details/);
});
test('no double reply: double tap, the same form twice, the website\'s message after its own order, two messages at once', async()=>{
  const h=await harness(); await h.say('FMP:1'); assert.equal((await h.say('FMP:1')).why,'same-reply'); assert.equal(h.sent.length,1);
  const k=await harness(); await k.say(FORM); const r=await k.say(FORM); assert.equal(r.why,'same-reply'); assert.equal(k.rows.length,1); assert.equal(k.sent.length,1); assert.equal(k.products[1].stock,4);
  const w=await harness(), row={Id:55,order_id:'ORD-1',customer_name:'Asha',customer_phone:'9800000001',items:'Biriyani Masala 200g',total:300,currency:'INR',delivery_address:'Rose villa, Kollam 691001',status:'pending',CreatedAt:new Date().toISOString()};
  w.rows.push(row); await fmOnWebOrder(w.env,w.deps,w.c,row); assert.equal((await w.say(FORM)).silent,true); assert.equal(w.rows.length,1); assert.equal(w.sent.length,1);
  const p=await harness(); p.deps.sleep=()=>new Promise(r=>setTimeout(r,5)); const both=await Promise.all([p.say(FORM),p.say(FORM)]); assert.equal(both.filter(x=>x.silent).length,1); assert.equal(p.rows.length,1); assert.equal(p.sent.length,1);
  assert.equal((await p.env.DB.prepare('SELECT turn_at FROM fmcg_live').first()).turn_at,null);
});
test('a turn that failed does not block the chat', async()=>{
  const h=await harness(), real=h.deps.products; h.deps.products=async()=>{ throw new Error('down'); }; await assert.rejects(h.say('hi')); h.deps.products=real; assert.equal((await h.say('hi')).out.length,1);
});

test('Orders page status → same stage; cancel gives the stock back', async()=>{
  const h=await harness(); await h.order(); await fmOnOrderStatus(h.env,h.deps,h.c,100,'cancelled'); assert.equal(h.products[1].stock,5); assert.equal(h.lead.Stage,'new');
  const k=await harness(); await k.order(); await fmOnOrderStatus(k.env,k.deps,k.c,100,'shipped',{tracking_number:'X1'}); assert.equal((await k.orders())[0].tracking,'X1');
});

test('dashboard: staff see only their chats and cannot change settings; payment check and its undo', async()=>{
  const h=await harness(); await h.order(); await h.say('UTR 412345678901');
  let d=(await h.route('/data',null,'GET')).d; assert.equal(d.orders.length,1); assert.equal(d.config.shipping_fee,50); assert.equal(d.products.length,3);
  assert.equal((await h.route('/order',{id:100,action:'pay_bad'})).s,200); assert.equal((await h.orders())[0].stage,'order_placed'); assert.equal(h.money[100],false);
  assert.equal((await h.route('/order',{id:100,action:'pay_ok'})).d.told,'whatsapp'); assert.equal((await h.orders())[0].pay,'ok');
  h.me='staff@x.y'; d=(await h.route('/data',null,'GET')).d; assert.equal(d.orders.length,0); assert.equal((await h.route('/config',{config:{}})).s,403); assert.equal((await h.route('/order',{id:100,action:'cancel'})).s,403);
});
test('the flow is off until it is switched on, and bad settings are refused', async()=>{
  const env={DB:d1(new DatabaseSync(':memory:'))}; assert.equal(await fmTurn(env,{},{Id:9},{phone:WA,text:'hi'}),null);
  const h=await harness(); assert.equal((await h.route('/config',{config:{upi_id:'wrong'}})).s,400); assert.equal((await h.route('/config',{config:{review_link:'http://x'}})).s,400);
  const png=new Uint8Array([0x89,0x50,1,2]); assert.equal((await h.route('/qr',{get:()=>({arrayBuffer:async()=>png.buffer})})).s,200); assert.match(h.qr,/^fmcgqr\/7\/[a-f0-9]{24}\.png$/);
  assert.equal((await h.route('/qr',{get:()=>({arrayBuffer:async()=>new Uint8Array([60,115]).buffer})})).s,400);
});
