/* ── 🧠 Travel Intelligence ↔ every other travel module ─────────────────────────────────────────────
   One customer, seen across the agency: Trips and Trip Accounts, the trip file's services, Umrah & Visa
   Ops, visa applications, Travel Packages Pro, Live Agency flight bookings and 👤 Travellers. It says
   what each booked customer needs now ("care"), and with which message.
     • Only SELECTs: no module is ever changed from here. Modules that are off, or have no tables, are skipped.
     • Customers are matched by the lead saved on the record, else by the last 9 digits of the mobile.
     • A Packages Pro booking that also has a Trips row is one record, not two.
     • A reminder a module already sends by itself is marked `auto` and never offered as a message, so
       the customer does not get it twice. ── */
import { uoOn, uoConfig, uoPaymentSummary } from './umrah-ops.js';
import { plusPayRule } from './umrah-plus.js';
import { upOn, upWaConfig } from './umrah-pro.js';
import { tppOn, tppConfig } from './packages-pro.js';
import { tfTripSummary } from './travel-accounts.js';
import { xiAddDays, xiDays, xiMoney, xiShort } from './travel-intel.js';

const J=(s,d)=>{ try{ return s?JSON.parse(s)??d:d; }catch(e){ return d; } };
const day=v=>/^\d{4}-\d{2}-\d{2}/.test(String(v||''))?String(v).slice(0,10):'';
const clip=(v,n)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const yes=v=>/^(yes|true|1)$/i.test(String(v||'').trim());
export const xcPhone=p=>{ const d=String(p||'').replace(/\D/g,''); return d.length>=7?d.slice(-9):''; };
const phoneSql=col=>`substr(replace(replace(replace(replace(replace(COALESCE(${col},''),' ',''),'+',''),'-',''),'(',''),')',''),-9)`;
// A module that was never opened has no tables: that reads as "nothing there". Other errors are real.
const rows=async(env,sql,...b)=>{ try{ return (await env.DB.prepare(sql).bind(...b).all()).results||[]; }catch(e){ if(/no such (table|column)/i.test(e.message)) return []; throw e; } };
const inChunks=async(ids,fn)=>{ const out=[]; for(let i=0;i<ids.length;i+=80){ const p=ids.slice(i,i+80); out.push(...await fn(p.map(()=>'?').join(','),p)); } return out; };
const by=(list,k)=>{ const m=new Map(); for(const r of list){ const x=Number(r[k]); if(!m.has(x)) m.set(x,[]); m.get(x).push(r); } return m; };

// The same rule as the menus: a teammate limited to some modules sees travel records only with "agency".
export function xcMaySee(c, email, module='agency'){
  const e=String(email||'').trim().toLowerCase(); if(!e||e===String(c?.authentik_email||'').trim().toLowerCase()) return true;
  const p=J(c?.team_permissions,{})||{}, k=Object.keys(p).find(x=>x.trim().toLowerCase()===e), mods=k?p[k]?.modules:null;
  return !Array.isArray(mods)||mods.includes(module);
}

export const XC_MODULES={trip:'Trips',umrah:'Umrah & Visa Ops',visa:'Visa application',package:'Travel Packages Pro',flight:'Live flights'};
const LIVE=/^(?:advance_paid|confirmed|completed)$/;

/* Bookings of one customer ({phone, lead_id}: all of them) or of the whole account ({}: travelling in the
   next 60 days or back in the last 10). `trips` are the Trips rows Travel Intelligence already keeps. */
export async function xcRecords(env, c, trips, {phone='', lead_id=0, today}){
  const cid=Number(c.Id), pk=xcPhone(phone), lead=Number(lead_id)||0, one=!!(pk||lead), lo=xiAddDays(today,-10), hi=xiAddDays(today,60), out=[];
  if(!yes(c.ta_enabled)&&String(c.industry||'')!=='travel') return out;
  const cur=String(c.deal_currency||'').toUpperCase();
  const mine=r=>!one||(lead&&Number(r.lead_id)===lead)||(pk&&xcPhone(r.phone)===pk);
  const near=r=>one||(r.depart&&r.depart<=hi&&(r.ret||r.depart)>=lo);
  const issue=(r,key,level,text,x={})=>r.issues.push({key,level,text,say:false,...x});
  const own=new Set(); // Trips rows shown by their Packages Pro booking

  /* 📦 Travel Packages Pro */
  if(tppOn(c)){
    const cfg=tppConfig(c), F=cfg.features||{};
    const list=(await rows(env,`SELECT * FROM tpp_bookings WHERE client_id=? AND status<>'cancelled' AND ${one?`(lead_id=? OR ${phoneSql('phone')}=?)`:'depart_date BETWEEN ? AND ?'} ORDER BY id DESC LIMIT ${one?20:500}`,cid,...(one?[String(lead||'-'),pk||'-']:[xiAddDays(today,-60),hi])))
      .map(b=>({...J(b.data_json,{}),...b})).filter(b=>one||near({depart:day(b.depart_date),ret:day(b.return_date)}));
    const plan=by(await inChunks(list.map(b=>b.id),(q,p)=>rows(env,`SELECT * FROM tpp_instalments WHERE client_id=? AND booking_id IN (${q}) ORDER BY seq`,cid,...p)),'booking_id');
    for(const b of list){
      if(b.trip_id) own.add(String(b.trip_id));
      const r={m:'package',id:b.id,ref:b.ref,title:b.package_name||'Package',name:b.name,phone:b.phone,lead_id:Number(b.lead_id)||0,depart:day(b.depart_date),ret:day(b.return_date),status:b.status,pax:b.pax,currency:String(b.currency||cfg.currency||cur).toUpperCase(),
        due:Math.max(0,Math.round((b.total-b.collected)*100)/100),open:{page:'tvpkgpro'},issues:[],auto:{balance:!!b.wa_consent&&(F.instalments||(F.allotment&&cfg.balance_reminder_days>0&&b.collected>0)),depart:false,back:!!b.wa_consent&&!!F.reviews}};
      const late=(plan.get(b.id)||[]).find(i=>i.due_on<today&&i.paid_amount<i.amount-0.005);
      if(late&&r.due>0.5) issue(r,'balance','error',`${late.label||'Instalment'} ${xiMoney(late.amount-late.paid_amount,r.currency)} was due ${xiShort(late.due_on)}`,{say:true,amount:late.amount-late.paid_amount});
      out.push(r);
    }
  }

  /* 🧳 Trips, 💼 Trip Accounts and the trip file */
  const tl=trips.filter(t=>LIVE.test(t.status)&&mine(t)&&near(t)&&!own.has(String(t.id))), ids=tl.map(t=>Number(t.id)).filter(Boolean);
  const pull=table=>inChunks(ids,(q,p)=>rows(env,`SELECT * FROM ${table} WHERE client_id=? AND trip_id IN (${q})`,cid,...p));
  const lines=by(await pull('tf_lines'),'trip_id'), money=by(await pull('tf_money'),'trip_id'), files=by(await pull('tp_services'),'trip_id');
  for(const t of tl){
    const n=Number(t.id), r={m:'trip',id:n,ref:`#${n}`,title:t.label||'Trip',name:t.name,phone:t.phone,lead_id:t.lead_id,depart:t.depart,ret:t.ret,status:t.status,pax:t.pax,currency:t.currency||cur,due:Math.max(0,t.price-t.paid),open:{page:'tvtrips',kind:'trip',id:n},issues:[],auto:{}};
    // The books know better than the quote on the trip, once something is recorded there.
    const s=lines.has(n)?tfTripSummary({trip_id:n,status:t.status,pax:t.pax},lines.get(n),money.get(n)||[]):null;
    if(s?.recorded){ if(s.fc_currency){ r.due=Math.max(0,s.fc_balance); r.currency=s.fc_currency; } else{ r.due=Math.max(0,s.balance); r.currency=cur; } }
    const sv=(files.get(n)||[]).filter(x=>x.status==='active'&&x.confirm_status!=='cancelled'), wait=sv.filter(x=>x.confirm_status!=='confirmed');
    if(sv.length) r.services=`${sv.length-wait.length} of ${sv.length} services confirmed`;
    if(wait.length&&t.depart>=today&&xiDays(today,t.depart)<=14) issue(r,'confirm',xiDays(today,t.depart)<=4?'error':'warn',`Not confirmed with the supplier: ${wait.slice(0,3).map(x=>clip(x.title||x.type,40)).join(', ')}${wait.length>3?` and ${wait.length-3} more`:''}`);
    out.push(r);
  }

  /* 🕌 Umrah & Visa Ops */
  if(uoOn(c)){
    const cfg=uoConfig(c), wa=upOn(c)?upWaConfig(J((await rows(env,`SELECT wa_json FROM uo_pro WHERE client_id=?`,cid))[0]?.wa_json,{})):null, ph=phoneSql(`json_extract(b.data_json,'$.main_phone')`);
    const sent=(k,b)=>!!(wa?.enabled&&wa.events[k]?.on&&b.wa_consent);
    const list=(await rows(env,`SELECT b.*, d.package AS d_package, d.depart_date, d.return_date FROM uo_bookings b JOIN uo_departures d ON d.id=b.departure_id WHERE b.client_id=? AND b.status IN ('confirmed','hold') AND d.status<>'cancelled' AND ${one?`${ph}=?`:'d.depart_date BETWEEN ? AND ?'} ORDER BY b.id DESC LIMIT ${one?20:500}`,cid,...(one?[pk||'-']:[xiAddDays(today,-60),hi])))
      .map(b=>({...J(b.data_json,{}),...b})).filter(b=>one||near({depart:day(b.depart_date),ret:day(b.return_date)}));
    const bid=list.map(b=>b.id), pull=(sql)=>inChunks(bid,(q,p)=>rows(env,sql.replace('??',q),cid,...p));
    const pays=by(await pull(`SELECT * FROM uo_payments WHERE client_id=? AND target_type='booking' AND target_id IN (??)`),'target_id');
    const pax=by(await pull(`SELECT booking_id,full_name,passport_no FROM uo_passengers WHERE client_id=? AND status='active' AND booking_id IN (??)`),'booking_id');
    const vis=by(await pull(`SELECT booking_id,visa_status,delivery_status,full_name FROM uo_visas WHERE client_id=? AND booking_id IN (??)`),'booking_id');
    for(const b of list){
      const pay=uoPaymentSummary(b.total,pays.get(b.id)||[]), r={m:'umrah',id:b.id,ref:b.ref,title:b.d_package?`Umrah · ${b.d_package}`:'Umrah',name:b.main_name,phone:b.main_phone,lead_id:0,depart:day(b.depart_date),ret:day(b.return_date),status:b.status,pax:b.pax,currency:cfg.currency,due:pay.balance,
        open:{page:'tvumrahops',kind:'booking',id:b.id},issues:[],auto:{balance:sent('balance_reminder',b)||sent('deposit_reminder',b),depart:sent('departure_reminder',b),back:sent('feedback_request',b),visa:sent('visa_received',b)}};
      const rule=plusPayRule(b,pay,{depart_date:r.depart},cfg.plus,new Date(today+'T12:00:00Z').toISOString());
      if(r.depart>=today&&/overdue/.test(rule.status)) issue(r,'balance','error',rule.status==='deposit_overdue'?`Deposit ${xiMoney(rule.deposit-pay.net,r.currency)} is overdue`:`Full payment was due ${xiShort(rule.full_due)}: ${xiMoney(pay.balance,r.currency)}`,{say:true,amount:rule.status==='deposit_overdue'?rule.deposit-pay.net:pay.balance});
      if(r.depart>=today){
        const d=xiDays(today,r.depart), no=(pax.get(b.id)||[]).filter(p=>!String(p.passport_no||'').trim()), vs=(vis.get(b.id)||[]).filter(v=>v.visa_status!=='cancelled');
        if(no.length&&d<=45) issue(r,'passport',d<=14?'error':'warn',`Passport details missing: ${no.slice(0,3).map(p=>clip(p.full_name,30)||'traveller').join(', ')}${no.length>3?` and ${no.length-3} more`:''}`,{say:true});
        const wait=vs.filter(v=>['pending','submitted','awaiting'].includes(v.visa_status)); if(wait.length&&d<=21) issue(r,'visa_wait',d<=7?'error':'warn',`${wait.length} visa${wait.length>1?'s':''} not received yet`);
        if(vs.some(v=>v.visa_status==='received'&&v.delivery_status!=='sent')) issue(r,'visa_ready','warn','Visa received but not sent to the customer',{say:true});
      }
      out.push(r);
    }
    // Visa-only customers (no Umrah booking).
    for(const v of (await rows(env,`SELECT * FROM uo_visas WHERE client_id=? AND booking_id IS NULL AND visa_status<>'cancelled' AND ${one?`${phoneSql(`json_extract(data_json,'$.phone')`)}=?`:`visa_status IN ('received','rejected') AND delivery_status<>'sent' AND updated_at>=?`} ORDER BY id DESC LIMIT ${one?20:200}`,cid,one?(pk||'-'):lo)).map(v=>({...J(v.data_json,{}),...v}))){
      const r={m:'visa',id:v.id,ref:v.ref,title:v.visa_type?`${v.visa_type} visa`:'Visa',name:v.full_name,phone:v.phone,lead_id:0,depart:'',ret:'',status:v.visa_status,currency:cfg.currency,due:0,open:{page:'tvumrahops',kind:'visa',id:v.id,ref:v.ref},issues:[],auto:{visa:sent('visa_received',v)}};
      if(v.visa_status==='received'&&v.delivery_status!=='sent') issue(r,'visa_ready','warn','Visa received but not sent to the customer',{say:true});
      if(v.visa_status==='rejected'&&String(v.updated_at)>=lo) issue(r,'visa_no','error','Visa was refused: call the customer');
      out.push(r);
    }
  }

  /* ✈️ Live Agency flight bookings */
  for(const b of await rows(env,`SELECT b.*, q.customer_name, q.customer_phone FROM live_travel_bookings b LEFT JOIN live_travel_quotes q ON q.id=b.quote_id AND q.client_id=b.client_id WHERE b.client_id=? AND b.status NOT IN ('cancelled','failed','expired') AND ${one?`(b.lead_id=? OR ${phoneSql('q.customer_phone')}=?)`:`b.hold_expires_at>=?`} ORDER BY b.id DESC LIMIT ${one?20:200}`,cid,...(one?[String(lead||'-'),pk||'-']:[today]))){
    const r={m:'flight',id:b.id,ref:b.pnr||b.booking_ref,title:'Flight booking',name:b.customer_name||'',phone:b.customer_phone||'',lead_id:Number(b.lead_id)||0,depart:'',ret:'',status:b.status,currency:String(b.currency||cur).toUpperCase(),due:Math.max(0,Number(b.balance_due)||0),open:{page:'tvlive'},issues:[],auto:{}};
    const left=b.status==='on_hold'&&b.hold_expires_at?(Date.parse(b.hold_expires_at)-Date.now())/36e5:-1;
    if(left>0&&left<=48) issue(r,'hold',left<=12?'error':'warn',`Seat hold ends in ${Math.max(1,Math.floor(left))} h`,{say:true});
    out.push(r);
  }

  /* The same moments for every booking */
  for(const r of out){
    if(!r.depart||r.status==='hold') continue;
    const d=xiDays(today,r.depart), back=r.ret?xiDays(r.ret,today):-1;
    if(r.due>0.5&&d>=0&&d<=21&&!r.issues.some(i=>i.key==='balance')) issue(r,'balance',d<=7?'error':'warn',`Balance ${xiMoney(r.due,r.currency)} still to pay`,{say:true,amount:r.due});
    if(d>=0&&d<=3) issue(r,'depart','info',d===0?'Travels today':d===1?'Travels tomorrow':`Travels in ${d} days`,{say:true});
    if(d<0&&r.ret>=today) r.now=true;
    if(back>=1&&back<=7) issue(r,'back','info',back===1?'Came back yesterday':`Came back ${back} days ago`,{say:true});
  }
  for(const r of out) for(const i of r.issues) if(r.auto[i.key.startsWith('visa')?'visa':i.key]){ i.say=false; i.auto=true; }
  return out.sort((a,b)=>(a.depart||'9')<(b.depart||'9')?-1:1);
}

/* 👤 The customer in Travellers: what makes the service personal (staff only). */
export async function xcProfiles(env, c, {phone='', lead_id=0}){
  const pk=xcPhone(phone); if(!pk&&!lead_id) return [];
  const list=await rows(env,`SELECT id,name,family_group,data_json FROM pp_profiles WHERE client_id=? AND (lead_id=? OR (?<>'' AND substr(phone_key,-9)=?)) ORDER BY (lead_id=?) DESC, id LIMIT 6`,Number(c.Id),Number(lead_id)||-1,pk,pk,Number(lead_id)||-1);
  return list.map(p=>{ const d=J(p.data_json,{}); return {id:p.id,name:p.name,likes:[d.meal&&`Meal: ${clip(d.meal,60)}`,d.seat&&`Seat: ${clip(d.seat,40)}`,d.room&&`Room: ${clip(d.room,60)}`,d.frequent_flyer&&'Has a frequent flyer number'].filter(Boolean),open:{page:'profiles',kind:'profile',id:p.id}}; });
}

/* What else we sell that fits this trip: visas and document attestation for the country, our cars. */
export function xcExtras(extras, f, {visa=true}={}){
  const fit=(extras||[]).filter(x=>x.kind==='car'||(f.iso&&x.iso===f.iso&&(x.kind!=='visa'||visa))), out=[], n={};
  for(const x of fit.sort((a,b)=>(a.price||1e12)-(b.price||1e12))){ n[x.kind]=(n[x.kind]||0)+1; if(n[x.kind]<=(x.kind==='car'?1:2)) out.push(x); }
  const o={visa:0,attest:1,car:2}; return out.sort((a,b)=>o[a.kind]-o[b.kind]);
}

const first=n=>{ const w=String(n||'').trim().split(/\s+/)[0]||''; return /^[\p{L}\p{M}'.-]{2,}$/u.test(w)?w:'there'; };
export const XC_CARE={balance:'Balance to pay',hold:'Seat hold ending',passport:'Passport details',visa_ready:'Visa is ready',depart:'Before travel',back:'Welcome back'};
export function xcMessage(f, r, i){
  const hi=`Hi ${first(f.name||r.name)}, `, trip=r.m==='flight'?'your flight':`your ${r.title} trip`, when=r.depart?` on ${xiShort(r.depart)}`:'', ref=r.ref&&r.m!=='trip'?` (${r.ref})`:'';
  switch(i.key){
    case 'balance': return `${hi}a small reminder for ${trip}${when}${ref}: ${xiMoney(i.amount,r.currency)} is still to pay. Shall I send you the payment details?`;
    case 'hold': return `${hi}we are holding the seats for ${trip}${ref}, and the hold ends soon. Would you like me to confirm them?`;
    case 'passport': return `${hi}we are preparing ${trip}${when}${ref}. We still need passport copies for some travellers. Could you send clear photos here?`;
    case 'visa_ready': return `${hi}good news, your visa${ref} is ready. I am sending you the copy. Please check the name and passport number and tell me if anything is wrong.`;
    case 'depart': return `${hi}${trip} is almost here${when?`: you travel${when}`:''}. Please keep your passport and tickets ready. Is there anything you still need from us?`;
    default: return `${hi}welcome back! We hope ${trip} went well. How was it? Tell us if anything could have been better.`;
  }
}
