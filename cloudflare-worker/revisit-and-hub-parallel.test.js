// 1) A "Yes" tapped on our own question is an answer, not a revisit — it must not re-send the welcome intro.
// 2) The client hub's alarm does not wait for replies: one slow turn no longer holds every other
//    customer of the account back (Leadvyne direct replies were taking 2–3 minutes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineIsRevisitTurn, ClientUpdatesHub } from './worker.js';

const H=60*60*1000;
const iso=ms=>new Date(ms).toISOString();

test('a Yes tap on our question is not a revisit, even with the customer quiet for hours', ()=>{
  const now=Date.now();
  const state={lastCustomerMsgAt:iso(now-30*H), activeHistory:[
    {role:'user', content:'Leadvyne price?', ts:iso(now-30*H)},
    {role:'assistant', content:'Shall we start setting up Leadvyne now?', ts:iso(now-30*H+60000), options:[{title:'Yes', value:'Yes'},{title:'No', value:'No'}]},
  ]};
  assert.equal(engineIsRevisitTurn(state, 'Yes', 24*H, now), false);
});

test('anything our side sent inside the window means the chat is not a revisit', ()=>{
  const now=Date.now();
  const state={lastCustomerMsgAt:iso(now-6*H), activeHistory:[
    {role:'user', content:'hi', ts:iso(now-6*H)},
    {role:'assistant', content:'(follow-up) Still interested?', ts:iso(now-25*60000)},
  ]};
  assert.equal(engineIsRevisitTurn(state, 'ok tell me more', 4*H, now), false);
});

test('a customer coming back to a quiet chat is still a revisit', ()=>{
  const now=Date.now();
  const state={lastCustomerMsgAt:iso(now-6*H), activeHistory:[
    {role:'user', content:'hi', ts:iso(now-6*H)},
    {role:'assistant', content:'Hello!', ts:iso(now-6*H+5000)},
  ]};
  assert.equal(engineIsRevisitTurn(state, 'hi', 4*H, now), true);
  assert.equal(engineIsRevisitTurn({...state, lastCustomerMsgAt:iso(now-60000)}, 'hi', 4*H, now), false);
});

function hub(){
  const store=new Map(); let alarm=null;
  const storage={
    async get(k){ return store.get(k); },
    async put(k,v){ if(typeof k==='object') for(const [a,b] of Object.entries(k)) store.set(a,b); else store.set(k,v); },
    async setAlarm(t){ alarm=t; },
  };
  return {h:new ClientUpdatesHub({storage, getWebSockets:()=>[]}, {}), store, alarmAt:()=>alarm};
}

test('the alarm returns without waiting for the replies, and keeps one turn at a time per conversation', async()=>{
  const {h, store, alarmAt}=hub();
  const now=Date.now();
  const order=[]; const release={};
  h.processGroup=group=>new Promise(r=>{ order.push('start:'+group.key); release[group.key]=()=>{ order.push('end:'+group.key); r(); }; });
  store.set('messageBuffers', {
    a:{firstAt:now, dueAt:now-1, items:[{body:{id:1}, secret:'s', receivedAt:now}]},
    b:{firstAt:now, dueAt:now-1, items:[{body:{id:2}, secret:'s', receivedAt:now}]},
  });
  const done=await Promise.race([h.alarm().then(()=>'returned'), new Promise(r=>setTimeout(()=>r('blocked'), 200))]);
  assert.equal(done, 'returned', 'alarm does not wait for slow turns');
  await new Promise(r=>setTimeout(r, 0));
  assert.deepEqual(order, ['start:a', 'start:b'], 'both conversations run side by side');
  assert.ok(alarmAt()>Date.now(), 'heartbeat alarm set while turns run');
  // A newer burst for conversation a waits for a's running turn.
  store.set('messageBuffers', {a:{firstAt:now, dueAt:now-1, items:[{body:{id:3}, secret:'s', receivedAt:now}]}});
  await h.alarm();
  await new Promise(r=>setTimeout(r, 0));
  assert.deepEqual(order, ['start:a', 'start:b'], 'second turn of a has not started yet');
  const firstA=release.a; firstA();
  await new Promise(r=>setTimeout(r, 0)); await new Promise(r=>setTimeout(r, 0));
  assert.deepEqual(order.slice(2), ['end:a', 'start:a']);
  release.a(); release.b();
  await new Promise(r=>setTimeout(r, 0)); await new Promise(r=>setTimeout(r, 0));
  assert.equal(h.running.size, 0, 'nothing left running');
});
