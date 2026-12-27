// Read-only preflight for the paired coordinator. The trusted site adapters
// retain authority over access, host, evidence, reservations and acceptance.
import { runNightlyPair } from '../tools/independent-runner/lib/paired-coordinator.mjs';
import { checkoutReplayBlocker } from '../tools/independent-runner/lib/github-site-recovery.mjs';
import { githubApi } from '../tools/independent-runner/lib/github-watchdog-storage.mjs';
import { SITES } from '../tools/independent-runner/lib/github-watchdog.mjs';
import { vancouverDateKey } from '../tools/independent-runner/lib/supervisor-window.mjs';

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
