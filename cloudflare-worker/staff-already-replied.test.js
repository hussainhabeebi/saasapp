// The bot doesn't answer on top of a person: when someone on the team (in Chatwoot, or the
// WhatsApp Business app on the phone) already replied after the customer's latest message, the
// bot's reply for that message is not sent (Couplo, Nov 2026: the welcome went out twice).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineStaffReplyAfterCustomer } from './worker.js';

const welcome='ഹായ് 😊 ഇത് കുഞ്ഞിന്റെ പേര് print ചെയ്യുന്ന customized romper set ആണ്.';
const msg=(id, type, content, extra={})=>({id, message_type:type, content, ...extra});

test('a phone (WhatsApp Business app) reply after the customer counts — it has no Chatwoot sender', ()=>{
  const msgs=[msg(1,0,'Hello! Can I get more info on this?'), msg(2,1,welcome)];
  assert.equal(engineStaffReplyAfterCustomer(msgs, [])?.id, 2);
});
test('order comes from message ids, not the order Chatwoot lists them', ()=>{
  const msgs=[msg(2,1,welcome), msg(1,0,'Hello!')];
  assert.equal(engineStaffReplyAfterCustomer(msgs, [])?.id, 2);
});
test('nothing after the customer\'s latest message → null', ()=>{
  assert.equal(engineStaffReplyAfterCustomer([msg(1,1,welcome), msg(2,0,'3 months')], []), null);
  assert.equal(engineStaffReplyAfterCustomer([], []), null);
  assert.equal(engineStaffReplyAfterCustomer([msg(1,1,'hi')], []), null); // no customer message at all
});
test('the bot\'s own earlier replies, notes, templates, agent-bot sends and caption-less media don\'t count', ()=>{
  const botReply='Our premium romper set is ₹999 today. How old is your baby?';
  const msgs=[msg(1,0,'Hello'),
    msg(2,1,botReply),
    msg(3,1,'internal note', {private:true}),
    msg(4,1,'Order update', {additional_attributes:{template_params:{name:'x'}}}),
    msg(5,1,'Hi from the bot', {sender:{type:'agent_bot'}}),
    msg(6,1,'', {attachments:[{file_type:'image'}]})];
  assert.equal(engineStaffReplyAfterCustomer(msgs, [botReply]), null);
  // a split part of the bot's reply is still the bot's
  assert.equal(engineStaffReplyAfterCustomer([msg(1,0,'Hello'), msg(2,1,'Our premium romper set is ₹999 today.')], [botReply]), null);
});
test('a teammate typing after the bot\'s reply still counts', ()=>{
  const botReply='Our premium romper set is ₹999 today. How old is your baby?';
  const msgs=[msg(1,0,'Hello'), msg(2,1,botReply), msg(3,1,'Hi, this is Anu — I can help', {sender:{type:'user', name:'Anu'}})];
  assert.equal(engineStaffReplyAfterCustomer(msgs, [botReply])?.id, 3);
});
