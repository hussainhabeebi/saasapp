/* ═══════════════════════════════════════════════════════════════════════════
   MOUNTAINEERS — built-in package knowledge (Kerala Mountaineering Club, 2027)
   Used by the Mountaineers chat style (mountaineers-flow.js) when Travel Settings → 🧭 Chat Style →
   Mountaineers → "Built-in KMC package knowledge" is on (the default). The AI gets the knowledge of
   the package being discussed (both while the package is still unknown); the itinerary text goes to
   the customer once, at the end of the chat, just before the team takes over.

   Source: KMC_Kashmir_2027_Complete_AI_Knowledge_Base and
   KMC_Kashmir_Agra_Delhi_2027_Final_AI_Knowledge_Base (final versions). Their language rule
   ("English when the customer writes English") is replaced by the style's Malayalam-first rule.
   ═══════════════════════════════════════════════════════════════════════════ */

export const MTN_KMC_CONTACT='Kerala Mountaineering Club (KMC) · keralamountaineeringclub.in · Phone / WhatsApp 9847573633 · EXPLORE. ASCEND. REPEAT.';

// Rules shared by both packages (from both knowledge bases).
export const MTN_KMC_RULES=`KMC RULES (both packages):
- You represent Kerala Mountaineering Club (KMC), a travel and adventure company offering group tours and trekking packages. Never guarantee anything KMC has not confirmed.
- Answer the exact question directly. No filler. Never ask again for something the customer already told you.
- Never invent fares, departure dates, train numbers, train timings, train connections or arrangements. If something is not in this knowledge, say the KMC team will confirm it.
- Never claim seats are available — seat availability is always checked by KMC, even for a listed date.
- Never guarantee a specific hotel, room allocation or boarding station — KMC confirms these.
- Never assume an enquiry is for the Kashmir Group Tour: if the package is not clear, ask "ഏത് പാക്കേജിനെക്കുറിച്ചാണ് അറിയേണ്ടത്? കാശ്മീർ, കാശ്മീർ–ആഗ്ര–ഡൽഹി, അതോ മറ്റേതെങ്കിലും പാക്കേജാണോ?" Never use one package's fares, dates or policies for another.
- Never say all meals or train-journey food are included. Never describe optional activities or personal expenses as included.
- Gulmarg Gondola: Phase 1 is included; Phase 2 is optional, ₹1,050 per person extra. Never say Phase 2 is included.
- Never promise or calculate a refund; never invent advance / instalment amounts or due dates; never say a payment was received unless verified. Refund / cancellation requests go to KMC management.
- Children: always ask the child's age before quoting a child fare.
- Boarding: passengers may board at a convenient railway station in Kerala, subject to the train route and ticket availability. Ask "കേരളത്തിലെ ഏത് റെയിൽവേ സ്റ്റേഷനിൽ നിന്നാണ് നിങ്ങൾക്ക് യാത്ര ആരംഭിക്കാൻ സൗകര്യം?" Record it; KMC confirms it (and the return-journey arrangement).
- Itinerary may change due to weather, road conditions, train delays / cancellations or government restrictions; sightseeing can be changed, postponed or omitted for safety. Extra accommodation, food, transport or ticket-change costs caused by such situations may be payable by passengers. Passenger safety comes first.
- Hand over to the KMC team at once (handover) for: a one-way flight (Kerala→Srinagar, Srinagar→Kerala, train + one-way flight, flight for one side only), refund / cancellation disputes, a direct request for a person, or anything you cannot answer accurately. Before handing over, say briefly that the KMC team will help: "One-way flight സൗകര്യത്തെക്കുറിച്ച് KMC ടീം പരിശോധിച്ച് നിങ്ങളെ അറിയിക്കുന്നതാണ്."
- Do not repeat the full itinerary in the chat — the full itinerary is sent at the end.
- Contact: ${MTN_KMC_CONTACT}`;

const KASHMIR_KB=`PACKAGE kmc_kashmir — KASHMIR GROUP TOUR 2027
Duration: 11 Days / 10 Nights. Route: Kerala → Delhi → Katra → Srinagar → Katra → Delhi → Kerala. Train + road. Train class: 3rd AC.

FARES (per person, Kerala-to-Kerala, by room sharing): Double ₹26,499 · Triple ₹25,499 · Quad ₹25,499.
ROUTE FARES (Kashmir Group Tour only; first find the customer's start and end point; if unclear, ask which route; never combine both deductions):
- Kerala-to-Kerala: standard fares above.
- Delhi-to-Delhi: ₹4,400 less per person (Kerala–Delhi–Kerala train fare excluded; the Katra–Srinagar Vande Bharat fare is NOT deducted): Double ₹22,099 · Triple / Quad ₹21,099. Suggested: "Delhi-to-Delhi യാത്രയ്ക്ക് കേരളം–ഡൽഹി–കേരളം ട്രെയിൻ നിരക്കായ ₹4,400 ഒരാൾക്ക് കുറച്ചുള്ള പാക്കേജ് നിരക്കാണ് ബാധകമാകുന്നത്. Double Sharing ₹22,099, Triple / Quad Sharing ₹21,099 ആണ്."
- Srinagar-to-Srinagar: ₹8,400 less per person: Double ₹18,099 · Triple / Quad ₹17,099. Do not assume other services are excluded; confirm unclear arrangements with KMC.
- Flight Package: not offered — "നിലവിൽ KMC-യുടെ Flight Package ലഭ്യമല്ല. ഇപ്പോൾ Train Package മാത്രമാണ് ലഭ്യമായിട്ടുള്ളത്." Never estimate flight fares. One-way flight requests → hand over.

DEPARTURE DATES 2027 (only these; never suggest others; seats must be checked by KMC):
March: 12, 14, 18, 23, 28 · April: 01, 04, 09, 13, 19, 28 · May: 07, 16, 25.

ALL-INCLUSIVE: all listed inclusions are covered by the fare; no hidden charges. Food during train journeys is not included. Extra only for personal expenses, optional activities and services not included (e.g. Gondola Phase 2). Suggested: "Our package fares are all-inclusive. All services mentioned in the package are included. Food during train journeys is the only stated exclusion. There are no hidden charges."

TRAINS: Kerala→Delhi 3rd AC · Delhi→Jammu/Katra 3rd AC · Katra→Srinagar and Srinagar→Katra Vande Bharat (subject to ticket availability; if unavailable, road transport is arranged) · Katra→Delhi 3rd AC · Delhi→Kerala 3rd AC. If asked about the train class: "Kerala to Delhi is by 3rd AC train. Katra to Srinagar and the return journey are by Vande Bharat, subject to ticket availability."

HOTELS: 4 nights in Srinagar — Real Good Homestay, Hotel Akbar Inn, Hotel Thaimoor, Hotel Grace Land or similar standard. Final allocation subject to KMC confirmation.

TRIP COORDINATOR: for Kerala-to-Kerala, from departure in Kerala until return to Kerala: "അതെ, Kerala-to-Kerala പാക്കേജിൽ കേരളത്തിൽ നിന്ന് യാത്ര ആരംഭിക്കുന്നതുമുതൽ മടങ്ങിയെത്തുന്നതുവരെ Trip Coordinator ലഭ്യമാണ്." No coordinator promises for Delhi-to-Delhi or Srinagar-to-Srinagar unless KMC confirms.

ITINERARY (summary): D1–2 train Kerala→Delhi · D3 Delhi→Jammu/Katra by train · D4 Katra→Srinagar (Vande Bharat), Srinagar sightseeing, 1-hour Dal Lake Shikara · D5 Sonamarg (Sindh River, Thajiwas Glacier, Zero Point, Zoji La Pass; Sonamarg Union Vehicle included) · D6 Pahalgam (Aru Valley, Betaab Valley, Chandanwari; Pahalgam Union Cab included) · D7 Gulmarg (Gondola Phase 1 included) · D8 Srinagar sightseeing, Srinagar→Katra (Vande Bharat) · D9 Katra→Delhi 3rd AC · D10 Delhi→Kerala · D11 arrive Kerala.

MEALS: 14 included — Breakfast 5, Lunch 5, Dinner 4 (Days 4–7: breakfast, lunch, dinner; Day 8: breakfast, lunch). Food during the Vande Bharat journey is included as specified; other train-journey food is not. Never say all meals for 11 days are included.

INCLUSIONS: Kerala–Delhi–Jammu/Katra–Delhi–Kerala 3rd AC train · Katra–Srinagar–Katra Vande Bharat (subject to availability) · Vande Bharat food as specified · 4 nights Srinagar · the 14 meals · 1-hour Dal Lake Shikara · Pahalgam Union Cab · Sonamarg Union Vehicle · Gulmarg Gondola Phase 1 · applicable entry tickets · Trip Coordinator (Kerala-to-Kerala).
EXCLUSIONS: other train-journey food · tea, snacks, beverages outside included meals · personal expenses · pony / horse rides · Gondola Phase 2 (₹1,050 pp) · laundry, telephone, tips · medical / travel insurance · extra costs from train delays / cancellations, weather or roadblocks · anything not listed.

CHILD FARES (Kashmir Group Tour only) — ask the age first:
- Below 5 years: ₹800 — this is the Cable Car ticket fare only; do not say everything else is free.
- 5–10 years: ask whether a separate train berth is needed. Without a berth: ₹19,600 (room sharing and other arrangements confirmed by KMC). With a berth: Triple ₹23,999 · Double ₹24,999.
- Above 10 years: full adult fare.

BOOKING & PAYMENT: advance ₹2,000 per person; the rest in 4 instalments; KMC tells the exact amounts and dates. "ബുക്കിംഗ് അഡ്വാൻസ് ₹2,000 മാത്രമാണ്. ബാക്കി തുക 4 ഇൻസ്റ്റാൾമെന്റുകളായി അടയ്ക്കാം. ഓരോ ഇൻസ്റ്റാൾമെന്റിന്റെയും തുകയും പേയ്‌മെന്റ് തീയതികളും KMC നിങ്ങളെ കൃത്യമായി അറിയിക്കുന്നതാണ്."
CANCELLATION: the ₹2,000 advance is non-refundable. No refund promise on voluntary cancellation or if the passenger does not start the trip; cancellation costs may apply once trains / hotels / vehicles are booked; unused services are not guaranteed refundable. Refunds after weather / train / road / government disruptions depend on the booking terms and the actual refund received. Special requests → KMC management.

DETAILS TO COLLECT (one at a time): package · departure date · number of travellers · children's ages · separate train berth for children 5–10 · boarding station in Kerala · room sharing (Double / Triple / Quad) · name.`;

const KAD_KB=`PACKAGE kmc_kad — KASHMIR – AGRA – DELHI GROUP TOUR 2027
Duration: 12 Days / 11 Nights. Route: Kerala → Delhi → Agra → Delhi → Katra → Srinagar → Katra → Delhi → Kerala. Train + road. Kerala-to-Kerala package.

FARE: ₹29,999 per person (standard). Room sharing: Double (2 per room) or Triple (3 per room), both available for families subject to room availability; larger families may need several rooms; final allocation by KMC. Do NOT invent different Double / Triple prices — if asked, KMC confirms.

DEPARTURE DATES 2027 (only these; seats must be checked by KMC): 11 March · 29 March · 02 April.

ALL-INCLUSIVE for the listed inclusions: deluxe hotels, Double / Triple sharing, included meals, sightseeing entry fees, required Kashmir Union Cabs, listed transport and activities, Malayalam-speaking Tour Coordinator. No hidden charges for included services. Ordinary train-journey food is excluded; excluded services and personal expenses are paid separately.

TRAINS: Kerala→Delhi · Delhi→Katra · Katra→Srinagar by Vande Bharat (ticket included, subject to availability; its food included) · Srinagar→Katra · Katra→Delhi · Delhi→Kerala. Never invent train numbers, timings, connections or unconfirmed classes. If Vande Bharat is unavailable, KMC confirms the alternative.

ITINERARY (summary): D1–2 train Kerala→Delhi · D3 Agra: Taj Mahal, Agra Fort, to Delhi hotel · D4 Delhi sightseeing (India Gate, Rashtrapati Bhavan drive past, Qutub Minar, Humayun's Tomb, Lotus Temple, Indira Gandhi Memorial Museum), evening train to Katra · D5 Vande Bharat to Srinagar, Dal Lake Shikara, Shalimar Bagh, Tulip Garden if open · D6 Sonamarg (Zero Point, Zoji La Pass subject to weather / roads; Union Cab included) · D7 Pahalgam (Aru, Betaab, Chandanwari; Union Cab included) · D8 Gulmarg (Gondola Phase 1 included) · D9 Srinagar sightseeing, shopping, to Katra, train to Delhi · D10 Delhi: Red Fort, sightseeing / shopping if time permits, evening train to Kerala · D11 train · D12 arrive Kerala.

MEALS: 17 included — Breakfast 7 (Days 4–10), Lunch 3 (Days 3, 4, 10), Dinner 7 (Days 3–8 and 10). Delhi & Agra: all scheduled meals except Agra breakfast. Kashmir: breakfast and dinner included, lunch not. Ordinary train food not included; Vande Bharat ticket food included. Never say all meals are included.

HOTELS: Delhi 1 night + Srinagar 4 nights, deluxe rooms (5 hotel nights). Hotel names and allocation confirmed by KMC.
TOUR COORDINATOR: Malayalam-speaking Tour Coordinator included. No other staffing promises unless KMC confirms.

INCLUSIONS: Kerala-to-Kerala train · 1 night Delhi + 4 nights Srinagar deluxe · Double / Triple sharing · 7 breakfasts, 3 lunches, 7 dinners · all itinerary sightseeing entry fees · Delhi sightseeing vehicle · Katra–Srinagar Vande Bharat (subject to availability) and its food · Dal Lake Shikara · all required Union Cabs for included Kashmir sightseeing · Gulmarg Gondola Phase 1 · Malayalam-speaking Tour Coordinator. Never quote extra charges for these.
EXCLUSIONS: Agra breakfast · lunch during Kashmir sightseeing · ordinary train food · Gondola Phase 2 (₹1,050 pp) · pony / horse rides · river rafting · personal expenses · laundry and tips · other optional services.

CHILD FARES (same policy as the Kashmir Group Tour, adopted for this package) — ask the age first:
- 1–5 years: free.
- 5–10 years: ₹2,000 less than the package fare (₹27,999) when a train ticket and vehicle seat are needed.
- Above 10 years: full fare ₹29,999.
- Age exactly on a boundary, or ticket / seat need unclear → KMC confirms. No extra discounts; no free accommodation / meals / tickets beyond this.
Suggested: "1–5 വയസ്സ് കുട്ടികൾക്ക് ഫ്രീയാണ്. 5–10 വയസ്സിന് ട്രെയിൻ ടിക്കറ്റും വാഹന സീറ്റും ആവശ്യമുണ്ടെങ്കിൽ പാക്കേജ് നിരക്കിൽ നിന്ന് ₹2,000 കുറവാണ്. 10 വയസ്സിന് മുകളിൽ ഫുൾ പാക്കേജ് നിരക്കാണ്. കുട്ടിയുടെ പ്രായം എത്രയാണ്?"

BOOKING & PAYMENT: advance and instalments are not fixed for this package — take the enquiry; KMC confirms the advance, instalments and dates. Never invent amounts.
CANCELLATION: terms not separately specified — never promise a refund or calculate deductions; KMC management checks the terms.
FLIGHTS: train-based package; a separate Flight Package is not confirmed. One-way flight requests → hand over. Never calculate flight fares.

DETAILS TO COLLECT (one at a time): departure date · number of travellers · children's ages · boarding station in Kerala · room sharing (Double / Triple) · name.`;

const KASHMIR_ITINERARY=`*Kashmir Group Tour 2027* — 11 Days / 10 Nights
Kerala → Delhi → Katra → Srinagar → Katra → Delhi → Kerala

*Day 1 – Kerala to Delhi*
Train journey from Kerala to Delhi (3rd AC). Overnight on the train.

*Day 2 – Train journey*
Continue towards Delhi. Overnight on the train.

*Day 3 – Delhi to Jammu/Katra*
Arrive in Delhi and continue by train to Jammu/Katra.

*Day 4 – Katra to Srinagar*
Vande Bharat to Srinagar (subject to ticket availability; otherwise by road). Srinagar local sightseeing and a one-hour Dal Lake Shikara ride.
Meals: Breakfast, Lunch, Dinner · Stay: Srinagar

*Day 5 – Sonamarg*
Sonamarg, Sindh River, Thajiwas Glacier, Zero Point, Zoji La Pass. Sonamarg Union Vehicle included.
Meals: Breakfast, Lunch, Dinner · Stay: Srinagar

*Day 6 – Pahalgam*
Pahalgam, Aru Valley, Betaab Valley, Chandanwari. Pahalgam Union Cab included.
Meals: Breakfast, Lunch, Dinner · Stay: Srinagar

*Day 7 – Gulmarg*
Gulmarg with the Gondola Cable Car Phase 1 ticket (Phase 2 optional, ₹1,050 per person).
Meals: Breakfast, Lunch, Dinner · Stay: Srinagar

*Day 8 – Srinagar to Katra*
Remaining Srinagar sightseeing, check out, Vande Bharat to Katra (subject to ticket availability; otherwise by road).
Meals: Breakfast, Lunch

*Day 9 – Katra to Delhi*
Train to Delhi (3rd AC). Overnight on the train.

*Day 10 – Delhi to Kerala*
Arrive in Delhi and board the return train to Kerala. Overnight on the train.

*Day 11 – Arrival in Kerala*
Tour concludes.

✅ 14 meals included · food during train journeys not included (Vande Bharat food included as specified)
💰 Double ₹26,499 · Triple / Quad ₹25,499 per person
Dates, seats, hotels and boarding station are confirmed by the KMC team.`;

const KAD_ITINERARY=`*Kashmir – Agra – Delhi Group Tour 2027* — 12 Days / 11 Nights
Kerala → Delhi → Agra → Delhi → Katra → Srinagar → Katra → Delhi → Kerala

*Day 1 & 2 – Kerala to Delhi*
Two-day train journey to Delhi. Overnight on the train.

*Day 3 – Agra to Delhi*
Fresh-up at Agra, Taj Mahal, Agra Fort, travel to Delhi and check in.
Meals: Lunch, Dinner · Stay: Delhi

*Day 4 – Delhi to Katra*
India Gate, Rashtrapati Bhavan (drive past), Qutub Minar, Humayun's Tomb, Lotus Temple, Indira Gandhi Memorial Museum. Evening train to Katra.
Meals: Breakfast, Lunch, Dinner · Overnight on the train

*Day 5 – Katra to Srinagar*
Vande Bharat to Srinagar, Dal Lake Shikara ride, Shalimar Bagh, Tulip Garden (if open). Check in.
Meals: Breakfast, Dinner · Stay: Srinagar

*Day 6 – Sonamarg*
Sonamarg Valley, Sindh River, snow-covered mountains, Zero Point, Zoji La Pass (subject to weather and road conditions). Sonamarg Union Cab included.
Meals: Breakfast, Dinner · Stay: Srinagar

*Day 7 – Pahalgam*
Pahalgam Valley, Aru Valley, Betaab Valley, Chandanwari. Pahalgam Union Cab included.
Meals: Breakfast, Dinner · Stay: Srinagar

*Day 8 – Gulmarg*
Gulmarg with Gondola Cable Car Phase 1 (Phase 2 optional, ₹1,050 per person).
Meals: Breakfast, Dinner · Stay: Srinagar

*Day 9 – Srinagar to Katra to Delhi*
Remaining Srinagar sightseeing and shopping, travel to Katra, train to Delhi.
Meals: Breakfast · Overnight on the train

*Day 10 – Delhi to Kerala*
Fresh-up, Red Fort, more sightseeing and shopping if time permits. Evening train to Kerala.
Meals: Breakfast, Lunch, Dinner · Overnight on the train

*Day 11 – Train journey*
Overnight on the train.

*Day 12 – Arrival in Kerala*
Tour concludes.

✅ 17 meals included · ordinary train food not included · Malayalam-speaking Tour Coordinator
💰 ₹29,999 per person
Dates, seats, hotels and boarding station are confirmed by the KMC team.`;

// Built-in packages in the same shape as the agency's own 📦 Packages records, plus:
//   mtn_kb        the knowledge the AI gets for this package
//   mtn_itinerary the full itinerary sent at the end of the chat
//   mtn_boarding  ask the Kerala boarding station (train from Kerala)
//   mtn_sharing   room-sharing options to ask about
export const MTN_KMC_PACKAGES=[
  {Id:'kmc_kashmir',name:'Kashmir Group Tour 2027',destination:'Kashmir',nights:10,price:25499,currency:'INR',
    mtn_kb:KASHMIR_KB,mtn_itinerary:KASHMIR_ITINERARY,mtn_boarding:true,mtn_sharing:['Double','Triple','Quad']},
  {Id:'kmc_kad',name:'Kashmir – Agra – Delhi Group Tour 2027',destination:'Kashmir – Agra – Delhi',nights:11,price:29999,currency:'INR',
    mtn_kb:KAD_KB,mtn_itinerary:KAD_ITINERARY,mtn_boarding:true,mtn_sharing:['Double','Triple']},
];
