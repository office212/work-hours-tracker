'use strict';
// Contract tests: mergeDocs, mergeAll, docsEqual, newId
const test = require('node:test');
const assert = require('node:assert/strict');
const { core, clone, stamp, ids } = require('./helpers');
const { mergeDocs, mergeAll, docsEqual, newId } = core;

const T1 = stamp(10), T2 = stamp(20), T3 = stamp(30);

function sess(id, startIso, extra) {
  return Object.assign({ id, date: startIso.slice(0, 10), start: startIso,
    end: new Date(Date.parse(startIso) + 3600e3).toISOString(), seconds: 3600, projectId: 'p_default' }, extra || {});
}

const legacyCloud = () => ({
  sessions: [sess('s1', '2026-02-02T09:00:00.000Z'), sess('s2', '2026-02-01T09:00:00.000Z')],
  projects: [{ id: 'p_default', name: 'General' }, { id: 'p_acme', name: 'Acme' }],
  defaultProjectId: 'p_acme',
  dayNotes: { '2026-02-01': 'legacy note' },
  exportedAt: '2026-02-03T00:00:00.000Z'
});

test('mergeDocs: legacy cloud file into an empty local doc keeps everything', () => {
  const r = mergeDocs({}, legacyCloud());
  assert.deepEqual(ids(r.sessions), ['s1', 's2']);
  assert.deepEqual(ids(r.projects), ['p_acme', 'p_default']);
  assert.equal(r.defaultProjectId, 'p_acme');
  assert.equal(r.dayNotes['2026-02-01'], 'legacy note');
});

test('mergeDocs: every field optional (undefined / empty docs)', () => {
  assert.doesNotThrow(() => mergeDocs({}, {}));
  assert.doesNotThrow(() => mergeDocs(undefined, undefined));
  assert.doesNotThrow(() => mergeDocs(null, legacyCloud()));
  assert.doesNotThrow(() => mergeDocs(legacyCloud(), null));
  assert.deepEqual(ids(mergeDocs(legacyCloud(), undefined).sessions), ['s1', 's2']);
  assert.deepEqual(ids(mergeDocs({ sessions: [sess('x', '2026-01-01T00:00:00Z')] }, { projects: [{ id: 'p' }] }).sessions), ['x']);
});

test('mergeDocs: does not mutate inputs', () => {
  const l = { sessions: [sess('s1', '2026-02-02T09:00:00.000Z', { updatedAt: T3, note: 'edited' }), sess('s9', '2026-01-01T00:00:00.000Z')],
              projects: [{ id: 'p_default', name: 'General', updatedAt: T1 }], defaultProjectId: 'p_default', defaultProjectUpdatedAt: T3,
              dayNotes: { '2026-02-01': 'local' }, dayNotesMeta: { '2026-02-01': { updatedAt: T2 } } };
  const c = legacyCloud();
  const lc = clone(l), cc = clone(c);
  const r = mergeDocs(l, c);
  assert.deepEqual(l, lc); assert.deepEqual(c, cc);
  // and the result does not share mutable top-level containers with inputs
  r.sessions.push({ id: 'zz' }); r.dayNotes.zz = 'x';
  assert.deepEqual(l, lc); assert.deepEqual(c, cc);
});

test('mergeDocs: sessions sorted by start', () => {
  const r = mergeDocs({ sessions: [sess('c', '2026-03-03T10:00:00.000Z'), sess('a', '2026-03-01T10:00:00.000Z')] },
                      { sessions: [sess('b', '2026-03-02T10:00:00.000Z'), sess('d', '2026-02-28T10:00:00.000Z')] });
  assert.deepEqual(r.sessions.map(s => s.id), ['d', 'a', 'b', 'c']);
});

test('mergeDocs: contains every session id and project id from both sides', () => {
  const l = { sessions: [sess('a', '2026-01-01T00:00:00Z', { updatedAt: T1 }), sess('legacy', '2026-01-02T00:00:00Z')],
              projects: [{ id: 'p1', name: 'One', updatedAt: T1 }] };
  const c = { sessions: [sess('b', '2026-01-03T00:00:00Z', { updatedAt: T2 }), sess('a', '2026-01-01T00:00:00Z', { updatedAt: T2, deleted: true })],
              projects: [{ id: 'p2', name: 'Two' }] };
  const r = mergeDocs(l, c);
  assert.deepEqual(ids(r.sessions), ['a', 'b', 'legacy']);
  assert.deepEqual(ids(r.projects), ['p1', 'p2']);
});

test('mergeDocs: the real-world bug — older device B must not shrink newer device A data', () => {
  // A has 10 stamped sessions; the cloud has them. B has only 3 of them + 1 legacy.
  const tenA = Array.from({ length: 10 }, (_, i) => sess('a' + i, new Date(Date.UTC(2026, 0, 5 + i, 9)).toISOString(), { updatedAt: T2 }));
  const cloud = { sessions: tenA, projects: [{ id: 'p_default', name: 'General' }], defaultProjectId: 'p_default', dayNotes: {} };
  const b = { sessions: tenA.slice(0, 3).map(s => Object.assign({}, s, { updatedAt: T1 })).concat([sess('b-legacy', '2026-01-02T08:00:00Z')]),
              projects: [{ id: 'p_default', name: 'General' }], defaultProjectId: 'p_default' };
  const r = mergeDocs(b, cloud);
  assert.equal(r.sessions.length, 11);
  assert.deepEqual(ids(r.sessions), ids(tenA).concat(['b-legacy']).sort());
});

test('mergeDocs: soft deletes (deleted:true + newer updatedAt) propagate both ways', () => {
  const base = sess('s', '2026-01-01T00:00:00Z', { updatedAt: T1 });
  const del = Object.assign({}, base, { deleted: true, updatedAt: T2 });
  assert.equal(mergeDocs({ sessions: [base] }, { sessions: [del] }).sessions[0].deleted, true);
  assert.equal(mergeDocs({ sessions: [del] }, { sessions: [base] }).sessions[0].deleted, true);
  // deletion vs unstamped legacy copy
  const legacy = sess('s', '2026-01-01T00:00:00Z');
  assert.equal(mergeDocs({ sessions: [del] }, { sessions: [legacy] }).sessions[0].deleted, true);
  // projects too
  const p = { id: 'p1', name: 'X', updatedAt: T1 }, pd = { id: 'p1', name: 'X', updatedAt: T2, deleted: true };
  assert.equal(mergeDocs({ projects: [p] }, { projects: [pd] }).projects[0].deleted, true);
  assert.equal(mergeDocs({ projects: [pd] }, { projects: [p] }).projects[0].deleted, true);
});

test('mergeDocs: default project follows pickRecord on defaultProjectUpdatedAt', () => {
  let r = mergeDocs({ defaultProjectId: 'p1', defaultProjectUpdatedAt: T2 }, { defaultProjectId: 'p2', defaultProjectUpdatedAt: T1 });
  assert.equal(r.defaultProjectId, 'p1');
  r = mergeDocs({ defaultProjectId: 'p1', defaultProjectUpdatedAt: T1 }, { defaultProjectId: 'p2', defaultProjectUpdatedAt: T2 });
  assert.equal(r.defaultProjectId, 'p2');
  assert.equal(r.defaultProjectUpdatedAt, T2);
  r = mergeDocs({ defaultProjectId: 'p1', defaultProjectUpdatedAt: T1 }, { defaultProjectId: 'p2' });
  assert.equal(r.defaultProjectId, 'p1', 'stamped local beats legacy cloud default');
  r = mergeDocs({ defaultProjectId: 'p1' }, { defaultProjectId: 'p2' });
  assert.equal(r.defaultProjectId, 'p2', 'neither stamped -> cloud');
  r = mergeDocs({}, { defaultProjectId: 'p2' });
  assert.equal(r.defaultProjectId, 'p2');
  r = mergeDocs({ defaultProjectId: 'p1' }, {});
  assert.equal(r.defaultProjectId, 'p1');
});

test('mergeDocs: day notes go through mergeDayNotes semantics', () => {
  const r = mergeDocs(
    { dayNotes: { '2026-01-01': '', '2026-01-02': 'mine' }, dayNotesMeta: { '2026-01-01': { updatedAt: T2, deleted: true }, '2026-01-02': { updatedAt: T2 } } },
    { dayNotes: { '2026-01-01': 'old', '2026-01-02': 'old2', '2026-01-03': 'legacy' } });
  assert.equal(r.dayNotes['2026-01-01'], '');
  assert.equal(r.dayNotesMeta['2026-01-01'].deleted, true);
  assert.equal(r.dayNotes['2026-01-02'], 'mine');
  assert.equal(r.dayNotes['2026-01-03'], 'legacy');
});

test('mergeAll: union of several docs (duplicate cloud files)', () => {
  const d1 = { sessions: [sess('a', '2026-01-01T00:00:00Z')], projects: [{ id: 'p1' }], dayNotes: { '2026-01-01': 'one' } };
  const d2 = { sessions: [sess('b', '2026-01-02T00:00:00Z')], projects: [{ id: 'p2' }], dayNotes: { '2026-01-02': 'two' } };
  const d3 = { sessions: [sess('c', '2026-01-03T00:00:00Z'), sess('a', '2026-01-01T00:00:00Z', { updatedAt: T1, deleted: true })] };
  const r = mergeAll([d1, d2, d3]);
  assert.deepEqual(ids(r.sessions), ['a', 'b', 'c']);
  assert.equal(r.sessions.find(s => s.id === 'a').deleted, true);
  assert.deepEqual(ids(r.projects), ['p1', 'p2']);
  assert.equal(r.dayNotes['2026-01-01'], 'one');
  assert.equal(r.dayNotes['2026-01-02'], 'two');
  assert.doesNotThrow(() => mergeAll([]));
  assert.deepEqual(ids(mergeAll([d1]).sessions), ['a']);
});

test('mergeAll: does not mutate inputs', () => {
  const ds = [{ sessions: [sess('a', '2026-01-01T00:00:00Z')] }, { sessions: [sess('b', '2026-01-02T00:00:00Z')] }];
  const c = clone(ds);
  mergeAll(ds);
  assert.deepEqual(ds, c);
});

test('docsEqual: ignores array order and exportedAt', () => {
  const a = legacyCloud();
  const b = clone(a);
  b.sessions.reverse(); b.projects.reverse(); b.exportedAt = '2030-01-01T00:00:00.000Z';
  assert.ok(docsEqual(a, b));
  const c = clone(a); delete c.exportedAt;
  assert.ok(docsEqual(a, c));
  // key order inside objects does not matter either
  const d = clone(a); d.sessions = d.sessions.map(s => Object.fromEntries(Object.entries(s).reverse()));
  assert.ok(docsEqual(a, d));
});

test('docsEqual: differs if any content differs', () => {
  const a = Object.assign(legacyCloud(), { dayNotesMeta: { '2026-02-01': { updatedAt: T1 } }, defaultProjectUpdatedAt: T1 });
  const mutations = [
    d => { d.sessions[0].seconds = 1; },
    d => { d.sessions[0].note = 'n'; },
    d => { d.sessions[0].deleted = true; },
    d => { d.sessions[0].updatedAt = T3; },
    d => { d.sessions.pop(); },
    d => { d.sessions.push(sess('new', '2026-05-05T00:00:00Z')); },
    d => { d.projects[1].name = 'Renamed'; },
    d => { d.projects[1].deleted = true; },
    d => { d.defaultProjectId = 'p_default'; },
    d => { d.defaultProjectUpdatedAt = T3; },
    d => { d.dayNotes['2026-02-01'] = 'changed'; },
    d => { d.dayNotes['2026-02-09'] = 'added'; },
    d => { d.dayNotesMeta['2026-02-01'].deleted = true; },
    d => { d.dayNotesMeta['2026-02-01'].updatedAt = T3; },
  ];
  mutations.forEach((m, i) => {
    const b = clone(a); m(b);
    assert.ok(!docsEqual(a, b), 'mutation #' + i + ' not detected: ' + m.toString());
  });
});

test('newId: prefix + unique string; 1000 calls -> 1000 unique', () => {
  const set = new Set();
  for (let i = 0; i < 1000; i++) {
    const id = newId('s_');
    assert.equal(typeof id, 'string');
    assert.ok(id.startsWith('s_') && id.length > 2, id);
    set.add(id);
  }
  assert.equal(set.size, 1000);
  assert.ok(newId('p').startsWith('p'));
});

/* ---------- Daily goal (synced setting) ---------- */
test('mergeDocs: daily goal - newest wins, missing on one side keeps the other', () => {
  const a = { dailyGoalMinutes: 420, dailyGoalUpdatedAt: T1 };
  const b = { dailyGoalMinutes: 540, dailyGoalUpdatedAt: T2 };
  assert.equal(mergeDocs(a, b).dailyGoalMinutes, 540);
  assert.equal(mergeDocs(b, a).dailyGoalMinutes, 540);
  assert.equal(mergeDocs(b, a).dailyGoalUpdatedAt, T2);
  // old cloud file / old app version: no goal field -> the local goal survives
  assert.equal(mergeDocs(a, legacyCloud()).dailyGoalMinutes, 420);
  assert.equal(mergeDocs(legacyCloud(), a).dailyGoalMinutes, 420);
  // 0 (no goal) is a real value, not "missing"
  const off = { dailyGoalMinutes: 0, dailyGoalUpdatedAt: T3 };
  assert.equal(mergeDocs(b, off).dailyGoalMinutes, 0);
  assert.equal(mergeDocs(off, b).dailyGoalMinutes, 0);
});

test('mergeDocs: no goal anywhere adds no goal fields; docsEqual sees goal changes', () => {
  const r = mergeDocs(legacyCloud(), {});
  assert.equal('dailyGoalMinutes' in r, false);
  const base = legacyCloud();
  assert.equal(docsEqual(base, Object.assign(clone(base), { dailyGoalMinutes: 420, dailyGoalUpdatedAt: T1 })), false);
  assert.equal(docsEqual(Object.assign(clone(base), { dailyGoalMinutes: 420 }), Object.assign(clone(base), { dailyGoalMinutes: 420 })), true);
});
