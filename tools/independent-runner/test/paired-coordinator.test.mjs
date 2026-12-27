import assert from 'node:assert/strict';
import test from 'node:test';
import { PAIRED_COORDINATOR_POLICY, captureAttemptAllowed, executePairedLanes, publicationDuplicateAllowed, recoveryRoute } from '../lib/paired-coordinator.mjs';

test('paired coordinator runs VIP10 then GROWTH10 and isolates a failed lane', async () => {
  const seen = [];
  const result = await executePairedLanes({ dateKey: '2026-12-27', scheduledAt: '2026-12-28T04:01:00.000Z', executeLane: async site => {
    seen.push(site);
    if (site === 'vip10') throw new Error('validator_failed');
    return { accepted: true };
  }});
  assert.deepEqual(seen, ['vip10', 'growth10']);
  assert.equal(result.sites[0].status, 'failed');
  assert.equal(result.sites[1].status, 'completed');
  assert.equal(result.complete, false);
  assert.equal(result.timezone, 'America/Vancouver');
  assert.equal(result.sites[0].sequence, 1);
  assert.equal(result.sites[1].sequence, 2);
  assert.ok(Date.parse(result.sites[0].completedAt) >= Date.parse(result.sites[0].startedAt));
  assert.ok(Date.parse(result.sites[1].startedAt) >= Date.parse(result.sites[0].startedAt));
});

test('paired coordinator derives and validates the Vancouver business date from the schedule timestamp', async () => {
  const seen = [];
  const result = await executePairedLanes({ scheduledAt: '2026-12-28T04:01:00.000Z', executeLane: async (site, context) => {
    seen.push([site, context.dateKey, context.timezone]);
    return { accepted: true };
  }});
  assert.equal(result.dateKey, '2026-12-27');
  assert.deepEqual(seen, [['vip10', '2026-12-27', 'America/Vancouver'], ['growth10', '2026-12-27', 'America/Vancouver']]);
  await assert.rejects(() => executePairedLanes({ dateKey: '2026-12-28', scheduledAt: '2026-12-28T04:01:00.000Z', executeLane: async () => ({}) }), /paired_vancouver_date_mismatch/);
});

test('paired coordinator rejects silent lane omission', async () => {
  await assert.rejects(() => executePairedLanes({ dateKey: '2026-12-27', now: '2026-12-27T12:00:00.000Z', sites: ['growth10'], executeLane: async () => ({}) }), /paired_lane_scope_required/);
});

test('policy enforces seven captures and a five-minute GitHub-root escalation', () => {
  assert.equal(PAIRED_COORDINATOR_POLICY.captureAttempts, 7);
  assert.equal(PAIRED_COORDINATOR_POLICY.escalationAfterMs, 300000);
  assert.equal(captureAttemptAllowed(7), true);
  assert.equal(captureAttemptAllowed(8), false);
  assert.deepEqual(recoveryRoute({ blockedAt: '2026-12-27T04:01:00Z', now: '2026-12-27T04:05:59Z' }).route, 'automated-recovery');
  assert.deepEqual(recoveryRoute({ blockedAt: '2026-12-27T04:01:00Z', now: '2026-12-27T04:06:00Z' }).route, 'github-root-authenticated-owner');
  assert.deepEqual(recoveryRoute({ blockedAt: '2026-12-27T04:01:00Z', now: '2026-12-27T04:06:01Z', manualRouteFailed: true }).route, 'vip-build-task-my-browser');
});

test('duplicate publication protection does not block the next nightly observation', () => {
  assert.equal(publicationDuplicateAllowed({ publishedDateKey: '2026-12-27', observationDateKey: '2026-12-27' }), false);
  assert.equal(publicationDuplicateAllowed({ publishedDateKey: '2026-12-27', observationDateKey: '2026-12-28' }), true);
});

test('manual route remains a separate owner-authorized path', () => {
  assert.equal(PAIRED_COORDINATOR_POLICY.manualRoute, 'github-root-authenticated-owner');
  assert.equal(PAIRED_COORDINATOR_POLICY.fallbackRoute, 'vip-build-task-my-browser');
});
