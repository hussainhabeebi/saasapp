// 🎚️ Bot mode (bp_bot_mode): Receptionist / Normal / Closer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bpBotMode, bpReceptionFields, bpModePromptBlock, bpModeAlignment, bpReceptionHandoffReply, BP_RECEPTION_FIELDS_DEFAULT} from './bot-persona.js';
import {bqExtractTags, bqStaffNote} from './bot-quality.js';

test('no mode saved → Normal, and Normal adds nothing', ()=>{
  assert.equal(bpBotMode({}), 'normal');
  assert.equal(bpBotMode({bot_config:'{}'}), 'normal');
  assert.equal(bpBotMode({bot_config:JSON.stringify({bp_bot_mode:'weird'})}), 'normal');
  assert.equal(bpModePromptBlock('normal'), '');
  assert.deepEqual(bpModeAlignment('normal'), {});
});

test('receptionist and closer are read from bot_config', ()=>{
  assert.equal(bpBotMode({bot_config:JSON.stringify({bp_bot_mode:'receptionist'})}), 'receptionist');
  assert.equal(bpBotMode({bp_bot_mode:'closer'}), 'closer');
});

test('reception fields: default, custom list, capped at 6', ()=>{
  assert.deepEqual(bpReceptionFields({}), BP_RECEPTION_FIELDS_DEFAULT);
  assert.deepEqual(bpReceptionFields({bp_reception_fields:'name, location ,  budget'}), ['name', 'location', 'budget']);
  assert.equal(bpReceptionFields({bp_reception_fields:'a,b,c,d,e,f,g,h'}).length, 6);
});

test('receptionist prompt: collect, no answers to unknown / personal questions, HANDOVER line', ()=>{
  const b=bpModePromptBlock('receptionist', {fields:['name', 'budget'], businessName:'Acme'});
  assert.match(b, /RECEPTIONIST MODE/);
  assert.match(b, /name, budget/);
  assert.match(b, /personal questions/);
  assert.match(b, /unknown/);
  assert.match(b, /HANDOVER:/);
  assert.match(b, /Acme/);
});

test('closer prompt: deep sales with a next step, no invented prices', ()=>{
  const b=bpModePromptBlock('closer');
  assert.match(b, /CLOSER MODE/);
  assert.match(b, /next step/);
  assert.match(b, /Never invent prices/);
});

test('alignment: receptionist turns sales features off, closer turns closing on', ()=>{
  const r=bpModeAlignment('receptionist');
  assert.equal(r.closing, 'off'); assert.equal(r.objection, 'off'); assert.equal(r.silent_unknown, 'off');
  const c=bpModeAlignment('closer');
  assert.equal(c.closing, 'on'); assert.equal(c.objection, 'on');
});

test('the HANDOVER line is stripped and the staff note names the reception handoff', ()=>{
  const tg=bqExtractTags('HANDOVER: Name Ravi; needs 3BHK; call after 6 PM\nThank you, our team will call you.');
  assert.equal(tg.text, 'Thank you, our team will call you.');
  assert.match(tg.handover, /Ravi/);
  assert.match(bqStaffNote({reason:'reception_handoff', detail:tg.handover}), /receptionist collected/);
  assert.match(bpReceptionHandoffReply('en'), /team will contact you/);
  assert.ok(bpReceptionHandoffReply('ml').length>0);
});

test('worker prompt block: Normal unchanged, receptionist drops answer-first / silent / let-me-check', async ()=>{
  const {engineBotPersonaPromptBlock}=await import('./worker.js');
  const base={bp_one_question:true, bp_answer_first:true, bp_silent_unknown:true, bp_let_me_check:true};
  const normal=engineBotPersonaPromptBlock({client_name:'Acme', bot_config:JSON.stringify(base)}, {activeHistory:[]});
  assert.match(normal, /ANSWER FIRST/); assert.match(normal, /STAY SILENT/); assert.match(normal, /WHEN UNSURE, CHECK/);
  assert.ok(!normal.includes('RECEPTIONIST MODE') && !normal.includes('CLOSER MODE'));
  const rec=engineBotPersonaPromptBlock({client_name:'Acme', bot_config:JSON.stringify({...base, bp_bot_mode:'receptionist'})}, {activeHistory:[]});
  assert.match(rec, /RECEPTIONIST MODE/); assert.match(rec, /ONE QUESTION/);
  assert.ok(!rec.includes('ANSWER FIRST') && !rec.includes('STAY SILENT') && !rec.includes('WHEN UNSURE, CHECK'));
  const closer=engineBotPersonaPromptBlock({client_name:'Acme', bot_config:JSON.stringify({bp_bot_mode:'closer'})}, {activeHistory:[]});
  assert.match(closer, /CLOSER MODE/);
  assert.equal(engineBotPersonaPromptBlock({client_name:'Acme', bot_config:'{}'}, {activeHistory:[]}), '');
});
