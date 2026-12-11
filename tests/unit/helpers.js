'use strict';
// Shared helpers for unit tests (not a test file itself: no ".test." in the name).
const path = require('node:path');

const CORE_PATH = path.join(__dirname, '..', '..', 'core.js');
const core = require(CORE_PATH);

const clone = v => JSON.parse(JSON.stringify(v));

// Deterministic PRNG (mulberry32) so property-test failures are reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ISO stamp helper: minute offset from a fixed base
function stamp(min) {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + min * 60000).toISOString();
}

function ids(arr) { return (arr || []).map(r => r.id).sort(); }

module.exports = { core, CORE_PATH, clone, rng, stamp, ids };
