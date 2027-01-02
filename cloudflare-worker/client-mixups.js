/* 🔀 CLIENT MIX-UPS — Admin → Tools: could one client's messages reach another, and did they?
   Compares every active client's saved settings (clients-d1.js copy) and direct numbers (ip_channels),
   then counts chats holding messages from another client's number. Reads only; changes nothing.
   level: fail = messages can go to the wrong client now · warn = look at it · info = shared, kept apart. */
const s=v=>String(v??'').trim();
const baseOf=c=>s(c.chatwoot_base).toLowerCase().replace(/\/+$/,'');
const creds=c=>{ try{ const l=JSON.parse(c.meta_channel_credentials||'[]'); return Array.isArray(l)?l.filter(x=>x&&x.inbox_id):[]; }catch(e){ return []; } };
const uniq=a=>[...new Set(a)];
export const MIXUP_KINDS={
  secret:{level:'fail', title:'Same message link', fix:'Both use one webhook secret, so messages may be answered by either bot. Give one of them a new link.'},
  number:{level:'fail', title:'Same WhatsApp number', fix:'Keep the number on the client that owns it and remove it from the other (Settings → Channels).'},
  inbox:{level:'fail', title:'Same main inbox', fix:'Set the right inbox on the client that does not own it (Settings → Channels).'},
  page:{level:'warn', title:'Same Facebook page for lead forms', fix:'New form leads go to only one of them. Disconnect the page from the other.'},
  account:{level:'info', title:'Same Chatwoot account', fix:'Each message goes to the client whose number received it. A Chatwoot account of its own is still safer.'},
};
export function mixupShared(clients, channels=[]){
  const live=clients.filter(c=>c?.Id&&c.active!=='No'), ids=new Set(live.map(c=>Number(c.Id))), groups=new Map();
  const add=(kind, value, id, label=value)=>{ if(!s(value)) return; const k=kind+'|'+value, g=groups.get(k)||{kind, label:s(label), ids:new Set()}; g.ids.add(Number(id)); groups.set(k, g); };
  for(const c of live){
    const b=baseOf(c);
    add('secret', s(c.engine_webhook_secret), c.Id, '');   // never shown: it is a key
    if(b&&s(c.chatwoot_account_id)) add('account', `${b}#${s(c.chatwoot_account_id)}`, c.Id, `account ${s(c.chatwoot_account_id)}`);
    if(b&&s(c.chatwoot_inbox_id)) add('inbox', `${b}#${s(c.chatwoot_inbox_id)}`, c.Id, `inbox ${s(c.chatwoot_inbox_id)}`);
    add('number', s(c.wa_phone_id), c.Id, s(c.wa_display_phone)||`id ${s(c.wa_phone_id)}`);
    for(const x of creds(c)) add('number', s(x.wa_phone_id), c.Id, s(x.display_phone)||`id ${s(x.wa_phone_id)}`);
    add('page', s(c.meta_leadgen_page_id), c.Id, `page ${s(c.meta_leadgen_page_id)}`);
  }
  for(const r of channels) if(ids.has(Number(r.client_id))&&Number(r.want)===1&&r.status!=='off') add('number', s(r.wa_phone_id), r.client_id, s(r.display_phone)||`id ${s(r.wa_phone_id)}`);
  const order={fail:0, warn:1, info:2};
  return [...groups.values()].filter(g=>g.ids.size>1).map(g=>({kind:g.kind, ...MIXUP_KINDS[g.kind], label:g.label, client_ids:[...g.ids].sort((a, b)=>a-b)})).sort((a, b)=>order[a.level]-order[b.level]);
}
// For each client: the inboxes that are another client's (same Chatwoot server) and not its own.
export function mixupForeignInboxes(clients, channels=[]){
  const live=clients.filter(c=>c?.Id&&c.active!=='No'&&baseOf(c)), main=new Map(), known=new Map();
  const put=(m, k, id)=>m.set(k, (m.get(k)||new Set()).add(Number(id)));
  for(const c of live){ if(s(c.chatwoot_inbox_id)) put(main, `${baseOf(c)}#${s(c.chatwoot_inbox_id)}`, c.Id); for(const x of creds(c)) put(known, `${baseOf(c)}#${s(x.inbox_id)}`, c.Id); }
  const byId=new Map(live.map(c=>[Number(c.Id), c]));
  for(const r of channels){ const c=byId.get(Number(r.client_id)); if(c&&Number(r.want)===1&&r.status==='on') put(known, `${baseOf(c)}#${s(r.inbox_id)}`, c.Id); }
  const out=new Map();
  for(const k of uniq([...main.keys(), ...known.keys()])){
    const owners=main.get(k)||known.get(k); if(owners.size!==1) continue;
    const owner=[...owners][0], at=k.lastIndexOf('#'), base=k.slice(0, at), inbox=k.slice(at+1);
    for(const c of live) if(Number(c.Id)!==owner&&baseOf(c)===base) out.set(Number(c.Id), (out.get(Number(c.Id))||new Map()).set(inbox, owner));
  }
  return out;
}
const RECENT=20000;   // newest messages looked at per client: enough for months, light on the database
export async function mixupChats(env, foreign){
  const jobs=[...foreign], found=[], failed=[];
  const one=async([cid, inboxes])=>{
    try{
      const {results}=await env.DB.prepare(`SELECT json_extract(meta,'$.inbox') AS inbox, COUNT(*) AS messages, COUNT(DISTINCT lead_id) AS chats, MAX(ts) AS last_at
        FROM (SELECT lead_id, ts, meta FROM lead_messages WHERE client_id=? ORDER BY id DESC LIMIT ${RECENT}) WHERE meta LIKE '%"inbox"%' GROUP BY 1`).bind(cid).all();
      for(const r of results||[]) if(inboxes.has(s(r.inbox))) found.push({client_id:cid, from_client_id:inboxes.get(s(r.inbox)), inbox_id:s(r.inbox), messages:Number(r.messages), chats:Number(r.chats), last_at:r.last_at||''});
    }catch(e){ failed.push(cid); }
  };
  const next=async()=>{ while(jobs.length) await one(jobs.shift()); };
  await Promise.all([next(), next(), next()]);
  return {found:found.sort((a, b)=>s(b.last_at).localeCompare(s(a.last_at))), failed:failed.sort((a, b)=>a-b)};
}
export async function mixupReport(env, clients){
  if(!clients.length) throw new Error('The client list could not be read. Try again in a minute.');
  let channels=[], channelsRead=true;
  try{ channels=(await env.DB.prepare(`SELECT client_id, inbox_id, wa_phone_id, display_phone, want, status FROM ip_channels`).all()).results||[]; }
  catch(e){ channelsRead=/no such table/i.test(String(e?.message||'')); }
  const {found, failed}=await mixupChats(env, mixupForeignInboxes(clients, channels));
  const shared=mixupShared(clients, channels), names={};
  for(const id of uniq([...shared.flatMap(x=>x.client_ids), ...found.flatMap(x=>[x.client_id, x.from_client_id]), ...failed])) names[id]=s(clients.find(c=>Number(c.Id)===Number(id))?.client_name)||`Client ${id}`;
  return {ok:true, checked:clients.filter(c=>c.active!=='No').length, shared, chats:found, failed, channels_read:channelsRead, names, at:new Date().toISOString()};
}
// One line for the owner's morning WhatsApp summary; '' when there is nothing to act on.
export function mixupSummaryLine(r, now=Date.now()){
  const risky=r.shared.filter(x=>x.level==='fail').length, fresh=r.chats.filter(x=>now-Date.parse(x.last_at)<86400000).length;
  return risky||fresh?`🔀 Client mix-ups: ${[risky&&`${risky} shared setting(s) to fix`, fresh&&`${fresh} client(s) got another client's messages in the last day`].filter(Boolean).join(', ')}. See Admin → Tools.`:'';
}
