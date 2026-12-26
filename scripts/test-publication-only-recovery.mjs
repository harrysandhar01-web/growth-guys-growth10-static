import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { test } from 'node:test';

const repo = process.cwd();
function fixture(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-retained-publication-test-'));
  try {
    for (const dir of ['public', 'scripts', 'operations']) fs.cpSync(path.join(repo, dir), path.join(tmp, dir), { recursive: true });
    return fn(tmp);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
const env = { ...process.env, SITE_PROFILE: 'growth10', GITHUB_ACTOR: 'harrysandhar01-web', GITHUB_ACTIONS: 'true',
  GITHUB_RUN_ID: '42', OWNER_CONFIRMED: 'true', OWNER_REASON: 'ISOLATED TEST ONLY: recover retained publication without capture' };

test('same accepted checkout repairs stale projections, keeps accepted record/hash/time, then repeats idempotently', () => fixture(root => {
  const current = JSON.parse(fs.readFileSync(path.join(root, 'public/api/current-record.json')));
  const immutable = ['api/current-record.json', 'owner-records/current.json', 'owner-publication-state.json', current.record_url.slice(1) + 'record.json', current.evidence_url.slice(1)];
  const before = immutable.map(name => fs.readFileSync(path.join(root, 'public', name)));
  const home = path.join(root, 'public/index.html');
  fs.writeFileSync(home, fs.readFileSync(home, 'utf8').replace('content="' + current.record_reference + '"', 'content="stale-projection"'));
  const receipt = path.join(root, 'operations/accepted-checkout.json');
  if (fs.existsSync(receipt)) {
    const prior = JSON.parse(fs.readFileSync(receipt));
    if (Date.parse(prior.observed_at) < Date.parse(current.observed_at)) {
      const stale = spawnSync(process.execPath, ['scripts/owner-checkout-publish.mjs'], { cwd: root,
        env: { ...env, EVIDENCE_PACKAGE: prior.evidence_package }, encoding: 'utf8' });
      assert.notEqual(stale.status, 0);
      immutable.forEach((name, index) => assert.deepEqual(fs.readFileSync(path.join(root, 'public', name)), before[index], name));
    }
  }
  const invoke = () => execFileSync(process.execPath, ['scripts/owner-manual-publish.mjs'], { cwd: root,
    env: { ...env, PUBLICATION_MODE: 'republish', OBSERVATION_SCOPE: 'checkout-payment-screen' }, stdio: 'pipe' });
  assert.match(invoke().toString(), /existing_accepted_record_reprojected/);
  assert.ok(!fs.readFileSync(home, 'utf8').includes('stale-projection'));
  immutable.forEach((name, index) => assert.deepEqual(fs.readFileSync(path.join(root, 'public', name)), before[index], name));
  const first = fs.readFileSync(home);
  assert.equal(first.toString().split('<div class="customer-card-grid"').length - 1, 1);
  invoke();
  assert.deepEqual(fs.readFileSync(home), first);
  immutable.forEach((name, index) => assert.deepEqual(fs.readFileSync(path.join(root, 'public', name)), before[index], name));
}));
test('legacy new checkout without a genuine retained checkout package fails before writes', () => fixture(root => {
  const current = fs.readFileSync(path.join(root, 'public/api/current-record.json'));
  const result = spawnSync(process.execPath, ['scripts/owner-manual-publish.mjs'], { cwd: root,
    env: { ...env, PUBLICATION_MODE: 'new', OBSERVATION_SCOPE: 'checkout-payment-screen', EVIDENCE_PACKAGE: '' }, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /new_checkout_requires_retained_manual_package/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'public/api/current-record.json')), current);
}));
test('explicit cart-only republish cannot relabel original cart evidence as checkout', () => fixture(root => {
  const result = spawnSync(process.execPath, ['scripts/owner-manual-publish.mjs'], { cwd: root,
    env: { ...env, PUBLICATION_MODE: 'republish', OBSERVATION_SCOPE: 'cart-only' }, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /cart_only_cannot_republish_as_checkout/);
}));
test('the operational request matches the original dated cart relay', () => {
  const request = JSON.parse(fs.readFileSync('operations/manual-cart-observation.json'));
  assert.match(request.observed_on_or_minute, /^\d{4}-\d{2}-\d{2}$/);
  const key = request.observed_on_or_minute.replaceAll('-', '');
  const original = JSON.parse(fs.readFileSync('operations/manual-relay/cart-' + key + '.json'));
  assert.equal(request.observation_scope, 'cart-only');
  assert.equal(request.observed_on_or_minute, original.customer_date);
  assert.equal(request.observation_timezone, original.observation_timezone);
  assert.equal(request.source_image_sha256, original.original_sha256);
  assert.equal(request.original_submission_at, original.original_submission_at);
  assert.equal(request.observed_at, null);
  assert.equal(request.shipping_display, 'Calculated at checkout');
});
