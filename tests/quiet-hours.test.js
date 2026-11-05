import test from 'node:test';
import assert from 'node:assert/strict';

delete process.env.QUIET_HOURS_ENABLED;
delete process.env.QUIET_START_IST_HOUR;
delete process.env.QUIET_END_IST_HOUR;
const { isQuietHours, releaseTime } = await import('../lib/quietHours.js');

const ist = (s) => new Date(`${s}+05:30`);

test('quiet hours run from 12 AM to 8 AM IST', () => {
  assert.equal(isQuietHours(ist('2026-11-02T23:59:00')), false);
  assert.equal(isQuietHours(ist('2026-11-03T00:00:00')), true);
  assert.equal(isQuietHours(ist('2026-11-03T07:59:00')), true);
  assert.equal(isQuietHours(ist('2026-11-03T08:00:00')), false);
});

test('a time inside quiet hours moves to the SAME morning, not the next day', () => {
  for (const t of ['2026-11-03T00:05:00', '2026-11-03T03:00:00', '2026-11-03T07:59:00']) {
    const r = releaseTime(ist(t));
    assert.ok(r >= ist('2026-11-03T08:00:00') && r < ist('2026-11-03T08:46:00'), t);
  }
});

test('a time outside quiet hours is unchanged', () => {
  const d = ist('2026-11-03T14:00:00');
  assert.equal(releaseTime(d), d);
});
