/* ── 🛏️ KMC: room sharing ── Double, Triple or Quad, chosen on the quotation (kmc-docs.js keeps it with the
   quotation), on the booking, or when the payment is recorded, and printed on the quotation and the receipt.
   It belongs to the passenger, one row in kmc_pax_rooms (none = not chosen), so every receipt of theirs shows it.
   In a request, `room` left out = no change; '' = not chosen. */
export const KMC_ROOMS={double:'Double Sharing', triple:'Triple Sharing', quad:'Quad Sharing (4 persons)'};
export const KMC_ROOM_DDL=[`CREATE TABLE IF NOT EXISTS kmc_pax_rooms (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, room TEXT NOT NULL)`];
export const kmcRoomLabel=v=>KMC_ROOMS[v]||'';
export function kmcRoom(v){
  if(v==null) return undefined;
  const k=String(v).trim(); if(k&&!Object.hasOwn(KMC_ROOMS,k)) throw Object.assign(new Error('Choose Double, Triple or Quad sharing.'),{status:400});
  return k;
}
// The statements that give these passengers this room; none when nothing was sent.
export const kmcRoomSet=(env,cid,ids,room)=>room===undefined?[]:ids.map(id=>room
  ?env.DB.prepare(`INSERT INTO kmc_pax_rooms (passenger_id, client_id, room) VALUES (?,?,?) ON CONFLICT(passenger_id) DO UPDATE SET room=excluded.room`).bind(id,cid,room)
  :env.DB.prepare(`DELETE FROM kmc_pax_rooms WHERE passenger_id=? AND client_id=?`).bind(id,cid));
// The same for a whole group: everyone in it who is still travelling (`fill`: only those without one).
export const kmcRoomSetGroup=(env,cid,group_no,room,fill)=>{
  const who=`SELECT m.passenger_id FROM kmc_group_members m JOIN kmc_groups g ON g.id=m.group_id JOIN kmc_passengers p ON p.id=m.passenger_id WHERE g.client_id=? AND g.group_no=? AND p.status='active'`;
  return room===undefined?[]:[room
    ?env.DB.prepare(`INSERT INTO kmc_pax_rooms (passenger_id, client_id, room) SELECT passenger_id, ?, ? FROM (${who}) WHERE true ON CONFLICT(passenger_id) ${fill?'DO NOTHING':'DO UPDATE SET room=excluded.room'}`).bind(cid,room,cid,group_no)
    :env.DB.prepare(`DELETE FROM kmc_pax_rooms WHERE client_id=? AND passenger_id IN (${who})`).bind(cid,cid,group_no)];
};
// What a receipt says: one choice by its full name, a group that shares differently as "Double Sharing x 4, …".
export function kmcRoomText(pax){
  const n=Object.keys(KMC_ROOMS).map(k=>[k,pax.filter(p=>p.room===k).length]).filter(x=>x[1]);
  if(n.length===1&&n[0][1]===pax.length) return KMC_ROOMS[n[0][0]];
  return n.map(([k,c])=>`${KMC_ROOMS[k].replace(/ \(.*/,'')} x ${c}`).join(', ');
}
