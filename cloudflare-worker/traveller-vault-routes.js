/* ── 🧳 Traveller Vault — storage, routes and background jobs (pure rules in traveller-vault.js) ──
   Wired from worker.js: /travellers/* → handleTravellers(request, env, deps); the bot engine calls
   tvBeforeEngine (a customer's answer to "whose document is this?") and, in the background after
   each customer message, tvAfterInbound (read documents, suggest profile updates).
   Tables (D1, created lazily; migrations/0144_traveller_vault.sql is the same schema):
     tv_links        lead (the chat contact who books) ↔ 👤 profile (a traveller), many-to-many
     tv_captures     every document a customer sent: what was read, who it went to, its status
     tv_suggestions  profile facts read from what customers wrote or said, until accepted/dismissed
     tv_settings     per-account switches (tvSettings)
   Profiles and documents themselves stay in pp_profiles / pp_documents (👤 Profiles page).

   GET  /travellers/lead?lead_id=          travellers on this chat + readiness, captures, suggestions
   POST /travellers/link   {lead_id, profile_id, relation}      POST /travellers/unlink {lead_id, profile_id}
   POST /travellers/add    {lead_id, relation, first_name, last_name, date_of_birth, gender, …}
   GET  /travellers/search?q=               profiles by name / phone, to link one
   POST /travellers/capture {id, profile_id|'new', relation} | {id, dismiss:true}
   POST /travellers/scan   {lead_id}        read documents already in this chat (latest 6)
   POST /travellers/suggestion {id, action:'accept'|'dismiss', profile_id}
   GET  /travellers/due?days=               bookers whose travellers still miss documents
   POST /travellers/chase  {lead_ids:[…]}   one WhatsApp message per booker listing what is missing
   GET|PUT /travellers/settings
   GET  /travellers/counts?lead_ids=        {counts:{lead_id:{travellers, ready}}}

   deps (from worker.js): json, requireSession, getClient(env,cid), ppEnsureSchema(env),
     leadOf(env,cid,leadId), leadsByIds(env,cid,ids), leadForBody(env,cid,body),
     readDoc(env,mime,base64,prompt)→text, generate(env,system,user,{cid})→text, fetchMedia(url)→{mime,base64}|null,
     sendText(env,c,cid,convId,text)→bool, sendButtons(env,c,cid,convId,text,items)→items|null|false,
     recordUser(env,leadId,cid,msg), sleep(ms) ── */
import {
  tvOn,tvSettings,tvCleanReading,tvParseJson,TV_DOC_PROMPT,tvMatchTraveller,tvMismatches,tvProfileFill,tvDocumentInput,tvPpType,tvKindLabel,
  tvTripFromLead,tvReadiness,tvChaseMessage,tvResendMessage,tvAskOptions,tvAskText,tvMatchAnswer,TV_SUGGEST_RE,tvSuggestPrompt,tvCleanSuggestions,
  tvSuggestionPatch,tvNewProfileInput,tvNameScore,TV_SUGGEST_FIELDS,
} from './traveller-vault.js';
import {ppCleanProfile,ppCleanDocument,ppFullName,ppPhoneKey,ppMask,ppDocStatus,ppDaysBetween,PP_DOC_TYPES,PP_RELATIONS,PP_MAX_DOCS} from './passenger-profiles.js';

export const TV_SCHEMA=[
  `CREATE TABLE IF NOT EXISTS tv_links (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, profile_id INTEGER NOT NULL, relation TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE(client_id, lead_id, profile_id))`,
  `CREATE INDEX IF NOT EXISTS idx_tv_links_profile ON tv_links(client_id, profile_id)`,
  `CREATE TABLE IF NOT EXISTS tv_captures (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER, phone_key TEXT NOT NULL DEFAULT '', msg_id TEXT NOT NULL, media_url TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', reading_json TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'reading', profile_id INTEGER, ask_json TEXT NOT NULL DEFAULT '[]', asked_at TEXT, resolved_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(client_id, msg_id))`,
  `CREATE INDEX IF NOT EXISTS idx_tv_captures_lead ON tv_captures(client_id, lead_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_tv_captures_ask ON tv_captures(client_id, phone_key, status)`,
  `CREATE TABLE IF NOT EXISTS tv_suggestions (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, profile_id INTEGER, field TEXT NOT NULL, value TEXT NOT NULL, relation TEXT NOT NULL DEFAULT '', hint TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_tv_suggestions_lead ON tv_suggestions(client_id, lead_id, status)`,
  `CREATE TABLE IF NOT EXISTS tv_settings (client_id INTEGER PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)`,
];
const _ensured=new WeakSet();
export async function tvEnsureSchema(env,deps){
  if(_ensured.has(env.DB)) return;
  if(deps?.ppEnsureSchema) await deps.ppEnsureSchema(env);
  await env.DB.batch(TV_SCHEMA.map(s=>env.DB.prepare(s)));
  _ensured.add(env.DB);
}

const now=()=>new Date().toISOString();
const today=()=>now().slice(0,10);
const pj=(s,d)=>{ try{ const v=s?JSON.parse(s):d; return v??d; }catch(e){ return d; } };
const num=v=>Number(v)||0;
const digits=s=>String(s||'').replace(/\D/g,'');

async function loadSettings(env,cid){
  const r=await env.DB.prepare(`SELECT json FROM tv_settings WHERE client_id=?`).bind(cid).first().catch(()=>null);
  return tvSettings(r?.json||'{}');
}
async function audit(env,cid,profileId,action,detail,by){
  await env.DB.prepare(`INSERT INTO pp_audit (client_id, profile_id, action, detail, by, at) VALUES (?,?,?,?,?,?)`)
    .bind(cid,profileId||null,action,String(detail||'').slice(0,300),String(by||''),now()).run().catch(()=>{});
}

/* ── profiles (pp_profiles / pp_documents, same rules as the 👤 Profiles routes) ── */
const rowProfile=r=>({...pj(r.data_json,{}), id:r.id, lead_id:r.lead_id||null, date_of_birth:r.date_of_birth||pj(r.data_json,{}).date_of_birth||'', name:r.name});
const rowDoc=r=>({...pj(r.data_json,{}), id:r.id, profile_id:r.profile_id, type:r.type, number:r.number||'', expiry_date:r.expiry_date||'', state:r.state||''});
async function profilesWithDocs(env,cid,ids){
  const list=[...new Set((ids||[]).map(Number).filter(Boolean))];
  if(!list.length) return [];
  const q=list.map(()=>'?').join(',');
  const {results:ps}=await env.DB.prepare(`SELECT * FROM pp_profiles WHERE client_id=? AND id IN (${q})`).bind(cid,...list).all();
  const {results:ds}=await env.DB.prepare(`SELECT * FROM pp_documents WHERE client_id=? AND profile_id IN (${q}) ORDER BY expiry_date`).bind(cid,...list).all();
  const by=new Map();
  for(const d of ds||[]){ const a=by.get(d.profile_id)||[]; a.push(rowDoc(d)); by.set(d.profile_id,a); }
  return (ps||[]).map(r=>({...rowProfile(r), docs:by.get(r.id)||[]}));
}
// Writes a profile from (existing data + patch), validated like the Profiles page. Extra keys the
// page doesn't edit (tv_flags) are kept.
async function saveProfile(env,cid,prevRow,patch,by){
  const prev=prevRow?pj(prevRow.data_json,{}):{};
  const merged={...prev, ...patch};
  const {data,errors}=ppCleanProfile(merged);
  if(errors.length) return {error:errors.join(' ')};
  if(Array.isArray(merged.tv_flags)) data.tv_flags=merged.tv_flags.slice(-10);
  const name=ppFullName(data), phoneKey=ppPhoneKey(data.whatsapp||data.phone), at=now();
  const cols=[name,phoneKey,data.lead_id,data.date_of_birth,data.anniversary,data.family_group,JSON.stringify(data)];
  if(prevRow){
    await env.DB.prepare(`UPDATE pp_profiles SET name=?, phone_key=?, lead_id=?, date_of_birth=?, anniversary=?, family_group=?, data_json=?, updated_by=?, updated_at=? WHERE id=? AND client_id=?`)
      .bind(...cols,by,at,prevRow.id,cid).run();
    return {id:prevRow.id};
  }
  const r=await env.DB.prepare(`INSERT INTO pp_profiles (client_id, name, phone_key, lead_id, date_of_birth, anniversary, family_group, data_json, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(cid,...cols,by,at,by,at).run();
  const id=Number(r.meta?.last_row_id);
  await audit(env,cid,id,'profile_created',name,by);
  return {id, created:true};
}
const profileRow=(env,cid,id)=>env.DB.prepare(`SELECT * FROM pp_profiles WHERE id=? AND client_id=?`).bind(num(id),cid).first();

async function link(env,cid,leadId,profileId,relation,source,by){
  if(!leadId||!profileId) return;
  // Linked again on purpose (staff, a document, an answer): forget an earlier "remove from this chat".
  if(source!=='profile'&&source!=='phone') await env.DB.prepare(`DELETE FROM tv_links WHERE client_id=? AND lead_id=? AND profile_id=?`).bind(cid,-num(leadId),num(profileId)).run();
  await env.DB.prepare(`INSERT OR IGNORE INTO tv_links (client_id, lead_id, profile_id, relation, source, created_by, created_at) VALUES (?,?,?,?,?,?,?)`)
    .bind(cid,num(leadId),num(profileId),PP_RELATIONS.includes(relation)?relation:'',String(source||''),String(by||''),now()).run();
  if(relation) await env.DB.prepare(`UPDATE tv_links SET relation=? WHERE client_id=? AND lead_id=? AND profile_id=? AND relation=''`).bind(relation,cid,num(leadId),num(profileId)).run();
}
// Travellers of a lead. Profiles made before links existed join on their lead_id, or on the same
// phone number as the chat (the booker themself).
async function linkedTravellers(env,cid,lead){
  const leadId=num(lead?.Id);
  const pk=ppPhoneKey(lead?.Phone);
  const {results:old}=await env.DB.prepare(`SELECT id, phone_key, lead_id FROM pp_profiles WHERE client_id=? AND (lead_id=?${pk.length>=7?' OR phone_key=?':''}) LIMIT 30`)
    .bind(cid,leadId,...(pk.length>=7?[pk]:[])).all();
  const {results:gone}=await env.DB.prepare(`SELECT profile_id FROM tv_links WHERE client_id=? AND lead_id=?`).bind(cid,-leadId).all();
  const removed=new Set((gone||[]).map(r=>r.profile_id));
  for(const p of old||[]) if(!removed.has(p.id)) await link(env,cid,leadId,p.id,'',p.lead_id===leadId?'profile':'phone','auto');
  const {results:links}=await env.DB.prepare(`SELECT profile_id, relation, source FROM tv_links WHERE client_id=? AND lead_id=? ORDER BY id`).bind(cid,leadId).all();
  const rel=new Map((links||[]).map(l=>[l.profile_id,l]));
  const ps=await profilesWithDocs(env,cid,[...rel.keys()]);
  const order=[...rel.keys()];
  return ps.map(p=>({...p, relation:rel.get(p.id)?.relation||p.relation||'', link_source:rel.get(p.id)?.source||'', linked:true, flags:Array.isArray(p.tv_flags)?p.tv_flags:[]}))
    .sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id));
}
async function withDuplicates(env,cid,travellers){
  for(const t of travellers){
    const nums=t.docs.filter(d=>d.type==='passport'&&d.number&&d.state!=='replaced').map(d=>d.number);
    t.duplicate_of=[];
    for(const n of nums){
      const {results}=await env.DB.prepare(`SELECT DISTINCT profile_id FROM pp_documents WHERE client_id=? AND type='passport' AND number=? AND profile_id<>?`).bind(cid,n,t.id).all();
      for(const r of results||[]) t.duplicate_of.push(r.profile_id);
    }
  }
  return travellers;
}
// What the page sees of a traveller: document numbers masked, statuses worked out.
function travellerView(t,day=today()){
  return {id:t.id, name:ppFullName(t)||t.name||'', first_name:t.first_name||'', last_name:t.last_name||'', relation:t.relation||'', date_of_birth:t.date_of_birth||'',
    gender:t.gender||'', nationality:t.nationality||'', meal:t.meal||'', seat:t.seat||'', room:t.room||'', notes:t.notes||'', link_source:t.link_source||'',
    docs:t.docs.filter(d=>d.state!=='replaced').map(d=>({id:d.id, type:d.type, label:d.label||'', number_masked:ppMask(d.number), expiry_date:d.expiry_date||'',
      status:ppDocStatus(d,day), days_left:d.expiry_date?ppDaysBetween(day,d.expiry_date):null, source:d.source||'', source_url:d.source_url||'', verified:!!d.mrz_valid}))};
}

/* ── Applying a read document to a traveller ── */
async function applyReading(env,cid,{reading,profileId,leadId,relation='',captureId=null,mediaUrl='',by='whatsapp'}){
  const row=await profileRow(env,cid,profileId);
  if(!row) return {error:'Traveller not found'};
  const profile=rowProfile(row);
  const flags=(Array.isArray(profile.tv_flags)?profile.tv_flags:[]).filter(f=>!(f.kind===reading.kind));
  for(const m of tvMismatches(reading,profile)) flags.push({...m, kind:reading.kind, at:now()});
  const input=tvDocumentInput(reading);
  if(reading.kind==='passport_back'){ input.type='other'; input.label='Passport back page'; }
  const {data,errors}=ppCleanDocument(input);
  if(errors.length) return {error:`Not saved: ${errors.join(' ')}`};
  const fill=tvProfileFill(reading,profile);
  const saved=await saveProfile(env,cid,row,{...fill, tv_flags:flags},by);
  if(saved.error) return saved;
  let docMsg='';
  const {number,type,expiry_date,state,...rest}=data;
  const extra={...rest, source:'whatsapp', capture_id:captureId, source_url:String(mediaUrl||'').slice(0,1000), mrz_valid:!!reading.mrz_valid, verified:reading.verified||{}};
  if(reading.kind==='passport_back'){ for(const k of ['father_name','mother_name','spouse_name']) if(reading.fields[k]) extra[k]=reading.fields[k]; }
  const at=now();
  const same=number
    ?await env.DB.prepare(`SELECT * FROM pp_documents WHERE client_id=? AND profile_id=? AND type=? AND number=? LIMIT 1`).bind(cid,profileId,type,number).first()
    :(['photo','passport_back'].includes(reading.kind)||type!=='other'?await env.DB.prepare(`SELECT * FROM pp_documents WHERE client_id=? AND profile_id=? AND type=? AND number='' AND (?='' OR json_extract(data_json,'$.label')=?) ORDER BY id DESC LIMIT 1`).bind(cid,profileId,type,data.label||'',data.label||'').first():null);
  if(same){
    const keep=pj(same.data_json,{});
    await env.DB.prepare(`UPDATE pp_documents SET expiry_date=?, data_json=?, updated_by=?, updated_at=? WHERE id=?`)
      .bind(expiry_date||same.expiry_date,JSON.stringify({...keep,...Object.fromEntries(Object.entries(extra).filter(([,v])=>v!==''&&v!=null))}),by,at,same.id).run();
    docMsg='updated';
  }else{
    const n=await env.DB.prepare(`SELECT COUNT(*) n FROM pp_documents WHERE client_id=? AND profile_id=?`).bind(cid,profileId).first();
    if(num(n?.n)>=PP_MAX_DOCS) return {error:`A profile can hold up to ${PP_MAX_DOCS} documents.`};
    if(type==='passport') await env.DB.prepare(`UPDATE pp_documents SET state='replaced', updated_at=? WHERE client_id=? AND profile_id=? AND type='passport' AND state<>'replaced' AND expiry_date<?`).bind(at,cid,profileId,expiry_date).run();
    await env.DB.prepare(`INSERT INTO pp_documents (client_id, profile_id, type, number, expiry_date, state, data_json, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .bind(cid,profileId,type,number,expiry_date,state,JSON.stringify(extra),at,by,at).run();
    docMsg='added';
  }
  await audit(env,cid,profileId,'document_captured',`${type} ${ppMask(number)} ${docMsg} from WhatsApp`,by);
  if(leadId) await link(env,cid,leadId,profileId,relation,'document',by);
  if(captureId) await env.DB.prepare(`UPDATE tv_captures SET status='applied', profile_id=?, resolved_by=?, updated_at=? WHERE id=? AND client_id=?`).bind(profileId,by,at,captureId,cid).run();
  return {ok:true, profile_id:profileId, doc:docMsg, flags:flags.filter(f=>f.kind===reading.kind)};
}
async function createFromReading(env,cid,{reading,lead,relation='',captureId,mediaUrl,by}){
  const rel=relation||(lead?.Name&&tvNameScore(reading.fields.full_name,lead.Name).score===1?'self':'');
  const input=tvNewProfileInput({reading, relation:rel, bookerPhone:lead?.Phone||'', leadId:num(lead?.Id)||null});
  if(!input.first_name&&!input.last_name) return {error:'No name on the document — pick the traveller.'};
  const s=await saveProfile(env,cid,null,input,by);
  if(s.error) return s;
  const r=await applyReading(env,cid,{reading,profileId:s.id,leadId:lead?.Id,relation:rel,captureId,mediaUrl,by});
  return {...r, created:true};
}

/* ── Reading one document sent in a chat ── */
const IDENTITY=['passport','national_id','residence','birth_certificate'];
// cap: the tv_captures row (status 'reading'). Returns the capture's final status.
async function processCapture(env,deps,c,cid,cap,{lead,convId,settings,ask=true,botReplies=null}){
  const set=async(fields)=>{
    const cols=Object.keys(fields);
    await env.DB.prepare(`UPDATE tv_captures SET ${cols.map(k=>k+'=?').join(', ')}, updated_at=? WHERE id=?`).bind(...cols.map(k=>fields[k]),now(),cap.id).run();
    return fields.status;
  };
  const media=await deps.fetchMedia(cap.media_url).catch(()=>null);
  if(!media?.base64) return set({status:'failed', note:'Could not download the file.'});
  if(!/^image\/|^application\/pdf/.test(media.mime||'')) return set({status:'ignored', note:'Not an image or PDF.'});
  let reading=null;
  try{ reading=tvCleanReading(tvParseJson(await deps.readDoc(env,media.mime,media.base64,TV_DOC_PROMPT)),today()); }
  catch(e){ return set({status:'failed', note:String(e?.message||e).slice(0,200)}); }
  if(!reading) return set({status:'failed', note:'The document could not be read.'});
  if(reading.kind==='not_document') return set({status:'ignored', kind:reading.kind, note:'Not a travel document.'});
  await set({kind:reading.kind, reading_json:JSON.stringify(reading), status:'reading'});
  const linked=lead?await linkedTravellers(env,cid,lead):[];
  // Travellers elsewhere in the account with the same document number are candidates too.
  let others=[];
  if(reading.fields.number&&!/^X+\d{4}$/.test(reading.fields.number)){
    const {results}=await env.DB.prepare(`SELECT DISTINCT profile_id FROM pp_documents WHERE client_id=? AND number=? LIMIT 5`).bind(cid,reading.fields.number).all();
    others=(await profilesWithDocs(env,cid,(results||[]).map(r=>r.profile_id))).filter(p=>!linked.some(l=>l.id===p.id)).map(p=>({...p, linked:false}));
  }
  const match=tvMatchTraveller(reading,[...linked,...others]);
  const base={reading, leadId:lead?.Id, captureId:cap.id, mediaUrl:cap.media_url, by:'whatsapp'};
  // Never ask in chat while the bot is off for this chat (Bot Auto-Reply off, inbox off, takeover,
  // handover silence, office hours…): the document is still read and saved, or left for staff.
  const canAsk=ask&&settings.ask_in_chat&&convId&&(botReplies?await botReplies.catch(()=>false):true);
  if(!reading.quality_ok){
    if(canAsk&&await deps.sendText(env,c,cid,convId,tvResendMessage(reading)).catch(()=>false)) return set({status:'resend', note:'Asked the customer to send a clearer photo.'});
    return set({status:'pending', note:'Photo is hard to read — check it or ask for a clearer one.'});
  }
  if(match.level==='certain'){
    const r=await applyReading(env,cid,{...base, profileId:match.profile_id});
    if(r.ok) return 'applied';
    return set({status:'pending', profile_id:match.profile_id, note:r.error});
  }
  const named=!!(reading.fields.first_name||reading.fields.last_name);
  if(match.level==='none'&&named&&IDENTITY.includes(reading.kind)&&(reading.kind!=='passport'||(reading.fields.number&&reading.fields.expiry_date))){
    const r=await createFromReading(env,cid,{...base, lead});
    if(r.ok) return 'applied';
    return set({status:'pending', note:r.error});
  }
  if(match.level==='likely'&&match.profile_id&&reading.kind==='photo'&&linked.length===1){
    const r=await applyReading(env,cid,{...base, profileId:match.profile_id});
    if(r.ok) return 'applied';
  }
  // Unsure: ask the customer (one open question per chat at a time), else leave it for staff.
  if(canAsk&&linked.length){
    const open=await env.DB.prepare(`SELECT id FROM tv_captures WHERE client_id=? AND phone_key=? AND status='asked' AND asked_at>=? AND id<>? LIMIT 1`)
      .bind(cid,cap.phone_key,new Date(Date.now()-10*60e3).toISOString(),cap.id).first();
    if(!open){
      const ranked=[...match.ranked.map(id=>linked.find(l=>l.id===id)).filter(Boolean),...linked.filter(l=>!match.ranked.includes(l.id))];
      const options=tvAskOptions(ranked);
      const sent=await deps.sendButtons(env,c,cid,convId,tvAskText(reading),options.map(o=>({title:o.title, value:o.title}))).catch(()=>false);
      if(sent!==false) return set({status:'asked', ask_json:JSON.stringify(options), asked_at:now(), profile_id:match.profile_id||null, note:'Asked the customer whose it is.'});
    }
  }
  return set({status:'pending', profile_id:match.profile_id||null, note:match.profile_id?`Looks like it belongs to this traveller (${match.reason}) — please confirm.`:'Pick the traveller this belongs to.'});
}

/* ── Background job after each customer message (worker.js → ctx.waitUntil) ──
   parsed: engineParseChatwootPayload's result. Never throws. */
export async function tvAfterInbound(env,deps,c,cid,{body,parsed,wait=8000,botReplies=null}={}){
  try{
    if(!tvOn(c)||!env.DB||!parsed) return null;
    await tvEnsureSchema(env,deps);
    const settings=await loadSettings(env,cid);
    const isDoc=['image','document'].includes(parsed.mediaType)&&parsed.mediaUrl;
    const isVoice=parsed.mediaType==='voice';
    if(isDoc&&!settings.capture) return null;
    if(!isDoc&&!settings.suggest) return null;
    if(!isDoc&&!isVoice&&!TV_SUGGEST_RE.test(parsed.text||'')) return null;
    let lead=null;
    for(let i=0;i<2&&!lead?.Id;i++){ if(wait) await deps.sleep(wait); lead=await deps.leadForBody(env,cid,body).catch(()=>null); }
    if(!lead?.Id) return null;
    if(isDoc){
      const msgId=String(body?.id||body?.message?.id||parsed.mediaUrl).slice(0,200);
      const dup=await env.DB.prepare(`SELECT id FROM tv_captures WHERE client_id=? AND (msg_id=? OR media_url=?) LIMIT 1`).bind(cid,msgId,parsed.mediaUrl).first();
      if(dup) return null;
      const at=now();
      const ins=await env.DB.prepare(`INSERT OR IGNORE INTO tv_captures (client_id, lead_id, phone_key, msg_id, media_url, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(cid,num(lead.Id),ppPhoneKey(parsed.phone||lead.Phone),msgId,String(parsed.mediaUrl).slice(0,1000),at,at).run();
      if(!ins.meta?.changes) return null;
      const cap=await env.DB.prepare(`SELECT * FROM tv_captures WHERE id=?`).bind(ins.meta.last_row_id).first();
      return await processCapture(env,deps,c,cid,cap,{lead,convId:parsed.convId,settings,botReplies});
    }
    return await suggestFromChat(env,deps,c,cid,lead,{text:isVoice?'':parsed.text,settings});
  }catch(e){ console.error('[traveller-vault] after inbound', e?.message||e); return null; }
}

async function suggestFromChat(env,deps,c,cid,lead,{text='',settings}){
  const {results}=await env.DB.prepare(`SELECT role, content FROM lead_messages WHERE lead_id=? ORDER BY ts DESC LIMIT 8`).bind(num(lead.Id)).all().catch(()=>({results:[]}));
  const hist=(results||[]).reverse().filter(m=>String(m.content||'').trim());
  const latest=String(text||[...hist].reverse().find(m=>m.role==='user')?.content||'').trim();
  if(latest.length<3||!TV_SUGGEST_RE.test(latest)) return null;
  const travellers=await linkedTravellers(env,cid,lead);
  const ctx=hist.slice(-7,-1).map(m=>`${m.role==='user'?'Customer':'Agency'}: ${String(m.content).slice(0,300)}`).join('\n');
  const out=await deps.generate(env,tvSuggestPrompt(travellers,lead.Name),`${ctx?ctx+'\n':''}LATEST customer message: ${latest.slice(0,1000)}`,{cid}).catch(()=>null);
  const list=tvCleanSuggestions(tvParseJson(out),travellers);
  let made=0;
  for(const s of list){
    const dup=await env.DB.prepare(`SELECT id FROM tv_suggestions WHERE client_id=? AND lead_id=? AND IFNULL(profile_id,0)=? AND field=? AND LOWER(value)=LOWER(?) AND status IN ('pending','accepted','auto','dismissed') LIMIT 1`)
      .bind(cid,num(lead.Id),num(s.profile_id),s.field,s.value).first();
    if(dup) continue;   // already saved, waiting, or dismissed by staff — never suggested twice
    const r=await env.DB.prepare(`INSERT INTO tv_suggestions (client_id, lead_id, profile_id, field, value, relation, hint, quote, status, created_at) VALUES (?,?,?,?,?,?,?,?,'pending',?)`)
      .bind(cid,num(lead.Id),s.profile_id,s.field,s.value,s.relation,s.traveller_hint,s.quote,now()).run();
    made++;
    if(s.low_risk&&s.profile_id&&settings.auto_accept_low_risk) await decideSuggestion(env,cid,lead,{id:Number(r.meta?.last_row_id), action:'accept'},'auto');
  }
  return made;
}
async function decideSuggestion(env,cid,lead,{id,action,profile_id,relation},by){
  const s=await env.DB.prepare(`SELECT * FROM tv_suggestions WHERE id=? AND client_id=?`).bind(num(id),cid).first();
  if(!s) return {error:'Suggestion not found',status:404};
  if(s.status!=='pending') return {error:'Already handled',status:409};
  const at=now();
  if(action==='dismiss'){
    await env.DB.prepare(`UPDATE tv_suggestions SET status='dismissed', decided_by=?, decided_at=? WHERE id=?`).bind(by,at,s.id).run();
    return {ok:true};
  }
  let pid=num(profile_id)||num(s.profile_id);
  if(s.field==='new_traveller'){
    const rel=PP_RELATIONS.includes(relation)?relation:s.relation;
    const looksLikeName=!PP_RELATIONS.includes(String(s.value).toLowerCase());
    const input=tvNewProfileInput({name:looksLikeName?s.value:'', relation:rel, bookerPhone:lead?.Phone||'', leadId:num(s.lead_id)});
    if(!input.first_name) input.first_name=String(s.value).replace(/^./,ch=>ch.toUpperCase());
    const r=await saveProfile(env,cid,null,input,by);
    if(r.error) return {error:r.error,status:400};
    pid=r.id; await link(env,cid,s.lead_id,pid,rel,'chat',by);
  }else{
    const row=pid?await profileRow(env,cid,pid):null;
    if(!row) return {error:'Pick the traveller this is about.',status:400};
    const patch=tvSuggestionPatch(s,rowProfile(row));
    if(Object.keys(patch).length){ const r=await saveProfile(env,cid,row,patch,by); if(r.error) return {error:r.error,status:400}; }
    await audit(env,cid,pid,'profile_updated',`${TV_SUGGEST_FIELDS[s.field]||s.field} from chat: ${String(s.value).slice(0,80)}`,by);
    if(s.field==='relation') await env.DB.prepare(`UPDATE tv_links SET relation=? WHERE client_id=? AND lead_id=? AND profile_id=?`).bind(s.value,cid,s.lead_id,pid).run();
  }
  await env.DB.prepare(`UPDATE tv_suggestions SET status=?, profile_id=?, decided_by=?, decided_at=? WHERE id=?`).bind(by==='auto'?'auto':'accepted',pid,by,at,s.id).run();
  return {ok:true, profile_id:pid};
}

/* ── The customer's answer to "whose is it?" — called by the engine before it answers ──
   Returns 'answered' when the message was the answer (the engine then stays quiet), else null. */
export async function tvBeforeEngine(env,deps,c,cid,parsed){
  try{
    if(!tvOn(c)||!env.DB||!parsed?.text||parsed.mediaType!=='text') return null;
    const pk=ppPhoneKey(parsed.phone);
    if(pk.length<7) return null;
    const cap=await env.DB.prepare(`SELECT * FROM tv_captures WHERE client_id=? AND phone_key=? AND status='asked' AND asked_at>=? ORDER BY id DESC LIMIT 1`)
      .bind(cid,pk,new Date(Date.now()-2*3600e3).toISOString()).first().catch(()=>null);
    if(!cap) return null;
    const pick=tvMatchAnswer(parsed.text,pj(cap.ask_json,[]));
    if(!pick) return null;
    const claim=await env.DB.prepare(`UPDATE tv_captures SET status='reading', updated_at=? WHERE id=? AND status='asked'`).bind(now(),cap.id).run();
    if(!claim.meta?.changes) return null;
    await deps.recordUser(env,cap.lead_id,cid,{role:'user', content:parsed.text, ts:now(), inbox_id:parsed.inboxId||''}).catch(()=>{});
    const reading=pj(cap.reading_json,null);
    const lead=await deps.leadOf(env,cid,cap.lead_id).catch(()=>null);
    let r;
    if(pick.profile_id==='new') r=await createFromReading(env,cid,{reading,lead,captureId:cap.id,mediaUrl:cap.media_url,by:'customer'});
    else r=await applyReading(env,cid,{reading,profileId:num(pick.profile_id),leadId:cap.lead_id,captureId:cap.id,mediaUrl:cap.media_url,by:'customer'});
    if(!r.ok) await env.DB.prepare(`UPDATE tv_captures SET status='pending', profile_id=?, note=?, updated_at=? WHERE id=?`).bind(pick.profile_id==='new'?null:num(pick.profile_id),String(r.error||'').slice(0,300),now(),cap.id).run();
    const who=pick.profile_id==='new'?'':pick.title;
    const reply=r.ok?`✅ Saved${who?` to ${who}'s profile`:' as a new traveller'}. Thank you!`:'Thank you 🙏 Our team will add it to the right traveller.';
    if(parsed.convId) await deps.sendText(env,c,cid,parsed.convId,reply).catch(()=>{});
    return 'answered';
  }catch(e){ console.error('[traveller-vault] before engine', e?.message||e); return null; }
}

/* ── Routes ── */
async function readiness(env,cid,lead,settings){
  const travellers=await withDuplicates(env,cid,await linkedTravellers(env,cid,lead));
  const trip=tvTripFromLead(lead,today());
  return {travellers, trip, readiness:tvReadiness(travellers,trip,settings,lead,today())};
}
async function convOf(env,cid,lead){
  const row=await env.DB.prepare(`SELECT conv_id, last_customer_at FROM conversations WHERE lead_id=? AND client_id=?`).bind(num(lead.Id),cid).first().catch(()=>null);
  const conv=String(row?.conv_id||lead.ConversationID||'');
  const last=row?.last_customer_at||lead.LastCustomerMsgAt||'';
  return {conv, open:!!last&&Date.now()-Date.parse(last)<23.5*3600e3};
}

export async function handleTravellers(request,env,deps){
  const {json}=deps;
  const payload=await deps.requireSession(request,env);
  if(!payload) return json({error:'Invalid or expired session'},401);
  const cid=num(payload.cid), by=String(payload.email||'owner');
  const c=await deps.getClient(env,cid).catch(()=>null);
  if(!c) return json({error:'Client not found'},404);
  if(!tvOn(c)) return json({error:'Travellers are for travel agency accounts.'},403);
  await tvEnsureSchema(env,deps);
  const url=new URL(request.url), path=url.pathname, method=request.method;
  const body=['POST','PUT','PATCH','DELETE'].includes(method)?await request.json().catch(()=>({})):{};
  const settings=await loadSettings(env,cid);
  const needLead=async id=>{ const l=await deps.leadOf(env,cid,num(id)).catch(()=>null); return l?.Id?l:null; };

  if(path==='/travellers/settings'){
    if(method==='PUT'){
      const s=tvSettings({...settings,...body});
      await env.DB.prepare(`INSERT INTO tv_settings (client_id, json, updated_at) VALUES (?,?,?) ON CONFLICT(client_id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at`).bind(cid,JSON.stringify(s),now()).run();
      return json({settings:s});
    }
    return json({settings, doc_types:PP_DOC_TYPES});
  }

  if(path==='/travellers/lead'&&method==='GET'){
    const lead=await needLead(url.searchParams.get('lead_id'));
    if(!lead) return json({error:'Lead not found'},404);
    const {travellers,trip,readiness:rd}=await readiness(env,cid,lead,settings);
    const {results:caps}=await env.DB.prepare(`SELECT id, kind, status, note, profile_id, media_url, reading_json, ask_json, created_at FROM tv_captures WHERE client_id=? AND lead_id=? AND status NOT IN ('ignored','dismissed') ORDER BY id DESC LIMIT 20`).bind(cid,num(lead.Id)).all();
    const {results:sugs}=await env.DB.prepare(`SELECT id, profile_id, field, value, relation, hint, quote, status, created_at FROM tv_suggestions WHERE client_id=? AND lead_id=? AND (status='pending' OR (status='auto' AND created_at>=?)) ORDER BY id DESC LIMIT 30`)
      .bind(cid,num(lead.Id),new Date(Date.now()-7*864e5).toISOString()).all();
    const day=today();
    return json({lead:{id:lead.Id, name:lead.Name||'', phone:lead.Phone||''}, trip, readiness:rd, settings,
      travellers:travellers.map(t=>travellerView(t,day)),
      captures:(caps||[]).map(x=>{ const r=pj(x.reading_json,{}); const f=r.fields||{};
        return {id:x.id, kind:x.kind, label:tvKindLabel(x.kind), status:x.status, note:x.note, profile_id:x.profile_id, media_url:x.media_url, created_at:x.created_at,
          name:f.full_name||'', number_masked:ppMask(f.number), expiry_date:f.expiry_date||'', date_of_birth:f.date_of_birth||'', mrz_valid:!!r.mrz_valid,
          quality_issues:r.quality_issues||[], warnings:r.warnings||[]}; }),
      suggestions:(sugs||[]).map(s=>({...s, field_label:TV_SUGGEST_FIELDS[s.field]||s.field}))});
  }

  if(path==='/travellers/search'&&method==='GET'){
    const q=String(url.searchParams.get('q')||'').trim().slice(0,60);
    if(q.length<2) return json({profiles:[]});
    const d=digits(q);
    const {results}=await env.DB.prepare(`SELECT * FROM pp_profiles WHERE client_id=? AND (LOWER(name) LIKE ?${d.length>=5?' OR phone_key LIKE ?':''}) ORDER BY updated_at DESC LIMIT 20`)
      .bind(cid,`%${q.toLowerCase()}%`,...(d.length>=5?[`%${d.slice(-9)}%`]:[])).all();
    return json({profiles:(results||[]).map(r=>{ const p=rowProfile(r); return {id:p.id, name:ppFullName(p)||r.name, date_of_birth:p.date_of_birth||'', phone:p.whatsapp||p.phone||''}; })});
  }

  // 👤 Profile page → this traveller's chats (leads), and each chat's trips / quotes.
  if(path==='/travellers/profile'&&method==='GET'){
    const row=await profileRow(env,cid,url.searchParams.get('profile_id'));
    if(!row) return json({error:'Traveller not found'},404);
    const {results:ls}=await env.DB.prepare(`SELECT lead_id, relation, source, created_at FROM tv_links WHERE client_id=? AND profile_id=? ORDER BY id DESC LIMIT 50`).bind(cid,row.id).all();
    const removed=new Set((ls||[]).filter(l=>num(l.lead_id)<0).map(l=>-num(l.lead_id)));
    const links=new Map();
    for(const l of ls||[]) if(num(l.lead_id)>0) links.set(num(l.lead_id),l);
    if(num(row.lead_id)>0&&!removed.has(num(row.lead_id))&&!links.has(num(row.lead_id))) links.set(num(row.lead_id),{lead_id:num(row.lead_id),relation:'',source:'profile'});
    const ids=[...links.keys()];
    const leads=ids.length?await deps.leadsByIds(env,cid,ids).catch(()=>[]):[];
    const byId=new Map((leads||[]).map(l=>[num(l.Id),l]));
    const trips=deps.tripsForLeads&&ids.length?await deps.tripsForLeads(env,c,cid,ids).catch(()=>[]):[];
    const quotes=deps.quotesForLeads&&ids.length?await deps.quotesForLeads(env,cid,ids).catch(()=>[]):[];
    // Chats on this traveller's own number that aren't linked yet (and weren't removed): one tap to link.
    const pk=String(row.phone_key||'');
    const same=pk.length>=7&&deps.searchLeads?await deps.searchLeads(env,cid,pk).catch(()=>[]):[];
    const suggested=(same||[]).filter(l=>num(l.Id)>0&&!links.has(num(l.Id))&&!removed.has(num(l.Id))).slice(0,5)
      .map(l=>({id:num(l.Id), name:l.Name||'', phone:l.Phone||'', stage:l.Stage||''}));
    return json({suggested,
      leads:ids.filter(id=>byId.has(id)).map(id=>{ const l=byId.get(id), k=links.get(id);
        return {id, name:l.Name||'', phone:l.Phone||'', stage:l.Stage||'', relation:k.relation||'', source:k.source||'', created_at:l.CreatedAt||''}; }),
      trips:(trips||[]).map(b=>({id:b.Id, lead_id:num(b.lead_id), package_name:b.package_name||'', destination:b.destination||'', service:b.service||'',
        departure_date:b.departure_date||'', return_date:b.return_date||'', travel_month:b.travel_month||'', pax:b.pax||'', status:b.status||'quoted',
        currency:b.currency||'', sell_price:b.sell_price||'', deposit:b.deposit||''})),
      quotes:(quotes||[]).map(q=>({id:q.id, lead_id:num(q.lead_id), ref:q.quote_ref||'', status:q.status||'', currency:q.currency||'', total:q.total_amount||0, valid_until:q.valid_until||'', created_at:q.created_at||''})),
    });
  }

  // Find a chat (lead) to link a traveller to, by name or phone.
  if(path==='/travellers/leads'&&method==='GET'){
    const q=String(url.searchParams.get('q')||'').trim().slice(0,60);
    if(q.length<2||!deps.searchLeads) return json({leads:[]});
    const list=await deps.searchLeads(env,cid,q).catch(()=>[]);
    return json({leads:(list||[]).slice(0,20).map(l=>({id:num(l.Id), name:l.Name||'', phone:l.Phone||'', stage:l.Stage||''}))});
  }

  if(path==='/travellers/link'||path==='/travellers/unlink'){
    if(method!=='POST') return json({error:'Method not allowed'},405);
    const lead=await needLead(body.lead_id);
    if(!lead) return json({error:'Lead not found'},404);
    if(!await profileRow(env,cid,body.profile_id)) return json({error:'Traveller not found'},404);
    if(path==='/travellers/unlink'){
      await env.DB.prepare(`DELETE FROM tv_links WHERE client_id=? AND lead_id=? AND profile_id=?`).bind(cid,num(lead.Id),num(body.profile_id)).run();
      // A profile that joined this chat on its lead_id / phone would come straight back: remember the removal.
      await env.DB.prepare(`INSERT OR IGNORE INTO tv_links (client_id, lead_id, profile_id, relation, source, created_by, created_at) VALUES (?,?,?,'','removed',?,?)`).bind(cid,-num(lead.Id),num(body.profile_id),by,now()).run();
      return json({ok:true});
    }
    const rel=String(body.relation||'');
    await link(env,cid,lead.Id,body.profile_id,rel,'staff',by);
    if(rel) await env.DB.prepare(`UPDATE tv_links SET relation=? WHERE client_id=? AND lead_id=? AND profile_id=?`).bind(PP_RELATIONS.includes(rel)?rel:'',cid,num(lead.Id),num(body.profile_id)).run();
    return json({ok:true});
  }

  if(path==='/travellers/add'&&method==='POST'){
    const lead=await needLead(body.lead_id);
    if(!lead) return json({error:'Lead not found'},404);
    const rel=PP_RELATIONS.includes(String(body.relation||''))?String(body.relation):'';
    const input={first_name:body.first_name, last_name:body.last_name, date_of_birth:body.date_of_birth, gender:body.gender, nationality:body.nationality,
      relation:rel, whatsapp:rel==='self'?(lead.Phone||''):(body.whatsapp||''), lead_id:num(lead.Id), tags:'WhatsApp'};
    const r=await saveProfile(env,cid,null,input,by);
    if(r.error) return json({error:r.error},400);
    await link(env,cid,lead.Id,r.id,rel,'staff',by);
    return json({ok:true, profile_id:r.id});
  }

  if(path==='/travellers/capture'&&method==='POST'){
    const cap=await env.DB.prepare(`SELECT * FROM tv_captures WHERE id=? AND client_id=?`).bind(num(body.id),cid).first();
    if(!cap) return json({error:'Document not found'},404);
    if(cap.status==='applied'&&!body.profile_id&&!body.dismiss) return json({error:'Already saved'},409);
    if(body.dismiss){ await env.DB.prepare(`UPDATE tv_captures SET status='dismissed', resolved_by=?, updated_at=? WHERE id=?`).bind(by,now(),cap.id).run(); return json({ok:true}); }
    const reading=pj(cap.reading_json,null);
    if(!reading?.kind) return json({error:'This file was not read — open it and add the document by hand.'},400);
    const lead=await needLead(cap.lead_id);
    const rel=String(body.relation||'');
    // Moving a saved document to another traveller: take it off the first one.
    if(cap.status==='applied'&&cap.profile_id&&String(cap.profile_id)!==String(body.profile_id)){
      await env.DB.prepare(`DELETE FROM pp_documents WHERE client_id=? AND profile_id=? AND json_extract(data_json,'$.capture_id')=?`).bind(cid,cap.profile_id,cap.id).run();
      await audit(env,cid,cap.profile_id,'document_deleted',`${tvKindLabel(cap.kind)} moved to another traveller`,by);
    }
    const r=body.profile_id==='new'
      ?await createFromReading(env,cid,{reading,lead,relation:rel,captureId:cap.id,mediaUrl:cap.media_url,by})
      :await applyReading(env,cid,{reading,profileId:num(body.profile_id),leadId:cap.lead_id,relation:rel,captureId:cap.id,mediaUrl:cap.media_url,by});
    if(!r.ok) return json({error:r.error},400);
    return json(r);
  }

  if(path==='/travellers/scan'&&method==='POST'){
    const lead=await needLead(body.lead_id);
    if(!lead) return json({error:'Lead not found'},404);
    const {results}=await env.DB.prepare(`SELECT id, attachment FROM lead_messages WHERE lead_id=? AND role='user' AND attachment<>'{}' ORDER BY ts DESC LIMIT 30`).bind(num(lead.Id)).all().catch(()=>({results:[]}));
    const files=(results||[]).map(r=>({id:r.id, a:pj(r.attachment,{})})).filter(x=>x.a.url&&['image','document'].includes(x.a.kind)).slice(0,6);
    const {conv}=await convOf(env,cid,lead);
    const out={read:0, skipped:0, statuses:[]};
    for(const f of files){
      const seen=await env.DB.prepare(`SELECT id FROM tv_captures WHERE client_id=? AND (msg_id=? OR media_url=?) LIMIT 1`).bind(cid,`lm:${f.id}`,f.a.url).first();
      if(seen){ out.skipped++; continue; }
      const at=now();
      const ins=await env.DB.prepare(`INSERT OR IGNORE INTO tv_captures (client_id, lead_id, phone_key, msg_id, media_url, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(cid,num(lead.Id),ppPhoneKey(lead.Phone),`lm:${f.id}`,String(f.a.url).slice(0,1000),at,at).run();
      if(!ins.meta?.changes){ out.skipped++; continue; }
      const cap=await env.DB.prepare(`SELECT * FROM tv_captures WHERE id=?`).bind(ins.meta.last_row_id).first();
      // Staff asked: never message the customer from a scan.
      out.statuses.push(await processCapture(env,deps,c,cid,cap,{lead,convId:conv,settings,ask:false}));
      out.read++;
    }
    return json(out);
  }

  if(path==='/travellers/suggestion'&&method==='POST'){
    const s=await env.DB.prepare(`SELECT lead_id FROM tv_suggestions WHERE id=? AND client_id=?`).bind(num(body.id),cid).first();
    if(!s) return json({error:'Suggestion not found'},404);
    const lead=await needLead(s.lead_id);
    const r=await decideSuggestion(env,cid,lead,{id:body.id, action:body.action==='dismiss'?'dismiss':'accept', profile_id:body.profile_id, relation:body.relation},by);
    if(r.error) return json({error:r.error},r.status||400);
    return json(r);
  }

  if(path==='/travellers/counts'&&method==='GET'){
    const ids=String(url.searchParams.get('lead_ids')||'').split(',').map(Number).filter(Boolean).slice(0,300);
    if(!ids.length) return json({counts:{}});
    const {results}=await env.DB.prepare(`SELECT lead_id, COUNT(*) n FROM tv_links WHERE client_id=? AND lead_id IN (${ids.map(()=>'?').join(',')}) GROUP BY lead_id`).bind(cid,...ids).all();
    return json({counts:Object.fromEntries((results||[]).map(r=>[r.lead_id,{travellers:r.n}]))});
  }

  if(path==='/travellers/due'&&method==='GET'){
    const days=Math.min(365,Math.max(1,num(url.searchParams.get('days'))||90));
    const {results}=await env.DB.prepare(`SELECT lead_id, MAX(created_at) last FROM tv_links WHERE client_id=? AND lead_id>0 GROUP BY lead_id ORDER BY last DESC LIMIT 300`).bind(cid).all();
    const leads=await deps.leadsByIds(env,cid,(results||[]).map(r=>r.lead_id)).catch(()=>[]);
    const day=today(), until=new Date(Date.now()+days*864e5).toISOString().slice(0,10);
    const rows=[];
    for(const lead of leads||[]){
      const {trip,readiness:rd}=await readiness(env,cid,lead,settings);
      if(!rd.total||(!rd.missing_count&&!rd.issue_count)) continue;
      if(trip.depart&&trip.depart>until) continue;
      const {open}=await convOf(env,cid,lead);
      rows.push({lead_id:lead.Id, name:lead.Name||'', phone:lead.Phone||'', trip, total:rd.total, ready:rd.ready, missing_count:rd.missing_count, issue_count:rd.issue_count,
        window_open:open, travellers:rd.travellers.map(t=>({name:t.name, missing:t.missing, issues:t.issues.map(i=>i.message)}))});
    }
    rows.sort((a,b)=>String(a.trip.depart||'9999').localeCompare(String(b.trip.depart||'9999')));
    return json({today:day, days, rows});
  }

  if(path==='/travellers/chase'&&method==='POST'){
    const ids=(Array.isArray(body.lead_ids)?body.lead_ids:[]).map(Number).filter(Boolean).slice(0,100);
    if(!ids.length) return json({error:'Pick at least one booking.'},400);
    const business=c.business_name||c.client_name||'';
    const results=[];
    for(const id of ids){
      const lead=await needLead(id);
      if(!lead){ results.push({lead_id:id, status:'not_found'}); continue; }
      const {trip,readiness:rd}=await readiness(env,cid,lead,settings);
      const text=tvChaseMessage(rd,{bookerName:lead.Name,business,trip});
      if(!text){ results.push({lead_id:id, status:'nothing_missing'}); continue; }
      const {conv,open}=await convOf(env,cid,lead);
      const wa=digits(lead.Phone)?`https://wa.me/${digits(lead.Phone)}?text=${encodeURIComponent(text)}`:'';
      if(!conv||!open){ results.push({lead_id:id, status:'window_closed', text, wa_link:wa}); continue; }
      const ok=await deps.sendText(env,c,cid,conv,text).catch(()=>false);
      results.push({lead_id:id, status:ok?'sent':'failed', ...(ok?{}:{text, wa_link:wa})});
      if(ok) for(const t of rd.travellers.filter(t=>t.missing.length)) await audit(env,cid,t.profile_id,'documents_chased',t.missing.join(', '),by);
    }
    return json({results, sent:results.filter(r=>r.status==='sent').length});
  }

  return json({error:'Not found'},404);
}
