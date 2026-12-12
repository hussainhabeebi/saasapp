// Auto proposal for General accounts (Products & Services).
//
// When a customer asks for a price or details of something in the catalogue, the bot sends a
// customised 4-page proposal PDF instead of the brochure PDF attached to the item:
//  - price in the customer's currency: an Indian number (+91) sees INR; a UAE number, the rest of
//    the GCC and every other country see AED (converted from the catalogue's currency with the
//    platform's stored exchange rates, live-travel-fx.js);
//  - language: Indian customers get Malayalam, Hindi or Tamil when the chat shows that language
//    (its script, or romanised words like "ethra", "kitna", "evlo"); everyone else, and an Indian
//    customer whose language isn't one of those three, gets English;
//  - 4 pages, each framed with a border in the account's colour, with the logo and letterhead:
//      1. cover — business, title, customer, date / number / validity, overview, items at a glance;
//      2. every product / service in detail — photo, description, highlights;
//      3. investment summary — the price table, totals, currency note, what's included and not;
//      4. why us, next steps, terms, acceptance and contact.
// The AI writes the words (in the customer's language); prices only ever come from the catalogue.
//
// Pure: no env, no fetch. worker.js owns D1, AI, media, fonts and Chatwoot.

import {taPdf} from './travel-itinerary.js';
import {pcPrice,pcCurrency,pcMoney,pcList,pcWantsDetails,pcScopeList,pcProposalTotals} from './product-catalog.js';
import {ltFxRate,ltFxRound,LT_FX_USD_PEGS} from './live-travel-fx.js';
import {psCreateShaper,psHasIndic} from './pdf-shaper.js';

export const PCA_MAX_ITEMS=4;
export const PCA_PAGES=4;
export const PCA_VALID_DAYS=15;
export const PCA_LANGS=['en','ml','hi','ta'];
// The same items aren't sent to the same lead again within this window (asked again → the bot
// just answers; a different set of items is a new proposal).
export const PCA_RESEND_WINDOW_MS=24*60*60*1000;

const line=(v,max)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,max);
const norm=s=>` ${String(s||'').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}]+/gu,' ').trim()} `;

/* ── Is the customer asking for the price? ───────────────────────────────────────────────────── */

// English, Malayalam / Hindi / Tamil (script and romanised).
const PRICE_EN=/ (price|prices|pricing|priced|cost|costs|costing|rate|rates|how much|quote|quotes|quotation|quotations|proposal|charges?|fees?|tariff|price list|rate card|estimate|amount|mrp) /;
const PRICE_ROMAN=/ (ethra|ethre|etra|ethrayanu|ethraya|ethrayaa|ethrakku|vila|vilayenthu|vila entha|rate entha|rate ethra|kitna|kitne|kitni|keemat|kimat|kimmat|daam|dam kya|rate kya|kitne ka|kitne mein|evvalavu|evalavu|evlo|evlavu|evvalo|vilai|vilai enna|rate enna|evlo aagum|enna vilai) /;
const PRICE_SCRIPT=/(വില|എത്ര|റേറ്റ്|നിരക്ക്|ചാർജ്|ക്വട്ടേഷൻ|പ്രൈസ്|कीमत|क़ीमत|दाम|कितना|कितने|कितनी|रेट|मूल्य|शुल्क|कोटेशन|प्राइस|விலை|எவ்வளவு|கட்டணம்|ரேட்|கொட்டேஷன்|பிரைஸ்)/u;
export function pcaWantsPrice(text){
  const t=norm(text);
  if(!t.trim()) return false;
  return PRICE_EN.test(t)||PRICE_ROMAN.test(t)||PRICE_SCRIPT.test(String(text||''));
}
// Price or details → a proposal.
export function pcaWantsProposal(text,{lastReply=''}={}){
  return pcaWantsPrice(text)||pcWantsDetails(text,{lastReply});
}

/* ── Where is the customer? (currency) ───────────────────────────────────────────────────────── */

const GCC_PREFIXES=['966','974','968','965','973'];
// → {market: 'IN'|'AE'|'GCC'|'INTL', currency: 'INR'|'AED'}. Anything that isn't an Indian number
// (UAE, the GCC, every other country, an unknown number) is priced in AED.
export function pcaMarket(phone){
  const d=String(phone||'').replace(/\D/g,'').replace(/^00/,'');
  if(/^91\d{10}$/.test(d)) return {market:'IN',currency:'INR'};
  if(d.startsWith('971')) return {market:'AE',currency:'AED'};
  if(GCC_PREFIXES.some(p=>d.startsWith(p))) return {market:'GCC',currency:'AED'};
  return {market:'INTL',currency:'AED'};
}

/* ── Which language? ─────────────────────────────────────────────────────────────────────────── */

const SCRIPT={ml:/[ഀ-ൿ]/,hi:/[ऀ-ॿ]/,ta:/[஀-௿]/};
// Other Indic scripts we don't write proposals in (Telugu, Kannada, Bengali, …) → English.
const OTHER_INDIC=/[ঀ-୿ఀ-೿]/;
const ROMAN={
  ml:['ethra','etra','ethre','enthu','entha','enthanu','aanu','ano','aano','alle','allo','undo','undu','venam','venda','venamo','ningal','ningalude','njan','njangal','sheri','kittum','kittumo','vila','onnu','parayamo','tharamo','ariyan','ariyamo','cheyyam','evide','ille','illa','mathi','kollam','nokkam','pattumo','aakum','vende','ithu','athu'],
  hi:['kya','hai','hain','kitna','kitne','kitni','chahiye','mujhe','aap','aapka','batao','bataiye','kaise','nahi','nahin','haan','karna','karo','kijiye','bhai','ji','mera','meri','hum','humko','wala','wali','sakte','milega','kab','abhi','thoda','accha','acha','dijiye'],
  ta:['enna','evlo','evvalavu','evalavu','venum','vendum','irukku','irukka','sollunga','solunga','vilai','romba','unga','ungal','naan','nanga','eppadi','eppo','enga','illai','aama','seri','paarunga','kudunga','anupunga','theriyuma','vanakkam','nandri','pannunga'],
};
export function pcaScriptLang(text){
  const t=String(text||'');
  for(const k of ['ml','ta','hi']) if(SCRIPT[k].test(t)) return k;
  return OTHER_INDIC.test(t)?'other':'';
}
// Romanised Malayalam / Hindi / Tamil words → the language with the most hits (ties → none).
export function pcaRomanLang(text){
  const words=norm(text).trim().split(' ');
  const score={ml:0,hi:0,ta:0};
  for(const w of words) for(const k of Object.keys(ROMAN)) if(ROMAN[k].includes(w)) score[k]++;
  const best=Object.entries(score).sort((a,b)=>b[1]-a[1]);
  return best[0][1]>0&&best[0][1]>best[1][1]?best[0][0]:'';
}
// texts: this message first, then the customer's earlier messages (newest first).
// classifierLang: the AI classifier's 2-letter guess for this message (may be '').
export function pcaLanguage({market='INTL',texts=[],classifierLang=''}={}){
  if(market!=='IN') return 'en';
  const list=(Array.isArray(texts)?texts:[texts]).map(x=>String(x||'')).filter(x=>x.trim()).slice(0,4);
  for(const t of list){
    const s=pcaScriptLang(t);
    if(s==='other') return 'en';
    if(s) return s;
  }
  const roman=pcaRomanLang(list.join(' '));
  if(roman) return roman;
  const cl=String(classifierLang||'').toLowerCase();
  return ['ml','hi','ta'].includes(cl)?cl:'en';
}

/* ── Labels ──────────────────────────────────────────────────────────────────────────────────── */

export const PCA_LABELS={
  en:{proposal:'PROPOSAL',coverTitle:'Business Proposal',preparedFor:'Prepared for',preparedBy:'Prepared by',date:'Date',ref:'Proposal No.',validUntil:'Valid until',
    overview:'Overview',atAGlance:'At a glance',detailsTitle:'Products & Services in Detail',highlights:'Key highlights',
    pricingTitle:'Investment Summary',colItem:'Product / Service',colQty:'Qty',colUnit:'Unit price',colAmount:'Amount',subtotal:'Subtotal',total:'Total',onRequest:'On request',
    pricesIn:'All prices are in {cur}.',fxNote:'Converted from {from} at 1 {from} = {rate} {to} ({date}). The final invoice confirms the amount.',
    scopeTitle:'What is included',included:'Included',notIncluded:'Not included',nothingListed:'Nothing listed',
    whyUs:'Why choose {biz}',nextSteps:'Next steps',terms:'Terms & conditions',acceptance:'Acceptance',
    acceptText:'To accept, simply reply "Accept" on WhatsApp, or sign below and share a copy with us.',
    forCompany:'For {biz}',authorised:'Authorised signatory',acceptedBy:'Accepted by',signDate:'Signature, name & date',
    contactTitle:'Questions? We are just a message away.',thankYou:'Thank you for considering us!',page:'Page {n} of {t}',valued:'Valued Customer',
    phone:'Phone',email:'Email',web:'Web',
    caption:'📄 Here is your detailed proposal{for}. All prices are in {cur}. Reply here if you have any questions 😊',captionFor:' for {items}',
    defBenefits:['Quality products and services you can rely on','Clear, transparent pricing with no hidden charges','Quick, friendly support on WhatsApp','A team that works around your needs'],
    defNext:['Reply on WhatsApp to confirm or ask any questions','We confirm the final details and timeline with you','Work starts / delivery is arranged once confirmed'],
    defClosing:'We look forward to working with you. Message us on WhatsApp any time - we are happy to help.',
    defTerms:['This proposal is valid for {days} days from the date above.','Prices are subject to final confirmation at the time of order.','Payment terms are confirmed when you place the order.']},
  ml:{proposal:'പ്രൊപ്പോസൽ',coverTitle:'ബിസിനസ് പ്രൊപ്പോസൽ',preparedFor:'ഉപഭോക്താവ്',preparedBy:'തയ്യാറാക്കിയത്',date:'തീയതി',ref:'പ്രൊപ്പോസൽ നമ്പർ',validUntil:'കാലാവധി',
    overview:'ആമുഖം',atAGlance:'ചുരുക്കത്തിൽ',detailsTitle:'ഉൽപ്പന്നങ്ങളും സേവനങ്ങളും - വിശദമായി',highlights:'പ്രധാന സവിശേഷതകൾ',
    pricingTitle:'വില വിവരങ്ങൾ',colItem:'ഉൽപ്പന്നം / സേവനം',colQty:'എണ്ണം',colUnit:'യൂണിറ്റ് വില',colAmount:'തുക',subtotal:'ഉപതുക',total:'ആകെ തുക',onRequest:'ചോദിച്ചാൽ അറിയിക്കും',
    pricesIn:'എല്ലാ വിലകളും {cur}-ൽ ആണ്.',fxNote:'{date}-ലെ നിരക്ക് പ്രകാരം {from}-ൽ നിന്ന് മാറ്റിയത് (1 {from} = {rate} {to}). അന്തിമ തുക ഇൻവോയ്സിൽ സ്ഥിരീകരിക്കും.',
    scopeTitle:'ഉൾപ്പെടുന്നവ',included:'ഉൾപ്പെടുന്നു',notIncluded:'ഉൾപ്പെടുന്നില്ല',nothingListed:'ഒന്നും രേഖപ്പെടുത്തിയിട്ടില്ല',
    whyUs:'എന്തുകൊണ്ട് {biz}',nextSteps:'അടുത്ത ഘട്ടങ്ങൾ',terms:'നിബന്ധനകളും വ്യവസ്ഥകളും',acceptance:'അംഗീകാരം',
    acceptText:'സ്വീകരിക്കാൻ WhatsApp-ൽ "Accept" എന്ന് മറുപടി നൽകുക, അല്ലെങ്കിൽ താഴെ ഒപ്പിട്ട് ഒരു കോപ്പി ഞങ്ങൾക്ക് അയയ്ക്കുക.',
    forCompany:'{biz}-ന് വേണ്ടി',authorised:'അംഗീകൃത ഒപ്പ്',acceptedBy:'അംഗീകരിച്ചത്',signDate:'ഒപ്പ്, പേര്, തീയതി',
    contactTitle:'സംശയങ്ങൾ ഉണ്ടോ? ഒരു മെസ്സേജ് അയച്ചാൽ മതി.',thankYou:'ഞങ്ങളെ പരിഗണിച്ചതിന് നന്ദി!',page:'പേജ് {n} / {t}',valued:'പ്രിയ ഉപഭോക്താവ്',
    phone:'ഫോൺ',email:'ഇമെയിൽ',web:'വെബ്',
    caption:'📄 {for}വിശദമായ പ്രൊപ്പോസൽ ഇതാ. എല്ലാ വിലകളും {cur}-ൽ ആണ്. എന്തെങ്കിലും സംശയമുണ്ടെങ്കിൽ ഇവിടെ ചോദിക്കൂ 😊',captionFor:'{items}-ന്റെ ',
    defBenefits:['വിശ്വസിക്കാവുന്ന ഗുണമേന്മയുള്ള ഉൽപ്പന്നങ്ങളും സേവനങ്ങളും','മറഞ്ഞിരിക്കുന്ന ചാർജുകളില്ലാത്ത വ്യക്തമായ വില','WhatsApp-ൽ വേഗത്തിലുള്ള, സൗഹൃദപരമായ സഹായം','നിങ്ങളുടെ ആവശ്യങ്ങൾക്കനുസരിച്ച് പ്രവർത്തിക്കുന്ന ടീം'],
    defNext:['സ്ഥിരീകരിക്കാനോ സംശയങ്ങൾ ചോദിക്കാനോ WhatsApp-ൽ മറുപടി നൽകുക','അന്തിമ വിശദാംശങ്ങളും സമയക്രമവും ഞങ്ങൾ സ്ഥിരീകരിക്കും','സ്ഥിരീകരിച്ചാൽ ജോലി ആരംഭിക്കും / ഡെലിവറി ക്രമീകരിക്കും'],
    defClosing:'നിങ്ങളോടൊപ്പം പ്രവർത്തിക്കാൻ ഞങ്ങൾ കാത്തിരിക്കുന്നു. എപ്പോൾ വേണമെങ്കിലും WhatsApp-ൽ മെസ്സേജ് അയയ്ക്കൂ - സഹായിക്കാൻ ഞങ്ങൾ സന്തോഷത്തോടെ തയ്യാറാണ്.',
    defTerms:['ഈ പ്രൊപ്പോസൽ മുകളിലെ തീയതി മുതൽ {days} ദിവസത്തേക്ക് സാധുവാണ്.','ഓർഡർ ചെയ്യുന്ന സമയത്ത് വിലകൾ അന്തിമമായി സ്ഥിരീകരിക്കും.','പേയ്മെന്റ് നിബന്ധനകൾ ഓർഡർ സമയത്ത് സ്ഥിരീകരിക്കും.']},
  hi:{proposal:'प्रस्ताव',coverTitle:'व्यावसायिक प्रस्ताव',preparedFor:'ग्राहक',preparedBy:'प्रस्तुतकर्ता',date:'दिनांक',ref:'प्रस्ताव संख्या',validUntil:'मान्य तिथि',
    overview:'परिचय',atAGlance:'एक नज़र में',detailsTitle:'उत्पाद और सेवाएँ - विस्तार से',highlights:'मुख्य विशेषताएँ',
    pricingTitle:'मूल्य विवरण',colItem:'उत्पाद / सेवा',colQty:'मात्रा',colUnit:'इकाई मूल्य',colAmount:'राशि',subtotal:'उप-योग',total:'कुल राशि',onRequest:'अनुरोध पर',
    pricesIn:'सभी कीमतें {cur} में हैं।',fxNote:'{date} की दर से {from} से बदला गया (1 {from} = {rate} {to})। अंतिम राशि बिल में पुष्टि की जाएगी।',
    scopeTitle:'क्या शामिल है',included:'शामिल',notIncluded:'शामिल नहीं',nothingListed:'कुछ सूचीबद्ध नहीं',
    whyUs:'{biz} ही क्यों',nextSteps:'आगे के कदम',terms:'नियम और शर्तें',acceptance:'स्वीकृति',
    acceptText:'स्वीकार करने के लिए WhatsApp पर "Accept" लिखकर भेजें, या नीचे हस्ताक्षर करके हमें एक प्रति भेजें।',
    forCompany:'{biz} की ओर से',authorised:'अधिकृत हस्ताक्षरकर्ता',acceptedBy:'स्वीकारकर्ता',signDate:'हस्ताक्षर, नाम और दिनांक',
    contactTitle:'कोई सवाल? बस एक मैसेज भेजें।',thankYou:'हम पर विचार करने के लिए धन्यवाद!',page:'पृष्ठ {n} / {t}',valued:'सम्मानित ग्राहक',
    phone:'फ़ोन',email:'ईमेल',web:'वेब',
    caption:'📄 {for}आपका विस्तृत प्रस्ताव यह रहा। सभी कीमतें {cur} में हैं। कोई सवाल हो तो यहीं पूछें 😊',captionFor:'{items} के लिए ',
    defBenefits:['भरोसेमंद, गुणवत्तापूर्ण उत्पाद और सेवाएँ','बिना छिपे शुल्क के साफ़ और पारदर्शी कीमतें','WhatsApp पर तेज़ और मददगार सहायता','आपकी ज़रूरतों के अनुसार काम करने वाली टीम'],
    defNext:['पुष्टि करने या सवाल पूछने के लिए WhatsApp पर जवाब दें','हम अंतिम विवरण और समय-सीमा की पुष्टि करेंगे','पुष्टि के बाद काम शुरू / डिलीवरी की व्यवस्था होगी'],
    defClosing:'हम आपके साथ काम करने के लिए उत्सुक हैं। कभी भी WhatsApp पर मैसेज करें - हमें मदद करके खुशी होगी।',
    defTerms:['यह प्रस्ताव ऊपर दी गई तिथि से {days} दिनों तक मान्य है।','ऑर्डर के समय कीमतों की अंतिम पुष्टि की जाएगी।','भुगतान की शर्तें ऑर्डर के समय तय होंगी।']},
  ta:{proposal:'முன்மொழிவு',coverTitle:'வணிக முன்மொழிவு',preparedFor:'வாடிக்கையாளர்',preparedBy:'தயாரித்தவர்',date:'தேதி',ref:'முன்மொழிவு எண்',validUntil:'செல்லுபடி தேதி',
    overview:'அறிமுகம்',atAGlance:'ஒரு பார்வையில்',detailsTitle:'தயாரிப்புகள் & சேவைகள் - விரிவாக',highlights:'முக்கிய சிறப்பம்சங்கள்',
    pricingTitle:'விலை விவரம்',colItem:'தயாரிப்பு / சேவை',colQty:'அளவு',colUnit:'அலகு விலை',colAmount:'தொகை',subtotal:'துணைத் தொகை',total:'மொத்தத் தொகை',onRequest:'கேட்டால் தெரிவிக்கப்படும்',
    pricesIn:'அனைத்து விலைகளும் {cur}-இல் உள்ளன.',fxNote:'{date} விகிதப்படி {from}-இலிருந்து மாற்றப்பட்டது (1 {from} = {rate} {to}). இறுதித் தொகை பில்லில் உறுதி செய்யப்படும்.',
    scopeTitle:'என்னென்ன அடங்கும்',included:'அடங்கும்',notIncluded:'அடங்காது',nothingListed:'எதுவும் குறிப்பிடப்படவில்லை',
    whyUs:'ஏன் {biz}?',nextSteps:'அடுத்த படிகள்',terms:'விதிமுறைகள் & நிபந்தனைகள்',acceptance:'ஒப்புதல்',
    acceptText:'ஏற்க WhatsApp-இல் "Accept" என்று பதில் அனுப்புங்கள், அல்லது கீழே கையொப்பமிட்டு ஒரு நகலை எங்களுக்கு அனுப்புங்கள்.',
    forCompany:'{biz} சார்பாக',authorised:'அங்கீகரிக்கப்பட்ட கையொப்பம்',acceptedBy:'ஏற்றுக்கொண்டவர்',signDate:'கையொப்பம், பெயர் & தேதி',
    contactTitle:'சந்தேகமா? ஒரு மெசேஜ் போதும்.',thankYou:'எங்களைக் கருத்தில் கொண்டதற்கு நன்றி!',page:'பக்கம் {n} / {t}',valued:'மதிப்பிற்குரிய வாடிக்கையாளர்',
    phone:'தொலைபேசி',email:'மின்னஞ்சல்',web:'இணையம்',
    caption:'📄 {for}உங்கள் விரிவான முன்மொழிவு இதோ. அனைத்து விலைகளும் {cur}-இல் உள்ளன. ஏதேனும் சந்தேகம் இருந்தால் இங்கே கேளுங்கள் 😊',captionFor:'{items}-க்கான ',
    defBenefits:['நம்பகமான, தரமான தயாரிப்புகள் மற்றும் சேவைகள்','மறைமுகக் கட்டணங்கள் இல்லாத தெளிவான விலை','WhatsApp-இல் விரைவான, அன்பான உதவி','உங்கள் தேவைகளுக்கு ஏற்ப செயல்படும் குழு'],
    defNext:['உறுதிப்படுத்த அல்லது கேள்விகள் கேட்க WhatsApp-இல் பதில் அனுப்புங்கள்','இறுதி விவரங்களையும் கால அட்டவணையையும் நாங்கள் உறுதி செய்வோம்','உறுதி செய்ததும் பணி தொடங்கும் / டெலிவரி ஏற்பாடு செய்யப்படும்'],
    defClosing:'உங்களுடன் இணைந்து பணியாற்ற ஆவலுடன் காத்திருக்கிறோம். எப்போது வேண்டுமானாலும் WhatsApp-இல் மெசேஜ் அனுப்புங்கள் - உதவ மகிழ்ச்சியாக இருக்கிறோம்.',
    defTerms:['இந்த முன்மொழிவு மேலே உள்ள தேதியிலிருந்து {days} நாட்கள் செல்லுபடியாகும்.','ஆர்டர் செய்யும் நேரத்தில் விலைகள் இறுதியாக உறுதி செய்யப்படும்.','பணம் செலுத்தும் விதிமுறைகள் ஆர்டரின் போது உறுதி செய்யப்படும்.']},
};
const LANG_NAME={en:'English',ml:'Malayalam (മലയാളം script)',hi:'Hindi (देवनागरी script)',ta:'Tamil (தமிழ் script)'};
export const pcaLabels=lang=>PCA_LABELS[PCA_LANGS.includes(lang)?lang:'en'];
const fill=(s,v)=>String(s||'').replace(/\{(\w+)\}/g,(m,k)=>v[k]??m);

// The WhatsApp caption that goes with the PDF.
export function pcaCaption(p){
  const L=pcaLabels(p?.lang);
  const names=(p?.items||[]).map(r=>r.name).filter(Boolean);
  const items=names.length>2?`${names.slice(0,2).join(', ')} +${names.length-2}`:names.join(' & ');
  return fill(L.caption,{for:items?fill(L.captionFor,{items:`*${items}*`}):'',cur:p?.currency||'AED'});
}

/* ── Prices in the customer's currency ───────────────────────────────────────────────────────── */

// selection [{item,qty}] → rows with unit_price in `target` (rates: USD-based, live-travel-fx).
// An item whose currency can't be converted keeps its own price and currency (never guessed).
export function pcaLocalizePrices(selection,target,rates,{now=new Date()}={}){
  const to=pcCurrency(target);
  const r={...LT_FX_USD_PEGS,...(rates||{})};
  let fx=null;const rows=[];
  for(const {item:i,qty} of selection||[]){
    const base=pcPrice(i?.price),from=pcCurrency(i?.currency);
    let unit=base,cur=from;
    if(base!==null&&from!==to){
      const rate=ltFxRate(from,to,r);
      if(rate){
        unit=ltFxRound(base*rate,to,'auto');cur=to;
        if(!fx) fx={from,to,rate,date:now.toISOString().slice(0,10)};
      }
    }else if(base===null) cur=to;
    rows.push({item:i,qty,unit_price:unit,currency:cur});
  }
  return {rows,fx};
}
const fxRateText=r=>{ const n=Number(r); if(!(n>0)) return ''; return n>=100?n.toFixed(0):n>=1?n.toFixed(2):n.toPrecision(3); };
// The price text the bot's AI quotes for one catalogue item, in the customer's currency.
export function pcaPriceText(item,target,rates){
  const base=pcPrice(item?.price);
  if(base===null) return '';
  const {rows}=pcaLocalizePrices([{item,qty:1}],target,rates);
  const unit=line(item?.price_unit,40);
  return `${pcMoney(rows[0].unit_price,rows[0].currency)}${unit?` ${unit.replace(/^(?!\/|per\b)/i,'/ ')}`:''}`;
}

/* ── The AI's words ──────────────────────────────────────────────────────────────────────────── */

export function pcaPrompt({business='',customer='',lang='en',selection=[],transcript=''}={}){
  const biz=line(business,120)||'our company';
  const language=LANG_NAME[lang]||LANG_NAME.en;
  const system=`You are a senior sales consultant at ${biz}. A customer on WhatsApp asked for the price / details of the items below. Write a professional, warm, customer-facing business proposal. Respond with ONLY compact JSON, no commentary, in exactly this shape:
{"title":"proposal title, max 8 words","summary":"3-4 sentences: what the customer is looking for (from the chat) and how this proposal meets it","items":[{"id":"the item's id exactly as given","description":"3-5 sentences describing the item in detail and why it suits this customer","highlights":["3-5 short highlights, max 8 words each"]}],"benefits":["4 short reasons to choose ${biz.replace(/"/g,"'")}"],"next_steps":["3 short, concrete next steps"],"terms":["3 short general commercial terms"],"closing":"1-2 warm closing sentences"}
Rules:
- Write every text value in ${language}.${lang==='en'?'':' Use natural, everyday language a customer reads easily. Keep product names, brand names, model numbers, units and the business name exactly as given, in English letters.'}
- "items" lists every item below once, in the order given — never add, swap or rename an item.
- Use ONLY each item's own details below. Never invent features, specifications, certifications, warranties, delivery times or results.
- Never write any price, rate, discount, tax, currency or total — the system adds the price table.
- Base the summary on what the customer said. If the chat says little, keep it general and positive; never invent requirements.
- Terms: only general ones (validity ${PCA_VALID_DAYS} days, prices confirmed at order, payment on confirmation).
- Never invent phone numbers, emails, addresses or links.`;
  const items=selection.map(({item:i,qty})=>[
    `- id: ${i.id}`,`  name: ${line(i.name,120)}`,`  type: ${i.kind==='service'?'service':'product'}`,`  quantity: ${qty}`,
    i.category?`  category: ${line(i.category,80)}`:'',i.short_description?`  summary: ${line(i.short_description,300)}`:'',
    pcList(i.features).length?`  highlights: ${pcList(i.features).slice(0,10).join('; ')}`:'',
    pcList(i.inclusions).length?`  included: ${pcList(i.inclusions).slice(0,15).join('; ')}`:'',
    pcList(i.exclusions).length?`  not included: ${pcList(i.exclusions).slice(0,15).join('; ')}`:'',
    i.details?`  details: ${line(i.details,1500)}`:'',
  ].filter(Boolean).join('\n')).join('\n');
  const user=[`Business: ${biz}`,customer?`Customer: ${line(customer,80)}`:'',`Write in: ${language}`,`Items:\n${items}`,
    `Chat with the customer (oldest first):\n${transcript||'(no messages yet)'}`].filter(Boolean).join('\n\n');
  return {system,user};
}
function pcaJson(text){
  const s=String(text||'').replace(/```(?:json)?/gi,'');
  const a=s.indexOf('{'),b=s.lastIndexOf('}');
  if(a<0||b<=a) return null;
  try{ return JSON.parse(s.slice(a,b+1)); }catch(e){ return null; }
}
const strList=(v,max,len)=>(Array.isArray(v)?v:[]).map(x=>line(x,len)).filter(Boolean).slice(0,max);
// The AI's JSON → {title, summary, items: Map(id → {description, highlights}), benefits, …} or null.
export function pcaParseAi(text,{lang='en'}={}){
  const j=pcaJson(text);
  if(!j||typeof j!=='object') return null;
  const summary=line(j.summary,1200);
  if(!summary) return null;
  // Asked for Malayalam / Hindi / Tamil and got English back → not usable as that language.
  if(lang!=='en'&&!psHasIndic(summary)) return null;
  const items=new Map((Array.isArray(j.items)?j.items:[]).map(x=>[String(x?.id??''),{description:line(x?.description,900),highlights:strList(x?.highlights,5,90)}]));
  return {title:line(j.title,90),summary,items,benefits:strList(j.benefits,5,160),next_steps:strList(j.next_steps,4,160),terms:strList(j.terms,5,200),closing:line(j.closing,400)};
}

// Without the AI: one line per item from the catalogue's own words.
function pcaFallbackSummary(selection,business){
  const parts=(selection||[]).map(({item:i})=>{ const d=line(i.short_description,220)||line(i.details,220); return d?`${line(i.name,120)}: ${d.replace(/[.!?]?$/,'.')}`:''; }).filter(Boolean);
  const biz=line(business,120);
  return [`Thank you for your interest${biz?` in ${biz}`:''}. This proposal covers the ${selection.length>1?'products and services':selection[0]?.item?.kind==='service'?'service':'product'} you asked about, with full details, pricing and what is included.`,...parts].join(' ');
}
// Everything the PDF needs. ai: pcaParseAi's result, or null (then the catalogue's own English text
// and the default lists are used, and the proposal is in English).
export function pcaAssemble({selection=[],ai=null,lang='en',currency='AED',rates=null,customer={},business='',now=new Date(),ref=''}={}){
  const useLang=ai?(PCA_LANGS.includes(lang)?lang:'en'):'en';
  const L=pcaLabels(useLang);
  const {rows,fx}=pcaLocalizePrices(selection,currency,rates,{now});
  const items=rows.map(({item:i,qty,unit_price,currency:cur})=>{
    const said=ai?.items?.get(String(i.id));
    const highlights=said?.highlights?.length?said.highlights:pcList(i.features).slice(0,5).map(x=>line(x,90));
    return {id:String(i.id),name:line(i.name,120),category:line(i.category,60),kind:i.kind==='service'?'service':'product',qty,unit_price,currency:cur,
      price_unit:line(i.price_unit,40),description:said?.description||[line(i.short_description,300),line(i.details,700)].filter(Boolean).join(' '),highlights,
      inclusions:pcScopeList(i.inclusions),exclusions:pcScopeList(i.exclusions)};
  });
  const pick=(a,d)=>a&&a.length?a:d.map(x=>fill(x,{days:PCA_VALID_DAYS}));
  const names=items.map(r=>r.name);
  return {auto:true,lang:useLang,currency:pcCurrency(currency),fx,ref,
    title:ai?.title||(names.length===1?names[0]:`${L.coverTitle}`),
    summary:ai?.summary||pcaFallbackSummary(selection,business),
    items,benefits:pick(ai?.benefits,L.defBenefits),next_steps:pick(ai?.next_steps,L.defNext),terms:pick(ai?.terms,L.defTerms),
    closing:ai?.closing||L.defClosing,customer:{name:line(customer?.name,100),phone:line(customer?.phone,40)},
    business:line(business,120),valid_days:PCA_VALID_DAYS,sent_at:now.toISOString()};
}

/* ── The 4-page PDF ──────────────────────────────────────────────────────────────────────────── */

const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dateText=d=>`${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

// p: pcaAssemble's result. shaper: from pcaShaper (psCreateShaper with the fonts for p.lang), or
// omitted for English (Helvetica only). images: Map(item id → prepared image), logo: prepared image.
export function pcaBuildPdf(p,{shaper=null,business='',address='',phone='',email='',website='',gstin='',accent='#0D9C93',logo=null,images=new Map(),now=new Date()}={}){
  const {safe,esc,textWidth,hexRgb}=taPdf;
  const S=shaper||psCreateShaper(null,{},{safe,esc,textWidth});
  const L=pcaLabels(p.lang);
  const W=595,H=842,MX=46,CW=W-MX*2,BOTTOM=80,TOPC=H-128;
  const acc=hexRgb(accent,[0.05,0.61,0.58]);
  const AC=acc.map(v=>v.toFixed(3)).join(' ');
  const DARK=acc.map(v=>(v*0.62).toFixed(3)).join(' ');
  const TINT=acc.map(v=>(0.92+v*0.08).toFixed(3)).join(' ');
  const SOFT=acc.map(v=>(0.8+v*0.2).toFixed(3)).join(' ');
  const INK='0.12 0.14 0.18',BODY='0.24 0.27 0.31',MUTED='0.42 0.45 0.5',RULE='0.85 0.87 0.9',WHITE='1 1 1',LIGHT='0.965 0.97 0.975';
  const GREEN='0.09 0.52 0.29',RED='0.72 0.14 0.09';
  const biz=line(business||p.business,120)||'';
  const addr=String(address||'').split('\n').map(x=>line(x,140)).filter(Boolean).slice(0,3);
  const site=String(website||'').trim().replace(/^https?:\/\//i,'').replace(/\/$/,'');
  const contacts=[line(phone,40),line(email,80),site].filter(Boolean);
  const validUntil=dateText(new Date(now.getTime()+(p.valid_days||PCA_VALID_DAYS)*864e5));
  const pics=[];const imgName=img=>{if(!img)return null;let i=pics.indexOf(img);if(i<0){pics.push(img);i=pics.length-1;}return `Im${i+1}`;};
  const pages=[];let ops=[];
  const o=s=>{ if(s) ops.push(s); };
  const txt=(x,y,s,size,bold=false,rgb=INK)=>o(S.draw(x,y,s,size,bold,rgb));
  const right=(xr,y,s,size,bold=false,rgb=INK)=>txt(xr-S.width(s,size,bold),y,s,size,bold,rgb);
  const center=(xc,y,s,size,bold=false,rgb=INK)=>txt(xc-S.width(s,size,bold)/2,y,s,size,bold,rgb);
  const rect=(x,y,w,h,rgb)=>o(`${rgb} rg ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  const box=(x,y,w,h,rgb,lw=0.8)=>o(`${rgb} RG ${lw} w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
  const hline=(x1,x2,y,rgb=RULE,w=0.6)=>o(`${rgb} RG ${w} w ${x1.toFixed(1)} ${y.toFixed(1)} m ${x2.toFixed(1)} ${y.toFixed(1)} l S`);
  const roundPath=(x,y,w,h,r)=>{const k=0.5523*r;return `${x+r} ${y} m ${x+w-r} ${y} l ${x+w-r+k} ${y} ${x+w} ${y+r-k} ${x+w} ${y+r} c ${x+w} ${y+h-r} l ${x+w} ${y+h-r+k} ${x+w-r+k} ${y+h} ${x+w-r} ${y+h} c ${x+r} ${y+h} l ${x+r-k} ${y+h} ${x} ${y+h-r+k} ${x} ${y+h-r} c ${x} ${y+r} l ${x} ${y+r-k} ${x+r-k} ${y} ${x+r} ${y} c h`;};
  const round=(x,y,w,h,r,rgb)=>o(`${rgb} rg ${roundPath(x,y,w,h,r)} f`);
  const roundStroke=(x,y,w,h,r,rgb,lw=0.8)=>o(`${rgb} RG ${lw} w ${roundPath(x,y,w,h,r)} S`);
  const circle=(cx,cy,r,rgb)=>round(cx-r,cy-r,2*r,2*r,r,rgb);
  const image=(img,x,y,w,h,fitIn=false)=>{
    const n=imgName(img);if(!n)return;
    const s=fitIn?Math.min(w/img.w,h/img.h):Math.max(w/img.w,h/img.h),dw=img.w*s,dh=img.h*s;
    o(`q ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re W n ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${(x+(w-dw)/2).toFixed(2)} ${(y+(h-dh)/2).toFixed(2)} cm /${n} Do Q`);
  };
  // Wrapped paragraph from y downward, at most maxLines → the new y.
  const para=(x,y,text,size,w,maxLines,rgb=BODY,gap=1.45)=>{
    if(maxLines<1) return y;
    for(const l of S.wrap(text,size,false,w,maxLines)){ txt(x,y-size,l,size,false,rgb); y-=size*gap; }
    return y;
  };
  const sectionTitle=(y,title,x=MX,w=CW)=>{ rect(x,y-14,3.5,14,AC); txt(x+11,y-11.5,title,12.5,true,INK); hline(x,x+w,y-21,RULE,0.6); return y-32; };
  const bullet=(x,y,text,size,w,maxLines,rgb=BODY)=>{
    const ls=S.wrap(text,size,false,w-14,maxLines);
    rect(x+1,y-size*0.72,4.2,4.2,AC);
    ls.forEach((l,i)=>txt(x+14,y-size-i*size*1.4,l,size,false,rgb));
    return y-ls.length*size*1.4-3;
  };
  const money=(n,cur)=>pcMoney(n,cur);
  const per=r=>r.price_unit?` / ${String(r.price_unit).replace(/^(per\s+|\/\s*)/i,'')}`:'';

  // ── Frame on every page: double border in the account's colour, corner marks, footer ──
  const frame=n=>{
    box(16,16,W-32,H-32,AC,2.4);
    box(22,22,W-44,H-44,SOFT,0.7);
    for(const [x,y] of [[16,16],[W-16,16],[16,H-16],[W-16,H-16]]){ rect(x-5,y-5,10,10,AC); rect(x-2,y-2,4,4,WHITE); }
    hline(MX,W-MX,62,RULE,0.6);
    const foot=[biz,...contacts].filter(Boolean).join('  |  ');
    if(foot) txt(MX,46,S.fit(foot,7.8,false,CW-110),7.8,false,MUTED);
    right(W-MX,46,fill(L.page,{n,t:PCA_PAGES}),7.8,true,AC);
  };
  // ── Header on pages 2-4: logo, business, proposal number, page title ──
  const header=title=>{
    let tx=MX;
    if(logo){ const bh=30,bw=Math.min(90,Math.max(30,bh*logo.w/logo.h)); image(logo,MX,H-40-bh,bw,bh,true); tx=MX+bw+10; }
    txt(tx,H-55,S.fit(biz||L.coverTitle,12,true,CW-230),12,true,INK);
    right(W-MX,H-50,`${L.ref}: ${p.ref||'-'}`,8.4,false,MUTED);
    right(W-MX,H-62,dateText(now),8.4,false,MUTED);
    hline(MX,W-MX,H-80,AC,1.4);
    rect(MX,H-112,4,18,AC);
    txt(MX+13,H-108,S.fit(title,17,true,CW-14),17,true,INK);
  };
  const nextPage=()=>{ pages.push(ops); ops=[]; };

  const items=p.items||[];
  const totals=pcProposalTotals(p);
  const cur=totals.currency||p.currency;

  // ══ Page 1 — cover ══
  frame(1);
  {
    const bandTop=H-28,bandH=176,bandY=bandTop-bandH;
    rect(28,bandY,W-56,bandH,AC);
    rect(28,bandY,W-56,5,DARK);
    let tx=MX+4;
    if(logo){ round(MX,bandTop-26-80,80,80,10,WHITE); image(logo,MX+7,bandTop-26-73,66,66,true); tx=MX+96; }
    let ty=bandTop-46;
    S.wrap(biz||L.coverTitle,20,true,W-MX-tx-10,2).forEach(l=>{txt(tx,ty,l,20,true,WHITE);ty-=24;});
    addr.forEach(a=>{ S.wrap(a,8.8,false,W-MX-tx-10,2).forEach(l=>{txt(tx,ty,l,8.8,false,WHITE);ty-=11.5;}); });
    if(contacts.length){ S.wrap(contacts.join('  |  '),8.8,false,W-MX-tx-10,2).forEach(l=>{txt(tx,ty,l,8.8,true,WHITE);ty-=11.5;}); }
    if(gstin) txt(tx,ty,`GSTIN: ${line(gstin,20)}`,8.4,false,WHITE);
    // Proposal label pill
    const lab=L.proposal,lw=S.width(lab,9.5,true)+22;
    round(W-MX-lw,bandY+16,lw,20,10,WHITE);
    txt(W-MX-lw+11,bandY+22.5,lab,9.5,true,AC);

    let y=bandY-34;
    txt(MX,y,L.coverTitle.toUpperCase(),10.5,true,AC);y-=10;
    S.wrap(p.title||L.coverTitle,23,true,CW,2).forEach(l=>{y-=24;txt(MX,y,l,23,true,INK);});
    y-=22;
    // Info cards
    const cards=[[L.preparedFor,p.customer?.name||L.valued],[L.date,dateText(now)],[L.ref,p.ref||'-'],[L.validUntil,validUntil]];
    const gap=10,cw=(CW-gap*3)/4,ch=50;
    cards.forEach(([k,v],i)=>{
      const x=MX+i*(cw+gap);
      round(x,y-ch,cw,ch,7,TINT);rect(x,y-ch+8,2.5,ch-16,AC);
      txt(x+11,y-17,S.fit(k,8,false,cw-16),8,false,MUTED);
      txt(x+11,y-34,S.fit(v,10.6,true,cw-16),10.6,true,INK);
    });
    y-=ch+24;
    // At a glance (bottom) — its height decides how much overview fits.
    const rows=items.slice(0,PCA_MAX_ITEMS);
    const gH=46+rows.length*21+16;
    const gY=BOTTOM+4;
    y=sectionTitle(y,L.overview);
    const avail=y-(gY+gH)-16;
    const sumLines=S.wrap(p.summary,10.6,false,CW).length;
    const maxSum=Math.max(1,Math.floor(avail/(10.6*1.5)));
    y=para(MX,y,p.summary,10.6,CW,maxSum,BODY,1.5);
    // Room left under the overview → the first item's photo as a cover picture.
    const hero=items.map(r=>images.get(String(r.id))).find(Boolean);
    const heroH=y-(gY+gH)-22;
    if(hero&&sumLines<=maxSum&&heroH>=110){
      const hh=Math.min(heroH,260);
      round(MX,y-8-hh,CW,hh,10,LIGHT);
      o(`q ${roundPath(MX,y-8-hh,CW,hh,10)} W n`);image(hero,MX,y-8-hh,CW,hh);o('Q');
    }
    round(MX,gY,CW,gH,9,LIGHT);roundStroke(MX,gY,CW,gH,9,SOFT,0.8);
    let gy=gY+gH-22;
    txt(MX+16,gy,L.atAGlance,11.5,true,AC);
    right(W-MX-16,gy,fill(L.pricesIn,{cur}),8.4,false,MUTED);
    gy-=12;hline(MX+16,W-MX-16,gy,RULE,0.5);gy-=4;
    rows.forEach((r,i)=>{
      gy-=17;
      circle(MX+24,gy+3.5,8,AC);center(MX+24,gy,String(i+1),8.5,true,WHITE);
      const priced=r.unit_price!==null&&r.unit_price!==undefined;
      const pt=priced?`${money(r.unit_price,r.currency)}${per(r)}`:L.onRequest;
      const pw=S.width(pt,10,true);
      txt(MX+40,gy,S.fit(`${r.name}${r.qty>1?`  x${r.qty}`:''}`,10.2,false,CW-80-pw),10.2,false,INK);
      right(W-MX-16,gy,pt,10,true,priced?INK:MUTED);
      gy-=4;
    });
  }
  nextPage();

  // ══ Page 2 — products & services in detail ══
  frame(2);header(L.detailsTitle);
  {
    const n=Math.max(1,items.length);
    const top=TOPC,gap=12,h=(top-BOTTOM-gap*(n-1))/n;
    const big=n===1,mid=n===2;
    items.forEach((r,idx)=>{
      const y0=top-idx*(h+gap),yb=y0-h;
      round(MX,yb,CW,h,9,LIGHT);rect(MX,yb+10,3.5,h-20,AC);
      const img=images.get(String(r.id))||null;
      const ih=img?(big?Math.min(250,h*0.42):h-24):0;
      const iw=img?(big?CW-28:Math.min(mid?200:150,Math.max(110,ih*img.w/img.h))):0;
      let tx=MX+18,tw=CW-32,ty=y0-14;
      const clip=(x,yy,w2,h2)=>{ o(`q ${roundPath(x,yy,w2,h2,7)} W n`);image(img,x,yy,w2,h2);o('Q'); };
      if(img&&big){ clip(MX+14,y0-14-ih,iw,ih); ty=y0-14-ih-8; }
      else if(img){ clip(MX+14,y0-12-ih,iw,ih); tx=MX+14+iw+16; tw=CW-iw-46; }
      // Name + kind chip
      const nameSize=big?17:13.5;
      const chip=r.category||'';
      const cw2=chip?Math.min(140,S.width(chip,7.6,true)+14):0;
      if(chip){ round(tx+tw-cw2,ty-nameSize-2,cw2,15,7.5,TINT); txt(tx+tw-cw2+7,ty-nameSize+2.5,S.fit(chip,7.6,true,cw2-12),7.6,true,AC); }
      S.wrap(r.name,nameSize,true,tw-cw2-10,2).forEach((l,k)=>{ if(k) ty-=nameSize+3; txt(tx,ty-nameSize,l,nameSize,true,INK); });
      ty-=nameSize+8;
      const priced=r.unit_price!==null&&r.unit_price!==undefined;
      txt(tx,ty-10,priced?`${money(r.unit_price,r.currency)}${per(r)}${r.qty>1?`  x ${r.qty}`:''}`:L.onRequest,10,true,priced?AC:MUTED);
      ty-=20;
      const size=big?10.6:n>=4?8.9:9.6,lh=size*1.45;
      const roomLines=Math.max(0,Math.floor((ty-(yb+10))/lh));
      const hl=r.highlights||[];
      const hlLines=Math.min(hl.length?hl.length+1:0,Math.max(0,Math.floor(roomLines*0.45)));
      const descLines=Math.max(0,roomLines-hlLines);
      if(r.description&&descLines>0) ty=para(tx,ty,r.description,size,tw,descLines,BODY,1.45);
      if(hlLines>1){
        ty-=4;txt(tx,ty-size,L.highlights,size,true,AC);ty-=lh;
        // Two columns when there's width to spare.
        const cols=tw>300?2:1,colW=(tw-(cols-1)*12)/cols,perCol=Math.max(1,hlLines-1);
        hl.slice(0,perCol*cols).forEach((h2,k)=>{
          const c=cols===2?Math.floor(k/perCol):0,rI=cols===2?k%perCol:k;
          const yy=ty-rI*lh;
          if(yy-size<yb+6) return;
          rect(tx+c*(colW+12)+1,yy-size*0.72,4,4,AC);
          txt(tx+c*(colW+12)+12,yy-size,S.fit(h2,size,false,colW-14),size,false,BODY);
        });
      }
    });
  }
  nextPage();

  // ══ Page 3 — investment summary + scope ══
  frame(3);header(L.pricingTitle);
  {
    let y=TOPC;
    const cols=[{k:'#',w:26,a:'l'},{k:L.colItem,w:CW-26-46-112-118,a:'l'},{k:L.colQty,w:46,a:'r'},{k:L.colUnit,w:112,a:'r'},{k:L.colAmount,w:118,a:'r'}];
    const xs=[];cols.reduce((x,c)=>{xs.push(x);return x+c.w;},MX);
    const cell=(i,yy,s,size,bold,rgb)=>{const c=cols[i];if(c.a==='r')right(xs[i]+c.w-8,yy,s,size,bold,rgb);else txt(xs[i]+8,yy,S.fit(s,size,bold,c.w-14),size,bold,rgb);};
    round(MX,y-24,CW,24,5,AC);
    cols.forEach((c,i)=>cell(i,y-16,c.k,8.6,true,WHITE));
    y-=24;
    items.forEach((r,idx)=>{
      const rh=26;
      if(idx%2) rect(MX,y-rh,CW,rh,LIGHT);
      const priced=r.unit_price!==null&&r.unit_price!==undefined;
      cell(0,y-16.5,String(idx+1),9.2,false,MUTED);
      cell(1,y-16.5,r.name,9.6,false,INK);
      cell(2,y-16.5,String(r.qty),9.4,false,INK);
      cell(3,y-16.5,priced?S.fit(`${money(r.unit_price,r.currency)}${per(r)}`,8.8,false,cols[3].w-12):L.onRequest,8.8,false,priced?INK:MUTED);
      cell(4,y-16.5,priced?money(r.unit_price*r.qty,r.currency):L.onRequest,9.4,true,priced?INK:MUTED);
      hline(MX,W-MX,y-rh,RULE,0.5);
      y-=rh;
    });
    y-=12;
    if(totals.priced){
      const bw=250,bx=W-MX-bw;
      txt(bx+12,y-11,L.subtotal,9.8,false,MUTED);right(W-MX-12,y-11,money(totals.subtotal,cur),9.8,true);
      y-=22;
      round(bx,y-30,bw,30,6,AC);
      txt(bx+12,y-19.5,S.fit(L.total,11,true,100),11,true,WHITE);right(W-MX-12,y-20.5,money(totals.total,cur),14,true,WHITE);
      y-=38;
    }
    const notes=[fill(L.pricesIn,{cur})];
    if(p.fx) notes.push(fill(L.fxNote,{from:p.fx.from,to:p.fx.to,rate:fxRateText(p.fx.rate),date:p.fx.date}));
    for(const nt of notes) y=para(MX,y,nt,8.6,CW,2,MUTED,1.4);
    y-=10;
    // Scope
    const scoped=items.filter(r=>r.inclusions.length||r.exclusions.length);
    if(scoped.length&&y-BOTTOM>90){
      y=sectionTitle(y,L.scopeTitle);
      const gap=16,cw=(CW-gap)/2,LS=8.9,LH=12.2;
      const per1=(y-BOTTOM-(scoped.length-1)*8)/scoped.length;
      scoped.forEach(r=>{
        const maxRows=Math.max(1,Math.floor((per1-46)/LH));
        round(MX,y-20,CW,20,5,TINT);txt(MX+10,y-13.8,S.fit(r.name,10,true,CW-20),10,true,INK);y-=26;
        txt(MX+4,y-9,L.included,8.4,true,GREEN);txt(MX+cw+gap+4,y-9,L.notIncluded,8.4,true,RED);y-=14;
        const colList=(list,x,rgb,mark)=>{
          let yy=y,used=0;
          if(!list.length){ txt(x+4,yy-LS,L.nothingListed,LS,false,MUTED); return 1; }
          for(const t of list){
            const ls=S.wrap(t,LS,false,cw-22,2);
            if(used+ls.length>maxRows) break;
            mark(x+4,yy-LS+1);
            ls.forEach((l,j)=>txt(x+18,yy-LS-j*LH,l,LS,false,BODY));
            yy-=ls.length*LH;used+=ls.length;
          }
          return used;
        };
        const tick=(x,yy)=>o(`${GREEN} RG 1.4 w 1 J 1 j ${x} ${yy+3.4} m ${x+2.7} ${yy+0.6} l ${x+7.2} ${yy+6.4} l S`);
        const cross=(x,yy)=>o(`${RED} RG 1.3 w 1 J ${x+0.6} ${yy+0.6} m ${x+6.2} ${yy+6.2} l ${x+0.6} ${yy+6.2} m ${x+6.2} ${yy+0.6} l S`);
        const a=colList(r.inclusions,MX,GREEN,tick),b=colList(r.exclusions,MX+cw+gap,RED,cross);
        y-=Math.max(a,b)*LH+10;
      });
    }
  }
  nextPage();

  // ══ Page 4 — why us, next steps, terms, acceptance, contact ══
  frame(4);header(fill(L.whyUs,{biz:biz||'Us'}));
  {
    const contactH=74,contactY=BOTTOM+2;
    const signH=92;
    const limitY=contactY+contactH+signH+12;
    // Drawn twice: once to measure, then again with the free space spread between the blocks,
    // so the page reads evenly whether the AI wrote a little or a lot.
    const body=(sp,grow)=>{
      let y=TOPC+6;
      const ben=(p.benefits||[]).slice(0,4);
      if(ben.length){
        const gap=12,bw=(CW-gap)/2,bh=46+grow;
        ben.forEach((b,i)=>{
          const x=MX+(i%2)*(bw+gap),yy=y-Math.floor(i/2)*(bh+gap);
          round(x,yy-bh,bw,bh,8,TINT);
          circle(x+18,yy-bh/2,9,AC);
          o(`${WHITE} RG 1.5 w 1 J 1 j ${x+13.5} ${yy-bh/2} m ${x+16.8} ${yy-bh/2-3.3} l ${x+22.5} ${yy-bh/2+3.5} l S`);
          S.wrap(b,9.2,false,bw-46,2).forEach((l,k,arr)=>txt(x+36,yy-bh/2+(arr.length>1?2.5:-3.2)-k*12.4,l,9.2,false,INK));
        });
        y-=Math.ceil(ben.length/2)*(bh+gap)+6+sp;
      }
      // Next steps (numbered) and terms side by side
      const gap=18,cw=(CW-gap)/2;
      let yl=sectionTitle(y,L.nextSteps,MX,cw),yr=sectionTitle(y,L.terms,MX+cw+gap,cw);
      (p.next_steps||[]).slice(0,4).forEach((s2,i)=>{
        if(yl-30<limitY) return;
        circle(MX+9,yl-6,8,AC);center(MX+9,yl-9,String(i+1),8.5,true,WHITE);
        const ls=S.wrap(s2,9.2,false,cw-28,2);
        ls.forEach((l,k)=>txt(MX+24,yl-9.5-k*12.6,l,9.2,false,BODY));
        yl-=Math.max(20,ls.length*12.6+6)+sp/4;
      });
      (p.terms||[]).slice(0,5).forEach(t=>{ if(yr-26<limitY) return; yr=bullet(MX+cw+gap,yr,t,9,cw,2,BODY)-sp/4; });
      y=Math.min(yl,yr)-6-sp;
      // Closing words in a quote box.
      if(p.closing&&y-44>limitY){
        const ls=S.wrap(p.closing,10.2,false,CW-40,Math.min(3,Math.floor((y-limitY-20)/15)));
        const bh=ls.length*15+20;
        round(MX,y-bh,CW,bh,8,TINT);rect(MX,y-bh+8,3,bh-16,AC);
        txt(MX+14,y-24,'\u201C',22,true,AC);
        ls.forEach((l,k)=>txt(MX+30,y-10-10.2-k*15,l,10.2,false,INK));
        y-=bh+sp;
      }
      return y;
    };
    const mark=ops.length;
    const free=body(0,0)-limitY;
    ops.length=mark;
    body(Math.max(0,Math.min(28,free/4)),Math.max(0,Math.min(14,free/10)));
    // Acceptance + signatures, fixed just above the contact card
    let sy=contactY+contactH+signH;
    txt(MX,sy-12,L.acceptance,12,true,INK);hline(MX,W-MX,sy-19,RULE,0.6);
    para(MX,sy-24,L.acceptText,8.8,CW,2,MUTED,1.4);
    const sw=(CW-40)/2,ly=contactY+contactH+24;
    [[MX,fill(L.forCompany,{biz:biz||'-'}),L.authorised],[MX+sw+40,`${L.acceptedBy}: ${p.customer?.name||''}`.replace(/:\s*$/,''),L.signDate]].forEach(([x,a,b])=>{
      hline(x,x+sw,ly,'0.55 0.58 0.62',0.8);
      txt(x,ly-12,S.fit(a,9,true,sw),9,true,INK);txt(x,ly-23,S.fit(b,8.2,false,sw),8.2,false,MUTED);
    });
    // Contact card
    round(MX,contactY,CW,contactH-8,10,AC);
    txt(MX+18,contactY+contactH-30,S.fit(L.contactTitle,12,true,CW-36),12,true,WHITE);
    const bits=[phone?`${L.phone}: ${line(phone,40)}`:'',email?`${L.email}: ${line(email,80)}`:'',site?`${L.web}: ${site}`:''].filter(Boolean).join('   |   ');
    if(bits) txt(MX+18,contactY+contactH-47,S.fit(bits,9,false,CW-36),9,false,WHITE);
    txt(MX+18,contactY+12,S.fit(L.thankYou,9.6,true,CW-36),9.6,true,WHITE);
  }
  pages.push(ops);

  // ── Write the PDF ──
  const enc=new TextEncoder();
  const objs=[];const reserve=()=>{objs.push(null);return objs.length;};
  const put=(n,v)=>{objs[n-1]=v;};
  const cat=reserve(),pagesObj=reserve(),f1=reserve(),f2=reserve();
  const imgObjs=pics.map(img=>{const id=reserve();const sm=img.smask?reserve():0;return {img,id,sm};});
  const pageObjs=pages.map(()=>({page:reserve(),content:reserve()}));
  const embedded=S.fonts(reserve,put);
  put(cat,'<</Type /Catalog /Pages 2 0 R>>');
  put(pagesObj,`<</Type /Pages /Kids [${pageObjs.map(x=>`${x.page} 0 R`).join(' ')}] /Count ${pages.length}>>`);
  put(f1,'<</Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding>>');
  put(f2,'<</Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding>>');
  imgObjs.forEach(({img,id,sm})=>{
    put(id,{dict:`<</Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /${img.cs} /BitsPerComponent 8 /Filter /${img.filter}${img.decode?' /Decode [1 0 1 0 1 0 1 0]':''}${sm?` /SMask ${sm} 0 R`:''} /Length ${img.data.length}>>`,data:img.data});
    if(sm) put(sm,{dict:`<</Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.smask.length}>>`,data:img.smask});
  });
  const xobjs=imgObjs.map((x,i)=>`/Im${i+1} ${x.id} 0 R`).join(' ');
  const res=`<</Font <</F1 ${f1} 0 R /F2 ${f2} 0 R${embedded?` ${embedded}`:''}>>${xobjs?` /XObject <<${xobjs}>>`:''}>>`;
  pages.forEach((pg,i)=>{
    const content=enc.encode(pg.join('\n'));
    put(pageObjs[i].page,`<</Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents ${pageObjs[i].content} 0 R /Resources ${res}>>`);
    put(pageObjs[i].content,{dict:`<</Length ${content.length}>>`,data:content});
  });
  const parts=[];let pos=0;const offs=[];
  const w=x=>{const b=typeof x==='string'?enc.encode(x):x;parts.push(b);pos+=b.length;};
  w('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  objs.forEach((ob,i)=>{
    offs[i+1]=pos;
    if(typeof ob==='string') w(`${i+1} 0 obj\n${ob}\nendobj\n`);
    else{ w(`${i+1} 0 obj\n${ob.dict}\nstream\n`);w(ob.data);w('\nendstream\nendobj\n'); }
  });
  const xref=pos;
  w(`xref\n0 ${objs.length+1}\n0000000000 65535 f \n`);
  for(let n=1;n<=objs.length;n++) w(`${String(offs[n]).padStart(10,'0')} 00000 n \n`);
  w(`trailer\n<</Size ${objs.length+1} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
  const out=new Uint8Array(pos);let at=0;for(const b of parts){out.set(b,at);at+=b.length;}
  return out;
}

// The shaper for a proposal in `lang`: Helvetica only for English; HarfBuzz + that script's Noto
// font otherwise. hb: psLoadHarfBuzz's result; fonts: {ml,hi,ta} font bytes.
export function pcaShaper(lang,{hb=null,fonts={}}={}){
  const {safe,esc,textWidth}=taPdf;
  if(lang==='en'||!hb||!fonts?.[lang]) return psCreateShaper(null,{},{safe,esc,textWidth});
  return psCreateShaper(hb,{[lang]:fonts[lang]},{safe,esc,textWidth});
}

export function pcaPdfName(p){
  const slug=s=>String(s||'').replace(/[^a-z0-9]+/gi,'-').replace(/^-|-$/g,'').slice(0,50);
  return `Proposal-${slug(p?.customer?.name)||slug(p?.items?.[0]?.name)||'proposal'}${p?.ref?`-${slug(p.ref)}`:''}.pdf`;
}

// Which catalogue items the proposal covers: those named in this message; else the item this lead
// was last shown (lastShownId); else, for a small catalogue (up to PCA_MAX_ITEMS items), all of them.
export function pcaPickItems(items,named,{lastShownId=null}={}){
  const active=(items||[]).filter(i=>i&&i.status!=='inactive');
  if(named?.length) return named.slice(0,PCA_MAX_ITEMS);
  const last=lastShownId!=null&&active.find(i=>String(i.id)===String(lastShownId));
  if(last) return [last];
  return active.length&&active.length<=PCA_MAX_ITEMS?active:[];
}
// Stable key for "the same items" (dedupe within PCA_RESEND_WINDOW_MS).
export const pcaItemsKey=items=>(items||[]).map(i=>String(i.id)).sort().join(',');
