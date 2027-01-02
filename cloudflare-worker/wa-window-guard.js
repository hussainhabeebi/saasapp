// ── "24-hour window closed" — but the customer just wrote ────────────────────────────────────────
// WhatsApp lets a business send free text for 24 hours after the customer's last message to that
// number. Chatwoot keeps its own copy of that rule per *conversation*: when a reply is posted to an
// older conversation (the lead still points at one that was resolved, merged, or replaced when the
// customer's new message opened a fresh one — or the message came in through Leadvyne-direct, which
// Chatwoot never saw), Chatwoot refuses it with "Message not sent because the WhatsApp 24-hour
// customer service window is closed…" even though the customer wrote a minute ago.
//
// That refusal is not true for the customer, so it must not be shown as "the customer last wrote
// more than 24 hours ago", and the reply doesn't need a template: this guard notices it from the
// failed receipt and sends the same text once more — to the customer's current Chatwoot
// conversation, else straight to WhatsApp's Cloud API from the number they wrote to. Chatwoot never
// handed the first attempt to WhatsApp, so the customer can't get it twice. When neither route
// works the bubble says what really happened, with Retry.

export const WINDOW_MS=24*3600*1000;
// Text WhatsApp / Chatwoot use for a closed customer-service window.
const WINDOW_RE=/131047|re-?engagement|24.?hour|customer service window|service window is closed/i;
const FILE_KINDS=new Set(['image','video','audio','voice','document','file']);
export const STALE_WINDOW_PREFIX='Stale window:';

export function waIsWindowRefusal(text){
  const t=String(text||'');
  return !!t&&!t.startsWith(STALE_WINDOW_PREFIX)&&WINDOW_RE.test(t);
}

// Was the window open when the reply at `sentAt` went out? Open = the customer wrote within the
// 24 hours before it. → {open, last_in_at, inbox} (`last_in_at` '' when the customer never wrote).
export async function waWindowOpenAt(env, leadId, sentAt){
  const none={open:false, last_in_at:'', inbox:''};
  if(!env?.DB||!Number(leadId)) return none;
  const at=Date.parse(sentAt||'')||Date.now();
  const r=await env.DB.prepare(`SELECT ts, json_extract(meta,'$.inbox') AS inbox FROM lead_messages
    WHERE lead_id=? AND role='user' AND kind NOT IN ('note','event') AND ts<=? ORDER BY ts DESC, id DESC LIMIT 1`)
    .bind(Number(leadId), new Date(at+60e3).toISOString()).first().catch(()=>null);
  const last=Date.parse(r?.ts||'');
  if(!last) return none;
  return {open:at-last<WINDOW_MS, last_in_at:String(r.ts), inbox:String(r.inbox||'')};
}

// One automatic resend per failed message, ever — and never of the resend itself.
async function claim(env, clientId, cwId){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS wa_window_retries (client_id INTEGER NOT NULL, cw_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (client_id, cw_id))`).run();
  const r=await env.DB.prepare('INSERT OR IGNORE INTO wa_window_retries (client_id, cw_id, at) VALUES (?,?,?)')
    .bind(Number(clientId), Number(cwId), new Date().toISOString()).run();
  return !!r?.meta?.changes;
}

// Conversations Chatwoot refused as "24h closed" while the customer's window was open. For a day no
// reply is posted there again (worker.js chatOpenRoute): it would be accepted, then fail the same way.
const staleSql=`CREATE TABLE IF NOT EXISTS wa_stale_convs (client_id INTEGER NOT NULL, conv_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (client_id, conv_id))`;
export async function waMarkStaleConv(env, clientId, convId){
  if(!env?.DB||!convId) return;
  try{
    await env.DB.prepare(staleSql).run();
    await env.DB.prepare('INSERT INTO wa_stale_convs (client_id, conv_id, at) VALUES (?1,?2,?3) ON CONFLICT(client_id, conv_id) DO UPDATE SET at=?3').bind(Number(clientId), String(convId), Date.now()).run();
  }catch(e){}
}
export async function waConvIsStale(env, clientId, convId){
  const r=await env?.DB?.prepare('SELECT 1 AS x FROM wa_stale_convs WHERE client_id=? AND conv_id=? AND at>?').bind(Number(clientId), String(convId), Date.now()-WINDOW_MS).first().catch(()=>null);
  return !!r;
}

export function staleWindowText(lastInAt, original){
  const mins=Math.max(1, Math.round((Date.now()-Date.parse(lastInAt))/60e3));
  const ago=mins<90?`${mins} min`:`${Math.round(mins/60)} h`;
  return `${STALE_WINDOW_PREFIX} the customer wrote ${ago} ago, so WhatsApp's 24-hour window is open — the reply went to an out-of-date Chatwoot conversation that still counted it as closed, and resending it automatically did not work. Original error: ${String(original||'').slice(0, 300)}`.slice(0, 600);
}

// After a failed receipt for an outgoing message (Chatwoot id `cwId`, posted to `convId`).
// deps: {loadLead(env, clientId, leadId), currentConv(c, lead, deadConvId), postText(c, convId, text)
//        → Response, metaSend(env, c, clientId, inboxId, phone, message) → {ok, wamid},
//        directConv(env, c, clientId, leadId, deadConvId, inbox) → conv id | '',
//        loadFile(attachment) → File | null, postFile(c, convId, file, caption) → Response,
//        metaSendFile(env, c, clientId, inboxId, phone, file, {caption, voice}) → {ok, wamid},
//        isInstagram(phone), saveConv(env, leadId, convId), broadcast(env, clientId, evt)}
// → null (not a false window refusal — leave the ⚠ as it is) | {stale:true, resent, via, lead_id}
export async function waWindowGuard(env, deps, c, {cwId, convId, error}){
  cwId=Number(cwId)||0;
  if(!cwId||!env?.DB||!c?.Id||!waIsWindowRefusal(error)) return null;
  const clientId=Number(c.Id);
  const find=async()=>(await env.DB.prepare(`SELECT id, lead_id, content, kind, ts, attachment FROM lead_messages WHERE client_id=? AND cw_id=? AND role='assistant' LIMIT 5`)
    .bind(clientId, cwId).all().catch(()=>null))?.results||[];
  let rows=await find();
  // Chatwoot can refuse a message before the send that made it has written its row.
  if(!rows.length&&deps.wait){ await deps.wait(3000); rows=await find(); }
  const row=rows[0];
  if(!row) return null;
  const win=await waWindowOpenAt(env, row.lead_id, row.ts);
  if(!win.open) return null; // the window really was closed: the template advice is right
  await waMarkStaleConv(env, clientId, convId);
  if(!await claim(env, clientId, cwId).catch(()=>false)) return {stale:true, resent:false, via:'', lead_id:Number(row.lead_id)};
  const leadId=Number(row.lead_id), text=String(row.content||'');
  const done=async(set, vals, out)=>{
    await env.DB.prepare(`UPDATE lead_messages SET ${set} WHERE id=?`).bind(...vals, row.id).run().catch(()=>{});
    await env.DB.prepare('UPDATE conversations SET last_message_status=? WHERE lead_id=? AND last_message_id=?')
      .bind(out.resent?'sent':'failed', leadId, row.id).run().catch(()=>{});
    try{ if(deps.broadcast) await deps.broadcast(env, clientId, {type:'conv', lead_ids:[leadId], dir:''}); }catch(e){}
    return {stale:true, lead_id:leadId, ...out};
  };
  // Text, or one photo / video / voice note / file (fetched back from where Chats shows it).
  let att={}; try{ att=JSON.parse(row.attachment||'{}')||{}; }catch(e){}
  const isFile=FILE_KINDS.has(String(att.kind||''))&&!!att.url&&rows.length===1;
  const file=isFile&&deps.loadFile?await deps.loadFile(att).catch(()=>null):null;
  const lead=file||(row.kind==='text'&&text)?await deps.loadLead(env, clientId, leadId).catch(()=>null):null;
  if(lead){
    const inbox=win.inbox||String(lead.InboxId||'');
    // 1. Their direct conversation when the number is on Leadvyne direct, else their current
    //    Chatwoot conversation, on the number they wrote to.
    //    Not known because the database is overloaded (null): straight to WhatsApp (2).
    const direct=deps.directConv?await deps.directConv(env, c, clientId, leadId, convId, inbox).catch(()=>null):'';
    const conv=direct===null?0:direct||await deps.currentConv(c, {...lead, InboxId:inbox}, convId).catch(()=>0);
    if(conv){
      const r=await (file?deps.postFile(c, conv, file, text):deps.postText(c, conv, text)).catch(()=>null);
      if(r?.ok){
        const d=await r.json().catch(()=>({}));
        const newId=Number(d?.id)||0;
        if(newId) await claim(env, clientId, newId).catch(()=>{});
        await deps.saveConv(env, leadId, String(conv)).catch(()=>{});
        console.warn('[wa-window-guard] lead', leadId, 'reply refused as "24h closed" in conversation', convId, '— customer wrote', win.last_in_at, '; resent to', conv);
        if(file&&newId){
          // Its webhook may have filed the new copy already: one photo, one bubble.
          await env.DB.prepare(`DELETE FROM lead_messages WHERE lead_id=? AND id<>? AND json_extract(attachment,'$.cw_id')=?`).bind(leadId, row.id, newId).run().catch(()=>{});
          await env.DB.prepare(`UPDATE lead_messages SET attachment=json_set(attachment,'$.cw_id',?) WHERE id=?`).bind(newId, row.id).run().catch(()=>{});
        }
        return done('cw_id=?, status=?, error=?', [newId||-cwId, 'sent', ''], {resent:true, via:'chatwoot', conv_id:String(conv)});
      }
      // No answer in time: it may still arrive, so it is not sent a second time another way.
      if(r?.status===504) return done('error=?', [staleWindowText(win.last_in_at, error)], {resent:false, via:''});
    }
    // 2. Straight to WhatsApp from the number the customer wrote to.
    if(lead.Phone&&!deps.isInstagram(lead.Phone)&&inbox){
      const sent=await (file?deps.metaSendFile(env, c, clientId, inbox, lead.Phone, file, {caption:text, voice:att.kind==='voice'})
        :deps.metaSend(env, c, clientId, inbox, lead.Phone, {type:'text', text:{body:text}})).catch(()=>null);
      if(sent?.ok){
        console.warn('[wa-window-guard] lead', leadId, 'reply refused as "24h closed" by Chatwoot — customer wrote', win.last_in_at, '; sent directly via WhatsApp');
        // -cwId: later receipts/polls for the refused Chatwoot copy no longer match this row.
        return done('cw_id=?, status=?, error=?', [-cwId, 'sent', ''], {resent:true, via:'whatsapp'});
      }
    }
  }
  return done('error=?', [staleWindowText(win.last_in_at, error)], {resent:false, via:''});
}
