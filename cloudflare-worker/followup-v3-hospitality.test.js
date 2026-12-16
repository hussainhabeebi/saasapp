// Follow-up V3 for hospitality accounts (hospitality audit, Dec 2026): stay-specific nudge wording,
// and no V3 nudges while Hospitality Pro's recovery is already following up the guest's quote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fv3Decide, fv3Config, fv3SessionPresets, FV3_SESSION_PRESETS, FV3_SESSION_PRESETS_HOSPITALITY, fv3HospRecoveryLeadIds } from './followup-v3.js';

test('hospitality accounts get stay wording for nudges 1-2; others keep the generic set', ()=>{
  assert.equal(fv3SessionPresets({industry:'hospitality'}), FV3_SESSION_PRESETS_HOSPITALITY);
  assert.equal(fv3SessionPresets({industry:'general', hospitality_enabled:'Yes'}), FV3_SESSION_PRESETS_HOSPITALITY);
  assert.equal(fv3SessionPresets({industry:'ecommerce'}), FV3_SESSION_PRESETS);
  for(const s of [1, 2]) for(const v of ['a', 'b']){
    const t=FV3_SESSION_PRESETS_HOSPITALITY[s][v];
    assert.match(t, /\{name\}/);
    assert.doesNotMatch(t, /how many|which dates|what dates/i, 'never re-asks details the guest gave');
  }
});

test('leads Hospitality Pro is actively recovering are listed (Pro on only)', async ()=>{
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE hosp_pro_recovery (client_id INTEGER, lead_id INTEGER, status TEXT);
    INSERT INTO hosp_pro_recovery VALUES (5, 11, 'active'), (5, 12, 'stopped'), (6, 13, 'active');`);
  const env={DB:{prepare(sql){ let a=[]; const st={bind(...x){ a=x; return st; }, async all(){ return {results:db.prepare(sql).all(...a)}; }}; return st; }}};
  assert.deepEqual([...await fv3HospRecoveryLeadIds(env, {Id:5, hospitality_enabled:'Yes', hospitality_pro_enabled:'Yes'})], [11]);
  assert.equal((await fv3HospRecoveryLeadIds(env, {Id:5, hospitality_enabled:'Yes'})).size, 0);
  assert.equal((await fv3HospRecoveryLeadIds({}, {Id:5, hospitality_enabled:'Yes', hospitality_pro_enabled:'Yes'})).size, 0);
});

test('a guest Hospitality Pro is recovering gets no V3 nudge until it finishes', ()=>{
  const base={lead:{Id:7, Name:'Asha', Phone:'919876543210', Stage:'new', CreatedAt:'2026-10-05T10:00:00Z', LastCustomerMsgAt:'2026-10-10T10:00:00Z'},
    steps:{1:{step:1, type:'session', hours:1, message:'Hi {name}', message_b:''}}, cfg:fv3Config({}), enabledAt:'2026-10-01T00:00:00Z',
    now:Date.parse('2026-10-10T12:00:00Z'), tz:'UTC'};
  const held=fv3Decide({...base, hospRecovery:true});
  assert.equal(held.status, 'paused'); assert.equal(held.reason, 'hospitality_recovery');
  assert.notEqual(fv3Decide(base).reason, 'hospitality_recovery');
});
