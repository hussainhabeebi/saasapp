// Failed WhatsApp sends are explained in plain language, keep their full original text, and say
// whether another route (Chatwoot ↔ direct) is worth trying.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waExplain, waParseError, waSendError, waErrorJson, waStatusErrorText } from './wa-errors.js';

test('the "object does not exist" error (stale phone number id) is a connection problem with a reconnect fix', ()=>{
  const body={error:{message:"Unsupported post request. Object with ID '231745710012661' does not exist, cannot be loaded due to missing permissions, or does not support this operation.",
    type:'GraphMethodException', code:100, error_subcode:33, fbtrace_id:'AbC123'}};
  const d=waExplain(body);
  assert.equal(d.kind, 'connection');
  assert.equal(d.title, 'WhatsApp number disconnected from Leadvyne');
  assert.equal(d.action, 'reconnect');
  assert.equal(d.fallback, true);
  assert.equal(d.code, 100); assert.equal(d.subcode, 33); assert.equal(d.trace, 'AbC123');
  // The full text is kept, not cut at 80 characters.
  assert.match(d.raw, /does not support this operation\./);
  assert.match(d.raw, /fbtrace_id AbC123/);
});

test('the same error seen only as text (older paths) is still recognised', ()=>{
  const d=waExplain("WhatsApp: Unsupported post request. Object with ID '231745710012661' does not exist (#100)");
  assert.equal(d.kind, 'connection'); assert.equal(d.subcode, 33); assert.equal(d.fallback, true);
});

test('customer-side errors never fall back (every route fails the same)', ()=>{
  for(const code of [131047, 131026]){
    const d=waExplain({error:{message:'x', code}});
    assert.equal(d.kind, 'customer'); assert.equal(d.fallback, false);
  }
  assert.equal(waExplain({error:{message:'x', code:131047}}).action, 'template');
});

test('rate limits, media, account and template problems are named', ()=>{
  assert.equal(waExplain({error:{code:131056, message:'pair rate'}}).kind, 'rate');
  assert.equal(waExplain({error:{code:131053, message:'upload'}}).kind, 'media');
  assert.equal(waExplain({error:{code:368, message:'blocked'}}).kind, 'account');
  assert.equal(waExplain({error:{code:132001, message:'no tpl'}}).kind, 'template');
  assert.equal(waExplain({error:{code:190, message:'Session has expired'}}).title, 'WhatsApp access token expired');
  assert.equal(waExplain({error:{code:200, message:'perm'}}).kind, 'connection');
});

test('Chatwoot errors: a gone conversation, a refused token, an outage', ()=>{
  assert.equal(waExplain('Chatwoot HTTP 404 — Resource could not be found').title, 'Chatwoot conversation no longer exists');
  assert.equal(waExplain('Chatwoot HTTP 401 — You are not authorized').kind, 'chatwoot');
  const down=waExplain('Chatwoot HTTP 502');
  assert.equal(down.kind, 'temporary'); assert.equal(down.fallback, true);
  // A timeout may still have delivered: never resend through another route.
  assert.equal(waExplain('Chatwoot HTTP 504 — Chatwoot did not answer in time').fallback, false);
});

test('a bare "HTTP 404" is explained instead of shown as is', ()=>{
  const d=waExplain('HTTP 404');
  assert.equal(d.http_status, 404); assert.notEqual(d.title, 'HTTP 404');
});

test('a status-webhook error ({code,title,error_data.details}) is read too', ()=>{
  const p=waParseError({code:131026, title:'Message undeliverable', error_data:{details:'Receiver is incapable'}});
  assert.equal(p.code, 131026); assert.equal(p.details, 'Receiver is incapable');
  assert.equal(waExplain({code:131026, title:'Message undeliverable'}).kind, 'customer');
});

test('waSendError keeps the old message shape and adds the explanation', ()=>{
  const e=waSendError({error:{message:'Re-engagement message', code:131047}});
  assert.equal(e.message, 'WhatsApp: Re-engagement message (#131047)');
  assert.equal(e.status, 502); assert.equal(e.detail.kind, 'customer');
  const j=waErrorJson(e);
  assert.equal(j.error, e.message); assert.equal(j.detail.action, 'template');
  // An error that already carries an explanation keeps it.
  assert.equal(waExplain(e).kind, 'customer');
});

test('a delivery receipt\'s failure reason (Meta status webhook or Chatwoot external_error) is kept with its code and explained', ()=>{
  const meta=waStatusErrorText({code:131047, title:'Re-engagement message', message:'Re-engagement message',
    error_data:{details:'Message failed to send because more than 24 hours have passed since the customer last replied to this number.'}});
  assert.equal(meta, 'Re-engagement message — Message failed to send because more than 24 hours have passed since the customer last replied to this number. (#131047)');
  assert.equal(waExplain(meta).title, '24-hour window closed');
  const cw=waStatusErrorText('131026: Message undeliverable');
  assert.equal(cw, 'Message undeliverable (#131026)');
  assert.equal(waExplain(cw).kind, 'customer');
  assert.equal(waExplain(waStatusErrorText('131053: Media upload error')).title, 'File could not be uploaded');
  assert.equal(waStatusErrorText('Something odd happened'), 'Something odd happened');
  assert.equal(waStatusErrorText({code:131000}), 'WhatsApp did not deliver the message (#131000)');
  assert.equal(waStatusErrorText(null), '');
  assert.equal(waStatusErrorText({}), '');
});
