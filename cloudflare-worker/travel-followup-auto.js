/* ── Travel 📌 Status Board: 📨 automatic follow-up messages ───────────────────────────────────────
   An admin turns it on from the Status Board (📨 Auto messages), saved on the clients row as
   travel_followup_auto (JSON, see fuaConfig). Every morning, for each enquiry at one of the chosen
   stages (default Quote sent / Follow up pending / Not reachable):
     • no customer message for `after_days` days since the stage was set (or since our last
       follow-up) → one WhatsApp follow-up: the message as a chat reply while WhatsApp's 24-hour
       window is open, else the approved template. Counted on the lead (TravelAutoFuCount,
       TravelAutoFuLastAt);
     • the customer wrote after our follow-up → the enquiry moves to the active stage (reply_stage,
       or the usual next step: Quote sent → Negotiating, Not reachable → First call done, Follow up
       pending → Follow up done) and the count starts again. With move_on_reply (on unless turned
       off) a reply moves Not reachable / Quote sent / Follow up pending on even before any auto
       message went out. The same check also runs the moment a
       customer message comes in (fuaOnCustomerMessage), so the board doesn't wait for the morning;
     • `max_followups` sent and still no reply `after_days` later → Lost, reason "No response"
       (unless lost_after is off).
   A follow-up dated in the future (staff planned a call) waits for that day. A status a person
   changes by hand starts the count again. Won / lost leads are never messaged.
   Pure logic + injected deps, unit-tested without a network:
     deps.listLeads(clientId, statuses) → leads with Id, Name, Phone, Destination, Stage, TravelStatus,
         TravelStatusAt, TravelStatusBy, TravelStatusLog, TravelFollowUpAt, LastCustomerMsgAt,
         TravelAutoFuCount, TravelAutoFuLastAt (the chosen stages, plus any lead with a count)
     deps.send(c, lead, {text, template, lang, session}) → {ok, via} | throws
     deps.patch(rows)  → PATCH the Leads table (array)
     deps.broadcast(clientId, payload)                                                          ── */

export const FUA_BY='auto';
export const FUA_FIELDS=['TravelAutoFuCount','TravelAutoFuLastAt'];
export const FUA_DEFAULT={enabled:false, after_days:2, max_followups:3, statuses:['quote_sent','follow_up_pending','not_reachable'],
  message:'Hi {name}, just checking in on your {destination} trip enquiry. Would you like us to go ahead, or change anything in the plan?',
  template:'', template_lang:'en', reply_stage:'auto', lost_after:true, move_on_reply:true};
// A customer reply moves an enquiry on from these stages even before any auto message went out.
export const FUA_MOVE_FROM=['not_reachable','quote_sent','follow_up_pending'];
// The usual active stage once the customer answers.
export const FUA_REPLY_NEXT={new:'first_call', first_call:'follow_up_done', not_reachable:'first_call', quote_sent:'negotiating',
  follow_up_pending:'follow_up_done', follow_up_done:'negotiating', negotiating:'negotiating', docs_pending:'docs_pending', payment_pending:'payment_pending'};
const CLOSED=new Set(['booking_closed','ticket_issued','travelled','booking_not_done','cancelled','lost']);
const LOG_MAX=200;
const DAY=864e5;

export function fuaConfig(c){
  let v={}; try{ const raw=c?.travel_followup_auto; v=typeof raw==='string'?JSON.parse(raw||'{}'):(raw||{}); }catch(e){ v={}; }
  if(!v||typeof v!=='object'||Array.isArray(v)) v={};
  const n=(x,lo,hi,d)=>{ const k=Math.round(Number(x)); return Number.isFinite(k)&&k>=lo&&k<=hi?k:d; };
  const statuses=(Array.isArray(v.statuses)?v.statuses:FUA_DEFAULT.statuses).map(String).filter(k=>/^[a-z0-9_]{1,48}$/.test(k)&&!CLOSED.has(k));
  return {
    enabled:v.enabled===true||v.enabled==='Yes',
    after_days:n(v.after_days,1,30,FUA_DEFAULT.after_days),
    max_followups:n(v.max_followups,1,10,FUA_DEFAULT.max_followups),
    statuses,
    message:String(v.message??FUA_DEFAULT.message).slice(0,1000),
    template:String(v.template||'').trim().slice(0,120),
    template_lang:String(v.template_lang||'en').trim().slice(0,10)||'en',
    reply_stage:/^[a-z0-9_]{1,48}$/.test(String(v.reply_stage||''))?String(v.reply_stage):'auto',
    lost_after:v.lost_after!==false&&!isKmc(c),
    move_on_reply:v.move_on_reply!==false&&!isKmc(c),
  };
}
// KMC's own rules (kmc-crm.js) move the stage when a customer replies or stays silent: here the
// messages are only sent and counted.
const isKmc=c=>String(c?.custom_dashboard||'').trim().toLowerCase()==='kmc';
export function fuaOn(c){
  return String(c?.industry||'')==='travel' && fuaConfig(c).enabled;
}
const ms=v=>{ const t=Date.parse(v||''); return Number.isFinite(t)?t:0; };
const won=l=>l?.Stage==='won'||l?.Stage==='converted';
function parseLog(raw){ try{ const v=typeof raw==='string'?JSON.parse(raw||'[]'):raw; return Array.isArray(v)?v:[]; }catch(e){ return []; } }
function firstName(l){ const n=String(l?.Name||'').trim(); return /\p{L}/u.test(n)?n.split(/\s+/)[0]:'there'; }

export function fuaText(cfg, lead, c){
  const dest=String(lead?.Destination||'').trim();
  return String(cfg.message||'')
    .replace(/\{name\}/gi, firstName(lead))
    .replace(/\{destination\}/gi, dest||'trip')
    .replace(/\{business\}/gi, String(c?.client_name||'us'))
    .replace(/\byour trip trip\b/gi, 'your trip').trim();
}
export function fuaReplyStage(cfg, status){
  if(cfg.reply_stage&&cfg.reply_stage!=='auto') return cfg.reply_stage;
  return FUA_REPLY_NEXT[status]||'follow_up_done';
}

// The count and last follow-up that still apply: a status a person set after our last follow-up
// starts the count again.
export function fuaState(lead){
  let count=Math.max(0, Math.round(Number(lead?.TravelAutoFuCount)||0));
  let last=ms(lead?.TravelAutoFuLastAt);
  if(count&&String(lead?.TravelStatusBy||'')!==FUA_BY&&ms(lead?.TravelStatusAt)>last+60e3){ count=0; last=0; }
  if(!last) count=0;
  return {count, last};
}

/* What to do with one lead now: {kind:'none'|'reply'|'send'|'lost', ...}. */
export function fuaDecide(lead, cfg, nowMs){
  const status=String(lead?.TravelStatus||'');
  if(won(lead)||lead?.Stage==='lost'||CLOSED.has(status)) return {kind:'none'};
  const {count, last}=fuaState(lead);
  const lastIn=ms(lead?.LastCustomerMsgAt);
  if(count>0&&lastIn>last){
    const to=fuaReplyStage(cfg, status);
    return to&&to!==status?{kind:'reply', to}:{kind:'reset'};
  }
  // The customer wrote after the stage was set (no auto message yet): the enquiry moves on too.
  if(!count&&cfg.move_on_reply&&FUA_MOVE_FROM.includes(status)&&lastIn>ms(lead?.TravelStatusAt)+60e3&&ms(lead?.TravelStatusAt)){
    const to=fuaReplyStage(cfg, status);
    if(to&&to!==status) return {kind:'reply', to};
  }
  if(!cfg.statuses.includes(status)||String(lead?.OptOut||'')==='Yes') return {kind:'none'};
  // A follow-up dated in the future waits for its day.
  if(status==='follow_up_pending'){
    const d=String(lead?.TravelFollowUpAt||'').slice(0,10);
    if(d&&d>new Date(nowMs).toISOString().slice(0,10)) return {kind:'none'};
  }
  const since=count>0?last:Math.max(ms(lead?.TravelStatusAt), lastIn);
  if(!since||nowMs-since<cfg.after_days*DAY) return {kind:'none'};
  if(count>=cfg.max_followups) return cfg.lost_after?{kind:'lost'}:{kind:'none'};
  return {kind:'send', n:count+1, session:lastIn>0&&nowMs-lastIn<23.5*36e5};
}

function statusPatch(lead, to, now, extra={}, note=''){
  const at=now.toISOString();
  const entry={at, by:FUA_BY, from:String(lead.TravelStatus||''), to, note};
  if(extra.TravelLostReason) entry.reason=extra.TravelLostReason;
  return {Id:Number(lead.Id), TravelStatus:to, TravelStatusAt:at, TravelStatusBy:FUA_BY, ...extra,
    TravelStatusLog:JSON.stringify([entry, ...parseLog(lead.TravelStatusLog)].slice(0,LOG_MAX))};
}
export function fuaReplyPatch(lead, to, now=new Date()){
  return statusPatch(lead, to, now, {TravelAutoFuCount:0, TravelAutoFuLastAt:''}, Number(lead?.TravelAutoFuCount)>0?'Customer replied to a follow-up':'Customer replied');
}
export function fuaLostPatch(lead, cfg, now=new Date()){
  return statusPatch(lead, 'lost', now, {TravelLostReason:'No response', TravelAutoFuCount:0, TravelAutoFuLastAt:'', Stage:'lost'},
    `No reply after ${cfg.max_followups} follow-up${cfg.max_followups===1?'':'s'}`);
}

export async function fuaProcessClient(c, deps, now=new Date()){
  const out={sent:0, replied:0, lost:0, failed:0};
  if(!fuaOn(c)) return out;
  const cfg=fuaConfig(c);
  if(!cfg.statuses.length||(!cfg.message.trim()&&!cfg.template)) return out;
  const nowMs=now.getTime();
  const leads=await deps.listLeads(c.Id, cfg.statuses)||[];
  const patches=[];
  for(const lead of leads){
    const d=fuaDecide(lead, cfg, nowMs);
    if(d.kind==='reply'&&isKmc(c)) patches.push({Id:Number(lead.Id), TravelAutoFuCount:0, TravelAutoFuLastAt:''});
    else if(d.kind==='reply'){ patches.push(fuaReplyPatch(lead, d.to, now)); out.replied++; }
    else if(d.kind==='reset') patches.push({Id:Number(lead.Id), TravelAutoFuCount:0, TravelAutoFuLastAt:''});
    else if(d.kind==='lost'){ patches.push(fuaLostPatch(lead, cfg, now)); out.lost++; }
    else if(d.kind==='send'){
      // Inside the 24-hour window: the message itself; outside it WhatsApp needs a template.
      const text=fuaText(cfg, lead, c);
      if(!d.session&&!cfg.template) continue;
      if(d.session&&!text&&!cfg.template) continue;
      try{
        const r=await deps.send(c, lead, {text, template:cfg.template, lang:cfg.template_lang, session:d.session&&!!text, n:d.n});
        if(!r?.ok){ out.failed++; continue; }
        patches.push({Id:Number(lead.Id), TravelAutoFuCount:d.n, TravelAutoFuLastAt:now.toISOString()});
        out.sent++;
      }catch(e){ out.failed++; }
    }
  }
  for(let i=0;i<patches.length;i+=50) await deps.patch(patches.slice(i,i+50));
  const ids=patches.filter(p=>p.TravelStatus).map(p=>p.Id);
  if(ids.length){ try{ await deps.broadcast(c.Id, {type:'lead_updated', lead_ids:ids.slice(0,100), fields:['TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog','TravelLostReason','Stage'], by:FUA_BY, at:now.toISOString()}); }catch(e){} }
  return out;
}

// A customer message just came in: an enquiry we were following up moves on at once.
export async function fuaOnCustomerMessage(c, lead, deps, now=new Date()){
  if(!fuaOn(c)||!lead?.Id) return null;
  const {count}=fuaState(lead);
  const cfg=fuaConfig(c);
  if(!count&&!(cfg.move_on_reply&&FUA_MOVE_FROM.includes(String(lead.TravelStatus||'')))) return null;
  const d=fuaDecide({...lead, LastCustomerMsgAt:now.toISOString()}, cfg, now.getTime());
  if(d.kind!=='reply'&&d.kind!=='reset') return null;
  const patch=d.kind==='reply'&&!isKmc(c)?fuaReplyPatch(lead, d.to, now):{Id:Number(lead.Id), TravelAutoFuCount:0, TravelAutoFuLastAt:''};
  await deps.patch([patch]);
  if(patch.TravelStatus){ try{ await deps.broadcast(c.Id, {type:'lead_updated', lead_ids:[Number(lead.Id)], fields:['TravelStatus','TravelStatusAt','TravelStatusBy','TravelStatusLog'], by:FUA_BY, at:now.toISOString()}); }catch(e){} }
  return patch;
}
