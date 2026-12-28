import { SUPERVISOR_POLICY } from './supervisor-policy.mjs';
import { validBusinessDate, vancouverDateKey, vancouverScheduledAt } from './supervisor-window.mjs';
import { merchantBlocked, classifyBrowserFailure } from './checkout-browser-health.mjs';

export const PAIRED_COORDINATOR_POLICY = Object.freeze({
  timezone: 'America/Vancouver',
  start: '21:01',
  deadline: '21:15',
  sites: SUPERVISOR_POLICY.verificationWindow.pairedSites,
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

export { denied as merchantAccessDenied };
function denied(value) {
  // A timeout can wrap a merchant denial. Use the capture classifier before
  // treating failures as site-local and proceeding to the other checkout.
  const seen = new Set();
  for (let error = value; error != null && !seen.has(error); error = error.cause) {
    seen.add(error);
    if (classifyBrowserFailure(error)?.code === 'merchant_security_or_access_challenge' ||
        explicitDenial(error)) return true;
  }
  return false;
}

function explicitDenial(value) {
  return value?.accessDenied === true || merchantBlocked(Number(value?.statusCode ?? value?.status ?? value?.response?.status),
    [value?.message, value?.reason, value?.code, typeof value === 'string' ? value : ''].join(' ')) ||
    /security_or_access_challenge|http[_ :]+(?:401|403|429)|forbidden|access_denied/i.test(
      [value?.code, value?.reason, value?.message, value?.status, typeof value === 'string' ? value : ''].join(' '));
}

// The caller owns the atomic reservation and the existing per-site runner.
// Never interpret a resolved callback or a green job as checkout acceptance.
export async function executePairedLanes({ dateKey: requestedDate, scheduledAt, now, executeLane, checkLane, sites = orderedLanes() }) {
  const dateKey = resolvePairedDateKey({dateKey: requestedDate, scheduledAt, now});
  const timezone = PAIRED_COORDINATOR_POLICY.timezone;
  const order = orderedLanes();
  if (!Array.isArray(sites) || !sites.length || sites.length !== new Set(sites).size ||
      sites.some(site => !order.includes(site))) throw Error('invalid_checkout_lanes');
  if (sites.length !== order.length) throw Error('paired_lane_scope_required');
  if (typeof executeLane !== 'function' || typeof checkLane !== 'function') throw Error('paired_lane_callbacks_required');
  const results = [];
  // Inventory both sites before starting either. Recheck VIP after GROWTH10
  // because a scheduled or manual job may have claimed it in the meantime.
  const checks = await Promise.allSettled(order.map(async site => checkLane(site, dateKey)));
  let stopped = checks.some(check => denied(check.status === 'fulfilled' ? check.value : check.reason));
  function eligible(state, site) {
    return state?.site === site && state.dateKey === dateKey && state.pending === false &&
      state.accepted === false && state.accessReady === true && state.hostVerified === true;
  }
  for (const [index, site] of order.entries()) {
    const lane = { site, sequence: index + 1 };
    results.push(lane);
    try {
      if (stopped) { lane.status = 'merchant_stop'; continue; }
      if (!eligible(checks[index].value, site)) { lane.status = 'skipped'; continue; }
      if (index > 0) {
        const fresh = await checkLane(site, dateKey);
        if (denied(fresh)) { stopped = true; lane.status = 'merchant_stop'; continue; }
        if (!eligible(fresh, site)) { lane.status = 'skipped'; continue; }
      }
      lane.startedAt = new Date().toISOString();
      const result = await executeLane(site, { dateKey, timezone, sequence: lane.sequence });
      stopped = denied(result);
      if (stopped) { lane.status = 'merchant_stop'; continue; }
      lane.result = result;
      lane.status = result?.accepted === true ? 'completed' : 'unconfirmed';
      if (result?.accepted !== true && result?.rejected === true && result.evidenceSufficient === true) {
        lane.status = 'manual_publication_required';
        lane.workflow = 'owner-manual-publish.yml';
      }
    } catch (error) {
      stopped = denied(error);
      lane.status = stopped ? 'merchant_stop' : 'failed';
    } finally {
      if (lane.startedAt) lane.completedAt = new Date().toISOString();
    }
  }
  return { dateKey, timezone, scheduledAt: scheduledAt ?? null, sites: results, complete: results.every(item => item.status === 'completed') };
}

export function recoveryRoute({ blockedAt, now = Date.now(), manualRouteFailed = false, rejected = false, evidenceSufficient = false }) {
  const blocked = new Date(blockedAt).getTime();
  const current = new Date(now).getTime();
  if (!Number.isFinite(blocked) || !Number.isFinite(current) || current < blocked) throw new Error('invalid_blockage_timestamps');
  if (manualRouteFailed) return { route: PAIRED_COORDINATOR_POLICY.fallbackRoute, elapsedMs: current - blocked };
  if ((rejected === true && evidenceSufficient === true) || current - blocked >= PAIRED_COORDINATOR_POLICY.escalationAfterMs) {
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

// A scheduled driver must bind both lanes to one nominal window. The site
// adapter owns durable reservations, host checks and exact-stage recovery.
export async function runNightlyPair({ scheduledAt, clock = () => new Date(), checkLane,
  reserveLane, executeReserved, verifyAcceptance, publishManual }) {
  const dateKey = vancouverDateKey(scheduledAt);
  if (vancouverScheduledAt(dateKey) !== new Date(scheduledAt).toISOString())
    throw Error('paired_2101_schedule_required');
  const start = Date.parse(scheduledAt);
  const end = Date.parse(vancouverScheduledAt(dateKey, {hour:21, minute:15}));
  const inWindow = time => time >= start && time < end;
  // Lane preparation includes reservation I/O. Adapter entry is separate
  // from both preparation and evidence of an actual merchant observation.
  const adapterStarts = new Map();
  if (![checkLane, reserveLane, executeReserved, verifyAcceptance].every(fn => typeof fn === 'function'))
    throw Error('paired_site_adapters_required');
  // Start the owner-only handoff immediately, but do not hold the next
  // checkout behind GitHub I/O. Merchant work and denial checks stay serial.
  const handoffs = [];
  const verifications = new Map();
  const report = await executePairedLanes({dateKey, scheduledAt, checkLane, async executeLane(site, context) {
    if (!inWindow(new Date(clock()).getTime())) return {reason:'outside_start_window'};
    const reservation = await reserveLane(site, context);
    if (denied(reservation)) return {accessDenied:true};
    if (reservation?.allowed !== true || reservation.site !== site || reservation.dateKey !== dateKey ||
        typeof reservation.ref !== 'string' || !reservation.ref.trim()) return {reason:'reservation_unconfirmed'};
    const entry = new Date(clock()).getTime();
    if (!inWindow(entry)) return {reason:'reservation_outside_window'};
    adapterStarts.set(site, entry);
    const result = await executeReserved(site, {...context, reservation, scheduledAt,
      maxCaptureAttempts: PAIRED_COORDINATOR_POLICY.captureAttempts});
    if (denied(result)) return {accessDenied:true};
    if (result?.profileId !== site || result.code !== site.toUpperCase() || result.dateKey !== dateKey)
      return {reason:'wrong_site_or_cycle'};
    if (result.pending === true) return {reason:'checkout_pending'};
    if (result.rejected === true) {
      if (result.accepted === true) return {reason:'conflicting_checkout_state'};
      const response = {rejected:true, evidenceSufficient:result.evidenceSufficient === true};
      if (response.evidenceSufficient && typeof publishManual === 'function') {
        handoffs.push((async () => {
          try {
            response.manualHandoff = await publishManual(site, {...reservation});
          } catch {
            response.manualHandoff = 'claim_or_dispatch_uncertain_no_retry';
          }
        })());
      }
      return response;
    }
    if (result.accepted !== true || !result.observedAt || !/^[a-f0-9]{64}$/.test(result.packageSha256 || ''))
      return {reason:'acceptance_unconfirmed'};
    const observed = Date.parse(result.observedAt);
    if (!(observed >= start && observed < end && observed <= new Date(clock()).getTime()) ||
        vancouverDateKey(result.observedAt) !== dateKey) return {reason:'invalid_observation_time'};
    // Merchant access checks are complete. The independent verifier reads
    // only this site's retained evidence and GitHub metadata. Keep the claim
    // unconfirmed until its own verification finishes, even if VIP finishes first.
    verifications.set(site, (async () => {
      try {
        return await verifyAcceptance(site, {...reservation}, {...result}) === true;
      } catch {
        return false;
      }
    })());
    return {accepted:false};
  }});
  for (const lane of report.sites) {
    const entry = adapterStarts.get(lane.site);
    lane.adapterStartedAt = entry === undefined ? null : new Date(entry).toISOString();
    lane.adapterDelayMs = entry === undefined ? null : entry - start;
    if (lane.status !== 'unconfirmed' || !verifications.has(lane.site)) continue;
    if (await verifications.get(lane.site)) {
      lane.result.accepted = true;
      lane.status = 'completed';
    }
  }
  await Promise.all(handoffs);
  // A handoff may already hold a durable claim. Never tell an operator to
  // dispatch again or count a GitHub request as a verified publication.
  for (const lane of report.sites) {
    if (lane.status !== 'manual_publication_required' || !Object.hasOwn(lane.result, 'manualHandoff')) continue;
    switch (lane.result.manualHandoff) {
      case 'dispatch_requested_publication_unconfirmed':
        lane.status = 'manual_publication_requested';
        break;
      case 'claim_unconfirmed':
      case 'claim_or_dispatch_uncertain_no_retry':
        lane.status = 'manual_publication_unconfirmed_no_retry';
        break;
      case 'owner_checkout_or_publication_pending':
      case 'existing_or_newer_record':
        lane.status = lane.result.manualHandoff;
        break;
      default:
        lane.status = 'manual_publication_reconciliation_required';
    }
  }
  report.complete = report.sites.every(lane => lane.status === 'completed');
  return report;
}
