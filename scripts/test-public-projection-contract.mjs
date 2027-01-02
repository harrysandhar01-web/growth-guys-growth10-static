import './test-existing-detail.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
const script = path.resolve('scripts/validate-current-record-projection.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-projection-contract-'));
const aliasFixture = path.join(dir, 'source');
const output = path.join(dir, 'public');
try {
  fs.cpSync('public', aliasFixture, { recursive: true });
  fs.rmSync(path.join(aliasFixture, 'checkout-status.json'), { force: true });
  const fixtureCurrentFile = path.join(aliasFixture, 'api/current-record.json');
  const fixtureCurrent = JSON.parse(fs.readFileSync(fixtureCurrentFile));
  const fixtureArchiveFile = path.join(aliasFixture, 'owner-records', fixtureCurrent.record_reference, 'record.json');
  const canonicalOriginal = fs.readFileSync(fixtureCurrentFile);
  const archiveOriginal = fs.readFileSync(fixtureArchiveFile);
  const aliasSync = spawnSync(process.execPath, ['scripts/sync-api-aliases.mjs', aliasFixture], { encoding: 'utf8' });
  assert.equal(aliasSync.status, 0, aliasSync.stderr || aliasSync.stdout);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(aliasFixture, 'current-record.json'))), fixtureCurrent);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(aliasFixture, 'api/current-record'))), fixtureCurrent);
  const variants = JSON.parse(fs.readFileSync(path.join(aliasFixture, 'api/variants/index.html')));
  assert.deepEqual(variants.record, fixtureCurrent);
  assert.equal(variants.verification_date, fixtureCurrent.verification_date);
  assert.deepEqual(variants.checkout_confirmation, fixtureCurrent.checkout_confirmation);
  assert.deepEqual(fs.readFileSync(fixtureCurrentFile), canonicalOriginal, 'canonical accepted record changed');
  assert.deepEqual(fs.readFileSync(fixtureArchiveFile), archiveOriginal, 'accepted archive record changed');

  const project = spawnSync('python3', ['-B', 'scripts/project-existing-current-record.py', aliasFixture], { encoding: 'utf8' });
  assert.equal(project.status, 0, project.stderr);
  const sanitize = spawnSync(process.execPath, ['scripts/sanitize-automated-checkout-tree.mjs', aliasFixture, output], { encoding: 'utf8' });
  assert.equal(sanitize.status, 0, sanitize.stderr);
  const run = () => spawnSync(process.execPath, [script, output], { encoding: 'utf8' });
  const currentFile = path.join(output, 'api/current-record.json');
  const current = JSON.parse(fs.readFileSync(currentFile));
  const archiveFile = path.join(output, 'owner-records', current.record_reference, 'record.json');
  const sanitizedArchiveOriginal = fs.readFileSync(archiveFile);
  test('sanitized public projection validates without private publication state', () => {
    assert.equal(fs.existsSync(path.join(output, 'owner-publication-state.json')), false);
    const result = run(); assert.equal(result.status, 0, result.stderr);
  });
  for (const [field, value] of [['code', current.code === 'VIP10' ? 'GROWTH10' : 'VIP10'], ['observed_at', '2026-12-01T00:00:00Z'], ['discount_cad', '999.00'], ['evidence_url', 'https://example.com/wrong-evidence.png']]) {
    test('accepted archive mismatch rejects changed ' + field, () => {
      try { const changed = JSON.parse(sanitizedArchiveOriginal); changed[field] = value; fs.writeFileSync(archiveFile, JSON.stringify(changed)); assert.notEqual(run().status, 0); }
      finally { fs.writeFileSync(archiveFile, sanitizedArchiveOriginal); }
    });
  }
  test('missing accepted archive never falls back to legacy current projection', () => {
    const hidden = archiveFile + '.retained-test';
    fs.renameSync(archiveFile, hidden);
    try { assert.notEqual(run().status, 0); } finally { fs.renameSync(hidden, archiveFile); }
  });
} finally { process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true })); }

test('variant sync copies independent confirmation and removes it on replacement', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'variants-confirmation-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  fs.mkdirSync(path.join(root, 'api'));
  for (const fields of [{verification_date:'2026-12-26',
    checkout_confirmation:{verification_date:'2026-12-27'}}, {}]) {
    const record = {code:'GROWTH10', record_reference:'fixture', ...fields};
    fs.writeFileSync(path.join(root, 'api/current-record.json'), JSON.stringify(record));
    const sync = spawnSync(process.execPath, ['scripts/sync-api-aliases.mjs', root]);
    assert.equal(sync.status, 0, String(sync.stderr));
    const variants = JSON.parse(fs.readFileSync(path.join(root, 'api/variants/index.html')));
    assert.deepEqual(variants.record, record);
    assert.equal(variants.verification_date, record.verification_date);
    assert.deepEqual(variants.checkout_confirmation, record.checkout_confirmation);
  }
});

test('source and Pages current card match the exact accepted record despite historical links', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'current-card-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'api'));
  const api = 'api/current-record.json';
  const current = JSON.parse(fs.readFileSync('public/'+api));
  const html = fs.readFileSync('public/index.html','utf8');
  const check = dest => spawnSync('python3',['-B','scripts/assert-current-record-parity.py','public',dest],{encoding:'utf8'});
  const staged = check(fs.existsSync('.pages-deploy/'+api) ? '.pages-deploy' : output);
  assert.equal(staged.status,0,staged.stderr);
  fs.writeFileSync(path.join(root,api),JSON.stringify(current));
  for (const f of ['api/current-record','deployment-manifest.json']) {
    fs.copyFileSync('public/'+f,path.join(root,f));
  }
  fs.writeFileSync(path.join(root,'index.html'),html);
  assert.equal(check(root).status,0);
  for (const [file,reason] of [['api/current-record',/alias mismatch/],['deployment-manifest.json',/manifest identity mismatch/]]) {
    fs.writeFileSync(path.join(root,file),'{}');
    assert.match(check(root).stderr,reason);
    fs.copyFileSync('public/'+file,path.join(root,file));
  }
  for (const value of [current.published_at,current.evidence_url,current.record_url]) {
    assert.ok(html.includes(value));
    fs.writeFileSync(path.join(root,'index.html'),html.replaceAll(value,'stale')+current.record_reference);
    assert.match(check(root).stderr,/homepage/);
  }
  fs.writeFileSync(path.join(root,'index.html'),html);
  fs.writeFileSync(path.join(root,api),JSON.stringify({...current,shipping_cad:'stale'}));
  assert.match(check(root).stderr,/source mismatch: shipping_cad/);
});
