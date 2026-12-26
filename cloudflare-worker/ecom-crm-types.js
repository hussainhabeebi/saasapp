// Ecom CRM (ecom-crm.js) → the general ledger: the entry types it posts. In their own file so
// accounting-core.js can list them without loading the rest (same as travel-accounts-types.js).
export const ECRM_SOURCE_TYPES=['ecom_sale','ecom_receipt','ecom_return','ecom_refund'];
export const ECRM_SOURCE_LABELS={ecom_sale:'Store order', ecom_receipt:'Store order payment', ecom_return:'Store order return', ecom_refund:'Store order refund'};
