// Constants shared by accounting-core.js and umrah-accounting.js (no imports, so either can load first).
// Travel accounts, added to a client's chart only when the link is switched on.
export const UMRAH_COA=[
  ['1260','Prepaid Trip Costs','asset','current','TRAVEL_PREPAID'],
  ['2520','Customer Deposits — Trips','liability','current','TRAVEL_DEPOSITS'],
  ['4300','Tour Package Revenue','income','operating','TOUR_REV'],
  ['4310','Visa Service Revenue','income','operating','VISA_REV'],
  ['4320','Cancellation Charges Retained','income','other','CANCEL_INCOME'],
  ['5300','Tour Costs — Hotels, Transport, Hamla','expense','cogs','TOUR_COST'],
  ['5310','Visa Costs','expense','cogs','VISA_COST'],
  ['6910','Cash Over / Short','expense','operating','CASH_SHORT'],
];
export const UMRAH_SOURCE_TYPES=['umrah_receipt','umrah_sale','umrah_deposit_apply','umrah_cancel','umrah_visa','umrah_visa_cancel','umrah_agent_receipt','umrah_supplier_bill','umrah_supplier_payment','umrah_cost_release','umrah_cashup'];
export const UMRAH_SOURCE_LABELS={umrah_receipt:'Umrah receipt / refund', umrah_sale:'Umrah trip sale', umrah_deposit_apply:'Umrah deposits applied', umrah_cancel:'Umrah cancellation',
  umrah_visa:'Visa sale', umrah_visa_cancel:'Visa cancellation', umrah_agent_receipt:'B2B agent receipt', umrah_supplier_bill:'Travel supplier bill',
  umrah_supplier_payment:'Travel supplier payment', umrah_cost_release:'Trip costs released', umrah_cashup:'Cash-up variance'};

