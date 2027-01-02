// Tests only: WhatsApp's template list, in memory (kmc-templates.test.js, frontend/tests/kmc.spec.js).
export function fakeMeta(list=[]){
  const posts=[]; let next=100, down='';
  const res=(d,s=200)=>new Response(JSON.stringify(d),{status:s});
  const fetch=async(url,o={})=>{
    const u=new URL(url), path=u.pathname.replace(/^\/v[\d.]+\//,'');
    if(u.hostname!=='graph.facebook.com') throw new Error('unexpected '+url);
    if(down) return res({error:{message:down}},400);
    const b=o.body?JSON.parse(o.body):null; if(b) posts.push({path,b});
    if(path==='W1/message_templates'){
      if(!b){ const n=u.searchParams.get('name'); return res({data:structuredClone(list.filter(t=>!n||t.name.includes(n)))}); }
      if(fetch.taken?.includes(b.name)||list.some(t=>t.name===b.name&&t.language===b.language)) return res({error:{message:'Template already exists'}},400);
      const t={id:String(next++),status:'PENDING',...b}; list.push(t); return res({id:t.id,status:'PENDING'});
    }
    const t=list.find(x=>x.id===path);
    if(!t||!b) return res({error:{message:'Unsupported request'}},400);
    Object.assign(t,b,{status:'PENDING',rejected_reason:'NONE'}); return res({success:true});
  };
  return {list,posts,fetch,creds:{waba_id:'W1',wa_token:'t'},fail:m=>{ down=m; }};
}
