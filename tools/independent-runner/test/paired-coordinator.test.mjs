import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {retainScreenshot} from '../lib/checkout-runner-integrity.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PAIRED_COORDINATOR_POLICY, captureAttemptAllowed, executePairedLanes, publicationDuplicateAllowed, recoveryRoute } from '../lib/paired-coordinator.mjs';

test('paired coordinator runs GROWTH10 then VIP10 and isolates a failed lane', async () => {
  const seen = [];
  const result = await executePairedLanes({ checkLane, dateKey: '2026-12-27', scheduledAt: '2026-12-28T04:01:00.000Z', executeLane: async site => {
    seen.push(site);
    if (site === 'growth10') throw new Error('validator_failed');
    return { accepted: true };
  }});
  assert.deepEqual(seen, ['growth10', 'vip10']);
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
  const result = await executePairedLanes({ checkLane, scheduledAt: '2026-12-28T04:01:00.000Z', executeLane: async (site, context) => {
    seen.push([site, context.dateKey, context.timezone]);
    return { accepted: true };
  }});
  assert.equal(result.dateKey, '2026-12-27');
  assert.deepEqual(seen, [['growth10', '2026-12-27', 'America/Vancouver'], ['vip10', '2026-12-27', 'America/Vancouver']]);
  await assert.rejects(() => executePairedLanes({ checkLane, dateKey: '2026-12-28', scheduledAt: '2026-12-28T04:01:00.000Z', executeLane: async () => ({}) }), /paired_vancouver_date_mismatch/);
});

test('paired coordinator rejects silent lane omission', async () => {
  await assert.rejects(() => executePairedLanes({ checkLane, dateKey: '2026-12-27', now: '2026-12-27T12:00:00.000Z', sites: ['growth10'], executeLane: async () => ({}) }), /paired_lane_scope_required/);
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

const scheduledAt = "2026-12-28T04:01:00.000Z";
const dateKey = '2026-12-27';
function checkLane(site, dateKey) {
  return {site, dateKey, accepted:false, pending:false, accessReady:true, hostVerified:true};
}
test('only eligible lanes start, in owner order even if supplied in reverse', async () => {
  for (const patch of [{pending:true},{accepted:true},{hostVerified:false},{accessReady:false},{dateKey:'2026-12-25'},{pending:undefined}]) {
    const calls=[];
    const result=await executePairedLanes({scheduledAt,dateKey,sites:['vip10','growth10'],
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
    const result=await executePairedLanes({scheduledAt,dateKey,checkLane,executeLane:site=>{calls.push(site);return execute();}});
    assert.deepEqual(calls,['growth10']);
    assert.deepEqual(result.sites.map(l=>l.status),['merchant_stop','merchant_stop']);
  }
});
test('sufficient rejected evidence selects manual publication immediately', async () => {
  const rejected={rejected:true,evidenceSufficient:true};
  const result=await executePairedLanes({scheduledAt,dateKey,checkLane,executeLane:site=>site==='growth10'?rejected:{accepted:true}});
  assert.equal(result.sites[0].workflow,'owner-manual-publish.yml');
  assert.equal(result.sites[1].status,'completed');
  assert.equal(result.complete,false);
  assert.equal(recoveryRoute({...rejected,blockedAt:100,now:100}).route,PAIRED_COORDINATOR_POLICY.manualRoute);
});
test('reject duplicate or invalid lane requests before execution', async () => {
  for (const sites of [[],['vip10','vip10'],['unknown']]) await assert.rejects(executePairedLanes({scheduledAt,dateKey,sites}),/invalid_checkout_lanes/);
});

test('inventory precedes checkout and a new VIP claim prevents duplicate execution', async () => {
  const calls = [];
  const report = await executePairedLanes({ scheduledAt, now:'2026-12-28T11:03:25Z',
    checkLane(site, date) {
      calls.push('check ' + site);
      return {...checkLane(site,date), pending:calls.includes('run growth10')};
    },
    executeLane(site) {calls.push('run ' + site); return {accepted:true};}
  });
  assert.deepEqual(calls,['check growth10','check vip10','run growth10','check vip10']);
  assert.equal(report.dateKey,'2026-12-27');
  assert.equal(report.sites[1].status,'skipped');
  assert.equal(report.complete,false);
});

test('known VIP denial stops both sites before first merchant action', async () => {
  const report = await executePairedLanes({scheduledAt,
    checkLane:(site,date)=>site==='vip10'?{accessDenied:true}:checkLane(site,date),
    executeLane:()=>assert.fail('merchant contact forbidden')
  });
  assert.deepEqual(report.sites.map(s=>s.status),['merchant_stop','merchant_stop']);
});

import { runNightlyPair } from '../lib/paired-coordinator.mjs';
const adapters = {
  scheduledAt, clock:()=> '2026-12-28T04:04:00Z', checkLane,
  reserveLane:site=>({site,dateKey,allowed:true,ref:'refs/heads/'+site}),
  executeReserved:site=>({accepted:true,profileId:site,code:site.toUpperCase(),dateKey,
    observedAt:'2026-12-28T04:03:00Z',packageSha256:'a'.repeat(64)}),
  verifyAcceptance:()=>true
};
test('nightly pair requires a single 21:01 tick, exact reservations and independently checked evidence',async()=>{
  await assert.rejects(runNightlyPair({...adapters,scheduledAt:'2026-12-28T05:01:00Z'}),/2101/);
  assert.equal((await runNightlyPair(adapters)).complete,true);
  for(const override of [
    {reserveLane:()=>adapters.reserveLane('vip10')},
    {executeReserved:()=>({accepted:true})},
    {executeReserved:site=>({...adapters.executeReserved(site),observedAt:'2026-12-28T04:00:00Z'})},
    {verifyAcceptance:()=>false},
  ]) assert.equal((await runNightlyPair({...adapters,...override})).complete,false);
});
test('check actual time before both reservation and execution and stop on denial',async()=>{
  for(const time of ['2026-12-28T04:00:59Z','2026-12-28T04:15:00Z']){
    const calls=[];
    await runNightlyPair({...adapters,clock:()=>time,reserveLane:site=>calls.push(site)});
    assert.deepEqual(calls,[]);
  }
  const seen=[];
  const result=await runNightlyPair({...adapters, reserveLane:site=>{seen.push(site);return {statusCode:403};}});
  assert.deepEqual(seen,['growth10']);
  assert.deepEqual(result.sites.map(l=>l.status),['merchant_stop','merchant_stop']);
});

test('VIP proceeds while GROWTH manual publication is pending, then the pair collects both results',async()=>{
  const events=[];
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const pair=runNightlyPair({...adapters,
    executeReserved(site) {
      events.push(site);
      return {...adapters.executeReserved(site),accepted:false,rejected:true,evidenceSufficient:true};
    },
    async publishManual(site) {
      events.push('publish-'+site);
      if (site==='growth10') return pending;
      throw Error('private API failure');
    }
  });
  await new Promise(resolve=>setImmediate(resolve));
  const beforeRelease=[...events];
  release('dispatch_requested_publication_unconfirmed');
  const report=await pair;
  assert.deepEqual(beforeRelease,['growth10','publish-growth10','vip10','publish-vip10']);
  assert.deepEqual(report.sites.map(row=>row.status),['manual_publication_requested','manual_publication_unconfirmed_no_retry']);
  assert.equal(report.sites[0].result.manualHandoff,'dispatch_requested_publication_unconfirmed');
  assert.equal(report.sites[1].result.manualHandoff,'claim_or_dispatch_uncertain_no_retry');
  assert.equal(report.complete,false);
  assert.ok(!JSON.stringify(report).includes('private API failure'));
});

test('slow GROWTH evidence verification cannot consume the VIP checkout window', async()=>{
  let release;
  const waiting=new Promise(resolve=>{ release=resolve; });
  const events=[];
  let settled=false;
  const pair=runNightlyPair({...adapters,
    executeReserved(site) {
      events.push('checkout '+site);
      return adapters.executeReserved(site);
    },
    async verifyAcceptance(site) {
      events.push('verify '+site);
      if (site==='growth10') return waiting;
      return true;
    }
  }).then(report=>{settled=true;return report;});
  await new Promise(resolve=>setImmediate(resolve));
  const beforeRelease=[...events];
  const early=settled;
  release(false);
  const report=await pair;
  assert.deepEqual(beforeRelease,['checkout growth10','verify growth10','checkout vip10','verify vip10']);
  assert.equal(early,false);
  assert.deepEqual(report.sites.map(row=>row.status),['unconfirmed','completed']);
  assert.equal(report.complete,false);
});

test('pending checkout and verifier errors never become acceptance or manual dispatch',async()=>{
  const verified=[];
  const manual=[];
  const report=await runNightlyPair({...adapters,
    executeReserved:site=>({...adapters.executeReserved(site),pending:site==='growth10'}),
    verifyAcceptance(site) {
      verified.push(site);
      if(site==='vip10') throw Error('private receipt detail');
      return true;
    },
    publishManual:site=>manual.push(site)
  });
  assert.deepEqual(verified,['vip10']);
  assert.deepEqual(manual,[]);
  assert.deepEqual(report.sites.map(row=>row.status),['unconfirmed','unconfirmed']);
  assert.equal(report.complete,false);
  assert.ok(!JSON.stringify(report).includes('private receipt detail'));
});

test('nightly timing excludes blocked reservations and measures each adapter entry separately',async()=>{
  let now=scheduledAt;
  const report=await runNightlyPair({...adapters,clock:()=>now,
    reserveLane(site) {
      now=site==='growth10'?'2026-12-28T04:01:02.200Z':'2026-12-28T04:01:08.750Z';
      return adapters.reserveLane(site);
    },
    executeReserved(site) {
      if(site==='growth10') throw Error('adapter unavailable');
      return {...adapters.executeReserved(site),pending:true};
    }
  });
  assert.deepEqual(report.sites.map(s=>[s.adapterStartedAt,s.adapterDelayMs,s.status]),[
    ['2026-12-28T04:01:02.200Z',2200,'failed'],
    ['2026-12-28T04:01:08.750Z',8750,'unconfirmed']
  ]);
  assert.equal(report.complete,false);
});

test('reservation crossing deadline never records an adapter start for either site',async()=>{
  let now=scheduledAt;
  const calls=[];
  const report=await runNightlyPair({...adapters,clock:()=>now,
    reserveLane(site) {
      now='2026-12-28T04:15:00Z';
      return adapters.reserveLane(site);
    },
    executeReserved:site=>calls.push(site)
  });
  assert.deepEqual(calls,[]);
  assert.deepEqual(report.sites.map(s=>s.result.reason),['reservation_outside_window','outside_start_window']);
  for(const lane of report.sites) {
    assert.equal(lane.adapterStartedAt,null);
    assert.equal(lane.adapterDelayMs,null);
  }
});

test('aggregate denial stops VIP even with a cyclic timeout cause',async()=>{
  const timeout=Error('timeout after 403 ms');
  timeout.cause=timeout;
  const calls=[];
  const report=await runNightlyPair({...adapters,executeReserved(site){
    calls.push(site);
    throw new AggregateError([timeout,{status:'failed',response:{status:403}}],'network');
  }});
  assert.deepEqual(calls,['growth10']);
  assert.deepEqual(report.sites.map(s=>s.status),['merchant_stop','merchant_stop']);
});

for (const [label,error] of [
  ['encoded stop',{code:'known_HTTP403_security_stop_no_retry',message:'timeout'}],
  ['masked status',Object.assign(Error('timeout'),{status:'failed',response:{status:'403'}})],
  ['nested denial',Error('timeout',{cause:Error('network',{cause:{statusCode:429}})})],
  ['aggregate denial',new AggregateError([Error('timeout'),{response:{status:401}}],'timeout')]
]) {
  test('screenshot stops immediately on '+label,async t=>{
    const outputRoot=fs.mkdtempSync(path.join(os.tmpdir(),'capture-stop-'));
    t.after(()=>fs.rmSync(outputRoot,{recursive:true,force:true}));
    let calls=0, delays=0;
    await assert.rejects(retainScreenshot({outputRoot,maxAttempts:7,allowed:()=>true,
      page:{screenshot:async()=>{calls++;throw error;}},log:()=>{},delay:async()=>{delays++;}}),
      {code:'merchant_security_or_access_challenge',retryable:false});
    assert.equal(calls,1);
    assert.equal(delays,0);
  });
}

for (const [label,error,expected] of [
  ['full disk',Object.assign(Error('write /private/path'),{code:'ENOSPC'}),'evidence_storage_full'],
  ['quota',Error('page.screenshot: EDQUOT, write /private/path'),'evidence_storage_full'],
  ['wrapped permission error',Error('timeout',{cause:{code:'EACCES'}}),'evidence_storage_unwritable'],
  ['read-only output',Object.assign(Error('write /private/path'),{code:'EROFS'}),'evidence_storage_unwritable'],
  ['denial alongside storage failure',Object.assign(Error('write /private/path'),{code:'ENOSPC',cause:{status:403}}),'merchant_security_or_access_challenge']
]) {
  test('capture preserves partial evidence and stops on '+label,async t=>{
    const outputRoot=fs.mkdtempSync(path.join(os.tmpdir(),'storage-stop-'));
    t.after(()=>fs.rmSync(outputRoot,{recursive:true,force:true}));
    const attempts=[],events=[];
    let delays=0;
    await assert.rejects(retainScreenshot({outputRoot,maxAttempts:7,startAttempt:3,
      allowed:()=>true,onAttempt:n=>attempts.push(n),delay:async()=>{delays++;},
      log:(event,fields)=>events.push([event,fields]),
      page:{screenshot:async({path:file})=>{fs.writeFileSync(file,'partial');throw error;}}
    }),{code:expected,retryable:false});
    assert.deepEqual(attempts,[3]);
    assert.equal(delays,0);
    assert.equal(fs.readFileSync(path.join(outputRoot,'checkout-3.png'),'utf8'),'partial');
    assert.deepEqual(events,[['evidence_capture_stopped',{attempt:3,error:expected,originalPreserved:true}]]);
  });
}
