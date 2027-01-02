import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readValidatedCandidate, currentMirror, retainedAssets, retainedPackage } from './retained-checkout-assets.mjs';

const cwd = process.cwd();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retained-assets-'));
try {
  process.chdir(root);
  const folder = 'evidence/event-1/';
  const input = folder + 'checkout-package.json';
  assert(retainedPackage.test(input));
  for (const bad of ['../' + input, 'public/' + input, 'evidence/../checkout-package.json', input + '.bak']) {
    assert(!retainedPackage.test(bad));
  }
  fs.mkdirSync(folder, { recursive: true });
  const asset = name => {
    fs.writeFileSync(folder + name, name);
    return { path: name, sha256: createHash('sha256').update(name).digest('hex') };
  };
  const candidate = { schemaVersion: 1, event_key: "test-event", original_screenshot: asset('cart-totals.webp'), source_excerpt: asset('checkout-excerpt.html') };
  fs.writeFileSync(input, JSON.stringify(candidate));
  asset('original-checkout.html');
  const receipt = { status: 'validated_checkout_candidate', profile: 'growth10',
    package_sha256: createHash('sha256').update(fs.readFileSync(input)).digest('hex'),
    screenshot_sha256: candidate.original_screenshot.sha256 };
  const stage = () => retainedAssets(input, candidate, receipt);
  assert.throws(() => retainedAssets(input, candidate, { ...receipt, profile: 'vip10' }), /unsupported/);
  assert.throws(() => retainedAssets(input, candidate, {}), /unsupported/);
  assert.throws(() => retainedAssets(input, { ...candidate, total: '0' }, receipt), /package_changed/);
  fs.appendFileSync(input, ' ');
  assert.throws(stage, /package_changed/);
  fs.renameSync(input, input + '.old');
  fs.symlinkSync('checkout-package.json.old', input);
  assert.throws(stage, /unsafe_retained_package/);
  fs.unlinkSync(input);
  fs.writeFileSync(input, JSON.stringify(candidate));
  assert.deepEqual([...stage().keys()], [folder + 'cart-totals.webp', folder + 'checkout-excerpt.html']);
  fs.mkdirSync('public/' + folder, { recursive: true });
  fs.writeFileSync('public/' + input, 'different');
  assert.throws(stage, /package_collision/);
  fs.unlinkSync('public/' + input);
  for (const [file, bytes] of stage()) fs.writeFileSync('public/' + file, bytes);
  assert.equal(stage().size, 0);
  fs.copyFileSync(input, 'public/' + input);
  assert.equal(currentMirror(input, 'other'), input);
  assert.equal(currentMirror(input, candidate.event_key), 'public/' + input);
  fs.writeFileSync('public/' + folder + 'cart-totals.webp', 'different');
  assert.throws(stage, /collision/);
  assert.throws(() => currentMirror(input, candidate.event_key), /collision/);
  fs.writeFileSync(folder + 'cart-totals.webp', 'different');
  assert.throws(stage, /changed/);
} finally {
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
}


const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'validated-package-'));
try {
  const file = path.join(temp, 'checkout-package.json');
  const facts = { code: 'GROWTH10', event_key: 'fixture-event', observed_at: '2027-01-01T12:05:55.451Z',
    subtotal: '100.00', discount: '10.00', shipping: '20.00', currency_fee_discount: '2.70', total: '107.30' };
  const candidate = { ...facts, original_screenshot: { sha256: 'a'.repeat(64) }, product: 'fixture' };
  const raw = JSON.stringify(candidate);
  const receipt = { ...facts, screenshot_sha256: candidate.original_screenshot.sha256,
    package_sha256: createHash('sha256').update(raw).digest('hex') };
  fs.writeFileSync(file, raw);
  assert.deepEqual(readValidatedCandidate(file, receipt), candidate);
  for (const key of Object.keys(receipt)) {
    assert.throws(() => readValidatedCandidate(file, {...receipt, [key]: 'changed'}), /candidate_binding_mismatch/, key);
  }
  for (const changed of [raw+' ', JSON.stringify({...candidate, product: 'changed'})]) {
    fs.writeFileSync(file, changed);
    assert.throws(() => readValidatedCandidate(file, receipt), /candidate_binding_mismatch/);
  }
} finally { fs.rmSync(temp, {recursive:true, force:true}); }

// Exercise the real validator against an isolated historical predecessor.
// No publication or writes to the source tree.
const { validateCheckoutPackage } = await import('./validate-checkout-evidence.mjs');
const archive = fs.mkdtempSync(path.join(os.tmpdir(), 'historical-validation-'));
try {
  const file = path.resolve('evidence/2026-12-27-growth10-retatrutide-interac-1798349538425/checkout-package.json');
  const previous = 'public/owner-records/growth10-checkout-20261226044334-51898700668/record.json';
  fs.mkdirSync(path.join(archive, 'public/api'), {recursive:true});
  fs.copyFileSync(previous, path.join(archive, 'public/api/current-record.json'));
  process.chdir(archive);
  const receipt = validateCheckoutPackage(file, 'growth10');
  const actual = readValidatedCandidate(file, receipt);
  assert.equal(actual.event_key, 'growth10-2026-12-27-laptop-1798349538425');
  assert.equal(receipt.status, 'validated_checkout_candidate');
  fs.copyFileSync(path.join(cwd,'public/owner-records/growth10-owner-20270101120555-53145809776/record.json'),
                  'public/api/current-record.json');
  assert.throws(() => validateCheckoutPackage(file, 'growth10'), /must_follow_current_record/);
} finally {
  process.chdir(cwd);
  fs.rmSync(archive, {recursive:true, force:true});
}
console.log('Retained checkout asset integrity checks passed');
