// Tests only: import this first in a test file whose cases have real dates typed in ("27 Dec 2026").
// The clock starts at 10 Dec 2026 and keeps running, so those dates never slip into the past.
const RealDate=Date, shift=RealDate.UTC(2026,11,10,8)-RealDate.now();
globalThis.Date=class Date extends RealDate{
  constructor(...a){ if(a.length) super(...a); else super(RealDate.now()+shift); }
  static now(){ return RealDate.now()+shift; }
};
