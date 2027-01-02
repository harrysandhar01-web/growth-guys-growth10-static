import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { requireLiveReceipt } from './check-publication-health.mjs';
const status = process.env.PUBLICATION_JOB_STATUS;
if (!['success', 'failure', 'cancelled', 'skipped'].includes(status)) throw new Error('invalid_publication_job_status');
const run = process.env.GITHUB_RUN_ID;
if (!/^\d+$/.test(run || '') || process.env.GITHUB_REPOSITORY !== 'harrysandhar01-web/growth-guys-growth10-static') throw new Error('execution_receipt_requires_exact_site_run');
const deployment = process.env.PUBLICATION_DEPLOYMENT_URL || null;
const readback = fs.existsSync('deployment-readback-receipt.json') ? JSON.parse(fs.readFileSync('deployment-readback-receipt.json', 'utf8')) : null;
let confirmed = false, gateError = null;
if (status === 'success') {
  try {
    requireLiveReceipt(readback, JSON.parse(fs.readFileSync('public/api/current-record.json')), {
      runId: run, runAttempt: process.env.GITHUB_RUN_ATTEMPT,
      sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    });
    confirmed = true;
  } catch (error) { gateError = error.message; }
}
const receipt = {schema_version: 1, site: 'GROWTH10', repository: process.env.GITHUB_REPOSITORY,
  workflow_run_id: run, workflow: process.env.GITHUB_WORKFLOW, event: process.env.GITHUB_EVENT_NAME,
  job_status: status, source_commit: execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(),
  deployment_url: deployment, public_readback_confirmed: confirmed, required_gate_error: gateError,
  daily_checkout_acceptance_claimed: false, recorded_at: new Date().toISOString(),
  scope: 'Workflow execution diagnostics only. Observation, validation, publication and read-back remain separate acceptance gates.'};
fs.mkdirSync('artifacts', {recursive: true});
fs.writeFileSync('artifacts/publication-execution-receipt.json', JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({site: receipt.site, job_status: status, public_readback_confirmed: receipt.public_readback_confirmed, daily_checkout_acceptance_claimed: false}));
if (gateError) { console.error(gateError); process.exitCode = 1; }
