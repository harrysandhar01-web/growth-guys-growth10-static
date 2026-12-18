import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {prepare} from './prepare-owner-confirmed-indexnow.mjs';
const env = {GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'harrysandhar01-web/growth-guys-growth10-static', GITHUB_REF: 'refs/heads/main', GITHUB_ACTOR: 'harrysandhar01-web', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123'};
const current = {code: 'GROWTH10', record_reference: 'growth10-checkout-date-20261217', verification_date: '2026-12-17'};
const receipt = {publication_status: 'live_publication_confirmed', code: 'GROWTH10', workflow_run_id: '123', record_reference: current.record_reference, verification_date: current.verification_date, confirmed_at: '2026-12-18T11:00:00Z', results: [{status: 'match'}]};
test('prepares existing IndexNow binding without inventing a merchant observation', () => {
  const result = prepare(receipt, current, env, 'b'.repeat(40));
  assert.equal(result.source_commit, env.GITHUB_SHA);
  assert.equal(result.projected_source_commit, 'b'.repeat(40));
  assert.equal(result.observed_at, null);
  assert.equal(result.daily_checkout_acceptance_claimed, false);
  assert.equal(result.verification_date, '2026-12-17');
});
for (const [name, change] of [
  ['wrong owner', {GITHUB_ACTOR: 'other'}],
  ['wrong repository', {GITHUB_REPOSITORY: 'harrysandhar01-web/growth-guys-vip10-static'}],
  ['non-native execution', {GITHUB_ACTIONS: 'false'}],
]) test('rejects ' + name, () => assert.throws(() => prepare(receipt, current, {...env, ...change}, 'b'.repeat(40)), /exact_owner_workflow_required/));
test('rejects changed confirmation date', () => assert.throws(() => prepare({...receipt, verification_date: '2026-12-18'}, current, env, 'b'.repeat(40)), /same_run_confirmed_owner_publication_required/));
test('rejects missing or failed live responses', () => {
  assert.throws(() => prepare({...receipt, results: []}, current, env, 'b'.repeat(40)), /same_run_confirmed_owner_publication_required/);
  assert.throws(() => prepare({...receipt, results: [{status: 'mismatch'}]}, current, env, 'b'.repeat(40)), /same_run_confirmed_owner_publication_required/);
});
test('native owner workflow authenticates IndexNow only after mandatory live publication gate', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/owner-attested-checkout-publish.yml', import.meta.url), 'utf8');
  const marker = '- name: Request existing IndexNow after synchronized live confirmation';
  const start = workflow.indexOf(marker);
  assert.ok(start > workflow.indexOf('- name: Require acceptance, projection, deployment and live-readback stages'));
  const step = workflow.slice(start, workflow.indexOf('\n      - name:', start + marker.length));
  assert.match(step, /env:\s+GH_TOKEN:\s*\$\{\{ github\.token \}\}/);
  assert.match(step, /node scripts\/submit-indexnow\.mjs/);
  assert.doesNotMatch(step, /continue-on-error|if:\s*always/);
});
