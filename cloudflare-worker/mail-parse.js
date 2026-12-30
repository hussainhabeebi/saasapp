// ✉️ Reading an email as it arrives (RFC 5322 / MIME) — pure functions, no storage, no network.
// Hand-written because this Worker is deployed without npm packages. Used by mail-inbox.js.
// Works on a "binary string" (one char per byte), so any charset can be decoded at the end.

const MAX_DEPTH=8, MAX_PARTS=120;

export function bytesToBin(bytes){
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes||[]);
  let s='';
  for(let i=0;i<b.length;i+=0x8000) s+=String.fromCharCode.apply(null, b.subarray(i, i+0x8000));
  return s;
}
export function binToBytes(s){ const b=new Uint8Array(s.length); for(let i=0;i<s.length;i++) b[i]=s.charCodeAt(i)&255; return b; }
export function decodeCharset(bytes, charset){
  const cs=String(charset||'utf-8').trim().toLowerCase().replace(/^["']|["']$/g,'');
  try{ return new TextDecoder(cs==='us-ascii'||cs==='ascii'||!cs?'utf-8':cs).decode(bytes); }
  catch(e){ return new TextDecoder('utf-8').decode(bytes); }
}
function b64ToBytes(s){
  let t=String(s||'').replace(/[^A-Za-z0-9+/]/g,'');
  if(t.length%4===1) t=t.slice(0,-1);
  try{ return binToBytes(atob(t)); }catch(e){ return new Uint8Array(0); }
}
function qpToBin(s){
  return String(s||'').replace(/[ \t]+(?=\r?\n)/g,'').replace(/=\r?\n/g,'').replace(/=([0-9A-Fa-f]{2})/g, (_, h)=>String.fromCharCode(parseInt(h,16)));
}
// Raw 8-bit header text: UTF-8 when it is valid UTF-8.
const rawText=s=>/[\x80-\xff]/.test(s)?decodeCharset(binToBytes(s),'utf-8'):s;

// "=?UTF-8?B?…?=" → text. Neighbouring words of the same charset are joined as bytes first, because
// some senders split one character across two words.
export function decodeWords(v){
  const src=String(v||'').replace(/(\?=)[ \t\r\n]+(=\?)/g,'$1$2');
  const re=/=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g;
  let out='', last=0, m, cs='', bin='';
  const flush=()=>{ if(bin) out+=decodeCharset(binToBytes(bin), cs); bin=''; };
  while((m=re.exec(src))){
    if(m.index>last){ flush(); out+=rawText(src.slice(last, m.index)); }
    const charset=m[1].split('*')[0].toLowerCase();
    if(charset!==cs){ flush(); cs=charset; }
    bin+=/b/i.test(m[2])?bytesToBin(b64ToBytes(m[3])):qpToBin(m[3].replace(/_/g,' '));
    last=re.lastIndex;
  }
  flush();
  return out+rawText(src.slice(last));
}

function splitHead(bin){
  const m=/\r?\n\r?\n/.exec(bin);
  if(/^\r?\n/.test(bin)) return ['', bin.replace(/^\r?\n/,'')];
  return m?[bin.slice(0, m.index), bin.slice(m.index+m[0].length)]:[bin, ''];
}
// → [[lower-case name, unfolded raw value], …] in order.
export function parseHeaders(head){
  const out=[];
  for(const line of String(head||'').replace(/\r?\n[ \t]+/g,' ').split(/\r?\n/)){
    const i=line.indexOf(':');
    if(i>0&&/^[!-9;-~]+$/.test(line.slice(0,i).trim())) out.push([line.slice(0,i).trim().toLowerCase(), line.slice(i+1).trim()]);
  }
  return out;
}
const get=(hs, name)=>hs.find(h=>h[0]===name)?.[1]||'';

// 'text/plain; charset="utf-8"' → {value, params}; RFC 2231 names (filename*=, filename*0=) joined.
export function parseParams(v){
  const parts=[]; let cur='', q=false;
  for(let i=0;i<String(v||'').length;i++){ const ch=v[i];
    if(ch==='\\'&&q){ cur+=v[++i]??''; continue; }
    if(ch==='"'){ q=!q; continue; }
    if(ch===';'&&!q){ parts.push(cur); cur=''; continue; }
    cur+=ch;
  }
  parts.push(cur);
  const params={}, multi={};
  for(const p of parts.slice(1)){
    const i=p.indexOf('='); if(i<0) continue;
    const k=p.slice(0,i).trim().toLowerCase(), val=p.slice(i+1).trim();
    const m=/^([^*]+)\*(?:(\d+)(\*)?)?$/.exec(k);
    if(m){ (multi[m[1]]=multi[m[1]]||[]).push({n:Number(m[2]||0), enc:m[2]===undefined||!!m[3], val}); }
    else params[k]=decodeWords(val);
  }
  for(const [k, segs] of Object.entries(multi)){
    segs.sort((a,b)=>a.n-b.n);
    let cs='utf-8', bin='';
    segs.forEach((s,i)=>{
      let t=s.val;
      if(s.enc&&i===0){ const m=/^([^']*)'[^']*'([\s\S]*)$/.exec(t); if(m){ cs=m[1]||cs; t=m[2]; } }
      bin+=s.enc?t.replace(/%([0-9A-Fa-f]{2})/g,(_,h)=>String.fromCharCode(parseInt(h,16))):t;
    });
    params[k]=decodeCharset(binToBytes(bin), cs);
  }
  return {value:parts[0].trim().toLowerCase(), params};
}

export const MAIL_ADDR_RE=/^[^\s@,;:<>()"\[\]\\]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
// 'Asha K <a@x.com>, "B, C" <b@y.com>' → [{name, email}]
export function parseAddresses(v){
  const out=[]; let cur='', q=false, angle=false, comment=0;
  const push=()=>{
    const t=cur.trim().replace(/^[^"<@:]+:\s*/,''); cur=''; if(!t) return; // "Team: a@x.com;" → the address
    const m=/^([\s\S]*?)<([^<>]*)>\s*$/.exec(t);
    const email=(m?m[2]:t).trim().toLowerCase();
    if(!MAIL_ADDR_RE.test(email)) return;
    out.push({name:m?decodeWords(m[1].trim().replace(/^"|"$/g,'').replace(/\\(.)/g,'$1')).replace(/\s+/g,' ').trim().slice(0,120):'', email});
  };
  const s=String(v||'');
  for(let i=0;i<s.length;i++){ const ch=s[i];
    if(ch==='\\'&&q){ cur+=ch+(s[++i]??''); continue; }
    if(ch==='"') q=!q;
    if(!q){
      if(ch==='('){ comment++; continue; }
      if(ch===')'&&comment){ comment--; continue; }
      if(comment) continue;
      if(ch==='<') angle=true; if(ch==='>') angle=false;
      if((ch===','||ch===';')&&!angle){ push(); continue; }
    }
    cur+=ch;
  }
  push();
  return out;
}
export const messageIds=v=>[...new Set((String(v||'').match(/<[^<>\s]{3,250}>/g)||[]))];

const ENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',rsquo:'’',lsquo:'‘',ldquo:'“',rdquo:'”',ndash:'–',mdash:'—',hellip:'…',bull:'•',copy:'©',reg:'®',euro:'€',pound:'£',zwnj:'',zwj:''};
export function htmlToText(html){
  return String(html||'')
    .replace(/<!--[\s\S]*?-->/g,'').replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi,'')
    .replace(/\s+/g,' ')
    .replace(/<br\s*\/?>/gi,'\n').replace(/<li\b[^>]*>/gi,'\n• ').replace(/<\/(p|div|tr|h[1-6]|table|ul|ol|blockquote)\s*>/gi,'\n').replace(/<\/t[dh]\s*>/gi,'  ')
    .replace(/<[^>]*>/g,'')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all, e)=>{
      if(e[0]!=='#') return ENT[e.toLowerCase()]??all;
      const n=/^#x/i.test(e)?parseInt(e.slice(2),16):parseInt(e.slice(1),10);
      try{ return n?String.fromCodePoint(n):''; }catch(x){ return ''; }
    })
    .replace(/[ \t\u00a0]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}

// The new part of a reply: everything above the quoted earlier emails.
const QUOTE_LINE=[
  /^\s*On\b.{4,200}\bwrote:\s*$/i, /^\s*-{2,}\s*(Original Message|Forwarded message)\s*-{2,}/i, /^_{20,}\s*$/, /^\s*El\b.{4,200}\bescribió:\s*$/i, /^\s*(Le|Am)\b.{4,200}\b(écrit|schrieb.*)\s*:\s*$/i,
];
export function splitQuoted(text){
  const lines=String(text||'').split('\n');
  let cut=-1;
  for(let i=0;i<lines.length;i++){
    const two=lines[i]+' '+(lines[i+1]||'');
    if(QUOTE_LINE.some(r=>r.test(lines[i]))||(/^\s*On\b/.test(lines[i])&&/^\s*On\b.{4,250}\bwrote:\s*$/i.test(two))
      ||(/^\s*From:\s/i.test(lines[i])&&/^\s*(Sent|Date|To):\s/i.test(lines[i+1]||''))
      ||(/^\s*>/.test(lines[i])&&lines.slice(i).every(l=>/^\s*(>|$)/.test(l)))){ cut=i; break; }
  }
  // A message that is nothing but a forward keeps everything.
  if(cut<0||!lines.slice(0,cut).join('').trim()) return {fresh:String(text||'').trim(), quoted:''};
  return {fresh:lines.slice(0,cut).join('\n').trim(), quoted:lines.slice(cut).join('\n').trim()};
}

function walk(bin, ctx, depth){
  if(++ctx.n>MAX_PARTS||depth>MAX_DEPTH) return;
  const [head, body]=splitHead(bin);
  const hs=parseHeaders(head);
  if(depth===0) ctx.headers=hs;
  const ct=parseParams(get(hs,'content-type')||'text/plain'), cd=parseParams(get(hs,'content-disposition'));
  if(ct.value.startsWith('multipart/')&&ct.params.boundary){
    const b='--'+ct.params.boundary;
    // Boundary lines only count at the start of a line.
    const src='\n'+body; let i=src.indexOf('\n'+b), prev=-1;
    while(i>=0){
      if(prev>=0) walk(src.slice(prev, i).replace(/\r$/,''), ctx, depth+1);
      const after=i+1+b.length;
      if(src.startsWith('--', after)) { prev=-1; break; }
      const nl=src.indexOf('\n', after); if(nl<0){ prev=-1; break; }
      prev=nl+1; i=src.indexOf('\n'+b, nl);
    }
    if(prev>=0) walk(src.slice(prev), ctx, depth+1); // last boundary missing (cut-off email)
    return;
  }
  const enc=get(hs,'content-transfer-encoding').toLowerCase().trim();
  const name=cd.params.filename||ct.params.name||'';
  const isText=/^text\/(plain|html)$/.test(ct.value);
  const bytes=()=>enc==='base64'?b64ToBytes(body):binToBytes(enc==='quoted-printable'?qpToBin(body):body);
  if(isText&&cd.value!=='attachment'&&!name){
    const t=decodeCharset(bytes(), ct.params.charset).replace(/\r\n?/g,'\n').replace(/\u0000/g,'');
    if(ct.value==='text/html') ctx.html+=(ctx.html?'<hr>':'')+t; else ctx.text+=(ctx.text?'\n':'')+t;
    return;
  }
  const data=bytes();
  if(!data.length) return;
  const fallback=ct.value==='message/rfc822'?'forwarded-email.eml':'file-'+(ctx.files.length+1);
  ctx.files.push({name:String(name||fallback).replace(/[\u0000-\u001f\\/]+/g,'_').slice(-140), type:/^[\w.+-]+\/[\w.+-]+$/.test(ct.value)?ct.value:'application/octet-stream', size:data.length, data,
    cid:(get(hs,'content-id').match(/<([^>]+)>/)||[])[1]||'', inline:cd.value==='inline'||(!!get(hs,'content-id')&&cd.value!=='attachment')});
}

// raw email (Uint8Array / ArrayBuffer / string of bytes) → everything the inbox needs.
export function parseEmail(raw){
  const bin=typeof raw==='string'?raw:bytesToBin(raw);
  const ctx={n:0, headers:[], text:'', html:'', files:[]};
  walk(bin, ctx, 0);
  const h=name=>get(ctx.headers, name);
  const all=name=>ctx.headers.filter(x=>x[0]===name).map(x=>x[1]);
  const text=(ctx.text.trim()||htmlToText(ctx.html)).trim();
  const {fresh, quoted}=splitQuoted(text);
  const d=Date.parse(h('date').replace(/\([^)]*\)/g,''));
  return {
    header:h, headerAll:all,
    from:parseAddresses(h('from'))[0]||{name:'', email:''}, replyTo:parseAddresses(h('reply-to'))[0]||null,
    to:parseAddresses(all('to').join(',')), cc:parseAddresses(all('cc').join(',')),
    subject:decodeWords(h('subject')).replace(/\s+/g,' ').trim().slice(0,300),
    messageId:messageIds(h('message-id'))[0]||'', inReplyTo:messageIds(h('in-reply-to'))[0]||'', references:messageIds(h('references')).slice(-30),
    date:Number.isFinite(d)?d:0, text, fresh, quoted, html:ctx.html, files:ctx.files,
  };
}
