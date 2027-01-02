// Reading customer photos with AI is off unless Admin switched it on for the account
// (image_read_enabled='Yes'): off → no AI call at all, the bot is told a photo arrived.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { engineResolveUserText, ENGINE_IMAGE_OFF_NOTE, engineImageReadOn } from './worker.js';

const realFetch=globalThis.fetch;
afterEach(()=>{ globalThis.fetch=realFetch; });
const env={GEMINI_API_KEY:'g'};

test('off by default: no AI call, the bot gets the "photo arrived" note', async()=>{
  const calls=[]; globalThis.fetch=async(u)=>{ calls.push(String(u)); return Response.json({}); };
  for(const c of [{Id:1}, {Id:2, image_read_enabled:'No'}, {Id:3, image_read_enabled:''}]){
    assert.equal(engineImageReadOn(c), false);
    assert.equal(await engineResolveUserText(env, c, 'image', 'https://cdn.test/p.jpg', ''), ENGINE_IMAGE_OFF_NOTE);
  }
  assert.equal(calls.length, 0, 'nothing downloaded, no AI asked');
});

test('switched on in Admin: the photo is read as before', async()=>{
  const calls=[];
  globalThis.fetch=async(u)=>{
    u=String(u); calls.push(u);
    if(u.includes('cdn.test')) return new Response(new Uint8Array([1, 2, 3]), {headers:{'content-type':'image/jpeg'}});
    return Response.json({candidates:[{content:{parts:[{text:'A red dress, size M tag'}]}}]});
  };
  const out=await engineResolveUserText(env, {Id:4, image_read_enabled:'Yes'}, 'image', 'https://cdn.test/p.jpg', '');
  assert.match(out, /red dress/);
  assert.ok(calls.some(u=>u.includes('generativelanguage')), 'AI asked');
});

test('voice notes and text are not affected', async()=>{
  assert.equal(await engineResolveUserText(env, {Id:5}, 'text', '', 'hello'), 'hello');
});
