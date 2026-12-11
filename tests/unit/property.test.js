'use strict';
// Property-style tests: random sessions split across two "devices" with random
// edits / deletes / stamps. Seeded PRNG: a failure message prints the seed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { core, clone, rng, stamp, ids } = require('./helpers');
const { mergeDocs, mergeAll, docsEqual } = core;

const RUNS = 300;

function genWorld(seed, opts) {
  opts = opts || {};
  const r = rng(seed);
  const pick = arr => arr[Math.floor(r() * arr.length)];
  const chance = p => r() < p;
  let stampCounter = 0;
  // opts.uniqueStamps: every stamp distinct and always present (no ties, no legacy)
  const st = () => opts.uniqueStamps ? stamp(1000 + (++stampCounter)) : (chance(0.2) ? undefined : stamp(Math.floor(r() * 50)));
  const withStamp = (o, s) => { if (s) o.updatedAt = s; else delete o.updatedAt; return o; };

  const projects = ['p_default', 'p1', 'p2', 'p3'].map(id => withStamp({ id, name: 'Proj ' + id }, st()));
  const base = [];
  const n = 1 + Math.floor(r() * 25);
  for (let i = 0; i < n; i++) {
    const start = new Date(Date.UTC(2026, 0, 1 + Math.floor(r() * 60), Math.floor(r() * 24))).toISOString();
    base.push(withStamp({ id: 's' + i, date: start.slice(0, 10), start, end: start, seconds: 60 * (1 + Math.floor(r() * 600)), projectId: pick(projects).id }, st()));
  }
  const device = (tag) => {
    const sessions = [];
    base.forEach(s => {
      if (chance(0.3)) return; // device never saw it
      const c = clone(s);
      if (chance(0.3)) { c.seconds += 60; c.note = tag + ' edit'; withStamp(c, st()); }
      if (chance(0.15)) { c.deleted = true; withStamp(c, st()); }
      sessions.push(c);
    });
    const extra = Math.floor(r() * 5);
    for (let i = 0; i < extra; i++) {
      const start = new Date(Date.UTC(2026, 2, 1 + Math.floor(r() * 20), Math.floor(r() * 24))).toISOString();
      sessions.push(withStamp({ id: tag + '_new' + i, date: start.slice(0, 10), start, end: start, seconds: 1800, projectId: 'p_default' }, st()));
    }
    const projs = projects.filter(() => chance(0.8)).map(p => {
      const c = clone(p);
      if (chance(0.2)) { c.name += ' ' + tag; withStamp(c, st()); }
      if (chance(0.1)) { c.deleted = true; withStamp(c, st()); }
      return c;
    });
    if (chance(0.3)) projs.push(withStamp({ id: tag + '_proj', name: tag + ' only' }, st()));
    const dayNotes = {}, dayNotesMeta = {};
    for (let d = 1; d <= 5; d++) {
      if (chance(0.5)) continue;
      const k = '2026-01-0' + d;
      dayNotes[k] = chance(0.2) ? '' : 'note ' + d + ' ' + tag + (chance(0.5) ? ' more' : '');
      if (chance(0.6)) { const s = st(); if (s) dayNotesMeta[k] = { updatedAt: s, ...(chance(0.2) ? { deleted: true } : {}) }; }
      if (dayNotesMeta[k] && dayNotesMeta[k].deleted) dayNotes[k] = '';
    }
    const doc = { sessions, projects: projs, dayNotes };
    if (chance(0.7)) doc.dayNotesMeta = dayNotesMeta;
    if (chance(0.8)) doc.defaultProjectId = pick(projects).id;
    if (doc.defaultProjectId && chance(0.6)) { const s = st(); if (s) doc.defaultProjectUpdatedAt = s; }
    if (chance(0.5)) doc.exportedAt = new Date().toISOString();
    // shuffle sessions so order never matters
    sessions.sort(() => r() - 0.5);
    return doc;
  };
  return { a: device('A'), b: device('B'), c: device('C') };
}

const idSet = d => ids(d.sessions);
const projSet = d => ids(d.projects);
const union = (...arrs) => Array.from(new Set([].concat(...arrs))).sort();

test('property: mergeDocs(a,b) contains every session and project id from both', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    const m = mergeDocs(a, b);
    assert.deepEqual(idSet(m), union(idSet(a), idSet(b)), 'sessions, seed ' + seed);
    assert.deepEqual(projSet(m), union(projSet(a), projSet(b)), 'projects, seed ' + seed);
    // no duplicate ids
    assert.equal(new Set(m.sessions.map(s => s.id)).size, m.sessions.length, 'dup session ids, seed ' + seed);
    // day-note dates never dropped
    const dates = union(Object.keys(a.dayNotes || {}), Object.keys(b.dayNotes || {}));
    dates.forEach(k => assert.ok(k in m.dayNotes, 'day note date ' + k + ' dropped, seed ' + seed));
  }
});

test('property: merge is commutative in id-set', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    assert.deepEqual(idSet(mergeDocs(a, b)), idSet(mergeDocs(b, a)), 'seed ' + seed);
    assert.deepEqual(projSet(mergeDocs(a, b)), projSet(mergeDocs(b, a)), 'seed ' + seed);
  }
});

test('property: with distinct stamps everywhere, merge is fully commutative in content', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed, { uniqueStamps: true });
    // day notes with identical stamps would tie; uniqueStamps guarantees none
    const ab = mergeDocs(a, b), ba = mergeDocs(b, a);
    assert.deepEqual(clone(ab.sessions).sort((x, y) => x.id.localeCompare(y.id)), clone(ba.sessions).sort((x, y) => x.id.localeCompare(y.id)), 'sessions, seed ' + seed);
    assert.deepEqual(clone(ab.projects).sort((x, y) => x.id.localeCompare(y.id)), clone(ba.projects).sort((x, y) => x.id.localeCompare(y.id)), 'projects, seed ' + seed);
  }
});

test('property: idempotent — mergeDocs(m, b) docsEqual m, mergeDocs(m, m) docsEqual m', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    const m = mergeDocs(a, b);
    assert.ok(docsEqual(mergeDocs(m, b), m), 'mergeDocs(m,b) != m, seed ' + seed);
    assert.ok(docsEqual(mergeDocs(m, m), m), 'mergeDocs(m,m) != m, seed ' + seed);
  }
});

test('property: merging an already-synced device is a fixed point (sync twice = sync once)', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    // B uploads (cloud = merge(B, cloud=A)); A pulls (A' = merge(A, cloud)); B pulls again.
    const cloud1 = mergeDocs(b, a);          // B syncs against cloud (= A's data)
    const a2 = mergeDocs(a, cloud1);          // A pulls, then uploads a2
    const b2 = mergeDocs(cloud1, a2);         // B pulls again
    const all = union(idSet(a), idSet(b));
    assert.deepEqual(idSet(a2), all, 'A after sync, seed ' + seed);
    assert.deepEqual(idSet(b2), all, 'B after sync, seed ' + seed);
    assert.ok(docsEqual(mergeDocs(a2, a2), a2), 'seed ' + seed);
  }
});

test('property: newest stamped soft delete always propagates', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    const m = mergeDocs(a, b);
    const byB = Object.fromEntries(b.sessions.map(s => [s.id, s]));
    a.sessions.forEach(sa => {
      const sb = byB[sa.id];
      const out = m.sessions.find(s => s.id === sa.id);
      if (!sb) { assert.deepEqual(out, sa, 'local-only kept as-is, seed ' + seed); return; }
      const cand = [sa, sb].filter(x => x.updatedAt).sort((x, y) => x.updatedAt.localeCompare(y.updatedAt));
      if (cand.length && cand[cand.length - 1].deleted && (cand.length === 1 || cand[0].updatedAt < cand[1].updatedAt)) {
        assert.equal(out.deleted, true, 'newest stamped deletion lost for ' + sa.id + ', seed ' + seed);
      }
    });
  }
});

test('property: legacy (unstamped) day-note texts on both sides are never lost', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    const m = mergeDocs(a, b);
    const am = a.dayNotesMeta || {}, bm = b.dayNotesMeta || {};
    Object.keys(m.dayNotes).forEach(k => {
      if (am[k] || bm[k]) return; // stamped: pickRecord rules apply
      [a.dayNotes[k], b.dayNotes[k]].forEach(t => {
        if (t) assert.ok(m.dayNotes[k].includes(t), `legacy text ${JSON.stringify(t)} lost on ${k}, seed ${seed}`);
      });
    });
  }
});

test('property: mergeAll over three devices contains the union and does not mutate', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b, c } = genWorld(seed);
    const snap = clone([a, b, c]);
    const m = mergeAll([a, b, c]);
    assert.deepEqual([a, b, c], snap, 'mutated, seed ' + seed);
    assert.deepEqual(idSet(m), union(idSet(a), idSet(b), idSet(c)), 'seed ' + seed);
    assert.deepEqual(projSet(m), union(projSet(a), projSet(b), projSet(c)), 'seed ' + seed);
  }
});

test('property: mergeDocs never mutates its inputs', () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const { a, b } = genWorld(seed);
    const sa = clone(a), sb = clone(b);
    mergeDocs(a, b); mergeDocs(b, a);
    assert.deepEqual(a, sa, 'seed ' + seed);
    assert.deepEqual(b, sb, 'seed ' + seed);
  }
});
