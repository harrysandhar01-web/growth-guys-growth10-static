import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('checkout receives the same image selected by the validated hosted route', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/automated-checkout-accept.yml', import.meta.url), 'utf8');
  const capture = workflow.split('\n  capture-and-accept:\n')[1];
  assert.ok(capture.includes('    runs-on: ${{ fromJSON(needs.timing.outputs.runs_on) }}\n'));
  const step = capture.split('\n      - ').find(block =>
    block.includes('run: node tools/independent-runner/scripts/execute-checkout-with-recovery.mjs'));
  assert.ok(step, 'checkout step missing');
  assert.ok(step.includes("          APPROVED_RUNNER_IMAGE: ${{ needs.timing.outputs.access_ready == 'true' && runner.environment == 'github-hosted' && fromJSON(needs.timing.outputs.runs_on)[0] || '' }}\n"),
    'pass the selected label only for an authorized GitHub-hosted job');
  const hostGuard = capture.split('\n      - ').find(block => block.includes('manual-live-identity.mjs verify-host'));
  assert.equal(workflow.match(/APPROVED_RUNNER_IMAGE:/g)?.length, hostGuard ? 2 : 1);
  if (hostGuard) {
    assert.ok(hostGuard.includes("          APPROVED_RUNNER_IMAGE: ${{ needs.timing.outputs.access_ready == 'true' && runner.environment == 'github-hosted' && fromJSON(needs.timing.outputs.runs_on)[0] || '' }}\n"));
    assert.ok(capture.indexOf('manual-live-identity.mjs verify-host') < capture.indexOf('      - name: Install independently hosted anonymous browser'));
  }
});

if (process.env.GITHUB_ACTIONS === 'true') {
  test('GitHub supplies the actual host fields used by the checkout policy', () => {
    assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
    assert.equal(process.env.RUNNER_OS, 'Linux');
    assert.equal(process.env.RUNNER_ARCH, 'X64');
    assert.ok(process.env.RUNNER_NAME);
  });
}

import {runInventoryCheckedPair} from './paired-owner-inventory.mjs';

for (const scenario of ['clear','pending','accepted','newer','partial','unavailable','vip claimed','denial']) {
  test('paired owner inventory: ' + scenario, async () => {
    const reservations = [], reads = [];
    const file = data => ({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(data)).toString('base64')});
    const old = '2026-12-27T04:02:00.000Z', fresh = '2026-12-28T04:02:00.000Z';
    const current = site => ({code:site.toUpperCase(),record_reference:site+'-original',status:'Verified at checkout',
      observed_at:scenario==='newer' && site==='growth10' ? fresh : old,
      published_at:old,evidence_url:'/evidence/original.png'});
    const report = await runInventoryCheckedPair({
      scheduledAt:'2026-12-28T04:01:00Z',clock:()=>fresh,
      checkLane:(site,dateKey)=>({site,dateKey,pending:false,accepted:false,accessReady:true,hostVerified:true,
        accessDenied:scenario==='denial' && site==='vip10'}),
      tokenFor:site=>site,
      fetchPublic:async (url,options)=>{
        assert.equal(options.redirect,'error');
        const site = new URL(url).hostname === 'growthguysvip10.ca' ? 'vip10' : 'growth10';
        return {url,status:200,json:async()=>current(site)};
      },
      apiFor:site=>async (endpoint,options)=>{
        assert.equal(options,undefined);
        assert.ok(endpoint.startsWith('repos/harrysandhar01-web/growth-guys-'+site+'-static/'));
        reads.push(site);
        if (site==='growth10' && scenario==='unavailable') throw Error('private upstream detail');
        if (endpoint.includes('/actions/runs?')) {
          const pending = (scenario==='pending' && site==='growth10') ||
            (scenario==='vip claimed' && site==='vip10' && reservations.length);
          const workflow_runs = pending && endpoint.endsWith('status=queued') ?
            [{id:99,event:'schedule',path:'.github/workflows/automated-checkout-accept.yml'}] : [];
          return {workflow_runs,total_count:scenario==='partial' && site==='growth10'?101:workflow_runs.length};
        }
        if (endpoint.includes('/contents/public/')) return file(current(site));
        assert.ok(endpoint.endsWith('/operations/accepted-checkout.json?ref=main'));
        return file({profile:site,code:site.toUpperCase(),status:'authoritative_acceptance',
          observed_at:site==='growth10' && scenario==='accepted'?fresh:old});
      },
      reserveLane(site,{dateKey}) {
        assert.ok(reads.includes('vip10'));
        reservations.push(site);
        return {site,dateKey,allowed:true,ref:'fixture-'+site};
      },
      executeReserved:()=>({accepted:false}),verifyAcceptance:()=>false
    });
    assert.deepEqual(reservations,scenario==='denial'?[]:scenario==='vip claimed'?['growth10']:
      scenario==='clear'?['growth10','vip10']:['vip10']);
    assert.equal(report.complete,false);
    assert.ok(!JSON.stringify(report).includes('private upstream detail'));
  });
}
