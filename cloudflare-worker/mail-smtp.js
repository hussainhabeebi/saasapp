// ✉️ Sending through the client's own mailbox (SMTP) and writing the email itself (MIME).
// Port 465 with TLS from the first byte only: Cloudflare blocks port 25, and STARTTLS on 587 is not
// reliable in Workers (SETUP.md "Email Marketing" → SMTP sending). No npm packages, see mail-parse.js.
import {bytesToBin} from './mail-parse.js';

const enc=new TextEncoder();
const b64=bytes=>btoa(bytesToBin(bytes));
const b64s=s=>b64(enc.encode(String(s)));
const wrap76=s=>s.replace(/.{76}(?=.)/g,'$&\r\n');
// Header injection: a line break in a subject or a name must never start a new header.
const oneLine=(v, max=300)=>String(v??'').replace(/[\r\n\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
function headWord(v){
  const s=oneLine(v);
  if(/^[\x20-\x7e]*$/.test(s)) return s;
  const out=[]; let cur='';
  for(const ch of s){ if(enc.encode(cur+ch).length>42){ out.push(cur); cur=''; } cur+=ch; }
  if(cur) out.push(cur);
  return out.map(w=>`=?UTF-8?B?${b64s(w)}?=`).join('\r\n ');
}
export function mailAddress(email, name){
  const n=oneLine(name,100);
  if(!n) return `<${email}>`;
  return `${/^[\x20-\x7e]*$/.test(n)?`"${n.replace(/["\\]/g,'\\$&')}"`:headWord(n)} <${email}>`;
}
const escHtml=s=>String(s??'').replace(/[&<>"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
export function textToHtml(text){
  const linked=escHtml(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g, u=>`<a href="${u}">${u}</a>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2933">${linked.replace(/\r?\n/g,'<br>\n')}</div>`;
}
// m: {from, fromName, to:[…], cc:[…], replyTo, subject, text, messageId, inReplyTo, references:[…], files:[{name,type,data}], date}
export function buildMime(m){
  const id=(m.messageId||'').replace(/[^a-z0-9]/gi,'').slice(0,24)||'lv';
  const part=(type, body)=>`Content-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(body)}\r\n`;
  const alt=`alt_${id}`, mix=`mix_${id}`;
  const altBody=`--${alt}\r\n${part('text/plain; charset=utf-8', b64s(m.text))}--${alt}\r\n${part('text/html; charset=utf-8', b64s(textToHtml(m.text)))}--${alt}--\r\n`;
  const files=m.files||[];
  const ids=(m.references||[]).filter(x=>/^<[^<>\s]+>$/.test(x)).slice(-20);
  const h=[
    `From: ${mailAddress(m.from, m.fromName)}`, `To: ${m.to.map(e=>`<${e}>`).join(', ')}`,
    m.cc?.length?`Cc: ${m.cc.map(e=>`<${e}>`).join(', ')}`:'', m.replyTo?`Reply-To: <${m.replyTo}>`:'',
    `Subject: ${headWord(m.subject)}`, `Date: ${new Date(m.date||Date.now()).toUTCString().replace('GMT','+0000')}`,
    `Message-ID: ${m.messageId}`, m.inReplyTo?`In-Reply-To: ${m.inReplyTo}`:'', ids.length?`References: ${ids.join('\r\n ')}`:'',
    'MIME-Version: 1.0', `Content-Type: ${files.length?`multipart/mixed; boundary="${mix}"`:`multipart/alternative; boundary="${alt}"`}`,
  ].filter(Boolean).join('\r\n');
  if(!files.length) return `${h}\r\n\r\n${altBody}`;
  const att=files.map(f=>{
    const name=oneLine(f.name,120)||'file', ascii=name.replace(/[^\x20-\x7e]|["\\]/g,'_');
    const type=/^[\w.+-]+\/[\w.+-]+$/.test(f.type||'')?f.type:'application/octet-stream';
    return `--${mix}\r\nContent-Disposition: attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}\r\n${part(type, b64(f.data))}`;
  }).join('');
  return `${h}\r\n\r\n--${mix}\r\nContent-Type: multipart/alternative; boundary="${alt}"\r\n\r\n${altBody}${att}--${mix}--\r\n`;
}

export function smtpHostOk(h){ return /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(String(h||'')); }
class SmtpError extends Error{ constructor(msg, o={}){ super(msg); Object.assign(this, {code:0, transient:false, maybeSent:false}, o); } }
function friendly(code, text){
  if(code===535||code===534||code===530) return 'The mailbox refused the username or password. Use an app password, not your normal password.';
  if(code===550||code===553) return `The mail server refused this address: ${text}`;
  return `Mail server said: ${code} ${text}`;
}
const realConnect=async (addr, opts)=>(await import('cloudflare:sockets')).connect(addr, opts);

// Logs in and, when `mime` is given, sends it. → {ok:true} or {ok:false, error, transient, maybeSent}.
// maybeSent: the whole email went out but the server never answered — sending it again could deliver
// it twice, so the caller must not retry on its own.
export async function smtpSend({host, port=465, user, pass}, msg, {connect=realConnect, timeoutMs=25000}={}){
  if(!smtpHostOk(host)) return {ok:false, error:'Check the mail server name.'};
  if(Number(port)!==465) return {ok:false, error:'Only port 465 (SSL/TLS) is supported.'};
  let sock, timer, dataSent=false;
  const work=async()=>{
    sock=await connect({hostname:host, port:465}, {secureTransport:'on', allowHalfOpen:false});
    const w=sock.writable.getWriter(), r=sock.readable.getReader(), dec=new TextDecoder();
    let buf='';
    const reply=async()=>{
      const lines=[];
      for(;;){
        let i;
        while((i=buf.indexOf('\n'))>=0){
          const line=buf.slice(0,i).replace(/\r$/,''); buf=buf.slice(i+1); lines.push(line.slice(4));
          if(/^\d{3}(?: |$)/.test(line)) return {code:Number(line.slice(0,3)), text:lines.join(' ').slice(0,300)};
        }
        if(buf.length>65536) throw new SmtpError('The mail server sent an unexpected answer.');
        const {value, done}=await r.read();
        if(done) throw new SmtpError('The mail server closed the connection.', {transient:true});
        buf+=dec.decode(value, {stream:true});
      }
    };
    const cmd=async(line, want)=>{
      if(line!==null) await w.write(enc.encode(line+'\r\n'));
      const a=await reply();
      if(!want.includes(Math.floor(a.code/100))) throw new SmtpError(friendly(a.code, a.text), {code:a.code, transient:a.code>=400&&a.code<500});
      return a;
    };
    await cmd(null,[2]);
    const hello=await cmd('EHLO leadvyne.com',[2]);
    if(/\bAUTH\b[^\r\n]*\bPLAIN\b/i.test(hello.text)) await cmd('AUTH PLAIN '+b64s(`\u0000${user}\u0000${pass}`),[2]);
    else { await cmd('AUTH LOGIN',[3]); await cmd(b64s(user),[3]); await cmd(b64s(pass),[2]); }
    if(msg){
      await cmd(`MAIL FROM:<${msg.from}>`,[2]);
      for(const to of msg.rcpt) await cmd(`RCPT TO:<${to}>`,[2]);
      await cmd('DATA',[3]);
      await w.write(enc.encode(msg.mime.replace(/\r?\n/g,'\r\n').replace(/^\./gm,'..').replace(/(\r\n)?$/,'\r\n')+'.\r\n'));
      dataSent=true;
      await cmd(null,[2]);
      dataSent=false;
    }
    try{ await w.write(enc.encode('QUIT\r\n')); }catch(e){}
    return {ok:true};
  };
  try{
    return await Promise.race([work(), new Promise((_, rej)=>{ timer=setTimeout(()=>rej(new SmtpError('The mail server did not answer in time.', {transient:true})), timeoutMs); })]);
  }catch(e){
    const refused=Number(e?.code)>0; // the server did answer, so nothing is in doubt
    if(dataSent&&!refused) return {ok:false, maybeSent:true, transient:false, error:'The mail server did not confirm this email. It may have been sent — check your Sent folder before trying again.'};
    if(e instanceof SmtpError) return {ok:false, error:e.message, transient:e.transient, code:e.code};
    return {ok:false, transient:true, error:'Could not connect to the mail server. '+String(e?.message||e).slice(0,160)};
  }finally{
    clearTimeout(timer);
    try{ sock?.close?.()?.catch?.(()=>{}); }catch(e){}
  }
}
