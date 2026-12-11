'use strict';
// Contract tests: mergeDayNotes(localNotes, localMeta, cloudNotes, cloudMeta) -> {notes, meta}
const test = require('node:test');
const assert = require('node:assert/strict');
const { core, clone, stamp } = require('./helpers');
const { mergeDayNotes } = core;

const D = '2026-03-02';
const T1 = stamp(10), T2 = stamp(20);

test('legacy (no meta): equal -> that', () => {
  const r = mergeDayNotes({ [D]: 'same' }, {}, { [D]: 'same' }, {});
  assert.equal(r.notes[D], 'same');
});

test('legacy: one side empty / missing -> the non-empty', () => {
  assert.equal(mergeDayNotes({ [D]: 'local' }, {}, { [D]: '' }, {}).notes[D], 'local');
  assert.equal(mergeDayNotes({ [D]: '' }, {}, { [D]: 'cloud' }, {}).notes[D], 'cloud');
  assert.equal(mergeDayNotes({}, {}, { [D]: 'cloud' }, {}).notes[D], 'cloud');
  assert.equal(mergeDayNotes({ [D]: 'local' }, {}, {}, {}).notes[D], 'local');
  assert.equal(mergeDayNotes(undefined, undefined, { [D]: 'cloud' }, undefined).notes[D], 'cloud');
  assert.equal(mergeDayNotes({ [D]: 'local' }, undefined, undefined, undefined).notes[D], 'local');
});

test('legacy: one contains the other -> the longer', () => {
  assert.equal(mergeDayNotes({ [D]: 'met client' }, {}, { [D]: 'met client, sent invoice' }, {}).notes[D], 'met client, sent invoice');
  assert.equal(mergeDayNotes({ [D]: 'met client, sent invoice' }, {}, { [D]: 'met client' }, {}).notes[D], 'met client, sent invoice');
});

test('legacy: different texts -> both kept, local first', () => {
  const r = mergeDayNotes({ [D]: 'LOCAL-TEXT' }, {}, { [D]: 'CLOUD-TEXT' }, {});
  const t = r.notes[D];
  assert.ok(t.includes('LOCAL-TEXT') && t.includes('CLOUD-TEXT'), 'both kept: ' + JSON.stringify(t));
  assert.ok(t.indexOf('LOCAL-TEXT') < t.indexOf('CLOUD-TEXT'), 'local first: ' + JSON.stringify(t));
});

test('legacy note (no meta anywhere) loads into an empty device and survives', () => {
  const r = mergeDayNotes({}, {}, { [D]: 'legacy note' }, undefined);
  assert.equal(r.notes[D], 'legacy note');
  // and survives a second merge against the same legacy cloud
  const r2 = mergeDayNotes(r.notes, r.meta, { [D]: 'legacy note' }, undefined);
  assert.equal(r2.notes[D], 'legacy note');
});

test('meta on either side -> pickRecord: newer stamp wins its text', () => {
  let r = mergeDayNotes({ [D]: 'new local' }, { [D]: { updatedAt: T2 } }, { [D]: 'old cloud' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], 'new local');
  assert.equal(r.meta[D].updatedAt, T2);
  r = mergeDayNotes({ [D]: 'old local' }, { [D]: { updatedAt: T1 } }, { [D]: 'new cloud' }, { [D]: { updatedAt: T2 } });
  assert.equal(r.notes[D], 'new cloud');
  assert.equal(r.meta[D].updatedAt, T2);
});

test('meta tie: cloud wins unless exactly one is deleted', () => {
  let r = mergeDayNotes({ [D]: 'l' }, { [D]: { updatedAt: T1 } }, { [D]: 'c' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], 'c');
  r = mergeDayNotes({ [D]: '' }, { [D]: { updatedAt: T1, deleted: true } }, { [D]: 'c' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], '');
  assert.equal(r.meta[D].deleted, true);
  r = mergeDayNotes({ [D]: 'l' }, { [D]: { updatedAt: T1 } }, { [D]: '' }, { [D]: { updatedAt: T1, deleted: true } });
  assert.equal(r.notes[D], '');
  assert.equal(r.meta[D].deleted, true);
});

test('a newer stamped local edit is never overwritten by an older or unstamped cloud value', () => {
  // older stamped cloud
  let r = mergeDayNotes({ [D]: 'edited' }, { [D]: { updatedAt: T2 } }, { [D]: 'stale' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], 'edited');
  // unstamped (legacy) cloud
  r = mergeDayNotes({ [D]: 'edited' }, { [D]: { updatedAt: T1 } }, { [D]: 'stale legacy' }, {});
  assert.equal(r.notes[D], 'edited');
  r = mergeDayNotes({ [D]: 'edited' }, { [D]: { updatedAt: T1 } }, { [D]: 'stale legacy' }, undefined);
  assert.equal(r.notes[D], 'edited');
  // and symmetric: stamped cloud beats unstamped local
  r = mergeDayNotes({ [D]: 'stale local' }, {}, { [D]: 'edited elsewhere' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], 'edited elsewhere');
});

test('a stamped deletion (Clear all) is not resurrected by an older or unstamped cloud value', () => {
  const lm = { [D]: { updatedAt: T2, deleted: true } };
  let r = mergeDayNotes({ [D]: '' }, lm, { [D]: 'old text' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], '');
  assert.equal(r.meta[D].deleted, true);
  r = mergeDayNotes({ [D]: '' }, lm, { [D]: 'old legacy text' }, {});
  assert.equal(r.notes[D], '');
  assert.equal(r.meta[D].deleted, true);
  // deletion coming from the cloud side also wins over older/unstamped local text
  r = mergeDayNotes({ [D]: 'old local' }, {}, { [D]: '' }, lm);
  assert.equal(r.notes[D], '');
  assert.equal(r.meta[D].deleted, true);
});

test('deleted winner -> text "" even if that side still carries text', () => {
  const r = mergeDayNotes({ [D]: 'leftover' }, { [D]: { updatedAt: T2, deleted: true } }, { [D]: 'x' }, { [D]: { updatedAt: T1 } });
  assert.equal(r.notes[D], '');
  assert.equal(r.meta[D].deleted, true);
});

test('a newer edit after a deletion wins over that deletion', () => {
  const r = mergeDayNotes({ [D]: 'rewritten' }, { [D]: { updatedAt: T2 } }, { [D]: '' }, { [D]: { updatedAt: T1, deleted: true } });
  assert.equal(r.notes[D], 'rewritten');
  assert.ok(!r.meta[D].deleted);
});

test('several dates are merged independently and none is dropped', () => {
  const r = mergeDayNotes(
    { '2026-01-01': 'a', '2026-01-02': 'b-local' }, { '2026-01-02': { updatedAt: T2 } },
    { '2026-01-02': 'b-cloud', '2026-01-03': 'c' }, { '2026-01-02': { updatedAt: T1 } });
  assert.deepEqual(Object.keys(r.notes).sort(), ['2026-01-01', '2026-01-02', '2026-01-03']);
  assert.equal(r.notes['2026-01-01'], 'a');
  assert.equal(r.notes['2026-01-02'], 'b-local');
  assert.equal(r.notes['2026-01-03'], 'c');
});

test('mergeDayNotes does not mutate inputs', () => {
  const ln = { [D]: 'l' }, lm = { [D]: { updatedAt: T1 } }, cn = { [D]: 'c', x: 'y' }, cm = { [D]: { updatedAt: T2, deleted: true } };
  const s = clone([ln, lm, cn, cm]);
  mergeDayNotes(ln, lm, cn, cm);
  assert.deepEqual([ln, lm, cn, cm], s);
});
