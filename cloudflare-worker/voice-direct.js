// ── Voice notes: listen → understand → answer directly (travel agencies) ────────────────────────
// A customer who sends a voice note is answered on what they actually said. The bot never pushes
// them into the welcome / qualification sequence first ("Which package?", "Which month?", "How many
// people?", "Where are you starting from?"):
//   • a voice note that asks a price / package / visa / fare question is not handed to the fare
//     collector (travel-bot.js tr_fare_collect) as a new session — the AI answers the question.
//     A voice note that answers a question the collector already asked still fills that detail.
//   • the AI gets VOICE_DIRECT_RULE for the turn: answer the exact question, no welcome questions,
//     nothing already given asked again, at most one next question and only when needed.
//   • a voice note that could not be transcribed already reaches the AI as a "(SYSTEM NOTE …" text
//     asking the customer to resend it or type the question (engineResolveUserText); no rule here.
// Pure functions only; worker.js sets state.voiceDirect and reads these.

const SYSTEM_NOTE=/^\(SYSTEM NOTE/i;

// True when this turn is a voice note whose words were heard (a transcript, not the failure note).
export function vdIsHeardVoice(mediaType, userText){
  return mediaType==='voice' && !!String(userText||'').trim() && !SYSTEM_NOTE.test(String(userText||'').trim());
}

export const VOICE_DIRECT_RULE=`VOICE MESSAGE (the customer's last message was a voice note; you are reading its transcript, which may have small transcription errors):
- Answer exactly what the customer asked in the voice note. Price → give the price. Dates → give the available dates. Inclusions → list the inclusions. Any other question → answer it directly from the information you have.
- Do NOT start with the welcome or qualification questions (which package, which month, how many people, where they are starting from) before answering. Never open with a generic "How can I help you?".
- Do NOT ask for anything the customer has already said in this voice note or earlier in the chat.
- After the answer, ask at most ONE short next question, and only if it is really needed to move forward (for example the price depends on the number of travellers they have not mentioned).
- If the transcript is unclear, garbled or makes no sense, do not guess: politely ask them to send the voice message again or type their question.`;

// The prompt block for this turn, or '' when it does not apply.
export function vdPromptBlock(state, {travel=false, receptionist=false}={}){
  if(!travel || receptionist || !state?.voiceDirect) return '';
  return '\n\n'+VOICE_DIRECT_RULE;
}

// The fare collector may start a NEW session from this message? A heard voice note never starts
// one (the AI answers it instead); an open session keeps collecting from voice answers.
export function vdMayStartCollector(mediaType, userText){
  return !vdIsHeardVoice(mediaType, userText);
}
