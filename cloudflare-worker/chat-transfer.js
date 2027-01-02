/* ── ↪ Transfer a conversation to another WhatsApp number (Inbox → customer panel → Transfer) ──
   A person moves a customer's chat to a teammate's (or any) WhatsApp number:
     1. that number gets a WhatsApp alert from the main number: who the customer is, their number
        with a wa.me link, the trip, the status and the agent's note — as a normal message (works
        when that number wrote to the main number in the last 24 hours), or the approved Destination
        Staff Routing alert template when one is set;
     2. the customer's message (their new contact, with a wa.me link) goes into the reply box — the
        agent checks it and presses Send, like every quick reply;
     3. optionally the lead is assigned to that teammate and the bot stops for this customer.
   Pure text builders here (unit-tested); worker.js /chat/transfer does the sends.            ── */

const str=v=>String(v??'').trim();
export const ctDigits=v=>{ let d=String(v||'').replace(/\D/g,''); if(d.startsWith('00')) d=d.slice(2); return d; };
export const ctValidNumber=v=>{ const d=ctDigits(v); return d.length>=8&&d.length<=15; };
const first=n=>{ const s=str(n); return /\p{L}/u.test(s)?s.split(/\s+/)[0]:''; };
export const ctWaLink=(phone,text='')=>{ const d=ctDigits(phone); return d?`https://wa.me/${d}${text?`?text=${encodeURIComponent(text)}`:''}`:''; };

// The alert to the number the chat moves to.
export function ctAlertText({customerName='', customerPhone='', destination='', status='', note='', by='', business='', toName=''}={}){
  const d=ctDigits(customerPhone);
  const hello=`Hi ${first(customerName)||'there'}, this is ${str(toName)||'your travel expert'}${business?` from ${business}`:''}${destination?` about your ${destination} enquiry`:''}.`;
  return `↪ A customer chat has been transferred to you${by?` by ${by}`:''}.\n\n`+[
    `👤 ${str(customerName)||'Customer'}${d?` (+${d})`:''}`,
    destination?`🧳 ${destination}`:'', status?`📌 ${status}`:'', note?`📝 ${str(note).slice(0,600)}`:'',
    d?`\nMessage them on WhatsApp 👉 ${ctWaLink(d,hello)}`:''].filter(Boolean).join('\n');
}

// The customer's message: who will look after them now and how to reach that number.
export function ctCustomerText({customerName='', toName='', toPhone='', destination='', business=''}={}){
  const d=ctDigits(toPhone), nm=str(toName), f=first(customerName);
  const hello=`Hi${nm?' '+nm:''}, I was chatting with ${business||'your team'}${destination?` about ${destination}`:''}.`;
  return `Hi${f?` ${f}`:''} 😊\n\n`+[`${nm?`*${nm}*`:'Our colleague'} from our team will take care of your${destination?` *${destination}*`:''} enquiry from here${d?` on WhatsApp *+${d}*`:''}.`,
    d?`You can message them directly 👉 ${ctWaLink(d,hello)}`:''].filter(Boolean).join('\n');
}
