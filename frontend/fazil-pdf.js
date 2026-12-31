/* Fazil Desk: the PDFs for customers, made in the browser from what was last saved.
   FDPdf.quote (a quotation) and FDPdf.umrah (an Umrah package) are described below. The package:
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

  // One customer document: the coloured top with the logo, then text, lists and tables from top to bottom, and the footer.
  // P.y is where the next thing is drawn.
  async function start({name,agency={},logo=null}){
    await ready();
    const doc=new window.jspdf.jsPDF({unit:'pt',format:'a4',compress:true}), P={doc,y:0};
    doc.setProperties({title:String(name),creator:agency.name||''});
    P.room=h=>{ if(P.y+h>H-58){ doc.addPage(); P.y=M+8; } };
    P.text=(s,{size=10.5,bold=false,color=INK,x=M,max=IN,gap=4}={})=>{ for(const l of lines(doc,s,size,bold,max)){ const h=size*1.42; P.room(h); P.y+=h; put(doc,l,x,P.y-size*.28,size,bold,color); } P.y+=gap; };
    P.title=(s,keep=60)=>{ P.y+=12; P.room(keep); P.text(s,{size:14.5,bold:true,color:TEAL,gap:3}); doc.setDrawColor(...LINE); doc.setLineWidth(1); doc.line(M,P.y,W-M,P.y); P.y+=7; };
    P.right=(s,y,size=11,x=W-M)=>{ if(plain(s)){ doc.setFont('helvetica','bold'); doc.setFontSize(size); put(doc,s,x-doc.getTextWidth(s),y,size,true,LAGOON); } else put(doc,s,x-size*s.length*.62,y,size,true,LAGOON); };
    P.list=(t,v)=>{ if(!v.length) return; P.title(t); v.forEach(x=>{ P.room(15); doc.setFillColor(...TEAL); doc.circle(M+4,P.y+9.5,2,'F'); P.text(x,{x:M+15,max:IN-15,gap:1}); }); };
    P.boxes=B=>{ const w=IN/B.length; P.room(58); doc.setFillColor(...SOFT); doc.roundedRect(M,P.y,IN,48,7,7,'F'); B.forEach(([l,v],i)=>{ put(doc,l,M+14+i*w,P.y+19,9.5,false,MUTED); put(doc,v,M+14+i*w,P.y+37,13.5,true,LAGOON); }); P.y+=58; };
    P.day=(i,d,right='')=>{ P.y+=5; P.room(58); doc.setFillColor(...TEAL); doc.roundedRect(M,P.y,50,20,5,5,'F'); put(doc,`Day ${i+1}`,M+9,P.y+14,10.5,true,[255,255,255]); if(right) P.right(right,P.y+14);
      const T=lines(doc,d.title,12.5,true,IN-62-(right?90:0)); T.forEach((l,j)=>put(doc,l,M+60,P.y+14+j*16,12.5,true,INK)); P.y+=Math.max(1,T.length)*16+10; if(d.text) P.text(d.text); };
    P.end=()=>{ const N=doc.getNumberOfPages(), foot=[agency.name,agency.phone,agency.email].filter(Boolean).join('   •   ');
      for(let i=1;i<=N;i++){ doc.setPage(i); doc.setDrawColor(...LINE); doc.line(M,H-40,W-M,H-40); put(doc,foot,M,H-25,9,false,MUTED); put(doc,`${i} / ${N}`,W-M-24,H-25,9,false,MUTED); } return doc; };
    // Top band
    const L=lines(doc,name,23,true,IN), bandH=92+L.length*28; doc.setFillColor(...LAGOON); doc.rect(0,0,W,bandH,'F');
    let lx=M; if(logo){ const h=36,w=Math.min(120,h*logo.w/logo.h); doc.setFillColor(255,255,255); doc.roundedRect(M-4,24,w+8,h+8,5,5,'F'); doc.addImage(logo.url,M,28,w,h); lx=M+w+16; }
    put(doc,String(agency.name||''),lx,50,13,true,[255,255,255]);
    P.y=84; for(const l of L){ P.y+=27; put(doc,l,M,P.y-6,23,true,[255,255,255]); } P.y=bandH+18;
    return P;
  }

  async function build({pkg,plan,agency={},photos=new Map(),logo=null}){
    const P=await start({name:pkg.name||'Package',agency,logo}), {doc,text,room}=P, cur=String(pkg.currency||'AED').toUpperCase();
    const n=Number(pkg.nights)||0, where=[pkg.destination,n?`${n} ${n===1?'night':'nights'} / ${n+1} days`:plan.days.length?`${plan.days.length} days`:''].filter(Boolean).join('   •   ');
    if(where) text(where,{size:12,bold:true,gap:8});
    const price=Number(pkg.sell_price)||Number(pkg.base_price)||0, B=[['Adult',price],['Child with bed',pkg.child_price],['Child without bed',pkg.child_nobed_price],['Infant',pkg.infant_price]].filter(p=>Number(p[1])>0);
    if(B.length){ P.boxes(B.map(([l,v])=>[l,amount(v,cur)])); text('Price per person',{size:9.5,color:MUTED,gap:0}); }

    // Each day with its own photos right under it
    if(plan.days.length) P.title('Day by day');
    plan.days.forEach((d,i)=>{
      const pics=d.photos.map(id=>photos.get(id)).filter(Boolean);
      P.day(i,d,plan.show_day_price&&d.price!=null?amount(d.price,cur):'');
      const facts=[d.meals.length?`Meals: ${d.meals.map(m=>m[0].toUpperCase()+m.slice(1)).join(', ')}`:'',d.stay?`Stay: ${d.stay}`:''].filter(Boolean).join('   •   '); if(facts) text(facts,{size:10,bold:true,color:MUTED});
      const gap=8, w=(IN-gap)/2;
      for(let k=0;k<pics.length;k+=2){ const row=pics.slice(k,k+2), one=row.length===1, h=one?190:142; const pg=doc.getNumberOfPages(); room(h+gap); if(doc.getNumberOfPages()!==pg) text(`Day ${i+1}, photos`,{size:10,bold:true,color:MUTED}); row.forEach((p,j)=>fit(doc,p,M+j*(w+gap),P.y,one?Math.min(IN,h*1.6):w,h)); P.y+=h+gap; }
    });
    if(plan.show_day_price){ const s=plan.days.filter(d=>d.price!=null); if(s.length){ P.y+=4; text(`Total of the day prices: ${amount(s.reduce((a,d)=>a+Number(d.price),0),cur)}`,{bold:true}); } }
    P.list('Included',list(pkg.inclusions)); P.list('Not included',list(pkg.exclusions));
    for(const p of plan.policies){ P.title(p.title||POLICY[p.type]); text(p.text,{size:10}); }
    return P.end();
  }

  /* A quotation. q holds only what a customer may see (qtCustomer in fazil-quotes.js): there is no cost in it.
     part: 'hotel' or 'tour' for one part alone, else both in one document. */
  async function quote({q,agency={},logo=null,part='',date=x=>x}){
    const P=await start({name:q.title||q.destination||'Quotation',agency,logo}), {doc,text}=P, cur=q.currency, parts=['hotel','tour'].filter(p=>(!part||p===part)&&q.lines.some(l=>l.part===p)), sum=p=>q.lines.filter(l=>l.part===p).reduce((a,l)=>a+Math.round(l.qty*l.sell*100)/100,0);
    const span=(a,b)=>a&&b&&a!==b?`${date(a)} to ${date(b)}`:date(a||b), who=[[q.adults,'adult','adults'],[q.children,'child','children'],[q.infants,'infant','infants']].filter(x=>Number(x[0])>0).map(([n,a,b])=>`${n} ${Number(n)===1?a:b}`).join(', ');
    text(`Quotation ${q.ref}${q.version>1?`, version ${q.version}`:''}`,{size:12,bold:true,gap:2}); text(`Prepared for ${q.name}`,{gap:2}); text([q.destination,q.start_date?span(q.start_date,q.end_date):'',who].filter(Boolean).join('   •   '),{color:MUTED,gap:8}); if(q.intro) text(q.intro,{gap:6});
    for(const p of parts){
      P.title(p==='hotel'?'Hotel':'Tour');
      for(const l of q.lines.filter(l=>l.part===p)){
        P.room(34); const top=P.y; if(q.show_prices) P.right(amount(Math.round(l.qty*l.sell*100)/100,cur),top+13);
        text(l.qty===1?l.title:`${l.title}  ×  ${l.qty}`,{size:11.5,bold:true,max:IN-(q.show_prices?120:0),gap:1}); const when=l.start_date?span(l.start_date,l.end_date):''; if(when) text(when,{size:10,color:MUTED,gap:1}); if(l.details) text(l.details,{size:10,gap:1}); P.y+=7;
      }
      if(parts.length>1){ P.room(24); P.right(`${p==='hotel'?'Hotel':'Tour'} total: ${amount(sum(p),cur)}`,P.y+12); P.y+=22; }
    }
    P.y+=4; P.boxes([['Total price',amount(parts.reduce((a,p)=>a+sum(p),0),cur)],...(q.valid_until?[['Valid until',date(q.valid_until)]]:[])]);
    if(parts.includes('tour')){ if(q.days.length) P.title('Day by day'); q.days.forEach((d,i)=>P.day(i,d)); }
    P.list('Included',q.included); P.list('Not included',q.excluded); if(q.terms){ P.title('Terms and conditions'); text(q.terms,{size:10}); }
    return P.end();
  }

  // An Umrah package with its price list. u.dates: [{date, return_date, prices:[{mode, sharing, pax, price}]}], without costs.
  async function umrah({u,agency={},logo=null,date=x=>x}){
    const P=await start({name:u.name,agency,logo}), {doc,text}=P, cur=u.currency, nights=n=>`${n} ${Number(n)===1?'night':'nights'}`;
    const fact=(l,v)=>{ if(!v) return; P.room(16); const y0=P.y; put(doc,l,M,y0+12,10,true,MUTED); text(v,{x:M+120,max:IN-120,gap:3}); };
    fact('Makkah',[u.makkah_hotel,Number(u.makkah_nights)?nights(u.makkah_nights):''].filter(Boolean).join(', ')); fact('Madinah',[u.madinah_hotel,Number(u.madinah_nights)?nights(u.madinah_nights):''].filter(Boolean).join(', ')); fact('Flight',u.flight); fact('Transfers',u.transport); fact('Visa',u.visa); fact('Ziyarat',u.ziyarat); fact('Meals',u.meals); fact('Group size',u.group_size);
    P.title('Prices per person',120);
    for(const d of u.dates) for(const [m,t] of [['flight','with flight'],['land','without flight']]){
      const L=d.prices.filter(p=>p.mode===m), S=[['quad','4 in a room'],['triple','3 in a room'],['double','2 in a room']].filter(([s])=>L.some(p=>p.sharing===s)); if(!L.length) continue;
      const rows=[['adult','Adult'],['child','Child'],['infant','Infant']].filter(([x])=>L.some(p=>p.pax===x)), n=Math.max(1,S.length), w=(IN-110)/n; P.room(48+rows.length*22);
      text(`${d.return_date?`${date(d.date)} to ${date(d.return_date)}`:date(d.date)}, ${t}`,{size:11.5,bold:true,gap:3}); doc.setFillColor(...SOFT); doc.rect(M,P.y,IN,20,'F'); S.forEach(([,h],i)=>put(doc,h,M+110+i*w,P.y+14,9.5,true,MUTED)); P.y+=20;
      for(const [x,h] of rows){ put(doc,h,M+8,P.y+15,10.5,true,INK); const v=s=>L.find(p=>p.pax===x&&p.sharing===s)?.price; if(x==='infant') put(doc,amount(v(''),cur),M+110,P.y+15,10.5,false,INK); else S.forEach(([s],i)=>put(doc,v(s)==null?'On request':amount(v(s),cur),M+110+i*w,P.y+15,10.5,false,INK)); P.y+=22; doc.setDrawColor(...LINE); doc.line(M,P.y,W-M,P.y); } P.y+=10;
    }
    if(u.days.length) P.title('Day by day'); u.days.forEach((d,i)=>P.day(i,d)); P.list('Included',u.included); P.list('Not included',u.excluded); if(u.terms){ P.title('Terms and conditions'); text(u.terms,{size:10}); }
    return P.end();
  }
  // Fills the box without stretching the photo: the edges are cut, as on a phone's photo grid.
  function fit(doc,p,x,y,w,h){
    const c=document.createElement('canvas'), k=2.2, s=Math.max(w/p.w,h/p.h); c.width=w*k; c.height=h*k;
    c.getContext('2d').drawImage(p.img,(w-p.w*s)/2*k,(h-p.h*s)/2*k,p.w*s*k,p.h*s*k); doc.addImage(c.toDataURL('image/jpeg',.82),'JPEG',x,y,w,h);
  }
  const image=src=>new Promise((ok,no)=>{ const img=new Image(); img.onload=()=>ok({url:src,img,w:img.naturalWidth,h:img.naturalHeight}); img.onerror=()=>no(new Error('A photo could not be read.')); img.src=src; });
  return {build, quote, umrah, image, list, POLICY};
})();
