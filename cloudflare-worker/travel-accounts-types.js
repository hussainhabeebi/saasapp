// Constants shared by accounting-core.js and travel-accounts.js (no imports, so either can load first).
export const TF_SOURCE_TYPES=['trip_receipt','trip_sale','trip_deposit_apply','trip_cancel','trip_cost','trip_cost_release','trip_supplier_payment','trip_supplier_opening','trip_dayclose'];
export const TF_SOURCE_LABELS={trip_receipt:'Trip receipt / refund', trip_sale:'Trip sale', trip_deposit_apply:'Trip deposits applied', trip_cancel:'Trip cancellation',
  trip_cost:'Trip supplier cost', trip_cost_release:'Trip costs released', trip_supplier_payment:'Trip supplier payment', trip_supplier_opening:'Supplier opening balance', trip_dayclose:'Day-close cash difference'};
