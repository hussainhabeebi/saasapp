// Text for hand-built PDFs in Malayalam, Hindi (Devanagari) and Tamil.
//
// The app's PDFs use the PDF base fonts (Helvetica, WinAnsi), which only cover Latin text. Indic
// scripts also need shaping — conjuncts, vowel signs that sit before or around a consonant — which
// no PDF viewer does for you. So: HarfBuzz (vendor/harfbuzz, WASM) shapes each Indic run with an
// embedded Noto Sans font (vendor/fonts), and every glyph is placed at the position HarfBuzz gives.
// Latin runs (names, numbers, prices) keep Helvetica, so a mixed line like
// "Solar Heater 200L — ₹ വില" still measures and draws correctly.
//
// psLoadHarfBuzz(wasmModule) → the HarfBuzz API (cached per module). worker.js gets the compiled
// WASM and font bytes from pdf-shaper-assets.js (a Workers-only import); tests read them from disk.
// psCreateShaper(hb, fontBytes, {safe,esc,textWidth}) → {width, wrap, draw, fonts(reserve)}.

export const PS_SCRIPTS={
  ml:{re:/[ഀ-ൿ]/,name:'NotoSansMalayalam',file:'NotoSansMalayalam-Regular.ttf',tag:'Fml'},
  hi:{re:/[ऀ-ॿ꣠-ꣿ]/,name:'NotoSansDevanagari',file:'NotoSansDevanagari-Regular.ttf',tag:'Fhi'},
  ta:{re:/[஀-௿]/,name:'NotoSansTamil',file:'NotoSansTamil-Regular.ttf',tag:'Fta'},
};
// Zero-width joiners and the combining marks used across scripts stay in the run they follow.
const JOINER=/[‌‍॒॑᳐-᳿]/;

const hbCache=new WeakMap();
export async function psLoadHarfBuzz(wasmModule){
  if(!wasmModule) throw new Error('HarfBuzz WASM module missing');
  if(hbCache.has(wasmModule)) return hbCache.get(wasmModule);
  const p=(async()=>{
    const create=(await import('./vendor/harfbuzz/harfbuzz.js')).default;
    const mod=await create({instantiateWasm(imports,receive){
      WebAssembly.instantiate(wasmModule,imports).then(inst=>receive(inst,wasmModule));
      return {};
    }});
    const hb=await import('./vendor/harfbuzz/index.mjs');
    hb.init(mod);
    return hb;
  })();
  hbCache.set(wasmModule,p);
  p.catch(()=>hbCache.delete(wasmModule));
  return p;
}

// The script key of one character, or '' for Latin / neutral.
export function psScriptOf(ch,keys=Object.keys(PS_SCRIPTS)){
  for(const k of keys) if(PS_SCRIPTS[k].re.test(ch)) return k;
  return '';
}
// Text → runs [{script:''|'ml'|'hi'|'ta', text}]. Spaces and joiners stay with the run before them,
// so "ഹലോ വേൾഡ്" is one run, not three.
export function psRuns(text,keys=Object.keys(PS_SCRIPTS)){
  const out=[];
  for(const ch of String(text??'')){
    let s=psScriptOf(ch,keys);
    if(!s&&(ch===' '||JOINER.test(ch))&&out.length) s=out[out.length-1].script;
    const last=out[out.length-1];
    if(last&&last.script===s) last.text+=ch; else out.push({script:s,text:ch});
  }
  // A space between an Indic run and a Latin run belongs to neither; keep it Latin so Helvetica
  // measures it.
  for(let i=0;i<out.length-1;i++){
    const r=out[i];
    if(r.script&&!out[i+1].script){ const m=r.text.match(/ +$/); if(m&&m[0].length<r.text.length){ r.text=r.text.slice(0,-m[0].length); out[i+1].text=m[0]+out[i+1].text; } }
  }
  return out.filter(r=>r.text);
}
export const psHasIndic=text=>psRuns(text).some(r=>r.script);

// Minimal TrueType table reader: unitsPerEm, bbox, ascent/descent for the font descriptor.
export function psFontMetrics(bytes){
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  const dv=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const n=dv.getUint16(4);const t={};
  for(let i=0;i<n;i++){
    const o=12+i*16;
    t[String.fromCharCode(b[o],b[o+1],b[o+2],b[o+3])]=dv.getUint32(o+8);
  }
  const head=t.head,hhea=t.hhea;
  const upem=head!==undefined?dv.getUint16(head+18):1000;
  const bbox=head!==undefined?[dv.getInt16(head+36),dv.getInt16(head+38),dv.getInt16(head+40),dv.getInt16(head+42)]:[0,-300,1000,1000];
  const ascent=hhea!==undefined?dv.getInt16(hhea+4):800,descent=hhea!==undefined?dv.getInt16(hhea+6):-200;
  return {upem,bbox,ascent,descent};
}

// HarfBuzz faces per font buffer, made once per isolate (the WASM heap copy of a font is never
// freed — see the vendor/harfbuzz/index.mjs patch — so it must not be made per PDF).
const faceCache=new WeakMap();
function psFace(hb,bytes){
  let f=faceCache.get(bytes);
  if(!f){
    const u8=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
    const face=new hb.Face(new hb.Blob(u8));
    f={bytes:u8,face,font:new hb.Font(face),upem:face.upem||1000,metrics:psFontMetrics(u8),cache:new Map()};
    faceCache.set(bytes,f);
  }
  return f;
}

export function psCreateShaper(hb,fontBytes={},{safe,esc,textWidth}){
  const faces={};
  for(const [k,bytes] of Object.entries(fontBytes||{})){
    if(!PS_SCRIPTS[k]||!bytes||!hb) continue;
    // Per-PDF state (which fonts were drawn, glyph widths) on top of the shared face.
    faces[k]={...psFace(hb,bytes),used:false,widths:new Map()};
  }
  const keys=Object.keys(faces);
  const shape=(k,text)=>{
    const f=faces[k];
    if(f.cache.has(text)) return f.cache.get(text);
    const buf=new hb.Buffer();
    buf.addText(text);buf.guessSegmentProperties();
    hb.shape(f.font,buf);
    const infos=buf.getGlyphInfos(),pos=buf.getGlyphPositions();
    const glyphs=infos.map((g,i)=>({gid:g.codepoint,adv:pos[i].xAdvance,dx:pos[i].xOffset,dy:pos[i].yOffset}));
    if(typeof buf.destroy==='function') buf.destroy();
    const adv=glyphs.reduce((s,g)=>s+g.adv,0);
    const out={glyphs,adv};
    if(f.cache.size<4000) f.cache.set(text,out);
    return out;
  };
  const runs=text=>psRuns(text,keys);
  const latin=s=>safe(s);
  function width(text,size,bold=false){
    let w=0;
    for(const r of runs(text)){
      if(r.script) w+=shape(r.script,r.text).adv*size/faces[r.script].upem;
      else w+=textWidth(latin(r.text),size,bold);
    }
    return w;
  }
  // PDF operators drawing `text` with its baseline at (x, y). Bold Indic text is drawn
  // fill+stroke (there's one weight embedded per script).
  function draw(x,y,text,size,bold=false,rgb='0 0 0'){
    const ops=[];let pen=x;
    for(const r of runs(text)){
      if(!r.script){
        const s=latin(r.text);
        if(s) ops.push(`BT ${rgb} rg /${bold?'F2':'F1'} ${size} Tf ${pen.toFixed(2)} ${y.toFixed(2)} Td (${esc(s)}) Tj ET`);
        pen+=textWidth(s,size,bold);
        continue;
      }
      const f=faces[r.script];f.used=true;
      const k=size/f.upem;const {glyphs}=shape(r.script,r.text);
      const parts=[`BT ${rgb} rg /${PS_SCRIPTS[r.script].tag} ${size} Tf`];
      if(bold) parts.push(`${rgb} RG 2 Tr ${(size*0.035).toFixed(3)} w`);
      for(const g of glyphs){
        if(!f.widths.has(g.gid)) f.widths.set(g.gid,g.adv);
        parts.push(`1 0 0 1 ${(pen+g.dx*k).toFixed(2)} ${(y+g.dy*k).toFixed(2)} Tm <${g.gid.toString(16).padStart(4,'0')}> Tj`);
        pen+=g.adv*k;
      }
      if(bold) parts.push('0 Tr');
      parts.push('ET');
      ops.push(parts.join(' '));
    }
    return ops.join('\n');
  }
  // Greedy word wrap; with maxLines the last line ends in "..." when text was left out. A word
  // wider than the line (a long URL) is cut by characters.
  function wrap(text,size,bold,maxW,maxLines=Infinity){
    const lines=[];
    for(const para of String(text??'').split('\n')){
      const words=para.split(/\s+/).filter(Boolean);
      if(!words.length){ lines.push(''); continue; }
      let cur='';
      for(let w of words){
        const next=cur?`${cur} ${w}`:w;
        if(width(next,size,bold)<=maxW){ cur=next; continue; }
        if(cur) lines.push(cur);
        while(width(w,size,bold)>maxW&&w.length>1){
          let cut=w.length-1;
          while(cut>1&&width(w.slice(0,cut),size,bold)>maxW) cut--;
          lines.push(w.slice(0,cut)); w=w.slice(cut);
        }
        cur=w;
      }
      if(cur) lines.push(cur);
    }
    while(lines.length&&lines[lines.length-1]==='') lines.pop();
    if(lines.length>maxLines){
      const kept=lines.slice(0,maxLines);
      let last=kept[maxLines-1];
      while(last&&width(`${last}...`,size,bold)>maxW) last=last.split(' ').slice(0,-1).join(' ')||last.slice(0,-1);
      kept[maxLines-1]=`${last.replace(/[\s,;:.]+$/,'')}...`;
      return kept;
    }
    return lines;
  }
  // Single line clipped to maxW.
  function fit(text,size,bold,maxW){ return wrap(String(text??'').replace(/\s+/g,' '),size,bold,maxW,1)[0]||''; }
  // PDF objects for every embedded font that was drawn with: Type0 → CIDFontType2 (Identity) →
  // descriptor → the whole TTF as FontFile2. reserve() returns the next object number;
  // put(num, obj) stores it. → resource entries "/Fml 12 0 R …".
  function fonts(reserve,put){
    const res=[];
    for(const [k,f] of Object.entries(faces)){
      if(!f.used) continue;
      const S=PS_SCRIPTS[k],m=f.metrics,sc=1000/f.upem;
      const t0=reserve(),cid=reserve(),desc=reserve(),file=reserve();
      const w=[...f.widths.entries()].sort((a,b)=>a[0]-b[0]).map(([g,a])=>`${g} [${Math.round(a*sc)}]`).join(' ');
      put(t0,`<</Type /Font /Subtype /Type0 /BaseFont /${S.name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R]>>`);
      put(cid,`<</Type /Font /Subtype /CIDFontType2 /BaseFont /${S.name} /CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> /FontDescriptor ${desc} 0 R /CIDToGIDMap /Identity /DW 1000${w?` /W [${w}]`:''}>>`);
      put(desc,`<</Type /FontDescriptor /FontName /${S.name} /Flags 32 /FontBBox [${m.bbox.map(v=>Math.round(v*sc)).join(' ')}] /ItalicAngle 0 /Ascent ${Math.round(m.ascent*sc)} /Descent ${Math.round(m.descent*sc)} /CapHeight ${Math.round(m.ascent*sc)} /StemV 80 /FontFile2 ${file} 0 R>>`);
      put(file,{dict:`<</Length ${f.bytes.length} /Length1 ${f.bytes.length}>>`,data:f.bytes});
      res.push(`/${S.tag} ${t0} 0 R`);
    }
    return res.join(' ');
  }
  return {width,draw,wrap,fit,fonts,scripts:keys};
}
