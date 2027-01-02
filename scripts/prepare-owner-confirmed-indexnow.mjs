import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export function prepare(receipt, current, env, projectedCommit) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== 'harrysandhar01-web/growth-guys-growth10-static' || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_ACTOR !== 'harrysandhar01-web' || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') || !/^\d+$/.test(env.GITHUB_RUN_ID || '')) throw Error('exact_owner_workflow_required');
  if (receipt.publication_status !== 'live_publication_confirmed' || receipt.code !== 'GROWTH10' || current.code !== 'GROWTH10' || String(receipt.workflow_run_id) !== env.GITHUB_RUN_ID || receipt.record_reference !== current.record_reference || receipt.verification_date !== current.verification_date || !Number.isFinite(Date.parse(receipt.confirmed_at)) || !receipt.results?.length || receipt.results.some(result => result.status !== 'match')) throw Error('same_run_confirmed_owner_publication_required');
  if (!/^[a-f0-9]{40}$/.test(projectedCommit || '')) throw Error('actual_projected_commit_required');
  return {site: 'GROWTH10', canonical_origin: 'https://growthguysgrowth10.ca', publication_status: receipt.publication_status, source_commit: env.GITHUB_SHA, projected_source_commit: projectedCommit, source_commit_basis: 'authenticated workflow source code; projected_source_commit retains the actual generated publication commit', workflow_run_id: env.GITHUB_RUN_ID, current_record_reference: current.record_reference, observed_at: null, verification_date: current.verification_date, confirmed_at: receipt.confirmed_at, date_only_confirmation: true, daily_checkout_acceptance_claimed: false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const receipt = JSON.parse(fs.readFileSync('owner-checkout-readback-receipt.json'));
  const current = JSON.parse(fs.readFileSync('public/checkout-status.json'));
  const projectedCommit = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  fs.writeFileSync('deployment-readback-receipt.json', JSON.stringify(prepare(receipt, current, process.env, projectedCommit), null, 2) + '\n');
}
