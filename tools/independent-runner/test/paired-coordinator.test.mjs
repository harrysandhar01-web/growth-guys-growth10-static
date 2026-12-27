import assert from 'node:assert/strict';
import test from 'node:test';
import { PAIRED_COORDINATOR_POLICY, captureAttemptAllowed, executePairedLanes, publicationDuplicateAllowed, recoveryRoute } from '../lib/paired-coordinator.mjs';

test('paired coordinator runs GROWTH10 then VIP10 and isolates a failed lane', async () => {
  const seen = [];
  const result = await executePairedLanes({scheduledAt:'2026-12-28T04:01:00Z', checkLane, dateKey: '2026-12-27', executeLane: async site => {
    seen.push(site);
    if (site === 'growth10') throw new Error('validator_failed');
    return { site, dateKey, accepted: true };
  }});
  assert.deepEqual(seen, ['growth10', 'vip10']);
  assert.equal(result.sites[0].status, 'failed');
  assert.equal(result.sites[1].status, 'completed');
  assert.equal(result.complete, false);
});

test('policy enforces seven captures and a five-minute GitHub-root escalation', () => {
  assert.equal(PAIRED_COORDINATOR_POLICY.captureAttempts, 7);
  assert.equal(PAIRED_COORDINATOR_POLICY.escalationAfterMs, 300000);
  assert.equal(captureAttemptAllowed(7), true);
  assert.equal(captureAttemptAllowed(8), false);
  assert.deepEqual(recoveryRoute({ blockedAt: '2026-12-27T04:01:00Z', now: '2026-12-27T04:05:59Z' }).route, 'automated-recovery');
  assert.deepEqual(recoveryRoute({ blockedAt: '2026-12-27T04:01:00Z', now: '2026-12-27T04:06:00Z' }).route, 'github-root-authenticated-owner');
  assert.deepEqual(recoveryRoute({ blockedAt: '2026-12-27T04:01:00Z', now: '2026-12-27T04:06:01Z', manualRouteFailed: true }).route, 'retain-evidence-await-owner');
});

test('duplicate publication protection does not block the next nightly observation', () => {
  assert.equal(publicationDuplicateAllowed({ publishedDateKey: '2026-12-27', observationDateKey: '2026-12-27' }), false);
  assert.equal(publicationDuplicateAllowed({ publishedDateKey: '2026-12-27', observationDateKey: '2026-12-28' }), true);
});

test('manual route remains a separate owner-authorized path', () => {
  assert.equal(PAIRED_COORDINATOR_POLICY.manualRoute, 'github-root-authenticated-owner');
  assert.equal(PAIRED_COORDINATOR_POLICY.fallbackRoute, 'retain-evidence-await-owner');
});

const dateKey = '2026-12-27';
function checkLane(site, dateKey) {
  return {site, dateKey, accepted:false, pending:false, accessReady:true, hostVerified:true};
}
test('only eligible lanes start, in owner order even if supplied in reverse', async () => {
  for (const patch of [{pending:true},{accepted:true},{hostVerified:false},{accessReady:false},{dateKey:'2026-12-25'},{pending:undefined}]) {
    const calls=[];
    const result=await executePairedLanes({scheduledAt:'2026-12-28T04:01:00Z',dateKey,sites:['vip10','growth10'],
      checkLane:(site,date)=>({...checkLane(site,date),...(site==='growth10'?patch:{})}),
      executeLane:async site=>{calls.push(site); return {status:'success'};}});
    assert.deepEqual(calls,['vip10']);
    assert.equal(result.complete,false);
    assert.equal(result.sites[0].status,'skipped');
  }
});
test('denial stops both lanes, including when the executor throws', async () => {
  for(const execute of [()=>{throw Error('HTTP 403');},()=>({reason:'merchant_security_or_access_challenge'})]){
    const calls=[];
    const result=await executePairedLanes({scheduledAt:'2026-12-28T04:01:00Z',dateKey,checkLane,executeLane:site=>{calls.push(site);return execute();}});
    assert.deepEqual(calls,['growth10']);
    assert.deepEqual(result.sites.map(l=>l.status),['merchant_stop','merchant_stop']);
  }
});
test('sufficient rejected evidence selects manual publication immediately', async () => {
  const rejected={rejected:true,evidenceSufficient:true};
  const result=await executePairedLanes({scheduledAt:'2026-12-28T04:01:00Z',dateKey,checkLane,executeLane:site=>site==='growth10'?rejected:{site,dateKey,accepted:true}});
  assert.equal(result.sites[0].workflow,'owner-manual-publish.yml');
  assert.equal(result.sites[1].status,'completed');
  assert.equal(result.complete,false);
  assert.equal(recoveryRoute({...rejected,blockedAt:100,now:100}).route,PAIRED_COORDINATOR_POLICY.manualRoute);
});
test('reject duplicate or invalid lane requests before execution', async () => {
  for (const sites of [[],['vip10','vip10'],['unknown']]) await assert.rejects(executePairedLanes({scheduledAt:'2026-12-28T04:01:00Z',dateKey,sites}),/invalid_checkout_lanes/);
});

test('delayed execution uses nominal Vancouver date and cannot borrow another lane acceptance', async () => {
  const scheduledAt = '2026-12-28T04:01:00Z';
  const seen = [];
  const executeLane = async (site, context) => {
    seen.push([site, context.dateKey, context.timezone]);
    return {site:'growth10', dateKey, accepted:true};
  };
  const result = await executePairedLanes({scheduledAt, checkLane, executeLane});
  assert.deepEqual(seen, ['growth10','vip10'].map(site => [site,dateKey,'America/Vancouver']));
  assert.equal(result.complete,false);
  assert.equal(result.sites[1].status,'unconfirmed');
  assert.ok(Date.parse(result.sites[1].startedAt) >= Date.parse(result.sites[0].completedAt));
  await assert.rejects(executePairedLanes({scheduledAt,dateKey:'2026-12-28',checkLane,executeLane}), /date_mismatch/);
  assert.equal(seen.length,2);
});
