// Healthcare growth: patient memory, recall campaigns and the clinic dashboard (Healthcare →
// Dashboard / Patients / Recalls in healthcare.html). Pure calculations over appointment rows
// and journey events, so they can be unit-tested; worker.js loads the rows and sends messages.
//
// Appointment rows: {id, patient_name, patient_phone, doctor_id, doctor_name, service_id,
//   service_name, service_price, doctor_fee, currency, appointment_date, start_time, status,
//   source, created_at}.
// Journey events (healthcare_journey_log): {phone, kind, ref_id, action, at} — kind reminder |
//   noshow | followup | recall | lab_ready | rating; action sent | confirm | cancel | reschedule |
//   book | no | stop | 1–5 (rating).

export const HC_ACTIVE=['requested','confirmed'];
export const HC_ATTRIBUTION_DAYS=14;

// Phone numbers in many formats (+971 50…, 050…, 97150…) → the last 9 digits.
export function hcPhoneKey(phone){ return String(phone||'').replace(/\D/g,'').slice(-9); }

// What a visit is worth: the service price, else the doctor's consultation fee.
export function hcApptValue(a){
  const p=Number(a?.service_price)||0;
  return p>0?p:(Number(a?.doctor_fee)||0);
}

function byWhen(a, b){
  return `${a.appointment_date} ${a.start_time}`.localeCompare(`${b.appointment_date} ${b.start_time}`) || (Number(a.id)-Number(b.id));
}
function addDays(date, n){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date||''));
  if(!m) return '';
  return new Date(Date.UTC(+m[1], +m[2]-1, +m[3]+n)).toISOString().slice(0,10);
}
export function hcAddMonths(date, n){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date||''));
  if(!m) return '';
  const d=new Date(Date.UTC(+m[1], +m[2]-1+n, 1));
  const last=new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)).getUTCDate();
  d.setUTCDate(Math.min(+m[3], last));
  return d.toISOString().slice(0,10);
}
const round=(n)=>Math.round((Number(n)||0)*100)/100;

export function hcGroupByPatient(appts){
  const map=new Map();
  for(const a of appts||[]){
    const k=hcPhoneKey(a.patient_phone);
    if(!k) continue;
    if(!map.has(k)) map.set(k, []);
    map.get(k).push(a);
  }
  return map;
}

// ── Patient memory ──────────────────────────────────────────────────────────────────────────
// One patient's appointments → what the clinic knows about them.
export function hcPatientProfile(appts, today){
  const list=[...(appts||[])].sort(byWhen);
  const done=list.filter(a=>a.status==='completed');
  const latest=list[list.length-1]||{};
  const counts=new Map();
  for(const a of done) if(a.doctor_name) counts.set(a.doctor_name, (counts.get(a.doctor_name)||0)+1);
  // Usual doctor: seen most often; a tie goes to the one seen most recently.
  let usual='', best=0;
  for(const a of done) if(a.doctor_name && counts.get(a.doctor_name)>=best){ best=counts.get(a.doctor_name); usual=a.doctor_name; }
  const last=done[done.length-1]||null;
  const next=list.find(a=>HC_ACTIVE.includes(a.status) && a.appointment_date>=today)||null;
  return {
    phone:hcPhoneKey(latest.patient_phone), name:[...list].reverse().find(a=>a.patient_name)?.patient_name||'',
    raw_phone:latest.patient_phone||'',
    visits:done.length, bookings:list.length,
    no_shows:list.filter(a=>a.status==='no_show').length,
    cancelled:list.filter(a=>a.status==='cancelled').length,
    first_visit:done[0]?.appointment_date||'',
    last_visit:last?{date:last.appointment_date, doctor:last.doctor_name||'', service:last.service_name||''}:null,
    next:next?{id:next.id, date:next.appointment_date, time:next.start_time, doctor:next.doctor_name||'', service:next.service_name||'', status:next.status}:null,
    usual_doctor:usual, value:round(done.reduce((s,a)=>s+hcApptValue(a), 0)),
  };
}

// What the AI is told about a returning patient. Only facts from the clinic's own appointment
// records; no conditions, notes or anything medical.
export function hcMemoryLine(profile, {language=''}={}){
  if(!profile || (!profile.bookings && !language)) return '';
  const parts=[];
  if(profile.name) parts.push(`Name: ${profile.name}.`);
  if(profile.visits) parts.push(`Completed visits: ${profile.visits}${profile.first_visit?` (first ${profile.first_visit})`:''}.`);
  if(profile.last_visit) parts.push(`Last visit: ${profile.last_visit.date}${profile.last_visit.doctor?` with ${profile.last_visit.doctor}`:''}${profile.last_visit.service?` (${profile.last_visit.service})`:''}.`);
  if(profile.usual_doctor) parts.push(`Usual doctor: ${profile.usual_doctor}.`);
  if(profile.next) parts.push(`Upcoming appointment: ${profile.next.date} at ${profile.next.time}${profile.next.doctor?` with ${profile.next.doctor}`:''}${profile.next.service?` (${profile.next.service})`:''}, status ${profile.next.status}.`);
  if(language) parts.push(`Preferred language: ${language}.`);
  if(!parts.length) return '';
  return `\n\nKNOWN PATIENT (from the clinic's own appointment records for this WhatsApp number): ${parts.join(' ')} Use this to be helpful — welcome them back, offer the same doctor when they want to book, answer "when is my appointment?" from it. Do not recite it unprompted, and never infer anything medical from it.`;
}

// ── Recall campaigns ────────────────────────────────────────────────────────────────────────
// campaign: {id, months, service_id, doctor_id}. A patient is due when their last completed
// visit matching the campaign was `months` ago or more (but less than months + 12, so long-lost
// patients aren't messaged), they have no upcoming appointment, they haven't opted out, this
// campaign hasn't messaged them within `months`, and no recall at all reached them in 14 days.
export function hcRecallAudience({appts=[], campaign={}, today, sends=[], optouts=new Set(), limit=500}={}){
  const months=Math.max(1, Number(campaign.months)||6);
  const dueBy=hcAddMonths(today, -months), oldest=hcAddMonths(today, -(months+12));
  const recentAny=addDays(today, -14);
  const sentHere=new Map(), sentAny=new Map();
  for(const s of sends||[]){
    const k=hcPhoneKey(s.phone), at=String(s.sent_at||'').slice(0,10);
    if(!k || !at) continue;
    if(Number(s.campaign_id)===Number(campaign.id) && (!sentHere.has(k) || at>sentHere.get(k))) sentHere.set(k, at);
    if(!sentAny.has(k) || at>sentAny.get(k)) sentAny.set(k, at);
  }
  const out=[];
  for(const [k, list] of hcGroupByPatient(appts)){
    if(optouts.has(k)) continue;
    if(list.some(a=>HC_ACTIVE.includes(a.status) && a.appointment_date>=today)) continue;
    const match=list.filter(a=>a.status==='completed'
      && (!Number(campaign.service_id) || Number(a.service_id)===Number(campaign.service_id))
      && (!Number(campaign.doctor_id) || Number(a.doctor_id)===Number(campaign.doctor_id))).sort(byWhen);
    const last=match[match.length-1];
    if(!last) continue;
    // Any later completed visit (another service) still counts as "seen" for an any-service campaign.
    if(last.appointment_date>dueBy || last.appointment_date<oldest) continue;
    if(sentHere.has(k) && sentHere.get(k)>hcAddMonths(today, -months)) continue;
    if(sentAny.has(k) && sentAny.get(k)>=recentAny) continue;
    out.push({phone:k, raw_phone:last.patient_phone, name:last.patient_name||'', last_visit:last.appointment_date,
      doctor_name:last.doctor_name||'', service_name:last.service_name||''});
  }
  out.sort((a,b)=>a.last_visit.localeCompare(b.last_visit));
  return out.slice(0, limit);
}

// ── Dashboard ───────────────────────────────────────────────────────────────────────────────
// Which WhatsApp message brought each booking: a "Book now" answer (recall / follow-up /
// no-show) or a WhatsApp cancellation by the same patient up to 14 days before the
// appointment was created. Returns Map(appointmentId → 'recall'|'followup'|'noshow'|'rebook').
const ATTR_PRIORITY={recall:4, followup:3, noshow:2, rebook:1};
export function hcAttribution(appts, events, days=HC_ATTRIBUTION_DAYS){
  const byPhone=new Map();
  for(const e of events||[]){
    let src='';
    if(e.action==='book' && ['recall','followup','noshow'].includes(e.kind)) src=e.kind;
    else if(e.kind==='reminder' && e.action==='cancel') src='rebook';
    if(!src) continue;
    const k=hcPhoneKey(e.phone);
    if(!byPhone.has(k)) byPhone.set(k, []);
    byPhone.get(k).push({src, at:Date.parse(e.at), ref:Number(e.ref_id)});
  }
  const out=new Map();
  for(const a of appts||[]){
    const evs=byPhone.get(hcPhoneKey(a.patient_phone));
    if(!evs) continue;
    const created=Date.parse(a.created_at);
    if(!Number.isFinite(created)) continue;
    let best='';
    for(const e of evs){
      if(e.src==='rebook' && e.ref===Number(a.id)) continue; // the cancelled appointment itself
      if(e.at<=created && created-e.at<=days*86400000 && (!best || ATTR_PRIORITY[e.src]>ATTR_PRIORITY[best])) best=e.src;
    }
    if(best) out.set(a.id, best);
  }
  return out;
}

function summarize({appts, events, from, to, attribution, allAppts}){
  const inP=appts.filter(a=>a.appointment_date>=from && a.appointment_date<=to);
  const done=inP.filter(a=>a.status==='completed');
  const val=(list)=>round(list.reduce((s,a)=>s+hcApptValue(a), 0));
  const wa=inP.filter(a=>a.source==='whatsapp');
  const ev=(events||[]).filter(e=>{ const d=String(e.at||'').slice(0,10); return d>=from && d<=to; });
  const count=(kind, action)=>ev.filter(e=>e.kind===kind && (!action || e.action===action)).length;
  const confirmedIds=new Set((events||[]).filter(e=>e.kind==='reminder' && e.action==='confirm').map(e=>Number(e.ref_id)));
  const kept=done.filter(a=>confirmedIds.has(Number(a.id)));
  const bySrc=(src)=>inP.filter(a=>attribution.get(a.id)===src);
  const doneBySrc=(src)=>done.filter(a=>attribution.get(a.id)===src);
  // Earned through WhatsApp: completed visits booked on WhatsApp or brought back by a recall,
  // follow-up, no-show or reschedule message — each visit counted once.
  const viaWa=done.filter(a=>a.source==='whatsapp' || attribution.has(a.id));
  const closed=inP.filter(a=>['completed','no_show'].includes(a.status));
  const ratings=ev.filter(e=>e.kind==='rating' && /^[1-5]$/.test(String(e.action))).map(e=>Number(e.action));
  // New patients: their first ever completed visit falls in the period.
  const firstVisit=new Map();
  for(const a of allAppts) if(a.status==='completed'){
    const k=hcPhoneKey(a.patient_phone);
    if(!firstVisit.has(k) || a.appointment_date<firstVisit.get(k)) firstVisit.set(k, a.appointment_date);
  }
  const seen=new Set(done.map(a=>hcPhoneKey(a.patient_phone)));
  let fresh=0; for(const k of seen) if(firstVisit.get(k)>=from) fresh++;
  return {
    bookings:{total:inP.length, whatsapp:wa.length, completed:done.length, no_show:inP.filter(a=>a.status==='no_show').length,
      cancelled:inP.filter(a=>a.status==='cancelled').length, upcoming:inP.filter(a=>HC_ACTIVE.includes(a.status)).length,
      no_show_rate:closed.length?round(100*inP.filter(a=>a.status==='no_show').length/closed.length):0},
    revenue:{completed:val(done), whatsapp:val(viaWa), average_visit:done.length?round(val(done)/done.length):0},
    bot:{
      reminders_sent:count('reminder','sent'), confirmed:count('reminder','confirm'), kept:kept.length, kept_value:val(kept),
      cancelled_early:count('reminder','cancel'), reschedule_requests:count('reminder','reschedule'),
      rebooked:bySrc('rebook').length, rebooked_value:val(doneBySrc('rebook')),
      noshow_sent:count('noshow','sent'), noshow_rebooked:bySrc('noshow').length, noshow_value:val(doneBySrc('noshow')),
      followup_sent:count('followup','sent'), followup_booked:bySrc('followup').length, followup_value:val(doneBySrc('followup')),
      recall_sent:count('recall','sent'), recall_booked:bySrc('recall').length, recall_value:val(doneBySrc('recall')),
      reports_sent:count('lab_ready','sent'),
    },
    ratings:{count:ratings.length, average:ratings.length?round(ratings.reduce((s,n)=>s+n,0)/ratings.length):0, low:ratings.filter(n=>n<=3).length},
    // Review routing: rating requests sent, 4–5 stars sent on to Google, and how many opened the link.
    reviews:{asked:count('rating_ask','sent'), rated:ratings.length, high:ratings.filter(n=>n>=4).length,
      link_sent:count('review','link'), clicks:count('review','click')},
    patients:{seen:seen.size, new:fresh, returning:seen.size-fresh},
  };
}

// The clinic dashboard for [from, to] (YYYY-MM-DD, by appointment date) with the same-length
// period before it for comparison.
export function hcDashboard({appts=[], events=[], from, to}={}){
  const attribution=hcAttribution(appts, events);
  const days=Math.max(1, Math.round((Date.parse(to)-Date.parse(from))/86400000)+1);
  // A whole calendar month compares with the month before; any other range with the same
  // number of days just before it.
  const wholeMonth=/-01$/.test(from) && from.slice(0,7)===to.slice(0,7) && addDays(to, 1).endsWith('-01');
  const prevTo=addDays(from, -1), prevFrom=wholeMonth?`${prevTo.slice(0,7)}-01`:addDays(from, -days);
  const cur=summarize({appts, events, from, to, attribution, allAppts:appts});
  const prev=summarize({appts, events, from:prevFrom, to:prevTo, attribution, allAppts:appts});
  const inP=appts.filter(a=>a.appointment_date>=from && a.appointment_date<=to);
  const daily=[];
  for(let d=from, i=0; d<=to && i<400; d=addDays(d,1), i++){
    const list=inP.filter(a=>a.appointment_date===d);
    daily.push({date:d, bookings:list.length, completed:list.filter(a=>a.status==='completed').length,
      value:round(list.filter(a=>a.status==='completed').reduce((s,a)=>s+hcApptValue(a),0))});
  }
  const top=(key)=>{
    const m=new Map();
    for(const a of inP.filter(a=>a.status==='completed')){
      const name=a[key]||'—';
      const r=m.get(name)||{name, visits:0, value:0};
      r.visits++; r.value=round(r.value+hcApptValue(a));
      m.set(name, r);
    }
    return [...m.values()].sort((a,b)=>b.value-a.value||b.visits-a.visits).slice(0,5);
  };
  const currency=(appts.find(a=>String(a.currency||'').trim())||{}).currency||'AED';
  return {period:{from, to, days}, previous_period:{from:prevFrom, to:prevTo}, currency,
    ...cur, previous:{bookings:prev.bookings, revenue:prev.revenue, ratings:prev.ratings, reviews:prev.reviews},
    daily, top_services:top('service_name'), top_doctors:top('doctor_name')};
}

// ── Owner's weekly WhatsApp digest ───────────────────────────────────────────────────────────
// Last week, Monday to Sunday, for the clinic's local date `today`.
export function hcLastWeek(today){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(today||''));
  if(!m) return null;
  const t=new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
  const sinceMonday=(t.getUTCDay()+6)%7;
  const thisMonday=addDays(today, -sinceMonday);
  return {from:addDays(thisMonday, -7), to:addDays(thisMonday, -1), this_monday:thisMonday};
}
const fmtMoney=(n, cur)=>`${cur} ${Math.round(Number(n)||0).toLocaleString('en-US')}`;
function pctChange(cur, prev){
  if(!prev) return '';
  const p=Math.round(100*(cur-prev)/prev);
  return p===0?' (same as the week before)':` (${p>0?'▲':'▼'} ${Math.abs(p)}% vs the week before)`;
}
function shortDate(d){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d||''));
  if(!m) return String(d||'');
  return `${+m[3]} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2]-1]}`;
}
// The digest as lines (sent as one message; a template gets them joined on one line).
// d: hcDashboard() for last week. extra: {clinic, handovers:{total, open_now, avg_claim_minutes}}.
export function hcDigestLines(d, {clinic='', handovers={}}={}){
  const cur=d.currency||'AED', b=d.bookings||{}, rv=d.revenue||{}, bot=d.bot||{}, r=d.ratings||{}, rw=d.reviews||{}, pv=d.previous||{};
  const lines=[`📊 ${clinic?clinic+' — ':''}last week (${shortDate(d.period?.from)} – ${shortDate(d.period?.to)})`];
  lines.push(`💰 Earned through WhatsApp: ${fmtMoney(rv.whatsapp, cur)}${pctChange(rv.whatsapp||0, pv.revenue?.whatsapp||0)}`);
  lines.push(`✅ Completed visits: ${b.completed||0} · ${fmtMoney(rv.completed, cur)}`);
  lines.push(`📅 Bookings: ${b.total||0} (${b.whatsapp||0} on WhatsApp) · no-shows: ${b.no_show||0} (${Math.round(b.no_show_rate||0)}%)`);
  if(bot.kept) lines.push(`⏰ Kept by reminders: ${bot.kept} visit${bot.kept===1?'':'s'} · ${fmtMoney(bot.kept_value, cur)}`);
  const back=[['recall', bot.recall_booked], ['follow-up', bot.followup_booked], ['no-show message', bot.noshow_rebooked], ['after a cancellation', bot.rebooked]].filter(x=>x[1]);
  if(back.length) lines.push(`🔁 Brought back: ${back.reduce((s,x)=>s+x[1],0)} booking${back.reduce((s,x)=>s+x[1],0)===1?'':'s'} (${back.map(x=>`${x[1]} ${x[0]}`).join(', ')})`);
  if(r.count){
    const g=rw.link_sent?` · ${rw.link_sent} sent to Google, ${rw.clicks||0} opened the link`:'';
    lines.push(`⭐ Rating ${r.average} from ${r.count} patient${r.count===1?'':'s'}${g}${r.low?` · ${r.low} low (team to follow up)`:''}`);
  }
  else if(rw.asked) lines.push(`⭐ ${rw.asked} rating request${rw.asked===1?'':'s'} sent, no replies yet`);
  if(handovers.total || handovers.open_now){
    const avg=handovers.avg_claim_minutes==null?'':` · avg ${handovers.avg_claim_minutes} min to pick up`;
    lines.push(`🙋 Handovers to staff: ${handovers.total||0}${avg}${handovers.open_now?` · ${handovers.open_now} still open`:''}`);
  }
  if(d.top_services?.length) lines.push(`🏆 Top service: ${d.top_services[0].name} (${d.top_services[0].visits} visit${d.top_services[0].visits===1?'':'s'})`);
  return lines;
}
