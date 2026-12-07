// Leadvyne-direct voice notes / media run as a solo Durable Object job (no Meta-webhook
// waitUntil 30 s limit): queued due now, never merged with the customer's text burst.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClientUpdatesHub } from './worker.js';

function hub(){
  const store=new Map(); let alarm=null;
  const storage={
    async get(k){ return store.get(k); },
    async put(k,v){ if(typeof k==='object') for(const [a,b] of Object.entries(k)) store.set(a,b); else store.set(k,v); },
    async setAlarm(t){ alarm=t; }, async getAlarm(){ return alarm; }, async deleteAlarm(){ alarm=null; },
  };
  return {h:new ClientUpdatesHub({storage, getWebSockets:()=>[]}, {}), store, alarmAt:()=>alarm};
}
const post=(h,payload)=>h.fetch(new Request('https://internal/aggregate',{method:'POST',body:JSON.stringify(payload)}));

test('a solo media item is due straight away and kept apart from the text burst', async()=>{
  const {h, store, alarmAt}=hub();
  const now=Date.now();
  await post(h,{secret:'s',conversationId:'800000000001',receivedAt:now,aggregationMs:9000,
    body:{id:900000000010,content:'Hello',conversation:{id:800000000001}}});
  await post(h,{secret:'s',solo:true,conversationId:'solo:900000000011',receivedAt:now,
    body:{id:900000000011,content:'',attachments:[{file_type:'audio',data_url:'https://x/inbox-pro/media/a.b.c'}],conversation:{id:800000000001}}});
  const buffers=store.get('messageBuffers');
  assert.equal(buffers['800000000001'].items.length,1,'text burst untouched');
  const solo=buffers['solo:900000000011'];
  assert.equal(solo.solo,true);
  assert.equal(solo.items.length,1);
  assert.equal(solo.dueAt,now,'runs now, no burst wait');
  assert.equal(alarmAt(),now,'alarm set for the solo job');
});

test('a redelivered solo media message is not queued twice', async()=>{
  const {h, store}=hub();
  const item={secret:'s',solo:true,conversationId:'solo:900000000012',receivedAt:Date.now(),
    body:{id:900000000012,attachments:[{file_type:'audio',data_url:'https://x/m'}],conversation:{id:800000000001}}};
  await post(h,item);
  const r=await (await post(h,item)).json();
  assert.equal(r.duplicate,true);
  assert.equal(Object.keys(store.get('messageBuffers')).length,1);
});
