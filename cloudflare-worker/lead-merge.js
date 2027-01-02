/* ── LEAD MERGE — one customer, one lead, one chat ───────────────────────────────────────────────
   2026-12-10: Chats listed some customers twice (Anakha Hari, Bunu Buhair…). While NocoDB was down
   or slow, the bot couldn't find a customer's existing lead and created a second one in D1, and a
   phone stored in another format ("+91 97442 50000" vs "919744250000") wasn't matched either. The
   two leads were linked for NocoDB, but merging them was left to a person, and each had its own
   chat row.

   This merges such leads within one account (same WhatsApp number = same customer):
   • the kept lead is the older NocoDB one (Id below LD_ID_BASE), else the oldest;
   • its empty fields are filled from the other, tags / notes / call log are combined, a further
     stage, handover and the bot's history carry over (lmMergeFields — pure, tested);
   • the chat messages and every other D1 row keyed by lead_id move to the kept lead (a message
     both already hold is kept once), the chat row is rebuilt, the other row removed;
   • the other lead is saved whole in lead_merges (who, when, what) and then removed.
   Re-running it is safe: a merge that stopped half-way finishes on the next run.

   deps = { getLead(id) → lead|null, patchLead(id, fields), removeLead(id, keptIds),
            preview(msg) → text, broadcast(clientId, payload) } */

export const LM_ID_BASE=10000000;   // leads-d1.js LD_ID_BASE: Ids from here on were created in D1
export const LM_MAX_PER_RUN=50;

export function lmPhoneKey(phone){
  const raw=String(phone||'');
  if(/^ig:/i.test(raw)) return '';                       // Instagram ids aren't phone numbers
  const d=raw.replace(/\D/g,'');
  return d.length>=8 ? d.slice(-10) : '';
}

// Which lead of a group is kept.
export function lmPickPrimary(ids){
  const list=[...new Set(ids.map(Number).filter(Boolean))].sort((a, b)=>a-b);
  return list.find(id=>id<LM_ID_BASE) ?? list[0];
}

// Groups of 2+ leads of one account sharing a phone: [{key, primary, dups:[ids]}].
export function lmGroups(rows){
  const by=new Map();
  for(const r of rows||[]){
    const k=lmPhoneKey(r.phone); const id=Number(r.id);
    if(!k || !id) continue;
    if(!by.has(k)) by.set(k, new Set());
    by.get(k).add(id);
  }
  const out=[];
  for(const [key, set] of by){
    if(set.size<2) continue;
    const ids=[...set], primary=lmPickPrimary(ids);
    out.push({key, primary, dups:ids.filter(id=>id!==primary).sort((a, b)=>a-b)});
  }
  return out;
}

const empty=v=>v===null||v===undefined||v===''||v==='[]'||v==='{}'||(Array.isArray(v)&&!v.length);
const arr=v=>{ try{ const a=typeof v==='string'?JSON.parse(v||'[]'):v; return Array.isArray(a)?a:[]; }catch(e){ return []; } };
const SKIP=new Set(['Id', 'ClientId', 'CreatedAt', 'UpdatedAt', 'Phone', 'nc_id', 'IsDuplicate']);
const EARLY_STAGES=new Set(['', 'new']);

// The fields to write on the kept lead `p` so it holds what the other lead `d` knew.
export function lmMergeFields(p, d){
  const patch={};
  if(!p||!d) return patch;
  for(const [k, v] of Object.entries(d)){
    if(SKIP.has(k) || k.startsWith('_') || empty(v)) continue;
    if(['Tags', 'NotesList', 'CallLog', 'ConvHistory', 'Stage', 'Handover'].includes(k)) continue;
    if(empty(p[k])) patch[k]=v;
  }
  // Tags: both lists, once each (case-insensitive).
  const tags=[...String(p.Tags||'').split(','), ...String(d.Tags||'').split(',')].map(t=>t.trim()).filter(Boolean);
  const seenT=new Set(), tagsOut=tags.filter(t=>{ const k=t.toLowerCase(); if(seenT.has(k)) return false; seenT.add(k); return true; });
  if(tagsOut.join(', ')!==String(p.Tags||'').split(',').map(t=>t.trim()).filter(Boolean).join(', ')) patch.Tags=tagsOut.join(', ');
  // A further stage wins over "new"; a handover stays a handover.
  if(EARLY_STAGES.has(String(p.Stage||'')) && !EARLY_STAGES.has(String(d.Stage||''))) patch.Stage=d.Stage;
  if(String(d.Handover||'')==='Yes' && String(p.Handover||'')!=='Yes') patch.Handover='Yes';
  // Lists: both, once each, in time order.
  const mergeList=(a, b, keyOf, tsOf, desc=false)=>{
    const seen=new Set(), out=[];
    for(const x of [...a, ...b]){ const k=keyOf(x); if(seen.has(k)) continue; seen.add(k); out.push(x); }
    out.sort((x, y)=>String(tsOf(x)||'').localeCompare(String(tsOf(y)||''))*(desc?-1:1));
    return out;
  };
  const notesP=arr(p.NotesList), notesD=arr(d.NotesList);
  if(notesD.length){
    const m=mergeList(notesP, notesD, n=>`${n?.text}|${n?.ts||n?.date}`, n=>n?.ts||'', true);
    if(m.length!==notesP.length) patch.NotesList=JSON.stringify(m);
  }
  const callsP=arr(p.CallLog), callsD=arr(d.CallLog);
  if(callsD.length){
    const m=mergeList(callsP, callsD, c=>`${c?.at||c?.date}|${c?.by||''}`, c=>c?.at||'', true);
    if(m.length!==callsP.length) patch.CallLog=JSON.stringify(m);
  }
  const histP=arr(p.ConvHistory), histD=arr(d.ConvHistory);
  if(histD.length){
    const m=mergeList(histP, histD, h=>`${h?.role}|${h?.content}|${String(h?.ts||'').slice(0, 16)}`, h=>h?.ts||'').slice(-60);
    if(m.length!==histP.length) patch.ConvHistory=JSON.stringify(m);
  }
  return patch;
}

const LM_SCHEMA=`CREATE TABLE IF NOT EXISTS lead_merges (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, primary_id INTEGER NOT NULL, merged_id INTEGER NOT NULL, merged_json TEXT NOT NULL DEFAULT '{}', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL)`;
async function lmEnsure(env){ await env.DB.prepare(LM_SCHEMA).run(); }

// Leads of one account that share a phone, from the chat rows and D1's copy of the leads.
export async function lmFindDuplicates(env, clientId){
  const cid=Number(clientId)||0;
  if(!env?.DB || !cid) return [];
  const all=async(sql)=>((await env.DB.prepare(sql).bind(cid).all().catch(()=>({results:[]}))).results||[]);
  const [conv, leads]=await Promise.all([
    all(`SELECT lead_id AS id, phone FROM conversations WHERE client_id=?`),
    all(`SELECT id, phone FROM leads_d1 WHERE client_id=?`),
  ]);
  return lmGroups([...conv, ...leads]);
}

// D1 tables (besides the two handled here) that hold rows per lead: their rows move too.
async function leadTables(env){
  const rs=await env.DB.prepare(`SELECT name, sql FROM sqlite_master WHERE type='table'`).all().catch(()=>({results:[]}));
  return (rs.results||[]).filter(t=>/\blead_id\b/.test(String(t.sql||'')) && /^[a-z0-9_]+$/i.test(t.name)
    && !['conversations', 'lead_messages', 'lead_merges', 'leads_d1_outbox', 'lead_create_claims'].includes(t.name)).map(t=>t.name);
}

// Merge lead `dupId` into `primaryId` (both of account `clientId`). Returns {merged:true} or {skipped}.
export async function lmMergeOne(env, deps, clientId, primaryId, dupId, {by='auto'}={}){
  const cid=Number(clientId), p=Number(primaryId), d=Number(dupId);
  if(!cid || !p || !d || p===d) return {skipped:'bad ids'};
  await lmEnsure(env);
  const [pl, dl]=await Promise.all([deps.getLead(p).catch(()=>null), deps.getLead(d).catch(()=>null)]);
  // Never across accounts; a lead that isn't there any more has nothing to give.
  for(const l of [pl, dl]) if(l && String(l.ClientId)!==String(cid)) return {skipped:'another account'};
  if(!pl) return {skipped:'kept lead not found'};
  if(dl){
    await env.DB.prepare(`INSERT INTO lead_merges (client_id, primary_id, merged_id, merged_json, by, at) VALUES (?,?,?,?,?,?)`)
      .bind(cid, p, d, JSON.stringify(dl).slice(0, 900000), String(by), new Date().toISOString()).run();
    const patch=lmMergeFields(pl, dl);
    if(Object.keys(patch).length) await deps.patchLead(p, patch);
  }
  // Messages: one copy of a message both already hold (same sender, text and minute), the rest moved.
  await env.DB.prepare(`DELETE FROM lead_messages WHERE lead_id=?2 AND client_id=?3 AND EXISTS (SELECT 1 FROM lead_messages m WHERE m.lead_id=?1
      AND m.role=lead_messages.role AND m.content=lead_messages.content AND substr(m.ts,1,16)=substr(lead_messages.ts,1,16))`).bind(p, d, cid).run().catch(()=>{});
  await env.DB.prepare(`UPDATE OR IGNORE lead_messages SET lead_id=?1 WHERE lead_id=?2 AND client_id=?3`).bind(p, d, cid).run().catch(()=>{});
  for(const t of await leadTables(env)) await env.DB.prepare(`UPDATE OR IGNORE ${t} SET lead_id=? WHERE lead_id=?`).bind(p, d).run().catch(()=>{});
  await env.DB.prepare(`UPDATE lead_create_claims SET lead_id=? WHERE lead_id=?`).bind(p, d).run().catch(()=>{});
  // The chat row: the kept lead's (taking the other's identity / handover / assignee if it lacks
  // them), rebuilt from the merged messages; the other row goes.
  const rp=await env.DB.prepare(`SELECT * FROM conversations WHERE lead_id=?`).bind(p).first().catch(()=>null);
  const rd=await env.DB.prepare(`SELECT * FROM conversations WHERE lead_id=?`).bind(d).first().catch(()=>null);
  if(rd && !rp) await env.DB.prepare(`UPDATE conversations SET lead_id=? WHERE lead_id=?`).bind(p, d).run();
  else if(rd && rp){
    const take=(k)=>(String(rp[k]??'')===''||(k==='handover'&&rp[k]!=='Yes'&&rd[k]==='Yes'))&&String(rd[k]??'')!==''?rd[k]:rp[k];
    await env.DB.prepare(`UPDATE conversations SET name=?, conv_id=?, inbox_id=?, handover=?, handover_by=?, assignee_email=?,
        status=CASE WHEN ?='open' THEN 'open' ELSE status END, last_read_at=COALESCE(last_read_at, ?) WHERE lead_id=?`)
      .bind(take('name'), take('conv_id'), take('inbox_id'), take('handover'), take('handover_by'), take('assignee_email'), rd.status, rd.last_read_at, p).run();
    await env.DB.prepare(`DELETE FROM conversations WHERE lead_id=?`).bind(d).run();
  }
  const last=await env.DB.prepare(`SELECT * FROM lead_messages WHERE lead_id=? ORDER BY ts DESC, id DESC LIMIT 1`).bind(p).first().catch(()=>null);
  if(last && (rp||rd)){
    await env.DB.prepare(`UPDATE conversations SET last_message_id=?1, last_message_at=?2, last_message_preview=?3, last_message_dir=?4,
        last_customer_at=(SELECT MAX(ts) FROM lead_messages WHERE lead_id=?6 AND role='user'),
        unread_count=(SELECT COUNT(*) FROM lead_messages m WHERE m.lead_id=?6 AND m.role='user' AND m.ts>COALESCE(conversations.last_read_at,'')),
        waiting_since=(SELECT MIN(m.ts) FROM lead_messages m WHERE m.lead_id=?6 AND m.role='user'
          AND m.ts>COALESCE((SELECT MAX(o.ts) FROM lead_messages o WHERE o.lead_id=?6 AND o.role='assistant'),'')),
        updated_at=?5 WHERE lead_id=?6`)
      .bind(last.id, last.ts, deps.preview?.(last)||String(last.content||'').slice(0, 140), last.role==='user'?'in':'out', new Date().toISOString(), p).run().catch(e=>console.error('[lead-merge] chat row', e?.message));
  }
  if(dl) await deps.removeLead(d, [p, Number(pl.nc_id)||0]);
  await deps.broadcast?.(cid, {type:'leads_merged', primary:p, merged:[d]});
  return {merged:true};
}

// Every duplicate of one account (at most `max` merges). {groups, merged, errors}
export async function lmMergeClient(env, deps, clientId, {max=LM_MAX_PER_RUN, by='auto'}={}){
  const groups=await lmFindDuplicates(env, clientId);
  let merged=0; const errors=[];
  for(const g of groups){
    for(const d of g.dups){
      if(merged>=max) return {groups:groups.length, merged, errors};
      try{ const r=await lmMergeOne(env, deps, clientId, g.primary, d, {by}); if(r.merged) merged++; else if(r.skipped) errors.push(`${d}→${g.primary}: ${r.skipped}`); }
      catch(e){ errors.push(`${d}→${g.primary}: ${e?.message||e}`); }
    }
  }
  return {groups:groups.length, merged, errors};
}
