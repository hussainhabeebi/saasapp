// Campaigns → image/video header templates and carousels: Meta payload builders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mtVarCount, mtCleanButtons, mtBuildStandardComponents, mtBuildCarouselComponents, mtTemplateShape, mtIsRich, mtBuildSendComponents, mtPreviewText, mtMediaKeyValid } from './wa-media-templates.js';

test('variable count is the highest placeholder number', () => {
  assert.equal(mtVarCount('Hi {{1}}, your {{2}} is ready {{1}}'), 2);
  assert.equal(mtVarCount('no vars'), 0);
});

test('old string buttons still work, and quick replies are grouped first', () => {
  assert.deepEqual(mtCleanButtons(['Yes','No']).buttons, [{type:'QUICK_REPLY',text:'Yes'},{type:'QUICK_REPLY',text:'No'}]);
  const r=mtCleanButtons([{type:'URL',text:'Shop',url:'https://x.com/a'},{type:'QUICK_REPLY',text:'Stop'}]);
  assert.deepEqual(r.buttons.map(b=>b.type), ['QUICK_REPLY','URL']);
});

test('button checks: https links, phone with country code, Meta limits', () => {
  assert.match(mtCleanButtons([{type:'URL',text:'Shop',url:'http://x.com'}]).error, /https/);
  assert.match(mtCleanButtons([{type:'PHONE_NUMBER',text:'Call',phone_number:'123'}]).error, /country code/);
  assert.equal(mtCleanButtons([{type:'PHONE_NUMBER',text:'Call',phone_number:'+91 98470 12345'}]).buttons[0].phone_number, '+919847012345');
  assert.match(mtCleanButtons([1,2,3].map(i=>({type:'URL',text:'L'+i,url:'https://a.com'}))).error, /2 website/);
  assert.match(mtCleanButtons(['a','b','c'], {max:2}).error, /At most 2/);
});

test('image header template: handle and body examples sent for approval', () => {
  const {components, error}=mtBuildStandardComponents({header_format:'IMAGE', header_handle:'4::abc', body:'Hi {{1}}, {{2}} is 20% off', body_examples:['Asha'], footer:'Reply STOP', buttons:[{type:'URL',text:'Shop now',url:'https://shop.example/sale'}]});
  assert.equal(error, undefined);
  assert.deepEqual(components[0], {type:'HEADER', format:'IMAGE', example:{header_handle:['4::abc']}});
  assert.deepEqual(components[1].example, {body_text:[['Asha','Sample 2']]});
  assert.equal(components[2].type, 'FOOTER');
  assert.equal(components[3].buttons[0].url, 'https://shop.example/sale');
});

test('image header without an uploaded sample is refused', () => {
  assert.match(mtBuildStandardComponents({header_format:'IMAGE', body:'x'}).error, /sample image/);
});

test('text header keeps working like before', () => {
  const {components}=mtBuildStandardComponents({header_text:'Big sale', body:'Hello'});
  assert.deepEqual(components[0], {type:'HEADER', format:'TEXT', text:'Big sale'});
});

const card=(n, extra={})=>({header_handle:'h'+n, body:`Room ${n} from {{1}}`, buttons:[{type:'QUICK_REPLY',text:'Book'},{type:'URL',text:'Details',url:'https://x.com/'+n}], ...extra});

test('carousel: intro body + cards with header, body, buttons', () => {
  const {components, error}=mtBuildCarouselComponents({body:'Our picks for you, {{1}}', media_format:'IMAGE', cards:[card(1),card(2),card(3)]});
  assert.equal(error, undefined);
  assert.equal(components[0].type, 'BODY');
  assert.equal(components[1].type, 'CAROUSEL');
  assert.equal(components[1].cards.length, 3);
  const c0=components[1].cards[0].components;
  assert.deepEqual(c0[0], {type:'HEADER', format:'IMAGE', example:{header_handle:['h1']}});
  assert.deepEqual(c0[1].example, {body_text:[['Sample 1']]});
  assert.equal(c0[2].buttons.length, 2);
});

test('carousel rules: 2–10 cards, matching buttons, short card text, at least one button', () => {
  assert.match(mtBuildCarouselComponents({body:'x', cards:[card(1)]}).error, /2 to 10/);
  assert.match(mtBuildCarouselComponents({body:'x', cards:Array.from({length:11},(_,i)=>card(i))}).error, /2 to 10/);
  assert.match(mtBuildCarouselComponents({body:'x', cards:[card(1), card(2,{buttons:[{type:'QUICK_REPLY',text:'Book'}]})]}).error, /Card 2: every card needs the same buttons/);
  assert.match(mtBuildCarouselComponents({body:'x', cards:[card(1), card(2,{body:'y'.repeat(161)})]}).error, /Card 2: text is longer than 160/);
  assert.match(mtBuildCarouselComponents({body:'x', cards:[card(1), card(2,{buttons:[]})]}).error, /Card 2: add at least one button/);
  assert.match(mtBuildCarouselComponents({body:'x', cards:[card(1), card(2,{header_handle:''})]}).error, /Card 2: add an image/);
});

// A carousel as Meta / Chatwoot returns it after approval.
const approvedCarousel={name:'summer_rooms', language:'en', components:[
  {type:'BODY', text:'Hi {{1}}, our summer picks'},
  {type:'CAROUSEL', cards:[
    {components:[{type:'HEADER',format:'IMAGE'},{type:'BODY',text:'Deluxe from {{1}}'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:'Book'},{type:'URL',text:'See',url:'https://x.com'}]}]},
    {components:[{type:'HEADER',format:'IMAGE'},{type:'BODY',text:'Suite'},{type:'BUTTONS',buttons:[{type:'QUICK_REPLY',text:'Book'},{type:'URL',text:'See',url:'https://x.com'}]}]},
  ]},
]};

test('shape of an approved carousel', () => {
  const sh=mtTemplateShape(approvedCarousel);
  assert.equal(sh.kind, 'carousel');
  assert.equal(sh.body_vars, 1);
  assert.deepEqual(sh.cards.map(c=>c.body_vars), [1,0]);
  assert.equal(mtIsRich(approvedCarousel), true);
  assert.equal(mtIsRich({components:[{type:'BODY',text:'plain'}]}), false);
});

test('carousel send: one media link per card, card variables, quick-reply payloads', () => {
  const {components, error}=mtBuildSendComponents(approvedCarousel, {vars:['Asha'], cards:[{media_url:'https://w.dev/a.jpg', vars:['₹4,999']},{media_url:'https://w.dev/b.jpg'}]});
  assert.equal(error, undefined);
  assert.deepEqual(components[0], {type:'body', parameters:[{type:'text', text:'Asha'}]});
  const cards=components[1].cards;
  assert.equal(components[1].type, 'carousel');
  assert.deepEqual(cards[0].components[0], {type:'header', parameters:[{type:'image', image:{link:'https://w.dev/a.jpg'}}]});
  assert.deepEqual(cards[0].components[1], {type:'body', parameters:[{type:'text', text:'₹4,999'}]});
  assert.deepEqual(cards[0].components[2], {type:'button', sub_type:'quick_reply', index:'0', parameters:[{type:'payload', payload:'card0_0'}]});
  assert.equal(cards[1].card_index, 1);
  assert.equal(cards[1].components.length, 2); // header + quick reply, no body vars
});

test('carousel send refuses a card without media', () => {
  assert.match(mtBuildSendComponents(approvedCarousel, {cards:[{media_url:'https://w.dev/a.jpg'}]}).error, /Card 2/);
});

test('image header send needs the image link every time', () => {
  const t={components:[{type:'HEADER',format:'IMAGE'},{type:'BODY',text:'Hi {{1}}'}]};
  assert.match(mtBuildSendComponents(t, {vars:['A']}).error, /header image/);
  const {components}=mtBuildSendComponents(t, {vars:['A'], header_media_url:'https://w.dev/p.png'});
  assert.deepEqual(components, [
    {type:'header', parameters:[{type:'image', image:{link:'https://w.dev/p.png'}}]},
    {type:'body', parameters:[{type:'text', text:'A'}]},
  ]);
  const v=mtBuildSendComponents({components:[{type:'HEADER',format:'VIDEO'},{type:'BODY',text:'x'}]}, {header_media_url:'https://w.dev/v.mp4'});
  assert.deepEqual(v.components[0].parameters[0], {type:'video', video:{link:'https://w.dev/v.mp4'}});
});

test('chat history text fills variables and lists cards', () => {
  assert.equal(mtPreviewText(approvedCarousel, {vars:['Asha'], cards:[{vars:['₹4,999']}]}), 'Hi Asha, our summer picks\n\n[Card 1] Deluxe from ₹4,999\n\n[Card 2] Suite');
});

test('media keys are scoped to the client', () => {
  assert.equal(mtMediaKeyValid('bcmedia/7/abcdef0123456789abcd.jpg', 7), true);
  assert.equal(mtMediaKeyValid('bcmedia/7/abcdef0123456789abcd.jpg', 8), false);
  assert.equal(mtMediaKeyValid('bcmedia/7/../x.jpg', 7), false);
  assert.equal(mtMediaKeyValid('brandlogo/7/square-x.png', 7), false);
});
