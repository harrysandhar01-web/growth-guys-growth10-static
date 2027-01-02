import {boundedOwnerRead} from './paired-read.mjs';
import {execFile} from 'node:child_process';
import {manualClaimAbsent,manualHandoff,stagedSubmissionReader} from './paired-manual-publication.mjs';
import {ownerEvidenceReader} from './paired-evidence-reader.mjs';
import { AUTOMATED_ACCEPTANCE, checkAutomatedSourceMetadata } from './verify-automated-source.mjs';
import { classifyBrowserFailure } from '../tools/independent-runner/lib/checkout-browser-health.mjs';
// Read-only preflight for the paired coordinator. The trusted site adapters
// retain authority over access, host, evidence, reservations and acceptance.
import { runNightlyPair } from '../tools/independent-runner/lib/paired-coordinator.mjs';
import { checkoutReplayBlocker, reserveSiteRecovery } from '../tools/independent-runner/lib/github-site-recovery.mjs';
import { githubApi } from '../tools/independent-runner/lib/github-watchdog-storage.mjs';
import { SITES } from '../tools/independent-runner/lib/github-watchdog.mjs';
import { businessDate, captureAt, vancouverDateKey, vancouverScheduledAt } from '../tools/independent-runner/lib/supervisor-window.mjs';

// Use the existing endpoint, redaction and retry policies. Only paired callers
// need concurrent CLI reads while the other site's handoff is outstanding.
export function pairedGithubApi(token, launch = execFile, signal) {
  return githubApi(token, {execute(command, args, {input, encoding, env, timeout, maxBuffer}) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const child = launch(command, args, {signal, encoding:encoding ?? 'buffer', env, timeout, maxBuffer},
        (error, stdout, stderr) => {
          if (error) reject(Object.assign(error, {stderr}));
          else resolve(stdout);
        });
      child.stdin.on('error', reject);
      child.stdin.end(input);
    });
  }});
}

export function withOwnerInventory({checkLane, tokenFor, fetchPublic = fetch, apiFor = pairedGithubApi}) {
  if (typeof checkLane !== 'function' || typeof tokenFor !== 'function')
    throw Error('paired_inventory_adapters_required');
  return async (site, dateKey) => {
    if (!Object.hasOwn(SITES, site)) throw Error('unknown_owner_site');
    const state = await checkLane(site, dateKey);
    // Never promote a missing or negative assertion from the local adapter.
    if (state?.site !== site || state.dateKey !== dateKey || state.pending !== false ||
        state.accepted !== false || state.accessDenied === true) return state;
    const blocked = reason => ({...state, pending:true, inventoryReason:reason});
    // Bound the whole read-only inventory, including token lookup and retries.
    // Never race a merchant decision, reservation or publication write.
    const controller = new AbortController();
    const {signal} = controller;
    const inspect = async () => {
      const {origin, repository, code} = SITES[site];
      const token = await tokenFor(site);
      signal.throwIfAborted();
      const api = apiFor === pairedGithubApi ? pairedGithubApi(token, execFile, signal) : apiFor(token);
      const read = endpoint => {
        signal.throwIfAborted();
        if (!endpoint.startsWith('repos/' + repository + '/')) throw Error('foreign_owner');
        return api(endpoint);
      };
      const url = new URL('/api/current-record.json', origin);
      url.searchParams.set('inventory', String(Date.now()));
      const response = await fetchPublic(url.href, {redirect:'error', cache:'no-store',
        signal:AbortSignal.any([signal, AbortSignal.timeout(10000)])});
      if (response.status !== 200 || response.url !== url.href) return blocked('public_record_unconfirmed');
      const record = await response.json();
      if (record?.code !== code || typeof record.observed_at !== 'string' ||
          !/(Z|[+-]\d\d:\d\d)$/.test(record.observed_at)) return blocked('public_record_unconfirmed');
      if (businessDate(record.observed_at) >= dateKey) return blocked('current_or_newer_record');
      // This caller is not a scheduled owner checkpoint. Never exclude a run.
      const reason = await checkoutReplayBlocker(read, site, record, null, dateKey);
      if (reason) return blocked(reason);
      // Pending jobs disappear before the accepted file advances. A terminal
      // attempt may have retained evidence even after failure or cancellation.
      const since = captureAt(dateKey).replace('.000Z','Z');
      const history = await read('repos/'+repository+'/actions/runs?branch=main&per_page=100&created='+
        encodeURIComponent('>='+since));
      if (!Array.isArray(history?.workflow_runs) || history.total_count !== history.workflow_runs.length ||
          history.total_count > 100) return blocked('due_run_inventory_incomplete');
      for (const run of history.workflow_runs) {
        if (typeof run?.path !== 'string' || !run.path.startsWith('.github/workflows/'))
          return blocked('due_run_identity_unconfirmed');
        if (/^\.github\/workflows\/(?:automated-checkout-|owner-(?:checkout-|manual-publish|attested-checkout-|publish-current-))/.test(run.path))
          return blocked('due_run_exists_reconcile_original');
      }
      return {...state, inventoryReason:'missing_due_run'};
    };
    let timer;
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => {
        resolve(blocked('owner_inventory_timeout'));
        controller.abort();
      }, 12000);
    });
    try {
      return await Promise.race([inspect(), timeout]);
    } catch {
      return blocked('owner_inventory_unconfirmed');
    } finally {
      clearTimeout(timer);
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
export function runReservedOwnerPair({tokenFor, apiFor = pairedGithubApi, fetchPublic,
    clock = () => new Date(), scheduledAt, checkLane: localCheck, executeReserved, submissionDirectory,
    readManualSubmission, ownerDescriptorDirectory, readOwnerPackage, readOwnerDescriptor, ownerWorkspaces, readVerifiedEvidence = ownerEvidenceReader(ownerWorkspaces)}) {
  if (typeof readVerifiedEvidence !== 'function') throw Error('paired_evidence_reader_required');
  const verifyAcceptance = pairedAcceptanceVerifier({readVerifiedEvidence,tokenFor,apiFor,clock});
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
    const end = Date.parse(captureAt(dateKey,15));
    try {
      const api = apiFor(await boundedOwnerRead(tokenFor(site)));
      const scoped = async (endpoint, options) => {
        if (endpoint === read && !options) return boundedOwnerRead(api(read));
        if (endpoint !== root + 'refs' || options?.method !== 'POST' ||
            options.body?.ref !== 'refs/' + name || options.body.sha !== sha)
          throw Error('unexpected_owner_reservation');
        if (!await manualClaimAbsent(api,site,dateKey)) throw Error('manual_publication_reserved');
        if (!exact(await boundedOwnerRead(api(main)), 'heads/main')) throw Error('owner_revision_changed');
        const time = new Date(clock()).getTime();
        if (!(time >= start && time < end)) throw Error('reservation_window_closed');
        return api(endpoint, options);
      };
      const claim = await reserveSiteRecovery({api:scoped,profile:site,dateKey,kind:'missed-run',sourceRunId:'0',sha});
      if (!claim.allowed || !exact(await boundedOwnerRead(api(read)),name) || !exact(await boundedOwnerRead(api(main)),'heads/main'))
        return {allowed:false};
      // The atomic ref excludes other recovery workers. Check independent
      // owner jobs and public evidence once more without rejecting our own ref.
      // Retain this claim on uncertainty, including a job arriving during POST.
      const latest = await checkLane(site,dateKey);
      if (latest?.accessDenied === true || [latest, latest?.reason, latest?.code].some(value =>
        classifyBrowserFailure(value)?.code === 'merchant_security_or_access_challenge')) return {accessDenied:true};
      if (latest?.site!==site || latest.dateKey!==dateKey || latest.ownerRevision!==sha ||
          latest.hostVerified!==true || latest.accessReady!==true || latest.accepted!==false ||
          !await manualClaimAbsent(api,site,dateKey)) return {allowed:false};
      if (latest.pending !== false || latest.inventoryReason !== 'missing_due_run' ||
          !exact(await boundedOwnerRead(api(main)),'heads/main')) return {allowed:false};
      return {site,dateKey,ref:claim.ref,ownerRevision:sha,allowed:true};
    } catch {
      // Do not retry an uncertain write, release a ref or expose API details.
      return {allowed:false};
    }
  }
  // Never allow a writable retained descriptor to authorize a protected handoff.
  if (readOwnerPackage!==undefined || readOwnerDescriptor!==undefined) throw Error('ambiguous_owner_reader');
  if (ownerDescriptorDirectory!==undefined) {
    if (!submissionDirectory || typeof ownerDescriptorDirectory!=='string' ||
        ownerDescriptorDirectory===submissionDirectory || readManualSubmission!==undefined)
      throw Error('ambiguous_owner_reader');
    readManualSubmission=stagedSubmissionReader(ownerDescriptorDirectory,{protectedInput:true});
  } else if (submissionDirectory && readManualSubmission===undefined) {
    readManualSubmission=stagedSubmissionReader(submissionDirectory);
  }
  const publishManual = typeof readManualSubmission === 'function'
    ? manualHandoff({ownerWorkspaces,retentionDirectory:ownerDescriptorDirectory!==undefined?submissionDirectory:undefined,readManualSubmission,tokenFor,apiFor,fetchPublic,clock}) : undefined;
  return runNightlyPair({scheduledAt,clock,checkLane,reserveLane,executeReserved,verifyAcceptance,publishManual});
}

// The trusted reader returns the two independent outputs of the existing
// owner verifier for this reservation. Never obtain them from executeReserved.
export function pairedAcceptanceVerifier({readVerifiedEvidence, tokenFor, apiFor = pairedGithubApi, clock = () => new Date()}) {
  return async (site, reservation, result) => {
    const controller=new AbortController();
    const {signal}=controller;
    const verify=async()=>{

      const {repository,code} = SITES[site];
      const {ownerRevision, dateKey, ref} = reservation;
      if (reservation.site !== site || reservation.allowed !== true ||
          ref !== 'refs/heads/automation-recovery/'+site+'/'+dateKey+'/missed-run-0' ||
          result.profileId !== site || result.code !== code || result.dateKey !== dateKey ||
          result.accepted !== true || result.rejected === true) return false;
      const {receipt, source} = await readVerifiedEvidence(site, {...reservation});
      signal.throwIfAborted();
      const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
      if (source.schemaVersion !== 2 || source.status !== 'authenticated_automated_source_verified' ||
          source.owner !== 'harrysandhar01-web' || source.repository !== repository ||
          source.code !== code || source.profile !== site || source.publicationAuthorized !== false ||
          source.sourceWorkflowPath !== AUTOMATED_ACCEPTANCE.workflowPath ||
          source.sourceRevision !== ownerRevision || receipt.acceptance_source_revision !== ownerRevision ||
          typeof source.sourceRunId !== 'string' || !/^[1-9][0-9]*$/.test(source.sourceRunId) ||
          source.sourceRunId !== String(receipt.acceptance_workflow_run_id) ||
          source.sourceRunId !== String(result.sourceRunId) ||
          typeof source.eventKey !== 'string' || !source.eventKey.startsWith(site+'-') ||
          source.eventKey !== receipt.event_key || source.eventKey !== result.eventKey ||
          !digest(source.packageSha256) || source.packageSha256 !== result.packageSha256 ||
          source.packageSha256 !== receipt.package_sha256 ||
          source.packageSha256 !== receipt.official_validation_package_sha256 ||
          !digest(receipt.screenshot_sha256) || receipt.screenshot_sha256 !== result.screenshotSha256 ||
          !digest(source.artifactSha256) || source.observedAt !== result.observedAt ||
          source.observedAt !== receipt.observed_at) return false;
      const observed = Date.parse(source.observedAt);
      const accepted = Date.parse(receipt.accepted_at);
      const verified = Date.parse(source.verifiedAt);
      if (new Date(observed).toISOString() !== source.observedAt ||
          new Date(accepted).toISOString() !== receipt.accepted_at ||
          new Date(verified).toISOString() !== source.verifiedAt ||
          !(observed >= Date.parse(captureAt(dateKey)) &&
            observed < Date.parse(captureAt(dateKey,15)) &&
            observed <= accepted && accepted <= verified && verified <= new Date(clock()).getTime())) return false;
      const token=await tokenFor(site);
      signal.throwIfAborted();
      const api=apiFor===pairedGithubApi ? pairedGithubApi(token,execFile,signal) : apiFor(token);
      const endpoint = 'repos/'+repository+'/actions/runs/'+source.sourceRunId;
      const run = await api(endpoint);
      signal.throwIfAborted();
      const evening = vancouverDateKey(captureAt(dateKey));
      const created = Date.parse(run.created_at);
      if (run.event !== 'schedule' || !(Date.parse(vancouverScheduledAt(evening)) <= created && created <= observed)) return false;
      const artifacts = await api(endpoint+'/artifacts?per_page=100');
      signal.throwIfAborted();
      const artifact = checkAutomatedSourceMetadata({run,artifacts,receipt,profile:site,repository,currentRevision:ownerRevision});
      return artifact.id === source.artifactId && artifact.digest === 'sha256:'+source.artifactSha256;
    };
    try { return await boundedOwnerRead(verify()); }
    catch { return false; }
    finally { controller.abort(); }
  };
}
