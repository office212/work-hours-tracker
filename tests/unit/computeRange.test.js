'use strict';
// Contract tests: computeRange('YYYY-MM-DD','HH:MM','HH:MM') -> {start: Date, end: Date, seconds}
// DST cases run in a child node process with TZ set, so they are exact regardless
// of the machine's own time zone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { core, CORE_PATH } = require('./helpers');

// Evaluate cases in a child process with the given TZ. Returns, per case, the
// seconds plus the local wall-clock fields of start and end.
function runInTz(tz, cases) {
  const src = `
    const core = require(${JSON.stringify(CORE_PATH)});
    const cases = ${JSON.stringify(cases)};
    const loc = d => ({ y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes() });
    const out = cases.map(c => {
      const r = core.computeRange(c[0], c[1], c[2]);
      return { seconds: r.seconds, isDate: r.start instanceof Date && r.end instanceof Date,
               diff: Math.round((r.end - r.start) / 1000), start: loc(r.start), end: loc(r.end),
               tzCheck: Intl.DateTimeFormat().resolvedOptions().timeZone };
    });
    process.stdout.write(JSON.stringify(out));`;
  const out = execFileSync(process.execPath, ['-e', src], { env: Object.assign({}, process.env, { TZ: tz }) });
  return JSON.parse(String(out));
}

function nextDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return { y: n.getUTCFullYear(), mo: n.getUTCMonth() + 1, d: n.getUTCDate() };
}

function check(tz, cases) {
  const res = runInTz(tz, cases.map(c => c.slice(0, 3)));
  res.forEach((r, i) => {
    const [date, st, en, hours] = cases[i];
    const label = `${tz} ${date} ${st}->${en}`;
    assert.equal(r.tzCheck, tz, 'child process did not pick up TZ');
    assert.ok(r.isDate, label + ': start/end must be Date objects');
    assert.equal(r.seconds, hours * 3600, label + ': seconds');
    assert.equal(r.diff, r.seconds, label + ': seconds == end - start');
    const [y, mo, d] = date.split('-').map(Number);
    const [sh, sm] = st.split(':').map(Number);
    const [eh, em] = en.split(':').map(Number);
    assert.deepEqual(r.start, { y, mo, d, h: sh, mi: sm }, label + ': start wall clock');
    const crosses = (eh * 60 + em) <= (sh * 60 + sm);
    const ed = crosses ? nextDay(date) : { y, mo, d };
    assert.deepEqual(r.end, Object.assign({}, ed, { h: eh, mi: em }), label + ': end wall clock / calendar day');
  });
}

test('computeRange: same-day range in the local zone', () => {
  const r = core.computeRange('2026-06-10', '09:15', '17:45');
  assert.ok(r.start instanceof Date && r.end instanceof Date);
  assert.equal(r.seconds, 8.5 * 3600);
  assert.equal(r.start.getHours(), 9); assert.equal(r.start.getMinutes(), 15);
  assert.equal(r.end.getHours(), 17); assert.equal(r.end.getMinutes(), 45);
  assert.equal(r.end.getDate(), 10);
});

test('computeRange: end <= start means next local calendar day', () => {
  check('UTC', [
    ['2026-06-10', '22:00', '06:00', 8],
    ['2026-06-10', '09:00', '09:00', 24],
    ['2026-12-31', '23:30', '00:30', 1],   // crosses year
    ['2026-02-28', '20:00', '02:00', 6],   // crosses month (non-leap)
  ]);
});

test('computeRange: exact across DST in America/New_York', () => {
  check('America/New_York', [
    ['2026-03-07', '23:00', '01:00', 2],   // night before spring-forward
    ['2026-03-08', '00:00', '05:00', 4],   // spring-forward day: 1h shorter
    ['2026-03-07', '22:00', '06:00', 7],   // overnight across spring-forward
    ['2026-11-01', '00:00', '05:00', 6],   // fall-back day: 1h longer
    ['2026-10-31', '22:00', '06:00', 9],   // overnight across fall-back
    ['2026-03-08', '09:00', '17:00', 8],   // ordinary hours on the DST day
  ]);
});

test('computeRange: exact across DST in Asia/Jerusalem', () => {
  // 2026: DST starts Fri 2026-03-27 02:00, ends Sun 2026-10-25 02:00
  check('Asia/Jerusalem', [
    ['2026-03-27', '00:00', '05:00', 4],
    ['2026-03-26', '22:00', '06:00', 7],
    ['2026-10-25', '00:00', '05:00', 6],
    ['2026-10-24', '22:00', '06:00', 9],
    ['2026-03-27', '08:00', '16:30', 8.5],
  ]);
});
