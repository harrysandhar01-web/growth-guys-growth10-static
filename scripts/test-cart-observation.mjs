import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { publishCartObservation } from './publish-cart-observation.mjs';

// Local fixtures only: no owner entry point, GitHub identity, dispatch, or live publication.
const repository = process.cwd();
const publicSource = path.join(repository, 'public');
const provenance = JSON.parse(fs.readFileSync(path.join(repository,
  'operations/manual-cart/2026-12-17-growth10-tirzepatide/source-observation.json'), 'utf8'));
const evidenceUrl = '/evidence/2026-12-17-growth10-tirzepatide/growth10-cart-original.jpg';
const digest = '678a0054cbfa07f3f9d3941035fe0b089a0e8b7f81d9f780277d684f9c7cf079';
const id = 'growth10-cart-' + digest.slice(0, 24);
const recordUrl = '/owner-records/' + id + '/';
const config = { code: 'GROWTH10', domain: 'growthguysgrowth10.ca' };
const inputs = {
  EVIDENCE_URL: evidenceUrl,
  OBSERVED_EASTERN: '2026-12-17T01:29-07:00',
  PRODUCT_NAME: 'Tirzepatide 10 mg',
  QUANTITY: '1',
  CART_SUBTOTAL: '50.00',
  DISCOUNT_AMOUNT: '5.00',
  DISPLAYED_TOTAL: '45.00',
  DISPLAYED_SHIPPING: 'Calculated at checkout',
};
const environmentKeys = [...Object.keys(inputs), 'PAYMENT_ADJUSTMENT', 'BITCOIN_ADJUSTMENT',
  'PAYMENT_ADJUSTMENT_LABEL', 'GITHUB_OUTPUT'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function snapshot(directory, prefix = '') {
  const result = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix + entry.name;
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(result, snapshot(filename, relative + '/'));
    else result[relative] = sha256(fs.readFileSync(filename));
  }
  return result;
}

// Keep the real checkout and original image, but start with an empty archive.
// Copying an already-published cart would only exercise the duplicate path.
function seedUnpublishedCart(root) {
  const dest = path.join(root, 'public');
  const current = JSON.parse(fs.readFileSync(path.join(publicSource, 'api/current-record.json')));
  for (const name of ['index.html', 'growth10/index.html', 'api/current-record.json',
    'api/current-record', 'owner-records/current.json', 'owner-publication-state.json',
    'owner-records/' + current.record_reference, evidenceUrl]) {
    fs.cpSync(path.join(publicSource, name), path.join(dest, name), { recursive: true });
  }
  const files = {
    'verification-feed.json': '{"items":[]}',
    'api/verification-feed.json': '{"items":[]}',
    'feed.xml': '<rss><channel></channel></rss>',
    'sitemap.xml': '<urlset></urlset>',
    'verification-archive/index.html': '<html><body></body></html>',
    'static-route-map.json': '{}',
    'deployment-manifest.json': '{"canonicalSnapshot":{"publicRouteCount":0}}',
  };
  for (const [name, content] of Object.entries(files)) {
    const filename = path.join(dest, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, content);
  }
  assert.equal(fs.existsSync(path.join(dest, recordUrl)), false);
}

function fixture(run, overrides = {}) {
  const originalCwd = process.cwd();
  const savedEnvironment = Object.fromEntries(environmentKeys.map(key => [key, process.env[key]]));
  const RealDate = globalThis.Date;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-cart-observation-test-only-'));
  try {
    seedUnpublishedCart(root);
    process.chdir(root);
    for (const key of environmentKeys) delete process.env[key];
    for (const [key, value] of Object.entries({ ...inputs, ...overrides })) {
      if (value !== undefined) process.env[key] = value;
    }
    // A fixed fixture clock keeps date validation deterministic; it is not capture proof.
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : ['2026-12-17T08:40:00.000Z'])); }
      static now() { return RealDate.parse('2026-12-17T08:40:00.000Z'); }
    };
    return run(root);
  } finally {
    globalThis.Date = RealDate;
    process.chdir(originalCwd);
    for (const [key, value] of Object.entries(savedEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const readRecord = root => JSON.parse(fs.readFileSync(path.join(root, 'public', recordUrl, 'record.json'), 'utf8'));
const readPage = root => fs.readFileSync(path.join(root, 'public', recordUrl, 'index.html'), 'utf8');
const publish = () => publishCartObservation('growth10', config);

function immutableFiles(root) {
  const current = JSON.parse(fs.readFileSync(path.join(root, 'public/api/current-record.json'), 'utf8'));
  const names = ['index.html', 'growth10/index.html', 'api/current-record.json', 'api/current-record',
    'owner-records/current.json', 'owner-publication-state.json'];
  const retained = path.join(root, 'public', 'owner-records', current.record_reference);
  for (const filename of Object.keys(snapshot(retained))) names.push('owner-records/' + current.record_reference + '/' + filename);
  return Object.fromEntries(names.map(name => [name, fs.readFileSync(path.join(root, 'public', name))]));
}

const repositoryBefore = snapshot(publicSource);

test('source provenance preserves exact lowercase coupon, original digest, unknown shipping, and separate submission time', () => {
  assert.equal(provenance.code, 'GROWTH10');
  assert.equal(provenance.coupon_code_exact_case, 'growth10');
  assert.equal(provenance.product_name, inputs.PRODUCT_NAME);
  assert.equal(provenance.quantity, 1);
  assert.equal(provenance.unit_price_cad, '50.00');
  assert.equal(provenance.subtotal_cad, '50.00');
  assert.equal(provenance.discount_cad, '5.00');
  assert.equal(provenance.discount_display, '-$5.00');
  assert.equal(provenance.estimated_total_cad, '45.00');
  assert.equal(provenance.total_is_estimated, true);
  assert.equal(provenance.currency, 'CAD');
  assert.equal(provenance.shipping_display, 'Calculated at checkout');
  assert.equal(provenance.shipping_cad, null);
  assert.equal(provenance.observed_on, '2026-12-17');
  assert.equal(provenance.observed_at_minute, inputs.OBSERVED_EASTERN);
  assert.equal(provenance.observed_at_utc_minute, '2026-12-17T08:29Z');
  assert.equal(provenance.timestamp_precision, 'minute');
  assert.equal(provenance.capture_seconds, null);
  assert.equal(provenance.observation_date_timezone_basis, 'America/Vancouver');
  assert.equal(provenance.user_submission_at, '2026-12-17T01:36:18-07:00');
  assert.equal(provenance.user_submission_statement, 'I did the run now');
  assert.equal(provenance.observation_scope, 'cart-only');
  assert.equal(provenance.automation_proof, null);
  assert.equal(provenance.independent_clean_cart_proof, null);
  assert.equal(provenance.publication_proof, null);
  assert.equal(provenance.source_image_sha256, digest);
  assert.equal(sha256(fs.readFileSync(path.join(publicSource, evidenceUrl))), digest);
});

test('isolated new cart retains quantity, unknown shipping, estimated CAD 45 total, minute, digest, and unchanged current API/home', () => fixture(root => {
  const before = immutableFiles(root);
  const image = fs.readFileSync(path.join(root, 'public', evidenceUrl));
  publish();
  const record = readRecord(root);
  const page = readPage(root);
  assert.equal(record.code, 'GROWTH10');
  assert.equal(record.record_reference, id);
  assert.equal(record.record_url, recordUrl);
  assert.equal(record.status, 'Cart observation');
  assert.equal(record.observation_type, 'cart');
  assert.equal(record.product_name, 'Tirzepatide 10 mg');
  assert.equal(record.quantity, 1);
  assert.equal(record.currency, 'CAD');
  assert.equal(record.subtotal_cad, '50.00');
  assert.equal(record.discount_cad, '5.00');
  assert.equal(record.total_cad, '45.00');
  assert.equal(record.total_is_estimated, true);
  assert.equal(record.shipping_display, 'Calculated at checkout');
  assert.equal(record.shipping_calculated_at_checkout, true);
  assert.equal(Object.hasOwn(record, 'shipping_cad'), false, 'unknown shipping must not become a CAD amount');
  assert.equal(record.observed_on, '2026-12-17');
  assert.equal(record.observed_at.slice(0, 16) + 'Z', '2026-12-17T08:29Z');
  assert.equal(record.timestamp_precision, 'minute', 'ISO normalization must not imply known capture seconds');
  assert.equal(record.evidence_url, evidenceUrl);
  assert.equal(record.evidence_sha256, digest);
  assert.equal(record.payment_adjustment_cad, null);
  assert.equal(record.bitcoin_adjustment_cad, null);
  for (const field of ['run_type', 'workflow_run_id', 'checkout_code_applied', 'publication_phase']) {
    assert.equal(Object.hasOwn(record, field), false, field + ' must not manufacture automation/checkout/publication proof');
  }
  assert.match(page, /<dt>Quantity<\/dt><dd>1<\/dd>/);
  assert.match(page, /<dt>Shipping<\/dt><dd>Calculated at checkout<\/dd>/);
  assert.match(page, /<dt>Estimated cart total<\/dt><dd>CAD \$45\.00<\/dd>/);
  assert.match(page, /approximately 01:29 \(-07:00\)/);
  assert.match(page, /before continuing to payment/);
  assert.doesNotMatch(page, /Verified at checkout|free shipping|CAD \$null|01:29:00/);
  assert.deepEqual(immutableFiles(root), before);
  assert.deepEqual(fs.readFileSync(path.join(root, 'public', evidenceUrl)), image);
}));

test('digest-derived isolated cart idempotency keeps every byte and existing record immutable', () => fixture(root => {
  publish();
  const first = snapshot(path.join(root, 'public'));
  const record = fs.readFileSync(path.join(root, 'public', recordUrl, 'record.json'));
  publish();
  assert.deepEqual(snapshot(path.join(root, 'public')), first);
  // Optional inputs cannot rewrite an already retained record for the same screenshot digest.
  process.env.QUANTITY = '2';
  delete process.env.DISPLAYED_SHIPPING;
  publish();
  assert.deepEqual(snapshot(path.join(root, 'public')), first);
  assert.deepEqual(fs.readFileSync(path.join(root, 'public', recordUrl, 'record.json')), record);
  const feed = JSON.parse(fs.readFileSync(path.join(root, 'public/verification-feed.json'), 'utf8'));
  assert.equal(feed.items.filter(item => item.id === id).length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'public/api/verification-feed.json'))), feed);
  for (const name of ['feed.xml', 'sitemap.xml', 'verification-archive/index.html']) {
    const page = fs.readFileSync(path.join(root, 'public', name), 'utf8');
    const marker = name === 'feed.xml' ? '<guid>https://' + config.domain + recordUrl : recordUrl;
    assert.equal(page.split(marker).length - 1, 1, name);
  }
}));

test('absent optional inputs preserve prior record shape and do not infer quantity or shipping', () => fixture(root => {
  publish();
  const record = readRecord(root);
  const page = readPage(root);
  for (const field of ['quantity', 'shipping_display', 'shipping_calculated_at_checkout', 'shipping_cad']) {
    assert.equal(Object.hasOwn(record, field), false);
  }
  assert.doesNotMatch(page, /<dt>Quantity<\/dt>|<dt>Shipping<\/dt>/);
  assert.equal(record.total_cad, '45.00');
  assert.equal(record.timestamp_precision, 'minute');
}, { QUANTITY: undefined, DISPLAYED_SHIPPING: undefined }));

test('validated positive integer quantity is explicit and calculated shipping never supplies a price', () => fixture(root => {
  publish();
  assert.equal(readRecord(root).quantity, 3);
  assert.match(readPage(root), /<dt>Quantity<\/dt><dd>3<\/dd>/);
  assert.equal(readRecord(root).shipping_calculated_at_checkout, true);
  assert.equal(Object.hasOwn(readRecord(root), 'shipping_cad'), false);
}, { QUANTITY: '3' }));

test('invalid quantity and shipping fail before any isolated public writes, including idempotent attempts', () => fixture(root => {
  const invalid = [
    ...['0', '-1', '1.5', '1e0', '+1', '01', 'NaN', 'Infinity', 'one', '1\n2', '9007199254740992']
      .map(value => ['QUANTITY', value, /invalid_cart_quantity/]),
    ...['0', '0.00', '20.00', 'Free shipping', 'calculated at checkout', '<script>bad</script>', 'Calculated at checkout\n0']
      .map(value => ['DISPLAYED_SHIPPING', value, /invalid_cart_displayed_shipping/]),
  ];
  const validateNoWrites = () => {
    const before = snapshot(path.join(root, 'public'));
    for (const [key, value, error] of invalid) {
      process.env.QUANTITY = inputs.QUANTITY;
      process.env.DISPLAYED_SHIPPING = inputs.DISPLAYED_SHIPPING;
      process.env[key] = value;
      assert.throws(publish, error, key + '=' + JSON.stringify(value));
      assert.deepEqual(snapshot(path.join(root, 'public')), before, 'invalid inputs must not partially write or create a record');
    }
  };
  validateNoWrites();
  process.env.QUANTITY = inputs.QUANTITY;
  process.env.DISPLAYED_SHIPPING = inputs.DISPLAYED_SHIPPING;
  publish();
  validateNoWrites();
}));

test('cart fixtures never modify repository public files or constitute authenticated production publication', () => {
  assert.deepEqual(snapshot(publicSource), repositoryBefore);
});
