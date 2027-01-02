import assert from 'node:assert/strict';
import { assertCorrectionPreservesObservation, correctionEventKey } from './correction-integrity.mjs';

const accepted = {
  evidence_event_key: 'growth10-2026-11-30-mazdutide-150306', observed_at: '2026-11-30T15:03:06.000Z',
  evidence_url: '/evidence/accepted/original.webp', product: 'Mazdutide 10mg', product_name: 'Mazdutide 10mg', quantity: 1,
  line_items: [{ name: 'Mazdutide 10mg', quantity: 1, price_cad: '320.00' }],
  payment_method_selected: true, payment_method: 'Interac e-Transfer', payment_method_changed: false,
  cart_subtotal: '320.00', subtotal_cad: '320.00', discount_amount: '32.00', discount_cad: '32.00', shipping_cad: '20.00', currency_fee_discount_cad: '28.80', bitcoin_adjustment_cad: '0.00', observed_total: '280.00', total_cad: '280.00', currency: 'CAD', code: 'GROWTH10', observation_type: 'checkout', correction_note: 'original'
};
const corrected = { ...accepted, correction_note: 'clarified editorial wording' };
assert.equal(correctionEventKey(accepted), accepted.evidence_event_key);
assert.doesNotThrow(() => assertCorrectionPreservesObservation(accepted, corrected));
for (const field of ['evidence_event_key','observed_at','product','quantity','line_items','payment_method','cart_subtotal','discount_amount','shipping_cad','currency_fee_discount_cad','bitcoin_adjustment_cad','observed_total']) {
  const mutated = { ...corrected, [field]: Array.isArray(corrected[field]) ? [] : 'MUTATED' };
  assert.throws(() => assertCorrectionPreservesObservation(accepted, mutated), /correction_must_preserve_immutable_observation|correction_event_key_must_match_pinned_record/, field + ' mutation accepted');
}
console.log('correction integrity preserves same-event checkout data and rejects event/product/payment/component mutations');
const historical = { ...accepted, evidence_event_key: undefined, source_record_reference: undefined, record_reference: 'growth10-owner-historical-1' };
delete historical.evidence_event_key;
delete historical.source_record_reference;
const generatedId = correctionEventKey(historical);
assert.match(generatedId, /^internal-correction-growth10-[a-f0-9]{24}$/);
const repaired = { ...historical, source_record_reference: historical.record_reference, correction_note: 'metadata repair' };
assert.equal(correctionEventKey(repaired), generatedId);
assert.equal(Object.hasOwn(repaired, 'evidence_event_key'), false, 'internal ID must not be written as evidence identity');
assert.doesNotThrow(() => assertCorrectionPreservesObservation(historical, repaired));
assert.throws(() => correctionEventKey({ code: 'GROWTH10' }), /correction_event_identity_required/);
