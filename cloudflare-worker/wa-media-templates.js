// ── Rich WhatsApp templates: image/video headers and carousels (Campaigns → broadcast.html) ──
// Pure helpers that build Meta's WhatsApp Cloud API payloads, kept apart from worker.js so they
// can be unit-tested without a Worker runtime. Two halves:
//   • Create — the `components` array POSTed to /{waba_id}/message_templates for approval.
//   • Send   — the `components` array of a template message to /{phone_number_id}/messages.
// A template with a media header needs the media again at every send (Meta stores only a sample
// at approval time), and a carousel needs one media per card, so the send side takes them as
// links. Chatwoot's own template send passes only body variables, which is why these templates
// go straight to Meta (worker.js handleBroadcastSendRichTemplate).
//
// Meta's limits used below (Cloud API template docs): header text 60 chars, body 1024, footer
// 60, button text 25, at most 10 buttons with at most 2 URL and 1 phone; carousel 2–10 cards,
// each card body 160 chars and 1–2 buttons, every card with the same media type and the same
// button types in the same order, carousel templates have no top-level header or footer.

export const MT_MEDIA_FORMATS=['IMAGE','VIDEO'];
export const MT_HEADER_FORMATS=['NONE','TEXT','IMAGE','VIDEO'];
export const MT_MEDIA_TYPES={'image/jpeg':{ext:'jpg', format:'IMAGE', max:5*1024*1024}, 'image/png':{ext:'png', format:'IMAGE', max:5*1024*1024}, 'video/mp4':{ext:'mp4', format:'VIDEO', max:16*1024*1024}};
export const MT_CAROUSEL_MIN=2, MT_CAROUSEL_MAX=10, MT_CARD_BODY_MAX=160;

const s=v=>String(v??'').trim();
export function mtVarCount(text){
  const nums=(String(text||'').match(/\{\{(\d+)\}\}/g)||[]).map(m=>Number(m.slice(2,-2)));
  return nums.length?Math.max(...nums):0;
}
function mtExamples(text, given){
  const n=mtVarCount(text);
  if(!n) return null;
  const g=Array.isArray(given)?given:[];
  return Array.from({length:n}, (_,i)=>s(g[i])||`Sample ${i+1}`);
}
function bodyComponent(text, examples){
  const ex=mtExamples(text, examples);
  return {type:'BODY', text, ...(ex?{example:{body_text:[ex]}}:{})};
}

// Accepts the old shape (plain strings = quick replies) and {type, text, url, phone_number}.
// Returns {buttons} or {error}.
export function mtCleanButtons(list, {max=10}={}){
  if(list==null) return {buttons:[]};
  if(!Array.isArray(list)) return {error:'buttons must be a list'};
  const out=[];
  for(const raw of list){
    const b=typeof raw==='string'?{type:'QUICK_REPLY', text:raw}:(raw||{});
    const type=s(b.type||'QUICK_REPLY').toUpperCase();
    const text=s(b.text);
    if(!text) continue;
    if(text.length>25) return {error:`Button "${text}" is longer than 25 characters`};
    if(type==='QUICK_REPLY') out.push({type, text});
    else if(type==='URL'){
      const url=s(b.url);
      if(!/^https:\/\/[^\s]+$/i.test(url)) return {error:`Button "${text}" needs a website link starting with https://`};
      if(/\{\{/.test(url)) return {error:`Button "${text}": links with variables are not supported here`};
      out.push({type, text, url});
    }else if(type==='PHONE_NUMBER'){
      const phone=s(b.phone_number).replace(/[^\d+]/g,'');
      if(!/^\+?\d{8,15}$/.test(phone)) return {error:`Button "${text}" needs a phone number with country code`};
      out.push({type, text, phone_number:phone.startsWith('+')?phone:'+'+phone});
    }else return {error:`Unknown button type ${type}`};
  }
  if(out.length>max) return {error:`At most ${max} buttons`};
  if(out.filter(b=>b.type==='URL').length>2) return {error:'At most 2 website buttons'};
  if(out.filter(b=>b.type==='PHONE_NUMBER').length>1) return {error:'At most 1 call button'};
  // Meta requires quick replies to be grouped together, not mixed between link/call buttons.
  const qr=out.filter(b=>b.type==='QUICK_REPLY'), other=out.filter(b=>b.type!=='QUICK_REPLY');
  return {buttons:[...qr, ...other]};
}

// Standard template. header_handle is the Resumable Upload handle of a sample image/video.
export function mtBuildStandardComponents({body, body_examples, header_format, header_text, header_handle, footer, buttons}={}){
  body=s(body);
  if(!body) return {error:'Body text is required'};
  if(body.length>1024) return {error:'Body is longer than 1024 characters'};
  const fmt=s(header_format||(s(header_text)?'TEXT':'NONE')).toUpperCase();
  if(!MT_HEADER_FORMATS.includes(fmt)) return {error:'Header must be none, text, image or video'};
  const components=[];
  if(fmt==='TEXT'){
    const text=s(header_text);
    if(!text) return {error:'Header text is empty'};
    if(text.length>60) return {error:'Header text is longer than 60 characters'};
    if(mtVarCount(text)>1) return {error:'Header text can have at most one variable'};
    components.push({type:'HEADER', format:'TEXT', text, ...(mtVarCount(text)?{example:{header_text:['Sample']}}:{})});
  }else if(fmt!=='NONE'){
    if(!s(header_handle)) return {error:`Upload a sample ${fmt.toLowerCase()} for the header`};
    components.push({type:'HEADER', format:fmt, example:{header_handle:[s(header_handle)]}});
  }
  components.push(bodyComponent(body, body_examples));
  if(s(footer)){
    if(s(footer).length>60) return {error:'Footer is longer than 60 characters'};
    components.push({type:'FOOTER', text:s(footer)});
  }
  const b=mtCleanButtons(buttons);
  if(b.error) return b;
  if(b.buttons.length) components.push({type:'BUTTONS', buttons:b.buttons});
  return {components};
}

// Carousel template: an intro body above 2–10 swipeable cards.
// cards: [{header_handle, body, body_examples, buttons}]
export function mtBuildCarouselComponents({body, body_examples, media_format, cards}={}){
  body=s(body);
  if(!body) return {error:'Intro message text is required'};
  if(body.length>1024) return {error:'Intro message is longer than 1024 characters'};
  const fmt=s(media_format||'IMAGE').toUpperCase();
  if(!MT_MEDIA_FORMATS.includes(fmt)) return {error:'Card media must be image or video'};
  if(!Array.isArray(cards)||cards.length<MT_CAROUSEL_MIN||cards.length>MT_CAROUSEL_MAX) return {error:`A carousel needs ${MT_CAROUSEL_MIN} to ${MT_CAROUSEL_MAX} cards`};
  let layout=null;
  const outCards=[];
  for(let i=0;i<cards.length;i++){
    const c=cards[i]||{}, n=i+1;
    if(!s(c.header_handle)) return {error:`Card ${n}: add an ${fmt==='IMAGE'?'image':'video'}`};
    const cb=s(c.body);
    if(!cb) return {error:`Card ${n}: text is required`};
    if(cb.length>MT_CARD_BODY_MAX) return {error:`Card ${n}: text is longer than ${MT_CARD_BODY_MAX} characters`};
    const b=mtCleanButtons(c.buttons, {max:2});
    if(b.error) return {error:`Card ${n}: ${b.error}`};
    if(!b.buttons.length) return {error:`Card ${n}: add at least one button`};
    const sig=b.buttons.map(x=>x.type).join(',');
    if(layout===null) layout=sig;
    else if(sig!==layout) return {error:`Card ${n}: every card needs the same buttons in the same order (${layout.toLowerCase().replace(/_/g,' ')})`};
    outCards.push({components:[
      {type:'HEADER', format:fmt, example:{header_handle:[s(c.header_handle)]}},
      bodyComponent(cb, c.body_examples),
      {type:'BUTTONS', buttons:b.buttons},
    ]});
  }
  return {components:[bodyComponent(body, body_examples), {type:'CAROUSEL', cards:outCards}]};
}

// Reads a template as Meta (or Chatwoot's synced copy) returns it.
export function mtTemplateShape(t){
  const comps=Array.isArray(t?.components)?t.components:[];
  const find=(list,type)=>list.find(c=>s(c?.type).toUpperCase()===type);
  const body=find(comps,'BODY');
  const header=find(comps,'HEADER');
  const carousel=find(comps,'CAROUSEL');
  const btnTypes=list=>(find(list,'BUTTONS')?.buttons||[]).map(b=>s(b.type).toUpperCase());
  const shape={
    kind:carousel?'carousel':'standard',
    body:s(body?.text),
    body_vars:mtVarCount(body?.text),
    header_format:header?s(header.format).toUpperCase()||'TEXT':'NONE',
    header_vars:header&&s(header.format).toUpperCase()==='TEXT'?mtVarCount(header.text):0,
    buttons:btnTypes(comps),
    cards:[],
  };
  if(carousel){
    shape.cards=(carousel.cards||[]).map(card=>{
      const cc=Array.isArray(card?.components)?card.components:[];
      const h=find(cc,'HEADER'), b=find(cc,'BODY');
      return {media_format:s(h?.format).toUpperCase()||'IMAGE', body:s(b?.text), body_vars:mtVarCount(b?.text), buttons:btnTypes(cc), button_texts:(find(cc,'BUTTONS')?.buttons||[]).map(x=>s(x.text))};
    });
  }
  return shape;
}
export function mtIsRich(t){
  const sh=mtTemplateShape(t);
  return sh.kind==='carousel'||MT_MEDIA_FORMATS.includes(sh.header_format);
}

function mediaParam(format, link){
  return format==='VIDEO'?{type:'video', video:{link}}:{type:'image', image:{link}};
}
function textParams(vars, n){
  return Array.from({length:n}, (_,i)=>({type:'text', text:s(vars?.[i])||' '}));
}
function quickReplyParams(types, prefix){
  return types.map((t,i)=>t==='QUICK_REPLY'?{type:'button', sub_type:'quick_reply', index:String(i), parameters:[{type:'payload', payload:`${prefix}_${i}`}]}:null).filter(Boolean);
}
function isHttps(u){ return /^https:\/\/[^\s]+$/i.test(s(u)); }

// Send-time components. input: {vars, header_vars, header_media_url, cards:[{media_url, vars}]}
export function mtBuildSendComponents(template, input={}){
  const sh=mtTemplateShape(template);
  const out=[];
  if(sh.kind==='carousel'){
    if(sh.body_vars) out.push({type:'body', parameters:textParams(input.vars, sh.body_vars)});
    const given=Array.isArray(input.cards)?input.cards:[];
    const cards=[];
    for(let i=0;i<sh.cards.length;i++){
      const c=sh.cards[i], g=given[i]||{};
      if(!isHttps(g.media_url)) return {error:`Card ${i+1} has no ${c.media_format==='VIDEO'?'video':'image'}`};
      const comps=[{type:'header', parameters:[mediaParam(c.media_format, s(g.media_url))]}];
      if(c.body_vars) comps.push({type:'body', parameters:textParams(g.vars, c.body_vars)});
      comps.push(...quickReplyParams(c.buttons, `card${i}`));
      cards.push({card_index:i, components:comps});
    }
    out.push({type:'carousel', cards});
    return {components:out};
  }
  if(MT_MEDIA_FORMATS.includes(sh.header_format)){
    if(!isHttps(input.header_media_url)) return {error:`Choose the header ${sh.header_format==='VIDEO'?'video':'image'}`};
    out.push({type:'header', parameters:[mediaParam(sh.header_format, s(input.header_media_url))]});
  }else if(sh.header_vars){
    out.push({type:'header', parameters:textParams(input.header_vars, sh.header_vars)});
  }
  if(sh.body_vars) out.push({type:'body', parameters:textParams(input.vars, sh.body_vars)});
  return {components:out};
}

// The readable text stored in the chat history for a sent rich template.
export function mtPreviewText(template, input={}){
  const sh=mtTemplateShape(template);
  const fill=(text, vars)=>String(text||'').replace(/\{\{(\d+)\}\}/g, (m,n)=>s(vars?.[Number(n)-1])||m);
  let out=fill(sh.body, input.vars);
  if(sh.kind==='carousel') out+=sh.cards.map((c,i)=>`\n\n[Card ${i+1}] ${fill(c.body, input.cards?.[i]?.vars)}`).join('');
  return out.trim();
}

// R2 key for an uploaded broadcast media file; the key is the only thing served publicly.
export function mtMediaKey(clientId, ext, rand){
  return `bcmedia/${Number(clientId)}/${rand}.${ext}`;
}
export function mtMediaKeyValid(key, clientId){
  const m=/^bcmedia\/(\d+)\/[a-z0-9]{16,40}\.(jpg|png|mp4)$/.exec(String(key||''));
  return !!m&&(clientId==null||Number(m[1])===Number(clientId));
}
