// STAGING entry point (wrangler.staging.toml → leadvyne-api-proxy-staging). Production deploys
// worker-entry.js and never loads this file.
//
// Same code as production, plus:
//   staging-guard.js      on every outgoing request: NocoDB is answered from the staging D1
//                         (staging-nocodb-d1.js), WhatsApp / Chatwoot / email are refused
//   staging-admin.js      /staging/… endpoints: copy a client's settings in, add demo customers
// Until the staging settings are valid the Worker answers 503 and touches nothing (fails closed).
import live, * as all from './worker-entry.js';
import {stagingConfig, stagingWrapFetch} from './staging-guard.js';
import {ncEmuHandle} from './staging-nocodb-d1.js';
import {handleStagingAdmin} from './staging-admin.js';
import {ipInterceptTarget} from './inbox-pro.js';

export * from './worker-entry.js';

let cfg=null, db=null;
// worker.js has already wrapped fetch for Inbox Pro (inbox-pro.js ipInstallFetch); the guard goes
// around that, and lets through only the addresses Inbox Pro answers itself.
const realFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=stagingWrapFetch(realFetch, ()=>cfg, {
  internal:ipInterceptTarget,
  emulate:req=>db?ncEmuHandle(db, req):new Response(JSON.stringify({error:'staging D1 not ready'}), {status:503, headers:{'Content-Type':'application/json'}}),
});

// The settings are read from each invocation's env (fetch, cron, queue, Durable Object, Workflow).
function configure(env){
  const next=stagingConfig(env);
  // Keep the last good settings if a later env is somehow incomplete; never loosen to "not ok".
  if(next.ok||!cfg){ cfg=next; if(next.ok) db=env.DB; }
  return cfg;
}
const notReady=c=>new Response(JSON.stringify({error:'Staging is not configured', reason:c.error, msg:'Staging is not configured: '+c.error}),
  {status:503, headers:{'Content-Type':'application/json', 'Access-Control-Allow-Origin':'*', 'X-Staging':'1'}});
const mark=res=>{ try{ const r=new Response(res.body, res); r.headers.set('X-Staging', '1'); return r; }catch(e){ return res; } };

export default {
  ...live,
  async fetch(req, env, ctx){
    const c=configure(env);
    if(!c.ok) return notReady(c);
    const admin=await handleStagingAdmin(req, env);
    if(admin) return admin;
    // Mark every answer as staging (handy when checking which server answered).
    return mark(await live.fetch(req, env, ctx));
  },
  async scheduled(event, env, ctx){
    const c=configure(env);
    if(!c.ok){ console.warn('[staging] cron skipped:', c.error); return; }
    return live.scheduled?.(event, env, ctx);
  },
  async queue(batch, env, ctx){
    const c=configure(env);
    if(!c.ok){ console.warn('[staging] queue batch retried later:', c.error); batch.retryAll?.(); return; }
    return live.queue?.(batch, env, ctx);
  },
};

// Durable Objects and Workflows get their env in the constructor: read the settings there too.
const guarded=Base=>class extends Base{ constructor(a, env, ...rest){ super(a, env, ...rest); configure(env); } };
export const ClientUpdatesHub=guarded(all.ClientUpdatesHub);
export const LeadFollowupAgent=guarded(all.LeadFollowupAgent);
export const FollowupV3Scheduler=guarded(all.FollowupV3Scheduler);
export const HealthcareAppointmentWorkflow=guarded(all.HealthcareAppointmentWorkflow);
export const ProjectTaskWorkflow=guarded(all.ProjectTaskWorkflow);
