/* ── 💼 Umrah Finance screens (Phase 2) — loaded by umrah-ops.html, shown only when Travel Agency →
   🧩 Modules → Umrah Finance is on (S.settings.finance_enabled). Uses umrah-ops.html's own helpers
   (S, api, esc, js, money, fdate, fdt, cap, toast, openModal, closeModal, fld, sel, formData,
   printDoc, exportRows, render, today, addDays). Server: /umrah-ops/fin/* (umrah-finance-routes.js).
   Bump ?v= on its <script> tag in umrah-ops.html when changing this file. ── */
const UF={agents:null, agentId:null, supId:null, rkind:'sales', rfrom:'', rto:'', hfrom:'', hto:''};
const ufOnUi=()=>!!S.settings?.finance_enabled;
const ufCanUi=k=>!!S.settings?.fin?.[k];
const UF_TABS=()=>ufOnUi()?[...(ufCanUi('agents_edit')?[['agents','🏢 B2B Agents']]:[]),...(ufCanUi('invoices')?[['invoices','🧾 Invoices']]:[]),...(ufCanUi('suppliers')?[['suppliers','🏭 Suppliers & Hamla']]:[]),...(ufCanUi('reports')?[['reports','📈 Reports']]:[])]:[];
async function ufAgents(force){ if(!UF.agents||force) UF.agents=(await api('GET','/umrah-ops/fin/agents')).agents; return UF.agents; }
// <select> of active agents for booking / visa forms ('' = walk-in customer).
async function ufAgentSelect(name,val){
  if(!ufOnUi()||!ufCanUi('agents_view')) return '';
  const list=(await ufAgents().catch(()=>[])).filter(a=>a.active||String(a.id)===String(val));
  return `<label class="f">B2B agent<select name="${name}"><option value="">— Direct customer —</option>${list.map(a=>`<option value="${a.id}"${String(a.id)===String(val)?' selected':''}>${esc(a.code)} · ${esc(a.name)}</option>`).join('')}</select></label>`;
}
async function ufView(tab){
  if(tab==='agents') return UF.agentId?ufAgentPage():ufAgentsPage();
  if(tab==='invoices') return ufInvoicesPage();
  if(tab==='suppliers') return UF.supId?ufSupplierPage():ufSuppliersPage();
  if(tab==='reports') return ufReportsPage();
  return '';
}
const pillInv=s=>`<span class="pill ${s==='paid'?'g':s==='cancelled'?'m':s==='partial'?'a':'r'}">${esc(cap(s))}</span>`;

/* ── dashboard cards ── */
async function ufDashboardCards(){
  if(!ufOnUi()||!ufCanUi('reports')) return '';
  const s=await api('GET','/umrah-ops/fin/summary').catch(()=>null); if(!s||s.b2b_receivable==null) return '';
  return `<button class="stat" onclick="go('agents')"><div class="l">B2B receivable</div><div class="v" style="font-size:18px">${esc(money(s.b2b_receivable))}</div><div class="s">${esc(money(s.b2b_uninvoiced))} not yet invoiced</div></button>
  <button class="stat${s.b2b_overdue?' bad':''}" onclick="go('reports',{}); UF.rkind='ageing'; render()"><div class="l">B2B overdue</div><div class="v" style="font-size:18px">${esc(money(s.b2b_overdue))}</div><div class="s">${s.agents_over_limit} agent${s.agents_over_limit===1?'':'s'} over credit limit</div></button>
  <button class="stat" onclick="go('suppliers')"><div class="l">Supplier payables</div><div class="v" style="font-size:18px">${esc(money(s.supplier_payable))}</div><div class="s">owed to suppliers &amp; Hamla</div></button>`;
}

/* ── agents ── */
async function ufAgentsPage(){
  const r=await api('GET','/umrah-ops/fin/agents?balances=1'); UF.agents=r.agents;
  return `<div class="row" style="margin-bottom:12px"><div><h2>B2B agents</h2><div class="sub" style="margin:0">Travel agents and corporate customers who buy on account and settle weekly or monthly.</div></div><span class="sp"></span><button class="btn p" onclick="ufAgentForm()">+ New agent</button></div>
  <div class="card">${r.agents.length?`<div class="tw"><table><thead><tr><th>Code</th><th>Agent</th><th>Terms</th><th>Credit limit</th><th>Balance</th><th>Not invoiced</th><th>Owes in total</th><th>Overdue</th><th></th></tr></thead><tbody>
  ${r.agents.map(a=>{ const over=a.credit_limit>0&&a.exposure>a.credit_limit; return `<tr class="click" onclick="UF.agentId=${a.id};render()"><td class="mono">${esc(a.code)}</td><td><b>${esc(a.name)}</b><div class="muted">${esc(a.contact||'')} ${esc(a.phone||'')}</div></td>
    <td>${a.payment_terms_days} days${a.allow_credit?'':' · <span class="pill m">cash</span>'}</td><td>${a.credit_limit?esc(money(a.credit_limit)):'—'}</td><td>${esc(money(a.balance))}</td><td>${esc(money(a.uninvoiced_total))}</td>
    <td><b style="color:${over?'var(--red)':'inherit'}">${esc(money(a.exposure))}</b>${over?' <span class="pill r">over limit</span>':''}</td><td>${a.overdue?`<span class="pill r">${esc(money(a.overdue))}</span>`:''}</td><td>${a.active?'':'<span class="pill m">inactive</span>'}</td></tr>`; }).join('')}</tbody></table></div>`:'<div class="empty">No agents yet.</div>'}</div>`;
}
function ufAgentForm(a){
  a=a||{payment_terms_days:30,allow_credit:true,active:true,rates:{}};
  const products=[...new Set([...(S.cfg.packages||[]),...(S.cfg.visa_types||[]),...Object.keys(a.rates||{})])];
  openModal(`<div class="mh"><h3>${a.id?'Edit agent':'New B2B agent'}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="agF"><div class="fg">
    ${fld('name','Company name',a.name)}${fld('code','Account code (auto if blank)',a.code)}${fld('contact','Contact person',a.contact)}${fld('phone','Phone / WhatsApp',a.phone)}${fld('email','Email',a.email,'email')}${fld('cr','CR number',a.cr)}
    ${fld('payment_terms_days','Payment terms (days)',a.payment_terms_days,'number','min="0"')}${fld('credit_limit','Credit limit (0 = none)',a.credit_limit,'number','min="0" step="0.01"')}${fld('opening_balance','Opening balance',a.opening_balance,'number','step="0.01"')}${fld('opening_date','Opening balance date',a.opening_date,'date')}${fld('account_manager','Account manager',a.account_manager)}
    <label class="f chk"><input type="checkbox" name="allow_credit"${a.allow_credit!==false?' checked':''}> Buys on credit (visas released and trips confirmed before payment)</label>
    <label class="f chk"><input type="checkbox" name="active"${a.active!==false?' checked':''}> Active</label>
    <label class="f wide">Billing address<input name="address" value="${esc(a.address||'')}"></label></div>
    <h3 style="margin-top:14px">Agreed rates (${esc(S.cfg.currency)}) — blank = normal price</h3><div class="fg" id="agRates">${products.map(p=>`<label class="f">${esc(p)}<input type="number" min="0" step="0.01" data-rate="${esc(p)}" value="${esc(a.rates?.[p]??'')}"></label>`).join('')}</div>
    <div class="err" id="agErr"></div></div><div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="ufSaveAgent(${a.id||0})">Save</button></div>`);
}
async function ufSaveAgent(id){
  const f=formData($('agF')); const rates={}; document.querySelectorAll('[data-rate]').forEach(i=>{ if(i.value!=='') rates[i.dataset.rate]=i.value; });
  try{ const r=await api(id?'PATCH':'POST','/umrah-ops/fin/agents',{...f,rates,...(id?{id}:{})}); closeModal(); UF.agents=null; toast('Agent saved'); UF.agentId=r.agent.id; render(); }catch(e){ $('agErr').textContent=e.message; }
}
async function ufAgentPage(){
  const r=await api('GET','/umrah-ops/fin/agent?id='+UF.agentId); UF.cur=r;
  const a=r.agent, over=a.credit_limit>0&&r.exposure>a.credit_limit;
  const openInv=r.invoices.filter(i=>i.status!=='cancelled'&&i.balance>0);
  return `<div class="row" style="margin-bottom:10px"><button class="btn sm" onclick="UF.agentId=null;render()">← All agents</button><span class="sp"></span>
    <button class="btn" onclick='ufAgentForm(${js(a)})'>✏️ Edit</button><button class="btn" onclick="ufSoaForm()">📄 Statement</button><button class="btn" onclick="ufReminder()">💬 Reminder</button>
    <button class="btn" onclick="ufCreditNoteForm()">Credit note</button><button class="btn p" onclick="ufReceiptForm()">+ Receive payment</button></div>
  <div class="card"><h2>${esc(a.name)} <span class="muted mono" style="font-size:14px">${esc(a.code)}</span></h2><div class="sub">${esc(a.contact||'')} ${esc(a.phone||'')} ${esc(a.email||'')} · terms ${a.payment_terms_days} days${a.cr?' · CR '+esc(a.cr):''}</div>
    <div class="grid" style="margin:0"><div class="stat" style="cursor:default"><div class="l">Balance (invoiced)</div><div class="v" style="font-size:18px">${esc(money(r.balance))}</div></div>
    <div class="stat" style="cursor:default"><div class="l">Not yet invoiced</div><div class="v" style="font-size:18px">${esc(money(r.uninvoiced_total))}</div></div>
    <div class="stat${over?' bad':''}" style="cursor:default"><div class="l">Owes in total / limit</div><div class="v" style="font-size:18px">${esc(money(r.exposure))}</div><div class="s">${a.credit_limit?'limit '+esc(money(a.credit_limit)):'no limit'}</div></div>
    ${r.unallocated.length?`<div class="stat warn" style="cursor:default"><div class="l">Received, not allocated</div><div class="v" style="font-size:18px">${esc(money(r.unallocated.reduce((s,u)=>s+u.unallocated,0)))}</div></div>`:''}</div></div>
  <div class="card"><div class="row" style="margin-bottom:8px"><h3 style="margin:0;flex:1">Not yet invoiced (${r.uninvoiced.length})</h3>
    ${r.uninvoiced.length?`<label class="f">Invoice date<input type="date" id="invDate" value="${today()}"></label><button class="btn p" onclick="ufCreateInvoice()">Create invoice from selected</button>`:''}</div>
    ${r.uninvoiced.length?`<div class="tw"><table><thead><tr><th><input type="checkbox" checked onchange="document.querySelectorAll('[data-uninv]').forEach(c=>c.checked=this.checked)"></th><th>Date</th><th>Ref</th><th>Item</th><th>Amount</th></tr></thead><tbody>
    ${r.uninvoiced.map(u=>`<tr><td><input type="checkbox" checked data-uninv="${u.type}:${u.id}"></td><td>${esc(fdate(u.date))}</td><td class="mono">${typeof lnk==='function'?lnk(u.ref,`gotoTarget('${u.type}',${u.id},'${esc(u.ref)}')`):esc(u.ref)}</td><td>${esc(u.label)}</td><td>${esc(money(u.amount))}</td></tr>`).join('')}</tbody></table></div>
    <div class="muted" style="font-size:12px;margin-top:6px">Tip: untick items to invoice one week or one month at a time. An item can only be on one invoice.</div>`:'<div class="muted">Everything is invoiced.</div>'}</div>
  <div class="card"><h3>Invoices</h3>${r.invoices.length?`<div class="tw"><table><thead><tr><th>No.</th><th>Date</th><th>Due</th><th>Total</th><th>Paid</th><th>Credited</th><th>Balance</th><th>Status</th><th></th></tr></thead><tbody>
    ${r.invoices.map(i=>`<tr><td class="mono">${esc(i.no)}</td><td>${esc(fdate(i.date))}</td><td>${esc(fdate(i.due_date))}${i.balance>0&&i.due_date<today()?' <span class="pill r">overdue</span>':''}</td><td>${esc(money(i.total))}</td><td>${esc(money(i.paid))}</td><td>${esc(money(i.credited))}</td><td><b>${esc(money(i.balance))}</b></td><td>${pillInv(i.status)}</td>
      <td style="white-space:nowrap"><button class="btn sm" onclick="ufPrintInvoice(${i.id})">🖨️ Invoice</button>${i.status!=='cancelled'&&!i.paid&&!i.credited?` <button class="btn sm d" onclick="ufCancelInvoice(${i.id})">Cancel</button>`:''}</td></tr>`).join('')}</tbody></table></div>`:'<div class="muted">No invoices yet.</div>'}</div>
  <div class="card"><h3>Receipts &amp; credit notes</h3>${r.receipts.length||r.credits.length?`<div class="tw"><table><tbody>
    ${r.receipts.map(p=>{ const un=r.unallocated.find(u=>u.id===p.id); return `<tr style="${p.reversed_at||p.kind==='reversal'?'color:var(--muted)':''}"><td class="mono">${esc(p.receipt_no)}</td><td>${esc(fdate(p.paid_on))}</td><td>${esc(p.kind==='reversal'?'Reversal':p.method)}</td><td>${esc(money(p.amount))}</td><td>${p.reversed_at?'<span class="pill m">reversed</span>':un?`<span class="pill a">${esc(money(un.unallocated))} unallocated</span> ${openInv.length?`<button class="btn sm" onclick="ufAllocateForm(${p.id},${un.unallocated})">Allocate</button>`:''}`:''}
      ${p.kind==='receipt'&&!p.reversed_at?` <button class="btn sm" onclick='printReceipt(${js({...p,...(p.data_json?JSON.parse(p.data_json):{}),customer:a.name,target_label:a.code})})'>Receipt</button>${S.can.reverse?` <button class="btn sm d" onclick="reversePay(${p.id})">Reverse</button>`:''}`:''}</td></tr>`; }).join('')}
    ${r.credits.map(c=>`<tr style="${c.status==='cancelled'?'color:var(--muted);text-decoration:line-through':''}"><td class="mono">${esc(c.no)}</td><td>${esc(fdate(c.date))}</td><td>Credit note${c.invoice_id?' · '+esc(r.invoices.find(i=>i.id===c.invoice_id)?.no||''):''} — ${esc(c.reason||'')}</td><td>${esc(money(c.amount))}</td><td>${c.status!=='cancelled'?`<button class="btn sm" onclick='ufPrintCreditNote(${js(c)})'>🖨️</button> <button class="btn sm d" onclick="ufCancelCn(${c.id})">Cancel</button>`:''}</td></tr>`).join('')}
    </tbody></table></div>`:'<div class="muted">None yet.</div>'}</div>`;
}
async function ufCreateInvoice(){
  const items=[...document.querySelectorAll('[data-uninv]:checked')].map(c=>{ const [type,id]=c.dataset.uninv.split(':'); return {type,id:Number(id)}; });
  if(!items.length) return toast('Tick at least one item.');
  try{ const r=await api('POST','/umrah-ops/fin/invoices',{agent_id:UF.agentId,items,date:$('invDate').value}); toast(`Invoice ${r.invoice.no} · ${money(r.invoice.total)}`); await render(); ufPrintInvoice(r.invoice.id); }catch(e){ toast(e.message,5000); }
}
async function ufCancelInvoice(id){ const why=prompt('Why cancel this invoice? Its items become available to invoice again.'); if(!why) return; try{ await api('POST','/umrah-ops/fin/invoices/cancel',{id,reason:why}); toast('Invoice cancelled'); render(); }catch(e){ toast(e.message,5000); } }
async function ufPrintInvoice(id){
  const r=await api('GET','/umrah-ops/fin/invoice?id='+id), i=r.invoice, a=r.agent||{};
  printDoc(`Tax invoice ${i.no}${i.status==='cancelled'?' (CANCELLED)':''}`,`<table><tr><th>Bill to</th><td><b>${esc(a.name)}</b> (${esc(a.code)})<br>${esc(a.address||'')}<br>${esc(a.contact||'')} ${esc(a.phone||'')}${a.cr?'<br>CR '+esc(a.cr):''}</td><th>Invoice no.</th><td>${esc(i.no)}<br>Date ${esc(fdate(i.date))}<br>Due ${esc(fdate(i.due_date))}${i.period_from?`<br>Period ${esc(fdate(i.period_from))} – ${esc(fdate(i.period_to))}`:''}</td></tr></table>
    <h3>Summary</h3><table><tr><th>Service</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Discount</th><th class="r">Total</th></tr>${(i.summary||[]).map(s=>`<tr><td>${esc(s.product)}</td><td class="r">${s.qty}</td><td class="r">${esc(money(s.rate))}</td><td class="r">${s.discount?esc(money(s.discount)):''}</td><td class="r">${esc(money(s.amount))}</td></tr>`).join('')}
    <tr><th colspan="4" class="r">Total</th><th class="r">${esc(money(i.total))}</th></tr></table><p><b>${esc(i.in_words)}</b></p>
    ${i.paid||i.credited?`<p>Paid ${esc(money(i.paid))} · Credited ${esc(money(i.credited))} · <b>Balance ${esc(money(i.balance))}</b></p>`:''}
    <h3>Details</h3><table><tr><th>Date</th><th>Ref</th><th>Name</th><th>Passport</th><th>Service</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Disc.</th><th class="r">Amount</th></tr>${(i.lines||[]).map(l=>`<tr><td>${esc(fdate(l.date))}</td><td>${esc(l.ref)}</td><td>${esc(l.name)}</td><td>${esc(l.passport||'')}</td><td>${esc(l.product)}</td><td class="r">${l.qty}</td><td class="r">${esc(money(l.rate))}</td><td class="r">${l.discount?esc(money(l.discount)):''}</td><td class="r">${esc(money(l.amount))}</td></tr>`).join('')}</table>
    ${i.notes?`<p>${esc(i.notes)}</p>`:''}`);
}
function ufPrintCreditNote(c){ const a=UF.cur?.agent||{}; printDoc(`Credit note ${c.no}`,`<table><tr><th>To</th><td>${esc(a.name||'')} (${esc(a.code||'')})</td><th>Date</th><td>${esc(fdate(c.date))}</td></tr><tr><th>Amount</th><td colspan="3"><b>${esc(money(c.amount))}</b> — ${esc(c.in_words||'')}</td></tr><tr><th>Reason</th><td colspan="3">${esc(c.reason||'')}</td></tr></table>`); }
async function ufCancelCn(id){ if(!confirm('Cancel this credit note?')) return; try{ await api('POST','/umrah-ops/fin/credit-notes/cancel',{id}); render(); }catch(e){ toast(e.message); } }
function ufAllocRows(amount){
  const open=UF.cur.invoices.filter(i=>i.status!=='cancelled'&&i.balance>0).sort((x,y)=>x.due_date.localeCompare(y.due_date));
  let left=Number(amount)||0;
  return open.map(i=>{ const take=Math.max(0,Math.min(left,i.balance)); left-=take; return `<tr><td class="mono">${esc(i.no)}</td><td>${esc(fdate(i.due_date))}</td><td>${esc(money(i.balance))}</td><td><input type="number" step="0.01" min="0" max="${i.balance}" data-alloc="${i.id}" value="${take?Math.round(take*100)/100:''}" style="max-width:130px"></td></tr>`; }).join('');
}
function ufReceiptForm(){
  openModal(`<div class="mh"><h3>Receive payment — ${esc(UF.cur.agent.name)}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="arF"><div class="fg">
    ${fld('amount','Amount','','number','min="0.01" step="0.01" oninput="$(\'arAlloc\').innerHTML=ufAllocRows(this.value)"')}${sel('method','Method','',S.cfg.payment_methods)}${fld('paid_on','Date',today(),'date')}${fld('bank','Bank account','')}${fld('reference','Reference','')}</div>
    <h3 style="margin-top:12px">Allocate to invoices (oldest first — change as needed)</h3><table><thead><tr><th>Invoice</th><th>Due</th><th>Open</th><th>Allocate</th></tr></thead><tbody id="arAlloc">${ufAllocRows(0)}</tbody></table>
    <div class="muted" style="font-size:12px;margin-top:6px">Anything not allocated stays on the account as a credit you can allocate later.</div><div class="err" id="arErr"></div></div>
    <div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="ufSaveReceipt()">Save &amp; print receipt</button></div>`,true);
}
async function ufSaveReceipt(){
  const f=formData($('arF')); const allocations=[...document.querySelectorAll('[data-alloc]')].map(i=>({invoice_id:Number(i.dataset.alloc),amount:i.value})).filter(a=>Number(a.amount)>0);
  try{ const r=await api('POST','/umrah-ops/fin/agent-receipts',{...f,agent_id:UF.agentId,allocations}); closeModal(); toast(`Receipt ${r.payment.receipt_no}${r.unallocated?` · ${money(r.unallocated)} on account`:''}`); printReceipt({...r.payment,customer:UF.cur.agent.name}); render(); }catch(e){ $('arErr').textContent=e.message; }
}
function ufAllocateForm(pid,amount){
  openModal(`<div class="mh"><h3>Allocate ${esc(money(amount))}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb"><table><thead><tr><th>Invoice</th><th>Due</th><th>Open</th><th>Allocate</th></tr></thead><tbody>${ufAllocRows(amount)}</tbody></table><div class="err" id="alErr"></div></div>
    <div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="ufSaveAlloc(${pid})">Allocate</button></div>`,true);
}
async function ufSaveAlloc(pid){ const allocations=[...document.querySelectorAll('[data-alloc]')].map(i=>({invoice_id:Number(i.dataset.alloc),amount:i.value})).filter(a=>Number(a.amount)>0);
  try{ await api('POST','/umrah-ops/fin/allocate',{payment_id:pid,allocations}); closeModal(); render(); }catch(e){ $('alErr').textContent=e.message; } }
function ufCreditNoteForm(){
  const inv=UF.cur.invoices.filter(i=>i.status!=='cancelled'&&i.balance>0);
  openModal(`<div class="mh"><h3>Credit note — ${esc(UF.cur.agent.name)}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="cnF"><div class="fg">
    ${sel('invoice_id','Against invoice','',[['','— On account —'],...inv.map(i=>[i.id,`${i.no} (open ${money(i.balance)})`])])}${fld('amount','Amount','','number','min="0.01" step="0.01"')}${fld('date','Date',today(),'date')}<label class="f wide">Reason<input name="reason"></label></div><div class="err" id="cnErr"></div></div>
    <div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="ufSaveCn()">Issue credit note</button></div>`,true);
}
async function ufSaveCn(){ try{ const r=await api('POST','/umrah-ops/fin/credit-notes',{...formData($('cnF')),agent_id:UF.agentId}); closeModal(); toast(`Credit note ${r.credit_note.no}`); render(); }catch(e){ $('cnErr').textContent=e.message; } }
function ufSoaForm(){
  openModal(`<div class="mh"><h3>Statement of account</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb"><div class="fg">
    <label class="f">From<input type="date" id="soaFrom" value="${today().slice(0,8)}01"></label><label class="f">To<input type="date" id="soaTo" value="${today()}"></label></div><div id="soaOut" style="margin-top:12px"></div></div>
    <div class="mf"><button class="btn" onclick="ufSoa('xlsx')">⬇️ Excel</button><button class="btn" onclick="ufSoa('print')">🖨️ Print / PDF</button><button class="btn p" onclick="ufSoa('show')">Show</button></div>`);
  ufSoa('show');
}
async function ufSoa(mode){
  const r=await api('GET',`/umrah-ops/fin/soa?agent_id=${UF.agentId}&from=${$('soaFrom').value}&to=${$('soaTo').value}`);
  const rows=[[r.from||'','','Opening balance','','','',r.opening],...r.rows.map(t=>[t.date,t.ref,t.detail,cap(t.type.replace('_',' ')),t.debit||'',t.credit||'',t.balance]),[r.to,'','Period totals / closing balance','',r.debit,r.credit,r.closing]];
  const cols=['Date','Ref','Transaction','Type','Debit','Credit','Balance'];
  const ageing=r.buckets.map(([k,l])=>`<td>${esc(l)}<br><b>${esc(money(r.ageing[k]))}</b></td>`).join('');
  const html=`<table><thead><tr>${cols.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(x=>`<tr>${x.map((v,i)=>`<td${i>3?' style="text-align:right"':''}>${esc(typeof v==='number'?money(v):v)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p><b>Closing balance: ${esc(money(r.closing))} (${esc(r.closing_words)})</b></p><table><tr>${ageing}</tr></table>${r.uninvoiced_total?`<p>Not yet invoiced: ${esc(money(r.uninvoiced_total))}</p>`:''}`;
  if(mode==='show') $('soaOut').innerHTML=html;
  else if(mode==='print') printDoc(`Statement of account — ${r.agent.name} (${r.agent.code})`,`<p>${esc(fdate(r.from||''))} – ${esc(fdate(r.to))}</p>`+html);
  else exportRows(`SOA-${r.agent.code}-${r.to}`,`Statement ${r.agent.name} ${r.from} – ${r.to}`,cols,[...rows,['','','Closing in words: '+r.closing_words,'','','','']],'xlsx');
}
function ufReminder(){
  const a=UF.cur.agent, overdue=UF.cur.invoices.filter(i=>i.balance>0&&i.due_date<today());
  const ph=String(a.phone||'').replace(/\D/g,'');
  const msg=`Dear ${a.contact||a.name}, a gentle reminder from ${S.settings.business?.name||'us'}: your account balance is ${money(UF.cur.balance)}${overdue.length?`, of which ${money(overdue.reduce((s,i)=>s+i.balance,0))} is overdue (${overdue.map(i=>i.no).join(', ')})`:''}. Kindly arrange payment. Thank you.`;
  if(!ph){ navigator.clipboard?.writeText(msg); return toast('No phone on this agent — the message is copied.'); }
  window.open(`https://wa.me/${ph}?text=${encodeURIComponent(msg)}`,'_blank');
}

/* ── invoices (all agents) ── */
async function ufInvoicesPage(){
  const r=await api('GET','/umrah-ops/fin/invoices');
  return `<h2>Invoices</h2><div class="sub">Create invoices from an agent's page (🏢 B2B Agents → agent → Not yet invoiced).</div>
  <div class="card">${r.invoices.length?`<div class="tw"><table><thead><tr><th>No.</th><th>Agent</th><th>Date</th><th>Due</th><th>Total</th><th>Balance</th><th>Status</th><th></th></tr></thead><tbody>
  ${r.invoices.map(i=>`<tr><td class="mono">${esc(i.no)}</td><td><a href="#" onclick="go('agents');UF.agentId=${i.agent_id};render();return false">${esc(i.agent_name)}</a></td><td>${esc(fdate(i.date))}</td><td>${esc(fdate(i.due_date))}${i.balance>0&&i.due_date<today()?' <span class="pill r">overdue</span>':''}</td><td>${esc(money(i.total))}</td><td>${esc(money(i.balance))}</td><td>${pillInv(i.status)}</td><td><button class="btn sm" onclick="ufPrintInvoice(${i.id})">🖨️</button></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">No invoices yet.</div>'}</div>`;
}

/* ── suppliers & Hamla ── */
async function ufSuppliersPage(){
  const from=UF.hfrom||today().slice(0,8)+'01', to=UF.hto||addDays(today(),60);
  const [r,h]=await Promise.all([api('GET','/umrah-ops/fin/suppliers'),api('GET',`/umrah-ops/fin/hamla?from=${from}&to=${to}`)]);
  UF.sups=r.suppliers; UF.cats=r.categories; UF.kinds=r.kinds;
  const hamlaSups=r.suppliers.filter(s=>s.type==='hamla'&&s.active);
  return `<div class="row" style="margin-bottom:12px"><div><h2>Suppliers</h2><div class="sub" style="margin:0">Visa providers, Al Manaseek / Hamla, hotels, buses. Bills tagged to a trip are that trip's actual costs.</div></div><span class="sp"></span><button class="btn p" onclick="ufSupForm()">+ New supplier</button></div>
  <div class="card">${r.suppliers.length?`<div class="tw"><table><thead><tr><th>Supplier</th><th>Type</th><th>Opening</th><th>Bills</th><th>Paid</th><th>Credits</th><th>Balance owed</th></tr></thead><tbody>
  ${r.suppliers.map(s=>`<tr class="click" onclick="UF.supId=${s.id};render()"><td><b>${esc(s.name)}</b>${s.active?'':' <span class="pill m">inactive</span>'}<div class="muted">${esc(s.phone||'')}</div></td><td>${esc(cap(s.type))}</td><td>${esc(money(s.opening))}</td><td>${esc(money(s.bills))}</td><td>${esc(money(s.paid))}</td><td>${esc(money(s.credits))}</td><td><b>${esc(money(s.balance))}</b></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">No suppliers yet.</div>'}</div>
  <div class="card"><div class="row" style="margin-bottom:8px"><h3 style="margin:0;flex:1">Hamla settlement</h3><label class="f">Trips from<input type="date" value="${from}" onchange="UF.hfrom=this.value;render()"></label><label class="f">To<input type="date" value="${to}" onchange="UF.hto=this.value;render()"></label>
    <button class="btn" onclick='exportRows("hamla-${from}-${to}","Hamla settlement ${from} – ${to}",["Date","Trip","Package","Hamla","Basis","Own pax","Rate","Due","Billed","Paid","Balance"],${js(h.rows.map(x=>[x.depart_date,x.code,x.package,x.hamla,x.basis,x.pax,x.rate,x.due,x.billed,x.paid,x.balance]).concat([["Total","","","","",h.totals.pax,"",h.totals.due,h.totals.billed,h.totals.paid,h.totals.balance]]))},"xlsx")'>⬇️ Excel</button></div>
    ${h.rows.length?`<div class="tw"><table><thead><tr><th>Date</th><th>Trip</th><th>Hamla</th><th>Own pax</th><th>Rate</th><th>Due</th><th>Billed</th><th>Paid</th><th>Balance</th><th></th></tr></thead><tbody>
    ${h.rows.map(x=>`<tr><td>${esc(fdate(x.depart_date))}</td><td>${esc(x.code)} ${esc(x.package)}</td><td>${esc(x.hamla)}</td><td>${x.pax}</td><td>${esc(money(x.rate))} ${x.basis}</td><td><b>${esc(money(x.due))}</b></td><td>${esc(money(x.billed))}</td><td>${esc(money(x.paid))}</td><td>${esc(money(x.balance))}</td>
      <td>${x.to_bill>0&&hamlaSups.length?`<select id="hs${x.departure_id}" style="width:auto">${hamlaSups.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select> <button class="btn sm p" onclick="ufPostHamla(${x.departure_id})">Post bill ${esc(money(x.to_bill))}</button>`:x.to_bill>0?'<span class="muted">add a Hamla-type supplier</span>':''}</td></tr>`).join('')}
    <tr style="font-weight:700"><td colspan="3">Total</td><td>${h.totals.pax}</td><td></td><td>${esc(money(h.totals.due))}</td><td>${esc(money(h.totals.billed))}</td><td>${esc(money(h.totals.paid))}</td><td>${esc(money(h.totals.balance))}</td><td></td></tr></tbody></table></div>`:'<div class="muted">No trips in this period.</div>'}</div>`;
}
async function ufPostHamla(depId){ try{ const r=await api('POST','/umrah-ops/fin/hamla/post',{departure_id:depId,supplier_id:$('hs'+depId).value}); toast(`Bill ${r.no} · ${money(r.amount)}`); render(); }catch(e){ toast(e.message,5000); } }
function ufSupForm(s){
  s=s||{type:'other',active:true};
  openModal(`<div class="mh"><h3>${s.id?'Edit supplier':'New supplier'}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="supF"><div class="fg">
    ${fld('name','Name',s.name)}${sel('type','Type',s.type,['visa','hamla','hotel','bus','guide','ziyarah','other'].map(t=>[t,cap(t)]))}${fld('contact','Contact',s.contact)}${fld('phone','Phone',s.phone)}${fld('email','Email',s.email)}${fld('opening_balance','Opening balance owed',s.opening_balance,'number','step="0.01"')}
    <label class="f chk"><input type="checkbox" name="active"${s.active!==false?' checked':''}> Active</label></div><div class="err" id="supErr"></div></div>
    <div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="ufSaveSup(${s.id||0})">Save</button></div>`,true);
}
async function ufSaveSup(id){ try{ await api(id?'PATCH':'POST','/umrah-ops/fin/suppliers',{...formData($('supF')),...(id?{id}:{})}); closeModal(); render(); }catch(e){ $('supErr').textContent=e.message; } }
async function ufSupplierPage(){
  const r=await api('GET','/umrah-ops/fin/supplier?id='+UF.supId); const s=r.supplier; UF.cats=r.categories; UF.kinds=r.kinds;
  const cat=new Map(r.categories);
  return `<div class="row" style="margin-bottom:10px"><button class="btn sm" onclick="UF.supId=null;render()">← All suppliers</button><span class="sp"></span><button class="btn" onclick='ufSupForm(${js(s)})'>✏️ Edit</button>
    ${['bill','payment','advance','credit'].map(k=>`<button class="btn${k==='bill'?' p':''}" onclick="ufTxnForm('${k}')">+ ${esc(r.kinds[k])}</button>`).join('')}</div>
  <div class="card"><h2>${esc(s.name)} <span class="pill">${esc(cap(s.type))}</span></h2><div class="grid" style="margin:10px 0 0">${[['Opening',s.opening],['Bills',s.bills],['Paid / advances',s.paid],['Credits',s.credits],['Balance owed',s.balance]].map(([l,v])=>`<div class="stat" style="cursor:default"><div class="l">${l}</div><div class="v" style="font-size:18px">${esc(money(v))}</div></div>`).join('')}</div></div>
  <div class="card">${r.txns.length?`<div class="tw"><table><thead><tr><th>Date</th><th>No.</th><th>Kind</th><th>Category / trip</th><th>Reference</th><th>Amount</th><th>Balance</th><th></th></tr></thead><tbody>
  ${r.txns.map(t=>`<tr style="${t.reversed_at?'color:var(--muted);text-decoration:line-through':''}"><td>${esc(fdate(t.date))}</td><td class="mono">${esc(t.no)}</td><td>${esc(r.kinds[t.kind])}</td><td>${esc(cat.get(t.category)||'')}${t.departure?'<div class="muted">'+esc(t.departure)+'</div>':''}</td><td>${esc(t.method||'')} ${esc(t.reference||'')}<div class="muted">${esc(t.note||'')}</div></td>
    <td>${t.kind==='bill'?'':'− '}${esc(money(t.amount))}</td><td>${esc(money(t.running))}</td><td>${t.reversed_at?'':`<button class="btn sm d" onclick="ufReverseTxn(${t.id})">Reverse</button>`}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">No entries yet.</div>'}</div>`;
}
async function ufTxnForm(kind,preset={}){
  const deps=(await api('GET',`/umrah-ops/overview?from=${addDays(today(),-365)}&to=${addDays(today(),365)}`)).departures;
  openModal(`<div class="mh"><h3>${esc(UF.kinds[kind])}${preset.supplier_name?' — '+esc(preset.supplier_name):''}</h3><button class="btn sm" onclick="closeModal()">✕</button></div><div class="mb" id="txF"><div class="fg">
    ${fld('amount','Amount',preset.amount||'','number','min="0.01" step="0.01"')}${fld('date','Date',today(),'date')}
    ${sel('category',kind==='bill'?'Cost category':'Category (optional)',preset.category||(kind==='bill'?'bus':''),[...(kind==='bill'?[]:[['','—']]),...UF.cats])}
    ${sel('departure_id','Trip (blank = not a trip cost)',preset.departure_id||'',[['','—'],...deps.map(d=>[d.id,`${d.depart_date} ${d.package} ${d.code||''}`])])}
    ${kind!=='bill'?sel('method','Method','',S.cfg.payment_methods):''}${fld('reference','Bill / reference no.','')}<label class="f wide">Note<input name="note"></label></div>
    <div class="muted" style="font-size:12px;margin-top:6px">Bills tagged to a trip replace that trip's estimated cost for the same group, so nothing is counted twice. Overheads go to the monthly P&amp;L only.</div><div class="err" id="txErr"></div></div>
    <div class="mf"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="ufSaveTxn('${kind}',${preset.supplier_id||UF.supId})">Save</button></div>`,true);
}
async function ufSaveTxn(kind,sid){ try{ await api('POST','/umrah-ops/fin/supplier-txns',{...formData($('txF')),kind,supplier_id:sid}); closeModal(); toast('Saved'); render(); }catch(e){ $('txErr').textContent=e.message; } }
async function ufReverseTxn(id){ const why=prompt('Reason for reversing this entry? It stays on record.'); if(!why) return; try{ await api('POST','/umrah-ops/fin/supplier-txns/reverse',{id,reason:why}); render(); }catch(e){ toast(e.message); } }

/* ── trip P&L card on a departure ── */
async function ufTripCard(depId){
  if(!ufOnUi()||!ufCanUi('reports')) return '';
  const r=await api('GET','/umrah-ops/fin/trip?departure_id='+depId).catch(()=>null); if(!r) return '';
  return `<div class="card"><div class="row" style="margin-bottom:8px"><h3 style="margin:0;flex:1">💼 Trip profitability</h3>${ufCanUi('supplier_txns')?`<button class="btn sm" onclick="go('suppliers')">Add cost bills in Suppliers</button>`:''}</div>
    <div class="tw"><table><thead><tr><th>Cost</th><th>Estimated</th><th>Actual (bills)</th><th>Used</th></tr></thead><tbody>
    <tr><td><b>Sales</b> (${r.pax} pax, ${r.visas} visas)</td><td colspan="3"><b>${esc(money(r.sales))}</b></td></tr>
    ${r.rows.map(x=>`<tr><td>${esc(x.label)}</td><td>${esc(money(x.estimate))}</td><td>${x.actual==null?'—':esc(money(x.actual))}</td><td>${esc(money(x.used))} <span class="pill ${x.source==='actual'?'g':'m'}">${x.source}</span></td></tr>`).join('')}
    <tr style="font-weight:700"><td>Gross profit</td><td>${esc(money(r.estimated_profit))}</td><td></td><td>${esc(money(r.profit))}</td></tr></tbody></table></div>
    ${(r.payables||[]).length?`<h3 style="margin-top:12px">Owed to suppliers for this trip</h3><div class="tw" id="tripPayables"><table><thead><tr><th>Supplier</th><th>Billed</th><th>Paid</th><th>Credits</th><th>Still owed</th></tr></thead><tbody>
      ${r.payables.map(x=>`<tr><td>${typeof lnk==='function'?lnk(x.supplier,`go('suppliers');UF.supId=${x.supplier_id};render()`):esc(x.supplier)}</td><td>${esc(money(x.billed))}</td><td>${esc(money(x.paid))}</td><td>${esc(money(x.credits))}</td><td><b style="color:${x.owed>0?'var(--red)':'var(--green)'}">${esc(money(x.owed))}</b></td></tr>`).join('')}
      <tr style="font-weight:700"><td>Total</td><td>${esc(money(r.payables.reduce((s,x)=>s+x.billed,0)))}</td><td>${esc(money(r.payables.reduce((s,x)=>s+x.paid,0)))}</td><td>${esc(money(r.payables.reduce((s,x)=>s+x.credits,0)))}</td><td>${esc(money(r.payables.reduce((s,x)=>s+x.owed,0)))}</td></tr></tbody></table></div>`:''}
    <div class="muted" style="font-size:12px;margin-top:6px">Hamla due: ${esc(money(r.hamla.due))} (${r.hamla.basis==='per pax'?`${r.hamla.pax} × ${esc(money(r.hamla.rate))}`:'per trip'}).${r.bills.length?' Bills: '+r.bills.filter(b=>!b.reversed_at).map(b=>`${esc(b.no)} ${esc(b.supplier)} ${esc(money(b.amount))}`).join(' · '):''}</div></div>`;
}

/* ── reports ── */
const UF_REPORTS=[['sales','Daily sales'],['collections','Daily collections'],['receivables','Receivables'],['ageing','B2B ageing'],['payables','Supplier payables'],['expenses','Supplier bills & payments'],['refunds','Refund register'],['trips','Trip profitability'],['pnl','Monthly P&L'],['staff','Sales performance']];
async function ufReportsPage(){
  const from=UF.rfrom||today().slice(0,8)+'01', to=UF.rto||today();
  let rep;
  if(UF.rkind==='ageing'){ const a=await api('GET','/umrah-ops/fin/ageing'); rep={title:`B2B receivables ageing at ${today()}`, columns:['Code','Agent','Phone','Credit limit','Balance','Not invoiced','On account',...a.buckets.map(b=>b[1])], rows:a.rows.map(x=>[x.code,x.name,x.phone,x.credit_limit,x.balance,x.uninvoiced,x.unallocated,...a.buckets.map(b=>x[b[0]])])}; }
  else rep=await api('GET',`/umrah-ops/fin/report?kind=${UF.rkind}&from=${from}&to=${to}`);
  UF.rep=rep;
  const fmt=v=>typeof v==='number'?money(v):v;
  return `<div class="row" style="margin-bottom:12px"><div><h2>Reports</h2><div class="sub" style="margin:0">From live bookings, visas, receipts and supplier entries. Export to Excel for your accountant.</div></div><span class="sp"></span>
    <label class="f">Report<select onchange="UF.rkind=this.value;render()">${UF_REPORTS.map(([k,l])=>`<option value="${k}"${k===UF.rkind?' selected':''}>${l}</option>`).join('')}</select></label>
    <label class="f">From<input type="date" value="${from}" onchange="UF.rfrom=this.value;render()"></label><label class="f">To<input type="date" value="${to}" onchange="UF.rto=this.value;render()"></label>
    <button class="btn p" onclick="exportRows('${UF.rkind}-${from}-${to}',UF.rep.title,UF.rep.columns,UF.rep.rows,'xlsx')">⬇️ Excel</button><button class="btn" onclick="exportRows('${UF.rkind}-${from}-${to}',UF.rep.title,UF.rep.columns,UF.rep.rows,'print')">🖨️</button></div>
  <div class="card"><h3>${esc(rep.title)}</h3>${rep.rows.length?`<div class="tw"><table><thead><tr>${rep.columns.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rep.rows.map(r=>`<tr${r[0]==='Total'||r[5]==='Total'?' style="font-weight:700"':''}>${r.map(v=>`<td>${esc(fmt(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<div class="empty">Nothing in this period.</div>'}</div>`;
}
