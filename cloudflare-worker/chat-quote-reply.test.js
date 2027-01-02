// Replies from the Store CRM's inbox (reply_to.msg_id) go out as real WhatsApp replies when the
// quoted message is found in the conversation, and with the quoted line in words when it isn't.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chatQuoteTarget, chatSendWithRecovery } from './worker.js';

const c={Id:7, chatwoot_base:'https://cw.test', chatwoot_account_id:'95', chatwoot_token:'tok', chatwoot_inbox_id:'3'};
const TS='2027-01-02T10:00:00.000Z', AT=Date.parse(TS)/1000, realFetch=globalThis.fetch;
const env=row=>({NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'x', DB:{prepare:sql=>({bind:(...v)=>({first:async()=>/FROM lead_messages WHERE id=\?/.test(sql)&&v[0]===11&&v[1]===55&&v[2]===7?row:null, all:async()=>({results:[]}), run:async()=>({})})})}});
let posts, list, refuse;
function setup(messages, no=0){ posts=[]; list=messages; refuse=no;
  globalThis.fetch=async(url, init={})=>{ url=String(url);
    if(init.method==='POST'&&/\/messages$/.test(url)){ const j=typeof init.body==='string'?JSON.parse(init.body):Object.fromEntries(init.body.entries()); posts.push(j); return j.content_attributes&&refuse?new Response('{}',{status:refuse}):new Response('{"id":900}'); }
    if(/\/messages(\?|$)/.test(url)) return new Response(JSON.stringify({payload:list}));
    return new Response('{}'); }; }
afterEach(()=>{ globalThis.fetch=realFetch; });
const text={role:'user', content:'Is size 2\n available?', attachment:'{}', ts:TS, cw_id:null};
const m=(id, x={})=>({id, message_type:0, content:'Is size 2 available?', created_at:AT+2, source_id:'wamid.'+id, ...x});

test('a customer text without an id is matched by its words, side and time', async()=>{
  setup([m(1,{created_at:AT-9000}), m(2,{message_type:1}), m(3,{content:'Other'}), m(4,{created_at:AT+90}), m(5)]);
  assert.equal(await chatQuoteTarget(env(text), c, 7, 55, '100', 11), 5);
});
test('nothing to quote: other account or lead, no WhatsApp id, private note, not in this conversation', async()=>{
  setup([m(5)]);
  assert.equal(await chatQuoteTarget(env(text), c, 8, 55, '100', 11), 0);
  assert.equal(await chatQuoteTarget(env(text), c, 7, 56, '100', 11), 0);
  setup([m(5,{source_id:null}), m(6,{private:true})]); assert.equal(await chatQuoteTarget(env(text), c, 7, 55, '100', 11), 0);
  setup([m(5)]); assert.equal(await chatQuoteTarget(env({...text, cw_id:77}), c, 7, 55, '100', 11), 0);
  setup([m(77)]); assert.equal(await chatQuoteTarget(env({...text, attachment:'{"cw_id":77}'}), c, 7, 55, '100', 11), 77);
});
const send=(find)=>chatSendWithRecovery({NOCODB_BASE:'https://nc.test', NOCODB_TOKEN:'x'}, c, 7, {convId:'100', outText:'*↩️ Replying to:* "x"\n\nYes', ...(find?{quote:{text:'Yes', find}}:{})});
test('quoted: sent once, plain text with in_reply_to', async()=>{
  setup([]); await send(async()=>5);
  assert.equal(posts.length, 1); assert.equal(posts[0].content, 'Yes'); assert.deepEqual(posts[0].content_attributes, {in_reply_to:5});
});
test('quote not found, lookup failing, or refused: the quoted line in words', async()=>{
  for(const [find, no, n] of [[async()=>0,0,1],[async()=>{ throw new Error('slow'); },0,1],[async()=>5,422,2],[null,0,1]]){
    setup([], no); await send(find); assert.equal(posts.length, n); assert.match(posts.at(-1).content, /Replying to/); assert.equal(posts.at(-1).content_attributes, undefined);
  }
});
