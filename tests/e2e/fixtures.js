'use strict';
// Fake sample data builders (all times UTC; devices run with timezoneId 'UTC').

const OLD_STAMP = '2026-11-01T10:00:00.000Z';
const pad = n => String(n).padStart(2, '0');

/** session on `date` starting at HH:MM (UTC) lasting `hours`. extra: {updatedAt, projectId, note, deleted} */
function mkSession(id, date, hhmm, hours, extra) {
  const start = new Date(date + 'T' + hhmm + ':00.000Z');
  const end = new Date(start.getTime() + hours * 3600e3);
  return Object.assign({ id, date, start: start.toISOString(), end: end.toISOString(),
    seconds: Math.round(hours * 3600), projectId: 'p_default' }, extra || {});
}

const stamped = s => Object.assign({}, s, { updatedAt: OLD_STAMP });
const unstamped = s => { const c = Object.assign({}, s); delete c.updatedAt; return c; };

function projects(extra) {
  return [{ id: 'p_default', name: 'General' }].concat(extra || []);
}

/** local settings blob (wht_settings_v1) */
function settings(opts) {
  opts = opts || {};
  const s = { projects: opts.projects || projects(), defaultProjectId: opts.defaultProjectId || 'p_default', dayNotes: opts.dayNotes || {} };
  if (opts.dayNotesMeta) s.dayNotesMeta = opts.dayNotesMeta;
  if (opts.defaultProjectUpdatedAt) s.defaultProjectUpdatedAt = opts.defaultProjectUpdatedAt;
  return s;
}

/** legacy cloud file shape: {sessions, projects, defaultProjectId, dayNotes, exportedAt} (+ optional new fields) */
function cloudDoc(sessions, opts) {
  opts = opts || {};
  const d = { sessions, projects: opts.projects || projects(), defaultProjectId: opts.defaultProjectId || 'p_default',
    dayNotes: opts.dayNotes || {}, exportedAt: '2026-11-15T12:00:00.000Z' };
  if (opts.defaultProjectUpdatedAt) d.defaultProjectUpdatedAt = opts.defaultProjectUpdatedAt;
  if (opts.dayNotesMeta) d.dayNotesMeta = opts.dayNotesMeta;
  return d;
}

const activeIds = arr => (Array.isArray(arr) ? arr : []).filter(s => s && !s.deleted).map(s => s.id).sort();
const allIds = arr => (Array.isArray(arr) ? arr : []).filter(Boolean).map(s => s.id).sort();
const missing = (have, want) => want.filter(x => !have.includes(x));

module.exports = { OLD_STAMP, pad, mkSession, stamped, unstamped, projects, settings, cloudDoc, activeIds, allIds, missing };
