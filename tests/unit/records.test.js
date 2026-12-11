'use strict';
// Contract tests: pickRecord, mergeById, mergeDefault
const test = require('node:test');
const assert = require('node:assert/strict');
const { core, clone, stamp, ids } = require('./helpers');
const { pickRecord, mergeById, mergeDefault } = core;

const T1 = stamp(10), T2 = stamp(20);

test('pickRecord: null side -> other side', () => {
  const r = { id: 'a', updatedAt: T1 };
  assert.equal(pickRecord(null, r), r);
  assert.equal(pickRecord(r, null), r);
  assert.equal(pickRecord(undefined, r), r);
  assert.equal(pickRecord(r, undefined), r);
  const legacy = { id: 'b' };
  assert.equal(pickRecord(null, legacy), legacy);
  assert.equal(pickRecord(legacy, null), legacy);
});

test('pickRecord: both stamped -> newer wins (either side)', () => {
  const older = { id: 'a', v: 'old', updatedAt: T1 };
  const newer = { id: 'a', v: 'new', updatedAt: T2 };
  assert.equal(pickRecord(older, newer), newer);
  assert.equal(pickRecord(newer, older), newer);
});

test('pickRecord: newer deletion wins; older deletion loses to newer edit', () => {
  const edit = { id: 'a', v: 'x', updatedAt: T1 };
  const del = { id: 'a', deleted: true, updatedAt: T2 };
  assert.equal(pickRecord(edit, del), del);
  assert.equal(pickRecord(del, edit), del);
  const oldDel = { id: 'a', deleted: true, updatedAt: T1 };
  const newEdit = { id: 'a', v: 'y', updatedAt: T2 };
  assert.equal(pickRecord(oldDel, newEdit), newEdit);
  assert.equal(pickRecord(newEdit, oldDel), newEdit);
});

test('pickRecord: tie -> the deleted one wins if exactly one is deleted', () => {
  const live = { id: 'a', v: 'x', updatedAt: T1 };
  const del = { id: 'a', deleted: true, updatedAt: T1 };
  assert.equal(pickRecord(live, del), del);
  assert.equal(pickRecord(del, live), del);
});

test('pickRecord: tie, both or neither deleted -> cloud', () => {
  const l = { id: 'a', v: 'local', updatedAt: T1 };
  const c = { id: 'a', v: 'cloud', updatedAt: T1 };
  assert.equal(pickRecord(l, c), c);
  const ld = { id: 'a', v: 'local', deleted: true, updatedAt: T1 };
  const cd = { id: 'a', v: 'cloud', deleted: true, updatedAt: T1 };
  assert.equal(pickRecord(ld, cd), cd);
});

test('pickRecord: only one stamped -> stamped wins', () => {
  const stamped = { id: 'a', v: 's', updatedAt: T1 };
  const legacy = { id: 'a', v: 'legacy' };
  assert.equal(pickRecord(stamped, legacy), stamped);
  assert.equal(pickRecord(legacy, stamped), stamped);
  // a stamped deletion is not resurrected by an unstamped copy
  const del = { id: 'a', deleted: true, updatedAt: T1 };
  assert.equal(pickRecord(del, legacy), del);
  assert.equal(pickRecord(legacy, del), del);
});

test('pickRecord: neither stamped -> cloud', () => {
  const l = { id: 'a', v: 'l' };
  const c = { id: 'a', v: 'c' };
  assert.equal(pickRecord(l, c), c);
});

test('pickRecord: does not mutate inputs', () => {
  const l = { id: 'a', v: 'l', updatedAt: T1 };
  const c = { id: 'a', v: 'c', updatedAt: T2, deleted: true };
  const lc = clone(l), cc = clone(c);
  pickRecord(l, c); pickRecord(c, l);
  assert.deepEqual(l, lc); assert.deepEqual(c, cc);
});

test('mergeById: union by id, picking per pickRecord', () => {
  const local = [{ id: 'a', v: 1, updatedAt: T2 }, { id: 'b', v: 1 }, { id: 'l', v: 1 }];
  const cloud = [{ id: 'a', v: 2, updatedAt: T1 }, { id: 'b', v: 2 }, { id: 'c', v: 2 }];
  const out = mergeById(local, cloud);
  assert.deepEqual(ids(out), ['a', 'b', 'c', 'l']);
  const by = Object.fromEntries(out.map(r => [r.id, r]));
  assert.equal(by.a.v, 1, 'newer local stamped wins');
  assert.equal(by.b.v, 2, 'legacy tie -> cloud');
  assert.equal(by.c.v, 2);
  assert.equal(by.l.v, 1);
});

test('mergeById: tolerates undefined / non-array / garbage entries', () => {
  assert.deepEqual(mergeById(undefined, undefined), []);
  assert.deepEqual(mergeById(null, null), []);
  assert.deepEqual(ids(mergeById(undefined, [{ id: 'x' }])), ['x']);
  assert.deepEqual(ids(mergeById([{ id: 'x' }], 'garbage')), ['x']);
  assert.deepEqual(ids(mergeById({ id: 'nope' }, [{ id: 'y' }])), ['y']);
  const out = mergeById([null, 1, 'str', { id: 'a' }, undefined, true],
                        [{ id: 'b' }, null, 42, [], 'x']);
  for (const id of ['a', 'b']) assert.ok(out.some(r => r && r.id === id), 'missing ' + id);
  assert.ok(out.every(r => r && typeof r === 'object'), 'only objects in output: ' + JSON.stringify(out));
});

test('mergeById: never drops an id present on either side (incl. deleted records)', () => {
  const local = [{ id: 'd', deleted: true, updatedAt: T2 }, { id: 'e', updatedAt: T1 }];
  const cloud = [{ id: 'd', updatedAt: T1 }, { id: 'f', deleted: true, updatedAt: T1 }];
  const out = mergeById(local, cloud);
  assert.deepEqual(ids(out), ['d', 'e', 'f']);
  assert.equal(out.find(r => r.id === 'd').deleted, true);
});

test('mergeById: does not mutate inputs', () => {
  const local = [{ id: 'a', v: 1, updatedAt: T2 }, { id: 'b' }];
  const cloud = [{ id: 'a', v: 2, updatedAt: T1 }, { id: 'c' }];
  const lc = clone(local), cc = clone(cloud);
  mergeById(local, cloud);
  assert.deepEqual(local, lc); assert.deepEqual(cloud, cc);
});

test('mergeDefault: pickRecord semantics', () => {
  assert.equal(mergeDefault({ id: 'p1', updatedAt: T2 }, { id: 'p2', updatedAt: T1 }).id, 'p1');
  assert.equal(mergeDefault({ id: 'p1', updatedAt: T1 }, { id: 'p2', updatedAt: T2 }).id, 'p2');
  assert.equal(mergeDefault({ id: 'p1', updatedAt: T1 }, { id: 'p2', updatedAt: T1 }).id, 'p2', 'tie -> cloud');
  assert.equal(mergeDefault({ id: 'p1', updatedAt: T1 }, { id: 'p2' }).id, 'p1', 'stamped beats unstamped');
  assert.equal(mergeDefault({ id: 'p1' }, { id: 'p2', updatedAt: T1 }).id, 'p2', 'stamped beats unstamped');
  assert.equal(mergeDefault({ id: 'p1' }, { id: 'p2' }).id, 'p2', 'neither stamped -> cloud');
});

test('mergeDefault: missing id on one side -> the other', () => {
  assert.equal(mergeDefault({ id: undefined, updatedAt: T2 }, { id: 'p2' }).id, 'p2');
  assert.equal(mergeDefault({ id: 'p1' }, { id: undefined, updatedAt: T2 }).id, 'p1');
  assert.equal(mergeDefault({ id: 'p1', updatedAt: T1 }, {}).id, 'p1');
  assert.equal(mergeDefault({}, { id: 'p2', updatedAt: T1 }).id, 'p2');
});

test('mergeDefault: winner keeps its updatedAt', () => {
  const r = mergeDefault({ id: 'p1', updatedAt: T2 }, { id: 'p2', updatedAt: T1 });
  assert.equal(r.updatedAt, T2);
});
