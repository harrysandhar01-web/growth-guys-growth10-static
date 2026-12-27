import { validBusinessDate, vancouverDateKey } from './supervisor-window.mjs';

export const PAIRED_COORDINATOR_POLICY = Object.freeze({
  timezone: 'America/Vancouver',
  start: '21:01',
  deadline: '21:15',
  sites: Object.freeze(['vip10', 'growth10']),
  captureAttempts: 7,
  escalationAfterMs: 5 * 60 * 1000,
  manualRoute: 'github-root-authenticated-owner',
  fallbackRoute: 'vip-build-task-my-browser',
  noPurchase: true,
});

export function orderedLanes() {
  return [...PAIRED_COORDINATOR_POLICY.sites];
}

export function resolvePairedDateKey({ dateKey, scheduledAt, now = new Date() } = {}) {
  const timestamp = scheduledAt ?? now;
  const derived = vancouverDateKey(timestamp);
  if (dateKey === undefined) return derived;
  validBusinessDate(dateKey);
  if (dateKey !== derived) throw new Error('paired_vancouver_date_mismatch');
  return dateKey;
}

export async function executePairedLanes({ dateKey, scheduledAt, now = new Date(), executeLane, sites = orderedLanes() }) {
  const resolvedDateKey = resolvePairedDateKey({ dateKey, scheduledAt, now });
  if (typeof executeLane !== 'function') throw new Error('paired_lane_executor_required');
  if (JSON.stringify(sites) !== JSON.stringify(orderedLanes())) throw new Error('paired_lane_scope_required');
  const results = [];
  for (const site of sites) {
    const startedAt = new Date().toISOString();
    const sequence = results.length + 1;
    try {
      const result = await executeLane(site, { dateKey: resolvedDateKey, timezone: PAIRED_COORDINATOR_POLICY.timezone, sequence });
      results.push({ site, sequence, startedAt, completedAt: new Date().toISOString(), status: 'completed', result });
    } catch (error) {
      results.push({ site, sequence, startedAt, completedAt: new Date().toISOString(), status: 'failed', error: String(error?.message || error) });
    }
  }
  return { dateKey: resolvedDateKey, timezone: PAIRED_COORDINATOR_POLICY.timezone, scheduledAt: scheduledAt ?? null, sites: results, complete: results.every(item => item.status === 'completed') };
}

export function recoveryRoute({ blockedAt, now = Date.now(), manualRouteFailed = false }) {
  const blocked = new Date(blockedAt).getTime();
  const current = new Date(now).getTime();
  if (!Number.isFinite(blocked) || !Number.isFinite(current) || current < blocked) throw new Error('invalid_blockage_timestamps');
  if (manualRouteFailed) return { route: PAIRED_COORDINATOR_POLICY.fallbackRoute, elapsedMs: current - blocked };
  if (current - blocked >= PAIRED_COORDINATOR_POLICY.escalationAfterMs) {
    return { route: PAIRED_COORDINATOR_POLICY.manualRoute, elapsedMs: current - blocked };
  }
  return { route: 'automated-recovery', elapsedMs: current - blocked };
}

export function captureAttemptAllowed(attempt) {
  return Number.isInteger(attempt) && attempt >= 1 && attempt <= PAIRED_COORDINATOR_POLICY.captureAttempts;
}

export function publicationDuplicateAllowed({ publishedDateKey, observationDateKey }) {
  return publishedDateKey !== observationDateKey;
}
