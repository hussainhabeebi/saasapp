// Hospitality style "Hillora" (hospitality-hillora.js): intro with the stay questions → details →
// property buttons → photos & details → auto handover, with AI answers in between.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HILLORA_NAV, HILLORA_HANDOVER_MS, HILLORA_INTRO_DEFAULT, HILLORA_CONFIRM_TEXT, hilloraTwoStep, hilloraThanksText, hilloraIsStyle, hilloraDecide, hilloraUnitPage, hilloraMoreTap,
  hilloraUnitDetailsText, hilloraCleanDetails, hilloraParseDetails, hilloraIsDetailsReply, hilloraStaffLink, hilloraQual,
  hilloraSummaryLines, hilloraHandoverExpired, hilloraHandoverLiftable, hilloraReleasePatch, hilloraIntroText, hilloraMissing,
  hilloraAskMissingText, hilloraMergeDetails, hilloraDetailsFromQual, hilloraRankUnits, hilloraUnitsPromptText,
  hilloraUnitQuestionsText, hilloraIsPaidClaim, hilloraParty, hilloraFits, hilloraQuote, hilloraOrderOptions, hilloraOptionText,
  hilloraOptionRows, hilloraNoOptionsText, hilloraBookingDetailsText, hilloraConfirmedText, hilloraBookingRef, hilloraBuildVoucherPdf,
  hilloraAiContextText, hilloraVoucherNotes, hilloraGuestsText } from './hospitality-hillora.js';

const U=(id, name, extra={})=>({id, name, capacity_adults:2, capacity_children:1, unit_type:'Villa', ...extra});
const units=[U(1, 'Pool Villa', {amenities:'Private pool\nWi-Fi', description:'Hill view villa.', image_url_1:'https://x/1.jpg'}), U(2, 'Garden Cottage'), U(3, 'Tree House', {capacity_children:0})];
const today=new Date('2026-11-21T00:00:00Z');
const decide=(text, o={})=>hilloraDecide({text, units, ctx:{}, ...o});

test('Hillora needs Hospitality on and the style', ()=>{
  assert.equal(hilloraIsStyle({hospitality_enabled:'Yes', hospitality_style:'hillora'}), true);
  assert.equal(hilloraIsStyle({hospitality_enabled:'No', hospitality_style:'hillora'}), false);
  for(const s of ['h3', 'resorts_v1', 'resort', 'hotel', '']) assert.equal(hilloraIsStyle({hospitality_enabled:'Yes', hospitality_style:s}), false);
});

test('the auto-reply is the Hillora one with the stay questions; Settings can replace it', ()=>{
  const t=hilloraIntroText({});
  assert.equal(t, HILLORA_INTRO_DEFAULT);
  assert.match(t, /^Thank you for contacting \*Hillora Tales\*!/);
  assert.ok(t.includes('Your perfect hill-stay experience begins here.'));
  for(const q of ['*Check-in Date:*', '*Check-out Date:*', '*Number of Guests:*', "*Group Type:* Mixed Group / Bachelor's",
    '*Preferred Stay Type:* Resort / Homestay / Pool Villa', 'Our team will get back to you shortly.']) assert.ok(t.includes(q), q);
  assert.equal(hilloraIntroText({hillora_intro:'  Hello from us!  '}), 'Hello from us!');
  assert.match(HILLORA_CONFIRM_TEXT, /^Thank you for sharing your travel details!/);
  assert.ok(HILLORA_CONFIRM_TEXT.includes('best available options and prices'));
  assert.equal(hilloraThanksText(), HILLORA_CONFIRM_TEXT);
});

test('two steps: a new guest gets the auto-reply, the next message the confirmation + handover', ()=>{
  assert.equal(hilloraTwoStep({isNewLead:true}), 'intro');
  assert.equal(hilloraTwoStep({ctx:{}}), 'intro');
  assert.equal(hilloraTwoStep({ctx:{form:'sent'}}), 'confirm');
  assert.equal(hilloraTwoStep({ctx:{form:'asked'}}), 'confirm');
  // After a finished visit (handover lifted) the flow starts again.
  assert.equal(hilloraTwoStep({ctx:{form:'done'}}), 'intro');
  assert.equal(hilloraTwoStep({ctx:{form:'booked'}}), 'intro');
  // A guest mid-booking from the earlier flow keeps the old steps.
  for(const form of ['options', 'details', 'confirm', 'claimed']) assert.equal(hilloraTwoStep({ctx:{form}}), null, form);
});

test('a greeting or a new guest gets the intro', ()=>{
  assert.deepEqual(decide('hi'), {type:'intro'});
  assert.deepEqual(decide('Hello there!'), {type:'intro'});
  assert.deepEqual(decide('ok', {isNewLead:true}), {type:'intro'});
  assert.deepEqual(decide('rates', {}), {type:'intro'});
  // No units set up → the normal bot answers.
  assert.equal(hilloraDecide({text:'hi', units:[]}), null);
});

test('100% AI in between: questions are the AI\'s; only a new guest or the details wait get a follow-up', ()=>{
  const q='is breakfast included in the stay?';
  assert.deepEqual(decide(q, {isNewLead:true}), {type:'intro', aiFirst:true});
  // The questions are already out: the AI answers alone, they are not asked again.
  assert.equal(decide(q, {ctx:{form:'sent'}}), null);
  assert.equal(decide(q, {ctx:{form:'asked'}}), null);
  for(const form of ['options', 'confirm', 'claimed', 'booked']) assert.equal(decide(q, {ctx:{form}}), null, form);
  assert.equal(decide('ok thanks', {ctx:{form:'sent'}}), null);
  // While the payment is awaited, small talk is the AI's too.
  assert.equal(decide('hello', {ctx:{form:'confirm'}}), null);
  assert.equal(decide('nice place', {ctx:{form:'booked'}}), null);
});

test('the details reply moves the flow on; an option tap works at any step', ()=>{
  assert.deepEqual(decide('Asha, 20 Dec, 22 Dec, 2 adults', {ctx:{form:'sent'}, gotDetails:true}), {type:'details'});
  assert.deepEqual(decide('20 Dec to 22 Dec, 2 adults', {isNewLead:true, gotDetails:true}), {type:'details'});
  // New dates once the options are out are checked again.
  assert.deepEqual(decide('25 Dec to 27 Dec, 2 adults', {ctx:{form:'options'}, gotDetails:true}), {type:'details'});
  assert.deepEqual(decide('Pool Villa'), {type:'unit', unitId:1});
  assert.deepEqual(decide('Pool Villa', {ctx:{form:'sent'}}), {type:'unit', unitId:1});
  assert.deepEqual(decide('pool villa please', {ctx:{form:'options'}}), {type:'unit', unitId:1});
  assert.deepEqual(decide('Pool Villa', {ctx:{form:'confirm'}}), {type:'unit', unitId:1});
  assert.deepEqual(decide('tree house'), {type:'unit', unitId:3});
  assert.deepEqual(decide('hi', {ctx:{form:'options'}}), {type:'options', page:1});
  assert.deepEqual(decide('hi', {ctx:{form:'details'}}), {type:'options', page:1});
});

test('"paid" while the payment is awaited', ()=>{
  for(const t of ['PAID', 'paid', 'Payment done', 'I have paid', 'amount transferred', 'gpay done']) assert.equal(hilloraIsPaidClaim(t), true, t);
  for(const t of ['how do I pay?', 'where should I pay', '', 'ok']) assert.equal(hilloraIsPaidClaim(t), false, t);
  assert.deepEqual(decide('paid', {ctx:{form:'confirm'}}), {type:'paid'});
  assert.deepEqual(decide('payment done', {ctx:{form:'claimed'}}), {type:'paid'});
  assert.notDeepEqual(decide('paid', {ctx:{form:'options'}}), {type:'paid'});
});

test('other properties / more pages show the options again', ()=>{
  assert.deepEqual(decide(HILLORA_NAV.otherUnits), {type:'options', page:1});
  assert.deepEqual(decide('↩ Other units'), {type:'options', page:1});
  assert.deepEqual(decide('other properties'), {type:'options', page:1});
  assert.deepEqual(hilloraMoreTap('More units · page 2'), {page:2});
  const many=Array.from({length:14}, (_, i)=>U(i+1, `Unit ${i+1}`));
  const p1=hilloraUnitPage(many, 1);
  assert.equal(p1.rows.length, 10);
  assert.equal(p1.rows[9].title, 'More units · page 2');
  assert.deepEqual(hilloraDecide({text:p1.rows[9].title, units:many}), {type:'options', page:2});
});

test('properties matching the requirement and pool preference come first, none hidden', ()=>{
  const list=[U(1, 'A Cottage', {unit_type:'Resort'}), U(2, 'B Home', {unit_type:'Homestay', amenities:'Private pool'}), U(3, 'C Home', {unit_type:'Homestay'})];
  assert.deepEqual(hilloraRankUnits(list, {}).map(u=>u.id), [1, 2, 3]);
  assert.deepEqual(hilloraRankUnits(list, {requirement:'Homestay', pool:'With Pool'}).map(u=>u.id), [2, 3, 1]);
  assert.deepEqual(hilloraRankUnits(list, {requirement:'Homestay', pool:'Without Pool'}).map(u=>u.id), [3, 2, 1]);
  assert.deepEqual(hilloraRankUnits(list, {requirement:'Resort'}).map(u=>u.id), [1, 2, 3]);
  assert.match(hilloraUnitsPromptText({name:'Asha Nair'}), /^Thank you Asha! 🙏[\s\S]*select a property/);
});

test('unit details: name, guests, type, amenities and description, no price', ()=>{
  const t=hilloraUnitDetailsText({...units[0], base_rate:9000});
  assert.match(t, /\*Pool Villa\*/);
  assert.match(t, /2 adults \+ 1 child · Villa/);
  assert.match(t, /Private pool, Wi-Fi/);
  assert.match(t, /Hill view villa\./);
  assert.doesNotMatch(t, /9000|₹/);
});

test('answers are cleaned; checkout before checkin rolls to the next year', ()=>{
  assert.deepEqual(hilloraCleanDetails({checkin:'2026-12-30', checkout:'2 Jan', rooms:'1', requirement:'Resort', pool:'Without Pool', adults:'2', kids_6_12:'', kids_below_6:'nil'}, today),
    {checkin:'2026-12-30', checkout:'2027-01-02', rooms:'1', requirement:'Resort', pool:'Without Pool', adults:'2', kids_below_6:'0'});
  assert.equal(hilloraCleanDetails({checkin:String(Date.UTC(2026, 11, 20))}, today).checkin, '2026-12-20');
  assert.deepEqual(hilloraCleanDetails({requirement:'Resort / Homestay', pool:'With Pool / Without Pool'}, today), {});
  assert.deepEqual(hilloraCleanDetails({name:'9876543210'}, today), {});
  assert.deepEqual(hilloraCleanDetails({name:' *Asha* '}, today), {name:'Asha'});
});

test('the auto-reply filled in and sent back is read', ()=>{
  const fill={'*Check-in Date:*':'*Check-in Date:* 20/12/2026', '*Check-out Date:*':'*Check-out Date:* 22 Dec', '*Number of Guests:*':'*Number of Guests:* 6',
    "*Group Type:* Mixed Group / Bachelor's":'*Group Type:* Bachelors', '*Preferred Stay Type:* Resort / Homestay / Pool Villa':'*Preferred Stay Type:* Pool Villa'};
  let t=HILLORA_INTRO_DEFAULT;
  for(const [k, v] of Object.entries(fill)) t=t.replace(k, v);
  const f=hilloraParseDetails(t, today);
  assert.equal(f.checkin, '2026-12-20');
  assert.equal(f.checkout, '2026-12-22');
  assert.equal(f.guests, '6');
  assert.equal(f.group, "Bachelor's");
  assert.equal(f.requirement, 'Pool Villa');
  // Sent back unfilled: nothing (the template's own choices are not an answer).
  assert.deepEqual(hilloraParseDetails(HILLORA_INTRO_DEFAULT, today), {});
  // Free text.
  const free=hilloraParseDetails('20 Dec to 22 Dec, 8 members, family, homestay', today);
  assert.deepEqual({...free, pool:undefined}, {checkin:'2026-12-20', checkout:'2026-12-22', guests:'8', group:'Mixed Group', requirement:'Homestay', pool:undefined});
  // Without the bold marks, and only the lines the guest filled.
  const part=hilloraParseDetails('Name: Asha\nCheck-in Date: 5 Jan\nRequirement: Resort / Homestay\nAdults (Above 12 years): 3', today);
  assert.deepEqual(part, {name:'Asha', checkin:'2027-01-05', adults:'3'});
  // The previous greeting's labels still work.
  assert.deepEqual(hilloraParseDetails('Check in date : 20 Dec\nCheckout date : 22 Dec\nRequirements : Homestay with pool\nAge 6 to 12 : 2', today),
    {checkin:'2026-12-20', checkout:'2026-12-22', requirement:'Homestay', pool:'With Pool', kids_6_12:'2'});
});

test('typed details: free text and bare answers', ()=>{
  const free=hilloraParseDetails('20 Dec to 22 Dec, 1 room, resort, no pool, 2 adults', today);
  assert.deepEqual(free, {checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', requirement:'Resort', pool:'Without Pool', adults:'2'});
  assert.deepEqual(hilloraParseDetails('my name is Rahul, 2 adults on 5 jan', today), {name:'Rahul', checkin:'2027-01-05', adults:'2'});
  const bare=hilloraParseDetails('Asha, 20 Dec, 22 Dec, 1, Resort with pool, 2, 1, 0', today);
  assert.deepEqual(bare, {name:'Asha', checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', requirement:'Resort', pool:'With Pool', adults:'2', kids_6_12:'1', kids_below_6:'0'});
  const noName=hilloraParseDetails('20 Dec, 22 Dec, 1, Homestay, 2, 1, 0', today);
  assert.deepEqual(noName, {checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', requirement:'Homestay', adults:'2', kids_6_12:'1', kids_below_6:'0'});
  assert.equal(hilloraIsDetailsReply('2 adults', hilloraParseDetails('2 adults', today)), false);
  assert.equal(hilloraIsDetailsReply('20 Dec, 2 adults', hilloraParseDetails('20 Dec, 2 adults', today)), true);
  assert.equal(hilloraIsDetailsReply('is the pool open?', hilloraParseDetails('is the pool open?', today)), false);
  // Once the missing details were asked for, one is enough.
  assert.equal(hilloraIsDetailsReply('2 adults', hilloraParseDetails('2 adults', today), {asked:true}), true);
});

test('only the dates are the minimum; answers merge over earlier ones', ()=>{
  assert.deepEqual(hilloraMissing({name:'Asha', checkin:'2026-12-20'}), ['checkout']);
  assert.deepEqual(hilloraMissing({checkin:'a', checkout:'b'}), []);
  const ask=hilloraAskMissingText({name:'Asha', checkin:'2026-12-20'});
  assert.match(ask, /^Thank you Asha! 🙏 To check availability, please also share:\n\n\*Check-out Date:\*$/);
  assert.deepEqual(hilloraMergeDetails({name:'Asha', adults:'2'}, {adults:'3', checkin:'2026-12-20'}), {name:'Asha', adults:'3', checkin:'2026-12-20'});
  assert.deepEqual(hilloraDetailsFromQual(hilloraQual({name:'Asha', adults:'2'}, '')), {name:'Asha', adults:'2'});
  // No guests given: shown as to be confirmed, never asked.
  assert.equal(hilloraGuestsText({}), 'To be confirmed');
});

test('Rahul\'s reply (name, dates, pool, no guest count) is enough to move on', ()=>{
  const f=hilloraParseDetails('Rahul kumar R\nDec 31\nJan 1\n10to 12\nAvailable\nWith pool', today);
  assert.deepEqual(f, {name:'Rahul kumar R', checkin:'2026-12-31', checkout:'2027-01-01', pool:'With Pool'});
  assert.equal(hilloraIsDetailsReply('x', f), true);
  assert.deepEqual(hilloraMissing(f), []);
});

test('rooms and guests: only adults and 6–12s take a bed', ()=>{
  const f={rooms:'2', adults:'4', kids_6_12:'2', kids_below_6:'1'};
  assert.deepEqual(hilloraParty(f), {rooms:2, adults:4, kids:2, small:1});
  assert.equal(hilloraGuestsText(f), '4 Adults, 2 Children (6–12), 1 Child (below 6)');
  assert.equal(hilloraFits({capacity_adults:2, capacity_children:1}, f), true);
  assert.equal(hilloraFits({capacity_adults:2, capacity_children:0}, f), false);
  assert.equal(hilloraFits({capacity_adults:2, capacity_children:1}, {rooms:'1', adults:'3'}), false);
  assert.equal(hilloraFits({capacity_adults:0}, {adults:'9'}), true);
});

test('rates × nights × rooms; a stay with no rate is "on request"', ()=>{
  const q=hilloraQuote([{date:'2026-12-20', rate:5000}, {date:'2026-12-21', rate:6000}], 2);
  assert.deepEqual(q, {nights:2, rooms:2, per_room:11000, per_night:5500, total:22000, priced:true, currency:'INR'});
  assert.equal(hilloraQuote([{date:'2026-12-20', rate:0}], 1).priced, false);
});

test('options: best fit first, then the cheaper; the guest\'s pick on top; none pushed otherwise', ()=>{
  const mk=(id, name, extra, total)=>({unit:U(id, name, extra), quote:{total, priced:total>0, rooms:1, nights:2, per_night:total/2, currency:'INR'}});
  const list=[mk(1, 'Own Resort', {unit_type:'Resort', amenities:'Pool'}, 20000), mk(2, 'Pine Home', {unit_type:'Homestay', amenities:'Private pool'}, 9000),
    mk(3, 'Tea Home', {unit_type:'Homestay'}, 7000), mk(4, 'Mist Home', {unit_type:'Homestay'}, 0)];
  assert.deepEqual(hilloraOrderOptions(list, {}).map(o=>o.unit.id), [3, 2, 1, 4]);
  assert.deepEqual(hilloraOrderOptions(list, {requirement:'Homestay', pool:'With Pool'}).map(o=>o.unit.id), [2, 3, 4, 1]);
  assert.deepEqual(hilloraOrderOptions(list, {requirement:'Homestay', pool:'With Pool'}, 'Own Resort').map(o=>o.unit.id)[0], 1);
});

test('option card, select rows, no-availability and booking details', ()=>{
  const f={name:'Asha', checkin:'2026-12-20', checkout:'2026-12-22', rooms:'1', adults:'2', kids_6_12:'1'};
  const o={unit:U(2, 'Pine Homestay', {unit_type:'Homestay', amenities:'Private pool\nBonfire', description:'No pets.'}), property:{name:'Hillora Tales'},
    quote:{nights:2, rooms:1, per_room:12000, per_night:6000, total:12000, priced:true, currency:'INR'}};
  const card=hilloraOptionText(1, o, f);
  assert.match(card, /^\*Option 1 – Pine Homestay\* · Hillora Tales/);
  for(const re of [/🏡 Type: Homestay/, /📅 Check-in: Sun, 20 Dec/, /📅 Check-out: Tue, 22 Dec \(2 nights\)/, /🛏️ Rooms: 1/, /Guests: 2 Adults, 1 Child \(6–12\)/,
    /🏊 Pool: With Pool/, /Facilities: Private pool, Bonfire/, /💰 Total: \*₹12,000\* \(₹6,000\/night\)/, /📝 No pets\./]) assert.match(card, re);
  assert.deepEqual(hilloraOptionRows([o]), [{title:'Pine Homestay', value:'Pine Homestay', desc:'Option 1 · ₹12,000 · With Pool'}]);
  assert.match(hilloraOptionText(1, {...o, quote:{...o.quote, priced:false, total:0}}, f), /Rate: shared by our team on request/);
  assert.match(hilloraNoOptionsText(f), /couldn't find a stay that's free for \*Sun, 20 Dec → Tue, 22 Dec\*/);
  const b=hilloraBookingDetailsText(o, f, {deposit:3000, payUrl:'https://rzp.io/l/x', until:'3:30 PM'});
  for(const re of [/^\*Booking Details 🌲\*/, /Stay: \*Pine Homestay\*/, /Check-in: Sun, 20 Dec/, /Rooms: 1/, /Guests: 2 Adults/, /Total Amount: \*₹12,000\*/,
    /Advance to confirm: \*₹3,000\* \(balance ₹9,000 at check-in\)/, /\*Please proceed with the payment to confirm your booking\.\*/, /Pay here: https:\/\/rzp\.io\/l\/x/, /reply \*PAID\*.*until 3:30 PM/]) assert.match(b, re);
  // Full payment: no advance line; no link → the UPI text.
  const full=hilloraBookingDetailsText(o, f, {deposit:12000, payText:'UPI: hillora@okhdfc'});
  assert.doesNotMatch(full, /Advance/);
  assert.match(full, /💳 UPI: hillora@okhdfc/);
});

test('confirmation message and booking reference', ()=>{
  assert.equal(hilloraBookingRef(42), 'HT-00042');
  const t=hilloraConfirmedText({bookingRef:'HT-00042', guestName:'Asha', stay:'Pine Homestay', checkin:'2026-12-20', checkout:'2026-12-22', rooms:1,
    f:{adults:'2'}, total:12000, paid:3000, currency:'INR'});
  for(const re of [/^\*🎉 Booking Confirmed!\*/, /Thank you for choosing \*Hillora Tales Vagamon\* 🌲😊/, /Guest Name: Asha/, /Stay: Pine Homestay/,
    /Booking Amount: ₹12,000/, /Paid: ₹3,000 · Balance: ₹9,000/, /Booking ID: HT-00042/, /Booking Status: \*Confirmed ✅\*/, /voucher is shared below/]) assert.match(t, re);
});

test('the voucher is a one-page PDF with the booking on it', ()=>{
  const bytes=hilloraBuildVoucherPdf({bookingId:42, guestName:'Asha Nair', phone:'+91 98000 00001', stay:'Pine Homestay', checkin:'2026-12-20', checkout:'2026-12-22',
    rooms:1, f:{adults:'2', kids_6_12:'1'}, total:12000, paid:3000, currency:'INR', paymentRef:'razorpay:pay_1'}, {business:'Hillora Tales Vagamon', phone:'+91 98765 43210'});
  const text=new TextDecoder('latin1').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/Count 1/);
  for(const s of ['BOOKING VOUCHER', 'Booking ID: HT-00042', 'CONFIRMED', 'Asha Nair', 'Pine Homestay', 'INR 12,000', 'INR 3,000', 'INR 9,000', 'Razorpay pay_1', 'IMPORTANT STAY / CHECK-IN INSTRUCTIONS'])
    assert.ok(text.includes(s), s);
  assert.deepEqual(hilloraVoucherNotes({hillora_voucher_notes:'- Check-in 1 PM\n\n• Check-out 11 AM'}), ['Check-in 1 PM', 'Check-out 11 AM']);
});

test('the AI is told the real options, rates and booking', ()=>{
  const f={checkin:'2026-12-20', checkout:'2026-12-22', adults:'2'};
  const o={unit:U(2, 'Pine Homestay', {unit_type:'Homestay'}), quote:{nights:2, rooms:1, total:12000, priced:true, currency:'INR'}};
  const t=hilloraAiContextText({ctx:{form:'options'}, f, options:[o]});
  assert.match(t, /Option 1: Pine Homestay — Homestay, Without Pool, total ₹12,000 for 2 night\(s\) × 1 room\(s\)/);
  assert.match(t, /never invent a price/);
  assert.match(hilloraAiContextText({ctx:{form:'options'}, f, options:[]}), /No stay is free/);
  assert.match(hilloraAiContextText({ctx:{form:'claimed'}, f, hold:{unit_name:'Pine Homestay', check_in:'2026-12-20', check_out:'2026-12-22', total_amount:12000, currency:'INR', status:'payment_claimed'}}), /the team is verifying it/);
  assert.match(hilloraAiContextText({ctx:{form:'sent'}, f:{adults:'2'}}), /Still needed to check availability: Check-in Date, Check-out Date/);
});

test('staff chat link names the property and dates', ()=>{
  const link=hilloraStaffLink('+91 98765 43210', {unit:'Pool Villa', f:{checkin:'2026-12-20', checkout:'2026-12-22'}});
  assert.equal(link, 'https://wa.me/919876543210?text='+encodeURIComponent("Hi, I'd like to book Pool Villa (2026-12-20 to 2026-12-22)."));
  assert.equal(hilloraStaffLink(''), '');
  assert.equal(hilloraStaffLink('123'), '');
});

test('details become qual answers and a summary for the team', ()=>{
  const f={name:'Asha', checkin:'2026-12-20', rooms:'1', adults:'2'};
  const q=hilloraQual(f, 'Pool Villa');
  assert.equal(q.hillora_unit, 'Pool Villa');
  assert.equal(q.hillora_name, 'Asha');
  assert.equal(q.hillora_checkin, '2026-12-20');
  assert.equal(q.travel_month, '2026-12');
  const lines=hilloraSummaryLines(f, 'Pool Villa');
  assert.equal(lines[0], 'Property: Pool Villa');
  assert.ok(lines.includes('Name: Asha'));
  assert.ok(lines.includes('Check-out Date: —'));
  assert.ok(lines.includes('Number of Guests: —'));
  assert.ok(lines.includes('Adults (Above 12 years): 2'));
  assert.ok(!lines.some(l=>/^Below 6 years/.test(l)));
});

test('the handover lifts after 2 days; a teammate\'s manual takeover does not', ()=>{
  const now=Date.parse('2026-11-21T12:00:00Z');
  const at=iso=>({Handover:'Yes', HandoverAt:iso, Stage:'human_handover'});
  assert.equal(hilloraHandoverExpired(at(new Date(now-HILLORA_HANDOVER_MS+60000).toISOString()), now), false);
  assert.equal(hilloraHandoverExpired(at(new Date(now-HILLORA_HANDOVER_MS).toISOString()), now), true);
  assert.equal(hilloraHandoverExpired({Handover:'No', HandoverAt:'2026-01-01'}, now), false);
  assert.equal(hilloraHandoverExpired({Handover:'Yes', HandoverAt:''}, now), false);
  assert.equal(hilloraHandoverLiftable({...at('2026-11-01T00:00:00Z'), HandoverBy:'staff@x.com'}, now), false);
  assert.equal(hilloraHandoverLiftable(at('2026-11-01T00:00:00Z'), now), true);
});

test('lifting marks the lead new, unless the team moved its stage on', ()=>{
  assert.deepEqual(hilloraReleasePatch({Stage:'human_handover'}), {Handover:'No', HandoverBy:'', HandoverAt:null, SlaAlerted:'No', Stage:'new'});
  assert.equal(hilloraReleasePatch({Stage:'booked'}).Stage, undefined);
  assert.equal(hilloraReleasePatch({Stage:'booked'}).Handover, 'No');
});

// ── worker.js: silence while handed over, and the 2-day lift ──
import { afterEach } from 'node:test';
import { engineHandoverSilenceTurn, hilloraReleaseProcessClient } from './worker.js';
const realFetch=globalThis.fetch;
afterEach(()=>{ globalThis.fetch=realFetch; });
function fakeDb(){
  const sql=[];
  const stmt=q=>({ bind(...a){ return {...stmt(q), args:a}; }, async run(){ sql.push(q); return {meta:{changes:1,last_row_id:1}}; }, async first(){ sql.push(q); return null; }, async all(){ sql.push(q); return {results:[]}; } });
  return { sql, prepare:q=>stmt(q), async batch(list){ return Promise.all(list.map(s=>s.run())); } };
}
function setup(lead, listLeads=[]){
  const nc=[], chatwoot=[];
  globalThis.fetch=async(url,opts={})=>{
    const u=String(url),method=opts.method||'GET';
    if(u.startsWith('https://nc.test')){ nc.push({u,method,body:opts.body?JSON.parse(opts.body):null}); return Response.json(method==='GET'?{list:/Handover,eq,Yes/.test(decodeURIComponent(u))?listLeads:[],columns:[]}:{Id:lead?.Id||1}); }
    if(u.startsWith('https://cw.test')){ chatwoot.push({u, body:opts.body}); return Response.json({}); }
    return Response.json({});
  };
  const env={DB:fakeDb(),NOCODB_BASE:'https://nc.test',NOCODB_TOKEN:'t'};
  const state={lead, leadId:lead?.Id||null, stage:lead?.Stage||'new', history:[], phone:'+919800000001', inboxId:'5'};
  const parsed={phone:'+919800000001',name:'Asha',convId:'77',mediaType:'text',mediaUrl:'',channel:'whatsapp'};
  return {env,state,parsed,nc,chatwoot};
}
const hc={Id:7, hospitality_enabled:'Yes', hospitality_style:'hillora', industry:'hospitality', chatwoot_base:'https://cw.test', chatwoot_account_id:'1', chatwoot_token:'x'};

test('Hillora: handed over less than 2 days ago → silent (message saved, no reply)', async()=>{
  const lead={Id:42, Stage:'human_handover', Handover:'Yes', HandoverAt:new Date(Date.now()-3600e3).toISOString()};
  const {env,state,parsed}=setup(lead);
  const r=await engineHandoverSilenceTurn(env, hc, '7', {id:'m1'}, state, parsed, 'any update?');
  assert.equal((await r.json()).skipped, 'hillora-handover');
});

test('Hillora: after 2 days the handover lifts on the next message, the lead is new and the bot answers', async()=>{
  const lead={Id:42, Stage:'human_handover', Handover:'Yes', HandoverAt:new Date(Date.now()-HILLORA_HANDOVER_MS-60e3).toISOString(), ConversationID:'77'};
  const {env,state,parsed,nc}=setup(lead);
  const r=await engineHandoverSilenceTurn(env, hc, '7', {id:'m1'}, state, parsed, 'hi');
  assert.equal(r, null);
  const patch=nc.find(x=>x.method==='PATCH' && x.body?.Handover==='No');
  assert.ok(patch);
  assert.equal(patch.body.Stage, 'new');
  assert.equal(state.stage, 'new');
  assert.equal(state.hilloraFresh, true);
});

test('Hillora cron: lifts only expired bot handovers', async()=>{
  const old=new Date(Date.now()-HILLORA_HANDOVER_MS-60e3).toISOString();
  const leads=[
    {Id:1, Stage:'human_handover', Handover:'Yes', HandoverAt:old, ConversationID:'11'},
    {Id:2, Stage:'human_handover', Handover:'Yes', HandoverAt:new Date().toISOString()},
    {Id:3, Stage:'human_handover', Handover:'Yes', HandoverAt:old, HandoverBy:'staff@x.com'},
    {Id:4, Stage:'booked', Handover:'Yes', HandoverAt:old},
  ];
  const {env,nc}=setup(null, leads);
  const out=await hilloraReleaseProcessClient(env, hc);
  assert.equal(out.released, 2);
  const patched=nc.filter(x=>x.method==='PATCH' && x.body?.Handover==='No');
  assert.deepEqual(patched.map(x=>x.body.Id).sort(), [1, 4]);
  assert.equal(patched.find(x=>x.body.Id===1).body.Stage, 'new');
  assert.equal(patched.find(x=>x.body.Id===4).body.Stage, undefined);
  // Not a Hillora client → nothing.
  assert.deepEqual(await hilloraReleaseProcessClient(env, {...hc, hospitality_style:'h3'}), {released:0});
});

// Hospitality audit (Dec 2026): a "hi" while the stay questions are out doesn't send them again.
test('greeting while waiting for the details is the AI\'s; "restart" still sends the intro', ()=>{
  assert.equal(decide('hi', {ctx:{form:'sent'}}), null);
  assert.equal(decide('restart', {ctx:{form:'sent'}})?.type, 'intro');
  assert.equal(decide('hi')?.type, 'intro');
});
