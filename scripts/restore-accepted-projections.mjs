import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function restoreAcceptedProjections(pkg, receipt, packageFile) {
  const read = file => JSON.parse(fs.readFileSync('public/' + file));
  const current = read('api/current-record.json');
  const state = read('owner-publication-state.json');
  const id = current.record_reference;
  assert.match(id, /^growth10-owner-\d+-\d+$/);
  assert.equal(state.latest, id);
  assert.equal(receipt.status, 'validated_existing_checkout_record');
  assert.equal(receipt.authoritative_previous_record_reference, id);
  const folder = 'owner-records/' + id + '/';
  const retained = read(folder + 'record.json');
  const binding = {record_reference:id, record_url:'/'+folder, code:'GROWTH10',
    evidence_event_key:pkg.event_key, observed_at:pkg.observed_at, product_name:pkg.product,
    quantity:pkg.quantity, subtotal_cad:pkg.subtotal, discount_cad:pkg.discount, total_cad:pkg.total,
    evidence_sha256:receipt.screenshot_sha256, evidence_url:'/'+path.relative('public',path.dirname(packageFile))+'/'+pkg.original_screenshot.path};
  const facts = {shipping_cad:pkg.shipping, currency_fee_discount_cad:pkg.currency_fee_discount, payment_method:pkg.payment_method};
  const status = 'Verified at Checkout';
  for (const copy of [current, retained, read('owner-records/current.json'), read('checkout-status.json'), read('api/checkout-status.json')]) {
    for (const [key,value] of Object.entries(binding)) assert.equal(copy[key], value, key);
    for (const [key,value] of Object.entries(facts)) if (copy[key] != null) assert.equal(copy[key], value, key);
    assert.ok(['owner_accepted','published'].includes(copy.publication_phase));
    assert.ok([status,'Verified at checkout'].includes(copy.status));
    assert.equal(retained.verification_date,pkg.evidence_date);
    if (copy !== retained) copy.verification_date = retained.verification_date;
    assert.deepEqual({...copy,...facts,status,publication_phase:current.publication_phase},
      {...retained,...facts,status,publication_phase:current.publication_phase});
  }
  assert.equal(createHash('sha256').update(fs.readFileSync('public'+current.evidence_url)).digest('hex'),current.evidence_sha256);
  if (state.evidenceEventKey) assert.equal(state.evidenceEventKey,pkg.event_key);
  state.evidenceEventKey = pkg.event_key;
  const record = {...current,...facts};
  const feed = read('verification-feed.json');
  const matches = feed.items.filter(item => item.id === id);
  assert.equal(matches.length,1);
  Object.assign(matches[0], {date_published:record.published_at,_observed_at:record.observed_at,...facts});
  const write = (file,data) => fs.writeFileSync('public/'+file,JSON.stringify(data,null,2)+'\n');
  for (const file of ['api/current-record.json','owner-records/current.json',folder+'record.json']) write(file,record);
  for (const file of ['checkout-status.json','api/checkout-status.json']) write(file,{...record,status});
  for (const file of ['verification-feed.json','api/verification-feed.json']) write(file,feed);
  write('owner-publication-state.json',state);
}
