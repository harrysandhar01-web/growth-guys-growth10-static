import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { growth10Timing, growth10Ticks, torontoStart, torontoDate } from '../lib/growth10-clock.mjs';
import { scheduledRunDecision } from '../lib/supervisor-window.mjs';
import { missedRunDecision } from '../lib/github-site-recovery.mjs';
import { scheduledBusinessDate } from '../lib/github-watchdog.mjs';
import { recordAccepted } from '../lib/checkout-runner-state.mjs';
import { captureDateKey } from '../../../scripts/validate-checkout-evidence-v2.mjs';
import { formatCurrentRecordDate } from '../../../scripts/format-current-record-date.mjs';

const profile = 'growth10';
const schedule = '1 0 * * *';
test('the one Growth10 workflow uses Toronto for the primary and all seven checks', () => {
  const workflow = fs.readFileSync(new URL('../../../.github/workflows/automated-checkout-accept.yml', import.meta.url), 'utf8');
  const ticks = [...workflow.matchAll(/- cron: '([^']+)'\s+timezone: 'America\/Toronto'/g)].map(m => m[1]);
  assert.equal(workflow.match(/- cron:/g).length, ticks.length);
  assert.deepEqual(ticks.sort(), Object.keys(growth10Ticks).sort());
});

for (const [key, hour] of [
  ['2026-03-08', '05'], ['2026-03-09', '04'], ['2026-07-04', '04'],
  ['2026-11-01', '04'], ['2026-11-02', '05'], ['2027-01-01', '05'],
]) {
  test('00:01 Toronto on ' + key + ' retains its calendar date across the entire window', () => {
    const primary = key + 'T' + hour + ':01:00.000Z';
    assert.equal(torontoStart(key), primary);
    const at = minutes => new Date(Date.parse(primary) + minutes * 60000).toISOString();
    const before = at(-2);
    for (const [tick, minutes] of Object.entries({
      '45 23 * * *': -16, '55 23 * * *': -6, [schedule]: 0, '4 0 * * *': 3,
      '5 0 * * *': 4, '10 0 * * *': 9, '15 0 * * *': 14, '25 0 * * *': 24,
    })) {
      const timing = growth10Timing({ schedule: tick, runCreatedAt: at(minutes), executionAt: at(28) });
      assert.equal(timing.dateKey, key);
      assert.equal(timing.scheduledAt, at(minutes));
    }
    const run = scheduledRunDecision({profile,eventName:'schedule',schedule,runCreatedAt:at(9),executionAt:at(20)});
    assert.equal(run.shouldRun, true);
    assert.equal(run.scheduledAt, primary);
    assert.equal(run.deadlineMissed, true);
    assert.equal(scheduledBusinessDate({created_at:at(9)}, profile), key);
    assert.equal(captureDateKey(primary, profile), key);
    assert.notEqual(captureDateKey(before, profile), key);
    assert.equal(torontoDate(at(-1)), key);
    const currentRecord = {code:'GROWTH10',status:'Verified at checkout',observed_at:before};
    const args = { profile, schedule, dateKey:key, currentRecord, inventoryComplete:true, runs:[] };
    assert.equal(recordAccepted(currentRecord,'GROWTH10',key), false);
    assert.equal(missedRunDecision({...args,now:at(-1)}).reason, 'not_due');
    assert.equal(missedRunDecision({...args,now:primary}).reason, 'known_HTTP403_security_stop_no_retry');
    assert.equal(missedRunDecision({...args,now:primary,merchantStop:{cleared:true}}).scheduledAt, primary);
    currentRecord.observed_at = at(-1);
    assert.equal(recordAccepted(currentRecord,'GROWTH10',key), true);
    assert.equal(missedRunDecision({...args,now:primary}).reason, 'accepted_same_date_no_repeat');
  });
}

test('wrong cron and stale jobs cannot start a fresh observation', () => {
  const now = '2026-12-17T05:07:00Z';
  assert.throws(() => growth10Timing({ schedule:'1 4 * * *',runCreatedAt:now,executionAt:now }), /unsupported_schedule/);
  const late = growth10Timing({ schedule:'55 23 * * *',runCreatedAt:now,executionAt:now });
  assert.equal(late.dateKey,'2026-12-17');
  assert.equal(late.scheduledAt,'2026-12-17T04:55:00.000Z');
  assert.equal(missedRunDecision({profile,schedule,dateKey:'2026-12-16',now}).reason, 'stale_toronto_run_date');
  assert.equal(scheduledRunDecision({profile,eventName:'workflow_dispatch',runCreatedAt:now}).dateKey,'2026-12-17');
});

test('a Toronto record and historical Vancouver record retain their declared dates', () => {
  const observed_at = '2026-12-17T05:01:00Z';
  assert.equal(formatCurrentRecordDate({observed_at,observed_timezone:'America/Toronto'}),'December 17, 2026');
  assert.equal(formatCurrentRecordDate({observed_at,observed_timezone:'America/Vancouver'}),'December 16, 2026');
  assert.equal(formatCurrentRecordDate({observed_at:'2026-12-17T04:59:00Z',observed_timezone:'America/Toronto'}),'December 16, 2026');
});
