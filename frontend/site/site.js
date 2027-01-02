// Shared by the landing page (index.html) and the plan pages.
//  1. Sign-up without leaving the page: one email field → the Worker's POST /signup → "check your
//     inbox" in place. Any link with data-signup opens the same one-field dialog; its href still
//     works if this script doesn't load.
//  2. The mascot guide: the words of each section's explanation light up as it scrolls past.
//  3. The scroll progress bar.
(function(){
  const WORKER='https://leadvyne-api-proxy.leadvyne.workers.dev';
  const APP='https://app.leadvyne.com/dashboard.html';
  const reduce=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PLANS={basic:'Broadcast',standard:'AI Starter',business_intelligence:'AI Pro (Travel CRM)',marketing_pro:'Enterprise'};
  const el=(tag,cls,text)=>{ const n=document.createElement(tag); if(cls) n.className=cls; if(text) n.textContent=text; return n; };

  /* ── Sign-up ── */
  const TYPOS={'gmial.com':'gmail.com','gmai.com':'gmail.com','gmal.com':'gmail.com','gmail.co':'gmail.com','gmail.con':'gmail.com','gamil.com':'gmail.com','gnail.com':'gmail.com',
    'yaho.com':'yahoo.com','yahoo.con':'yahoo.com','hotmial.com':'hotmail.com','hotmail.con':'hotmail.com','outlok.com':'outlook.com','outlook.con':'outlook.com'};
  const INBOX={'gmail.com':['Open Gmail','https://mail.google.com/'],'yahoo.com':['Open Yahoo Mail','https://mail.yahoo.com/'],
    'outlook.com':['Open Outlook','https://outlook.live.com/mail/'],'hotmail.com':['Open Outlook','https://outlook.live.com/mail/'],'live.com':['Open Outlook','https://outlook.live.com/mail/']};
  const domainOf=e=>e.split('@').pop().toLowerCase();

  function done(form,msg,email){
    const box=el('div','signup-done'); box.setAttribute('role','status');
    const img=el('img'); img.src='site/mascot-small.webp'; img.alt=''; img.width=64; img.height=75;
    const tx=el('div'), h=el('b','','Check your inbox'); h.tabIndex=-1;
    tx.append(h, el('span','','We sent a link to '+email+'. Open it to set your password and you’re in. Not there after a minute? Look in spam.'));
    const inbox=INBOX[domainOf(email)];
    if(inbox){ const a=el('a','',inbox[0]+' →'); a.href=inbox[1]; a.target='_blank'; a.rel='noopener'; tx.append(a); }
    box.append(img,tx);
    msg.textContent=''; form.replaceWith(box); h.focus({preventScroll:true});
  }

  function wire(form){
    const input=form.querySelector('input[type=email]'), btn=form.querySelector('button[type=submit]');
    const msg=form.parentElement.querySelector('.signup-msg'), label=btn.textContent;
    let checked='';
    const say=(text,err)=>{ msg.className='signup-msg'+(err?' err':''); msg.textContent=text; };
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      if(btn.disabled) return;
      const email=input.value.trim();
      if(!email) return;
      const fix=TYPOS[domainOf(email)];
      if(fix&&checked!==email){           // asked once; pressing the button again keeps what was typed
        checked=email;
        const right=email.slice(0,email.lastIndexOf('@')+1)+fix;
        say('Did you mean ',true);
        const b=el('button','',right); b.type='button';
        b.onclick=()=>{ input.value=right; form.requestSubmit(); };
        msg.append(b,'?');
        return;
      }
      btn.disabled=true; btn.textContent='Creating your account…'; say('');
      let r;
      try{ r=await fetch(WORKER+'/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})}); }
      catch(err){                         // this address isn't allowed to call the Worker, or no connection: let the app do it
        location.href=APP+'?autoSignup=1&email='+encodeURIComponent(email); return;
      }
      const data=await r.json().catch(()=>({}));
      if(r.ok&&!data.error){ done(form,msg,email); return; }
      btn.disabled=false; btn.textContent=label;
      if(r.status===409){
        say('You already have an account with this email. ',true);
        const a=el('a','','Sign in'); a.href=APP; msg.append(a);
      } else if(r.status===429) say('Too many tries from this connection. Please try again in an hour.',true);
      else say(data.error||'That didn’t work. Please try again.',true);
    });
  }
  document.querySelectorAll('form.signup-form').forEach(wire);

  let dlg, planLine;
  function openSignup(plan){
    if(!dlg){
      dlg=el('dialog','su-dialog'); dlg.setAttribute('aria-labelledby','suTitle');
      dlg.innerHTML='<button type="button" class="su-x" aria-label="Close">×</button><div class="su-in">'
        +'<img class="su-face" src="site/mascot.webp" width="104" height="122" alt="">'
        +'<h2 id="suTitle">Start free with your email</h2><p class="su-plan"></p>'
        +'<form class="signup-form"><input type="email" class="signup-input" placeholder="you@business.com" required autocomplete="email" aria-label="Your email"><button type="submit" class="btn-primary">Create my account</button></form>'
        +'<div class="signup-msg" aria-live="polite"></div><p class="su-foot">Already have an account? <a href="'+APP+'">Sign in</a></p></div>';
      document.body.append(dlg);
      planLine=dlg.querySelector('.su-plan');
      wire(dlg.querySelector('form'));
      dlg.querySelector('.su-x').onclick=()=>dlg.close();
      dlg.addEventListener('click',e=>{ if(e.target===dlg) dlg.close(); });
    }
    planLine.textContent='We’ll email you a link to set your password. No credit card.'
      +(PLANS[plan]?' You can choose '+PLANS[plan]+' in Settings → Billing once you’re in.':'');
    dlg.showModal();
    const i=dlg.querySelector('input'); if(i) i.focus();
  }
  if(window.HTMLDialogElement) document.addEventListener('click',e=>{
    const a=e.target.closest('a[data-signup]');
    if(!a||e.ctrlKey||e.metaKey||e.shiftKey) return;
    e.preventDefault(); openSignup(a.dataset.signup);
  });

  /* ── Scroll: guides + progress ── */
  const bar=document.querySelector('.scroll-bar');
  const guides=reduce?[]:[...document.querySelectorAll('.guide p')].map(p=>{
    const words=p.textContent.trim().split(/\s+/); p.textContent='';
    const spans=words.map((w,i)=>{ const s=el('span','w',w); p.append(s, i<words.length-1?' ':''); return s; });
    return {p,spans,g:p.parentElement,n:0};
  });
  let queued=false;
  function paint(){
    queued=false;
    const vh=innerHeight, max=document.documentElement.scrollHeight-vh;
    if(bar) bar.style.transform='scaleX('+(max>0?Math.min(1,scrollY/max):0)+')';
    const atEnd=scrollY>=max-2;
    for(const g of guides){
      if(g.n===g.spans.length) continue;             // once explained it stays readable
      const r=g.p.getBoundingClientRect();
      const part=atEnd?1:(vh*.92-r.top)/(vh*.38);     // starts near the bottom edge, done just above the middle
      const n=Math.max(g.n,Math.min(g.spans.length,Math.ceil(part*g.spans.length)));
      for(let i=g.n;i<n;i++) g.spans[i].classList.add('lit');
      if(n>0&&!g.n) g.g.classList.add('said');
      g.n=n;
    }
  }
  const ask=()=>{ if(!queued){ queued=true; requestAnimationFrame(paint); } };
  addEventListener('scroll',ask,{passive:true}); addEventListener('resize',ask); paint();
})();
