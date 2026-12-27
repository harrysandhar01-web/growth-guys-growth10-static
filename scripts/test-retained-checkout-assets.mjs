import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { retainedAssets, retainedPackage } from './retained-checkout-assets.mjs';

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
  const candidate = { schemaVersion: 1, original_screenshot: asset('cart-totals.webp'), source_excerpt: asset('checkout-excerpt.html') };
  fs.writeFileSync(input, JSON.stringify(candidate));
  asset('original-checkout.html');
  const receipt = { status: 'validated_checkout_candidate', profile: 'growth10' };
  const stage = () => retainedAssets(input, candidate, receipt);
  assert.throws(() => retainedAssets(input, candidate, { ...receipt, profile: 'vip10' }), /unsupported/);
  assert.throws(() => retainedAssets(input, candidate, {}), /unsupported/);
  assert.deepEqual([...stage().keys()], [folder + 'cart-totals.webp', folder + 'checkout-excerpt.html']);
  fs.mkdirSync('public/' + folder, { recursive: true });
  for (const [file, bytes] of stage()) fs.writeFileSync('public/' + file, bytes);
  assert.equal(stage().size, 0);
  fs.writeFileSync('public/' + folder + 'cart-totals.webp', 'different');
  assert.throws(stage, /collision/);
  fs.writeFileSync(folder + 'cart-totals.webp', 'different');
  assert.throws(stage, /changed/);
} finally {
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
}
