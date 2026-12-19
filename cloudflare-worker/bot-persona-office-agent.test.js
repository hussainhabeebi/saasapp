// Office hours and WhatsApp agent (bot-persona.js) — extra Persona & Tone switches.
import test from 'node:test';
import assert from 'node:assert/strict';
import {bpOfficeConfig, bpInOfficeHours, bpOfficeHoursHold, bpFollowupHold, bpHourLabel, bpAgentConfig, bpAgentPromptBlock} from './bot-persona.js';

// IST = UTC+5:30. 2026-11-30 is a Monday, 2026-11-29 a Sunday, 2026-11-28 a Saturday.
const at=(isoUtc)=>Date.parse(isoUtc);
const OFFICE={bot_config:JSON.stringify({bp_office_hours:true, timezone:'Asia/Kolkata'})};

test('office hours: off unless switched on, defaults 9 AM – 5 PM', () => {
  assert.deepEqual(bpOfficeConfig({bot_config:'{}'}), {on:false, start:9, end:17, tz:'Asia/Kolkata'});
  assert.equal(bpOfficeHoursHold({bot_config:'{}'}, at('2026-11-30T05:00:00Z')), false);
  assert.equal(bpOfficeHoursHold({bot_config:JSON.stringify({bp_office_hours:'true'})}, at('2026-11-30T05:00:00Z')), false); // only a real true
  assert.equal(bpOfficeConfig({bp_office_hours:true, bp_office_start:10, bp_office_end:18}).start, 10);
  // A broken range falls back to the defaults.
  const bad=bpOfficeConfig({bp_office_hours:true, bp_office_start:18, bp_office_end:9});
  assert.equal(bad.start, 9); assert.equal(bad.end, 17);
  assert.equal(bpOfficeConfig({bp_office_start:'x', bp_office_end:99}).end, 17);
});

test('office hours: bot silent Mon–Sat 9 AM – 5 PM, active from 5 PM and all Sunday', () => {
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-30T05:00:00Z')), true);  // Mon 10:30 AM
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-30T03:30:00Z')), true);  // Mon 9:00 AM
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-30T11:29:00Z')), true);  // Mon 4:59 PM
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-30T11:30:00Z')), false); // Mon 5:00 PM → bot on
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-30T17:00:00Z')), false); // Mon 10:30 PM
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-30T02:00:00Z')), false); // Mon 7:30 AM, before office
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-28T06:00:00Z')), true);  // Sat 11:30 AM
  assert.equal(bpOfficeHoursHold(OFFICE, at('2026-11-29T06:00:00Z')), false); // Sun 11:30 AM → bot on all day
  assert.equal(bpInOfficeHours(at('2026-11-30T05:00:00Z'), 'Asia/Dubai'), true); // Mon 9 AM Dubai
});

test('office hours also hold follow-ups; human hours still work on their own', () => {
  assert.equal(bpFollowupHold(OFFICE, at('2026-11-30T05:00:00Z')), true);
  assert.equal(bpFollowupHold(OFFICE, at('2026-11-30T12:00:00Z')), false);
  const both={bot_config:JSON.stringify({bp_office_hours:true, bp_human_hours:true})};
  assert.equal(bpFollowupHold(both, at('2026-11-30T12:00:00Z')), false); // Mon 5:30 PM
  assert.equal(bpFollowupHold(both, at('2026-11-30T16:00:00Z')), true);  // Mon 9:30 PM, past human hours
  assert.equal(bpFollowupHold({bot_config:'{}'}, at('2026-11-30T05:00:00Z')), false);
});

test('hour labels', () => {
  assert.equal(bpHourLabel(9), '9 AM'); assert.equal(bpHourLabel(17), '5 PM');
  assert.equal(bpHourLabel(0), '12 AM'); assert.equal(bpHourLabel(12), '12 PM'); assert.equal(bpHourLabel(24), '12 AM');
});

test('WhatsApp agent: off unless switched on', () => {
  assert.deepEqual(bpAgentConfig({bot_config:'{}'}), {on:false, name:''});
  assert.equal(bpAgentPromptBlock(bpAgentConfig({}), {businessName:'Couplo'}), '');
  assert.equal(bpAgentConfig({bp_wa_agent:true, bp_agent_name:'  Riya  '}).name, 'Riya');
  assert.equal(bpAgentConfig({bp_wa_agent:true, bp_agent_name:'x'.repeat(80)}).name.length, 40);
});

test('WhatsApp agent: first reply introduces the agent, later replies do not', () => {
  const agent=bpAgentConfig({bp_wa_agent:true, bp_agent_name:'Riya'});
  const first=bpAgentPromptBlock(agent, {businessName:'Couplo', history:[{role:'user', content:'hi'}]});
  assert.match(first, /WHATSAPP AGENT/);
  assert.match(first, /Riya, Couplo's WhatsApp agent/);
  assert.match(first, /FIRST REPLY/);
  assert.match(first, /Hi, I'm Riya, Couplo's WhatsApp agent\./);
  const later=bpAgentPromptBlock(agent, {businessName:'Couplo', history:[{role:'user', content:'hi'}, {role:'assistant', content:'Hello'}]});
  assert.doesNotMatch(later, /FIRST REPLY/);
  assert.match(later, /person or a bot/);
  const noName=bpAgentPromptBlock(bpAgentConfig({bp_wa_agent:true}), {businessName:''});
  assert.match(noName, /Hi, this is the business's WhatsApp agent\./);
});

test('worker: the agent block joins the persona prompt only when switched on', async () => {
  const {engineBotPersonaPromptBlock}=await import('./worker.js');
  assert.equal(engineBotPersonaPromptBlock({client_name:'Couplo', bot_config:'{}'}, {activeHistory:[]}), '');
  const block=engineBotPersonaPromptBlock({client_name:'Couplo', bot_config:JSON.stringify({bp_wa_agent:true, bp_one_question:true})}, {activeHistory:[{role:'user', content:'hi'}]});
  assert.match(block, /Couplo's WhatsApp agent/);
  assert.match(block, /FIRST REPLY/);
  assert.match(block, /ONE QUESTION/); // existing switches still work alongside
});
