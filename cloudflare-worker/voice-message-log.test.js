import {test} from 'node:test';
import assert from 'node:assert/strict';
import {voiceLogEvent, botTraceStart} from './worker.js';

function fakeDb(){
  const rows=[];
  return {rows, prepare(sql){ return {bind(...a){ return {run:async()=>{ if(/^INSERT INTO voice_message_log/.test(sql)) rows.push(a); return {}; }}; }, run:async()=>({})}; }};
}

test('no client Sarvam key → nothing is logged',async()=>{
  const DB=fakeDb();
  await voiceLogEvent({DB},{Id:7},7,'12','received',{phone:'9199',text:'hi'});
  assert.equal(DB.rows.length,0);
});

test('with a client key, received and voice reply are logged with phone from the bot trace',async()=>{
  const DB=fakeDb();
  const c={Id:7,sarvam_api_key:'client-key-123456'};
  botTraceStart(c,{phone:'919876543210',conv_id:'55'});
  await voiceLogEvent({DB},c,7,'55','received',{text:'What is the price?'});
  await voiceLogEvent({DB},c,7,'55','voice_reply',{text:'It is 500.',provider:'sarvam',ms:2345.6});
  assert.equal(DB.rows.length,2);
  const [cid,phone,conv,event,text]=DB.rows[0];
  assert.deepEqual([cid,phone,conv,event,text],[7,'919876543210','55','received','What is the price?']);
  assert.equal(DB.rows[1][3],'voice_reply');
  assert.equal(DB.rows[1][5],'sarvam');
  assert.equal(DB.rows[1][6],2346);
});

test('a database failure never throws',async()=>{
  const DB={prepare(){ throw new Error('down'); }};
  await voiceLogEvent({DB},{Id:1,sarvam_api_key:'client-key-123456'},1,'1','received',{});
});
