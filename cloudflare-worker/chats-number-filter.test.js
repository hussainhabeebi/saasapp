// Chats ⚙ Filters → WhatsApp number: only numbers still connected, never a bare "Inbox 76" id, whatever
// the server sent (a slow / failing Chatwoot gives a directory without active flags, or none at all).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html=readFileSync(new URL('../frontend/chats.html', import.meta.url), 'utf8');
const grab=name=>{ const i=html.indexOf(`function ${name}(`); assert.ok(i>=0, name); let d=0, j=html.indexOf('{', i);
  for(;j<html.length;j++){ if(html[j]==='{') d++; else if(html[j]==='}'&&--d===0) break; } return html.slice(i, j+1); };
function load({inboxes, byInbox, filter='', labels={}}){
  const src=`const INBOX_TYPES={whatsapp:['Channel::Whatsapp'],instagram:['Channel::Instagram','Channel::FacebookPage']};
    const channel='whatsapp',V2=true,inboxFilter=${JSON.stringify(filter)};
    const boot2={inboxes:${JSON.stringify(inboxes)}},counts2={by_inbox:${JSON.stringify(byInbox)}};
    const fltN=(by,k)=>by[k]?.[channel]||0;
    const clientRecord={flight_crm_config:${JSON.stringify(JSON.stringify({numbers:labels}))}};
    ${grab('numLabel')}${grab('fmtPhone')}${grab('fltInboxes')}${grab('fltInboxLabel')}
    return fltInboxes().map(ib=>fltInboxLabel(ib)+(ib.n?' ('+ib.n+')':''));`;
  return new Function(src)();
}
const WA='Channel::Whatsapp';
const counts={'76':{whatsapp:1},'81':{whatsapp:377},'124':{whatsapp:345},'136':{whatsapp:31}};

describe('Chats number filter guard', ()=>{
  test('chat counts for inbox ids the directory does not list never become options', ()=>{
    const out=load({inboxes:[{id:'124', name:'Sales', channel_type:WA, phone_number:'+971500000001', active:true},
      {id:'136', name:'', channel_type:WA, phone_number:'971500000002', active:true}], byInbox:counts});
    assert.deepEqual(out, ['+971500000001 · Sales (345)', '+971500000002 (31)']);
  });
  test('the label given to a number in the CRM settings comes first, then the number', ()=>{
    const out=load({inboxes:[{id:'124', name:'Zamra travels', channel_type:WA, phone_number:'+971500000001', active:true},
      {id:'136', name:'Sales', channel_type:WA, phone_number:'971500000002', active:true}], byInbox:counts, labels:{124:{label:'Office 1'}}});
    assert.deepEqual(out, ['Office 1 · +971500000001 (345)', '+971500000002 · Sales (31)']);
  });
  test('removed numbers (active:false) are left out', ()=>{
    const out=load({inboxes:[{id:'124', name:'Sales', channel_type:WA, phone_number:'+971500000001', active:true},
      {id:'81', name:'', channel_type:WA, phone_number:'+971500000009', active:false}], byInbox:counts});
    assert.deepEqual(out, ['+971500000001 · Sales (345)']);
  });
  test('a directory without active flags (Chatwoot slow) still lists only its own numbers', ()=>{
    const out=load({inboxes:[{id:'124', name:'', channel_type:WA, phone_number:'+971500000001'}], byInbox:counts});
    assert.deepEqual(out, ['+971500000001 (345)']);
  });
  test('no directory at all: no options, not a list of "Inbox N"', ()=>{
    assert.deepEqual(load({inboxes:[], byInbox:counts}), []);
  });
  test('an inbox with neither phone nor a real name is never shown as "Inbox 76"', ()=>{
    const out=load({inboxes:[{id:'76', name:'Inbox 76', channel_type:WA, phone_number:'', active:true}], byInbox:counts});
    assert.deepEqual(out, []);
  });
  test('the number in use stays listed so it can be cleared', ()=>{
    const out=load({inboxes:[{id:'81', name:'', channel_type:WA, phone_number:'+971500000009', active:false}], byInbox:counts, filter:'81'});
    assert.deepEqual(out, ['+971500000009 (377)']);
    assert.deepEqual(load({inboxes:[], byInbox:counts, filter:'76'}), ['Old number (removed) (1)']);
  });
});
