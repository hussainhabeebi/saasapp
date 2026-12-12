/* ── Template Gallery (Campaigns → 🗓️ Template Gallery, broadcast.html) ─────────────────────────
   A calendar of marketing occasions (festivals, national days, shopping days) with ready-made
   WhatsApp template drafts and an auto-drawn poster for the image header. "Use this" fills the
   Manage Templates form; the merchant edits and submits it to Meta as usual.

   Dates: fixed days and rule-based days (Easter, Black Friday, Mother's Day…) are computed for any
   year. Lunar festivals (Diwali, Eid, Holi, Onam…) can't be computed reliably here — Islamic dates
   depend on the moon sighting and Hindu dates on the panchang — so they come from LUNAR_DATES
   below and are flagged `approx`. Add the next year's row each year; a festival with no row for a
   year simply doesn't show for that year.

   Classic script (no import/export) so broadcast.html can load it with <script src>; it sets
   globalThis.TemplateGallery. The date functions are pure and tested in
   tests/template-gallery.spec.js. */
(function(){
  'use strict';

  // Moon-sighting / panchang dates, YYYY-MM-DD. Check against a local calendar each year.
  const LUNAR_DATES={
    ramadan:    {2026:'2026-02-18', 2027:'2027-02-08', 2028:'2028-01-28'},
    eid_fitr:   {2026:'2026-03-20', 2027:'2027-03-10', 2028:'2028-02-27'},
    eid_adha:   {2026:'2026-05-27', 2027:'2027-05-17', 2028:'2028-05-05'},
    holi:       {2026:'2026-03-04', 2027:'2027-03-22', 2028:'2028-03-11'},
    raksha:     {2026:'2026-08-28', 2027:'2027-08-17'},
    onam:       {2026:'2026-08-26', 2027:'2027-09-12'},
    ganesh:     {2026:'2026-09-14', 2027:'2027-09-04'},
    navratri:   {2026:'2026-10-11', 2027:'2027-09-30'},
    diwali:     {2026:'2026-11-08', 2027:'2027-10-29', 2028:'2028-10-17'},
  };

  const pad=n=>String(n).padStart(2,'0');
  const ymd=d=>`${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
  const utc=(y,m,d)=>new Date(Date.UTC(y,m-1,d));
  const parse=s=>{ const [y,m,d]=String(s).split('-').map(Number); return utc(y,m,d); };
  const addDays=(d,n)=>new Date(d.getTime()+n*86400e3);
  const DAY=86400e3;

  // n-th weekday (0=Sun) of a month; n=-1 for the last one.
  function nthWeekday(y, m, weekday, n){
    if(n<0){ const last=utc(y,m+1,0); return addDays(last, -((last.getUTCDay()-weekday+7)%7)); }
    const first=utc(y,m,1);
    return addDays(first, (weekday-first.getUTCDay()+7)%7+(n-1)*7);
  }
  // Western Easter Sunday (anonymous Gregorian algorithm).
  function easter(y){
    const a=y%19, b=Math.floor(y/100), c=y%100, d=Math.floor(b/4), e=b%4, f=Math.floor((b+8)/25), g=Math.floor((b-f+1)/3);
    const h=(19*a+b-d-g+15)%30, i=Math.floor(c/4), k=c%4, l=(32+2*e+2*i-h-k)%7, m=Math.floor((a+11*h+22*l)/451);
    const month=Math.floor((h+l-7*m+114)/31), day=((h+l-7*m+114)%31)+1;
    return utc(y, month, day);
  }
  const fixed=(m,d)=>y=>utc(y,m,d);
  const lunar=(key, offset=0)=>y=>LUNAR_DATES[key]?.[y]?addDays(parse(LUNAR_DATES[key][y]), offset):null;

  // regions: india, gulf, global (global = shown to everyone).
  // colors: poster gradient. lead: days before the date to start the campaign.
  // greet/line/wish feed the template wording; offer: sample for {{2}} in Meta's review.
  const OCCASIONS=[
    {id:'new_year', name:'New Year', emoji:'🎆', regions:['global'], date:fixed(1,1), lead:5, colors:['#1E1B4B','#7C3AED'],
      greet:'Happy New Year', line:'Start the year with something special from us.', wish:'Wishing you a year full of good health, happy moments and new adventures. 🎉', offer:'New Year special: 15% off till 7 Jan'},
    {id:'sankranti', name:'Makar Sankranti & Pongal', emoji:'🪁', regions:['india'], date:fixed(1,14), lead:5, approx:true, colors:['#F59E0B','#DC2626'],
      greet:'Happy Sankranti', line:'Celebrate the harvest season with a festive treat from us.', wish:'May the harvest season bring you warmth, sweetness and prosperity. 🌾', offer:'Festive price on all orders this week'},
    {id:'republic_day', name:'Republic Day', emoji:'🇮🇳', regions:['india'], date:fixed(1,26), lead:4, colors:['#FF9933','#138808'],
      greet:'Happy Republic Day', line:'Celebrate with our Republic Day offer.', wish:'Proud to be Indian. Wishing you and your family a happy Republic Day.', offer:'Republic Day sale: up to 26% off'},
    {id:'valentines', name:"Valentine's Day", emoji:'💝', regions:['global'], date:fixed(2,14), lead:7, colors:['#BE123C','#F472B6'],
      greet:"Happy Valentine's", line:'Make it special for someone you love.', wish:'Wishing you a day full of love. 💖', offer:'Couple special: 2nd one at 50% off'},
    {id:'ramadan', name:'Ramadan', emoji:'🌙', regions:['gulf','india'], date:lunar('ramadan'), lead:7, approx:true, colors:['#0F3D3E','#C9A227'],
      greet:'Ramadan Kareem', line:'Our Ramadan specials are here for you and your family.', wish:'Wishing you a blessed and peaceful Ramadan. 🌙', offer:'Ramadan special: 20% off all month'},
    {id:'womens_day', name:"Women's Day", emoji:'💐', regions:['global'], date:fixed(3,8), lead:5, colors:['#7E22CE','#EC4899'],
      greet:"Happy Women's Day", line:'Celebrating you with a special treat.', wish:'Celebrating the strength and spirit of every woman. 💜', offer:"Women's Day: 20% off for her"},
    {id:'holi', name:'Holi', emoji:'🎨', regions:['india'], date:lunar('holi'), lead:6, approx:true, colors:['#DB2777','#2563EB'],
      greet:'Happy Holi', line:'Add more colour to your festival with our Holi offer.', wish:'May your life be filled with the colours of joy and love. 🌈', offer:'Holi offer: flat 15% off'},
    {id:'eid_fitr', name:'Eid al-Fitr', emoji:'🕌', regions:['gulf','india'], date:lunar('eid_fitr'), lead:7, approx:true, colors:['#065F46','#D4A017'],
      greet:'Eid Mubarak', line:'Celebrate Eid with our festive offer.', wish:'Eid Mubarak! May this Eid bring peace, happiness and blessings to you and your loved ones. 🌙', offer:'Eid offer: 20% off for 3 days'},
    {id:'easter', name:'Easter', emoji:'🐣', regions:['global'], date:easter, lead:5, colors:['#FBBF24','#A78BFA'],
      greet:'Happy Easter', line:'Hop in for our Easter special.', wish:'Wishing you a joyful Easter with family and friends. 🌷', offer:'Easter weekend: free gift with every order'},
    {id:'vishu', name:'Vishu', emoji:'🌼', regions:['india'], date:fixed(4,14), lead:6, approx:true, colors:['#EAB308','#16A34A'],
      greet:'Happy Vishu', line:'Start the new year with a Vishu special from us.', wish:'May this Vishu bring prosperity and happiness to your home. 🌼', offer:'Vishu offer: special prices this week'},
    {id:'summer', name:'Summer holidays', emoji:'🏖️', regions:['india','gulf'], date:fixed(4,20), lead:14, season:true, colors:['#0EA5E9','#F97316'],
      greet:'Summer is here', line:'Plan your summer early and save.', wish:'Wishing you a fun, relaxing summer break. ☀️', offer:'Early-bird summer deal: 10% off'},
    {id:'mothers_day', name:"Mother's Day", emoji:'🌷', regions:['global'], date:y=>nthWeekday(y,5,0,2), lead:7, colors:['#DB2777','#FDA4AF'],
      greet:"Happy Mother's Day", line:'Make Mom feel special with something from us.', wish:'To every mother: thank you for everything. 💗', offer:"Mother's Day gift: 15% off"},
    {id:'eid_adha', name:'Eid al-Adha', emoji:'🐑', regions:['gulf','india'], date:lunar('eid_adha'), lead:7, approx:true, colors:['#14532D','#CA8A04'],
      greet:'Eid al-Adha Mubarak', line:'Celebrate Eid with our festive offer.', wish:'Eid al-Adha Mubarak! Wishing you and your family joy and blessings. 🌙', offer:'Eid offer: 20% off for 3 days'},
    {id:'fathers_day', name:"Father's Day", emoji:'👔', regions:['global'], date:y=>nthWeekday(y,6,0,3), lead:7, colors:['#1E3A8A','#0EA5E9'],
      greet:"Happy Father's Day", line:'Something special for Dad, from us.', wish:'To every dad: thank you for always being there. 💙', offer:"Father's Day: 15% off for Dad"},
    {id:'independence_day', name:'Independence Day', emoji:'🇮🇳', regions:['india'], date:fixed(8,15), lead:5, colors:['#FF9933','#138808'],
      greet:'Happy Independence Day', line:'Celebrate freedom with our Independence Day sale.', wish:'Wishing you a proud and happy Independence Day. 🇮🇳', offer:'Freedom sale: up to 15% off'},
    {id:'raksha', name:'Raksha Bandhan', emoji:'🪢', regions:['india'], date:lunar('raksha'), lead:7, approx:true, colors:['#EA580C','#DB2777'],
      greet:'Happy Raksha Bandhan', line:'Find the perfect gift for your sibling.', wish:'Celebrating the bond between brothers and sisters. 💛', offer:'Rakhi special: free gift wrap + 10% off'},
    {id:'onam', name:'Onam', emoji:'🌸', regions:['india','gulf'], date:lunar('onam'), lead:10, approx:true, colors:['#CA8A04','#15803D'],
      greet:'Happy Onam', line:'Celebrate Onam with our festive offer.', wish:'May this Onam fill your home with happiness and prosperity. 🌸', offer:'Onam offer: special festive prices'},
    {id:'ganesh', name:'Ganesh Chaturthi', emoji:'🐘', regions:['india'], date:lunar('ganesh'), lead:6, approx:true, colors:['#EA580C','#FACC15'],
      greet:'Happy Ganesh Chaturthi', line:'Begin something new with our festive offer.', wish:'May Lord Ganesha bless you with wisdom and success. 🙏', offer:'Festive offer: 15% off'},
    {id:'saudi_national_day', name:'Saudi National Day', emoji:'🇸🇦', regions:['gulf'], date:fixed(9,23), lead:5, colors:['#065F46','#16A34A'],
      greet:'Happy Saudi National Day', line:'Celebrate with our National Day offer.', wish:'Happy National Day to all our friends in Saudi Arabia. 💚', offer:'National Day: 23% off'},
    {id:'navratri', name:'Navratri & Dussehra', emoji:'🪔', regions:['india'], date:lunar('navratri'), lead:6, approx:true, colors:['#B91C1C','#F59E0B'],
      greet:'Happy Navratri', line:'Nine days of celebration, nine reasons to shop with us.', wish:'May the festival bring you strength, joy and success. 🙏', offer:'Navratri offer: festive prices for 9 days'},
    {id:'dhanteras', name:'Dhanteras', emoji:'🪙', regions:['india'], date:lunar('diwali',-2), lead:5, approx:true, colors:['#92400E','#FACC15'],
      greet:'Happy Dhanteras', line:'An auspicious day to buy something new.', wish:'Wishing you wealth, health and prosperity this Dhanteras. ✨', offer:'Dhanteras special prices today'},
    {id:'diwali', name:'Diwali', emoji:'🪔', regions:['india','gulf'], date:lunar('diwali'), lead:10, approx:true, colors:['#7C2D12','#F59E0B'],
      greet:'Happy Diwali', line:'Light up the festival with our Diwali offer.', wish:'May this Diwali bring light, joy and prosperity to you and your family. 🪔', offer:'Diwali dhamaka: up to 25% off'},
    {id:'black_friday', name:'Black Friday', emoji:'🛍️', regions:['global'], date:y=>addDays(nthWeekday(y,11,4,4),1), lead:7, colors:['#0A0A0A','#DC2626'],
      greet:'Black Friday is here', line:'Our biggest deals of the year are live.', wish:'Happy shopping from all of us! 🛍️', offer:'Black Friday: up to 40% off'},
    {id:'cyber_monday', name:'Cyber Monday', emoji:'💻', regions:['global'], date:y=>addDays(nthWeekday(y,11,4,4),4), lead:3, colors:['#1D4ED8','#06B6D4'],
      greet:'Cyber Monday deals', line:'Last chance for our biggest online deals.', wish:'Happy shopping! 💻', offer:'Cyber Monday: extra 10% off online'},
    {id:'uae_national_day', name:'UAE National Day', emoji:'🇦🇪', regions:['gulf'], date:fixed(12,2), lead:6, colors:['#00732F','#D21034'],
      greet:'Happy UAE National Day', line:'Celebrate Eid Al Etihad with our National Day offer.', wish:'Happy Eid Al Etihad to everyone in the UAE. 🇦🇪', offer:'National Day: 55% off selected items'},
    {id:'christmas', name:'Christmas', emoji:'🎄', regions:['global'], date:fixed(12,25), lead:10, colors:['#14532D','#B91C1C'],
      greet:'Merry Christmas', line:'Unwrap our Christmas special.', wish:'Wishing you a merry Christmas full of joy, peace and love. 🎄', offer:'Christmas special: 20% off till 31 Dec'},
    {id:'year_end', name:'Year-end sale', emoji:'🎁', regions:['global'], date:fixed(12,26), lead:3, season:true, colors:['#4338CA','#DB2777'],
      greet:'Our year-end sale is on', line:'Best prices of the year, for a few days only.', wish:'Thank you for being with us this year. 💜', offer:'Year-end sale: up to 30% off'},
  ];

  // Not tied to a date: always in the gallery.
  const EVERGREEN=[
    {id:'new_arrival', name:'New arrival', emoji:'✨', colors:['#0E7C5A','#34D399'], headline:'Just arrived',
      body:'Hi {{1}}! Something new just arrived and we thought of you first: {{2}}.\n\nReply *YES* to see photos and prices.', examples:['Asha','our new summer collection'], buttons:[{type:'QUICK_REPLY',text:'Show me'},{type:'QUICK_REPLY',text:'Stop promotions'}]},
    {id:'flash_sale', name:'Flash sale', emoji:'⚡', colors:['#B91C1C','#F59E0B'], headline:'Flash sale',
      body:'Hi {{1}}! ⚡ Flash sale, today only: {{2}}.\n\nReply *YES* and we will reserve one for you.', examples:['Asha','flat 30% off till midnight'], buttons:[{type:'QUICK_REPLY',text:'Reserve mine'},{type:'QUICK_REPLY',text:'Stop promotions'}]},
    {id:'price_drop', name:'Price drop', emoji:'📉', colors:['#1D4ED8','#22D3EE'], headline:'Price drop',
      body:'Good news, {{1}}! The price of {{2}} has just dropped.\n\nReply *YES* to grab it before stock runs out.', examples:['Asha','the item you asked about'], buttons:[{type:'QUICK_REPLY',text:'Yes, interested'},{type:'QUICK_REPLY',text:'Stop promotions'}]},
    {id:'event_invite', name:'Event invite', emoji:'📣', colors:['#6D28D9','#F472B6'], headline:"You're invited",
      body:"Hi {{1}}, you're invited! 🎉\n\n{{2}}\n\nReply *YES* to save your spot.", examples:['Asha','Open house this Saturday, 10am–6pm'], buttons:[{type:'QUICK_REPLY',text:"I'll be there"},{type:'QUICK_REPLY',text:"Can't make it"}]},
    {id:'win_back', name:'We miss you', emoji:'💌', colors:['#BE185D','#FB7185'], headline:'We miss you',
      body:"Hi {{1}}, it's been a while and we miss you! Here's something to welcome you back: {{2}}.\n\nReply *YES* to use it.", examples:['Asha','10% off your next order'], buttons:[{type:'QUICK_REPLY',text:'Yes please'},{type:'QUICK_REPLY',text:'Stop promotions'}]},
  ];

  const FOOTER='Reply STOP to opt out';

  // The occurrence of an occasion in a given year, or null if its date isn't known for that year.
  function dateFor(o, year){ const d=o.date(year); return d?ymd(d):null; }

  // Occasions from `from` (YYYY-MM-DD) up to `days` ahead, for a region, soonest first. An occasion
  // already started stays listed on its own day.
  function upcoming(from, days, region){
    const start=parse(from), end=addDays(start, days), out=[];
    for(let y=start.getUTCFullYear(); y<=end.getUTCFullYear(); y++){
      for(const o of OCCASIONS){
        if(region&&region!=='all'&&!o.regions.includes('global')&&!o.regions.includes(region)) continue;
        const d=dateFor(o,y); if(!d) continue;
        const dt=parse(d);
        if(dt<start||dt>end) continue;
        const daysAway=Math.round((dt-start)/DAY);
        const campaign=addDays(dt, -o.lead);
        // Meta usually reviews within 24 hours; asking for 2 days before the campaign start leaves room for one rejection-and-fix.
        const submitBy=addDays(campaign, -2);
        out.push({id:o.id, name:o.name, emoji:o.emoji, date:d, year:y, daysAway, approx:!!o.approx, season:!!o.season,
          campaignStart:ymd(campaign<start?start:campaign), submitBy:ymd(submitBy), late:submitBy<start, occasion:o});
      }
    }
    return out.sort((a,b)=>a.date.localeCompare(b.date)||a.name.localeCompare(b.name));
  }

  function regionFromTimezone(tz){
    tz=String(tz||'');
    if(/Kolkata|Calcutta/.test(tz)) return 'india';
    if(/Dubai|Riyadh|Qatar|Kuwait|Bahrain|Muscat|Aden/.test(tz)) return 'gulf';
    return 'all';
  }

  // Template drafts for an upcoming occasion: an offer and a plain greeting.
  function drafts(item){
    const o=item.occasion, yy=item.year;
    return [
      {variant:'offer', label:'🎁 Offer', name:`${o.id}_${yy}_offer`, headline:o.greet, subline:'Special offer inside',
        body:`${o.greet}, {{1}}! ${o.emoji}\n\n${o.line}\n\n🎁 {{2}}\n\nReply *YES* and we'll share the details.`,
        examples:['Asha', o.offer], footer:FOOTER, buttons:[{type:'QUICK_REPLY',text:'Show me offers'},{type:'QUICK_REPLY',text:'Stop promotions'}]},
      {variant:'greeting', label:'💬 Greeting', name:`${o.id}_${yy}_wishes`, headline:o.greet, subline:'Warm wishes',
        body:`${o.greet}, {{1}}! ${o.emoji}\n\n${o.wish}\n\nWarm wishes from all of us.`,
        examples:['Asha'], footer:'', buttons:[]},
    ];
  }
  function evergreenDraft(e){
    return {variant:'evergreen', label:'Use this', name:e.id, headline:e.headline, subline:'', body:e.body, examples:e.examples, footer:FOOTER, buttons:e.buttons};
  }

  // Poster for the image header: 1080×1080 gradient card with the emoji, headline and business name.
  function drawPoster(canvas, {colors, emoji, headline, subline, business}){
    const W=1080, H=1080; canvas.width=W; canvas.height=H;
    const x=canvas.getContext('2d');
    const g=x.createLinearGradient(0,0,W,H); g.addColorStop(0,colors[0]); g.addColorStop(1,colors[1]);
    x.fillStyle=g; x.fillRect(0,0,W,H);
    x.globalAlpha=.12; x.fillStyle='#fff';
    [[180,170,220],[930,260,150],[860,900,260],[120,960,140]].forEach(([cx,cy,r])=>{ x.beginPath(); x.arc(cx,cy,r,0,Math.PI*2); x.fill(); });
    x.globalAlpha=1;
    x.textAlign='center'; x.textBaseline='middle';
    x.font='220px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.fillText(emoji||'✨', W/2, 360);
    x.fillStyle='#fff';
    x.shadowColor='rgba(0,0,0,.25)'; x.shadowBlur=18;
    let size=104; x.font=`800 ${size}px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`;
    while(x.measureText(headline).width>W-140&&size>48){ size-=6; x.font=`800 ${size}px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif`; }
    x.fillText(headline, W/2, 640);
    x.shadowBlur=0;
    if(subline){ x.font='500 46px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif'; x.globalAlpha=.92; x.fillText(subline, W/2, 740); x.globalAlpha=1; }
    if(business){
      x.font='700 40px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
      const label=String(business).slice(0,40), w=x.measureText(label).width+80;
      x.fillStyle='rgba(255,255,255,.18)'; x.beginPath(); x.roundRect?x.roundRect(W/2-w/2,900,w,80,40):x.rect(W/2-w/2,900,w,80); x.fill();
      x.fillStyle='#fff'; x.fillText(label, W/2, 941);
    }
    return canvas;
  }

  globalThis.TemplateGallery={OCCASIONS, EVERGREEN, LUNAR_DATES, nthWeekday:(y,m,w,n)=>ymd(nthWeekday(y,m,w,n)), easter:y=>ymd(easter(y)), dateFor, upcoming, regionFromTimezone, drafts, evergreenDraft, drawPoster};
})();
