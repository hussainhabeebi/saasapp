// Regression tests for the fixes made across the "message repetition" / quick-reply-buttons
// session (see ../FIXES.md for the full log). Most of these cover pure, synchronous logic with
// zero network access; a few mock `fetch` to test the Chatwoot-send functions' return values
// without a live worker or real credentials. Run with `npm test` from this directory, or
// `node --test`.
//
// Before editing any function tested here, read its entry in ../FIXES.md — these tests encode
// real, previously-observed production failures, not hypothetical edge cases.
import { test, describe } from 'node:test';
import { FLYINDO_DEFAULT_DESTINATIONS as FLY_DEFAULTS } from './flyindo-flow.js';
import assert from 'node:assert/strict';
import {
  engineIsPersonalContact,
  driveFolderId,
  driveParseFolderImageIds,
  ecomPhotoshootMatchProduct,
  driveSniffImageType,
  engineMaybeSendProductPhotoshoot,
  engineResolveLeadOwner,
  engineTruncateButtonTitle,
  engineTextSimilarity,
  engineCombineBufferedChatwootBodies,
  engineQualQuestionText,
  engineQualQuestionOptional,
  engineQualQuestionOptions,
  engineExtractReplyOptions,
  engineHandoverCannedTexts,
  engineHealthcareHandoverSilenceActive,
  HEALTHCARE_HANDOVER_SILENCE_MS,
  engineIsGreetingOnly,
  engineNormalizeIntroButtons,
  engineResolveIntroInternalAction,
  engineIndustryFlowEnabled,
  engineShouldUseConfiguredFlowIntro,
  engineIndustryFlowMemory,
  engineBuildIndustryFlowButtons,
  engineResolveIndustryFlowTurn,
  engineRouteFlow,
  engineFindHallucinatedLink,
  engineSendChatwootReply,
  engineBuildFaqSystemPrompt,
  engineExtractPlainOptionsFromReply,
  hcNormalizeText,
  hcQueryTokens,
  hcServiceChoiceItems,
  hcVerifiedServiceText,
  hcEmergencyMatch,
  hcEnsureOperationsSchema,
  hcAppointmentUtcMs,
  hcHandleQueueBatch,
  HealthcareAppointmentWorkflow,
  pmEnsureAutomationSchema,
  pmTaskDueUtcMs,
  pmHandleQueueBatch,
  ProjectTaskWorkflow,
  engineParseChatwootPayload,
  chatwootErrorText,
  chatSendRefusal,
  leadCreatedViaGuess,
  engineSameNumber,
  LEAD_CREATED_VIA,
  engineIsInstagramLead,
  hotLeadAlertParams,
  monthlyMktSkipReason,
  monthlyMktIndexHistory,
  verifyWebhookSignature,
  ecomIsGeneralBusinessInfoQuery,
  ecomMatchProductCategory,
  ecomAvailableCatalogueItems,
  ecomExactProductSelection,
  ecomProductsForCategory,
  ecomBroadProductMatches,
  ecomIsGenericProductCatalogueQuery,
  ecomFashionFieldChoices,
  ecomFashionOrderItems,
  ecomFormatProductPrice,
  ecomBabyCareProductCard,
  eduAdmissionWantsStart,
  eduAdmissionWantsAdvisor,
  eduResolveAdmissionCourse,
  eduNormalizePhone,
  eduEmailValid,
  eduYearValid,
  eduResolveCourseForMedia,
  eduVerifiedChoicesFromReply,
  eduEnrollmentCourseFromChat,
  eduCoursePdfUrlError,
  driveFileId,
  sendDriveMediaToChatwoot,
  shopifyCdnImageUrl,
  engineResolveDirectImageUrl,
  ltNormalizeOffer,
  ltApplyMinPaxMarkup,
  ltMinMarkupCtx,
  ltConvertStoredChatOffers,
  ltEncryptCredentials,
  ltDecryptCredentials,
  parseMetaChannelCredentials,
  mergeMetaChannelCredential,
  resolveMetaCredentials,
  metaCredentialFromInbox,
  metaCredentialSummary,
  matchMetaPhoneNumber,
  safeClient,
  ltChatFlightIntent,
  ltTravelAgencyPromptBlock,
  engineMarkdownToWhatsApp,
  ltNormalizeChatFlightRequest,
  ltFormatChatOffers,
  ltBookableChatOffers,
  ltBookButtons,
  ltCheckoutCtaPayload,
  ltStoredOfferSelectionIndex,
  ltStoredOfferText,
  ltChatFarePrefs,
  ltTravelSettingsNormalize,
  ltExactRouteOffers,
  ltLiveAgencyEnabled,
  ltParseFlightRoute,
  ltParseChatFlightFilters,
  ltMergeChatFlightFilters,
  ltChatFlightFilterRefinement,
  ltApplyChatFlightFilters,
  ltChatFlightGoAhead,
  ltLocalTravelText,
  ltPoomasEnabledAfterSettingsSave,
  engineHedgeAi4BharatTts,
  engineResolveSarvamApiKey,
  engineWithDeadline,
} from './worker.js';

describe('Opt-in industry flow engine',()=>{
  const flow={
    flow_engine:{enabled:true,published:true},
    stages:{new:{},stage_1:{},stage_2:{}},
    messages:{msg_stage_1:'Choose a service',msg_stage_2:'Selected {{service_label}}'},
    stage_config:{
      stage_1:{ai_mode:'fallback',answers:[{id:'dental',title:'Dental Care',next:'stage_2',entity_type:'service',entity_id:'svc_18',link_url:'https://example.com/dental',media_url:'https://drive.google.com/file/d/demo/view'}]},
      stage_2:{ai_mode:'off',answers:[]}
    }
  };
  const client={Id:7,industry:'healthcare',language:'en',flow_json:JSON.stringify(flow)};

  test('does nothing until a flow is both enabled and published',()=>{
    assert.equal(engineIndustryFlowEnabled({flow_json:JSON.stringify({...flow,flow_engine:{enabled:false,published:false}})}),false);
    assert.equal(engineIndustryFlowEnabled({flow_json:JSON.stringify({...flow,flow_engine:{enabled:true,published:false}})}),false);
    assert.equal(engineResolveIndustryFlowTurn({flow_json:'{}'},{stage:'new',qualAnswers:{}},'hello'),null);
  });

  test('builds stable internal actions instead of using visible button text as routing',()=>{
    assert.deepEqual(engineBuildIndustryFlowButtons(flow,'stage_1'),[
      {title:'Dental Care',value:'FLOW_ANSWER:stage_1:dental'}
    ]);
  });

  test('branches by answer and stores linked industry entity variables',()=>{
    const turn=engineResolveIndustryFlowTurn(client,{stage:'stage_1',qualAnswers:{}},'FLOW_ANSWER:stage_1:dental');
    assert.equal(turn.route,'industry_flow');
    assert.equal(turn.next,'stage_2');
    assert.equal(turn.qualAnswers._flow_variables.service_id,'svc_18');
    assert.equal(turn.qualAnswers._flow_variables.service_label,'Dental Care');
    assert.match(turn.reply,/Selected Dental Care/);
    assert.match(turn.reply,/https:\/\/example\.com\/dental/);
    assert.match(turn.mediaUrl,/drive\.google\.com/);
  });

  test('uses prompt fallback unless a stage explicitly turns AI off',()=>{
    assert.equal(engineResolveIndustryFlowTurn(client,{stage:'stage_1',qualAnswers:{}},'an unusual question'),null);
    const controlled=engineResolveIndustryFlowTurn(client,{stage:'stage_2',qualAnswers:{}},'anything');
    assert.equal(controlled.route,'industry_flow');
    assert.equal(controlled.next,'stage_2');
  });

  test('keeps flow stage and CRM stage separate in structured memory',()=>{
    const turn=engineResolveIndustryFlowTurn(client,{stage:'qualified',qualAnswers:{
      _flow_state:{status:'active',current_stage:'stage_1',previous_stage:null,variables:{},stage_history:[],interruption_count:0}
    }},'FLOW_ANSWER:stage_1:dental');
    assert.equal(turn.preserveCrmStage,true);
    assert.equal(turn.qualAnswers._flow_state.current_stage,'stage_2');
    assert.equal(turn.qualAnswers._flow_state.previous_stage,'stage_1');
    assert.equal(turn.qualAnswers._flow_state.stage_history.length,1);
    assert.equal(turn.next,'stage_2');
  });

  test('migrates a lead already on an existing configured stage when flow is enabled',()=>{
    const memory=engineIndustryFlowMemory(client,{stage:'stage_1',qualAnswers:{legacy_answer:'kept'}});
    assert.equal(memory.status,'active');
    assert.equal(memory.current_stage,'stage_1');
    assert.deepEqual(memory.variables,{});
  });

  test('continue returns to the exact remembered stage and resets interruption count',()=>{
    const state={stage:'qualified',qualAnswers:{_flow_state:{
      status:'active',current_stage:'stage_2',previous_stage:'stage_1',variables:{service_label:'Dental Care'},stage_history:[],interruption_count:3
    }}};
    const turn=engineResolveIndustryFlowTurn(client,state,'FLOW_CONTINUE');
    assert.equal(turn.route,'industry_flow');
    assert.equal(turn.next,'stage_2');
    assert.equal(turn.qualAnswers._flow_state.interruption_count,0);
    assert.equal(turn.preserveCrmStage,true);
  });
});

describe('Global Stage 1 greeting introduction',()=>{
  test('only intercepts a short greeting, not a real customer question',()=>{
    assert.equal(engineIsGreetingOnly('Hello 👋'),true);
    assert.equal(engineIsGreetingOnly('Good morning!'),true);
    assert.equal(engineIsGreetingOnly('Hello, what services do you offer?'),false);
  });

  test('uses a saved published intro for returning contacts without AI',()=>{
    const client={flow_json:JSON.stringify({
      flow_engine:{enabled:true,published:true},
      intro:{enabled:true,text:'Thank you for contacting Sahara Medical Centre.'},
      stages:{new:{},stage_1:{}}
    })};
    assert.equal(engineShouldUseConfiguredFlowIntro(client,'hi','text'),true);
    assert.equal(engineShouldUseConfiguredFlowIntro(client,'What are your timings?','text'),false);
    assert.equal(engineShouldUseConfiguredFlowIntro(client,'hi','image'),false);
  });

  test('does not intercept greetings when the intro is empty or the Flow is off',()=>{
    const empty={flow_json:JSON.stringify({flow_engine:{enabled:true,published:true},intro:{text:''}})};
    const disabled={flow_json:JSON.stringify({flow_engine:{enabled:false,published:false},intro:{text:'Saved intro'}})};
    assert.equal(engineShouldUseConfiguredFlowIntro(empty,'hello'),false);
    assert.equal(engineShouldUseConfiguredFlowIntro(disabled,'hello'),false);
  });

  test('uses only allow-listed internal action values and caps buttons at three',()=>{
    const buttons=engineNormalizeIntroButtons([
      {title:'Services',action:'INTRO_SERVICES'},
      {title:'Book now',action:'INTRO_BOOK'},
      {title:'Unsafe',action:'DELETE_ACCOUNT'},
      {title:'Human',action:'INTRO_HUMAN'}
    ],{industry:'healthcare'});
    assert.deepEqual(buttons,[
      {title:'Services',value:'INTRO_SERVICES'},
      {title:'Book now',value:'INTRO_BOOK'},
      {title:'Human',value:'INTRO_HUMAN'}
    ]);
  });

  test('maps internal actions deterministically without an AI classifier',()=>{
    assert.deepEqual(engineResolveIntroInternalAction('INTRO_BOOK','en'),{
      text:'I want to book an appointment',intent:'BOOKING',customerLanguage:'en'
    });
    assert.equal(engineResolveIntroInternalAction('DELETE_ACCOUNT'),null);
  });

  test('supplies safe industry defaults when buttons are not configured',()=>{
    assert.deepEqual(engineNormalizeIntroButtons([],{industry:'healthcare',handover_enabled:'Yes'}).map(x=>x.value),[
      'INTRO_SERVICES','INTRO_BOOK','INTRO_HUMAN'
    ]);
  });
});

describe('Fast voice-to-voice TTS',()=>{
  test('prefers a client Sarvam key and otherwise uses the Worker key',()=>{
    assert.equal(engineResolveSarvamApiKey({SARVAM_API_KEY:'worker-key'},{sarvam_api_key:'client-key'}),'client-key');
    assert.equal(engineResolveSarvamApiKey({SARVAM_API_KEY:'worker-key'},{}),'worker-key');
  });

  test('enforces a total voice deadline without leaving a live timer behind',async()=>{
    assert.equal(await engineWithDeadline(new Promise(()=>{}),10),null);
  });
  test('uses AI4Bharat without starting Sarvam when it finishes inside the hedge window',async()=>{
    let sarvamCalls=0;
    const audio=await engineHedgeAi4BharatTts(
      async()=>new Uint8Array([1]).buffer,
      async()=>{ sarvamCalls++; return new Uint8Array([2]).buffer; },
      20
    );
    assert.deepEqual([...new Uint8Array(audio)],[1]);
    assert.equal(sarvamCalls,0);
  });

  test('starts Sarvam after the hedge and returns the first valid audio',async()=>{
    const audio=await engineHedgeAi4BharatTts(
      async()=>{ await new Promise(resolve=>setTimeout(resolve,40)); return new Uint8Array([1]).buffer; },
      async()=>new Uint8Array([2]).buffer,
      5
    );
    assert.deepEqual([...new Uint8Array(audio)],[2]);
  });

  test('waits for AI4Bharat when the hedged Sarvam call fails',async()=>{
    const audio=await engineHedgeAi4BharatTts(
      async()=>{ await new Promise(resolve=>setTimeout(resolve,20)); return new Uint8Array([1]).buffer; },
      async()=>null,
      5
    );
    assert.deepEqual([...new Uint8Array(audio)],[1]);
  });

  test('never leaves the customer waiting indefinitely when both providers stall',async()=>{
    const started=Date.now();
    const audio=await engineHedgeAi4BharatTts(
      ()=>new Promise(()=>{}),
      ()=>new Promise(()=>{}),
      2,
      15
    );
    assert.equal(audio,null);
    assert.ok(Date.now()-started<100);
  });
});

describe('Live Travel ticketing in chat',()=>{
  test('recognizes a live fare request but does not hijack PNR/status questions',()=>{
    assert.equal(ltChatFlightIntent('I need a flight from Dubai to Kochi next Friday'),true);
    assert.equal(ltChatFlightIntent('ticket rate Dubai to Kochi'),true);
    assert.equal(ltChatFlightIntent('check tickets from DXB to COK on 2026-09-20'),true);
    assert.equal(ltChatFlightIntent('What is my flight status for PNR ABC123?'),false);
    assert.equal(ltChatFlightIntent('Please update my support ticket'),false);
    assert.equal(ltChatFlightIntent('Tell me about your Umrah package'),false);
    assert.equal(ltChatFlightIntent('Visa with flight ticket'),true);
    assert.equal(ltChatFlightIntent('air ticket pls'),true);
  });
  test('travel agency prompt asks destination and only claims tickets when the API is connected',()=>{
    const off=ltTravelAgencyPromptBlock(false),on=ltTravelAgencyPromptBlock(true);
    assert.match(off,/destination/);
    assert.doesNotMatch(off,/We DO offer flight tickets/);
    assert.match(on,/We DO offer flight tickets/);
    assert.match(on,/Never say flight tickets are not offered/);
  });
  test('converts LLM markdown to WhatsApp formatting',()=>{
    assert.equal(engineMarkdownToWhatsApp('Options:\n*   **1 Month UAE Visit Visa:** AED 375\n- **2 Months:** AED 499'),
      'Options:\n• *1 Month UAE Visit Visa:* AED 375\n• *2 Months:* AED 499');
    assert.equal(engineMarkdownToWhatsApp('## Visa Prices'),'*Visa Prices*');
    assert.equal(engineMarkdownToWhatsApp('*Dubai* *Kochi* stay as is'),'*Dubai* *Kochi* stay as is');
  });
  test('recognizes compact route requests',()=>{
    // Compact hyphenated IATA routes (no spaces around dash)
    assert.equal(ltChatFlightIntent('COK-DXB ON 15 SEP'),true);
    assert.equal(ltChatFlightIntent('DXB-COK 20 sep 1 adult'),true);
    assert.equal(ltChatFlightIntent('COK - DXB on 2026-09-15'),true);
    // Ordinal date formats (10th sep, 1st oct, 3rd nov)
    assert.equal(ltChatFlightIntent('Get fare for 10th sep dxb-trv'),true);
    assert.equal(ltChatFlightIntent('flight dxb to cok 1st october'),true);
    assert.equal(ltChatFlightIntent('need ticket cok-dxb 3rd nov'),true);
    // City-name routes without IATA codes
    assert.equal(ltChatFlightIntent('Dubai to Kochi on 20 sep'),true);
    assert.equal(ltChatFlightIntent('Mumbai to Dubai 15th december economy'),true);
    assert.equal(ltChatFlightIntent('fare from Dubai to Kochi'),true);
    assert.equal(ltChatFlightIntent('ticket from Riyadh to Kochi'),true);
    // Relative dates (tomorrow, next Friday, next week, this weekend)
    assert.equal(ltChatFlightIntent('flight from DXB to COK tomorrow'),true);
    assert.equal(ltChatFlightIntent('DXB to COK next Friday'),true);
    assert.equal(ltChatFlightIntent('Dubai to Kochi next week economy'),true);
    assert.equal(ltChatFlightIntent('COK-DXB this weekend'),true);
    assert.equal(ltChatFlightIntent('flight Dubai to Kochi next month'),true);
    // plane ticket phrasing
    assert.equal(ltChatFlightIntent('need plane tickets from Dubai to Kochi'),true);
    // looking for phrasing
    assert.equal(ltChatFlightIntent('looking for flights from Dubai to Kochi 20 sep'),true);
    // Non-flight queries that must NOT trigger
    assert.equal(ltChatFlightIntent('Tell me about your Umrah package'),false);
    assert.equal(ltChatFlightIntent('Dubai to Kochi tour package'),false);
    assert.equal(ltChatFlightIntent('What visa do I need to travel from India to Dubai'),false);
  });

  test('normalizes safe search defaults and reports required missing fields',()=>{
    assert.deepEqual(ltNormalizeChatFlightRequest({origin:'dxb',destination:'cok',departure_date:'2026-09-20',adults:'2'}),{
      origin:'DXB',destination:'COK',departure_date:'2026-09-20',return_date:'',trip_type:'one_way',adults:2,children:0,infants:0,cabin:'economy',currency:'AED',missing:[]
    });
    assert.deepEqual(ltNormalizeChatFlightRequest({origin:'Dubai',destination:'COK'}).missing,['origin airport code','departure date']);
  });

  test('shows supplier local flight times as written, not shifted to Dubai',()=>{
    const text=ltFormatChatOffers([{airline_name:'IndiGo',flight_numbers:'1457',currency:'AED',total_amount:2094,bookable:true,supplier_offer_id:'fare-6e',cabin:'economy',itinerary:[{origin:'BLR',destination:'SIN',departureTime:'2026-11-02T10:20',arrivalTime:'2026-11-02T17:40:00',duration:290,stops:0}]}]);
    assert.match(text,/from BLR to SIN on 02 Nov 2026/);
    assert.match(text,/Departs 10:20, arrives 17:40 · 4h 50m/);
  });

  test('formats only verified offer fields and checkout links for chat',()=>{
    const text=ltFormatChatOffers([{airline_name:'Example Air',flight_numbers:'EA101',currency:'AED',total_amount:425.5,seats_left:3,bookable:true,supplier_offer_id:'fare-1',cabin:'economy',itinerary:[{origin:'DXB',destination:'CCJ',departureTime:'2026-09-22T05:40:00Z',arrivalTime:'2026-09-22T11:15:00Z',duration:275,stops:0}],baggage:{cabin:'7 KG',checked:'15 KG'}}]);
    assert.match(text,/✈️ I found a flight from DXB to CCJ on 22 Sept 2026 \(economy\)\./);
    assert.match(text,/\*Option 1: Example Air EA101\* \(Direct\)/);
    assert.match(text,/Departs 09:40, arrives 15:15 · 4h 35m/);
    assert.match(text,/Baggage: Cabin 7 KG · Check-in 15 KG/);
    assert.match(text,/Fare: \*AED 425\.50\* · 3 seats left/);
    assert.doesNotMatch(text,/📍|📅|💺|🕒|🧳|💰|1️⃣|👇/);
    assert.doesNotMatch(text,/Route:|Departure:|Arrival:|Cabin baggage:/);
  });

  test('fare options: one fare per flight and different airlines first (Travel Settings)',()=>{
    const leg=(dep,stops=0)=>[{origin:'DXB',destination:'COK',departureTime:`2026-12-01T${dep}:00Z`,arrivalTime:'2026-12-01T23:00:00Z',duration:240,stops}];
    const f=(id,airline,no,dep,amt,stops=0)=>({airline_code:airline,airline_name:airline,flight_numbers:no,currency:'AED',total_amount:amt,bookable:true,supplier_offer_id:id,itinerary:leg(dep,stops)});
    const ixBasic=f('a','IX','IX 434','08:00',400),ixFlex=f('b','IX','IX 434','08:00',520),ix2=f('c','IX','IX 436','14:00',430),ix3=f('d','IX','IX 438','20:00',450);
    const g9=f('e','G9','G9 455','10:00',480),ek=f('g','EK','EK 532','03:00',900),sv=f('h','SV','SV 1','01:00',300,1);
    const all=[ixFlex,ek,ix3,g9,ixBasic,ix2,sv];
    // Off: plain direct-first then cheapest — one airline takes every slot.
    assert.deepEqual(ltBookableChatOffers(all,'',3),[ixBasic,ix2,ix3]);
    // One fare per flight: IX 434 Flex is dropped, the other IX flights still fill the slots.
    assert.deepEqual(ltBookableChatOffers(all,'',5,{onePerFlight:true}),[ixBasic,ix2,ix3,g9,ek]);
    // Variety: each airline's best fare first, listed in the normal order.
    const picked=ltBookableChatOffers(all,'',3,{variety:true,onePerFlight:true});
    assert.deepEqual(picked,[ixBasic,g9,ek]);
    // Re-running on the picked list (save / format) keeps the same options in the same order.
    assert.deepEqual(ltBookableChatOffers(picked,'',3),picked);
    // More slots than airlines: the remaining slots go to the next best fares.
    assert.deepEqual(ltBookableChatOffers(all,'',5,{variety:true,onePerFlight:true}),[ixBasic,ix2,g9,ek,sv]);
    // Variety without one-per-flight never shows the same flight twice before other airlines.
    assert.deepEqual(ltBookableChatOffers(all,'cheapest',3,{variety:true}),[sv,ixBasic,g9]);
    // Fares with no flight number are never merged.
    const bare=[{...ixBasic,flight_numbers:''},{...ixFlex,flight_numbers:''}];
    assert.equal(ltBookableChatOffers(bare,'',3,{onePerFlight:true}).length,2);
    assert.deepEqual(ltTravelSettingsNormalize({lt_airline_variety:'No',lt_one_fare_per_flight:false}).lt_airline_variety,false);
    assert.deepEqual(ltChatFarePrefs({}).variety,true);
  });

  test('lists direct flights before cheaper connecting flights',()=>{
    const leg=stops=>[{origin:'CCJ',destination:'DXB',departureTime:'2026-10-15T07:00:00Z',arrivalTime:'2026-10-15T10:00:00Z',duration:230,stops}];
    const indigo={airline_name:'IndiGo',flight_numbers:'153',currency:'INR',total_amount:22447,seats_left:5,bookable:true,supplier_offer_id:'a',itinerary:leg(1)};
    const flynas={airline_name:'Flynas',flight_numbers:'328',currency:'INR',total_amount:22860,seats_left:5,bookable:true,supplier_offer_id:'b',itinerary:leg(1)};
    const aix={airline_name:'AI Express',flight_numbers:'345',currency:'INR',total_amount:22944,seats_left:1,bookable:true,supplier_offer_id:'c',itinerary:leg(0)};
    assert.deepEqual(ltBookableChatOffers([indigo,flynas,aix]),[aix,indigo,flynas]);
    const text=ltFormatChatOffers([indigo,flynas,aix]);
    assert.match(text,/I found 3 flights from CCJ to DXB on 15 Oct 2026 \(economy\)\. Direct flights are listed first\./);
    assert.match(text,/\*Option 1: AI Express 345\* \(Direct\)[\s\S]*only 1 seat left/);
    assert.match(text,/\*Option 2: IndiGo 153\* \(1 stop\)/);
  });

  test('reads airline, direct, time, budget and sort filters from the customer message',()=>{
    assert.deepEqual(ltParseChatFlightFilters('ccj to jeddah 15/11/2026 flynas ടിക്കറ്റ് നോക്കണം'),{airlines:[{code:'XY',name:'flynas'}]});
    assert.deepEqual(ltParseChatFlightFilters('direct morning flights under 30,000, cheapest'),{direct_only:true,time_of_day:'morning',max_price:30000,sort:'cheapest'});
    assert.deepEqual(ltParseChatFlightFilters('AI Express please').airlines,[{code:'IX',name:'Air India Express'}]);
    // A country destination is not an airline filter.
    assert.deepEqual(ltParseChatFlightFilters('Kochi to Qatar on 12 Nov'),{});
    assert.deepEqual(ltMergeChatFlightFilters({airlines:[{code:'XY',name:'flynas'}]},{direct_only:true}),{airlines:[{code:'XY',name:'flynas'}],direct_only:true});
    assert.deepEqual(ltMergeChatFlightFilters({airlines:[{code:'XY',name:'flynas'}]},{clear:true}),{});
  });

  test('understands Malayalam and Manglish flight requests',()=>{
    for(const text of ['ഷാർജയിൽ നിന്ന് കോഴിക്കോട്ടേക്ക് നവംബർ 1-ന് ടിക്കറ്റ് വേണം','sharjah ninnu calicut nov 1 ticket venam','ഷാർജ കോഴിക്കോട് ഫ്ലൈറ്റ് നവംബർ 1']){
      assert.equal(ltChatFlightIntent(text),true,text);
      assert.deepEqual(ltParseFlightRoute(text),{origin:'SHJ',destination:'CCJ'},text);
    }
    assert.deepEqual(ltParseFlightRoute('calicut from dubai ticket'),{origin:'DXB',destination:'CCJ'});
    assert.match(ltLocalTravelText('നവംബർ 1-ന്'),/november 1/);
    assert.deepEqual(ltParseChatFlightFilters('ഏതെങ്കിലും കുറവ് മതി'),{sort:'cheapest'});
    // Other Malayalam (a visa question) is not a flight request.
    assert.equal(ltChatFlightIntent('ദുബായ് വിസ വേണം'),false);
    assert.equal(ltChatFlightIntent('I live in Dubai, need Kochi visa'),false);
  });

  test('understands flight requests in every reply language, with native digits',()=>{
    const cases=[
      ['मुझे दुबई से कोच्चि का टिकट चाहिए 15 नवंबर','DXB','COK'],
      ['दुबईहून मुंबई विमान तिकीट २० डिसेंबर','DXB','BOM'],
      ['أريد تذكرة طيران من دبي إلى كاليكوت يوم ١٥ نوفمبر','DXB','CCJ'],
      ['دبئی سے لاہور کا ٹکٹ چاہیے ۲۰ دسمبر','DXB','LHE'],
      ['துபாயிலிருந்து சென்னைக்கு டிக்கெட் வேண்டும் நவம்பர் 20','DXB','MAA'],
      ['దుబాయ్ నుండి హైదరాబాద్ ఫ్లైట్ టికెట్ కావాలి','DXB','HYD'],
      ['ದುಬೈಯಿಂದ ಬೆಂಗಳೂರು ಫ್ಲೈಟ್ ಟಿಕೆಟ್ ಬೇಕು','DXB','BLR'],
      ['দুবাই থেকে ঢাকা বিমান টিকিট চাই ১৫ নভেম্বর','DXB','DAC'],
      ['દુબઈ થી અમદાવાદ ફ્લાઇટ ટિકિટ જોઈએ','DXB','AMD'],
      ['ਦੁਬਈ ਤੋਂ ਅੰਮ੍ਰਿਤਸਰ ਟਿਕਟ ਚਾਹੀਦੀ ਹੈ','DXB','ATQ'],
      ['ଦୁବାଇ ରୁ ଭୁବନେଶ୍ୱର ଫ୍ଲାଇଟ ଟିକେଟ ଦରକାର','DXB','BBI'],
      ['dubai se delhi ticket chahiye','DXB','DEL'],
    ];
    for(const [text,origin,destination] of cases){
      assert.equal(ltChatFlightIntent(text),true,text);
      assert.deepEqual(ltParseFlightRoute(text),{origin,destination},text);
    }
    assert.match(ltLocalTravelText('١٥ نوفمبر'),/15 november/);
    assert.match(ltLocalTravelText('१५ नवंबर'),/15 november/);
    assert.deepEqual(ltParseChatFlightFilters('सबसे सस्ता'),{sort:'cheapest'});
    for(const text of ['हाँ सबसे सस्ता वाला','نعم أرخص','ठीक है'])assert.equal(ltChatFlightGoAhead(text),true,text);
    // Visa questions and everyday sentences are still not flight requests.
    for(const text of ['दुबई वीज़ा चाहिए','دبي فيزا','मैं दुबई में रहता हूँ','मुझे आप से बात करनी है'])assert.equal(ltChatFlightIntent(text),false,text);
  });

  test('a short go-ahead continues a flight request instead of more questions',()=>{
    for(const text of ['yes','ok any cheap one','ഏതെങ്കിലും കുറവ് മതി','Look up options'])assert.equal(ltChatFlightGoAhead(text),true,text);
    for(const text of ['visa price?','visa venam','ദുബായ് വിസ വേണം','what is the baggage allowance'])assert.equal(ltChatFlightGoAhead(text),false,text);
  });

  test('only filter-only replies refine the last search',()=>{
    for(const text of ['direct only','flynas only','morning flights please','under 30000','cheapest','show all'])assert.equal(ltChatFlightFilterRefinement(text),true,text);
    // A bare airline name or "book …" still picks a listed option; small talk is not a filter.
    for(const text of ['flynas','book flynas','good night','ok thanks','CCJ to JED on 15 Nov direct'])assert.equal(ltChatFlightFilterRefinement(text),false,text);
  });

  test('filters offers by airline, stops, departure time and budget, and sorts on request',()=>{
    const offer=(airline_name,airline_code,total_amount,stops,departureTime,duration)=>({airline_name,airline_code,flight_numbers:'',total_amount,currency:'INR',bookable:true,supplier_offer_id:airline_code+total_amount,itinerary:[{origin:'CCJ',destination:'JED',departureTime,duration,stops}]});
    const aix=offer('AI Express','IX',36364,0,'2026-11-15T19:40:00Z',385);
    const flynas=offer('Flynas','XY',31000,1,'2026-11-15T04:10:00Z',540);
    const akasa=offer('Akasa Air','QP',35000,0,'2026-11-15T19:55:00Z',390);
    assert.deepEqual(ltApplyChatFlightFilters([aix,flynas,akasa],{airlines:[{code:'XY',name:'flynas'}]}),[flynas]);
    assert.deepEqual(ltApplyChatFlightFilters([aix,flynas,akasa],{direct_only:true}),[aix,akasa]);
    assert.deepEqual(ltApplyChatFlightFilters([aix,flynas,akasa],{time_of_day:'morning'}),[flynas]); // 08:10 Dubai time
    assert.deepEqual(ltApplyChatFlightFilters([aix,flynas,akasa],{max_price:35000}),[flynas,akasa]);
    assert.deepEqual(ltBookableChatOffers([aix,flynas,akasa]),[akasa,aix,flynas]);
    assert.deepEqual(ltBookableChatOffers([aix,flynas,akasa],'cheapest'),[flynas,akasa,aix]);
    assert.deepEqual(ltBookableChatOffers([aix,flynas,akasa],'fastest'),[aix,akasa,flynas]);
    const text=ltFormatChatOffers([flynas],{sort:'',filterLabel:'flynas'});
    assert.match(text,/\(economy · flynas\)/);
    const fallback=ltFormatChatOffers([aix,akasa],{note:'No flynas flights found from CCJ to JED on 2026-11-15. Here are the other available options:',filterHint:true});
    assert.match(fallback,/^No flynas flights found/);
    assert.match(fallback,/flynas only/);
  });

  test('displayed options use only the validated fare list',()=>{
    const oldOrInvalid={airline_name:'Invalid Cheap Fare',total_amount:100,bookable:true,supplier_offer_id:''};
    const option1={airline_name:'Bookable One',total_amount:250,bookable:true,supplier_offer_id:'fare-1'};
    const option2={airline_name:'Bookable Two',total_amount:300,bookable:true,supplier_offer_id:'fare-2'};
    const prepared=ltBookableChatOffers([oldOrInvalid,option2,option1]);
    assert.deepEqual(prepared,[option1,option2]);
    assert.deepEqual(ltBookButtons(prepared),[
      {title:'Book Option 1',value:'book first'},
      {title:'Book Option 2',value:'book second'}
    ]);
  });

  test('resolves numbered buttons and airline or flight-number booking replies',()=>{
    const offers=[{airline:'Etihad Airways',flightNumber:'EY0362'},{airline:'Air India',flightNumber:'AI9058'}];
    assert.equal(ltStoredOfferSelectionIndex(offers,'Book Option 2'),1);
    assert.equal(ltStoredOfferSelectionIndex(offers,'book second'),1);
    assert.equal(ltStoredOfferSelectionIndex(offers,'Book Air India'),1);
    assert.equal(ltStoredOfferSelectionIndex(offers,'AI9058'),1);
    assert.equal(ltStoredOfferSelectionIndex(offers,'book'),-1);
    // Free wording around an option number, in English or Malayalam.
    assert.equal(ltStoredOfferSelectionIndex(offers,'option 1 book pls'),0);
    assert.equal(ltStoredOfferSelectionIndex(offers,'I want to book the 2nd one'),1);
    assert.equal(ltStoredOfferSelectionIndex(offers,'1 ബുക്ക് ചെയ്യൂ'),0);
    assert.equal(ltStoredOfferSelectionIndex(offers,'two adults'),-1);
    assert.equal(ltStoredOfferSelectionIndex(offers,'yes'),-1);
  });

  test('Minimum markup per passenger: raises a lower markup, keeps a higher one, converts currency',()=>{
    const rates={USD:1,AED:3.6725,INR:88};
    const min={amount:10,currency:'AED',pax:2,rates};
    // POOMAS fares carry no agency markup: 600 + 10 × 2.
    const poomas=ltNormalizeOffer('poomas',{id:'P1',isBookable:true,displayPrice:600,currency:'AED'},{min_markup:min});
    assert.equal(poomas.total_amount,620);
    assert.equal(poomas.markup_amount,20);
    assert.equal(poomas.supplier_total,600);
    // A supplier markup above the minimum is kept as it is.
    const riya=ltNormalizeOffer('riya',{offer_id:'R1',fare:{totalFare:700}},{currency:'AED',markup_type:'fixed',markup_value:50,min_markup:min});
    assert.equal(riya.total_amount,750);
    assert.equal(riya.markup_amount,50);
    // Applying it twice changes nothing.
    assert.equal(ltApplyMinPaxMarkup(poomas,min).total_amount,620);
    // Converted into the offer currency.
    const inr=ltApplyMinPaxMarkup({currency:'INR',total_amount:10000,markup_amount:0},{amount:10,currency:'AED',pax:1,rates});
    assert.equal(inr.markup_amount,Math.round(10*88/3.6725*100)/100);
    // Off, or no rate to convert with: unchanged.
    assert.equal(ltApplyMinPaxMarkup({currency:'AED',total_amount:100,markup_amount:0},{amount:0}).total_amount,100);
    assert.equal(ltApplyMinPaxMarkup({currency:'JPY',total_amount:100,markup_amount:0},{amount:5,currency:'AED',pax:1,rates}).total_amount,100);
    // Every passenger counts; blank currency = the agency currency.
    assert.equal(ltMinMarkupCtx({lt_min_markup_pax:0},{},{adults:2}),null);
    assert.deepEqual(ltMinMarkupCtx({lt_min_markup_pax:25,lt_min_markup_currency:''},{settings:{default_currency:'INR'},rates:{rates}},{adults:2,children:1,infants:1}),{amount:25,currency:'INR',pax:4,rates});
    // A stored chat offer re-priced into another currency keeps the minimum markup.
    const [stored]=ltConvertStoredChatOffers([{currency:'AED',total:620,supplierCurrency:'AED',supplierTotal:600,minMarkup:{amount:10,currency:'AED',pax:2}}],{target:'AED',rates,rounding:'none'});
    assert.equal(stored.total,620);
  });
  test('Travel settings: fare option count is 1–5 (default 3) and prices can be hidden',()=>{
    assert.deepEqual(ltTravelSettingsNormalize({}),{itin_share_pdf:false,itin_auto_images:true,lt_show_fares:true,lt_fare_options:3,lt_fare_style:'classic',lt_online_booking:true,lt_pay_qr_1_url:'',lt_pay_qr_1_label:'',lt_pay_qr_2_url:'',lt_pay_qr_2_label:'',lt_chat_style:'',lt_flyindo_destinations:FLY_DEFAULTS,lt_flyindo_agency_name:'',lt_flyindo_child_ages:true,lt_flyindo_ai:true,lt_mtn_builtin_kb:true,lt_mtn_itineraries:[],lt_mtn_kmc:{rules:'',packages:null,upgrades:null,handover:{}},lt_b2b:{},lt_flyindo_greeting_text:'',lt_airindia_portal_url:'',lt_airindia_bot_name:'',lt_airindia_handover_text:'',lt_airindia_followups:true,lt_airindia_visa_offer:true,lt_airindia_price_alerts:true,lt_airindia_cross_sell:true,lt_airindia_hot_alerts:true,lt_airindia_office_hours:true,lt_airindia_repeat:true,lt_airindia_match_language:true,lt_airindia_trip_messages:true,lt_airindia_staff_quiet:true,lt_airindia_partners:true,lt_airindia_see_more:true,lt_airindia_flight_check:true,lt_airindia_learn:true,lt_airindia_smart_options:true,lt_airindia_pax_form:'manual',lt_airindia_office_start:9,lt_airindia_office_end:21,lt_airindia_template:'',lt_airindia_template_lang:'en',lt_airindia_staff_quiet_hours:2,lt_contextual_answers:true,lt_flows_enabled:true,lt_direct_list:false,lt_date_picker:false,lt_passport_details:false,lt_direct_only:false,lt_min_markup_pax:0,lt_min_markup_currency:'',lt_airline_variety:true,lt_one_fare_per_flight:true});
    assert.deepEqual(ltChatFarePrefs({lt_fare_options:'9',lt_show_fares:'No'}),{limit:5,showFares:false,style:'classic',onlineBooking:true,contextual:true,directList:false,datePicker:false,passport:false,variety:true,onePerFlight:true,directOnly:false,minMarkup:{amount:0,currency:''}});
    assert.equal(ltChatFarePrefs({lt_fare_options:'0'}).limit,1);
    const fares=[1,2,3,4,5,6].map(n=>({airline_name:'Air '+n,total_amount:100*n,currency:'AED',bookable:true,supplier_offer_id:'f'+n,itinerary:[{origin:'DXB',destination:'COK',stops:0}]}));
    assert.equal(ltBookableChatOffers(fares).length,3);
    const five=ltBookableChatOffers(fares,'',5);
    assert.equal(five.length,5);
    assert.deepEqual(ltBookButtons(five).map(b=>b.value),['book first','book second','book third','book fourth','book fifth']);
    assert.equal(ltBookableChatOffers(fares,'',1).length,1);
    const shown=ltFormatChatOffers(fares,{limit:5});
    assert.match(shown,/Option 5: Air 5/);
    assert.doesNotMatch(shown,/Option 6/);
    assert.match(shown,/Fare: \*AED/);
    const hidden=ltFormatChatOffers(fares,{limit:4,showFares:false,filterHint:true});
    assert.match(hidden,/Option 4: Air 4/);
    assert.doesNotMatch(hidden,/Fare:|AED|under 30000/);
    assert.match(hidden,/fare is shown at checkout/);
    const stored=[{airline:'Air 1',total:100,currency:'AED',origin:'DXB',destination:'COK'}];
    assert.match(ltStoredOfferText(stored),/AED/);
    assert.doesNotMatch(ltStoredOfferText(stored,{showFares:false}),/AED/);
  });

  test('picks options 4 and 5 when the agency shows five fares',()=>{
    const offers=[1,2,3,4,5].map(n=>({airline:'Air '+n,flightNumber:'X'+n}));
    assert.equal(ltStoredOfferSelectionIndex(offers,'Book Option 5'),4);
    assert.equal(ltStoredOfferSelectionIndex(offers,'book fourth'),3);
    assert.equal(ltStoredOfferSelectionIndex(offers,'the fifth one'),4);
    assert.equal(ltStoredOfferSelectionIndex(offers.slice(0,3),'book option 4'),-1);
  });

  test('builds a WhatsApp Book Now CTA for the exact POOMAS checkout URL',()=>{
    const payload=ltCheckoutCtaPayload('+971 58 130 1595','https://flypoomas.com/book?fareId=fare-2');
    assert.equal(payload.to,'971581301595');
    assert.equal(payload.interactive.action.parameters.display_text,'Book Now');
    assert.equal(payload.interactive.action.parameters.url,'https://flypoomas.com/book?fareId=fare-2');
  });

  test('saving only POOMAS URLs preserves the existing enabled flag',()=>{
    assert.equal(ltPoomasEnabledAfterSettingsSave({api_base:'https://api.flypoomas.com'},{enabled:1}),true);
    assert.equal(ltPoomasEnabledAfterSettingsSave({enabled:false},{enabled:1}),false);
  });

  test('keeps only exact-route offers without collecting passport in WhatsApp',()=>{
    const offers=[
      {itinerary:[{origin:'CCJ',destination:'MCT'}]},
      {itinerary:[{origin:'CCJ',destination:'BOM'},{origin:'BOM',destination:'SHJ'}]},
    ];
    assert.deepEqual(ltExactRouteOffers(offers,'CCJ','SHJ'),[offers[1]]);
  });

  test('recognizes every stored travel-industry label used by live agencies',()=>{
    assert.equal(ltLiveAgencyEnabled({industry:'Travel Agency'}),true);
    assert.equal(ltLiveAgencyEnabled({industry:'live-travel'}),true);
    assert.equal(ltLiveAgencyEnabled({industry:'healthcare',ta_enabled:'Yes'}),true);
    assert.equal(ltLiveAgencyEnabled({industry:'healthcare'}),false);
  });

  test('converts natural GCC and Kerala city routes without depending on customer memory',()=>{
    assert.deepEqual(ltParseFlightRoute('Dubai to Calicut 20/10/2026'),{origin:'DXB',destination:'CCJ'});
    assert.deepEqual(ltParseFlightRoute('flight from Sharjah to Kochi tomorrow'),{origin:'SHJ',destination:'COK'});
    assert.deepEqual(ltParseFlightRoute('AUH to CNN'),{origin:'AUH',destination:'CNN'});
    assert.equal(ltParseFlightRoute('Dubai flight price'),null);
  });
});

describe('per-channel Meta credential resolution',()=>{
  const stored={meta_channel_credentials:JSON.stringify([
    {inbox_id:'11',waba_id:'waba-a',wa_phone_id:'phone-a',wa_token:'secret-a'},
    {inbox_id:'22',waba_id:'waba-b',wa_phone_id:'phone-b',wa_token:'secret-b'}
  ])};

  test('resolves the credential belonging to the selected inbox',()=>{
    assert.equal(resolveMetaCredentials(stored,{inbox_id:22}).wa_token,'secret-b');
    assert.equal(resolveMetaCredentials(stored,{inbox_id:11}).wa_phone_id,'phone-a');
  });

  test('preserves the legacy single-channel fallback',()=>{
    const legacy={chatwoot_inbox_id:'7',waba_id:'old-waba',wa_phone_id:'old-phone',wa_token:'old-secret'};
    assert.equal(resolveMetaCredentials(legacy,{}).wa_token,'old-secret');
    assert.equal(resolveMetaCredentials(legacy,{inbox_id:'8'}),null);
  });

  test('merges by inbox without overwriting another number',()=>{
    const merged=mergeMetaChannelCredential(stored,{inbox_id:'22',wa_token:'rotated',waba_id:'waba-b',wa_phone_id:'phone-b'});
    assert.equal(merged.length,2);
    assert.equal(merged.find(x=>x.inbox_id==='11').wa_token,'secret-a');
    assert.equal(merged.find(x=>x.inbox_id==='22').wa_token,'rotated');
  });

  test('extracts common Chatwoot config shapes and exposes only boolean status',()=>{
    const credential=metaCredentialFromInbox({channel_config:{business_account_id:'w',phone_number_id:'p',api_key:'top-secret'}},9);
    assert.deepEqual(credential,{inbox_id:'9',waba_id:'w',wa_token:'top-secret',wa_phone_id:'p',display_phone:''});
    const summary=metaCredentialSummary({meta_channel_credentials:JSON.stringify([credential])});
    assert.deepEqual(summary,[{inbox_id:'9',configured:true,has_phone_id:true,has_waba_id:true,display_phone:''}]);
    assert.equal(JSON.stringify(summary).includes('top-secret'),false);
    const wrapped=metaCredentialFromInbox({data:{payload:{id:12,phone_number:'+971500000000',channel:{provider_config:{business_account_id:'w2',phone_number_id:'p2',api_key:'another-secret'}}}}});
    assert.deepEqual(wrapped,{inbox_id:'12',waba_id:'w2',wa_token:'another-secret',wa_phone_id:'p2',display_phone:'+971500000000'});
  });

  test('matches a selected Chatwoot number to exactly one accessible Meta number',()=>{
    const rows=[{id:'p1',display_phone_number:'+971 50 111 2222'},{id:'p2',display_phone_number:'+91 94969 71950'}];
    assert.equal(matchMetaPhoneNumber('+91 94969-71950',rows)?.id,'p2');
    assert.equal(matchMetaPhoneNumber('+1 555 123 4567',[{id:'a',display_phone_number:'+1 555 123 4567'},{id:'b',display_phone_number:'+1 555 123 4567'}]),null);
  });

  test('safe client payload never exposes global or per-channel tokens',()=>{
    const safe=safeClient({...stored,wa_token:'legacy-secret',sarvam_api_key:'sarvam-secret',client_name:'Example'});
    assert.equal(safe.meta_channel_credentials,undefined);
    assert.equal(safe.wa_token,undefined);
    assert.equal(safe.wa_token_connected,true);
    assert.equal(safe.sarvam_api_key,undefined);
    assert.equal(safe.sarvam_api_key_configured,true);
  });
});

describe('Live Travel supplier normalization and booking safety', () => {
  test('encrypts client supplier credentials and rejects a different tenant key', async () => {
    const encrypted=await ltEncryptCredentials({LIVE_TRAVEL_CREDENTIALS_KEY:'tenant-key-one'},{api_key:'client-secret'});
    assert.equal(encrypted.includes('client-secret'),false);
    assert.deepEqual(await ltDecryptCredentials({LIVE_TRAVEL_CREDENTIALS_KEY:'tenant-key-one'},encrypted),{api_key:'client-secret'});
    await assert.rejects(()=>ltDecryptCredentials({LIVE_TRAVEL_CREDENTIALS_KEY:'tenant-key-two'},encrypted),/could not be decrypted/);
  });

  test('keeps SerpApi Google Flights results comparison-only', () => {
    const offer=ltNormalizeOffer('serpapi',{
      price:1250,
      flights:[{airline:'Example Air',flight_number:'EA 101'}]
    },{currency:'AED',cabin:'economy',markup_type:'fixed',markup_value:50});
    assert.equal(offer.supplier,'serpapi');
    assert.equal(offer.bookable,false);
    assert.equal(offer.validating,true);
    assert.equal(offer.total_amount,1300);
    assert.equal(offer.airline_name,'Example Air');
  });

  test('normalizes a TripJack supplier fare as bookable with percentage markup', () => {
    const offer=ltNormalizeOffer('tripjack',{
      id:'TJ-1',totalPrice:1000,taxes:200,currency:'INR',airline_code:'6E',
      segments:[{flightNumber:'6E 145'}],seats:3,baggage:{check_in:'15 KG'}
    },{cabin:'economy',markup_type:'percent',markup_value:5});
    assert.equal(offer.bookable,true);
    assert.equal(offer.total_amount,1050);
    assert.equal(offer.base_amount,800);
    assert.equal(offer.seats_left,3);
    assert.deepEqual(offer.baggage,{check_in:'15 KG'});
  });

  test('normalizes a Riya fare without inventing absent details', () => {
    const offer=ltNormalizeOffer('riya',{offer_id:'R-1',fare:{totalFare:720,totalTax:120}},{currency:'AED'});
    assert.equal(offer.bookable,true);
    assert.equal(offer.total_amount,720);
    assert.equal(offer.base_amount,600);
    assert.equal(offer.airline_name,'');
    assert.deepEqual(offer.itinerary,[]);
  });
});

describe('Education chat-only admission intent safety', () => {
  test('starts only from explicit application intent, not ordinary admission questions', () => {
    assert.equal(eduAdmissionWantsStart('Apply for admission'),true);
    assert.equal(eduAdmissionWantsStart('I want admission'),true);
    assert.equal(eduAdmissionWantsStart('📚 Choose Course'),true);
    assert.equal(eduAdmissionWantsStart('What is the admission fee?'),false);
    assert.equal(eduAdmissionWantsStart('Tell me about your admission process'),false);
  });

  test('routes advisor choices away from saved form answers', () => {
    assert.equal(eduAdmissionWantsAdvisor('👤 Talk to Advisor'),true);
    assert.equal(eduAdmissionWantsAdvisor('Book Consultation'),true);
    assert.equal(eduAdmissionWantsAdvisor('Habeeb Khan'),false);
  });

  test('resolves the truncated WhatsApp title for a long verified course', () => {
    const courses=[
      {id:11,name:'B.Voc in Oil & Gas Safety Management',short_label:''},
      {id:12,name:'Diploma in Logistics and Supply Chain',short_label:''},
    ];
    const visibleTitle='📘 B.Voc in Oil & Gas S';
    assert.equal(visibleTitle,'📘 B.Voc in Oil & Gas S');
    assert.equal(eduResolveAdmissionCourse(courses,visibleTitle)?.id,11);
    assert.equal(eduResolveAdmissionCourse(courses,courses[0].name)?.id,11);
  });

  test('does not guess when two long course titles truncate identically', () => {
    const courses=[
      {id:21,name:'Advanced Petroleum Engineering One',short_label:''},
      {id:22,name:'Advanced Petroleum Engineering Two',short_label:''},
    ];
    const visibleTitle=engineTruncateButtonTitle(`📘 ${courses[0].name}`,24);
    assert.equal(eduResolveAdmissionCourse(courses,visibleTitle),null);
  });

  test('validates normalized contact and education fields', () => {
    assert.equal(eduNormalizePhone(' +971 (50) 123-4567 '),'+971501234567');
    assert.equal(eduEmailValid('student@example.com'),true);
    assert.equal(eduEmailValid('student@example'),false);
    assert.equal(eduYearValid('Completed in 2024'),true);
    assert.equal(eduYearValid('1940'),false);
  });

  test('continues enrollment for the one course already selected even when duration is unset', () => {
    const courses=[{id:7,name:'PG Diploma in Food Safety',duration:''}];
    const history=[{role:'assistant',content:'• 📚 PG Diploma in Food Safety\n• ⏱ Duration is not confirmed.\n\nWould you like to know more about its syllabus or eligibility?'}];
    assert.equal(eduEnrollmentCourseFromChat(courses,'yes',history)?.id,7);
    assert.equal(eduEnrollmentCourseFromChat(courses,'Enroll Now',history)?.id,7);
  });
});

describe('Education Google Drive brochure delivery', () => {
  const courses=[
    {id:1,name:'Digital Marketing',short_label:'DM',pdf_url:'https://drive.google.com/file/d/PDF_ONE/view'},
    {id:2,name:'Graphic Design',short_label:'Design',pdf_url:'https://drive.google.com/file/d/PDF_TWO/view'},
  ];

  test('recognizes Drive files and Google-native document share links', () => {
    assert.equal(driveFileId('https://drive.google.com/file/d/FILE_123/view?usp=sharing'),'FILE_123');
    assert.equal(driveFileId('https://drive.google.com/open?id=FILE_456'),'FILE_456');
    assert.equal(driveFileId('https://docs.google.com/document/d/DOC_123/edit'),'DOC_123');
    assert.equal(driveFileId('https://docs.google.com/presentation/d/SLIDE_123/edit'),'SLIDE_123');
    assert.equal(driveFileId('https://docs.google.com/spreadsheets/d/SHEET_123/edit'),'SHEET_123');
    assert.equal(driveFileId('https://example.com/file/d/FILE_123/view'),null);
  });

  test('rejects a Drive folder in the PDF field and accepts a direct file link', () => {
    assert.match(eduCoursePdfUrlError('https://drive.google.com/drive/folders/FOLDER_123'),/PDF file, not a Drive folder/i);
    assert.equal(eduCoursePdfUrlError('https://drive.google.com/file/d/PDF_123/view'),'');
  });

  test('resolves only one verified course and refuses an ambiguous course list', () => {
    assert.equal(eduResolveCourseForMedia(courses,['Please send the Digital Marketing syllabus'])?.id,1);
    assert.equal(eduResolveCourseForMedia(courses,['Digital Marketing or Graphic Design'])?.id,undefined);
    assert.equal(eduResolveCourseForMedia(courses,['Please send a brochure']),null);
  });

  test('turns multiple verified course names in a reply into a native list source', () => {
    const items=eduVerifiedChoicesFromReply(courses,[],'Choose Digital Marketing or Graphic Design.');
    assert.deepEqual(items,[
      {title:'Digital Marketing',value:'Digital Marketing'},
      {title:'Graphic Design',value:'Graphic Design'},
    ]);
    assert.deepEqual(eduVerifiedChoicesFromReply(courses,[],'Digital Marketing is available.'),[]);
  });

  test('uploads the actual PDF bytes to Chatwoot with a downloadable filename', async (t) => {
    const calls=[];
    t.mock.method(global,'fetch',async (url,options)=>{
      calls.push({url:String(url),options});
      if(String(url).includes('drive.google.com/uc')) return new Response(new Blob(['%PDF-1.7'],{type:'application/pdf'}),{status:200,headers:{'Content-Type':'application/pdf'}});
      return new Response('{}',{status:200});
    });
    const ok=await sendDriveMediaToChatwoot({chatwoot_base:'https://chatwoot.example',chatwoot_account_id:'1',chatwoot_token:'token'},'99','https://drive.google.com/file/d/PDF_ONE/view','', 'Digital-Marketing-brochure.pdf');
    assert.equal(ok,true);
    assert.match(calls[0].url,/export=download/);
    assert.equal(calls[1].options.body.get('attachments[]').name,'Digital-Marketing-brochure.pdf');
    assert.equal(calls[1].options.body.get('attachments[]').type,'application/pdf');
  });

  test('Shopify product photos are requested as a WhatsApp-safe JPEG', () => {
    assert.equal(shopifyCdnImageUrl('https://cdn.shopify.com/s/files/1/0001/files/trunk.webp?v=17'), 'https://cdn.shopify.com/s/files/1/0001/files/trunk.webp?v=17&width=1200&format=jpg');
    assert.equal(shopifyCdnImageUrl('https://yuva.in/cdn/shop/files/trunk.png?v=1&width=4000'), 'https://yuva.in/cdn/shop/files/trunk.png?v=1&width=1200&format=jpg');
    assert.equal(shopifyCdnImageUrl('https://example.com/trunk.jpg'), '');
    assert.equal(shopifyCdnImageUrl('http://cdn.shopify.com/a.jpg'), '');
    assert.equal(engineResolveDirectImageUrl('https://cdn.shopify.com/s/files/a.jpg'), 'https://cdn.shopify.com/s/files/a.jpg?width=1200&format=jpg');
    assert.equal(engineResolveDirectImageUrl('https://example.com/trunk.jpg'), 'https://example.com/trunk.jpg');
  });

  test('sends a Shopify product photo (extra angles) as an image attachment', async (t) => {
    const calls=[];
    t.mock.method(global,'fetch',async (url,options)=>{
      calls.push({url:String(url),options});
      if(String(url).startsWith('https://cdn.shopify.com/')) return new Response(new Blob(['jpg'],{type:'image/jpeg'}),{status:200,headers:{'Content-Type':'image/jpeg'}});
      return new Response('{}',{status:200});
    });
    const c={chatwoot_base:'https://chatwoot.example',chatwoot_account_id:'1',chatwoot_token:'token'};
    assert.equal(await sendDriveMediaToChatwoot(c,'99','https://cdn.shopify.com/s/files/1/trunk-2.webp?v=3',''), true);
    assert.equal(calls[0].url,'https://cdn.shopify.com/s/files/1/trunk-2.webp?v=3&width=1200&format=jpg');
    assert.equal(calls[1].options.body.get('attachments[]').name,'photo.jpg');
    // Not an image (e.g. an error page) → nothing is sent.
    t.mock.method(global,'fetch',async ()=>new Response('<html>',{status:200,headers:{'Content-Type':'text/html'}}));
    assert.equal(await sendDriveMediaToChatwoot(c,'99','https://cdn.shopify.com/s/files/1/gone.jpg',''), false);
    // Anything else that isn't Drive is still refused, as before.
    assert.equal(await sendDriveMediaToChatwoot(c,'99','https://example.com/a.jpg',''), false);
  });

  test('exports a shared Google Doc as PDF before attaching it', async (t) => {
    const urls=[];
    t.mock.method(global,'fetch',async (url)=>{
      urls.push(String(url));
      if(String(url).includes('/export?format=pdf')) return new Response(new Blob(['%PDF'],{type:'application/pdf'}),{status:200,headers:{'Content-Type':'application/pdf'}});
      return new Response('{}',{status:200});
    });
    const ok=await sendDriveMediaToChatwoot({chatwoot_base:'https://chatwoot.example',chatwoot_account_id:'1',chatwoot_token:'token'},'99','https://docs.google.com/document/d/DOC_123/edit','', 'prospectus.pdf');
    assert.equal(ok,true);
    assert.equal(urls[0],'https://docs.google.com/document/d/DOC_123/export?format=pdf');
  });
});

describe('Ecom category button and minimal matching', () => {
  const categories=['Mattress','Wooden Bed','Sofa Sets'];

  test('resolves an exact database category regardless of case or punctuation', () => {
    assert.equal(ecomMatchProductCategory('  MATTRESS! ',categories),'Mattress');
    assert.equal(ecomMatchProductCategory('Wooden bed',categories),'Wooden Bed');
    assert.equal(ecomMatchProductCategory('mattresses',categories),'Mattress');
    assert.equal(ecomMatchProductCategory('sofas',['Sofa']),'Sofa');
  });

  test('accepts a unique minimal word but never guesses an ambiguous category', () => {
    assert.equal(ecomMatchProductCategory('sofa',['Premium Sofa Sets','Mattress']),'Premium Sofa Sets');
    assert.equal(ecomMatchProductCategory('bed',['Wooden Bed','Bed Linen']),null);
  });

  test('falls back to a verified category when a phrase is not an exact saved product', () => {
    assert.equal(ecomMatchProductCategory('Cloudnine Mattress Deluxe',categories),'Mattress');
  });

  test('recognizes a saved category inside a natural product enquiry', () => {
    assert.equal(ecomMatchProductCategory('I am looking for mattresses',categories),'Mattress');
  });

  test('accepts only an exact saved product name, short label or SKU as a selection', () => {
    const products=[{name:'REPOSE Bonnell King',short_label:'Bonnell King',sku:'RBK-01'}];
    assert.equal(ecomExactProductSelection(products,'Bonnell King')?.sku,'RBK-01');
    assert.equal(ecomExactProductSelection(products,'RBK-01')?.name,'REPOSE Bonnell King');
    assert.equal(ecomExactProductSelection(products,'King size'),null);
  });

  test('lists products from the selected category without relying on NocoDB like syntax', () => {
    const products=[
      {name:'Mattress A',category:'Mattress'},
      {name:'Mattress B',category:' mattress '},
      {name:'Bed A',category:'Wooden Bed'},
    ];
    assert.deepEqual(ecomProductsForCategory(products,'MATTRESS').map(product=>product.name),['Mattress A','Mattress B']);
  });
});

describe('Ecom verified fallback catalogue menu', () => {
  test('broad-matches only real Product rows across category, name and description', () => {
    const products=[
      {Id:1,name:'REPOSE Bonnell King',category:'Mattress',description:'King size spring mattress'},
      {Id:2,name:'Teak Three Seater',category:'Sofa Sets',description:'Solid wood furniture'},
      {Id:3,name:'Dining Chair',category:'Chairs'},
    ];
    assert.deepEqual(ecomBroadProductMatches(products,'Do you have sofa?').map(p=>p.Id),[2]);
    assert.deepEqual(ecomBroadProductMatches(products,'show king spring mattresses').map(p=>p.Id),[1]);
    assert.deepEqual(ecomBroadProductMatches(products,'what time do you close?'),[]);
  });

  test('recognizes generic catalogue browsing without treating business questions as products', () => {
    assert.equal(ecomIsGenericProductCatalogueQuery('Show me your products'),true);
    assert.equal(ecomIsGenericProductCatalogueQuery('What do you sell?'),true);
    assert.equal(ecomIsGenericProductCatalogueQuery('What are your working hours?'),false);
    assert.equal(ecomIsGenericProductCatalogueQuery('Tell me about your business'),false);
  });

  test('combines exact categories and active Product rows in one ten-option menu', () => {
    const categories=['Mattress','Furniture','Bedding','Pillows','Beds','Sofas','Chairs','Tables'];
    const products=[
      {Id:1,name:'Cloudnine Ortho Mattress',short_label:'Ortho Mattress'},
      {Id:2,name:'Teak Wooden Cot'},
      {Id:3,name:'Three Seater Sofa'},
      {Id:4,name:'Recliner Chair'},
    ];
    const items=ecomAvailableCatalogueItems(categories,products);
    assert.equal(items.length,10);
    assert.deepEqual(items.slice(-3),[
      {title:'Ortho Mattress',value:'Cloudnine Ortho Mattress'},
      {title:'Teak Wooden Cot',value:'Teak Wooden Cot'},
      {title:'Three Seater Sofa',value:'Three Seater Sofa'},
    ]);
  });

  test('uses only product records when categories are not configured', () => {
    assert.deepEqual(ecomAvailableCatalogueItems([], [{Id:1,name:'Verified Product'}]),[
      {title:'Verified Product',value:'Verified Product'},
    ]);
  });
});

describe('Ecom general business information routing', () => {
  test('recognizes generic ad CTA and business-introduction questions', () => {
    assert.equal(ecomIsGeneralBusinessInfoQuery('Hello! Can I get more info on this?'),true);
    assert.equal(ecomIsGeneralBusinessInfoQuery('Tell me more about your business'),true);
    assert.equal(ecomIsGeneralBusinessInfoQuery('What does your company do?'),true);
  });

  test('never diverts explicit product enquiries from verified Products data', () => {
    assert.equal(ecomIsGeneralBusinessInfoQuery('Can I get more info on this product?'),false);
    assert.equal(ecomIsGeneralBusinessInfoQuery('Can I get price and stock for this sofa?'),false);
    assert.equal(ecomIsGeneralBusinessInfoQuery('I want to order SKU SOFA-3'),false);
  });
});

describe('Instagram through Chatwoot', () => {
  const igPayload=(extra={})=>({
    id:501, message_type:'incoming', content:'Hi, price?',
    conversation:{id:77, inbox_id:9, channel:'Channel::Instagram', contact_inbox:{source_id:'1784001'},
      meta:{sender:{id:12, name:'Asha', phone_number:null, identifier:null, additional_attributes:{social_instagram_user_name:'asha.k'}}}},
    ...extra,
  });

  test('keys an Instagram contact as ig:<id> and keeps its conversation and inbox', () => {
    const parsed=engineParseChatwootPayload(igPayload());
    assert.equal(parsed.phone,'ig:1784001');
    assert.equal(parsed.channel,'instagram');
    assert.equal(parsed.igId,'1784001');
    assert.equal(parsed.convId,77);
    assert.equal(parsed.inboxId,9);
    assert.equal(parsed.text,'Hi, price?');
    assert.equal(parsed.name,'Asha');
  });

  test('falls back to the username for the name and the Chatwoot contact id for the key', () => {
    const body=igPayload();
    body.conversation.contact_inbox=null;
    body.conversation.meta.sender.name='';
    const parsed=engineParseChatwootPayload(body);
    assert.equal(parsed.phone,'ig:cw12');
    assert.equal(parsed.name,'@asha.k');
  });

  test('carries Instagram images through like WhatsApp media', () => {
    const parsed=engineParseChatwootPayload(igPayload({content:'', attachments:[{file_type:'image', data_url:'https://cdn.example/a.jpg'}]}));
    assert.equal(parsed.mediaType,'image');
    assert.equal(parsed.mediaUrl,'https://cdn.example/a.jpg');
  });

  test('leaves WhatsApp payloads exactly as before', () => {
    const parsed=engineParseChatwootPayload({message_type:'incoming', content:'hello',
      conversation:{id:5, inbox_id:3, channel:'Channel::Whatsapp', meta:{sender:{name:'Ravi', phone_number:'+91 98470 12345',
        additional_attributes:{social_instagram_user_name:'ravi'}}}}});
    assert.equal(parsed.phone,'919847012345');
    assert.equal(parsed.channel,'whatsapp');
    assert.equal(parsed.igId,undefined);
  });

  test('still drops non-Instagram contacts without a phone, and outgoing messages', () => {
    assert.equal(engineParseChatwootPayload({message_type:'incoming', content:'hi', conversation:{id:1, channel:'Channel::WebWidget', meta:{sender:{name:'x'}}}}),null);
    assert.equal(engineParseChatwootPayload(igPayload({message_type:'outgoing'})),null);
  });

  test('never sends WhatsApp-only messages to an Instagram lead', () => {
    assert.equal(engineIsInstagramLead({Phone:'ig:1784001'}),true);
    assert.equal(engineIsInstagramLead({Phone:'', Channel:'instagram'}),true);
    assert.equal(engineIsInstagramLead({Phone:'919847012345', Channel:'whatsapp'}),false);
    assert.equal(hotLeadAlertParams({name:'Asha', phone:'ig:1784001', reason:'booking', link:'x'})[1],'Instagram');
    assert.equal(hotLeadAlertParams({name:'Ravi', phone:'919847012345', reason:'booking', link:'x'})[1],'+919847012345');
    const idx=monthlyMktIndexHistory([]);
    assert.equal(monthlyMktSkipReason({Id:1, Score:'Hot', Stage:'new', Phone:'ig:1784001', Channel:'instagram'}, idx, '2026-10'),'no_phone');
  });
});

describe('Chatwoot send errors', () => {
  test('carry Chatwoot\'s own reason, not just the status', async () => {
    assert.equal(await chatwootErrorText(new Response('{"error":"You are not authorized to do this action"}',{status:401})),'Chatwoot HTTP 401 — You are not authorized to do this action');
    assert.equal(await chatwootErrorText(new Response('{"errors":["Message failed"]}',{status:422})),'Chatwoot HTTP 422 — Message failed');
    assert.equal(await chatwootErrorText(new Response('<html>',{status:502})),'Chatwoot HTTP 502');
  });
});

describe('Chats: staff send only into their own chats', () => {
  const staff={me:'rahul@x.test', staff:true, locked:false, hidden:['22']};
  test('own lead and, with routing off, an unassigned one are allowed', () => {
    assert.equal(chatSendRefusal(staff, {Owner:'Rahul@x.test'}), '');
    assert.equal(chatSendRefusal(staff, {Owner:''}), '');
  });
  test("a teammate's lead, a hidden channel, or unassigned with routing on are refused", () => {
    assert.match(chatSendRefusal(staff, {Owner:'shafna@x.test'}), /assigned to someone else/);
    assert.match(chatSendRefusal(staff, {Owner:'', InboxId:'22'}), /channel assigned to someone else/);
    assert.match(chatSendRefusal({...staff, locked:true}, {Owner:''}), /not assigned to you/);
  });
  test('a category-restricted travel teammate only sends in their categories', () => {
    const visa={...staff, categories:['Visa']};
    assert.equal(chatSendRefusal(visa, {Owner:'rahul@x.test', ServiceCategory:'Visa'}), '');
    assert.match(chatSendRefusal(visa, {Owner:'', ServiceCategory:'Air Ticket'}), /category/);
    // …but a lead assigned to them is theirs, whatever its category.
    assert.equal(chatSendRefusal(visa, {Owner:'rahul@x.test', ServiceCategory:'Air Ticket'}), '');
  });
  test("a lead assigned to you can be answered even from someone else's (Strict) channel", () => {
    assert.equal(chatSendRefusal(staff, {Owner:'Rahul@x.test', InboxId:'22'}), '');
    assert.equal(chatSendRefusal({me:'admin@x.test', staff:false, hidden:['22']}, {Owner:'admin@x.test', InboxId:'22'}), '');
    assert.match(chatSendRefusal({me:'admin@x.test', staff:false, hidden:['22']}, {Owner:'', InboxId:'22'}), /channel assigned to someone else/);
  });
  test('the owner and admins are never refused', () => {
    assert.equal(chatSendRefusal({me:'boss@x.test', staff:false, hidden:[]}, {Owner:'shafna@x.test'}), '');
  });
});

describe('Lead origin (CreatedVia)', () => {
  test('older leads get a best guess: chat, lead form, calendar, else unknown', () => {
    assert.equal(leadCreatedViaGuess({ConversationID:'44'}), 'chatwoot');
    assert.equal(leadCreatedViaGuess({Phone:'ig:1784001'}), 'chatwoot');
    assert.equal(leadCreatedViaGuess({Channel:'instagram'}), 'chatwoot');
    assert.equal(leadCreatedViaGuess({MetaLeadgenId:'99'}), 'lead_ad');
    assert.equal(leadCreatedViaGuess({LeadSource:'Instagram Lead Ad'}), 'lead_ad');
    assert.equal(leadCreatedViaGuess({Tags:'Calendar Contact'}), 'calendar');
    assert.equal(leadCreatedViaGuess({Phone:'919847012345'}), 'unknown');
    for (const v of ['chatwoot','manual','import','lead_ad','web','partner','calendar','unknown']) assert.ok(LEAD_CREATED_VIA.includes(v));
  });
});

describe('A WhatsApp reply finds the lead under another spelling of the number', () => {
  test('same last 10 digits = same customer; short or different numbers never match', () => {
    assert.equal(engineSameNumber('8590123427', '918590123427'), true);
    assert.equal(engineSameNumber('+91 85901 23427', '918590123427'), true);
    assert.equal(engineSameNumber('918590123428', '918590123427'), false);
    assert.equal(engineSameNumber('23427', '918590123427'), false);
    assert.equal(engineSameNumber('', '918590123427'), false);
  });
});

describe('Meta webhook signatures', () => {
  test('accepts the matching signature and rejects a tampered one', async () => {
    const secret='meta-secret', body='{"object":"page"}';
    const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body)));
    const signature='sha256='+[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');
    assert.equal(await verifyWebhookSignature(secret,body,signature),true);
    const wrong=signature.slice(0,7)+(signature[7]==='0'?'1':'0')+signature.slice(8);
    assert.equal(await verifyWebhookSignature(secret,body,wrong),false);
  });
});

describe('Healthcare verified-data routing', () => {
  test('normalizes natural patient wording without losing Unicode text', () => {
    assert.equal(hcNormalizeText('  Root-Canal / RCT!  '), 'root canal rct');
    assert.equal(hcNormalizeText('ദന്ത ചികിത്സ'), 'ദന്ത ചികിത്സ');
  });

  test('choice labels and values come only from saved Service records', () => {
    const rows=[
      {id:1,name:'Root Canal Treatment',short_label:'Root Canal'},
      {id:2,name:'Dental Cleaning',short_label:''},
      {id:3,name:'Root Canal Treatment',short_label:'Duplicate'},
    ];
    assert.deepEqual(hcServiceChoiceItems(rows), [
      {title:'Root Canal',value:'HC_BOOK_SERVICE:1'},
      {title:'Dental Cleaning',value:'HC_BOOK_SERVICE:2'},
    ]);
  });

  test('verified service reply never invents absent price, duration, preparation or link', () => {
    const text=hcVerifiedServiceText({name:'Dental Checkup',description:'A routine dental examination.',price:0,duration_minutes:0,preparation:'',booking_url:''}, 'how much and how long?');
    assert.equal(text, '*Dental Checkup*\n\nA routine dental examination.');
  });

  test('keeps Healthcare booking inside WhatsApp even when an old service link exists', () => {
    const text=hcVerifiedServiceText({name:'Dental Care',description:'Dental consultation',booking_url:'https://example.com/book'},'Book a dental appointment');
    assert.doesNotMatch(text,/https?:\/\//);
    assert.doesNotMatch(text,/Book here:/);
  });

  test('emergency matcher catches configured phrases but respects simple negation', () => {
    const settings={emergency_keywords:'chest pain,severe bleeding'};
    assert.equal(hcEmergencyMatch(settings,'I have severe chest pain'), 'chest pain');
    assert.equal(hcEmergencyMatch(settings,'I have no chest pain'), null);
  });

  test('generic words are removed before service matching', () => {
    assert.deepEqual(hcQueryTokens('Please book a doctor appointment for root canal'), ['root','canal']);
  });

  test('repairs a missing Healthcare schema once per D1 binding', async () => {
    const statements=[];
    const DB={prepare(sql){statements.push(sql);return {async run(){return {success:true};}};}};
    await hcEnsureOperationsSchema({DB});
    await hcEnsureOperationsSchema({DB});
    for(const table of ['departments','doctors','services','doctor_schedules','appointments','insurance','settings','media_sent','automation_settings','appointment_automation','appointment_notifications','queue_failures']){
      assert.equal(statements.filter(sql=>sql.includes(`CREATE TABLE IF NOT EXISTS healthcare_${table}`)).length,1,table);
    }
    assert.equal(statements.filter(sql=>sql.includes('idx_healthcare_insurance_client')).length,1);
  });

  test('converts a clinic wall-clock appointment to the correct UTC instant', () => {
    assert.equal(new Date(hcAppointmentUtcMs('2026-08-17','12:30','Asia/Dubai')).toISOString(),'2026-08-17T08:30:00.000Z');
  });

  test('appointment Workflow queues confirmation, 24-hour and 2-hour reminders', async () => {
    const jobs=[], sleeps=[], dbUpdates=[];
    const DB={prepare(sql){return {bind(...values){dbUpdates.push({sql,values});return this;},async run(){return {success:true};}};}};
    const workflow=new HealthcareAppointmentWorkflow({}, {DB,HEALTHCARE_JOBS:{async send(job){jobs.push(job);}}});
    const started=Date.parse('2026-08-17T00:00:00.000Z'), appointment=started+26*3600000;
    const step={
      async do(name,...args){return args.at(-1)();},
      async sleepUntil(name,when){sleeps.push({name,when:when.toISOString()});}
    };
    const result=await workflow.run({payload:{client_id:7,appointment_id:9,appointment_version:'v1',appointment_at_ms:appointment,workflow_started_at_ms:started,reminder_24h_enabled:true,reminder_2h_enabled:true}},step);
    assert.deepEqual(jobs.map(x=>x.kind),['confirmation','reminder_24h','reminder_2h']);
    assert.equal(dbUpdates.length,1);
    assert.match(dbUpdates[0].sql,/workflow_status='complete'/);
    assert.deepEqual(sleeps.map(x=>x.when),['2026-08-17T02:00:00.000Z','2026-08-18T00:00:00.000Z']);
    assert.deepEqual(result,{appointment_id:9,status:'reminders_queued'});
  });

  test('native WhatsApp booking sends its confirmation immediately and Workflow avoids a duplicate', async () => {
    const jobs=[];
    const DB={prepare(){return {bind(){return this;},async run(){return {success:true};}};}};
    const workflow=new HealthcareAppointmentWorkflow({}, {DB,HEALTHCARE_JOBS:{async send(job){jobs.push(job);}}});
    const step={async do(name,...args){return args.at(-1)();},async sleepUntil(){}};
    const started=Date.parse('2026-08-17T00:00:00.000Z');
    await workflow.run({payload:{client_id:7,appointment_id:10,appointment_version:'v2',appointment_at_ms:started+26*3600000,workflow_started_at_ms:started,skip_confirmation:true,reminder_24h_enabled:true,reminder_2h_enabled:true}},step);
    assert.deepEqual(jobs.map(x=>x.kind),['reminder_24h','reminder_2h']);
  });

  test('Queue failures retry exponentially and DLQ messages are durably recorded', async () => {
    const statements=[];
    const DB={prepare(sql){statements.push(sql);return {bind(){return this;},async run(){return {success:true};},async first(){return null;}};}};
    const failed={body:{type:'invalid_test_job',client_id:7,appointment_id:9,appointment_version:'v1'},attempts:2,acked:false,retried:null,ack(){this.acked=true;},retry(options){this.retried=options;}};
    await hcHandleQueueBatch({queue:'leadvyne-healthcare-jobs',messages:[failed]},{DB});
    assert.equal(failed.acked,false);
    assert.deepEqual(failed.retried,{delaySeconds:120});

    const dead={body:{type:'appointment_message',client_id:7,appointment_id:9,appointment_version:'v1'},attempts:6,acked:false,ack(){this.acked=true;},retry(){throw new Error('DLQ record should not retry after a successful insert');}};
    await hcHandleQueueBatch({queue:'leadvyne-healthcare-jobs-dlq',messages:[dead]},{DB});
    assert.equal(dead.acked,true);
    assert.ok(statements.some(sql=>sql.includes('INSERT INTO healthcare_queue_failures')));
  });
});

describe('Project Queues and Workflows', () => {
  test('repairs Project automation tables once per D1 binding', async () => {
    const statements=[];
    const DB={prepare(sql){
      statements.push(sql);
      return {async all(){ return sql.includes('PRAGMA table_info')?{results:[{name:'id'}]}:{results:[]}; },async run(){return {success:true};}};
    }};
    await pmEnsureAutomationSchema({DB});
    await pmEnsureAutomationSchema({DB});
    for(const table of ['task_automation','task_notifications','queue_failures']){
      assert.equal(statements.filter(sql=>sql.includes(`CREATE TABLE IF NOT EXISTS pm_${table}`)).length,1,table);
    }
  });

  test('converts the task due-day 9 AM in the account timezone to UTC', () => {
    assert.equal(new Date(pmTaskDueUtcMs('2026-08-20','Asia/Dubai')).toISOString(),'2026-08-20T05:00:00.000Z');
    assert.equal(new Date(pmTaskDueUtcMs('2026-08-20','Asia/Dubai',1)).toISOString(),'2026-08-21T05:00:00.000Z');
  });

  test('task Workflow queues 48-hour, due-day and overdue notifications', async () => {
    const sent=[],sleeps=[],updates=[];
    const env={
      PROJECT_JOBS:{async send(job){sent.push(job);}},
      DB:{prepare(sql){return {bind(...values){updates.push({sql,values});return this;},async run(){return {success:true};}};}}
    };
    const workflow=new ProjectTaskWorkflow({},env);
    const start=Date.parse('2026-08-17T00:00:00Z'),due=Date.parse('2026-08-20T05:00:00Z');
    const step={async sleepUntil(name,date){sleeps.push({name,date:date.toISOString()});},async do(name,options,fn){return fn();}};
    const result=await workflow.run({payload:{client_id:7,task_id:11,task_version:'v1',due_at_ms:due,overdue_at_ms:due+86400000,workflow_started_at_ms:start,reminders_enabled:true,overdue_enabled:true}},step);
    assert.deepEqual(sent.map(x=>x.kind),['reminder_48h','due_today','overdue']);
    assert.equal(sleeps.length,3);
    assert.equal(updates.length,1);
    assert.deepEqual(result,{task_id:11,status:'reminders_queued'});
  });

  test('Project Queue retries failures exponentially and records DLQ messages', async () => {
    const statements=[];
    const DB={prepare(sql){
      statements.push(sql);
      return {bind(){return this;},async all(){return sql.includes('PRAGMA table_info')?{results:[{name:'task_reminders_enabled'},{name:'overdue_escalation_enabled'}]}:{results:[]};},async first(){return null;},async run(){return {success:true,meta:{changes:1}};}};
    }};
    let delay=0,retried=false,acked=false;
    await pmHandleQueueBatch({queue:'leadvyne-project-jobs',messages:[{body:{type:'unknown',client_id:1,project_id:2,task_id:3,task_version:'v1'},attempts:3,ack(){acked=true;},retry(o){retried=true;delay=o.delaySeconds;}}]},{DB});
    assert.equal(acked,false); assert.equal(retried,true); assert.equal(delay,240);
    await pmHandleQueueBatch({queue:'leadvyne-project-jobs-dlq',messages:[{body:{type:'pm_notification',client_id:1,project_id:2,task_id:3},attempts:6,ack(){acked=true;},retry(){}}]},{DB});
    assert.equal(acked,true);
    assert.ok(statements.some(sql=>sql.includes('INSERT INTO pm_queue_failures')));
  });
});

describe('engineTruncateButtonTitle — WhatsApp title-length safety (FIXES.md #5)', () => {
  test('leaves a short title untouched', () => {
    assert.equal(engineTruncateButtonTitle('Mattress', 24), 'Mattress');
  });

  test('truncates a long title at a word boundary without an ellipsis', () => {
    const out = engineTruncateButtonTitle('Semi Medicated Orthopedic Mattress', 24);
    assert.ok(out.length <= 24, `expected <=24 chars, got ${out.length}: "${out}"`);
    assert.ok(!out.endsWith('…'), 'should not append ellipsis');
    assert.ok(!out.includes('  '), 'should not leave a double space');
  });

  test('never exceeds the cap even with no good word boundary', () => {
    const out = engineTruncateButtonTitle('Supercalifragilisticexpialidocious', 20);
    assert.ok(out.length <= 20, `expected <=20 chars, got ${out.length}: "${out}"`);
    assert.ok(!out.endsWith('…'), 'should not append ellipsis');
  });
});

describe('engineTextSimilarity — near-duplicate loop detection (FIXES.md #13)', () => {
  test('identical text scores 1', () => {
    assert.equal(engineTextSimilarity('hello there', 'hello there'), 1);
  });

  test('the exact Wellness Virtue near-duplicate case scores above the 0.7 loop threshold', () => {
    const a = 'For general health and wellness, our Glutathione Tablets are an excellent choice! They offer antioxidant support, immunity support, and detox benefits. Would you like to know more about them?';
    const b = 'For general health, our Glutathione Tablets are an excellent choice! They offer antioxidant support, immunity support, and detox benefits. Would you like to know more about them?';
    assert.ok(engineTextSimilarity(a, b) >= 0.7, 'reworded near-duplicate replies must be caught by the loop detector');
  });

  test('genuinely different replies stay below the loop threshold', () => {
    const a = 'Our delivery takes 3-5 business days within Kerala.';
    const b = 'Our Glutathione Tablets support immunity and detox benefits.';
    assert.ok(engineTextSimilarity(a, b) < 0.7, 'unrelated replies must not false-positive as a loop');
  });

  test('short unrelated replies do not false-positive on shared function words', () => {
    assert.ok(engineTextSimilarity('Do you need help?', 'Do you want more?') < 0.7);
  });
});

describe('engineFindHallucinatedLink — reject invented URLs (FIXES.md #21)', () => {
  test('the exact Wellness Virtue hallucinated Shopify link is caught when no link was given', () => {
    const reply = 'You can order them directly from our Shopify store here: https://thevirtues.in/collections/glutathione-collection';
    assert.equal(engineFindHallucinatedLink(reply, []), 'https://thevirtues.in/collections/glutathione-collection');
  });

  test('a link that exactly matches an allowed link passes through', () => {
    const reply = 'Order here: https://thevirtues.in/products/glutathione-tablets';
    assert.equal(engineFindHallucinatedLink(reply, ['https://thevirtues.in/products/glutathione-tablets']), null);
  });

  test('a reply with no link at all is never flagged', () => {
    assert.equal(engineFindHallucinatedLink('Yes, it is in stock right now!', []), null);
  });

  test('trailing punctuation on a real link does not false-positive', () => {
    const reply = 'Here you go: https://thevirtues.in/products/glutathione-tablets.';
    assert.equal(engineFindHallucinatedLink(reply, ['https://thevirtues.in/products/glutathione-tablets']), null);
  });

  test('a second, different invented link is still caught even with one real link present', () => {
    const reply = 'Real one: https://thevirtues.in/products/real. Also try https://thevirtues.in/made-up-page for more.';
    assert.equal(engineFindHallucinatedLink(reply, ['https://thevirtues.in/products/real']), 'https://thevirtues.in/made-up-page');
  });
});

describe('engineQualQuestion* — qual_questions options shape (FIXES.md #8)', () => {
  test('reads a legacy plain-string entry as required, no options', () => {
    const q = 'What is your budget?';
    assert.equal(engineQualQuestionText(q), 'What is your budget?');
    assert.equal(engineQualQuestionOptional(q), false);
    assert.deepEqual(engineQualQuestionOptions(q), []);
  });

  test('reads the new {text, optional, options} shape, trimming/dropping blanks', () => {
    const q = { text: 'Do you need a mattress, a wooden bed, or something else?', optional: false, options: ['Mattress', ' Wooden bed ', '', 'Something else'] };
    assert.equal(engineQualQuestionText(q), 'Do you need a mattress, a wooden bed, or something else?');
    assert.deepEqual(engineQualQuestionOptions(q), ['Mattress', 'Wooden bed', 'Something else']);
  });

  test('a malformed (non-array) options field never reaches the send path', () => {
    assert.deepEqual(engineQualQuestionOptions({ text: 'x', options: 'not-an-array' }), []);
    assert.deepEqual(engineQualQuestionOptions({ text: 'x' }), []);
    assert.deepEqual(engineQualQuestionOptions(null), []);
  });
});

describe('engineExtractReplyOptions — the OPTIONS: marker parser', () => {
  test('splits and strips a trailing OPTIONS: line', () => {
    const { text, options } = engineExtractReplyOptions('Pick one!\nOPTIONS: Skincare | Wellness | Diet plan');
    assert.equal(text, 'Pick one!');
    assert.deepEqual(options, ['Skincare', 'Wellness', 'Diet plan']);
  });

  test('leaves ordinary replies untouched', () => {
    const { text, options } = engineExtractReplyOptions('We deliver within 3-5 days.');
    assert.equal(text, 'We deliver within 3-5 days.');
    assert.equal(options, null);
  });

  test('strips legacy square-bracket Education choices and converts them to buttons', () => {
    const {text,options}=engineExtractReplyOptions('Choose a course.\nReply with: [Browse Courses] [Talk to Advisor] [About Us]');
    assert.equal(text,'Choose a course.');
    assert.deepEqual(options,['Browse Courses','Talk to Advisor','About Us']);
  });
});

describe('engineRouteFlow — anti-loop escalation (FIXES.md #1, #13, #14)', () => {
  const baseC = { bot_config: '{}', qual_questions: '[]', flow_json: '{}', industry: 'ecommerce' };
  const baseCls = { intent: 'QUESTION', sentiment: 'Neutral', objectionCategory: 'none', aiWinProbability: null, customerLanguage: null, nextStage: null, confidence: null, productInterest: '' };

  test('a real (non-canned-text) loop forces a human handover and reports loopDetected', () => {
    const state = { looping: true, botMsgs: ['Some AI-generated pitch, reworded each time.'], stage: 'new', qualAnswers: {}, leadOptOut: 'No' };
    const result = engineRouteFlow(baseC, state, 'yes', baseCls);
    assert.equal(result.route, 'human');
    assert.equal(result.loopDetected, true, 'engineRouteFlow must surface loopDetected for handleEngineWebhook to alert on');
  });

  test('a repeated handover confirmation is NOT treated as a stuck loop', () => {
    const cannedText = 'Sure 🙏 connecting you to our advisor now. Someone will be with you shortly.';
    const state = { looping: true, botMsgs: [cannedText], stage: 'human_handover', qualAnswers: {}, leadOptOut: 'No' };
    const result = engineRouteFlow(baseC, state, 'hi', baseCls);
    assert.equal(result.loopDetected, false, 'a correctly-repeated handover confirmation must not re-trigger the loop escalation');
  });

  test('antiloop_enabled=false opts a client out entirely', () => {
    const c = { ...baseC, bot_config: JSON.stringify({ antiloop_enabled: false }) };
    const state = { looping: true, botMsgs: ['Reworded pitch again.'], stage: 'new', qualAnswers: {}, leadOptOut: 'No' };
    const result = engineRouteFlow(c, state, 'yes', baseCls);
    assert.equal(result.loopDetected, false);
  });
});

describe('engineRouteFlow — voice notes do not trigger isFinalStage+POSITIVE handoff', () => {
  const twoStageFlow = JSON.stringify({ stages: { intro: { msg: 'Hi' }, closing: { msg: 'Ready?' } } });
  const baseC = { bot_config: '{}', qual_questions: '[]', flow_json: twoStageFlow, industry: 'travel' };
  const affirmativeCls = { intent: 'AFFIRMATIVE', sentiment: 'Positive', objectionCategory: 'none', aiWinProbability: null, customerLanguage: 'en', nextStage: null, confidence: 0.9, productInterest: '' };

  function engagedHistory(n = 5) {
    const h = [];
    for (let i = 0; i < n; i++) { h.push({ role: 'user', content: 'hi' }); h.push({ role: 'assistant', content: 'reply' }); }
    return h;
  }

  test('text affirmative at final stage (after 5 bot turns) routes to human', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: engagedHistory(5) };
    const result = engineRouteFlow(baseC, state, 'yes', affirmativeCls, 'text');
    assert.equal(result.route, 'human');
    assert.equal(result.humanReason, 'final_stage_positive');
  });

  test('voice note affirmative at final stage does NOT route to human (even after 5 turns)', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: engagedHistory(5) };
    const result = engineRouteFlow(baseC, state, '(sent a voice note)', affirmativeCls, 'voice');
    assert.notEqual(result.route, 'human', 'voice note should not trigger isFinalStage+POSITIVE human handoff');
  });

  test('explicit WANTS_HUMAN intent from voice note still routes to human', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: [] };
    const wantsCls = { ...affirmativeCls, intent: 'WANTS_HUMAN' };
    const result = engineRouteFlow(baseC, state, 'please connect me with someone', wantsCls, 'voice');
    assert.equal(result.route, 'human');
    assert.equal(result.humanReason, 'explicit');
  });
});

describe('engineRouteFlow — initial phase (< 5 bot turns) handled by industry module', () => {
  const twoStageFlow = JSON.stringify({ stages: { intro: { msg: 'Hi' }, closing: { msg: 'Ready?' } } });
  const baseC = { bot_config: '{}', qual_questions: '[]', flow_json: twoStageFlow, industry: 'travel' };
  const affirmativeCls = { intent: 'AFFIRMATIVE', sentiment: 'Positive', objectionCategory: 'none', aiWinProbability: null, customerLanguage: 'en', nextStage: null, confidence: 0.9, productInterest: '' };
  const wantsCls = { ...affirmativeCls, intent: 'WANTS_HUMAN' };

  function historyWithBotTurns(n) {
    const h = [];
    for (let i = 0; i < n; i++) {
      h.push({ role: 'user', content: 'hi' });
      h.push({ role: 'assistant', content: 'reply' });
    }
    return h;
  }

  test('final-stage positive with 0 bot turns routes to industry FAQ, not human', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: [] };
    const result = engineRouteFlow(baseC, state, 'yes', affirmativeCls);
    assert.notEqual(result.route, 'human', 'no handoff before 5 bot turns');
    assert.equal(result.route, 'travel_faq');
  });

  test('final-stage positive with 4 bot turns still routes to industry FAQ', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: historyWithBotTurns(4) };
    const result = engineRouteFlow(baseC, state, 'yes', affirmativeCls);
    assert.notEqual(result.route, 'human');
    assert.equal(result.route, 'travel_faq');
  });

  test('final-stage positive with exactly 5 bot turns allows handoff', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: historyWithBotTurns(5) };
    const result = engineRouteFlow(baseC, state, 'yes', affirmativeCls);
    assert.equal(result.route, 'human');
    assert.equal(result.humanReason, 'final_stage_positive');
  });

  test('explicit WANTS_HUMAN on turn 1 always routes to human', () => {
    const state = { looping: false, botMsgs: [], stage: 'closing', qualAnswers: {}, leadOptOut: 'No', history: [] };
    const result = engineRouteFlow(baseC, state, 'speak to a human please', wantsCls);
    assert.equal(result.route, 'human');
    assert.equal(result.humanReason, 'explicit');
  });
});

describe('engineRouteFlow — qualifying-question choices carry through (FIXES.md #8)', () => {
  test('qualify_next surfaces the next question\'s configured options', () => {
    const c = {
      bot_config: '{}', flow_json: '{}', industry: 'ecommerce',
      qual_questions: JSON.stringify([
        { text: 'What is your name?', optional: false, options: [] },
        { text: 'Do you need a mattress, a wooden bed, or something else?', optional: false, options: ['Mattress', 'Wooden bed', 'Something else'] },
      ]),
    };
    const state = { looping: false, botMsgs: [], stage: 'qual_0', qualAnswers: {}, leadOptOut: 'No' };
    const cls = { ...baseClsFor(), intent: 'AFFIRMATIVE' };
    const result = engineRouteFlow(c, state, 'John', cls);
    assert.equal(result.route, 'qualify_next');
    assert.equal(result.next, 'qual_1');
    assert.deepEqual(result.qualNextOptions, ['Mattress', 'Wooden bed', 'Something else']);
  });
});

function baseClsFor() {
  return { intent: 'QUESTION', sentiment: 'Neutral', objectionCategory: 'none', aiWinProbability: null, customerLanguage: null, nextStage: null, confidence: null, productInterest: '' };
}

describe('engineSendChatwootReply — return value reflects actual delivery (FIXES.md #17)', () => {
  const c = { chatwoot_base: 'https://chatwoot.example', chatwoot_account_id: '1', chatwoot_token: 'tok' };
  // Minimal env: no env.DB / OPS_ALERT_* — logEngineSkip/reportOpsError both swallow their own
  // failures internally (see worker.js), so calling them against an incomplete env is safe and
  // exercises the same no-op path production takes when neither alert channel is configured.
  const env = {};

  test('returns true when Chatwoot accepts the send', async (t) => {
    t.mock.method(global, 'fetch', async () => new Response('{}', { status: 200 }));
    const ok = await engineSendChatwootReply(env, c, 'client1', 'conv1', 'hello');
    assert.equal(ok, true);
  });

  test('returns false — not just "didn\'t throw" — when Chatwoot rejects the send', async (t) => {
    t.mock.method(global, 'fetch', async () => new Response('server error', { status: 500 }));
    const ok = await engineSendChatwootReply(env, c, 'client1', 'conv1', 'hello');
    assert.equal(ok, false, 'a rejected Chatwoot send must not be reported as delivered — this is the exact gap that made Settings → Logs show "Replied" for a message the customer never received');
  });

  test('returns false when the request itself throws (network failure)', async (t) => {
    t.mock.method(global, 'fetch', async () => { throw new Error('network unreachable'); });
    const ok = await engineSendChatwootReply(env, c, 'client1', 'conv1', 'hello');
    assert.equal(ok, false);
  });

  test('returns false, not undefined, when there is nothing to send to', async () => {
    const ok = await engineSendChatwootReply(env, {}, 'client1', 'conv1', 'hello');
    assert.equal(ok, false, 'missing Chatwoot credentials must be reported as non-delivery, not silently ignored');
  });
});

describe('Button/list titles are pinned to English regardless of reply language (FIXES.md #19)', () => {
  // Real production failure: Chatwoot's own inbound WhatsApp webhook (Meta signature verification)
  // has been observed rejecting a customer's tap reply outright (401, never reaches this engine at
  // all) when its body contains non-ASCII UTF-8 bytes — Malayalam-language button taps specifically.
  // WhatsApp echoes a button's title back verbatim when tapped, so any code path that lets an
  // option/button label inherit the reply's own (non-English) language reintroduces this exact bug.

  test('the FAQ system prompt instructs the model to keep OPTIONS: labels in English even when replying in another language', () => {
    const c = { main_prompt: '', services: '[]', kb_summary: '' };
    const state = {};
    const sys = engineBuildFaqSystemPrompt(c, state, null, 'ecommerce', 'ml', false);
    assert.match(sys, /write each option itself in ENGLISH/i, 'must explicitly override "reply in the customer\'s language" for OPTIONS: labels');
    assert.doesNotMatch(sys, /write each option itself in the customer's language/i, 'the old instruction (translate options into replyLang) must not come back');
  });

  test('engineExtractPlainOptionsFromReply asks the LLM to translate extracted labels into English, not keep the reply\'s own language', async (t) => {
    let capturedSystemPrompt = null;
    t.mock.method(global, 'fetch', async (url, opts) => {
      capturedSystemPrompt = JSON.parse(opts.body).messages[0].content;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"options":["Mattress","Wooden bed"]}' } }] }), { status: 200 });
    });
    const c = { openrouter_key: 'test-key' };
    const options = await engineExtractPlainOptionsFromReply({}, c, 'നിങ്ങൾക്ക് ഒരു മെത്തയാണോ, മരം കൊണ്ടുള്ള കട്ടിലാണോ വേണ്ടത്?');
    assert.match(capturedSystemPrompt, /ALWAYS translated into English/i, 'must not let extracted option labels inherit the source reply\'s language');
    assert.doesNotMatch(capturedSystemPrompt, /keep it in the reply's own language/i, 'the old instruction must not come back');
    assert.deepEqual(options, ['Mattress', 'Wooden bed']);
  });
});

describe('Ecom communication style is opt-in per client', () => {
  const state = {};

  test('existing clients with no selection retain the legacy prompt', () => {
    const c = { main_prompt: 'Be helpful.', services: '[]', kb_summary: '', bot_config: '{}' };
    const sys = engineBuildFaqSystemPrompt(c, state, null, 'ecommerce', 'en', false);
    assert.doesNotMatch(sys, /FASHION ECOM COMMUNICATION STYLE|SHOPIFY \/ GENERAL STORE COMMUNICATION STYLE|FURNITURE & HOME APPLIANCES COMMUNICATION STYLE/);
  });

  test('selected fashion style adds fashion guidance without weakening catalogue grounding', () => {
    const c = { main_prompt: '', services: '[]', kb_summary: '', bot_config: JSON.stringify({ecom_communication_style:'fashion'}) };
    const sys = engineBuildFaqSystemPrompt(c, state, null, 'ecommerce', 'en', false);
    assert.match(sys, /FASHION ECOM COMMUNICATION STYLE/);
    assert.match(sys, /VERIFIED ECOM PRODUCT DATA/);
  });

  test('selected furniture style prohibits invented specifications', () => {
    const c = { main_prompt: '', services: '[]', kb_summary: '', bot_config: JSON.stringify({ecom_communication_style:'furniture_appliances'}) };
    const sys = engineBuildFaqSystemPrompt(c, state, null, 'ecommerce', 'en', false);
    assert.match(sys, /FURNITURE & HOME APPLIANCES COMMUNICATION STYLE/);
    assert.match(sys, /Never invent dimensions, materials, capacity, warranty, compatibility or availability/);
  });
});

describe('Fashion ecommerce verified order flow', () => {
  test('size and colour choices come only from configured Product fields', () => {
    assert.deepEqual(ecomFashionFieldChoices('S, M / L | XL'),['S','M','L','XL']);
    assert.deepEqual(ecomFashionFieldChoices('["Black","White","Black"]'),['Black','White']);
    assert.deepEqual(ecomFashionFieldChoices(''),[]);
  });

  test('confirmed order item text contains only selected product variants', () => {
    assert.equal(ecomFashionOrderItems({productName:'Linen Shirt',size:'M',color:'Blue'}),'Linen Shirt | Size: M | Color: Blue');
  });
});


describe('Healthcare human handover silence and natural communication', () => {
  const at='2026-09-05T08:00:00.000Z';
  const start=Date.parse(at);

  test('silences repeat taps and patient messages for exactly five hours', () => {
    const c={industry:'healthcare'};
    const state={stage:'human_handover',lead:{Handover:'Yes',HandoverAt:at}};
    assert.equal(engineHealthcareHandoverSilenceActive(c,state,start),true);
    assert.equal(engineHealthcareHandoverSilenceActive(c,state,start+HEALTHCARE_HANDOVER_SILENCE_MS-1),true);
    assert.equal(engineHealthcareHandoverSilenceActive(c,state,start+HEALTHCARE_HANDOVER_SILENCE_MS),false);
  });

  test('uses LastMsgAt for older handed-over records without HandoverAt', () => {
    const state={stage:'human_handover',lead:{Handover:'Yes',LastMsgAt:at}};
    assert.equal(engineHealthcareHandoverSilenceActive({industry:'healthcare'},state,start+60_000),true);
  });

  test('does not apply the five-hour healthcare rule to other industries', () => {
    const state={stage:'human_handover',lead:{Handover:'Yes',HandoverAt:at}};
    assert.equal(engineHealthcareHandoverSilenceActive({industry:'education'},state,start),false);
  });

  test('healthcare prompt prevents repeated, robotic conversation patterns', () => {
    const sys=engineBuildFaqSystemPrompt({main_prompt:'',services:'[]',kb_summary:''},{activeHistory:[]},null,'healthcare','en',false);
    assert.match(sys,/calm, attentive clinic receptionist/i);
    assert.match(sys,/never repeat information or a question already answered/i);
    assert.match(sys,/ask only one necessary question at a time/i);
    assert.match(sys,/Once human handover is requested, do not add more questions or buttons/i);
  });

  test('healthcare resumes normal routing after the timed hard stop instead of permanent drop', () => {
    const c={industry:'healthcare',handover_silence_enabled:'Yes',bot_config:'{}',qual_questions:'[]',flow_json:'{}'};
    const state={stage:'human_handover',qualAnswers:{},leadOptOut:'No',looping:false,botMsgs:[]};
    const cls={intent:'QUESTION',sentiment:'Neutral',objectionCategory:'none',aiWinProbability:null,customerLanguage:'en',nextStage:null,confidence:1,productInterest:'',productCategory:''};
    assert.equal(engineRouteFlow(c,state,'What time do you open?',cls).route,'faq');
  });
});


describe('Global consecutive-message aggregation', () => {
  const makeBody=(id,content,conversationId=77)=>({
    id,
    message_type:'incoming',
    private:false,
    content,
    conversation:{
      id:conversationId,
      inbox_id:5,
      meta:{sender:{phone_number:'+971500000000',name:'Customer'}}
    }
  });

  test('combines consecutive text messages in arrival order into one AI turn', () => {
    const body=engineCombineBufferedChatwootBodies([
      {receivedAt:300,body:makeBody('m3','How much?')},
      {receivedAt:100,body:makeBody('m1','Hi')},
      {receivedAt:200,body:makeBody('m2','Need dental cleaning tomorrow')}
    ]);
    assert.equal(body.content,'Hi\nNeed dental cleaning tomorrow\nHow much?');
    assert.equal(body.id,'m3');
    assert.equal(body.conversation.id,77);
  });

  test('deduplicates webhook retries while combining different messages', () => {
    const repeated=makeBody('m1','Hello');
    const body=engineCombineBufferedChatwootBodies([
      {receivedAt:100,body:repeated},
      {receivedAt:110,body:structuredClone(repeated)},
      {receivedAt:200,body:makeBody('m2','I need support')}
    ]);
    assert.equal(body.content,'Hello\nI need support');
  });

  test('does not mutate the original latest webhook payload', () => {
    const latest=makeBody('m2','Tomorrow');
    const body=engineCombineBufferedChatwootBodies([
      {receivedAt:100,body:makeBody('m1','Book dental cleaning')},
      {receivedAt:200,body:latest}
    ]);
    assert.equal(latest.content,'Tomorrow');
    assert.equal(body.content,'Book dental cleaning\nTomorrow');
  });
});

describe('baby care product card', () => {
  test('formats price with rupee symbol and Indian grouping', () => {
    assert.equal(ecomFormatProductPrice(1250,'INR'),'₹1,250');
    assert.equal(ecomFormatProductPrice('125000',''),'₹1,25,000');
    assert.equal(ecomFormatProductPrice(49.5,'AED'),'AED 49.5');
    assert.equal(ecomFormatProductPrice(0,'INR'),'');
    assert.equal(ecomFormatProductPrice(null,'INR'),'');
  });
  test('shows name, description and price; no link line or handoff text when link missing', () => {
    const card=ecomBabyCareProductCard({name:'Luxury Newborn Baby Set',description:'Luxury Handwork Newborn Baby Set',price:1850,currency:'INR'});
    assert.equal(card,'🍼 *Luxury Newborn Baby Set*\n\nLuxury Handwork Newborn Baby Set\n\n💰 *Price:* ₹1,850');
    assert.ok(!/not available/i.test(card));
  });
  test('bullets multi-line descriptions and includes link when present', () => {
    const card=ecomBabyCareProductCard({name:'Set',description:'Romper\n- Cap\nMittens',price:900,product_link:'https://x.test/p'});
    assert.match(card,/• Romper\n• Cap\n• Mittens/);
    assert.match(card,/🛒 \*Order online:\* https:\/\/x.test\/p/);
  });
});

describe('engineResolveLeadOwner round-robin', () => {
  const client = (routing, extra={}) => ({
    authentik_email: 'Owner@Biz.com',
    team_emails: 'owner@biz.com,Alice@Biz.com,bob@biz.com',
    lead_routing: JSON.stringify(routing),
    ...extra,
  });
  // Serves the client row from NocoDB and records the rrIndex patches, so consecutive calls see
  // the pointer advance exactly as they would against the live table.
  function mockNocodb(c){
    const realFetch=globalThis.fetch;
    globalThis.fetch=async (url, opts={}) => {
      if((opts.method||'GET')==='PATCH'){ Object.assign(c, JSON.parse(opts.body)); return new Response('{}'); }
      return new Response(JSON.stringify(c));
    };
    return () => { globalThis.fetch=realFetch; };
  }
  const env = { NOCODB_BASE: 'http://nc.test', NOCODB_TOKEN: 't' };

  test('rotates through staff only, never the owner or removed teammates', async () => {
    const c = client({ enabled: true, modes: ['roundrobin'], rules: {
      'owner@biz.com': { inPool: true }, 'alice@biz.com': { inPool: true },
      'bob@biz.com': { inPool: true }, 'gone@biz.com': { inPool: true },
    } });
    const restore = mockNocodb(c);
    try {
      const owners = [];
      for (let i = 0; i < 4; i++) {
        const body = {};
        await engineResolveLeadOwner(env, c, 1, body, { phone: '9' + i }, true);
        owners.push(body.Owner);
      }
      assert.deepEqual(owners, ['alice@biz.com', 'bob@biz.com', 'alice@biz.com', 'bob@biz.com']);
    } finally { restore(); }
  });

  test('uses the atomic D1 counter so concurrent leads never share a slot', async () => {
    let n = null;
    const DB = { prepare: () => ({ bind: (...v) => ({ async first() {
      await Promise.resolve(); // yield, so the calls below genuinely interleave
      n = n === null ? v[1] : n + 1; return { n };
    } }) }) };
    const c = client({ enabled: true, modes: ['roundrobin'], rrIndex: 1, rules: {
      'alice@biz.com': { inPool: true }, 'bob@biz.com': { inPool: true },
    } });
    const restore = mockNocodb(c);
    try {
      const bodies = [{}, {}, {}, {}];
      await Promise.all(bodies.map((b, i) => engineResolveLeadOwner({ ...env, DB }, c, 1, b, { phone: '8' + i }, true)));
      // Seeded from rrIndex 1 → bob first, then strict alternation even though all four ran at once.
      assert.deepEqual(bodies.map(b => b.Owner), ['bob@biz.com', 'alice@biz.com', 'bob@biz.com', 'alice@biz.com']);
    } finally { restore(); }
  });

  test('falls back to the NocoDB pointer when the D1 table is missing', async () => {
    const DB = { prepare: () => ({ bind: () => ({ async first() { throw new Error('no such table: lead_rr_counter'); } }) }) };
    const c = client({ enabled: true, modes: ['roundrobin'], rules: {
      'alice@biz.com': { inPool: true }, 'bob@biz.com': { inPool: true },
    } });
    const restore = mockNocodb(c);
    try {
      const a = {}, b = {};
      await engineResolveLeadOwner({ ...env, DB }, c, 1, a, { phone: '1' }, true);
      await engineResolveLeadOwner({ ...env, DB }, c, 1, b, { phone: '2' }, true);
      assert.deepEqual([a.Owner, b.Owner], ['alice@biz.com', 'bob@biz.com']);
    } finally { restore(); }
  });

  test('ignores an owner catch-all and legacy non-email agent names', async () => {
    const restore = mockNocodb({});
    try {
      const a = {};
      await engineResolveLeadOwner(env, client({ enabled: true, modes: [], catchall: 'owner@biz.com' }), 1, a, {}, true);
      assert.equal(a.Owner, undefined);
      const b = {};
      await engineResolveLeadOwner(env, client({}, { agents: 'Rahul\nPriya' }), 1, b, { phone: '1' }, true);
      assert.equal(b.Owner, undefined);
    } finally { restore(); }
  });
});

describe('Ecom product photoshoot folder', () => {
  test('driveFolderId handles folder share-link shapes', () => {
    assert.equal(driveFolderId('https://drive.google.com/drive/folders/1AbC_d-9?usp=sharing'), '1AbC_d-9');
    assert.equal(driveFolderId('https://drive.google.com/drive/u/0/folders/XYZ123'), 'XYZ123');
    assert.equal(driveFolderId('https://drive.google.com/open?id=QQQ'), 'QQQ');
    assert.equal(driveFolderId('https://example.com/folders/abc'), null);
    assert.equal(driveFolderId(''), null);
  });

  test('driveParseFolderImageIds keeps images and skips sub-folders and non-images', () => {
    const entry = (id, href, title) => `<div class="flip-entry" id="entry-${id}" tabindex="0"><div class="flip-entry-info"><a href="${href}"><div class="flip-entry-title">${title}</div></a></div></div>`;
    const html = '<html>' +
      entry('img1', 'https://drive.google.com/file/d/img1/view?usp=drive_web', 'shot-01.JPG') +
      entry('sub1', 'https://drive.google.com/drive/folders/sub1', 'Raw') +
      entry('doc1', 'https://drive.google.com/file/d/doc1/view', 'notes.pdf') +
      entry('img2', 'https://drive.google.com/file/d/img2/view', 'shot-02.png') +
      entry('img3', 'https://drive.google.com/file/d/img3/view', 'untitled') +
      '</html>';
    assert.deepEqual(driveParseFolderImageIds(html), ['img1', 'img2', 'img3']);
    assert.deepEqual(driveParseFolderImageIds(''), []);
  });

  test('ecomPhotoshootMatchProduct matches exact or all-words product names', () => {
    const folder = 'https://drive.google.com/drive/folders/F1';
    const products = [
      { Id: 1, name: 'Sofa Set', photoshoot_folder_url: folder },
      { Id: 2, name: 'Royal Sofa Set', photoshoot_folder_url: folder },
      { Id: 3, name: 'Teak Dining Table', short_label: 'Teak Table', photoshoot_folder_url: folder },
      { Id: 4, name: 'Office Chair' },
    ];
    assert.equal(ecomPhotoshootMatchProduct(products, 'Royal Sofa Set')?.Id, 2);
    assert.equal(ecomPhotoshootMatchProduct(products, 'price of the sofa set?')?.Id, 1);
    assert.equal(ecomPhotoshootMatchProduct(products, 'do you have the dining table in teak')?.Id, 3);
    assert.equal(ecomPhotoshootMatchProduct(products, 'teak table photos')?.Id, 3);
    assert.equal(ecomPhotoshootMatchProduct(products, 'office chair please'), null);
    assert.equal(ecomPhotoshootMatchProduct(products, 'show me sofas'), null);
    assert.equal(ecomPhotoshootMatchProduct(products, 'hi'), null);
  });

  test('driveParseFolderImageIds reads the drive/folders page JS data (image mime only, this folder only)', () => {
    const q = '\\x22';
    const row = (id, parent, name, mime) => `[${q}${id}${q},[${q}${parent}${q}],${q}${name}${q},${q}${mime}${q},0]`;
    const html = `<script>window['_DRIVE_ivd'] = '[[${row('A'.repeat(28), 'FOLDER1', 'a.jpg', 'image/jpeg')},${row('B'.repeat(28), 'FOLDER1', 'b.pdf', 'application/pdf')},${row('C'.repeat(28), 'OTHER', 'c.jpg', 'image/jpeg')},${row('D'.repeat(28), 'FOLDER1', 'd.png', 'image/png')}]]';</script>`;
    assert.deepEqual(driveParseFolderImageIds(html, 'FOLDER1'), ['A'.repeat(28), 'D'.repeat(28)]);
  });

  test('ecomPhotoshootMatchProduct matches a truncated WhatsApp button tap', () => {
    const products = [{ Id: 9, name: 'Premium Leather Recliner Sofa', photoshoot_folder_url: 'https://drive.google.com/drive/folders/F' }];
    assert.equal(ecomPhotoshootMatchProduct(products, 'Premium Leather Rec...')?.Id, 9);
    assert.equal(ecomPhotoshootMatchProduct(products, 'Premium Leather Rec…')?.Id, 9);
    assert.equal(ecomPhotoshootMatchProduct(products, 'Premium Leather Rec'), null);
  });

  test('driveSniffImageType accepts JPEG/PNG bytes and rejects HTML', () => {
    assert.equal(driveSniffImageType(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0])), 'image/jpeg');
    assert.equal(driveSniffImageType(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])), 'image/png');
    assert.equal(driveSniffImageType(new TextEncoder().encode('<!DOCTYPE html>')), null);
  });

  test('named product sends 5 random folder images to Chatwoot as inline JPEG attachments', async () => {
    const folderId = 'FOLDERxyz';
    const fileIds = Array.from({ length: 8 }, (_, i) => `file${i}`);
    const html = fileIds.map(id => `<div class="flip-entry" id="entry-${id}"><a href="https://drive.google.com/file/d/${id}/view"><div class="flip-entry-title">${id}.jpg</div></a></div>`).join('')
      + '<div class="flip-entry" id="entry-sub"><a href="https://drive.google.com/drive/folders/sub"><div class="flip-entry-title">RAW</div></a></div>';
    const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4]);
    const products = [{ Id: 1, name: 'Royal Sofa Set', photoshoot_folder_url: `https://drive.google.com/drive/folders/${folderId}?usp=sharing` }];
    const kvStore = new Map([['ecom_products:7', JSON.stringify(products)]]);
    const env = { MATRI_CACHE: { get: async k => kvStore.get(k) ?? null, put: async (k, v) => kvStore.set(k, v), delete: async k => kvStore.delete(k) } };
    const c = { industry: 'ecommerce', chatwoot_base: 'https://cw.test', chatwoot_account_id: 3, chatwoot_token: 't' };
    const posts = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      url = String(url);
      if (url.startsWith('https://drive.google.com/embeddedfolderview')) return new Response(html, { status: 200 });
      if (url.startsWith('https://drive.google.com/thumbnail')) return new Response(jpeg, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      if (url.startsWith('https://cw.test/')) { posts.push({ url, body: init.body }); return new Response('{}', { status: 200 }); }
      return new Response('nope', { status: 404 });
    };
    try {
      await engineMaybeSendProductPhotoshoot(env, c, 7, 55, 'Is the royal sofa set available?');
      assert.equal(posts.length, 5);
      const seen = new Set();
      for (const p of posts) {
        assert.equal(p.url, 'https://cw.test/api/v1/accounts/3/conversations/55/messages');
        const file = p.body.get('attachments[]');
        assert.equal(file.type, 'image/jpeg');
        assert.match(file.name, /\.jpg$/);
        assert.equal(p.body.get('message_type'), 'outgoing');
        seen.add(file.name);
      }
      assert.equal(seen.size, 5);
      assert.ok(kvStore.has(`drive_folder_images:${folderId}`));
      assert.deepEqual(JSON.parse(kvStore.get(`drive_folder_images:${folderId}`)), fileIds);

      posts.length = 0;
      await engineMaybeSendProductPhotoshoot(env, c, 7, 55, 'what are your shop timings?');
      assert.equal(posts.length, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('engineIsPersonalContact — personal chats / staff are not leads', () => {
  test('a "Personal" or "Staff" tag marks the contact, in any case and position', () => {
    assert.equal(engineIsPersonalContact({ Tags: 'Personal' }), true);
    assert.equal(engineIsPersonalContact({ Tags: 'Hot, staff' }), true);
    assert.equal(engineIsPersonalContact({ Tags: ' STAFF ,Callback' }), true);
  });
  test('ordinary tags, a similar word, or no lead at all do not', () => {
    assert.equal(engineIsPersonalContact({ Tags: 'Hot, Callback' }), false);
    assert.equal(engineIsPersonalContact({ Tags: 'Personal loan' }), false);
    assert.equal(engineIsPersonalContact({ Tags: '' }), false);
    assert.equal(engineIsPersonalContact(null), false);
  });
});
