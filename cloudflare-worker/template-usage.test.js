import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { tuMentions, tuClientRecordUses, tuFindUses } from './template-usage.js';

class St { constructor(db,sql,args=[]){this.db=db;this.sql=sql;this.args=args;}
  bind(...a){return new St(this.db,this.sql,a);}
  async run(){this.db.prepare(this.sql).run(...this.args);return {success:true};}
  async all(){return {results:this.db.prepare(this.sql).all(...this.args)};} }
class D1 { constructor(){this.db=new DatabaseSync(':memory:');} prepare(s){return new St(this.db,s);} }

describe('template usage', ()=>{
  test('matches whole template names only', ()=>{
    assert.ok(tuMentions('{"template_name":"promo"}', 'promo'));
    assert.ok(!tuMentions('{"template_name":"promo_2"}', 'promo'));
    assert.ok(!tuMentions('{"template_name":"big_promo"}', 'promo'));
  });

  test('finds settings on the client record, per flow, skipping logs and secrets', ()=>{
    const c={
      hot_lead_alert_config:JSON.stringify({enabled:true, template_name:'hot_lead_alert_leadvyne'}),
      automation_flows:JSON.stringify([
        {id:'a', name:'Welcome', active:true, steps:[{type:'send_whatsapp_template', template_name:'hot_lead_alert_leadvyne'}]},
        {id:'b', name:'Other', active:false, steps:[{type:'send_whatsapp_template', template_name:'x'}]},
      ]),
      hot_lead_alert_log:'sent hot_lead_alert_leadvyne',
      wa_token:'hot_lead_alert_leadvyne',
    };
    assert.deepEqual(tuClientRecordUses(c, 'hot_lead_alert_leadvyne').sort(), ['Automation flow: Welcome', 'Hot lead alerts']);
    assert.deepEqual(tuClientRecordUses(c, 'no_reply_25_hrs'), []);
  });

  test('finds follow-up steps, monthly rules and running broadcasts; ignores finished ones and missing tables', async ()=>{
    const env={DB:new D1()};
    env.DB.db.exec(`CREATE TABLE followup_ladder_steps (client_id INTEGER, step INTEGER, template_name TEXT, template_name_b TEXT);
      CREATE TABLE monthly_marketing_rules (id INTEGER, client_id INTEGER, rule_type TEXT, match_value TEXT, templates_json TEXT, active INTEGER);
      CREATE TABLE bc_jobs (id INTEGER, client_id INTEGER, template_name TEXT, status TEXT);
      INSERT INTO followup_ladder_steps VALUES (7,3,'no_reply_25_hrs',''),(8,3,'no_reply_25_hrs','');
      INSERT INTO monthly_marketing_rules VALUES (1,7,'category','Hot','[{"name":"no_reply_25_hrs"}]',1);
      INSERT INTO bc_jobs VALUES (5,7,'no_reply_25_hrs','running'),(6,7,'no_reply_25_hrs','done');`);
    const uses=await tuFindUses(env, {}, 7, 'no_reply_25_hrs');
    assert.deepEqual(uses, ['Follow-up step 3', 'Monthly marketing: Hot', 'Broadcast #5 (running)']);
    assert.deepEqual(await tuFindUses(env, {}, 7, 'leadvyne_invoice_link'), []);
  });
});
