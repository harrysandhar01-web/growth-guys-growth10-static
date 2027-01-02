import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { currentRecordCopy, assertCurrentCopyMatchesAccepted } from './current-record-copy.mjs';
import { readManualCheckout } from './read-manual-checkout.mjs';
import { formatCurrentRecordDate } from './format-current-record-date.mjs';
const read = file => JSON.parse(fs.readFileSync(file));
// These four regressions describe a specific archived checkout. Never expect a
// newer live record to carry December amounts or change the working site's data.
const root = process.cwd();
const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-december-copy-'));
after(() => {
  process.chdir(root);
  fs.rmSync(fixtureRoot, {recursive:true, force:true});
});
const revision = 'c1443dfc6f06e4325404b4b3730ce85eb5a2d1c9';
const archive = path.join(fixtureRoot, 'projection.tar');
const snapshot = spawnSync('git', ['archive','--output='+archive,revision,'public'], {encoding:'utf8'});
assert.equal(snapshot.status,0,'December regression requires git history at '+revision+' '+snapshot.stderr);
const extract = spawnSync('tar',['-xf',archive,'-C',fixtureRoot],{encoding:'utf8'});
assert.equal(extract.status,0,extract.stderr);
for (const dir of ['operations','scripts']) fs.symlinkSync(path.join(root,dir),path.join(fixtureRoot,dir),'dir');
process.chdir(fixtureRoot);
// This snapshot predates the Toronto public convention. Apply only that
// approved presentation field to the temporary aliases, retaining the UTC source.
for (const file of ['public/api/current-record.json','public/api/current-record','public/current-record.json',
                    'public/owner-records/current.json','public/api/variants/index.html']) {
  const doc=read(file);
  const copy=file.endsWith('index.html') ? doc.record : doc;
  assert.equal(copy.record_reference,'growth10-checkout-20261230042911-52679596440');
  assert.equal(copy.public_date_convention,'America/Vancouver');
  copy.public_date_convention='America/Toronto';
  fs.writeFileSync(file,JSON.stringify(doc));
}
const current = read('public/api/current-record.json');
const retainedFile = path.join('public', current.record_url, 'record.json');
const retainedBytes = fs.readFileSync(retainedFile);
const retained = JSON.parse(retainedBytes);
const originalHash = 'c974afc2f57a24db3ea29488674ca3615b3a38f222ed54f6f7e23780f899aa66';

test('approved current copy preserves immutable core and exact original bytes', () => {
  assertCurrentCopyMatchesAccepted(current, retained);
  assert.deepEqual(currentRecordCopy(retained), current);
  assert.equal(retained.verification_date, '2026-12-30');
  assert.equal(current.verification_date, '2026-12-29');
  assert.equal(current.observed_timezone, 'UTC');
  assert.equal(current.observed_at, '2026-12-30T04:29:11.557Z');
  assert.equal(current.published_at, '2026-12-30T04:31:56.556Z');
  assert.equal(formatCurrentRecordDate(current), 'December 29, 2026');
  assert.equal(current.product_url, 'https://growthguys.com/shop/mots-c-10mg/');
  assert.equal(current.payment_method, 'Card');
  assert.equal(current.payment_adjustment_label, 'Currency fee discount (2.5%)');
  assert.equal(current.displayed_usd, '32.18');
  assert.equal(current.displayed_usd_is_completed_charge, false);
  assert.equal(createHash('sha256').update(fs.readFileSync('public' + current.evidence_url)).digest('hex'), originalHash);
  for (const [key, value] of [['observed_at', '2026-12-30T04:29:12.557Z'], ['published_at', current.copy_modified_at], ['total_cad', '0.00'], ['payment_method', 'Interac e-Transfer'], ['evidence_sha256', '0'.repeat(64)], ['payment_adjustment_label', 'Interac e-Transfer adjustment']]) {
    assert.throws(() => assertCurrentCopyMatchesAccepted({ ...current, [key]: value }, retained), key);
  }
  const historical = { ...retained, record_reference: 'growth10-checkout-historical' };
  assert.strictEqual(currentRecordCopy(historical), historical);
  assert.deepEqual(fs.readFileSync(retainedFile), retainedBytes);
});

test('current aliases, archive card and feeds share the same factual projection', () => {
  for (const file of ['public/api/current-record', 'public/current-record.json', 'public/owner-records/current.json']) assert.deepEqual(read(file), current);
  assert.deepEqual(read('public/api/variants/index.html').record, current);
  for (const file of ['public/index.html', 'public/growth10/index.html', 'public/verification-archive/index.html']) {
    const html = fs.readFileSync(file, 'utf8');
    assert.equal((html.match(/class="current-projection-card"/g) || []).length, 1, file);
    assert.ok(!html.includes('Interac e-Transfer adjustment: CAD 0.68'), file);
    for (const value of ['Currency fee discount (2.5%)', 'December 29, 2026', current.record_reference, current.observed_at, '46.32']) assert.ok(html.includes(value), file + ':' + value);
    assert.ok(html.includes('Verified at checkout.'), file);
  }
  for (const file of ['public/verification-feed.json', 'public/api/verification-feed.json']) {
    const item = read(file).items.find(x => x.id === current.record_reference);
    assert.equal(item.date_published, current.published_at);
    assert.equal(item.date_modified, current.copy_modified_at);
    assert.equal(item._observed_at, current.observed_at);
    assert.equal(item._observed_on, '2026-12-29');
    assert.ok(item.content_text.includes('Currency fee discount (2.5%)'));
    assert.ok(!item.content_text.includes('Card discount'));
  }
});

test('future retained reader carries supplied merchant URL, actual label and uncharged USD display', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-copy-reader-'));
  const cwd = process.cwd();
  try {
    const fixture = 'operations/manual-checkout/current-copy-test/observation.json';
    fs.mkdirSync(path.join(temp, path.dirname(fixture)), { recursive: true });
    const intake = read('operations/manual-checkout/growth10-20261230-motsc-042911/observation.json');
    const image = fs.readFileSync('operations/manual-checkout/growth10-20261230-motsc-042911/checkout.webp');
    fs.writeFileSync(path.join(temp, path.dirname(fixture), 'checkout.webp'), image);
    process.chdir(temp);
    const toronto = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Toronto'}).format(new Date(intake.observed_at));
    const request = { ...intake, date_convention:'America/Toronto', public_date_convention:'America/Toronto',
      verification_date:toronto, public_verification_date:toronto, product_url: current.product_url, payment_adjustment_label: current.payment_adjustment_label, displayed_usd: '32.18' };
    const previous = { ...retained, observed_at: '2026-12-29T00:00:00.000Z', evidence_event_key: 'different' };
    const run = data => { fs.writeFileSync(fixture, JSON.stringify(data)); return readManualCheckout(fixture, 'GROWTH10', previous, new Date('2026-12-30T05:00:00.000Z')); };
    assert.throws(() => run(intake), /invalid_public_safe_checkout_provenance/);
    const candidate = run(request);
    assert.equal(candidate.product_url, current.product_url);
    assert.equal(candidate.payment_adjustment_label, 'Currency fee discount (2.5%)');
    assert.equal(candidate.charge_usd, '32.18');
    assert.equal(candidate.displayed_usd_is_completed_charge, false);
    for (const change of [{ product_url: 'https://example.com/shop/mots-c/' }, { product_url: 'javascript:alert(1)' }, { payment_adjustment_label: '<script>' }, { displayed_usd: 'abc' }, { payment_method: 'Interac e-Transfer' }]) assert.throws(() => run({ ...request, ...change }));
  } finally { process.chdir(cwd); fs.rmSync(temp, { recursive: true, force: true }); }
});

test('projection remains idempotent and never rewrites accepted record JSON', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-copy-project-'));
  try {
    fs.cpSync('public', temp, { recursive: true });
    const llmsFile = path.join(temp, 'llms.txt');
    fs.appendFileSync(llmsFile, '\n## Latest checkout status\nGROWTH10: Verified at Checkout on December 30, 2026.\n');
    const run = () => spawnSync('python3', ['-B', 'scripts/project-existing-current-record.py', temp], { encoding: 'utf8' });
    const first = run(); assert.equal(first.status, 0, first.stderr);
    const llms = fs.readFileSync(llmsFile, 'utf8');
    assert.ok(!llms.includes('## Current accepted checkout observation'));
    assert.equal((llms.match(/## Latest checkout status/g) || []).length, 1);
    assert.ok(llms.includes('Verified: December 29, 2026.'));
    const latest = llms.match(/## Latest checkout status\n([\s\S]*?)(?=\n## |$)/)?.[1];
    assert.ok(latest.includes(current.record_reference));
    assert.ok(latest.includes(current.observed_at));
    assert.ok(latest.includes(current.published_at));
    assert.ok(!latest.includes('December 30, 2026'));
    const files = ['index.html', 'growth10/index.html', 'verification-archive/index.html', 'verification-feed.json', 'llms.txt', current.record_url.slice(1) + 'record.json'];
    const before = files.map(f => fs.readFileSync(path.join(temp, f)));
    const second = run(); assert.equal(second.status, 0, second.stderr);
    for (const [i, file] of files.entries()) assert.deepEqual(fs.readFileSync(path.join(temp, file)), before[i], file);
    assert.deepEqual(fs.readFileSync(path.join(temp, current.record_url, 'record.json')), retainedBytes);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
