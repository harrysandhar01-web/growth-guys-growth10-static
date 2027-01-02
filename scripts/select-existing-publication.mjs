import fs from 'node:fs';
import { assertCurrentCopyMatchesAccepted } from './current-record-copy.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function selectExistingPublication(root = 'public') {
  const read = relative => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
  const record = read('api/current-record.json');
  const state = read('owner-publication-state.json');
  const id = record.record_reference;
  if (record.code !== 'GROWTH10' || typeof id !== 'string' || !/^growth10-[a-z0-9_-]+$/i.test(id)
    || !Number.isFinite(Date.parse(record.observed_at)) || state.latest !== id
    || !['owner_accepted', 'published'].includes(record.publication_phase)
    || record.status !== 'Verified at checkout' || record.observation_type !== 'checkout'
    || record.record_url !== `/owner-records/${id}/`) {
    throw Error('no_matching_accepted_current_checkout');
  }
  const retained = read(`owner-records/${id}/record.json`);
  // Copy corrections must never change observation identity or checkout amounts.
  for (const key of ['observed_at', 'published_at', 'evidence_sha256', 'evidence_event_key',
      'evidence_url', 'total_cad', 'discount_cad', 'subtotal_cad', 'shipping_cad', 'tax_cad',
      'currency_fee_discount_cad', 'bitcoin_adjustment_cad', 'payment_method', 'payment_method_changed']) {
    if (record[key] !== retained[key]) throw Error('accepted_archive_current_mismatch:' + key);
  }
  assertCurrentCopyMatchesAccepted(record, retained);
  if (!/^\/evidence\/[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(record.evidence_url)
    || !/^[a-f0-9]{64}$/.test(record.evidence_sha256)) throw Error('retained_evidence_identity_missing');
  const bytes = fs.readFileSync(path.join(root, record.evidence_url.slice(1)));
  if (!bytes.length || crypto.createHash('sha256').update(bytes).digest('hex') !== record.evidence_sha256) {
    throw Error('retained_original_evidence_hash_mismatch');
  }
  return { record_reference: id, observed_at: record.observed_at, published_at: record.published_at,
    code: record.code, status: 'existing_accepted_current_selected', fresh_checkout: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = selectExistingPublication(process.argv[2] || 'public');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `record_reference=${result.record_reference}\n`);
  console.log(JSON.stringify(result));
}
