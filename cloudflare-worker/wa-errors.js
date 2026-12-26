// ── WhatsApp send errors, explained ──────────────────────────────────────────────────────────────
// One place that turns what Meta's Cloud API or Chatwoot answered for a failed send into what a
// salesperson can act on: a short title, the fix, an action the Chats page offers as a button, and
// the full original text (never cut short) for support.
//
// `kind` says whose problem it is, and with it whether another route can still deliver:
//   connection — this number's link from Leadvyne to Meta is broken (wrong phone number id, token
//                expired or revoked, permission removed, number not registered). Another route
//                (Chatwoot, which may hold a working connection) is worth trying.
//   temporary  — Meta or the network had a moment; retrying (or another route) can work.
//   customer   — about this customer (24-hour window, not on WhatsApp): every route fails the same.
//   rate       — too many messages; wait.
//   media      — this file can't be sent as it is.
//   account    — the WhatsApp Business Account itself is restricted / unpaid: fix in Meta.
//   template   — the template is missing, paused or its parameters don't match.
//   chatwoot   — Chatwoot's side (conversation gone, token, outage).
//   unknown    — anything else.
// `fallback` is true only where sending the same message through another route could deliver it
// without the customer getting it twice (a clear refusal, never a timeout).

const CONNECTION_FIX='Open Settings → Channels and press “Re-detect credentials” (or reconnect the number). Leadvyne also re-checks it every few minutes.';

// Meta code → explanation. Subcode-specific entries are keyed "code/subcode".
const META={
  '100/33':{kind:'connection', title:'WhatsApp number disconnected from Leadvyne',
    fix:'Meta no longer recognises this number\'s ID for Leadvyne\'s access — it was probably reconnected in Meta Business or through another app. '+CONNECTION_FIX, action:'reconnect'},
  190:{kind:'connection', title:'WhatsApp access token expired', fix:'The token Leadvyne uses for this number has expired or was revoked. '+CONNECTION_FIX, action:'reconnect'},
  10:{kind:'connection', title:'WhatsApp permission missing', fix:'Leadvyne\'s access lost a WhatsApp permission. Reconnect the number in Settings → Channels and allow all permissions.', action:'reconnect'},
  200:{kind:'connection', title:'WhatsApp permission missing', fix:'Leadvyne\'s access lost a WhatsApp permission. Reconnect the number in Settings → Channels and allow all permissions.', action:'reconnect'},
  133010:{kind:'connection', title:'Number not registered with WhatsApp Cloud API', fix:'This number is not registered for the Cloud API (it may have moved to another provider). Reconnect it in Settings → Channels.', action:'reconnect'},
  131047:{kind:'customer', title:'24-hour window closed', fix:'The customer last wrote more than 24 hours ago. Send an approved template instead.', action:'template'},
  131026:{kind:'customer', title:'Number can\'t receive this message', fix:'The number is not on WhatsApp, or is on an old WhatsApp version / hasn\'t accepted the latest terms. Check the number or call the customer.', action:'check_number'},
  131030:{kind:'customer', title:'Number not in the test list', fix:'This WhatsApp number is still a test number and can only message numbers added in Meta. Add the customer there, or switch to the live number.', action:'meta'},
  131021:{kind:'customer', title:'Can\'t message your own number', fix:'The customer number is the same as the sending number.', action:''},
  131049:{kind:'customer', title:'Meta held this message back', fix:'Meta limits how many marketing messages one person receives. Try again later, or wait for the customer to write.', action:'wait'},
  131056:{kind:'rate', title:'Too many messages to this customer', fix:'Wait a minute before sending again.', action:'wait'},
  130429:{kind:'rate', title:'Sending too fast', fix:'Meta\'s rate limit was hit. Wait a moment and retry.', action:'wait'},
  80007:{kind:'rate', title:'Sending too fast', fix:'Meta\'s rate limit was hit. Wait a moment and retry.', action:'wait'},
  4:{kind:'rate', title:'Sending too fast', fix:'Meta\'s rate limit was hit. Wait a moment and retry.', action:'wait'},
  131048:{kind:'rate', title:'Spam limit reached', fix:'Too many recent messages were blocked or reported. Slow down and send only to customers who wrote to you.', action:'wait'},
  131051:{kind:'media', title:'Message type not supported', fix:'WhatsApp can\'t deliver this kind of message. Send it as a file or as text.', action:''},
  131052:{kind:'media', title:'File could not be downloaded', fix:'WhatsApp could not fetch the file. Send it again, or as a smaller file.', action:'retry'},
  131053:{kind:'media', title:'File could not be uploaded', fix:'The file type or size is not accepted by WhatsApp (voice notes must be OGG/Opus, MP3, AAC or M4A; images under 5 MB).', action:''},
  368:{kind:'account', title:'WhatsApp account restricted', fix:'Meta has temporarily blocked this account for policy reasons. Check Meta Business Suite → Account quality.', action:'meta'},
  131031:{kind:'account', title:'WhatsApp account locked', fix:'Meta locked this business account. Check Meta Business Suite → Account quality.', action:'meta'},
  131042:{kind:'account', title:'WhatsApp payment problem', fix:'Meta could not charge the business account. Add or fix the payment method in Meta Business Suite → Billing.', action:'meta'},
  131045:{kind:'connection', title:'Number certificate problem', fix:'This number\'s registration is incomplete. Reconnect it in Settings → Channels.', action:'reconnect'},
  132000:{kind:'template', title:'Template details don\'t match', fix:'The number of filled-in values doesn\'t match the template. Pick the template again.', action:'template'},
  132001:{kind:'template', title:'Template not found', fix:'The template doesn\'t exist in this language (or isn\'t approved yet). Pick another template.', action:'template'},
  132005:{kind:'template', title:'Template text too long', fix:'A filled-in value makes the template too long. Shorten it.', action:'template'},
  132007:{kind:'template', title:'Template breaks a WhatsApp rule', fix:'Meta rejected the template\'s content. Pick another template.', action:'template'},
  132015:{kind:'template', title:'Template paused', fix:'Meta paused this template for low quality. Pick another template.', action:'template'},
  132016:{kind:'template', title:'Template disabled', fix:'Meta disabled this template. Pick another template.', action:'template'},
  131000:{kind:'temporary', title:'WhatsApp had a problem', fix:'Something went wrong on Meta\'s side. Retry in a moment.', action:'retry'},
  131016:{kind:'temporary', title:'WhatsApp is overloaded', fix:'Meta\'s service is busy. Retry in a moment.', action:'retry'},
  1:{kind:'temporary', title:'WhatsApp had a problem', fix:'Something went wrong on Meta\'s side. Retry in a moment.', action:'retry'},
  2:{kind:'temporary', title:'WhatsApp is unavailable', fix:'Meta\'s service is temporarily down. Retry in a moment.', action:'retry'},
};
// Kinds where a different route (Chatwoot ↔ direct) may still deliver.
const FALLBACK_KINDS=new Set(['connection', 'temporary']);

const s=v=>String(v??'').trim();

// A Graph error object (`{message, code, error_subcode, error_user_title, error_user_msg,
// fbtrace_id, error_data}`), a Graph response body (`{error:{…}}`), a status-webhook error
// (`{code, title, message, error_data:{details}}`), an Error carrying `.detail`, or a plain string
// such as "WhatsApp: Unsupported post request… (#100)" / "Chatwoot HTTP 404 — …" / "HTTP 404".
export function waParseError(src, {httpStatus=0}={}){
  if(src&&typeof src==='object'&&src.detail&&typeof src.detail==='object'&&'kind' in src.detail) return src.detail;
  if(src instanceof Error) src=src.message;
  const out={code:0, subcode:0, message:'', user_title:'', user_msg:'', trace:'', details:'', http_status:Number(httpStatus)||0, source:''};
  if(src&&typeof src==='object'){
    const e=src.error&&typeof src.error==='object'?src.error:src;
    out.code=Number(e.code)||0;
    out.subcode=Number(e.error_subcode)||0;
    out.message=s(e.message||e.title||(typeof src.error==='string'?src.error:''));
    out.user_title=s(e.error_user_title);
    out.user_msg=s(e.error_user_msg);
    out.trace=s(e.fbtrace_id);
    out.details=s(e.error_data?.details||(typeof e.error_data==='string'?e.error_data:''));
    out.source=out.code||out.trace?'meta':'';
    return out;
  }
  const t=s(src);
  out.message=t;
  const code=t.match(/\(#(\d+)(?:\/(\d+))?\)/)||t.match(/\bcode[\s:=]+(\d+)/i);
  if(code){ out.code=Number(code[1])||0; if(code[2]) out.subcode=Number(code[2])||0; }
  if(!out.subcode&&/does not exist, cannot be loaded due to missing permissions/i.test(t)) out.subcode=33;
  if(/Unsupported (post|get) request\. Object with ID/i.test(t)&&(!out.code||out.code===100)){ out.code=100; out.subcode=out.subcode||33; }
  const http=t.match(/\bHTTP (\d{3})\b/);
  if(http&&!out.http_status) out.http_status=Number(http[1]);
  out.source=/^Chatwoot\b/i.test(t)?'chatwoot':/^WhatsApp\b/i.test(t)||out.code?'meta':'';
  return out;
}

// → {kind, title, fix, action, fallback, code, subcode, http_status, trace, raw, source}
export function waExplain(src, opts={}){
  const p=waParseError(src, opts);
  if(p&&'kind' in p&&'raw' in p) return p;
  const raw=[p.user_title&&p.user_msg?`${p.user_title}: ${p.user_msg}`:'', p.message, p.details&&p.details!==p.message?p.details:'',
    p.code?`(code ${p.code}${p.subcode?`/${p.subcode}`:''})`:'', p.http_status&&!/HTTP \d{3}/.test(p.message)?`HTTP ${p.http_status}`:'', p.trace?`fbtrace_id ${p.trace}`:'']
    .filter(Boolean).join(' · ');
  const base={code:p.code, subcode:p.subcode, http_status:p.http_status, trace:p.trace, raw:raw||'No reason was given', source:p.source};
  const pick=e=>({...base, kind:e.kind, title:e.title, fix:e.fix, action:e.action||'', fallback:FALLBACK_KINDS.has(e.kind)});
  const t=`${p.message} ${p.details} ${p.user_msg}`;
  // A "window closed" refusal while the customer had written within 24 hours (wa-window-guard.js):
  // the conversation was out of date, not the customer — a template is not what's needed.
  if(/^Stale window:/.test(p.message)) return pick({kind:'chatwoot', title:'Sent to an out-of-date conversation',
    fix:'The customer wrote within the last 24 hours, so WhatsApp\'s window is open — but the reply went to an older Chatwoot conversation that still counted it as closed. Tap Retry: it goes to the customer\'s current conversation.', action:'retry'});
  // Meta codes first (the subcode-specific entry wins).
  if(p.code&&META[`${p.code}/${p.subcode}`]) return pick(META[`${p.code}/${p.subcode}`]);
  if(p.code===100&&/does not exist|missing permissions|Unsupported (post|get) request/i.test(t)) return pick(META['100/33']);
  if(p.code>=200&&p.code<300) return pick(META[200]);
  if(p.code&&META[p.code]) return pick(META[p.code]);
  if(p.code===100) return pick({kind:'unknown', title:'WhatsApp rejected the message', fix:'Meta said a value in the message is invalid. See the details below.', action:''});
  // No answer from Meta: the message may have gone through, so it is not sent again another way.
  if(/^WhatsApp did not answer in time/.test(p.message)) return {...pick({kind:'temporary', title:'WhatsApp did not answer', fix:'WhatsApp took too long to answer, so the message may or may not have arrived. Check with the customer, or retry.', action:'retry'}), fallback:false};
  // Text-only clues (older paths that kept just the message).
  if(/24.?hour|re-?engagement|customer service window/i.test(t)) return pick(META[131047]);
  if(/not.*on whatsapp|undeliverable|incapable/i.test(t)) return pick(META[131026]);
  if(/rate.?limit|too many/i.test(t)) return pick(META[130429]);
  if(/access token|session has expired|token.*(expired|invalid)/i.test(t)) return pick(META[190]);
  if(/credentials are not set|phone \/ token not configured|connection was not found|WhatsApp phone .*not configured/i.test(t))
    return pick({kind:'connection', title:'WhatsApp is not connected for this number', fix:'Leadvyne has no working access to this number. '+CONNECTION_FIX, action:'reconnect'});
  if(p.source==='chatwoot'||/^Chatwoot/i.test(p.message)){
    const st=p.http_status;
    if(st===401||st===403) return pick({kind:'chatwoot', title:'Chatwoot refused Leadvyne', fix:'The Chatwoot API token is wrong, or its user is not a member of this inbox. Reconnect Chatwoot in Settings → Channels.', action:'reconnect'});
    if(st===404||st===422) return pick({kind:'chatwoot', title:'Chatwoot conversation no longer exists', fix:'This chat\'s Chatwoot conversation was deleted, merged or replaced after a reconnect. Ask the customer to send a message, or send a template.', action:'template'});
    return {...pick({kind:'temporary', title:'Chatwoot is not answering', fix:'Chatwoot is down or slow. Retry in a moment.', action:'retry'}), fallback:/did not answer in time/i.test(t)?false:true};
  }
  if(/Failed to fetch|NetworkError|network timeout|Load failed/i.test(t)) return {...pick({kind:'temporary', title:'No internet connection', fix:'Your device lost its connection. It will send when you tap Retry.', action:'retry'}), fallback:false};
  if(p.http_status>=500) return pick({kind:'temporary', title:'Server problem', fix:'The server had a problem sending this. Retry in a moment.', action:'retry'});
  if(p.http_status===404) return pick({kind:'chatwoot', title:'Chat conversation not found', fix:'This chat\'s conversation no longer exists where Leadvyne tried to send. Ask the customer to send a message, or send a template.', action:'template'});
  return pick({kind:'unknown', title:'Not sent', fix:'See the details below. Retry, or send a template if the customer hasn\'t written in 24 hours.', action:'retry'});
}

// A thrown error for a failed WhatsApp send: the message reads as before ("WhatsApp: … (#code)"),
// `.detail` carries the explanation for the Chats page and `.status` the HTTP status to answer with.
export function waSendError(graphBody, {httpStatus=0, fallbackText='WhatsApp did not accept the message', status=502}={}){
  const e=graphBody?.error;
  const msg=e?.message?`WhatsApp: ${e.message}${e.code?` (#${e.code}${e.error_subcode?`/${e.error_subcode}`:''})`:''}`:fallbackText;
  return Object.assign(new Error(msg), {status, detail:waExplain(e?graphBody:fallbackText, {httpStatus})});
}

// What an API error response carries alongside `error`.
export function waErrorJson(err){
  const detail=err?.detail&&typeof err.detail==='object'?err.detail:waExplain(err);
  return {error:String(err?.message||err||detail.title), detail};
}

// A message WhatsApp accepted and then reported as not delivered (the red ⚠ on a bubble): the
// reason from the delivery receipt as one line waExplain can read. The receipt comes either from
// Meta's status webhook (`statuses[].errors[0]` = {code, title, message, error_data:{details}})
// or from Chatwoot (`content_attributes.external_error`, e.g. "131047: Re-engagement message").
// '' when the receipt gave no reason.
export function waStatusErrorText(src){
  if(!src) return '';
  if(typeof src==='object'){
    const code=Number(src.code)||0, title=s(src.title||src.message), det=s(src.error_data?.details);
    const t=[title, det&&det!==title?det:''].filter(Boolean).join(' — ');
    if(!t&&!code) return '';
    return `${t||'WhatsApp did not deliver the message'}${code?` (#${code})`:''}`.slice(0, 600);
  }
  const t=s(src);
  const m=t.match(/^\(?#?(\d{1,7})\)?\s*[:\-–]\s*([\s\S]*)$/);
  return (m?`${s(m[2])||'WhatsApp did not deliver the message'} (#${m[1]})`:t).slice(0, 600);
}
