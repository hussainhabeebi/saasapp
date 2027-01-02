/* Fazil Desk: Documents and Policies pages, uploading, and sending a document to a customer.
   Uses the helpers of fazil-desk.js. Server: cloudflare-worker/fazil-library.js. */
const FD_API='https://leadvyne-api-proxy.leadvyne.workers.dev/fazil/';
const DOC_KIND={package:'Package PDF',umrah:'Umrah package PDF',brochure:'Brochure',fare:'Fare',contract:'Contract, only for managers and accounts',other:'Internal document'};
const fdPost=(path,body)=>api(FD_API+path,{method:'POST',body:JSON.stringify(body)});
const kb=n=>n>1048576?`${(n/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(n/1024))} KB`;

/* ── Files ── */
async function fdUpload(file,fields){
  const fd=new FormData(); fd.append('file',file,file.name||'file'); Object.entries(fields).forEach(([k,v])=>v!=null&&v!==''&&fd.append(k,v));
  return (await api(FD_API+'files',{method:'POST',body:fd})).file;
}
async function fdBlob(id){ const r=await fetch(`${FD_API}files/get?id=${Number(id)}`,{headers:authH()}); if(!r.ok) throw new Error((await r.json().catch(()=>({}))).error||'The file could not be opened.'); return r.blob(); }
// Phone photos are large: made smaller here, which is quicker to send and enough for a screen or a page.
async function fdSmallPhoto(file){
  const url=URL.createObjectURL(file);
  try{ const p=await FDPdf.image(url).catch(()=>{ throw new Error(`${file.name}: this photo type cannot be used. Choose a JPG or PNG.`); }), s=Math.min(1,1600/Math.max(p.w,p.h)), c=document.createElement('canvas'); c.width=Math.round(p.w*s); c.height=Math.round(p.h*s);
    const x=c.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,c.width,c.height); x.drawImage(p.img,0,0,c.width,c.height);
    return new File([await new Promise(ok=>c.toBlob(ok,'image/jpeg',.84))],file.name.replace(/\.\w+$/,'')+'.jpg',{type:'image/jpeg'}); }
  finally{ URL.revokeObjectURL(url); }
}
// The window is opened in the click itself; a browser blocks one opened later.
async function fdOpen(id){ const w=window.open('','_blank'); try{ const u=URL.createObjectURL(await fdBlob(id)); if(w) w.location=u; else location.href=u; setTimeout(()=>URL.revokeObjectURL(u),6e4); }catch(e){ w?.close(); toast(e.message,'err'); } }
function fdSave(blob,name){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name.replace(/[\\/:*?"<>|]+/g,' ').trim()+'.pdf'; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),6e4); }
// Choose files with a button, or drop them on the area.
function pickFiles(accept,multiple,done){ const i=document.createElement('input'); i.type='file'; i.accept=accept; i.multiple=multiple; i.onchange=()=>i.files.length&&done([...i.files]); i.click(); }
function dropZone(el,done){
  let n=0; const has=e=>[...(e.dataTransfer?.types||[])].includes('Files');
  el.addEventListener('dragenter',e=>{ if(has(e)){ e.preventDefault(); n++; el.classList.add('over'); } });
  el.addEventListener('dragover',e=>{ if(has(e)) e.preventDefault(); });
  el.addEventListener('dragleave',()=>{ if(--n<=0){ n=0; el.classList.remove('over'); } });
  el.addEventListener('drop',e=>{ if(!has(e)) return; e.preventDefault(); e.stopPropagation(); n=0; el.classList.remove('over'); done([...e.dataTransfer.files],e); });
}
function sure(title,text,label){ return new Promise(ok=>{ const m=modal({title,body:`<p>${text}</p>`,foot:`<button class="btn" data-close>Keep it</button><button class="btn primary" data-yes>${label}</button>`,focus:'[data-close]'}); m.querySelector('[data-yes]').onclick=()=>{ ok(true); shut(m,true); }; const i=setInterval(()=>{ if(!m.isConnected){ clearInterval(i); ok(false); } },150); }); }

/* ── Send to a customer: nothing goes out before "Send" is pressed ── */
// files: several PDFs, one after another; the message goes with the first.   to: the customer already chosen.   done(lead id): after everything was sent
function sendDoc({name,blob,caption,files=[{name,blob}],to=null,done}){
  files=[...files]; let first=true; if(to&&!findLead(to)) to=null;
  const m=modal({title:`Send ${esc(name)}`,body:`<div class="field"><label for="sdQ">Customer</label><input id="sdQ" type="search" placeholder="Name or phone number" autocomplete="off"></div><div class="pick one" id="sdL"></div><div class="field"><label for="sdC">Message with the PDF${files.length>1?'s':''}</label><textarea id="sdC" rows="3">${esc(caption||name)}</textarea></div><div class="er" role="alert" style="color:var(--red)" id="sdE"></div>`,
    foot:'<button class="btn" data-close>Cancel</button><button class="btn primary" id="sdS" disabled>Choose a customer</button>',focus:'#sdQ'});
  const btn=m.querySelector('#sdS'), er=m.querySelector('#sdE'), list=()=>{ const q=lc(m.querySelector('#sdQ').value), L=leads.filter(l=>isOpen(l)||q||l.Id===to).filter(l=>!q||matches(l,q)).sort((a,b)=>(b.Id===to)-(a.Id===to)).slice(0,6); m.querySelector('#sdL').innerHTML=L.map(l=>`<label><input type="radio" name="sd" value="${l.Id}" ${to===l.Id?'checked':''}><span><b>${esc(leadName(l))}</b><br><span class="muted small">${esc([leadPhone(l),tripLine(tripOf(l))].filter(Boolean).join(' · '))}</span></span></label>`).join('')||'<p class="muted">No customer found.</p>'; };
  const ready=()=>{ btn.disabled=false; btn.textContent=`Send to ${leadName(findLead(to))}`; };
  list(); m.querySelector('#sdQ').oninput=list; if(to) ready();
  m.addEventListener('change',e=>{ if(e.target.name==='sd'){ to=Number(e.target.value); ready(); } });
  btn.onclick=async()=>{
    const l=findLead(to); btn.disabled=true; btn.textContent='Sending…'; er.textContent='';
    try{
      const row=await leadRow(to,'Id,ConversationID'); if(!row?.ConversationID) throw new Error(`${leadName(l)} has no WhatsApp chat yet. They must write to you first.`);
      const text=m.querySelector('#sdC').value.trim();
      while(files.length){
        const x=files[0], fd=new FormData(), f=await x.blob(); fd.append('conv_id',row.ConversationID); fd.append('lead_id',String(to)); fd.append('caption',first?text:x.name); fd.append('file',f,x.name.replace(/[^\w .()-]+/g,'').trim()+'.pdf');
        await api(WORKER+'/quote/send',{method:'POST',body:fd}); files.shift(); first=false;       // a second try sends only what is left
      }
      shut(m,true); toast(`${name} was sent to ${leadName(l)}`); done?.(to);
    }catch(e){ er.textContent=e.message; btn.disabled=false; btn.textContent=`Send to ${leadName(l)}`; }
  };
}
async function copyLink(link){ try{ await navigator.clipboard.writeText(link); toast('Link copied. It always opens the newest version.'); }catch(e){ modal({title:'Link',body:`<div class="field"><label for="cpL">Copy this link</label><input id="cpL" readonly value="${esc(link)}"></div>`}); } }

/* ── Documents ── */
let DOCS=null, docErr='', docQ='', docK='';
async function loadDocs(){ try{ DOCS=(await api(FD_API+'files')).list; docErr=''; }catch(e){ docErr=e.message; } if(page==='documents') renderDocuments(); }
const findDoc=id=>(DOCS||[]).find(f=>f.doc_id===id);
function renderDocuments(){
  if(!DOCS&&!docErr&&!renderDocuments.on){ renderDocuments.on=true; loadDocs().finally(()=>{ renderDocuments.on=false; }); }
  const q=lc(docQ), L=(DOCS||[]).filter(f=>(!docK||f.kind===docK)&&(!q||lc(f.name).includes(q)));
  const el=draw('documents',`${head('Documents','PDFs for customers and for your team','<button class="btn primary" data-act="docAdd">'+ic('plus')+'Add a PDF</button>')}
    <div class="drop" id="docDrop"><b>Drop PDF files here</b><span class="muted">or use the button above</span></div>
    <div class="filters keep"><input class="inp" type="search" id="docQ" placeholder="Document name" aria-label="Find a document" value="${esc(docQ)}"><select class="inp" id="docK" aria-label="Kind"><option value="">All kinds</option>${Object.entries(DOC_KIND).filter(([k])=>k!=='contract'||FDME.sees_money).map(([k,t])=>`<option value="${k}" ${k===docK?'selected':''}>${t}</option>`).join('')}</select></div>
    <div class="card">${docErr?`<div class="empty"><b>Documents could not be loaded</b>${esc(docErr)}<div><button class="btn" data-act="docReload">Try again</button></div></div>`:!DOCS?lines(4):L.map(f=>`<div class="li wrap"><div class="t"><b>${esc(f.name)}</b><span>${DOC_KIND[f.kind]||''} · version ${f.version} · ${kb(f.size)} · ${esc(fmtDate(f.at))} by ${esc(staffName(f.by))}</span></div><div class="acts-row">${f.link?`<button class="btn sm" data-act="docSend" data-id="${f.doc_id}">Send</button>`:''}<button class="btn sm" data-act="docOpen" data-id="${f.id}">Open</button><button class="btn sm" data-act="docMore" data-id="${f.doc_id}" aria-label="More for ${esc(f.name)}">More</button></div></div>`).join('')||(DOCS.length?emptyBox('Nothing found','Change the name or the kind.'):emptyBox('No documents yet','Add a brochure or any other PDF. Package and fare PDFs show here by themselves.'))}</div>`);
  if(!el) return;
  dropZone($('docDrop'),docAdd); $('docK').onchange=e=>{ docK=e.target.value; renderDocuments(); };
  $('docQ').oninput=e=>{ docQ=e.target.value; clearTimeout(renderDocuments.t); renderDocuments.t=setTimeout(()=>{ if(page!=='documents') return; renderDocuments(); const x=$('docQ'); x.focus(); x.setSelectionRange(x.value.length,x.value.length); },250); };
}
function docAdd(files){
  files=files.filter(f=>/pdf$/i.test(f.type)||/\.pdf$/i.test(f.name)); if(!files.length) return toast('Only PDF files can be added here','err');
  const one=files.length===1;
  formModal({title:one?'Add a document':`Add ${files.length} documents`,values:{n:one?files[0].name.replace(/\.pdf$/i,''):'',k:'brochure'},saveLabel:'Add',fields:[...(one?[{k:'n',label:'Name',req:true,span:true}]:[]),{k:'k',label:'Kind',type:'select',blank:false,span:true,options:Object.entries(DOC_KIND).filter(([k])=>!['package','umrah','fare','contract'].includes(k)),hint:'An internal document never gets a link for customers.'}],
    onSave:async v=>{ const left=[]; for(const f of files){ try{ await fdUpload(f,{kind:v.k,name:one?v.n:''}); }catch(e){ left.push(f); if(left.length===1) left.why=e.message; } } loadDocs(); if(left.length){ files=left; throw new Error(one?left.why:`Not added: ${left.map(f=>f.name).join(', ')}. ${left.why} Press Add to try these again.`); } toast(one?'Document added':`${files.length} documents added`); }});
}
const docReplace=id=>{ const f=findDoc(id); pickFiles('application/pdf,.pdf',false,async([x])=>{ if(!await sure('Replace this document?',`<b>${esc(x.name)}</b> becomes the current version of <b>${esc(f.name)}</b>. ${f.link?'Links you already sent will open the new version. ':''}The old version stays here.`,'Replace')) return; toast('Uploading…'); try{ await fdUpload(x,{doc_id:id}); toast('New version is now the current one'); }catch(e){ toast(`Not replaced: ${e.message}`,'err'); } loadDocs(); }); };
async function docMore(id){
  const f=findDoc(id); if(!f) return; const row=(act,icon,t,x='')=>`<button data-act="${act}" data-id="${esc(x||id)}">${ic(icon)}${t}</button>`;
  const m=modal({title:esc(f.name),body:`<div class="pick one">${row('docReplace','redo','Replace with a new version')}${f.link?row('docLink','doc','Copy the link for customers'):''}${row('docRename','list','Change the name')}${row('docRemove','x','Remove')}</div><h3>All versions</h3><div id="dmV">${lines(2)}</div>`});
  m.addEventListener('click',e=>{ if(e.target.closest('.pick [data-act]')) setTimeout(()=>shut(m,true)); });
  try{ const v=(await api(`${FD_API}files/versions?doc_id=${encodeURIComponent(id)}`)).list; m.querySelector('#dmV').innerHTML=v.map(x=>`<div class="li"><div class="t"><b>Version ${x.version}</b><span>${esc(fmtDT(x.at))} by ${esc(staffName(x.by))}</span></div>${x.current?pill('green','Current'):''}<button class="btn sm" data-act="docOpen" data-id="${x.id}">Open</button></div>`).join(''); }catch(e){ m.querySelector('#dmV').textContent=e.message; }
}

/* ── Policies ── */
let POL=null, polErr='';
async function loadPolicies(){ try{ POL=(await api(FD_API+'policies')).list; polErr=''; }catch(e){ polErr=e.message; } if(page==='policies') renderPolicies(); return POL; }
function renderPolicies(){
  if(!POL&&!polErr&&!renderPolicies.on){ renderPolicies.on=true; loadPolicies().finally(()=>{ renderPolicies.on=false; }); }
  draw('policies',`${head('Policies','Texts you can put in any package. Changing one here does not change packages that already use it.','<button class="btn primary" data-act="polEdit">'+ic('plus')+'New policy</button>')}
    ${polErr?`<div class="card"><div class="empty"><b>Policies could not be loaded</b>${esc(polErr)}<div><button class="btn" data-act="polReload">Try again</button></div></div></div>`:!POL?`<div class="card">${lines(4)}</div>`:POL.length?Object.entries(FDPdf.POLICY).map(([k,t])=>{ const L=POL.filter(p=>p.type===k); return L.length?`<div class="card"><div class="card-h"><h2>${t}</h2></div>${L.map(p=>`<div class="li wrap"><div class="t"><b>${esc(p.title)}</b><span>${esc(p.text.replace(/\n/g,' '))}</span></div><div class="acts-row"><button class="btn sm" data-act="polEdit" data-id="${p.id}">Change</button><button class="btn sm" data-act="polRemove" data-id="${p.id}">Remove</button></div></div>`).join('')}</div>`:''; }).join(''):`<div class="card">${emptyBox('No policies yet','Write your cancellation, refund or payment text once, then add it to a package with one click.','<button class="btn primary" data-act="polEdit">Write the first one</button>')}</div>`}`);
}
function polEdit(id){
  const p=(POL||[]).find(x=>x.id===Number(id))||{};
  formModal({title:p.id?'Change policy':'New policy',values:{type:p.type||'cancellation',title:p.title||'',text:p.text||''},fields:[{k:'type',label:'Type',type:'select',blank:false,options:Object.entries(FDPdf.POLICY)},{k:'title',label:'Title',req:true,ph:'Standard cancellation'},{k:'text',label:'Text',type:'textarea',req:true,span:true}],saveLabel:'Save policy',draft:p.id?'':'policy',
    onSave:async v=>{ await fdPost('policies',{...v,id:p.id}); await loadPolicies(); toast('Policy saved'); }});
}
const LB_ACTIONS={
  docAdd:()=>pickFiles('application/pdf,.pdf',true,docAdd), docReload:()=>{ docErr=''; DOCS=null; renderDocuments(); }, docOpen:d=>fdOpen(d.id), docMore:d=>docMore(d.id), docReplace:d=>docReplace(d.id), docLink:d=>copyLink(findDoc(d.id).link),
  docSend:d=>{ const f=findDoc(d.id); sendDoc({name:f.name,blob:()=>fdBlob(f.id)}); },
  docRename:d=>{ const f=findDoc(d.id); formModal({title:'Change the name',values:{n:f.name},fields:[{k:'n',label:'Name',req:true,span:true}],onSave:async v=>{ await fdPost('files/rename',{doc_id:d.id,name:v.n}); loadDocs(); }}); },
  docRemove:async d=>{ const f=findDoc(d.id); if(!await sure('Remove this document?',`<b>${esc(f.name)}</b> and its ${f.versions>1?`${f.versions} versions`:'file'} will be removed.${f.link?' Links you already sent will stop working.':''}`,'Remove')) return;
    try{ if(f.kind==='package'&&f.owner_id) await pkUnlink(f); if(f.kind==='umrah'){ await fdPost('umrah/unlink',{doc_id:d.id}); UMS=null; } if(f.kind==='fare'){ await fdPost('fares/unlink',{doc_id:d.id}); FARES=null; } await fdPost('files/remove',{doc_id:d.id}); if(f.kind==='contract') CONS=null; toast(`${f.name} was removed`); }catch(e){ toast(`Not removed: ${e.message}`,'err'); } loadDocs(); },
  polEdit:d=>polEdit(d.id), polReload:()=>{ polErr=''; POL=null; renderPolicies(); },
  polRemove:async d=>{ const p=POL.find(x=>x.id===Number(d.id)); if(!await sure('Remove this policy?',`<b>${esc(p.title)}</b> will be removed from this list. Packages that already use its text keep it.`,'Remove')) return; try{ await fdPost('policies',{id:p.id,remove:true}); toast('Policy removed'); }catch(e){ toast(e.message,'err'); } loadPolicies(); },
};
