import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { withCheckoutMetadata } from './checkout-detail-metadata.mjs';

// Only called on the sanitized, disposable Pages tree. Never edit the accepted
// archive or use the business date to select a record.
export function projectExistingDetail(root, archiveId) {
  const file = relative => path.join(root, relative);
  const read = relative => JSON.parse(fs.readFileSync(file(relative), 'utf8'));
  if (archiveId && !/^growth10-owner-\d+-\d+$/.test(archiveId)) return;
  const current = read(archiveId ? 'owner-records/'+archiveId+'/record.json' : 'api/current-record.json');
  if (archiveId) assert.equal(current.record_reference, archiveId);
  const id = current.record_reference;
  if (current.code !== 'GROWTH10' || !current.observed_at ||
      !/^growth10-(?:checkout|owner)-\d+-\d+$/.test(id)) return;
  const folder = 'owner-records/' + id + '/';
  assert.equal(current.record_url, '/' + folder, 'unexpected current detail route');
  const page = file(folder + 'index.html');
  const html = fs.readFileSync(page, 'utf8');
  const updated = withCheckoutMetadata(html, current, 'growthguysgrowth10.ca');
  if (updated !== html) fs.writeFileSync(page, updated);

  // The feed can describe the separate Interac adjustment even when the
  // retained current record predates the optional display label.
  if (current.payment_method !== 'Interac e-Transfer' || !(Number(current.currency_fee_discount_cad) > 0)) return;
  const rows = read('api/verification-history.json').records.filter(row => row.record_reference === id);
  assert.equal(rows.length, 1, 'current history identity');
  const [row] = rows;
  assert.equal(row.current, !archiveId);
  assert.equal(row.observed_at, current.observed_at);
  assert.equal(row.published_at, current.published_at);
  assert.equal(row.payment_method, current.payment_method);
  assert.equal(row.payment_adjustment_cad, current.currency_fee_discount_cad);
  if (row.payment_adjustment_label == null && current.payment_adjustment_label == null) return;
  const label = row.payment_adjustment_label;
  assert.ok(typeof label === 'string' && label.length > 0);
  if (current.payment_adjustment_label == null) assert.equal(label, 'Interac e-Transfer discount');
  for (const name of archiveId ? [folder+'record.json'] : ['api/current-record.json', folder+'record.json', 'owner-records/current.json',
                      'checkout-status.json', 'api/checkout-status.json']) {
    if (!fs.existsSync(file(name))) continue;
    const copy = read(name);
    if (copy.record_reference !== id) continue;
    for (const key of ['observed_at', 'published_at', 'payment_method', 'currency_fee_discount_cad', 'evidence_url']) {
      assert.equal(copy[key], current[key], name + ': ' + key);
    }
    if (copy.payment_adjustment_label != null) assert.equal(copy.payment_adjustment_label, label);
    else fs.writeFileSync(file(name), JSON.stringify({...copy, payment_adjustment_label:label}, null, 2)+'\n');
  }
}

// A later manual record may become current while an earlier accepted
// publication still needs its dated page repaired. Never rotate pointers.
export function projectRetainedDetails(root) {
  const index = path.join(root,'api/verification-history.json');
  if (!fs.existsSync(index)) return;
  for (const row of JSON.parse(fs.readFileSync(index,'utf8')).records) {
    if (row.current !== false || !/^growth10-owner-\d+-\d+$/.test(row.record_reference) ||
        row.payment_method !== 'Interac e-Transfer' || row.payment_adjustment_label !== 'Interac e-Transfer discount') continue;
    projectExistingDetail(root, row.record_reference);
  }
}
