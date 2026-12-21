/* 🏔️ KMC skin → 📖 Message Library: the stage-wise bilingual WhatsApp drips from
   "KMC Leadvyne CRM — Sales & Travel Automation Manual" v1.3 (20 December 2026), section 4.
   Generated from the manual; the Malayalam is as written there (the manual has no spaces between
   Malayalam words — have it checked before submitting templates to Meta). Used by kmc.js. */
window.KMC_LIBRARY=[
 {
  "sec": "4.1",
  "stage": "new",
  "title": "New Enquiry",
  "purpose": "Acknowledge the enquiry and follow up with customers who have not replied to the initial message.",
  "timing": "After 1 hour, 8 hours, 25 hours, 3 days and 6 days. If there is still no reply after the fifth message, move the lead to Lost – No Response.",
  "rule": "Stop this sequence immediately if the customer replies, asks for a call, opts out, or the lead moves to another stage. After the fifth message, wait for the configured reply-check period; if there is still no reply, move the lead to Lost – No Response.",
  "drips": [
   {
    "when": "After 1 hour",
    "en": "Hello! 😊 Thank you for your enquiry with Kerala Mountaineering Club. Are you still exploring travel options? We’re happy to help.",
    "ml": "നമസ്കാരം! 😊കേരളമൗണ്ടനീയറിംഗ്ക്ലബ്ബുമായിബന്ധപ്പെട്ടതിന്നന്ദി. ഇപ്പോഴുംയാത്രാഓപ്ഷനുകൾഅന്വേഷിക്കുന്നുണ്ടോ? കൂടുതൽവിവരങ്ങൾഅറിയാൻഞങ്ങൾസഹായിക്കാം."
   },
   {
    "when": "After 8 hours",
    "en": "We’d love to help you find a trip that matches your preferences. Feel free to reply here whenever convenient. ❤️",
    "ml": "നിങ്ങളുടെതാൽപര്യങ്ങൾക്ക്അനുയോജ്യമായയാത്രകണ്ടെത്താൻഞങ്ങൾസഹായിക്കാം. സൗകര്യമുള്ളപ്പോൾഇവിടെമറുപടിനൽകൂ. ❤️"
   },
   {
    "when": "After 25 hours",
    "en": "Planning a trip can be easier with the right information. Let us know your preferred destination or travel month, and our team will guide you.",
    "ml": "ശരിയായവിവരങ്ങൾലഭിച്ചാൽയാത്രപ്ലാൻചെയ്യുന്നത്എളുപ്പമാകും. നിങ്ങളുടെഇഷ്ടപ്പെട്ടസ്ഥലമോയാത്രാമാസമോഅറിയിക്കൂ. അനുയോജ്യമായപാക്കേജുകൾനിർദേശിക്കാം."
   },
   {
    "when": "After 3 days",
    "en": "Just reaching out once again regarding your travel enquiry. If you’re still planning a trip, we’d be happy to share suitable packages and details.",
    "ml": "നിങ്ങളുടെയാത്രാഅന്വേഷണവുമായിബന്ധപ്പെട്ട്വീണ്ടുംബന്ധപ്പെടുകയാണ്. ഇപ്പോഴുംയാത്രപ്ലാൻചെയ്യുന്നുണ്ടെങ്കിൽഅനുയോജ്യമായപാക്കേജുകളുംവിവരങ്ങളുംപങ്കുവെക്കാം."
   },
   {
    "when": "After 6 days",
    "en": "We haven’t heard back from you, so we’ll close this enquiry for now. Whenever you’re ready to plan your next trip, KMC will be happy to assist you. ❤️",
    "ml": "നിങ്ങളിൽനിന്ന്മറുപടിലഭിക്കാത്തതിനാൽതൽക്കാലംഈഅന്വേഷണംഅവസാനിപ്പിക്കുകയാണ്. ഭാവിയിൽയാത്രപ്ലാൻചെയ്യുമ്പോൾ KMC-യെബന്ധപ്പെടാം. ❤️"
   }
  ]
 },
 {
  "sec": "4.2",
  "stage": "not_reachable",
  "title": "Not Reachable",
  "purpose": "Reconnect after an unsuccessful call.",
  "timing": "Immediately; Day 1; Day 3; Day 5.",
  "drips": [
   {
    "when": "Immediately",
    "en": "Hello! We tried calling you regarding your travel enquiry but couldn’t reach you. Please let us know a convenient time to call. 😊",
    "ml": "നമസ്കാരം! നിങ്ങളുടെയാത്രാഅന്വേഷണവുമായിബന്ധപ്പെട്ട്വിളിച്ചിരുന്നെങ്കിലുംബന്ധപ്പെടാൻകഴിഞ്ഞില്ല. വിളിക്കാൻസൗകര്യപ്രദമായസമയംഅറിയിക്കാമോ? 😊"
   },
   {
    "when": "Day 1",
    "en": "Would you prefer to discuss your travel enquiry over WhatsApp or through a phone call?",
    "ml": "യാത്രാവിവരങ്ങൾ WhatsApp വഴിയാണോ, അതോഫോൺകോളിലൂടെയാണോഅറിയാൻതാൽപര്യം?"
   },
   {
    "when": "Day 3",
    "en": "If you’re still planning the trip, simply reply here and our team will assist you with the next steps.",
    "ml": "യാത്രാപ്ലാൻതുടരുന്നുണ്ടെങ്കിൽഇവിടെമറുപടിഅയക്കൂ. തുടർനടപടികളിൽഞങ്ങളുടെടീംസഹായിക്കും."
   },
   {
    "when": "Day 5",
    "en": "We’ll pause our follow-up for now. Whenever you’re ready to plan your trip, feel free to contact KMC. Thank you! ❤️",
    "ml": "തൽക്കാലംഞങ്ങളുടെഫോളോ-അപ്പ്അവസാനിപ്പിക്കുന്നു. യാത്രപ്ലാൻചെയ്യുമ്പോൾഎപ്പോൾവേണമെങ്കിലും KMC-യെബന്ധപ്പെടാം. നന്ദി! ❤️"
   }
  ]
 },
 {
  "sec": "4.3",
  "stage": "c_qualified",
  "title": "Qualified",
  "purpose": "Requirements are understood; guide the customer towards a suitable itinerary/quotation.",
  "timing": "After qualification; Day 1; Day 3.",
  "drips": [
   {
    "when": "After qualification",
    "en": "Thank you for sharing your travel requirements. Our team will use these details to identify suitable travel options for you. 😊",
    "ml": "നിങ്ങളുടെയാത്രാആവശ്യങ്ങൾപങ്കുവെച്ചതിന്നന്ദി. ഈവിവരങ്ങൾഅടിസ്ഥാനമാക്കിഅനുയോജ്യമായയാത്രാഓപ്ഷനുകൾഞങ്ങളുടെടീംപരിശോധിക്കും. 😊"
   },
   {
    "when": "Day 1, if details not sent",
    "en": "Would you like us to share the itinerary and package details that match your preferences?",
    "ml": "നിങ്ങളുടെതാൽപര്യങ്ങൾക്ക്അനുയോജ്യമായഇറ്റിനറിയുംപാക്കേജ്വിവരങ്ങളുംഅയച്ചുതരട്ടേ?"
   },
   {
    "when": "Day 3",
    "en": "Before we finalise the suggestion, is there any special requirement we should consider, such as room sharing, travel class or starting point?",
    "ml": "അനുയോജ്യമായപാക്കേജ്നിർദേശിക്കുന്നതിന്മുമ്പ്റൂംഷെയറിങ്, യാത്രാക്ലാസ്, പുറപ്പെടുന്നസ്ഥലംതുടങ്ങിയപ്രത്യേകആവശ്യങ്ങളുണ്ടോ?"
   }
  ]
 },
 {
  "sec": "4.4",
  "stage": "follow_up_pending",
  "title": "Follow-up Pending",
  "purpose": "Reconnect at the time the customer requested.",
  "timing": "On agreed callback date/time; +1 day; +3 days.",
  "drips": [
   {
    "when": "Agreed date/time",
    "en": "Hello! 😊 As discussed, we’re getting back to you regarding your travel plan. Is this a convenient time to continue?",
    "ml": "നമസ്കാരം! 😊നമ്മൾസംസാരിച്ചതുപോലെനിങ്ങളുടെയാത്രാപ്ലാനുമായിബന്ധപ്പെട്ട്വീണ്ടുംബന്ധപ്പെടുകയാണ്. ഇപ്പോൾസംസാരിക്കാൻസൗകര്യമുണ്ടോ?"
   },
   {
    "when": "+1 day if no reply",
    "en": "Have you had a chance to review your travel plans? Let us know if you need any additional information.",
    "ml": "നിങ്ങളുടെയാത്രാപ്ലാൻപരിശോധിക്കാൻസമയംലഭിച്ചോ? കൂടുതൽവിവരങ്ങൾആവശ്യമുണ്ടെങ്കിൽഅറിയിക്കൂ."
   },
   {
    "when": "+3 days",
    "en": "Would you like us to keep this enquiry active, or would you prefer to contact us when you’re ready?",
    "ml": "ഈഅന്വേഷണംഞങ്ങൾതുടരണോ, അതോനിങ്ങൾതയ്യാറാകുമ്പോൾഞങ്ങളെബന്ധപ്പെടുന്നതാണോസൗകര്യം?"
   }
  ]
 },
 {
  "sec": "4.5",
  "stage": "quote_sent",
  "title": "Quotation Sent / Decision Pending",
  "purpose": "Use this stage immediately after sending the customer the quotation, itinerary, package price and relevant inclusions/exclusions. Record the quotation sent date, package/departure, quoted amount and validity/availability if applicable.",
  "timing": "2 hours after sending (delivery/receipt check); Day 1; Day 3; Day 5; Day 7. These are conditional follow-ups, not a requirement to send every message. Stop as soon as the customer replies.",
  "entry": "The customer’s requirements are understood and a specific quotation/package proposal has been shared. If only basic requirements are collected and no quotation is sent yet, keep the lead in Qualified.",
  "rule": "Stop all quotation follow-ups immediately on any customer reply, human takeover, booking/advance payment, decline, opt-out or stage change. Re-check actual departure availability and price before mentioning validity, limited seats or urgency. Never send a payment request before the customer agrees to book.",
  "after": "After Day 7: If there is still no reply, move to Lost – No Response (or the Lost reason “No Response”) after checking that no reply or callback request was received. Do not move a customer who has asked for a later follow-up; keep them in Follow-up Pending with the agreed date/time. If the customer says they are interested and ready to book → Booking – Payment Pending. If they ask for changes or a revised quote → keep in Quotation Sent / Decision Pending and send the revised quotation; restart only the relevant follow-up schedule. If they decline → Lost with the correct reason. If they ask to be contacted later → Follow-up Pending.",
  "drips": [
   {
    "when": "After 2 hours (confirm quotation received)",
    "en": "Hello! 😊 Just checking whether you received the quotation and itinerary we shared. Please let us know if the file or details are not opening properly.",
    "ml": "നമസ്കാരം! 😊ഞങ്ങൾഅയച്ചക്വട്ടേഷനുംഇറ്റിനറിയുംലഭിച്ചോഎന്ന്ഉറപ്പാക്കാനാണ്. ഫയൽഅല്ലെങ്കിൽവിവരങ്ങൾതുറക്കാൻബുദ്ധിമുട്ടുണ്ടെങ്കിൽഅറിയിക്കൂ."
   },
   {
    "when": "Day 1 (questions / clarification)",
    "en": "Have you had a chance to review the quotation? If you have any questions about the package price, itinerary, inclusions or travel arrangements, we’ll be happy to clarify.",
    "ml": "ക്വട്ടേഷൻപരിശോധിക്കാൻസമയംലഭിച്ചോ? പാക്കേജ്നിരക്ക്, ഇറ്റിനറി, ഉൾപ്പെടുത്തിയിരിക്കുന്നസൗകര്യങ്ങൾ, യാത്രാക്രമീകരണങ്ങൾഎന്നിവയിൽസംശയങ്ങളുണ്ടെങ്കിൽചോദിക്കാം. ഞങ്ങൾവിശദീകരിക്കാം."
   },
   {
    "when": "Day 3 (decision support)",
    "en": "We’re following up on the travel proposal shared with you. Would you like any changes to the travel dates, room sharing or transport options before deciding?",
    "ml": "ഞങ്ങൾഅയച്ചയാത്രാനിർദേശവുമായിബന്ധപ്പെട്ട്വീണ്ടുംബന്ധപ്പെടുകയാണ്. തീരുമാനംഎടുക്കുന്നതിന്മുമ്പ്യാത്രാതീയതി, റൂംഷെയറിങ്, വാഹനസൗകര്യംഎന്നിവയിൽമാറ്റംആവശ്യമുണ്ടോ?"
   },
   {
    "when": "Day 5 (booking guidance, only if still interested)",
    "en": "If the package suits your plan and you wish to proceed, we can guide you through the booking and advance-payment process. Please let us know if you’d like to go ahead.",
    "ml": "പാക്കേജ്നിങ്ങളുടെപ്ലാനിന്അനുയോജ്യമാണെന്നുംബുക്ക്ചെയ്യാൻതാൽപര്യമുണ്ടെന്നുംആണെങ്കിൽബുക്കിങ്, അഡ്വാൻസ്പേയ്‌മെന്റ്നടപടികൾഞങ്ങൾവിശദീകരിക്കാം. മുന്നോട്ട്പോകാൻതാൽപര്യമുണ്ടോഎന്ന്അറിയിക്കൂ."
   },
   {
    "when": "Day 7 (close this active follow-up politely)",
    "en": "We’ll pause the follow-up on this quotation for now. If you decide to proceed or need an updated quotation later, just reply here and our team will assist you. ❤️",
    "ml": "ഈക്വട്ടേഷനുമായിബന്ധപ്പെട്ടഫോളോ-അപ്പ്തൽക്കാലംഅവസാനിപ്പിക്കുകയാണ്. മുന്നോട്ട്പോകാൻതീരുമാനിക്കുമ്പോഴോപുതുക്കിയക്വട്ടേഷൻആവശ്യമാകുമ്പോഴോഇവിടെമറുപടിനൽകൂ. ഞങ്ങളുടെടീംസഹായിക്കും. ❤️"
   }
  ]
 },
 {
  "sec": "4.6",
  "stage": "payment_pending",
  "title": "Booking – Payment Pending",
  "purpose": "Customer has agreed to book; advance has not yet been received.",
  "timing": "Immediately; Day 1; Day 2 only if availability is still accurate.",
  "drips": [
   {
    "when": "Immediately",
    "en": "Thank you for choosing KMC! 😊 We’re ready to proceed with your booking. Please complete the advance payment to confirm your seats.",
    "ml": "KMC തിരഞ്ഞെടുക്കുന്നതിന്നന്ദി! 😊നിങ്ങളുടെബുക്കിങ്നടപടികൾആരംഭിക്കാൻഞങ്ങൾതയ്യാറാണ്. സീറ്റുകൾഉറപ്പാക്കാൻഅഡ്വാൻസ്പേയ്‌മെന്റ്പൂർത്തിയാക്കുക."
   },
   {
    "when": "Day 1",
    "en": "Your booking is awaiting advance payment. Please let us know if you need the payment details again or assistance with the process.",
    "ml": "നിങ്ങളുടെബുക്കിങ്അഡ്വാൻസ്പേയ്‌മെന്റ്ലഭിക്കുന്നതിനായികാത്തിരിക്കുകയാണ്. പേയ്‌മെന്റ്വിവരങ്ങൾവീണ്ടുംആവശ്യമുണ്ടെങ്കിൽഅറിയിക്കൂ."
   },
   {
    "when": "Day 2, if seat availability is confirmed",
    "en": "A quick reminder about your booking: the seat can be confirmed once the advance payment is received. Please contact us if you need any help.",
    "ml": "നിങ്ങളുടെബുക്കിങ്ങിനെക്കുറിച്ചുള്ളഒരുഓർമ്മപ്പെടുത്തൽ: അഡ്വാൻസ്പേയ്‌മെന്റ്ലഭിച്ചാലാണ്സീറ്റ്ഉറപ്പാക്കാൻകഴിയുക. സഹായംആവശ്യമെങ്കിൽബന്ധപ്പെടൂ."
   }
  ]
 },
 {
  "sec": "4.7",
  "stage": "booking_closed",
  "title": "Booking Closed",
  "purpose": "Advance received; booking is confirmed. Stop sales drips.",
  "timing": "Immediately; optional welcome message on Day 1.",
  "drips": [
   {
    "when": "Immediately after payment",
    "en": "Congratulations! 🎉 Your booking with Kerala Mountaineering Club is confirmed. We have successfully received your advance payment. Our team will share the remaining travel details and updates. Thank you for choosing KMC! ❤️",
    "ml": "അഭിനന്ദനങ്ങൾ! 🎉കേരളമൗണ്ടനീയറിംഗ്ക്ലബ്ബുമായുള്ളനിങ്ങളുടെബുക്കിങ്സ്ഥിരീകരിച്ചു. അഡ്വാൻസ്പേയ്‌മെന്റ്വിജയകരമായിലഭിച്ചിട്ടുണ്ട്. തുടർന്നുള്ളയാത്രാവിവരങ്ങളുംഅപ്‌ഡേറ്റുകളുംഞങ്ങളുടെടീംഅറിയിക്കുന്നതാണ്. KMC തിരഞ്ഞെടുക്കുന്നതിന്നന്ദി! ❤️"
   },
   {
    "when": "Day 1",
    "en": "Welcome to the KMC travel family! 😊 We look forward to making this a memorable journey for you.",
    "ml": "KMC യാത്രാകുടുംബത്തിലേക്ക്ഹൃദയംനിറഞ്ഞസ്വാഗതം! 😊ഈയാത്രനിങ്ങൾക്ക്മനോഹരമായൊരുഅനുഭവമാക്കാൻഞങ്ങൾകാത്തിരിക്കുന്നു."
   }
  ]
 },
 {
  "sec": "4.9",
  "stage": "c_balance_pending",
  "title": "Balance Payment Pending",
  "purpose": "A balance amount is outstanding against an agreed due date.",
  "timing": "Before due date; on due date; after due date only if unpaid.",
  "drips": [
   {
    "when": "Before due date",
    "en": "Your remaining trip balance is due on the agreed date. Please plan your payment accordingly. Contact our team if you need the payment details.",
    "ml": "നിങ്ങളുടെയാത്രയുടെബാക്കിതുകനിശ്ചയിച്ചതീയതിയിൽഅടയ്ക്കേണ്ടതാണ്. അതനുസരിച്ച്പേയ്‌മെന്റ്ക്രമീകരിക്കുമല്ലോ. പേയ്‌മെന്റ്വിവരങ്ങൾആവശ്യമെങ്കിൽബന്ധപ്പെടൂ."
   },
   {
    "when": "On due date",
    "en": "This is a reminder that your remaining trip payment is due today. Please share the payment confirmation once completed.",
    "ml": "നിങ്ങളുടെയാത്രയുടെബാക്കിപേയ്‌മെന്റ്ഇന്ന്അടയ്ക്കേണ്ടതാണ്. പേയ്‌മെന്റ്പൂർത്തിയാക്കിയശേഷംസ്ഥിരീകരണംഅയക്കുക."
   },
   {
    "when": "After due date, if unpaid",
    "en": "Our records show that the remaining payment is still pending. Please contact our team if you need clarification or assistance.",
    "ml": "ഞങ്ങളുടെരേഖകൾപ്രകാരംബാക്കിപേയ്‌മെന്റ്ഇനിയുംലഭിച്ചിട്ടില്ല. വിശദീകരണമോസഹായമോആവശ്യമുണ്ടെങ്കിൽഞങ്ങളുടെടീമിനെബന്ധപ്പെടൂ."
   }
  ]
 },
 {
  "sec": "4.14",
  "stage": "c_repeat_referral",
  "title": "Repeat / Referral",
  "purpose": "Reconnect with past customers only when a relevant new trip or referral opportunity exists.",
  "timing": "Only when a relevant package launches; one referral request if appropriate.",
  "drips": [
   {
    "when": "Relevant new package",
    "en": "Hello! 😊 KMC has a new travel experience coming up. Since you’ve travelled with us before, we wanted to share the details with you. Would you like to know more?",
    "ml": "നമസ്കാരം! 😊 KMC-യിൽപുതിയൊരുയാത്രാഅനുഭവംഒരുങ്ങുകയാണ്. മുമ്പ്ഞങ്ങളോടൊപ്പംയാത്രചെയ്തതിനാൽവിവരങ്ങൾനിങ്ങളുമായിപങ്കുവെക്കുകയാണ്. കൂടുതൽഅറിയാൻതാൽപര്യമുണ്ടോ?"
   },
   {
    "when": "Referral request",
    "en": "Have friends or family who love travelling? Feel free to recommend KMC to them. We’d be happy to help them plan a trip too. ❤️",
    "ml": "യാത്രഇഷ്ടപ്പെടുന്നസുഹൃത്തുക്കളോകുടുംബാംഗങ്ങളോഉണ്ടോ? അവർക്കും KMC പരിചയപ്പെടുത്താം. അവരുടെയാത്രപ്ലാൻചെയ്യാനുംഞങ്ങൾസന്തോഷത്തോടെസഹായിക്കും. ❤️"
   }
  ]
 },
 {
  "sec": "4.15",
  "stage": "lost",
  "title": "Lost",
  "purpose": "Close the sales journey respectfully and avoid repeated pressure.",
  "timing": "Send the closure message when marked Lost. Do not add a separate automatic 30-day Lost drip; use the dedicated Marketing Re-engagement Campaign in Section 4.16 only when its eligibility, consent and frequency checks pass.",
  "after": "Re-engagement after 30 days – handled only through Section 4.16 Do not send a generic “just checking” message from the Lost stage. If a relevant new package/departure is available and marketing permission is valid, use the approved segmented campaign template in Section 4.16. പൊതുവായ “യാത്രപ്ലാൻചെയ്യുന്നുണ്ടോ?” എന്നസന്ദേശം Lost stage-ൽനിന്ന്ഓട്ടോമാറ്റിക്കായിഅയക്കരുത്. പ്രസക്തമായപുതിയപാക്കേജ്/ഡേറ്റ്ലഭിക്കുകയും marketing അനുമതിഉണ്ടായിരിക്കുകയുംചെയ്താൽ Section 4.16-ലെഅംഗീകൃത campaign template മാത്രംഉപയോഗിക്കുക.",
  "drips": [
   {
    "when": "When marked Lost",
    "en": "Thank you for considering Kerala Mountaineering Club. We understand you may not be proceeding with this trip. We hope to welcome you on another journey in the future. ❤️",
    "ml": "കേരളമൗണ്ടനീയറിംഗ്ക്ലബ്ബിനെപരിഗണിച്ചതിന്നന്ദി. ഈയാത്രയുമായിമുന്നോട്ട്പോകുന്നില്ലെന്ന്മനസ്സിലാക്കുന്നു. മറ്റൊരുയാത്രയിൽനിങ്ങളെസ്വാഗതംചെയ്യാൻകഴിയുമെന്ന്പ്രതീക്ഷിക്കുന്നു. ❤️"
   }
  ]
 },
 {
  "sec": "4.16",
  "stage": "",
  "title": "Marketing Re-engagement Campaign",
  "purpose": "Reconnect with eligible leads who did not proceed, and past customers, when KMC has a genuinely relevant new package, departure date or seasonal offer. This is a separate marketing campaign—not an extension of the New Enquiry no-reply drip. Who should receive the campaign -   Eligible: Leads in Lost – No Response or other Lost reasons where the customer has not opted out, has a valid WhatsApp number and has permission/consent to receive marketing messages. Past customers may be handled through the Repeat / Referral segment. -   Do not include: Active leads in New Enquiry, Qualified, Follow-up Pending, Quotation Sent / Decision Pending or any booking/operations stage; customers who have opted out; customers with unresolved complaints; invalid numbers; or customers who have already booked the same departure. -   Segment by destination interest, preferred travel month, starting location and language wherever those fields are available. Send only packages that match the customer’s likely interest; do not send the same generic offer to the entire database. Recommended timing and frequency -   For a New Enquiry that completed all five no-reply drips: move it to Lost – No Response after the final reply-check. Wait 10 days from the final follow-up before the first re-engagement campaign. -   After that, send another marketing message only when there is a relevant new package, confirmed departure date, seasonal launch or meaningful offer. Do not create an automatic weekly or monthly “just checking” message. -   Frequency cap: as a conservative KMC starting rule, send no more than one marketing re-engagement message to the same contact in any 10-day period. Check the last marketing-send date before enrolling the contact. -   If the customer replies, stop the campaign and return the lead to the appropriate active pipeline stage. If the customer asks not to receive messages, record the opt-out and suppress them from all future marketing campaigns. WhatsApp and CRM compliance rules -   Use an approved WhatsApp Marketing template for business-initiated marketing messages when required. Confirm the current rules and template approval with the WhatsApp API provider; do not assume the earlier enquiry alone permits unlimited future marketing. -   Keep a clear opt-out method in the campaign/template where required by the provider and applicable WhatsApp rules. Honour STOP / unsubscribe requests immediately and maintain a suppression list. -   Create CRM fields: Marketing Consent / Opt-in Status; Last Marketing Message Date; Marketing Suppression / Opt-out; Preferred Destination; Preferred Travel Month; Preferred Language. -   Before every send, re-check current pipeline stage, consent, opt-out status, last marketing-send date, booking status and the accuracy of the package/date/price. Use a small test segment before a full campaign. Automation setup: Create a separate campaign audience/automation for Lost – No Response. Entry condition: Lost – No Response AND no reply to the five-step sequence AND valid marketing permission. Wait 30 days from the last no-reply follow-up, then re-check all exclusions and send one relevant approved marketing template. If no relevant package is available, do not send. After a send, update Last Marketing Message Date and exit the automation. A later campaign requires a new relevant package and the 30-day frequency check.",
  "timing": "",
  "drips": []
 }
];
