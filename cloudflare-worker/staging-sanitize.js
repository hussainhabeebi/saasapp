// STAGING ONLY — makes a copy of a client's settings safe to put on staging.
// Used by tools/staging-copy-client.mjs (on your computer, before anything is sent) and again by
// the staging Worker when it receives the copy (staging-admin.js), so a copy is cleaned twice.
// Production never loads this file.
//
// What it does, at any depth (also inside settings stored as JSON text, e.g. flow_json):
//   removed  secrets: tokens, keys, passwords, webhook addresses, payment / bank / tax details
//   cleared  links to real outside accounts: WhatsApp number ids, Chatwoot inbox / account ids,
//            Meta pages, ad accounts, Google sheets, shop connections…, so staging can never act
//            as the client's real WhatsApp number or inbox
//   faked    phone numbers → a stable made-up number (+91 555…, not a real Indian mobile)
// Kept: names, labels, stages, message templates, module switches, the owner's and team's
// sign-in emails (so they can sign in to staging), and everything else that is plain settings.

const KEEP=new Set(['Id', 'ClientId', 'client_id', 'authentik_email', 'team_emails', 'team_roles', 'client_name', 'CreatedAt', 'UpdatedAt']);
const SECRET_KEY=/(token|secret|passw|passcode|pass_?key|api_?key|apikey|private|signing|webhook|hook_?url|credential|auth_?code|refresh|access_?key|bearer|cookie|session|otp|smtp|license|stripe|razorpay|paypal|cashfree|payu|bank|ifsc|account_?(no|num)|acct|upi|gstin|gst_?no|tax_?id|\bpan\b|aadhaar|encrypted|_enc$|cipher|salt|hmac|signature)/i;
const LINK_KEY=/(phone_?number_?id|waba|wa_?business|business_?account|wa_?id|chatwoot|inbox_?id|cw_|account_?id|page_?id|ig_?(user|account|business)|instagram_?id|fb_|facebook|meta_?(app|page|business|system)|pixel|ad_?account|calendar_?id|sheet_?id|spreadsheet|drive_?folder|shopify|woocommerce|wc_|n8n|flowvyne|zoho|hubspot|custom_?domain|sender_?id|twilio|resend_?domain|from_?email_?domain)/i;
const PHONE_KEY=/(phone|mobile|whatsapp|wa_?number|contact_?no|cell)/i;
const SECRET_VALUE=/^(sk|pk|rk|whsec|rzp|key|EAA[A-Za-z0-9]|xox[abp]|ghp|gho|github_pat|AIza|ya29|AKIA|sk-ant|sk-proj|glpat)[_-]?[A-Za-z0-9_\-]{8,}/;
const OPAQUE=/^[A-Za-z0-9_\-+/=.]{32,}$/;
const URL_WITH_SECRET=/^https?:\/\/\S*[?&#](token|key|secret|sig|signature|auth|access_token|apikey|code)=/i;
const PHONE_VALUE=/^\+?\d[\d\s().-]{8,17}\d$/;

// A stable made-up number for a real one: +91 555 + 7 digits from a hash (555 isn't an Indian
// mobile prefix, so it can't be anyone's WhatsApp).
export function fakePhone(real, {plus=false}={}){
  let h=2166136261;
  for(const ch of String(real)) h=Math.imul(h^ch.charCodeAt(0), 16777619)>>>0;
  return (plus?'+':'')+'91555'+String(h%10000000).padStart(7, '0');
}
const looksSecretValue=v=>typeof v==='string'&&(SECRET_VALUE.test(v.trim())||URL_WITH_SECRET.test(v.trim())||(OPAQUE.test(v.trim())&&!/^\d+$/.test(v.trim())&&!/^\d{4}-\d{2}-\d{2}/.test(v.trim())&&/[0-9]/.test(v)&&/[A-Za-z]/.test(v)));

// Cleans one value. report: array that gets {path, action} for everything changed.
export function stagingSanitize(value, report=[], path='', key=''){
  if(key&&KEEP.has(key)) return value;
  if(value==null) return value;
  if(key&&SECRET_KEY.test(key)){ if(!isEmpty(value)) report.push({path, action:'removed'}); return undefined; }
  if(key&&LINK_KEY.test(key)){ if(!isEmpty(value)) report.push({path, action:'cleared'}); return typeof value==='number'?null:Array.isArray(value)?[]:typeof value==='object'?{}:''; }
  if(Array.isArray(value)) return value.map((v, i)=>stagingSanitize(v, report, `${path}[${i}]`, '')).filter(v=>v!==undefined);
  if(typeof value==='object'){
    const out={};
    for(const [k, v] of Object.entries(value)){ const c=stagingSanitize(v, report, path?`${path}.${k}`:k, k); if(c!==undefined) out[k]=c; }
    return out;
  }
  if(typeof value==='number'&&key&&PHONE_KEY.test(key)&&String(value).length>=10&&!isFake(String(value))){ report.push({path, action:'faked'}); return Number(fakePhone(value)); }
  if(typeof value!=='string') return value;
  const s=value.trim();
  const digits=s.replace(/\D/g, '');
  // Settings kept as JSON text: clean inside, keep it as text.
  if((s.startsWith('{')&&s.endsWith('}'))||(s.startsWith('[')&&s.endsWith(']'))){
    try{ const parsed=JSON.parse(s); return JSON.stringify(stagingSanitize(parsed, report, path, '')); }catch(e){}
  }
  if(looksSecretValue(s)){ report.push({path, action:'removed'}); return undefined; }
  if(PHONE_VALUE.test(s)&&!isFake(digits)&&s.replace(/\D/g, '').length>=10&&s.replace(/\D/g, '').length<=15&&(PHONE_KEY.test(key)||/^\+/.test(s)||/^(91|0)?[6-9]\d{9}$/.test(s.replace(/\D/g, '')))){
    report.push({path, action:'faked'}); return fakePhone(s, {plus:s.startsWith('+')});
  }
  // Phone numbers inside longer text (signatures, message templates).
  if(/\d/.test(s)){
    let n=0;
    const t=value.replace(/(\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, m=>{ if(isFake(m.replace(/\D/g, ''))) return m; n++; return fakePhone(m, {plus:m.startsWith('+')}); });
    if(n){ report.push({path, action:'faked'}); return t; }
  }
  return value;
}
// A number fakePhone made (cleaning twice leaves it as it is).
const isFake=d=>/^(91)?555\d{7}$/.test(String(d));
function isEmpty(v){ return v==null||v===''||(Array.isArray(v)&&!v.length)||(typeof v==='object'&&!Array.isArray(v)&&!Object.keys(v).length); }

// A client row (NocoDB Clients table) → {row, report}.
export function stagingSanitizeClient(row){
  const report=[];
  const out=stagingSanitize(row||{}, report, '', '');
  return {row:out, report};
}
