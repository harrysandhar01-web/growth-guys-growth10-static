import { classifyBrowserFailure } from '../tools/independent-runner/lib/checkout-browser-health.mjs';
// Read-only preflight for the paired coordinator. The trusted site adapters
// retain authority over access, host, evidence, reservations and acceptance.
import { runNightlyPair } from '../tools/independent-runner/lib/paired-coordinator.mjs';
import { checkoutReplayBlocker, reserveSiteRecovery } from '../tools/independent-runner/lib/github-site-recovery.mjs';
import { githubApi } from '../tools/independent-runner/lib/github-watchdog-storage.mjs';
import { SITES } from '../tools/independent-runner/lib/github-watchdog.mjs';
import { vancouverDateKey, vancouverScheduledAt } from '../tools/independent-runner/lib/supervisor-window.mjs';

export function withOwnerInventory({checkLane, tokenFor, fetchPublic = fetch, apiFor = githubApi}) {
  if (typeof checkLane !== 'function' || typeof tokenFor !== 'function')
    throw Error('paired_inventory_adapters_required');
  return async (site, dateKey) => {
    if (!Object.hasOwn(SITES, site)) throw Error('unknown_owner_site');
    const state = await checkLane(site, dateKey);
    // Never promote a missing or negative assertion from the local adapter.
    if (state?.site !== site || state.dateKey !== dateKey || state.pending !== false ||
        state.accepted !== false || state.accessDenied === true) return state;
    const blocked = reason => ({...state, pending:true, inventoryReason:reason});
    try {
      const {origin, repository, code} = SITES[site];
      const api = apiFor(await tokenFor(site));
      const read = endpoint => {
        if (!endpoint.startsWith('repos/' + repository + '/')) throw Error('foreign_owner');
        return api(endpoint);
      };
      const url = new URL('/api/current-record.json', origin);
      url.searchParams.set('inventory', String(Date.now()));
      const response = await fetchPublic(url.href, {redirect:'error', cache:'no-store',
        signal:AbortSignal.timeout(10000)});
      if (response.status !== 200 || response.url !== url.href) return blocked('public_record_unconfirmed');
      const record = await response.json();
      if (record?.code !== code || typeof record.observed_at !== 'string' ||
          !/(Z|[+-]\d\d:\d\d)$/.test(record.observed_at)) return blocked('public_record_unconfirmed');
      if (vancouverDateKey(record.observed_at) >= dateKey) return blocked('current_or_newer_record');
      // This caller is not a scheduled owner checkpoint. Never exclude a run.
      const reason = await checkoutReplayBlocker(read, site, record, null, dateKey);
      return reason ? blocked(reason) : state;
    } catch {
      return blocked('owner_inventory_unconfirmed');
    }
  };
}

export function runInventoryCheckedPair({tokenFor, fetchPublic, apiFor, ...adapters}) {
  const checkLane = withOwnerInventory({checkLane:adapters.checkLane, tokenFor, fetchPublic, apiFor});
  return runNightlyPair({...adapters, checkLane});
}

// Opt-in only. No timer or dispatch. Trusted checkLane must independently
// verify the actual host and grant for this exact owner main revision.
// Use the existing missed-run-0 ref so watchdog and pair contend for one slot.
export function runReservedOwnerPair({tokenFor, apiFor = githubApi, fetchPublic,
    clock = () => new Date(), scheduledAt, checkLane: localCheck, executeReserved, verifyAcceptance}) {
  const checkLane = withOwnerInventory({tokenFor, apiFor, fetchPublic, checkLane:localCheck});
  async function reserveLane(site, {dateKey}) {
    const state = await checkLane(site, dateKey);
    if (state?.accessDenied === true || [state, state?.reason, state?.code].some(value =>
      classifyBrowserFailure(value)?.code === 'merchant_security_or_access_challenge')) return {accessDenied:true};
    const sha = state?.ownerRevision;
    if (state?.site !== site || state.dateKey !== dateKey || state.pending !== false ||
        state.accepted !== false || state.accessReady !== true || state.hostVerified !== true ||
        typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) return {allowed:false};
    const root = 'repos/' + SITES[site].repository + '/git/';
    const name = 'heads/automation-recovery/' + site + '/' + dateKey + '/missed-run-0';
    const main = root + 'ref/heads/main';
    const read = root + 'ref/' + name;
    const exact = (value, ref) => value?.ref === 'refs/' + ref &&
      value.object?.type === 'commit' && value.object.sha === sha;
    const start = Date.parse(scheduledAt);
    const end = Date.parse(vancouverScheduledAt(dateKey,{hour:21,minute:15}));
    try {
      const api = apiFor(await tokenFor(site));
      const scoped = async (endpoint, options) => {
        if (endpoint === read && !options) return api(read);
        if (endpoint !== root + 'refs' || options?.method !== 'POST' ||
            options.body?.ref !== 'refs/' + name || options.body.sha !== sha)
          throw Error('unexpected_owner_reservation');
        if (!exact(await api(main), 'heads/main')) throw Error('owner_revision_changed');
        const time = new Date(clock()).getTime();
        if (!(time >= start && time < end)) throw Error('reservation_window_closed');
        return api(endpoint, options);
      };
      const claim = await reserveSiteRecovery({api:scoped,profile:site,dateKey,kind:'missed-run',sourceRunId:'0',sha});
      if (!claim.allowed || !exact(await api(read),name) || !exact(await api(main),'heads/main'))
        return {allowed:false};
      return {site,dateKey,ref:claim.ref,ownerRevision:sha,allowed:true};
    } catch {
      // Do not retry an uncertain write, release a ref or expose API details.
      return {allowed:false};
    }
  }
  return runNightlyPair({scheduledAt,clock,checkLane,reserveLane,executeReserved,verifyAcceptance});
}
