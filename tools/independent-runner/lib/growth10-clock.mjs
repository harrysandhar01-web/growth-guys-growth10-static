import { SUPERVISOR_POLICY } from './supervisor-policy.mjs';

// All checkpoint offsets are relative to Toronto midnight. The transition at
// 02:00 never skips or repeats any of the minutes in this window.
const { timezone, start } = SUPERVISOR_POLICY.verificationWindow.bySite.growth10;
export const TORONTO = timezone;
export const growth10Ticks = Object.freeze({
  '45 23 * * *': 'preflight',
  '55 23 * * *': 'readiness',
  '1 0 * * *': 'primary',
  '4 0 * * *': 'missed-start',
  '5 0 * * *': 'material-failure',
  '10 0 * * *': 'persistent-failure',
  '15 0 * * *': 'window-outcome',
  '25 0 * * *': 'continued-recovery',
});

const day = new Intl.DateTimeFormat('sv-SE', { timeZone: TORONTO, dateStyle: 'short' });
const offset = new Intl.DateTimeFormat('en-US', { timeZone: TORONTO, timeZoneName: 'longOffset' });

export function torontoDate(value) {
  if (value == null || value === '') throw Error('invalid_window_timestamp');
  return day.format(new Date(value));
}

function shiftDay(key, delta) {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function torontoStart(key) {
  // UTC midnight is the previous Toronto evening, which always has the
  // offset in effect at 00:01, even when the clocks change later that day.
  const utc = new Date(key + 'T00:00:00Z');
  if (!Number.isFinite(+utc) || utc.toISOString().slice(0, 10) !== key) throw Error('invalid_business_date');
  const zone = offset.formatToParts(utc).find(p => p.type === 'timeZoneName').value;
  return new Date(key + 'T' + start + ':00' + zone.slice(3)).toISOString();
}

export function growth10Timing({ schedule, runCreatedAt, executionAt }) {
  if (!Object.hasOwn(growth10Ticks, schedule)) throw Error('unsupported_schedule_identity');
  const checkpoint = growth10Ticks[schedule];
  const [minute, hour] = schedule.split(' ').map(Number);
  const offsetMinutes = minute - (hour === 23 ? 60 : 0) - 1;
  const created = new Date(runCreatedAt);
  const executed = new Date(executionAt);
  // A delayed 23:45 or 23:55 check still prepares the following Toronto day.
  let dateKey = shiftDay(torontoDate(runCreatedAt), hour === 23 ? 1 : 0);
  const tick = key => Date.parse(torontoStart(key)) + offsetMinutes * 60000;
  if (tick(dateKey) > created.getTime()) dateKey = shiftDay(dateKey, -1);
  const nominal = tick(dateKey);
  const scheduledAt = new Date(nominal).toISOString();
  return {
    checkpoint, schedule, timezone: TORONTO, dateKey, scheduledAt,
    inferredNominalAt: scheduledAt, nominalBasis: 'most_recent_tick_before_authenticated_run_created_at',
    runCreatedAt: created.toISOString(), executionAt: executed.toISOString(),
    delaySeconds: Math.max(0, Math.floor((executed - nominal) / 1000)),
    deadlineMissed: executed.getTime() > Date.parse(torontoStart(dateKey)) + 14 * 60000,
    precisionGuaranteed: false,
  };
}
