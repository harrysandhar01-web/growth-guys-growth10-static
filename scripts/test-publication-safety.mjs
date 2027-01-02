import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { selectExistingPublication } from './select-existing-publication.mjs';

const repo = process.cwd();
const original = fs.readFileSync('public/api/current-record.json');
const current = JSON.parse(original);
function fixture(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-publication-safety-'));
  try {
    const publicDir = path.join(tmp, 'public');
    fs.cpSync('public', publicDir, { recursive: true });
    return run(publicDir, tmp);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function update(root, values) {
  fs.writeFileSync(path.join(root, 'api/current-record.json'), JSON.stringify({ ...current, ...values }));
}

test('publication-only recovery selects original accepted record without changing source or evidence', () => {
  const result = selectExistingPublication();
  assert.equal(result.record_reference, current.record_reference);
  assert.equal(result.observed_at, current.observed_at);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join('public', current.record_url, 'record.json'))), current);
  assert.equal(result.fresh_checkout, false);
  assert.deepEqual(fs.readFileSync('public/api/current-record.json'), original);
});
test('fixture, cart-only, wrong-site and incomplete publication states cannot recover', () => fixture(root => {
  for (const values of [{ code: 'VIP10' }, { observation_type: 'cart' }, { publication_phase: 'local_validation_only' }, { status: 'failed' }, { observed_at: 'invalid' }, { record_url: '/../../private/' }]) {
    update(root, values);
    assert.throws(() => selectExistingPublication(root), /no_matching_accepted_current_checkout/);
  }
}));
test('stale current identity cannot overwrite state-selected record', () => fixture(root => {
  update(root, { record_reference: 'growth10-stale-fixture' });
  assert.throws(() => selectExistingPublication(root), /no_matching_accepted_current_checkout/);
}));
test('altered accepted amounts cannot recover', () => fixture(root => {
  update(root, { total_cad: '0.00' });
  assert.throws(() => selectExistingPublication(root), /accepted_archive_current_mismatch:total_cad/);
}));
test('recovery binds checkout terms to the original before applying any copy overlay', () => fixture(root => {
  for (const field of ['observed_at','published_at','evidence_sha256','evidence_event_key','evidence_url',
      'total_cad','discount_cad','subtotal_cad','shipping_cad','tax_cad','currency_fee_discount_cad',
      'bitcoin_adjustment_cad','payment_method','payment_method_changed']) {
    const changed = field.endsWith('_at') ? '2001-01-01T00:00:00.000Z' : 'changed';
    update(root,{[field]:changed});
    assert.throws(()=>selectExistingPublication(root),new RegExp('accepted_archive_current_mismatch:'+field));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,current.record_url,'record.json'))),current);
  }
}));
test('corrupt original screenshot cannot recover', () => fixture(root => {
  fs.writeFileSync(path.join(root, current.evidence_url.slice(1)), 'corrupt fixture');
  assert.throws(() => selectExistingPublication(root), /retained_original_evidence_hash_mismatch/);
}));
test('historical and new operational audits are excluded only from deployment', () => fixture((root, tmp) => {
  const historical = 'owner-records/' + current.record_reference + '/audit.json';
  const pkg = 'evidence/' + current.evidence_url.split('/')[2] + '/checkout-package.json';
  for (const name of [historical, pkg]) fs.writeFileSync(path.join(root, name), JSON.stringify({ private_capture_receipt: 'private-fixture', ownerConfirmed: true }));
  const before = fs.readFileSync(path.join(root, historical));
  const deploy = path.join(tmp, 'deploy');
  execFileSync(process.execPath, [path.join(repo, 'scripts/sanitize-automated-checkout-tree.mjs'), root, deploy]);
  for (const name of [historical, pkg]) assert.equal(fs.existsSync(path.join(deploy, name)), false);
  assert.deepEqual(fs.readFileSync(path.join(root, historical)), before);
  assert.deepEqual(fs.readFileSync(path.join(deploy, current.evidence_url.slice(1))), fs.readFileSync(path.join(root, current.evidence_url.slice(1))));
  const deployed = JSON.parse(fs.readFileSync(path.join(deploy, 'api/current-record.json')));
  const status = path.join(root, 'checkout-status.json');
  if (fs.existsSync(status)) {
    const projected = JSON.parse(fs.readFileSync(path.join(deploy, 'checkout-status.json')));
    if (projected.timestamp_precision === 'date') {
      assert.deepEqual(deployed, projected);
      assert.ok(!Object.hasOwn(deployed, 'observed_at'));
    } else {
      assert.equal(deployed.record_reference, current.record_reference);
      assert.equal(deployed.observed_at, current.observed_at);
      for (const key of ['code', 'verification_date', 'evidence_url', 'subtotal_cad', 'discount_cad', 'total_cad']) {
        assert.deepEqual(deployed[key], current[key], key);
      }
      for (const key of ['evidence_sha256', 'evidence_event_key', 'publication_phase', 'run_type', 'source_record_reference', 'timestamp_uncertainty']) {
        assert.ok(!Object.hasOwn(deployed, key), key);
      }
    }
  } else {
    assert.equal(deployed.record_reference, current.record_reference);
    assert.equal(deployed.observed_at, current.observed_at);
  }
  assert.deepEqual(fs.readFileSync(path.join(root, 'api/current-record.json')), original);
  assert.equal(fs.existsSync(path.join(deploy, 'owner-publication-state.json')), false);
  assert.equal(fs.existsSync(path.join(root, 'owner-publication-state.json')), true);
  const receipt = JSON.parse(fs.readFileSync(path.join(tmp, 'pages-deploy-receipt.json')));
  assert.ok(receipt.removed_operational_assets.includes(historical));
  const automated = JSON.parse(fs.readFileSync(path.join(tmp, 'automated-checkout-sanitizer-receipt.json')));
  assert.ok(automated.operationalArtifactsRemoved.includes(historical));
  assert.equal(automated.sourceOriginalsPreserved, true);
  assert.equal(automated.acceptedRecordsAndEvidencePreserved, true);
}));
test('all owner source publishers are main-only and serialized without cancelling another publication', () => {
  for (const name of ['deploy-pages', 'owner-manual-publish', 'owner-manual-publish-exact', 'owner-content-publish', 'owner-editorial-publish']) {
    const s = fs.readFileSync('.github/workflows/' + name + '.yml', 'utf8');
    assert.match(s, /if: .*github\.ref == 'refs\/heads\/main'.*|if: .*github\.actor == 'harrysandhar01-web'.*github\.ref == 'refs\/heads\/main'/, name);
    assert.match(s, /group: pages/, name);
    assert.match(s, /cancel-in-progress: false/, name);
  }
});
test('publication workflows retain always-on diagnostics separate from success acceptance', () => {
  for (const name of ['automated-checkout-publish', 'deploy-pages', 'owner-checkout-publish', 'owner-content-publish', 'owner-editorial-publish', 'owner-manual-publish', 'owner-manual-publish-exact', 'owner-publish-current-growth10']) {
    const s = fs.readFileSync('.github/workflows/' + name + '.yml', 'utf8');
    assert.match(s, /Record publication execution outcome[\s\S]*?if: always\(\)/, name);
    assert.match(s, /Retain private diagnostic receipts[\s\S]*?if: always\(\)/, name);
    assert.match(s, /production_acceptance:'not_inferred_from_execution_status'/, name);
    assert.match(s, /timeout-minutes:/, name);
  }
  const automated = fs.readFileSync('.github/workflows/automated-checkout-publish.yml', 'utf8');
  assert.match(automated, /workflow_run\.conclusion == 'success'/);
  assert.match(automated, /workflow_run\.head_branch == 'main'/);
  assert.match(automated, /steps\.accepted\.outputs\.candidate == 'true'/);
});
test('known HTTPS permission blocker is read-only, never repeatedly mutated', () => {
  const s = fs.readFileSync('.github/workflows/deploy-pages.yml', 'utf8');
  assert.doesNotMatch(s, /--method PUT|https_enforced=true/);
  assert.match(s, /HTTPS enforcement remains an owner Pages-settings permission blocker/);
});

test('Pages preparation rejects overlapping paths before deleting accepted source', () => fixture(root => {
  const bytes = fs.readFileSync(path.join(root, 'api/current-record.json'));
  for (const destination of [root, path.join(root, 'nested'), path.dirname(root)]) {
    assert.throws(() => execFileSync(process.execPath, [path.join(repo, 'scripts/prepare-pages-tree.mjs'), root, destination], { stdio: 'pipe' }), /pages_source_destination_overlap/);
    assert.deepEqual(fs.readFileSync(path.join(root, 'api/current-record.json')), bytes);
  }
}));
test('manual checkout workflow binds its exact supplied evidence package', () => {
  assert.match(fs.readFileSync('.github/workflows/owner-manual-publish.yml', 'utf8'), /EVIDENCE_PACKAGE: \$\{\{ inputs.evidence_package \}\}/);
});

test('Pages rejects indirect evidence overlap and linked inputs before clearing prior output', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-indirect-'));
  try {
    const root = path.join(tmp,'source');
    const evidence = path.join(root,'evidence');
    const output = path.join(tmp,'output');
    const alias = path.join(tmp,'alias');
    fs.mkdirSync(evidence,{recursive:true});
    fs.mkdirSync(output);
    fs.writeFileSync(path.join(evidence,'original'),'retained');
    fs.writeFileSync(path.join(output,'previous'),'published');
    fs.symlinkSync(root,alias,'dir');
    const reject = (source,destination,reason) => {
      assert.throws(()=>execFileSync(process.execPath,
        [path.join(repo,'scripts/prepare-pages-tree.mjs'),source,destination],{stdio:'pipe'}),
        error=>error.stderr.toString().includes(reason));
      assert.equal(fs.readFileSync(path.join(evidence,'original'),'utf8'),'retained');
      assert.equal(fs.readFileSync(path.join(output,'previous'),'utf8'),'published');
    };
    for (const target of [alias,path.join(alias,'evidence'),path.join(alias,'new','tree')])
      reject(root,target,'pages_source_destination_overlap');
    reject(alias,output,'pages_linked_source');
    fs.symlinkSync(path.join(evidence,'original'),path.join(root,'linked-record'));
    reject(root,output,'pages_linked_source');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
});
