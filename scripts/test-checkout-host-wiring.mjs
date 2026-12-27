import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('checkout receives the same image selected by the validated hosted route', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/automated-checkout-accept.yml', import.meta.url), 'utf8');
  const capture = workflow.split('\n  capture-and-accept:\n')[1];
  assert.ok(capture.includes('    runs-on: ${{ fromJSON(needs.timing.outputs.runs_on) }}\n'));
  const step = capture.split('\n      - ').find(block =>
    block.includes('run: node tools/independent-runner/scripts/execute-checkout-with-recovery.mjs'));
  assert.ok(step, 'checkout step missing');
  assert.ok(step.includes("          APPROVED_RUNNER_IMAGE: ${{ needs.timing.outputs.access_ready == 'true' && runner.environment == 'github-hosted' && fromJSON(needs.timing.outputs.runs_on)[0] || '' }}\n"),
    'pass the selected label only for an authorized GitHub-hosted job');
  const hostGuard = capture.split('\n      - ').find(block => block.includes('manual-live-identity.mjs verify-host'));
  assert.equal(workflow.match(/APPROVED_RUNNER_IMAGE:/g)?.length, hostGuard ? 2 : 1);
  if (hostGuard) {
    assert.ok(hostGuard.includes("          APPROVED_RUNNER_IMAGE: ${{ needs.timing.outputs.access_ready == 'true' && runner.environment == 'github-hosted' && fromJSON(needs.timing.outputs.runs_on)[0] || '' }}\n"));
    assert.ok(capture.indexOf('manual-live-identity.mjs verify-host') < capture.indexOf('      - name: Install independently hosted anonymous browser'));
  }
});

if (process.env.GITHUB_ACTIONS === 'true') {
  test('GitHub supplies the actual host fields used by the checkout policy', () => {
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
    assert.equal(process.env.RUNNER_OS, 'Linux');
    assert.equal(process.env.RUNNER_ARCH, 'X64');
    assert.ok(process.env.RUNNER_NAME);
  });
}

import os from 'node:os';
import path from 'node:path';
import { retainScreenshot } from '../tools/independent-runner/lib/checkout-runner-integrity.mjs';
import { captureAttemptAllowed } from '../tools/independent-runner/lib/supervisor-policy.mjs';
import { testPng } from '../tools/independent-runner/test/fixtures/screenshot-png.mjs';

for (const [scenario, success, expected] of [
  ['first valid capture', 1, 1],
  ['six transient failures', 7, 7],
  ['exhausted budget', 8, 7],
  ['security challenge', null, 1]
]) test('GROWTH10 same-page screenshots stop after ' + scenario, async t => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/automated-checkout-accept.yml', import.meta.url), 'utf8');
  const capture = workflow.split('\n  capture-and-accept:\n')[1];
  const maxAttempts = Number(capture.match(/^      SCREENSHOT_RETRIES: '(\d+)'$/m)?.[1]);
  assert.equal(maxAttempts, 7);
  assert.match(capture, /^      SITE_ATTEMPT_LIMIT: '6'$/m);
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'growth10-capture-'));
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  let calls = 0;
  const attempts = [];
  const page = {
    async screenshot({ path: file }) {
      calls++;
      assert.equal(attempts.at(-1), calls);
      if (success === null) throw Error('security_challenge');
      if (calls < success) throw Error('temporary screenshot timeout');
      fs.writeFileSync(file, testPng());
    }
  };
  const result = retainScreenshot({ page, outputRoot, maxAttempts, allowed: captureAttemptAllowed,
    onAttempt: n => attempts.push(n), log() {}, delay: async () => {} });
  if (success === null) await assert.rejects(result, /security_challenge/);
  else if (success > maxAttempts) assert.equal(await result, null);
  else assert.equal((await result).path, path.join(outputRoot, 'checkout-' + success + '.png'));
  assert.equal(calls, expected);
  assert.equal(attempts.length, expected);
});
