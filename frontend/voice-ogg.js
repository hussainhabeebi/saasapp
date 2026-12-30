// Mic recordings → Ogg/Opus mono, the only format WhatsApp shows as a voice note. Loaded by
// chats.html when Settings → Voice → "Send recordings as WhatsApp voice notes" (vx_wa_voice_note)
// is on.
//   LVVoiceOgg.convert(blob) → Promise<Blob audio/ogg>
//     webm/opus (Chrome, Edge, new Safari): the Opus packets are moved into an Ogg file as they are
//     anything else (older Safari's mp4/AAC): decoded, then encoded by vendor/opus-recorder
(function(){
'use strict';
const CRC=new Uint32Array(256);
for(let i=0;i<256;i++){ let r=i<<24; for(let j=0;j<8;j++) r=r&0x80000000?(r<<1)^0x04c11db7:r<<1; CRC[i]=r>>>0; }

// ── WebM ─────────────────────────────────────────────────────────────────────────────────────────
// Containers are entered simply by reading on after their header, so the "unknown size" segments
// and clusters MediaRecorder writes need no special case.
const ENTER=new Set([0x18538067/*Segment*/,0x1F43B675/*Cluster*/,0x1654AE6B/*Tracks*/,0xAE/*TrackEntry*/,0xA0/*BlockGroup*/]);
function readWebm(u8){
  let p=0, codec='', head=null; const packets=[];
  const vint=keepMarker=>{
    const b=u8[p]; let len=1, mask=0x80;
    while(len<=8&&!(b&mask)){ len++; mask>>=1; }
    if(len>8||p+len>u8.length) return null;
    let v=keepMarker?b:b&(mask-1), ones=(b&(mask-1))===mask-1;
    for(let i=1;i<len;i++){ v=v*256+u8[p+i]; if(u8[p+i]!==255) ones=false; }
    p+=len; return {v, ones};
  };
  while(p<u8.length){
    const id=vint(true), size=id&&vint(false);
    if(!size) break;
    if(ENTER.has(id.v)) continue;
    if(size.ones) throw new Error('webm: element of unknown size');
    const end=p+size.v;
    if(end>u8.length) break;                       // cut-off last block
    if(id.v===0x86) codec=String.fromCharCode(...u8.subarray(p,end));
    else if(id.v===0x63A2) head=u8.slice(p,end);
    else if(id.v===0xA3||id.v===0xA1){             // SimpleBlock / Block: track, time (2 bytes), flags
      vint(false); const flags=u8[p+2];
      if(flags&0x06) throw new Error('webm: laced blocks');
      if(end>p+3) packets.push(u8.subarray(p+3,end));
    }
    p=end;
  }
  if(!/^A_OPUS/.test(codec)||!packets.length) throw new Error('webm: no Opus audio');
  return {head, packets};
}
// Samples (at 48 kHz) in one Opus packet, from its first bytes (RFC 6716 §3.1).
function packetSamples(b){
  const cfg=b[0]>>3, code=b[0]&3;
  const ms=cfg<12?[10,20,40,60][cfg&3]:cfg<16?[10,20][cfg&1]:[2.5,5,10,20][cfg&3];
  return ms*48*(code===0?1:code<3?2:b[1]&63);
}

// ── Ogg (RFC 3533, RFC 7845) ─────────────────────────────────────────────────────────────────────
function oggWriter(){
  const serial=(Math.random()*0xffffffff)>>>0, pages=[]; let seq=0;
  return {pages, page(packets, granule, flags){
    const lace=[]; let size=0;
    for(const k of packets){ let n=k.length; size+=n; while(n>=255){ lace.push(255); n-=255; } lace.push(n); }
    const u=new Uint8Array(27+lace.length+size), d=new DataView(u.buffer);
    u.set([0x4f,0x67,0x67,0x53,0,flags]);
    d.setUint32(6,granule>>>0,true); d.setUint32(10,Math.floor(granule/4294967296),true);
    d.setUint32(14,serial,true); d.setUint32(18,seq++,true);
    u[26]=lace.length; u.set(lace,27);
    let o=27+lace.length; for(const k of packets){ u.set(k,o); o+=k.length; }
    let c=0; for(let i=0;i<u.length;i++) c=((c<<8)^CRC[((c>>>24)^u[i])&255])>>>0;
    d.setUint32(22,c,true); pages.push(u);
  }};
}
const ascii=s=>Uint8Array.from(s,c=>c.charCodeAt(0));
function webmToOgg(u8){
  const {head, packets}=readWebm(u8), w=oggWriter();
  const id=new Uint8Array(19), dv=new DataView(id.buffer);
  id.set(ascii('OpusHead')); id[8]=1;
  id[9]=1;                                         // WhatsApp needs mono; players mix a stereo stream down
  const ok=head&&head.length>=19;
  dv.setUint16(10, ok?head[10]|head[11]<<8:312, true); dv.setUint32(12,48000,true);
  if(ok){ id[16]=head[16]; id[17]=head[17]; }      // output gain
  w.page([id],0,2);
  const vendor=ascii('leadvyne'), tags=new Uint8Array(16+vendor.length);
  tags.set(ascii('OpusTags')); tags[8]=vendor.length; tags.set(vendor,12);
  w.page([tags],0,0);
  let group=[], segs=0, inPage=0, granule=0;
  packets.forEach((k,i)=>{
    const need=Math.floor(k.length/255)+1;
    if(group.length&&(segs+need>255||inPage>=48000)){ w.page(group,granule,0); group=[]; segs=0; inPage=0; }
    const n=packetSamples(k); group.push(k); segs+=need; inPage+=n; granule+=n;
    if(i===packets.length-1) w.page(group,granule,4);
  });
  return new Blob(w.pages,{type:'audio/ogg'});
}

// ── Everything else: decode, then encode ─────────────────────────────────────────────────────────
const WORKER_URL='vendor/opus-recorder/encoderWorker.min.js?v=8.0.5', CHUNK=4096;
async function encode(blob){
  const AC=window.AudioContext||window.webkitAudioContext, ctx=new AC(); let buf;
  try{ const ab=await blob.arrayBuffer(); buf=await new Promise((res,rej)=>{ const p=ctx.decodeAudioData(ab,res,rej); if(p&&p.then) p.then(res,rej); }); }
  finally{ try{ ctx.close(); }catch(e){} }
  const pcm=buf.getChannelData(0), worker=new Worker(WORKER_URL);
  let timer;
  try{
    return await new Promise((res,rej)=>{
      const pages=[];
      timer=setTimeout(()=>rej(new Error('voice encoder did not answer')),15000+buf.duration*200);
      worker.onerror=e=>rej(new Error('voice encoder: '+(e.message||'could not start')));
      worker.onmessage=({data:m})=>{
        if(m.message==='page') pages.push(m.page);
        else if(m.message==='done') pages.length>2?res(new Blob(pages,{type:'audio/ogg'})):rej(new Error('voice encoder: no audio'));
        else if(m.message==='ready'){
          worker.postMessage({command:'getHeaderPages'});
          for(let i=0;i<pcm.length;i+=CHUNK){ const b=new Float32Array(CHUNK); b.set(pcm.subarray(i,i+CHUNK)); worker.postMessage({command:'encode',buffers:[b]},[b.buffer]); }
          worker.postMessage({command:'done'});
        }
      };
      worker.postMessage({command:'init',originalSampleRate:buf.sampleRate,encoderSampleRate:48000,numberOfChannels:1,bufferLength:CHUNK,
        encoderApplication:2048,encoderBitRate:32000,encoderFrameSize:20,resampleQuality:3,maxFramesPerPage:40});
    });
  }finally{ clearTimeout(timer); worker.terminate(); }
}
async function convert(blob){
  if(/webm/.test(blob.type)){
    try{ return webmToOgg(new Uint8Array(await blob.arrayBuffer())); }
    catch(e){ console.warn('[voice]', e.message); }
  }
  return encode(blob);
}
window.LVVoiceOgg={convert, encode, webmToOgg};
})();
