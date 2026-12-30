// Isolated local browser rehearsal. No dispatch, acceptance or publishing.
import { controlledCapture } from './controlled-checkout-capture.mjs';
import { runNightlyPair } from '../lib/paired-coordinator.mjs';
import { businessDate, captureAt, vancouverScheduledAt } from '../lib/supervisor-window.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const dateKey = businessDate(new Date());
const scheduledAt = vancouverScheduledAt(new Date(Date.parse(dateKey)-86400000).toISOString().slice(0,10));
const root = fs.mkdtempSync(path.resolve('private-results-pair-'));
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const captures = [];
const report = await runNightlyPair({
  scheduledAt, clock:()=>new Date(captureAt(dateKey)),
  checkLane:site=>({site,dateKey,pending:false,accepted:false,accessReady:true,hostVerified:true}),
  reserveLane(site) {
    const ref = path.join(root,site);
    fs.mkdirSync(ref,{mode:0o700});
    return {site,dateKey,ref,allowed:true};
  },
  async executeReserved(site,{reservation,maxCaptureAttempts}) {
    assert.equal(maxCaptureAttempts,7);
    const r = await controlledCapture({RUNNER_PROFILE:site,RUNNER_DATE:dateKey,RUNNER_OUTPUT:reservation.ref});
    assert.equal(r.status,'handoff_ready');
    assert.equal(r.fixture,true);
    assert.equal(r.productionMerchantContacted,false);
    assert.equal(r.ordersReceived,0);
    assert.equal(r.paymentsReceived,0);
    assert.equal(r.profileId,site);
    assert.equal(r.code,site.toUpperCase());
    assert.equal(r.dateKey,dateKey);
    assert.equal(r.accepted,false);
    assert.equal(sha(r.packagePath),r.packageSha256);
    const {evidence} = JSON.parse(fs.readFileSync(r.packagePath));
    assert.equal(sha(path.join(reservation.ref,evidence.path)),evidence.sha256);
    captures.push({site,sha256:evidence.sha256});
    return r;
  },
  verifyAcceptance:()=>false
});
console.log(JSON.stringify({root,captures,fixtureOnly:true,accepted:false,lanes:report.sites.map(l=>l.status)}));
assert.deepEqual(captures.map(c=>c.site),['vip10','growth10']);
assert.notEqual(captures[0].sha256,captures[1].sha256);
assert.equal(report.complete,false);
