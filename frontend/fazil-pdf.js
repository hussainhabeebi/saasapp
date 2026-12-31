/* Fazil Desk: the package PDF for customers, made in the browser from the last saved package.
   FDPdf.build({pkg, plan, agency, photos, logo}) → a jsPDF document
     pkg     the package record (name, destination, price…)      plan   {days, policies, show_day_price}
     photos  Map: photo id → {url (data), w, h}                   agency {name, phone, email}
   Staff notes are never printed. Day prices are printed only when "Show in customer PDF" is on. */
window.FDPdf=(()=>{
  let loading=null;
  const add=src=>new Promise((ok,no)=>{ const s=document.createElement('script'); s.src=src; s.onload=ok; s.onerror=()=>no(new Error('The PDF tool could not be loaded. Check the internet connection.')); document.head.appendChild(s); });
  const ready=()=>window.jspdf?.jsPDF?Promise.resolve():(loading=loading||add('vendor/jspdf/jspdf.umd.min.js').catch(e=>{ loading=null; throw e; }));
  const INK=[16,42,44], MUTED=[74,98,100], TEAL=[0,121,107], LAGOON=[6,59,63], LINE=[211,229,226], SOFT=[224,242,239];
  const W=595, H=842, M=42, IN=W-2*M;
  const POLICY={cancellation:'Cancellation',refund:'Refund',payment:'Payment',booking:'Booking conditions',exclusions:'Exclusions',terms:'Terms and conditions'};
  // The PDF's own font has only Western letters. Any other text (Malayalam, Arabic, ₹…) is drawn by the
  // browser, which knows how to write it, and placed as a sharp picture.
  const plain=s=>/^[\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]*$/.test(s);
  const cv=document.createElement('canvas');
  function lines(doc,s,size,bold,max){
    const out=[];
    for(const para of String(s||'').replace(/\t/g,' ').split('\n')){
      if(!para.trim()){ out.push(''); continue; }
      if(plain(para)){ doc.setFont('helvetica',bold?'bold':'normal'); doc.setFontSize(size); out.push(...doc.splitTextToSize(para,max)); continue; }
      const c=cv.getContext('2d'); c.font=`${bold?700:400} ${size}px Inter,system-ui,sans-serif`; let l='';
      for(const w of para.split(' ')){ const n=l?l+' '+w:w; if(l&&c.measureText(n).width>max){ out.push(l); l=w; } else l=n; } if(l) out.push(l);
    }
    return out;
  }
  function put(doc,s,x,y,size,bold,color){
    if(!s) return;
    if(plain(s)){ doc.setFont('helvetica',bold?'bold':'normal'); doc.setFontSize(size); doc.setTextColor(...color); doc.text(s,x,y); return; }
    const k=3, f=`${bold?700:400} ${size*k}px Inter,system-ui,sans-serif`; let c=cv.getContext('2d'); c.font=f;
    const rtl=/[\u0590-\u08FF]/.test(s), w=Math.ceil(c.measureText(s).width)+4*k, h=Math.ceil(size*k*1.7); cv.width=w; cv.height=h; c=cv.getContext('2d'); c.font=f; c.fillStyle=`rgb(${color})`; if(rtl){ c.direction='rtl'; c.textAlign='right'; }
    c.fillText(s,rtl?w-2*k:0,size*k*1.2); doc.addImage(cv.toDataURL('image/png'),'PNG',x,y-size*1.2,w/k,h/k);
  }
  const amount=(n,c)=>`${c} ${Number(n).toLocaleString(c==='INR'?'en-IN':'en-US',{maximumFractionDigits:2})}`;
  const list=v=>{ let a=v; try{ a=typeof v==='string'?JSON.parse(v||'[]'):v; }catch(e){ a=String(v||'').split('\n'); } return (Array.isArray(a)?a:[]).map(x=>String(x).trim()).filter(Boolean); };

  async function build({pkg,plan,agency={},photos=new Map(),logo=null}){
    await ready();
    const doc=new window.jspdf.jsPDF({unit:'pt',format:'a4',compress:true}), cur=String(pkg.currency||'AED').toUpperCase(); let y=0;
    doc.setProperties({title:String(pkg.name||'Package'),creator:agency.name||''});
    const page=()=>{ doc.addPage(); y=M+8; }, room=h=>{ if(y+h>H-58) page(); };
    const text=(s,{size=10.5,bold=false,color=INK,x=M,max=IN,gap=4}={})=>{ for(const l of lines(doc,s,size,bold,max)){ const h=size*1.42; room(h); y+=h; put(doc,l,x,y-size*.28,size,bold,color); } y+=gap; };
    const title=(s,keep=60)=>{ y+=12; room(keep); text(s,{size:14.5,bold:true,color:TEAL,gap:3}); doc.setDrawColor(...LINE); doc.setLineWidth(1); doc.line(M,y,W-M,y); y+=7; };

    // Top band
    const name=lines(doc,pkg.name||'Package',23,true,IN), bandH=92+name.length*28; doc.setFillColor(...LAGOON); doc.rect(0,0,W,bandH,'F');
    let lx=M; if(logo){ const h=36,w=Math.min(120,h*logo.w/logo.h); doc.setFillColor(255,255,255); doc.roundedRect(M-4,24,w+8,h+8,5,5,'F'); doc.addImage(logo.url,M,28,w,h); lx=M+w+16; }
    put(doc,String(agency.name||''),lx,50,13,true,[255,255,255]);
    y=84; for(const l of name){ y+=27; put(doc,l,M,y-6,23,true,[255,255,255]); }
    const n=Number(pkg.nights)||0, where=[pkg.destination,n?`${n} ${n===1?'night':'nights'} / ${n+1} days`:plan.days.length?`${plan.days.length} days`:''].filter(Boolean).join('   •   '); y=bandH+18;
    if(where) text(where,{size:12,bold:true,gap:8});

    // Price per person
    const price=Number(pkg.sell_price)||Number(pkg.base_price)||0, P=[['Adult',price],['Child with bed',pkg.child_price],['Child without bed',pkg.child_nobed_price],['Infant',pkg.infant_price]].filter(p=>Number(p[1])>0);
    if(P.length){ const w=IN/P.length; doc.setFillColor(...SOFT); doc.roundedRect(M,y,IN,48,7,7,'F'); P.forEach(([l,v],i)=>{ put(doc,l,M+14+i*w,y+19,9.5,false,MUTED); put(doc,amount(v,cur),M+14+i*w,y+37,13.5,true,LAGOON); }); y+=58; text('Price per person',{size:9.5,color:MUTED,gap:0}); }

    // Each day with its own photos right under it
    if(plan.days.length) title('Day by day');
    plan.days.forEach((d,i)=>{
      const pics=d.photos.map(id=>photos.get(id)).filter(Boolean);
      y+=5; room(58); doc.setFillColor(...TEAL); doc.roundedRect(M,y,50,20,5,5,'F'); put(doc,`Day ${i+1}`,M+9,y+14,10.5,true,[255,255,255]);
      const right=plan.show_day_price&&d.price!=null?amount(d.price,cur):''; if(right){ doc.setFont('helvetica','bold'); doc.setFontSize(11); put(doc,right,W-M-doc.getTextWidth(right),y+14,11,true,LAGOON); }
      const T=lines(doc,d.title,12.5,true,IN-62-(right?90:0)); T.forEach((l,j)=>put(doc,l,M+60,y+14+j*16,12.5,true,INK)); y+=Math.max(1,T.length)*16+10;
      if(d.text) text(d.text);
      const facts=[d.meals.length?`Meals: ${d.meals.map(m=>m[0].toUpperCase()+m.slice(1)).join(', ')}`:'',d.stay?`Stay: ${d.stay}`:''].filter(Boolean).join('   •   '); if(facts) text(facts,{size:10,bold:true,color:MUTED});
      const gap=8, w=(IN-gap)/2;
      for(let k=0;k<pics.length;k+=2){ const row=pics.slice(k,k+2), one=row.length===1, h=one?190:142; const pg=doc.getNumberOfPages(); room(h+gap); if(doc.getNumberOfPages()!==pg) text(`Day ${i+1}, photos`,{size:10,bold:true,color:MUTED}); row.forEach((p,j)=>fit(doc,p,M+j*(w+gap),y,one?Math.min(IN,h*1.6):w,h)); y+=h+gap; }
    });
    if(plan.show_day_price){ const s=plan.days.filter(d=>d.price!=null); if(s.length){ y+=4; text(`Total of the day prices: ${amount(s.reduce((a,d)=>a+Number(d.price),0),cur)}`,{bold:true}); } }

    for(const [t,v] of [['Included',list(pkg.inclusions)],['Not included',list(pkg.exclusions)]]) if(v.length){ title(t); v.forEach(x=>{ const y0=y, p=doc.getNumberOfPages(); room(15); if(doc.getNumberOfPages()!==p||y===y0){ doc.setFillColor(...TEAL); doc.circle(M+4,y+9.5,2,'F'); } text(x,{x:M+15,max:IN-15,gap:1}); }); }
    for(const p of plan.policies){ title(p.title||POLICY[p.type]); text(p.text,{size:10}); }

    const N=doc.getNumberOfPages(), foot=[agency.name,agency.phone,agency.email].filter(Boolean).join('   •   ');
    for(let i=1;i<=N;i++){ doc.setPage(i); doc.setDrawColor(...LINE); doc.line(M,H-40,W-M,H-40); put(doc,foot,M,H-25,9,false,MUTED); put(doc,`${i} / ${N}`,W-M-24,H-25,9,false,MUTED); }
    return doc;
  }
  // Fills the box without stretching the photo: the edges are cut, as on a phone's photo grid.
  function fit(doc,p,x,y,w,h){
    const c=document.createElement('canvas'), k=2.2, s=Math.max(w/p.w,h/p.h); c.width=w*k; c.height=h*k;
    c.getContext('2d').drawImage(p.img,(w-p.w*s)/2*k,(h-p.h*s)/2*k,p.w*s*k,p.h*s*k); doc.addImage(c.toDataURL('image/jpeg',.82),'JPEG',x,y,w,h);
  }
  const image=src=>new Promise((ok,no)=>{ const img=new Image(); img.onload=()=>ok({url:src,img,w:img.naturalWidth,h:img.naturalHeight}); img.onerror=()=>no(new Error('A photo could not be read.')); img.src=src; });
  return {build, image, list, POLICY};
})();
