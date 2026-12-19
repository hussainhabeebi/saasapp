// Auto proposal (General accounts): price-ask detection, the customer's market / currency /
// language, price conversion, the AI's words, and the 4-page PDF (English and Indic scripts).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pcaWantsPrice,pcaWantsProposal,pcaMarket,pcaLanguage,pcaRomanLang,pcaLocalizePrices,pcaPriceText,pcaPrompt,pcaParseAi,pcaAssemble,
  pcaBuildPdf,pcaShaper,pcaCaption,pcaPickItems,pcaItemsKey,pcaPdfName,PCA_LABELS,PCA_PAGES} from './pc-auto-proposal.js';
import {psLoadHarfBuzz,psRuns,psHasIndic} from './pdf-shaper.js';
import {pcContextBlock} from './product-catalog.js';

const HEATER={id:1,kind:'product',name:'Solar Water Heater 200L',category:'Solar',short_description:'Rooftop solar water heater.',details:'200 litre tank.',
  features:'5-year warranty\nWorks on cloudy days',inclusions:'Installation\nStand',exclusions:'Civil work',price:48500,currency:'INR',price_unit:'unit',status:'active',
  brochure_url:'https://drive.google.com/file/d/pdf1/view'};
const AMC={id:2,kind:'service',name:'Annual Maintenance',short_description:'Two service visits a year.',price:3500,currency:'INR',price_unit:'year',status:'active'};
const SURVEY={id:3,kind:'service',name:'Site Survey',price:null,currency:'INR',status:'active'};
const RATES={USD:1,INR:84.2,AED:3.6725};
const NOW=new Date('2026-12-12T10:00:00Z');

const vendor=new URL('./vendor/',import.meta.url);
let _hb=null;
const hb=async()=>_hb||(_hb=await psLoadHarfBuzz(await WebAssembly.compile(fs.readFileSync(new URL('harfbuzz/harfbuzz.wasm',vendor)))));
const FONTS={ml:fs.readFileSync(new URL('fonts/NotoSansMalayalam-Regular.ttf',vendor)),hi:fs.readFileSync(new URL('fonts/NotoSansDevanagari-Regular.ttf',vendor)),
  ta:fs.readFileSync(new URL('fonts/NotoSansTamil-Regular.ttf',vendor))};
const pageCount=pdf=>(Buffer.from(pdf).toString('latin1').match(/\/Type \/Page\b(?!s)/g)||[]).length;

test('price asks: English, Malayalam, Hindi, Tamil — script and romanised', () => {
  for(const t of ['What is the price?','how much for the heater','Send me a quotation','rate pls','price list','ethra aanu vila','Heater vila entha','kitna hai',
    'iska keemat kya hai','evlo aagum','enna vilai','ഇതിന് എത്ര വില?','इसकी कीमत क्या है','இதன் விலை எவ்வளவு?'])
    assert.equal(pcaWantsPrice(t), true, t);
  for(const t of ['hello','I want to separate the tanks','thanks','where is your shop','','ok'])
    assert.equal(pcaWantsPrice(t), false, t);
});

test('price or details both ask for a proposal', () => {
  assert.equal(pcaWantsProposal('full details please'), true);
  assert.equal(pcaWantsProposal('yes', {lastReply:'Want the full details? 😊'}), true);
  assert.equal(pcaWantsProposal('good morning'), false);
});

test('market: Indian numbers pay in INR; UAE, GCC and everyone else in AED', () => {
  assert.deepEqual(pcaMarket('+91 98470 12345'), {market:'IN',currency:'INR'});
  assert.deepEqual(pcaMarket('919847012345'), {market:'IN',currency:'INR'});
  assert.deepEqual(pcaMarket('+971 50 123 4567'), {market:'AE',currency:'AED'});
  assert.deepEqual(pcaMarket('00966501234567'), {market:'GCC',currency:'AED'});
  assert.deepEqual(pcaMarket('+97455123456'), {market:'GCC',currency:'AED'});
  assert.deepEqual(pcaMarket('+447700900123'), {market:'INTL',currency:'AED'});
  assert.deepEqual(pcaMarket('+14155550100'), {market:'INTL',currency:'AED'});
  assert.deepEqual(pcaMarket(''), {market:'INTL',currency:'AED'});
  assert.deepEqual(pcaMarket('ig:12345'), {market:'INTL',currency:'AED'});
});

test('language: Indian customers get Malayalam / Hindi / Tamil from the chat, everyone else English', () => {
  assert.equal(pcaLanguage({market:'AE',texts:['ഇതിന് എത്ര വില?']}), 'en');
  assert.equal(pcaLanguage({market:'INTL',texts:['कीमत?'],classifierLang:'hi'}), 'en');
  assert.equal(pcaLanguage({market:'IN',texts:['ഇതിന് എത്ര വില?']}), 'ml');
  assert.equal(pcaLanguage({market:'IN',texts:['इसकी कीमत क्या है']}), 'hi');
  assert.equal(pcaLanguage({market:'IN',texts:['இதன் விலை எவ்வளவு?']}), 'ta');
  assert.equal(pcaLanguage({market:'IN',texts:['price?','ഹലോ']}), 'ml', 'an earlier message in script decides');
  assert.equal(pcaLanguage({market:'IN',texts:['heater ethra aanu vila']}), 'ml');
  assert.equal(pcaLanguage({market:'IN',texts:['bhai iska rate kitna hai']}), 'hi');
  assert.equal(pcaLanguage({market:'IN',texts:['evlo aagum sollunga']}), 'ta');
  assert.equal(pcaLanguage({market:'IN',texts:['ధర ఎంత?']}), 'en', 'Telugu → English');
  assert.equal(pcaLanguage({market:'IN',texts:['What is the price?']}), 'en');
  assert.equal(pcaLanguage({market:'IN',texts:['price?'],classifierLang:'ta'}), 'ta');
  assert.equal(pcaLanguage({market:'IN',texts:['price?'],classifierLang:'te'}), 'en');
  assert.equal(pcaRomanLang('the price of the heater'), '');
});

test('prices convert to the customer currency, rounded up to a whole unit; unknown rates are never guessed', () => {
  const sel=[{item:HEATER,qty:1},{item:AMC,qty:2},{item:SURVEY,qty:1}];
  const aed=pcaLocalizePrices(sel,'AED',RATES,{now:NOW});
  assert.deepEqual(aed.rows.map(r=>[r.unit_price,r.currency]), [[2116,'AED'],[153,'AED'],[null,'AED']]);
  assert.equal(aed.fx.from, 'INR'); assert.equal(aed.fx.to, 'AED'); assert.equal(aed.fx.date, '2026-12-12');
  const inr=pcaLocalizePrices(sel,'INR',RATES);
  assert.deepEqual(inr.rows.map(r=>r.unit_price), [48500,3500,null]);
  assert.equal(inr.fx, null);
  // No INR rate stored: stays in INR rather than inventing a conversion.
  const none=pcaLocalizePrices([{item:HEATER,qty:1}],'AED',null);
  assert.deepEqual([none.rows[0].unit_price,none.rows[0].currency], [48500,'INR']);
  assert.equal(pcaPriceText(HEATER,'AED',RATES), 'AED 2,116 / unit');
  assert.equal(pcaPriceText(SURVEY,'AED',RATES), '');
});

test('the AI writes in the customer language and never a price', () => {
  const {system,user}=pcaPrompt({business:'SunBright',customer:'Rahul',lang:'ml',selection:[{item:HEATER,qty:1}],transcript:'Customer: vila ethra?'});
  assert.match(system, /Malayalam/);
  assert.match(system, /Never write any price/);
  assert.match(user, /id: 1/);
  // English back when Malayalam was asked → not usable.
  assert.equal(pcaParseAi(JSON.stringify({summary:'A great heater for you.'}),{lang:'ml'}), null);
  const ok=pcaParseAi(JSON.stringify({title:'സോളാർ',summary:'നിങ്ങൾക്കായി മികച്ച ഹീറ്റർ.',items:[{id:'1',description:'വിവരണം',highlights:['ഒന്ന്']}]}),{lang:'ml'});
  assert.equal(ok.items.get('1').description, 'വിവരണം');
  assert.equal(pcaParseAi('not json'), null);
});

test('without the AI the proposal goes in English from the catalogue', () => {
  const p=pcaAssemble({selection:[{item:HEATER,qty:1}],ai:null,lang:'ml',currency:'INR',customer:{name:'Rahul'},business:'SunBright',now:NOW,ref:'PRP-2026-0001'});
  assert.equal(p.lang, 'en');
  assert.equal(p.auto, true);
  assert.match(p.summary, /Solar Water Heater 200L: Rooftop solar water heater\./);
  assert.deepEqual(p.items[0].highlights, ['5-year warranty','Works on cloudy days']);
  assert.deepEqual(p.items[0].inclusions, ['Installation','Stand']);
  assert.match(p.terms[0], /15 days/);
  assert.equal(pcaPdfName(p), 'Proposal-Rahul-PRP-2026-0001.pdf');
});

test('captions in each language name the currency', () => {
  const base={items:[{name:'Solar Water Heater 200L'}],currency:'AED'};
  assert.match(pcaCaption({...base,lang:'en'}), /proposal for \*Solar Water Heater 200L\*\. All prices are in AED/);
  assert.match(pcaCaption({...base,lang:'ml',currency:'INR'}), /INR-ൽ/);
  assert.match(pcaCaption({...base,lang:'hi',currency:'INR'}), /INR में/);
  assert.match(pcaCaption({...base,lang:'ta',currency:'INR'}), /INR-இல்/);
  for(const l of ['ml','hi','ta']) assert.deepEqual(Object.keys(PCA_LABELS[l]).sort(), Object.keys(PCA_LABELS.en).sort(), `${l} has every label`);
});

test('which items: the ones named, else the one last shown, else a small catalogue', () => {
  assert.deepEqual(pcaPickItems([HEATER,AMC],[AMC]).map(i=>i.id), [2]);
  assert.deepEqual(pcaPickItems([HEATER,AMC],[],{lastShownId:1}).map(i=>i.id), [1]);
  assert.deepEqual(pcaPickItems([HEATER,AMC,SURVEY],[]).map(i=>i.id), [1,2,3]);
  const many=Array.from({length:6},(_,i)=>({...AMC,id:10+i}));
  assert.deepEqual(pcaPickItems(many,[]), [], 'a big catalogue needs the item named');
  assert.equal(pcaItemsKey([AMC,HEATER]), '1,2');
});

test('the AI context never carries a price — it announces the custom proposal instead', () => {
  const ctx=pcContextBlock([HEATER],{autoProposal:true});
  assert.doesNotMatch(ctx, /AED \d|INR \d/);
  assert.match(ctx, /Price: only in the custom proposal/);
  assert.match(ctx, /custom proposal PDF with the pricing is sent automatically/);
  assert.doesNotMatch(pcContextBlock([HEATER]), /sent automatically right after/);
  assert.match(pcContextBlock([HEATER]), /team will prepare a custom proposal/);
});

test('English proposal PDF: always exactly 4 pages, 1 to 4 items', () => {
  for(const n of [1,2,4]){
    const sel=[HEATER,AMC,SURVEY,{...AMC,id:9,name:'Extra Service'}].slice(0,n).map(item=>({item,qty:1}));
    const p=pcaAssemble({selection:sel,ai:null,currency:'AED',rates:RATES,customer:{name:'Ahmed'},business:'SunBright Solar',now:NOW,ref:'PRP-2026-0002'});
    const pdf=pcaBuildPdf(p,{shaper:pcaShaper('en'),business:'SunBright Solar',phone:'+971 4 000 0000',now:NOW});
    const s=Buffer.from(pdf).toString('latin1');
    assert.equal(pageCount(pdf), PCA_PAGES, `${n} items`);
    assert.ok(s.startsWith('%PDF-1.4'));
    assert.match(s, /AED 2,116/);
    assert.match(s, /Page 4 of 4/);
    assert.doesNotMatch(s, /FontFile2/, 'no embedded font for English');
  }
});

test('Malayalam / Hindi / Tamil proposal PDFs embed the script font and stay 4 pages', async () => {
  const h=await hb();
  const ai={ml:{summary:'നിങ്ങൾക്കായി മികച്ച സോളാർ ഹീറ്റർ.',title:'സോളാർ ഹീറ്റർ'},hi:{summary:'आपके लिए बढ़िया सोलर हीटर।',title:'सोलर हीटर'},ta:{summary:'உங்களுக்கான சிறந்த சோலார் ஹீட்டர்.',title:'சோலார் ஹீட்டர்'}};
  for(const lang of ['ml','hi','ta']){
    const parsed=pcaParseAi(JSON.stringify(ai[lang]),{lang});
    const p=pcaAssemble({selection:[{item:HEATER,qty:1},{item:AMC,qty:1}],ai:parsed,lang,currency:'INR',customer:{name:'Rahul'},business:'SunBright',now:NOW,ref:'PRP-2026-0003'});
    assert.equal(p.lang, lang);
    const pdf=pcaBuildPdf(p,{shaper:pcaShaper(lang,{hb:h,fonts:FONTS}),business:'SunBright',now:NOW});
    const s=Buffer.from(pdf).toString('latin1');
    assert.equal(pageCount(pdf), PCA_PAGES, lang);
    assert.match(s, /\/Subtype \/Type0 .*\/Encoding \/Identity-H/);
    assert.match(s, new RegExp(`/F${lang} \\d+ 0 R`));
    assert.match(s, /FontFile2/);
    assert.match(s, /INR 48,500/, 'prices stay in Latin text');
  }
});

test('text runs: Indic script and Latin are split, spaces stay with the Latin side', () => {
  assert.deepEqual(psRuns('Solar ഹീറ്റർ 200L'), [{script:'',text:'Solar '},{script:'ml',text:'ഹീറ്റർ'},{script:'',text:' 200L'}]);
  assert.deepEqual(psRuns('नमस्ते दुनिया'), [{script:'hi',text:'नमस्ते दुनिया'}]);
  assert.equal(psHasIndic('hello'), false);
  assert.equal(psHasIndic('விலை'), true);
});

test('shaping: Malayalam conjuncts become fewer glyphs than characters', async () => {
  const sh=pcaShaper('ml',{hb:await hb(),fonts:FONTS});
  const ops=sh.draw(0,0,'പ്രൊപ്പോസൽ',10);
  const glyphs=(ops.match(/<[0-9a-f]{4}> Tj/g)||[]).length;
  assert.ok(glyphs>0&&glyphs<[...'പ്രൊപ്പോസൽ'].length, `${glyphs} glyphs`);
  assert.ok(sh.width('പ്രൊപ്പോസൽ',10)>20);
  assert.deepEqual(sh.wrap('ഒന്ന് രണ്ട് മൂന്ന് നാല്',10,false,60).length>1, true);
});
