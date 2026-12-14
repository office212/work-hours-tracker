/* Work Hours Tracker - stopwatch, history, edit, manual entry, Google Drive sync */
'use strict';

/* Hardcoded OAuth Client ID (public by design, restricted to office212.github.io) */
const DEFAULT_CLIENT_ID = '860448133334-4c5525pl6ok2k2mke3bgjrutmt104t0r.apps.googleusercontent.com';

/* ---------- Storage keys ---------- */
const LS_SESSIONS = 'wht_sessions_v1';
const LS_SETTINGS = 'wht_settings_v1';
const LS_TIMER = 'wht_timer_v1';
const LS_TOKEN = 'wh_token';
const LS_TOKEN_EXP = 'wh_token_exp';     // ms epoch when the access token expires
const LS_SIGNED_IN = 'wh_signed_in';     // '1' once signed in; kept when the token expires
const LS_DIRTY = 'wh_dirty';             // '1' while local changes have not reached the cloud
const SS_OAUTH_STATE = 'wh_oauth_state'; // sessionStorage: anti-CSRF nonce for the OAuth redirect

function loadSessions() {
  try { return JSON.parse(localStorage.getItem(LS_SESSIONS)) || []; }
  catch { return []; }
}
function saveSessions(s) { localStorage.setItem(LS_SESSIONS, JSON.stringify(s)); }

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(LS_SETTINGS)) || {}; }
  catch { return {}; }
}
function saveSettings(s) { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); }

/* ---------- App state (declared up front so every function below can use it) ---------- */
let sessions = loadSessions();
let settings = loadSettings();

let timerProjectId = null; // current selection on timer tab
let dayFilter = 'all', weekFilter = 'all', monthFilter = 'all', statsFilter = 'all';

// Stopwatch
let swState = 'idle';
let swStart = 0;
let swElapsed = 0;
let swFirstStart = 0; // actual wall-clock time of first Start (for correct start/end display)
let rafId = null;

// Day page
let dayCursor = dateKey(new Date());
let dayNoteTimer = null;      // debounce for the day note textarea
let dayNotePendingDay = null; // day the pending note belongs to
let dayNotePendingText = '';  // its text, captured at input time

// Sync
let gToken = null;
let lastPushTime = null;
let lastPullTime = null;
let lastSyncError = null;

function getClientId() {
  // settings.clientId: legacy self-hosting override (no UI anymore, still honored)
  return settings.clientId || DEFAULT_CLIENT_ID;
}

/* ---------- Projects ---------- */
function getProjects() {
  if (!settings.projects || !settings.projects.length) {
    settings.projects = [{ id: 'p_default', name: 'General' }];
    settings.defaultProjectId = 'p_default';
    saveSettings(settings);
  }
  // ensure default is valid (skip soft-deleted)
  const active = settings.projects.filter(p => !p.deleted);
  if (!active.find(p => p.id === settings.defaultProjectId)) {
    if (active.length) {
      settings.defaultProjectId = active[0].id;
      saveSettings(settings);
    }
  }
  return active;
}

function getProject(id) {
  return getProjects().find(p => p.id === id) || getProjects()[0];
}

function getDefaultProjectId() {
  getProjects();
  return settings.defaultProjectId;
}

// migrate old sessions without projectId
function migrateSessions() {
  const defId = getDefaultProjectId();
  let changed = false;
  sessions.forEach(s => {
    if (!s.projectId) { s.projectId = defId; changed = true; }
  });
  if (changed) saveSessions(sessions);
}

function getTimerProjectId() {
  if (!timerProjectId || !getProject(timerProjectId) || getProject(timerProjectId).id !== timerProjectId) {
    timerProjectId = getDefaultProjectId();
  }
  return timerProjectId;
}

function fillProjectSelect(sel, includeAll) {
  const cur = sel.value;
  sel.innerHTML = '';
  if (includeAll) {
    const o = document.createElement('option');
    o.value = 'all'; o.textContent = 'All Projects';
    sel.appendChild(o);
  }
  getProjects().forEach(p => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name + (p.id === getDefaultProjectId() ? ' ★' : '');
    sel.appendChild(o);
  });
  if (cur) sel.value = cur;
}

function refreshProjectUI() {
  fillProjectSelect($('timerProject'), false);
  $('timerProject').value = getTimerProjectId();
  paintTimerProject();
  fillProjectSelect($('editProject'), false);
  fillProjectSelect($('dayFilter'), true);
  $('dayFilter').value = dayFilter;
  fillProjectSelect($('weekFilter'), true);
  $('weekFilter').value = weekFilter;
  fillProjectSelect($('monthFilter'), true);
  $('monthFilter').value = monthFilter;
  fillProjectSelect($('statsFilter'), true);
  $('statsFilter').value = statsFilter;
  renderProjectList();
}

function filteredSessions(list, filter) {
  const active = list.filter(s => !s.deleted);
  if (!filter || filter === 'all') return active;
  return active.filter(s => s.projectId === filter);
}

/* ---------- Helpers ---------- */
const $ = id => document.getElementById(id);

function pad(n) { return String(n).padStart(2, '0'); }

function fmtHMS(totalSec) {
  totalSec = Math.floor(totalSec);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return pad(h) + ':' + pad(m) + ':' + pad(s);
}

function fmtHours(sec) { return (sec / 3600).toFixed(2); }

/* Human-friendly duration: "25 min", "1h 5m" (display only; exports keep decimal hours) */
function fmtDur(sec) {
  const totalMin = Math.round(sec / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return m + ' min';
  return m === 0 ? h + 'h' : h + 'h ' + m + 'm';
}

function dateKey(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function fmtDateLong(key) {
  return parseKey(key).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function fmtTimeInput(iso) {
  const d = new Date(iso);
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function sessionsFor(key) { return sessions.filter(s => s.date === key && !s.deleted); }
// Helper: only non-deleted sessions for display and stats
function activeSessions() { return sessions.filter(s => !s.deleted); }
function totalFor(key) { return sessionsFor(key).reduce((a, s) => a + s.seconds, 0); }

function weekStart(date) {
  const d = new Date(date);
  d.setDate(d.getDate() - d.getDay());
  d.setHours(0, 0, 0, 0);
  return d;
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 2600);
}

function errMsg(e) { return String((e && e.message) || e); }

/* ---------- Day notes (strings in settings.dayNotes, timestamps in settings.dayNotesMeta) ---------- */
function getDayNotes() {
  if (!settings.dayNotes) { settings.dayNotes = {}; saveSettings(settings); }
  return settings.dayNotes;
}
function getDayNotesMeta() {
  if (!settings.dayNotesMeta) settings.dayNotesMeta = {};
  return settings.dayNotesMeta;
}
// Store a note with a timestamp; '' is a (soft) deletion. Returns true if anything changed.
function setDayNote(day, text, force) {
  const notes = getDayNotes(), meta = getDayNotesMeta();
  if (!force && (notes[day] || '') === text && (meta[day] || !text)) return false;
  notes[day] = text;
  meta[day] = text ? { updatedAt: new Date().toISOString() } : { updatedAt: new Date().toISOString(), deleted: true };
  saveSettings(settings);
  markDirty();
  return true;
}

/* ---------- Local change tracking ---------- */
let changeSeq = 0;
function markDirty() {
  changeSeq++;
  try { localStorage.setItem(LS_DIRTY, '1'); } catch (e) {}
}
function isDirty() {
  try { return localStorage.getItem(LS_DIRTY) === '1'; } catch (e) { return true; }
}
function hasLocalData() {
  return sessions.length > 0 ||
    Object.values(settings.dayNotes || {}).some(Boolean) ||
    (settings.projects || []).some(p => p.id !== 'p_default');
}

/* ---------- Google Drive sync (private appDataFolder) ---------- */
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DATA_FILENAME = 'work-hours.json';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

function saveToken(t, expiresInSec) {
  try {
    if (t) {
      localStorage.setItem(LS_TOKEN, t);
      if (expiresInSec) localStorage.setItem(LS_TOKEN_EXP, String(Date.now() + expiresInSec * 1000));
      else localStorage.removeItem(LS_TOKEN_EXP);
      localStorage.setItem(LS_SIGNED_IN, '1');
    } else {
      localStorage.removeItem(LS_TOKEN);
      localStorage.removeItem(LS_TOKEN_EXP);
    }
  } catch (e) {}
}
function tokenExpiry() {
  try { return Number(localStorage.getItem(LS_TOKEN_EXP)) || 0; } catch (e) { return 0; }
}

function setSyncUI(state) {
  // state: 'off' | 'on' | 'syncing' | 'error'
  const dot = $('syncDot');
  if (dot) dot.className = 'sync-dot ' + (state === 'on' ? 'on' : 'off');
  const labels = {
    off: 'Not signed in.',
    on: 'Signed in. Your hours are private to your Google account.',
    syncing: 'Loading your hours...',
    error: 'Sync failed. Try signing in again.'
  };
  const info = $('accountInfo');
  if (info) info.textContent = labels[state] || labels.off;
}

function showApp() {
  $('loginGate').classList.add('hidden');
  $('mainApp').classList.remove('hidden');
}

function showGate() {
  $('mainApp').classList.add('hidden');
  $('loginGate').classList.remove('hidden');
}

const REDIRECT_URI = window.location.origin + window.location.pathname;

// Direct OAuth redirect: plain page navigation, never a popup
function startGoogleSignIn() {
  flushDayNote(); // everything else is already in localStorage
  const state = WHCore.newId('st');
  try { sessionStorage.setItem(SS_OAUTH_STATE, state); } catch (e) {}
  const params = new URLSearchParams({
    client_id: getClientId(),
    redirect_uri: REDIRECT_URI,
    response_type: 'token',
    scope: DRIVE_SCOPE,
    prompt: 'select_account',
    include_granted_scopes: 'true',
    state
  });
  window.location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
}

// Handle the redirect back from Google (token arrives in URL hash). True if it took over the startup.
function handleRedirectResult() {
  const hash = window.location.hash;
  if (!hash) return false;
  const params = new URLSearchParams(hash.substring(1));
  if (!params.has('access_token') && !params.has('error')) return false;
  // clean the token out of the address bar
  try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) {}
  let expected = null;
  try { expected = sessionStorage.getItem(SS_OAUTH_STATE); sessionStorage.removeItem(SS_OAUTH_STATE); } catch (e) {}
  if (params.get('error')) {
    toast('Google sign-in was cancelled');
    return false;
  }
  const token = params.get('access_token');
  if (!token) return false;
  if (!expected || params.get('state') !== expected) {
    // Not a response to a sign-in this tab started: refuse the token
    console.warn('OAuth state mismatch, token rejected');
    toast('Sign-in could not be verified, please sign in again');
    return false;
  }
  completeLogin(token, Number(params.get('expires_in')) || 3600);
  return true;
}

function wasSignedIn() {
  try { return !!(localStorage.getItem(LS_TOKEN) || localStorage.getItem(LS_SIGNED_IN) === '1'); }
  catch (e) { return false; }
}

// Token gone or expired: keep the app and local data, offer Reconnect
function setDisconnected(msg) {
  gToken = null;
  saveToken(null);
  stopAutoSync();
  clearTimeout(renewTimer);
  setSyncUI('error');
  lastSyncError = msg || 'Session expired. Tap "Reconnect" in the Account tab to resume sync.';
  updateSyncStatus();
}

// Try to restore the previous session without asking the user to sign in again
async function tryRestoreSession() {
  // 1. Coming back from Google redirect?
  if (handleRedirectResult()) return;
  // 2. Signed in on a previous visit? Local data is always shown, token or not.
  if (!wasSignedIn()) { showGate(); return; }
  try { localStorage.setItem(LS_SIGNED_IN, '1'); } catch (e) {}
  showApp();
  renderAll();
  const saved = (() => { try { return localStorage.getItem(LS_TOKEN); } catch (e) { return null; } })();
  const exp = tokenExpiry();
  if (!saved || (exp && exp < Date.now() + 30000)) {
    setDisconnected();
    toast('Session expired, tap Reconnect in Account to sync');
    silentRenew();
    return;
  }
  gToken = saved;
  scheduleRenewal();
  setSyncUI('syncing');
  startAutoSync();
  const r = await requestSync();
  if (r.ok) setSyncUI('on');
  else if (gToken) {
    // network or other transient error: keep working with local data
    setSyncUI('error');
    lastSyncError = 'Offline mode: ' + r.error;
    updateSyncStatus();
    toast('Offline: showing local data');
  } else {
    toast('Session expired, tap Reconnect in Account to sync');
  }
}

async function completeLogin(token, expiresInSec) {
  gToken = token;
  saveToken(token, expiresInSec);
  scheduleRenewal();
  showApp();
  renderAll();
  setSyncUI('syncing');
  startAutoSync();
  // Pull + merge + push: changes made while disconnected are uploaded too
  const r = await requestSync();
  setSyncUI(r.ok ? 'on' : 'error');
  if (!r.ok) lastSyncError = 'Sync failed: ' + r.error;
  updateSyncStatus();
  toast('Welcome back.');
}

/* ----- Silent token renewal (Google Identity Services token client) -----
 * Best effort: if the GIS script cannot load, or the browser blocks it, nothing
 * breaks; the user sees "Reconnect" and uses the redirect sign-in as before. */
let renewTimer = null;
let gisLoading = null;
function loadGis() {
  if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve(true);
  if (gisLoading) return gisLoading;
  gisLoading = new Promise(resolve => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve(!!(window.google && google.accounts && google.accounts.oauth2));
    s.onerror = () => { gisLoading = null; resolve(false); };
    document.head.appendChild(s);
  });
  return gisLoading;
}

let renewing = null;
function silentRenew() {
  if (renewing) return renewing;
  renewing = (async () => {
    if (!navigator.onLine) return false;
    if (!(await loadGis())) return false;
    return new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      try {
        const client = google.accounts.oauth2.initTokenClient({
          client_id: getClientId(),
          scope: DRIVE_SCOPE,
          prompt: '',
          callback: resp => {
            if (resp && resp.access_token && google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
              acceptRenewedToken(resp.access_token, Number(resp.expires_in) || 3600);
              finish(true);
            } else finish(false);
          },
          error_callback: () => finish(false)
        });
        client.requestAccessToken({ prompt: '' });
      } catch (e) { finish(false); }
      setTimeout(() => finish(false), 20000);
    });
  })().finally(() => { renewing = null; });
  return renewing;
}

function acceptRenewedToken(token, expiresInSec) {
  const wasOff = !gToken;
  gToken = token;
  saveToken(token, expiresInSec);
  scheduleRenewal();
  lastSyncError = null;
  setSyncUI('on');
  updateSyncStatus();
  if (wasOff) { startAutoSync(); requestSync(); }
}

function scheduleRenewal() {
  clearTimeout(renewTimer);
  const exp = tokenExpiry();
  if (!exp) return;
  const wait = Math.max(5000, exp - Date.now() - 5 * 60 * 1000);
  renewTimer = setTimeout(() => { silentRenew(); }, wait);
}

function initAuth() {
  tryRestoreSession();
}

// Single sign-in button: direct redirect to Google, no popup ever
$('btnGoogleSignin').onclick = () => startGoogleSignIn();

$('btnReconnect').onclick = () => {
  startGoogleSignIn();
};

function wipeLocalData() {
  gToken = null;
  saveToken(null);
  stopAutoSync();
  clearTimeout(renewTimer);
  // Privacy: clear local data so another account on this browser doesn't see it
  sessions = [];
  settings = {};
  try {
    localStorage.removeItem(LS_SESSIONS);
    localStorage.removeItem(LS_SETTINGS);
    localStorage.removeItem(LS_TIMER);
    localStorage.removeItem(LS_SIGNED_IN);
    localStorage.removeItem(LS_DIRTY);
  } catch (e) {}
  timerProjectId = null;
  swState = 'idle'; swStart = 0; swElapsed = 0; swFirstStart = 0;
  if (rafId) cancelAnimationFrame(rafId);
  document.title = 'Work Hours Tracker';
}

$('btnGoogleOut').onclick = async () => {
  flushDayNote();
  // Upload first. Local data is only wiped once it is safely in the cloud,
  // or the user explicitly accepts losing it.
  let synced = false, why = '';
  if (gToken) {
    toast('Saving to Google Drive...');
    const r = await requestSync();
    synced = r.ok && !isDirty();
    why = r.ok ? 'new changes were made meanwhile' : r.error;
  } else {
    why = 'sync is disconnected';
  }
  if (!synced && hasLocalData()) {
    const ok = confirm('Your latest changes could not be saved to Google Drive (' + why + ').\n\n' +
      'Signing out deletes them from this device for good. To keep them, press Cancel, then Reconnect or export a Full Backup.\n\n' +
      'Sign out and delete unsaved data anyway?');
    if (!ok) { toast('Sign out cancelled, your data is kept'); return; }
  }
  if (swState !== 'idle' && !confirm('The running timer (' + fmtHMS(swTotalMs() / 1000) + ') will be discarded. Sign out anyway?')) {
    toast('Sign out cancelled, your data is kept');
    return;
  }
  const token = gToken;
  wipeLocalData();
  if (token) {
    try { await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), { method: 'POST' }); } catch (e) {}
  }
  setSyncUI('off');
  showGate();
  toast('Signed out');
};

async function dFetch(url, opts, rawText) {
  opts = opts || {};
  opts.headers = Object.assign({}, opts.headers, { Authorization: 'Bearer ' + gToken });
  const r = await fetch(url, opts);
  if (r.status === 401) {
    // token expired mid-session: don't lock the app, just mark sync as disconnected;
    // user keeps working locally and can reconnect from the Account tab
    setDisconnected();
    toast('Sync disconnected, please reconnect in Account tab');
    silentRenew();
  }
  if (!r.ok) {
    const err = new Error('Drive API ' + r.status);
    err.status = r.status;
    throw err;
  }
  if (rawText) return r.text();
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}

/* ----- Sync engine -----
 * One sync = read every cloud copy, merge them with local data (WHCore.mergeDocs:
 * union by id, newest updatedAt wins, soft deletes kept), save the result locally,
 * and upload it only if the cloud differs. The upload is always a superset of what
 * was read, and is re-checked against the file's version right before writing, so
 * a stale device can never remove another device's data. Cloud files are never
 * deleted: unreadable or duplicate copies are renamed and kept as backups. */

function localDoc() {
  getProjects();
  return {
    sessions,
    projects: settings.projects,
    defaultProjectId: settings.defaultProjectId,
    defaultProjectUpdatedAt: settings.defaultProjectUpdatedAt,
    dayNotes: getDayNotes(),
    dayNotesMeta: getDayNotesMeta(),
    dailyGoalMinutes: settings.dailyGoalMinutes,
    dailyGoalUpdatedAt: settings.dailyGoalUpdatedAt
  };
}

function backupName(kind) {
  return 'work-hours.' + kind + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
}

async function renameCloudFile(id, name) {
  await dFetch(DRIVE + '/' + id, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name })
  });
}

// Read all cloud copies. Throws on any network/API error (then nothing is uploaded).
async function readCloud() {
  const q = encodeURIComponent("'appDataFolder' in parents and name='" + DATA_FILENAME + "' and trashed=false");
  const list = await dFetch(DRIVE + '?q=' + q + '&spaces=appDataFolder&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime,version)');
  const files = [];
  for (const f of (list && list.files) || []) {
    const text = await dFetch(DRIVE + '/' + f.id + '?alt=media', null, true);
    let doc = null;
    try { doc = JSON.parse(text); } catch (e) {}
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      // Unreadable: keep it as a backup under another name, never delete it
      console.warn('Cloud file ' + f.id + ' is unreadable, moving it aside');
      await renameCloudFile(f.id, backupName('unreadable'));
      toast('A damaged cloud file was kept aside as a backup');
      continue;
    }
    files.push({ id: f.id, version: f.version, doc });
  }
  return files; // newest first
}

// Merge cloud data into local state; returns true if local data changed
function applyCloud(cloudDoc) {
  flushDayNote(true);
  const before = localDoc();
  const m = WHCore.mergeDocs(before, cloudDoc);
  if (WHCore.docsEqual(m, before)) return false;
  const oldDefault = settings.defaultProjectId;
  sessions = m.sessions;
  saveSessions(sessions);
  settings.projects = m.projects;
  if (m.defaultProjectId) settings.defaultProjectId = m.defaultProjectId;
  if (m.defaultProjectUpdatedAt) settings.defaultProjectUpdatedAt = m.defaultProjectUpdatedAt;
  settings.dayNotes = m.dayNotes;
  settings.dayNotesMeta = m.dayNotesMeta;
  if (m.dailyGoalMinutes != null) {
    settings.dailyGoalMinutes = m.dailyGoalMinutes;
    if (m.dailyGoalUpdatedAt) settings.dailyGoalUpdatedAt = m.dailyGoalUpdatedAt;
  }
  saveSettings(settings);
  // A running/paused timer keeps its project. When idle, the selection follows
  // the new default only if it was on the old default.
  if (settings.defaultProjectId !== oldDefault && swState === 'idle' &&
      (!timerProjectId || timerProjectId === oldDefault)) {
    timerProjectId = settings.defaultProjectId;
  }
  migrateSessions();
  refreshProjectUI();
  renderAll();
  return true;
}

function hasSyncableData(doc) {
  return (doc.sessions || []).length > 0 ||
    Object.keys(doc.dayNotes || {}).length > 0 ||
    (doc.projects || []).some(p => p.id !== 'p_default' || p.updatedAt);
}

async function uploadDoc(fileId, doc) {
  const payload = JSON.stringify(Object.assign({}, doc, { exportedAt: new Date().toISOString() }));
  if (fileId) {
    // Update existing file: simple media upload (just the JSON)
    const j = await dFetch(DRIVE_UPLOAD + '/' + fileId + '?uploadType=media', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: payload
    });
    return (j && j.id) || fileId;
  }
  // Create new file: multipart with metadata
  const metadata = { name: DATA_FILENAME, parents: ['appDataFolder'], mimeType: 'application/json' };
  const boundary = 'wht' + Date.now();
  const body =
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: application/json\r\n\r\n' +
    payload + '\r\n' +
    '--' + boundary + '--';
  const j = await dFetch(DRIVE_UPLOAD + '?uploadType=multipart', {
    method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body
  });
  return j && j.id;
}

// Every id the cloud had must still be in what we upload (belt and braces over the merge)
function assertSuperset(next, prev) {
  const ids = arr => new Set((arr || []).filter(x => x && x.id != null).map(x => x.id));
  const n = ids(next.sessions), np = ids(next.projects);
  for (const id of ids(prev.sessions)) if (!n.has(id)) throw new Error('Safety check: upload would drop session ' + id);
  for (const id of ids(prev.projects)) if (!np.has(id)) throw new Error('Safety check: upload would drop project ' + id);
}

async function doSync() {
  if (!gToken) return { ok: false, error: 'Not signed in' };
  flushDayNote(true);
  const seqAtStart = changeSeq;
  const finishOk = () => {
    if (changeSeq === seqAtStart) { try { localStorage.removeItem(LS_DIRTY); } catch (e) {} }
    return { ok: true };
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    let files;
    try { files = await readCloud(); }
    catch (e) { if (e.status === 404) continue; throw e; } // a file vanished mid-read: read again
    const cloudMerged = WHCore.mergeAll(files.map(f => f.doc));
    applyCloud(cloudMerged);
    lastPullTime = Date.now();
    const primary = files[0] || null;
    let doc = localDoc();
    if (primary && files.length === 1 && WHCore.docsEqual(doc, primary.doc)) return finishOk(); // cloud already up to date
    if (!primary && !hasSyncableData(doc)) return finishOk(); // nothing anywhere yet
    if (primary) {
      // Re-check right before writing: if another device wrote meanwhile, read again
      const meta = await dFetch(DRIVE + '/' + primary.id + '?fields=version');
      if (String(meta.version) !== String(primary.version)) continue;
    }
    doc = localDoc(); // include anything changed during the awaits
    assertSuperset(doc, cloudMerged);
    await uploadDoc(primary && primary.id, doc);
    lastPushTime = Date.now();
    // Duplicates are now merged into the primary file: keep them aside as backups
    for (const f of files.slice(1)) {
      try { await renameCloudFile(f.id, backupName('merged')); } catch (e) { console.warn('Could not rename duplicate', e); }
    }
    return finishOk();
  }
  return { ok: false, error: 'cloud data kept changing, will retry' };
}

// Serialized sync: at most one runs; a request made while one runs gets a fresh
// run right after it (so "Sync Now" never silently skips). Background triggers
// (timer, focus) just join the running one.
let syncRunning = null, syncQueued = null;
function runSync() {
  syncRunning = doSync()
    .catch(e => { console.warn('Sync failed', e); return { ok: false, error: errMsg(e) }; })
    .then(r => {
      syncRunning = null;
      lastSyncError = r.ok ? null : 'Sync failed: ' + r.error;
      updateSyncStatus();
      return r;
    });
  return syncRunning;
}
function requestSync(opts) {
  if (!gToken) return Promise.resolve({ ok: false, error: 'not connected' });
  if (syncRunning) {
    if (opts && opts.background) return syncRunning;
    if (!syncQueued) {
      syncQueued = syncRunning.then(() => {
        syncQueued = null;
        return gToken ? runSync() : { ok: false, error: 'not connected' };
      });
    }
    return syncQueued;
  }
  return runSync();
}

let pushTimer = null;

function updateSyncStatus() {
  const el = $('syncStatus');
  if (!el) return;
  const fmt = t => t ? new Date(t).toLocaleTimeString() : 'never';
  el.innerHTML =
    'Local sessions: <b>' + activeSessions().length + '</b><br>' +
    'Local projects: <b>' + getProjects().length + '</b> (' + getProjects().map(p => escapeHtml(p.name)).join(', ') + ')<br>' +
    'Last upload: <b>' + fmt(lastPushTime) + '</b><br>' +
    'Last download: <b>' + fmt(lastPullTime) + '</b>' +
    (lastSyncError ? '<br><span style="color:var(--danger)">Error: ' + escapeHtml(lastSyncError) + '</span>' : '');
  // Show Reconnect button when not signed in (token expired)
  const recon = $('btnReconnect');
  if (recon) recon.style.display = gToken ? 'none' : '';
}

// Called after every local change
function drivePush() {
  markDirty();
  if (!gToken) return;
  // debounce: batch rapid changes into one sync
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => requestSync(), 1500);
}

// Periodic background sync: pull changes from other devices
let syncInterval = null;
function startAutoSync() {
  stopAutoSync();
  // sync every 30 seconds while signed in
  syncInterval = setInterval(() => {
    if (!gToken || document.hidden) return;
    requestSync({ background: true });
  }, 30000);
}
function stopAutoSync() {
  if (syncInterval) { clearInterval(syncInterval); syncInterval = null; }
}
// sync when tab becomes visible, window regains focus, or the network comes back
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && gToken) requestSync({ background: true });
});
window.addEventListener('focus', () => { if (gToken) requestSync({ background: true }); });
window.addEventListener('online', () => { if (gToken) requestSync({ background: true }); });

$('btnSyncNow').onclick = async () => {
  if (!gToken) { toast('Not signed in. Tap Reconnect to sync.'); return; }
  toast('Syncing...');
  const r = await requestSync();
  if (r.ok) toast('Sync complete: ' + activeSessions().length + ' sessions, ' + getProjects().length + ' projects');
  else toast('Sync failed: ' + r.error);
  updateSyncStatus();
  renderAll();
};

/* ---------- Projects settings UI ---------- */
function renderProjectList() {
  const box = $('projectList');
  if (!box) return;
  box.innerHTML = '';
  const defId = getDefaultProjectId();
  getProjects().forEach(p => {
    const count = sessions.filter(s => s.projectId === p.id && !s.deleted).length;
    const totalHrs = fmtDur(sessions.filter(s => s.projectId === p.id && !s.deleted).reduce((a, s) => a + s.seconds, 0));
    const row = document.createElement('div');
    row.className = 'project-row' + (p.id === defId ? ' is-default' : '');
    row.innerHTML =
      '<div><div class="project-name">' + escapeHtml(p.name) +
      (p.id === defId ? '<span class="default-badge">Default</span>' : '') + '</div>' +
      '<div class="project-meta">' + count + ' sessions · ' + totalHrs + '</div></div>' +
      '<div class="project-actions"></div>';
    const acts = row.querySelector('.project-actions');
    if (p.id !== defId) {
      const bDef = document.createElement('button');
      bDef.className = 'primary'; bDef.textContent = 'Set default';
      bDef.onclick = () => {
        settings.defaultProjectId = p.id;
        settings.defaultProjectUpdatedAt = new Date().toISOString();
        saveSettings(settings);
        timerProjectId = p.id;
        refreshProjectUI(); renderAll();
        toast('"' + p.name + '" is now the default project');
        drivePush();
      };
      acts.appendChild(bDef);
    }
    const bDel = document.createElement('button');
    bDel.className = 'danger'; bDel.textContent = 'Delete';
    bDel.onclick = () => deleteProject(p.id);
    acts.appendChild(bDel);
    box.appendChild(row);
  });
}

function escapeHtml(t) {
  const d = document.createElement('div');
  d.textContent = t;
  return d.innerHTML;
}

function deleteProject(id) {
  const p = getProject(id);
  const count = sessions.filter(s => s.projectId === id && !s.deleted).length;
  if (getProjects().length <= 1) { toast('Cannot delete the last project'); return; }
  const msg = count > 0
    ? 'Delete "' + p.name + '"? Its ' + count + ' sessions will move to the default project.'
    : 'Delete "' + p.name + '"?';
  if (!confirm(msg)) return;
  const defId = settings.defaultProjectId === id
    ? getProjects().find(x => x.id !== id).id
    : settings.defaultProjectId;
  sessions.forEach(s => { if (s.projectId === id && !s.deleted) { s.projectId = defId; s.updatedAt = new Date().toISOString(); } });
  // Soft delete: mark as deleted so sync propagates the deletion
  const proj = settings.projects.find(x => x.id === id);
  if (proj) { proj.deleted = true; proj.updatedAt = new Date().toISOString(); }
  if (settings.defaultProjectId !== defId) settings.defaultProjectUpdatedAt = new Date().toISOString();
  settings.defaultProjectId = defId;
  if (timerProjectId === id) timerProjectId = defId;
  // reset any filters pointing at the deleted project
  if (dayFilter === id) dayFilter = 'all';
  if (weekFilter === id) weekFilter = 'all';
  if (monthFilter === id) monthFilter = 'all';
  if (statsFilter === id) statsFilter = 'all';
  saveSettings(settings); saveSessions(sessions);
  refreshProjectUI(); renderAll();
  toast('Project deleted');
  drivePush();
}

$('btnAddProject').onclick = () => {
  const name = $('newProjectName').value.trim();
  if (!name) { toast('Enter a project name'); return; }
  if (getProjects().some(p => p.name.toLowerCase() === name.toLowerCase())) {
    toast('A project with this name already exists'); return;
  }
  const p = { id: WHCore.newId('p'), name, updatedAt: new Date().toISOString() };
  settings.projects.push(p);
  saveSettings(settings);
  $('newProjectName').value = '';
  refreshProjectUI();
  toast('Project "' + name + '" added');
  drivePush();
};
$('newProjectName').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnAddProject').click(); });

/* ---------- Stopwatch ---------- */

function saveTimerState() {
  try {
    localStorage.setItem(LS_TIMER, JSON.stringify({
      state: swState, swStart, swElapsed, swFirstStart, timerProjectId,
      savedAt: Date.now()
    }));
  } catch (e) {}
}

function restoreTimerState() {
  try {
    const t = JSON.parse(localStorage.getItem(LS_TIMER));
    if (!t) return;
    // If it was running when the page closed, resume counting from saved start
    // (Date.now-based, so time kept passing while away)
    if (t.state === 'running' || t.state === 'paused') {
      swState = t.state;
      swStart = t.swStart;
      swElapsed = t.swElapsed;
      swFirstStart = t.swFirstStart || t.swStart;
      if (t.timerProjectId) timerProjectId = t.timerProjectId;
      setState(swState);
    }
    // idle state needs no restore
  } catch (e) {}
}

function clearTimerState() {
  try { localStorage.removeItem(LS_TIMER); } catch (e) {}
}

function swTotalMs() {
  return swElapsed + (swState === 'running' ? Date.now() - swStart : 0);
}

let lastDialSec = -1;
function renderTimer(force) {
  const ms = swTotalMs();
  const t = fmtHMS(ms / 1000);
  $('timerDisplay').textContent = t;
  // Live elapsed time in the browser tab, like Google's stopwatch
  document.title = swState === 'idle' ? 'Work Hours Tracker' : t + ' · Work Hours';
  const sec = Math.floor(ms / 1000);
  if (force === true || sec !== lastDialSec) { lastDialSec = sec; renderDial(ms); updateLiveRibbon(); }
}

function tick() {
  renderTimer();
  rafId = requestAnimationFrame(tick);
}

function setState(state) {
  swState = state;
  saveTimerState();
  const pill = $('statusPill');
  const sub = $('timerSub');
  const toggle = $('btnToggle');
  // Central button: Start / Pause / Resume. Stop & Save sits on the side.
  $('btnStop').classList.toggle('hidden', state === 'idle');
  toggle.textContent = state === 'running' ? 'Pause' : state === 'paused' ? 'Resume' : 'Start';

  pill.className = 'status-pill';
  $('dial').classList.toggle('running', state === 'running');
  $('dial').classList.toggle('paused', state === 'paused');
  if (state === 'running') {
    pill.classList.add('running'); pill.textContent = 'Running';
    sub.textContent = 'Tracking your time... (Space = pause)';
    tick();
  } else if (state === 'paused') {
    pill.classList.add('paused'); pill.textContent = 'Paused';
    sub.textContent = 'Paused. Space = resume, or stop to save.';
    cancelAnimationFrame(rafId); renderTimer();
  } else {
    pill.textContent = 'Ready';
    sub.textContent = swElapsed > 0 ? 'Reset or start a new session' : 'Tap Start or press Space to begin';
    cancelAnimationFrame(rafId); renderTimer();
  }
}

function togglePauseResume() {
  if (swState === 'running') { swElapsed = swTotalMs(); setState('paused'); }
  else if (swState === 'paused') { swStart = Date.now(); setState('running'); }
}

function startPauseResume() {
  if (swState === 'idle') { swStart = Date.now(); swFirstStart = Date.now(); setState('running'); }
  else togglePauseResume();
}

$('btnToggle').onclick = startPauseResume;

// Spacebar = start/pause/resume (same as the central button), but only on the Timer tab and never while typing
document.addEventListener('keydown', e => {
  if (e.code !== 'Space' && e.key !== ' ') return;
  if ($('mainApp').classList.contains('hidden')) return;
  if (!$('page-timer').classList.contains('active')) return;
  if (!$('modalBackdrop').classList.contains('hidden')) return;
  const el = document.activeElement;
  const tag = el ? el.tagName : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (tag === 'BUTTON' && el) el.blur(); // avoid double-trigger on focused button
  e.preventDefault();
  startPauseResume();
});
$('btnReset').onclick = () => { swElapsed = 0; swFirstStart = 0; setState('idle'); clearTimerState(); };

$('btnStop').onclick = async () => {
  const totalMs = swTotalMs();
  if (totalMs < 1000) { toast('Session too short to save'); return; }
  const end = new Date();
  // Use actual first start time (not end - duration) so pauses don't shift it
  const start = new Date(swFirstStart || (end.getTime() - totalMs));
  const session = {
    id: WHCore.newId('s'),
    date: dateKey(start),
    start: start.toISOString(),
    end: end.toISOString(),
    seconds: Math.max(1, Math.round(totalMs / 1000)),
    projectId: getTimerProjectId(),
    updatedAt: new Date().toISOString()
  };
  sessions.push(session);
  saveSessions(sessions);
  swElapsed = 0; swFirstStart = 0; setState('idle'); clearTimerState();
  renderAll();
  toast('Session saved: ' + fmtDur(session.seconds) + ' → ' + getProject(session.projectId).name);
  drivePush();
};

$('timerProject').onchange = e => { timerProjectId = e.target.value; saveTimerState(); paintTimerProject(); };

/* ---------- Sessions: list, edit, delete ---------- */
function sessionRow(s) {
  const div = document.createElement('div');
  div.className = 'session';
  div.innerHTML =
    '<span class="session-dot" style="background:' + projectColor(s.projectId) + '"></span>' +
    '<div class="session-time">' + fmtTime(s.start) + ' - ' + fmtTime(s.end) +
    '<span class="session-proj">' + escapeHtml(getProject(s.projectId).name) + '</span>' +
    (s.note ? '<small class="session-note">' + escapeHtml(s.note) + '</small>' : '') + '</div>' +
    '<div class="session-actions">' +
    '<div class="session-dur">' + fmtDur(s.seconds) + '</div>' +
    '<button class="session-edit" data-id="' + s.id + '" title="Edit">✎</button>' +
    '<button class="session-del" data-id="' + s.id + '" title="Delete">×</button>' +
    '</div>';
  div.querySelector('.session-edit').onclick = e => { e.stopPropagation(); openModal(s.id); };
  div.querySelector('.session-del').onclick = e => {
    e.stopPropagation();
    if (!confirm('Delete this session?')) return;
    // Soft delete: mark as deleted so sync propagates the deletion.
    // Look it up by id: a sync may have replaced the object this row was built from.
    const cur = sessions.find(x => x.id === s.id);
    if (!cur) return;
    cur.deleted = true;
    cur.updatedAt = new Date().toISOString();
    saveSessions(sessions);
    renderAll();
    toast('Session deleted');
    drivePush();
  };
  return div;
}

function renderToday() {
  const key = dateKey(new Date());
  const list = sessionsFor(key).sort((a, b) => a.start.localeCompare(b.start));
  $('todayTotal').textContent = fmtDur(totalFor(key));
  const box = $('todaySessions');
  box.innerHTML = '';
  list.forEach(s => box.appendChild(sessionRow(s)));
  renderRibbon($('todayRibbon'), list, key, true);
}

/* ---------- Edit / Add modal ---------- */
let editingId = null;

function openModal(sessionId) {
  editingId = sessionId || null;
  refreshProjectUI();
  if (sessionId) {
    const s = sessions.find(x => x.id === sessionId);
    if (!s) return;
    $('modalTitle').textContent = 'Edit Session';
    $('editProject').value = s.projectId || getDefaultProjectId();
    $('editDate').value = s.date;
    $('editStart').value = fmtTimeInput(s.start);
    $('editEnd').value = fmtTimeInput(s.end);
    $('editNote').value = s.note || '';
  } else {
    $('modalTitle').textContent = 'Add Hours';
    $('editProject').value = getTimerProjectId();
    $('editDate').value = dayCursor || dateKey(new Date());
    $('editStart').value = '';
    $('editEnd').value = '';
    $('editNote').value = '';
  }
  updateModalDur();
  $('modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  $('modalBackdrop').classList.add('hidden');
  editingId = null;
}

function updateModalDur() {
  const d = $('editDate').value, st = $('editStart').value, en = $('editEnd').value;
  if (d && st && en) {
    const sec = WHCore.computeRange(d, st, en).seconds; // crossing midnight = next calendar day
    $('editDur').textContent = sec > 0 ? 'Duration: ' + fmtDur(sec) : 'End time must be after start time';
  } else {
    $('editDur').textContent = '';
  }
}

['editDate', 'editStart', 'editEnd'].forEach(id => $(id).addEventListener('input', updateModalDur));

$('btnModalCancel').onclick = closeModal;
$('modalBackdrop').onclick = e => { if (e.target === $('modalBackdrop')) closeModal(); };

$('btnModalSave').onclick = () => {
  const d = $('editDate').value, st = $('editStart').value, en = $('editEnd').value;
  const projId = $('editProject').value || getDefaultProjectId();
  const note = $('editNote').value.trim();
  if (!d || !st || !en) { toast('Fill in date, start and end time'); return; }
  const { start, end, seconds: sec } = WHCore.computeRange(d, st, en); // crossing midnight = next calendar day
  if (sec <= 0) { toast('End time must be after start time'); return; }

  if (editingId) {
    const s = sessions.find(x => x.id === editingId);
    if (s) {
      s.date = d;
      s.start = start.toISOString();
      s.end = end.toISOString();
      s.seconds = sec;
      s.projectId = projId;
      s.note = note;
      s.updatedAt = new Date().toISOString();
      drivePush();
      toast('Session updated');
    }
  } else {
    const s = {
      id: WHCore.newId('s'),
      date: d,
      start: start.toISOString(),
      end: end.toISOString(),
      seconds: sec,
      projectId: projId,
      note: note,
      updatedAt: new Date().toISOString()
    };
    sessions.push(s);
    drivePush();
    toast('Hours added: ' + fmtDur(sec));
  }
  saveSessions(sessions);
  closeModal();
  renderAll();
};

$('btnAddManual').onclick = () => openModal(null);
$('btnAddManualDay').onclick = () => openModal(null);

/* ---------- Day page ---------- */
function renderDay() {
  $('dayPicker').value = dayCursor;
  const list = filteredSessions(sessionsFor(dayCursor).sort((a, b) => a.start.localeCompare(b.start)), dayFilter);
  const totalSec = list.reduce((a, s) => a + s.seconds, 0);
  $('dayTotal').textContent = fmtDur(totalSec);
  $('dayCap').textContent = fmtDateLong(dayCursor) + ' · ' + list.length + ' session' + (list.length === 1 ? '' : 's') +
    (dayFilter !== 'all' ? ' · ' + getProject(dayFilter).name : '');
  // Don't clobber the note field while the user is typing in it
  if (document.activeElement !== $('dayNote')) {
    $('dayNote').value = getDayNotes()[dayCursor] || '';
  }
  const box = $('daySessions');
  box.innerHTML = '';
  list.forEach(s => box.appendChild(sessionRow(s)));
  renderRibbon($('dayRibbon'), list, dayCursor, dayCursor === dateKey(new Date()));
}
$('dayPicker').onchange = e => {
  flushDayNote();
  dayCursor = e.target.value; renderDay();
};
$('dayFilter').onchange = e => { dayFilter = e.target.value; renderDay(); };

// Save any pending note immediately (before a day switch, a sync, sign-in or page hide).
// noPush: called from inside a sync, which uploads it anyway.
function flushDayNote(noPush) {
  if (!dayNoteTimer) return;
  clearTimeout(dayNoteTimer);
  dayNoteTimer = null;
  const day = dayNotePendingDay, text = dayNotePendingText;
  dayNotePendingDay = null;
  if (day && setDayNote(day, text.trim()) && !noPush) drivePush();
}
$('dayNote').addEventListener('input', e => {
  if (dayNotePendingDay && dayNotePendingDay !== dayCursor) flushDayNote();
  clearTimeout(dayNoteTimer);
  dayNotePendingDay = dayCursor;
  dayNotePendingText = e.target.value;
  dayNoteTimer = setTimeout(() => flushDayNote(), 800);
});
// flush pending note if user leaves the page
window.addEventListener('pagehide', () => flushDayNote());

/* ---------- Week page ---------- */
let weekCursor = weekStart(new Date());

function renderWeek() {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekCursor);
    d.setDate(d.getDate() + i);
    days.push(d);
  }
  const end = new Date(weekCursor); end.setDate(end.getDate() + 6);
  const isThisWeek = dateKey(weekStart(new Date())) === dateKey(weekCursor);
  $('weekLabel').textContent = isThisWeek ? 'This Week' :
    weekCursor.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' - ' +
    end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  let weekSec = 0, maxSec = 1;
  const secs = days.map(d => {
    const s = filteredSessions(sessionsFor(dateKey(d)), weekFilter).reduce((a, x) => a + x.seconds, 0);
    weekSec += s; maxSec = Math.max(maxSec, s); return s;
  });

  $('weekTotal').textContent = fmtDur(weekSec);
  const worked = secs.filter(s => s > 0).length;
  $('weekCap').textContent = worked + ' of 7 days worked' +
    (weekFilter !== 'all' ? ' · ' + getProject(weekFilter).name : '');

  renderStackedWeek($('weekChart'), $('weekLegend'), days, weekFilter);
  const todayK = dateKey(new Date());

  const rows = $('weekRows');
  rows.innerHTML = '';
  days.forEach((d, i) => {
    const k = dateKey(d);
    const r = document.createElement('div');
    r.className = 'day-row' + (k === todayK ? ' today' : '');
    r.innerHTML = '<div class="dow">' + d.toLocaleDateString('en-US', { weekday: 'long' }) +
      '<small>' + d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + '</small></div>' +
      '<div class="hrs' + (secs[i] === 0 ? ' zero' : '') + '">' + (secs[i] === 0 ? '—' : fmtDur(secs[i])) + '</div>';
    r.style.cursor = 'pointer';
    r.onclick = () => { flushDayNote(); dayCursor = k; switchPage('day'); };
    rows.appendChild(r);
  });
}
$('weekPrev').onclick = () => { weekCursor.setDate(weekCursor.getDate() - 7); renderWeek(); };
$('weekNext').onclick = () => { weekCursor.setDate(weekCursor.getDate() + 7); renderWeek(); };

/* ---------- Month page ---------- */
let monthCursor = new Date(); monthCursor.setDate(1);

function renderMonth() {
  $('monthLabel').textContent = monthCursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const y = monthCursor.getFullYear(), m = monthCursor.getMonth();
  const daysIn = new Date(y, m + 1, 0).getDate();
  const firstDow = new Date(y, m, 1).getDay();
  let monthSec = 0, workedDays = 0;

  // totals (respect filter)
  for (let d = 1; d <= daysIn; d++) {
    const k = y + '-' + pad(m + 1) + '-' + pad(d);
    const s = filteredSessions(sessionsFor(k), monthFilter).reduce((a, x) => a + x.seconds, 0);
    if (s > 0) { monthSec += s; workedDays++; }
  }
  $('monthTotal').textContent = fmtDur(monthSec);
  $('monthCap').textContent = workedDays + ' day' + (workedDays === 1 ? '' : 's') + ' worked' +
    (monthFilter !== 'all' ? ' · ' + getProject(monthFilter).name : '');

  // calendar grid
  const grid = $('calGrid');
  grid.innerHTML = '';
  const dowNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  dowNames.forEach(n => {
    const h = document.createElement('div');
    h.className = 'cal-dow'; h.textContent = n;
    grid.appendChild(h);
  });

  const todayK = dateKey(new Date());
  const prevDays = new Date(y, m, 0).getDate();

  // leading days from previous month
  for (let i = firstDow - 1; i >= 0; i--) {
    const cell = document.createElement('div');
    cell.className = 'cal-day other-month';
    cell.innerHTML = '<div class="dnum">' + (prevDays - i) + '</div>';
    grid.appendChild(cell);
  }
  // current month days
  for (let d = 1; d <= daysIn; d++) {
    const k = y + '-' + pad(m + 1) + '-' + pad(d);
    const s = filteredSessions(sessionsFor(k), monthFilter).reduce((a, x) => a + x.seconds, 0);
    const cell = document.createElement('div');
    cell.className = 'cal-day' + (s > 0 ? ' has-hours ' + heatLevel(s) : '') + (k === todayK ? ' today' : '');
    cell.innerHTML = '<div class="dnum">' + d + '</div>' +
      (s > 0 ? '<div class="dhrs">' + fmtDur(s) + '</div>' : '');
    if (s > 0) {
      cell.onclick = () => { flushDayNote(); dayCursor = k; switchPage('day'); };
      cell.title = fmtDur(s) + ' — tap to view';
    }
    grid.appendChild(cell);
  }
  // trailing days to complete the last row
  const totalCells = firstDow + daysIn;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let d = 1; d <= trailing; d++) {
    const cell = document.createElement('div');
    cell.className = 'cal-day other-month';
    cell.innerHTML = '<div class="dnum">' + d + '</div>';
    grid.appendChild(cell);
  }
}
$('monthPrev').onclick = () => { monthCursor.setMonth(monthCursor.getMonth() - 1); renderMonth(); };
$('monthNext').onclick = () => { monthCursor.setMonth(monthCursor.getMonth() + 1); renderMonth(); };
$('weekFilter').onchange = e => { weekFilter = e.target.value; renderWeek(); };
$('monthFilter').onchange = e => { monthFilter = e.target.value; renderMonth(); };

/* ---------- Statistics ---------- */

function renderStats() {
  const list = filteredSessions(sessions, statsFilter);
  const totalSec = list.reduce((a, s) => a + s.seconds, 0);

  // per-day map
  const byDay = {};
  list.forEach(s => {
    byDay[s.date] = (byDay[s.date] || 0) + s.seconds;
  });
  const dayKeys = Object.keys(byDay).sort();
  const daysWorked = dayKeys.length;

  // this week / this month
  const ws = weekStart(new Date());
  const mk = dateKey(new Date()).slice(0, 7);
  let weekSec = 0, monthSec = 0;
  list.forEach(s => {
    if (parseKey(s.date) >= ws) weekSec += s.seconds;
    if (s.date.slice(0, 7) === mk) monthSec += s.seconds;
  });

  // best day
  let bestDay = null, bestSec = 0;
  dayKeys.forEach(k => { if (byDay[k] > bestSec) { bestSec = byDay[k]; bestDay = k; } });

  // streak (consecutive days ending today or yesterday)
  let streak = 0;
  const d = new Date();
  if (!byDay[dateKey(d)]) d.setDate(d.getDate() - 1);
  while (byDay[dateKey(d)]) { streak++; d.setDate(d.getDate() - 1); }

  const avgDay = daysWorked ? totalSec / daysWorked : 0;
  const avgSession = list.length ? totalSec / list.length : 0;

  const stats = [
    { val: fmtDur(totalSec), unit: '', lbl: 'Total Hours', accent: true },
    { val: fmtDur(weekSec), unit: '', lbl: 'This Week' },
    { val: fmtDur(monthSec), unit: '', lbl: 'This Month' },
    { val: fmtDur(avgDay), unit: '', lbl: 'Avg / Day' },
    { val: String(list.length), unit: '', lbl: 'Sessions' },
    { val: String(streak), unit: 'days', lbl: 'Day Streak' },
    { val: fmtDur(avgSession), unit: '', lbl: 'Avg Session' },
    { val: String(daysWorked), unit: '', lbl: 'Days Worked' }
  ];

  const grid = $('statGrid');
  grid.innerHTML = '';
  stats.forEach(st => {
    const b = document.createElement('div');
    b.className = 'stat-box' + (st.accent ? ' accent' : '');
    b.innerHTML = '<div class="stat-val">' + st.val + (st.unit ? '<small> ' + st.unit + '</small>' : '') + '</div>' +
      '<div class="stat-lbl">' + st.lbl + '</div>';
    grid.appendChild(b);
  });

  // by project bars
  const byProj = {};
  list.forEach(s => {
    const pid = s.projectId || getDefaultProjectId();
    byProj[pid] = (byProj[pid] || 0) + s.seconds;
  });
  const entries = Object.entries(byProj).sort((a, b) => b[1] - a[1]);
  const maxP = entries.length ? entries[0][1] : 1;
  const bars = $('projBars');
  bars.innerHTML = '';
  entries.forEach(([pid, sec]) => {
    const row = document.createElement('div');
    row.className = 'proj-bar-row';
    const pct = Math.max(2, Math.round((sec / maxP) * 100));
    row.innerHTML =
      '<div class="proj-bar-top"><span class="pname"><i class="pdot" style="background:' + projectColor(pid) + '"></i>' + escapeHtml(getProject(pid).name) + '</span>' +
      '<span class="phrs">' + fmtDur(sec) + '</span></div>' +
      '<div class="proj-bar-track"><div class="proj-bar-fill" style="width:' + pct + '%;background:' + projectColor(pid) + '"></div></div>';
    bars.appendChild(row);
  });

  renderDonut($('statDonut'), $('statDonutTotal'), entries, totalSec);
  renderSpark($('statSpark'), list);

  // highlights
  const hl = $('statHighlights');
  hl.innerHTML = '';
  const items = [];
  if (bestDay) items.push(['Best Day', parseKey(bestDay).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), fmtDur(bestSec)]);
  if (streak >= 2) items.push(['Current Streak', streak + ' days in a row', '']);
  // busiest weekday
  const dowSec = [0, 0, 0, 0, 0, 0, 0];
  list.forEach(s => { dowSec[parseKey(s.date).getDay()] += s.seconds; });
  const dowNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let bd = 0;
  dowSec.forEach((v, i) => { if (v > dowSec[bd]) bd = i; });
  if (dowSec[bd] > 0) items.push(['Busiest Weekday', dowNames[bd], fmtDur(dowSec[bd]) + ' total']);
  items.forEach(([t, a, b]) => {
    const r = document.createElement('div');
    r.className = 'day-row';
    r.innerHTML = '<div class="dow">' + t + '<small>' + a + '</small></div>' +
      '<div class="hrs">' + b + '</div>';
    hl.appendChild(r);
  });
  if (!items.length) {
    hl.innerHTML = '<div class="day-row"><div class="dow">No data yet<small>Start tracking to see insights</small></div><div class="hrs zero">—</div></div>';
  }
}
$('statsFilter').onchange = e => { statsFilter = e.target.value; renderStats(); };
function switchPage(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === name));
  document.querySelectorAll('.tab-page').forEach(p => p.classList.toggle('active', p.id === 'page-' + name));
  if (name === 'day') renderDay();
  if (name === 'week') renderWeek();
  if (name === 'month') renderMonth();
  if (name === 'stats') renderStats();
  window.scrollTo({ top: 0 });
}
document.querySelectorAll('.tab').forEach(t => t.onclick = () => switchPage(t.dataset.page));

/* ---------- Settings / data ---------- */
/* ---------- Exports ---------- */
function downloadFile(name, content, type) {
  // Add BOM for CSV so Excel displays non-Latin characters correctly
  const prefix = type.indexOf('csv') !== -1 ? '﻿' : '';
  const blob = new Blob([prefix + content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function csvEsc(v) {
  v = String(v == null ? '' : v);
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

$('btnExport').onclick = () => {
  downloadFile('work-hours-backup.json', JSON.stringify({
    sessions,
    projects: getProjects(),
    defaultProjectId: getDefaultProjectId(),
    defaultProjectUpdatedAt: settings.defaultProjectUpdatedAt,
    dayNotes: getDayNotes(),
    dayNotesMeta: getDayNotesMeta(),
    dailyGoalMinutes: settings.dailyGoalMinutes,
    dailyGoalUpdatedAt: settings.dailyGoalUpdatedAt,
    exportedAt: new Date().toISOString()
  }, null, 2), 'application/json');
  toast('Full backup downloaded');
};

$('btnExportHours').onclick = () => {
  const rows = [['Date', 'Project', 'Start', 'End', 'Duration (hrs)', 'Note']];
  sessions.filter(s => !s.deleted).slice().sort((a, b) => a.start.localeCompare(b.start)).forEach(s => {
    rows.push([
      s.date,
      getProject(s.projectId).name,
      fmtTime(s.start),
      fmtTime(s.end),
      fmtHours(s.seconds),
      s.note || ''
    ]);
  });
  downloadFile('work-hours.csv', rows.map(r => r.map(csvEsc).join(',')).join('\n'), 'text/csv');
  toast('Hours exported (CSV)');
};

$('btnExportNotes').onclick = () => {
  const rows = [['Date', 'Type', 'Project / Time', 'Note']];
  // day notes
  Object.keys(getDayNotes()).sort().forEach(k => {
    const n = getDayNotes()[k];
    if (n) rows.push([k, 'Day', '', n]);
  });
  // session notes
  sessions.filter(s => !s.deleted).slice().sort((a, b) => a.start.localeCompare(b.start)).forEach(s => {
    if (s.note) rows.push([s.date, 'Session', getProject(s.projectId).name + ' ' + fmtTime(s.start) + '-' + fmtTime(s.end), s.note]);
  });
  if (rows.length === 1) { toast('No notes to export'); return; }
  downloadFile('work-notes.csv', rows.map(r => r.map(csvEsc).join(',')).join('\n'), 'text/csv');
  toast('Notes exported (CSV)');
};

$('btnClear').onclick = async () => {
  if (!confirm('Delete ALL data (sessions, notes, projects)? This cannot be undone.')) return;
  const now = new Date().toISOString();
  // soft-delete all sessions so the deletion syncs
  sessions.forEach(s => { s.deleted = true; s.updatedAt = now; });
  saveSessions(sessions);
  // clear day notes: timestamped deletions, so an older cloud copy can't bring them back
  clearTimeout(dayNoteTimer); dayNoteTimer = null; dayNotePendingDay = null;
  Object.keys(getDayNotes()).forEach(k => setDayNote(k, '', true));
  $('dayNote').value = '';
  // soft-delete all non-default projects
  const defId = getDefaultProjectId();
  settings.projects.forEach(p => {
    if (p.id !== defId && !p.deleted) { p.deleted = true; p.updatedAt = now; }
  });
  saveSettings(settings);
  renderAll();
  toast('All data cleared');
  drivePush();
};

/* ---------- Visuals (display only: nothing here changes data) ---------- */
const DEFAULT_GOAL_MIN = 8 * 60;
// Daily goal in seconds (Account > Daily Goal; synced). 0 = no goal.
function goalSec() {
  const m = Number(settings.dailyGoalMinutes);
  return (Number.isFinite(m) && m >= 0 && m <= 24 * 60 ? m : DEFAULT_GOAL_MIN) * 60;
}
function fmtGoal(sec) {
  const h = Math.floor(sec / 3600), m = Math.round(sec % 3600 / 60);
  return m ? (h ? h + 'h ' : '') + m + 'm' : h + 'h';
}
const ARC_LEN = 2 * Math.PI * 124;
const PROJECT_COLORS = ['#E2591F', '#3157D5', '#CDBE9E', '#2F8F5B', '#8E4FB8', '#1D8A99', '#C2417A', '#7A746A'];

// Stable color per project: its position in the full project list (deleted ones keep their slot)
function projectColor(id) {
  const i = (settings.projects || []).findIndex(p => p.id === id);
  return PROJECT_COLORS[Math.max(0, i) % PROJECT_COLORS.length];
}

function projIndex(id) { return (settings.projects || []).findIndex(p => p.id === id); }

function heatLevel(sec) {
  const h = sec / 3600;
  return h < 4 ? 'l1' : h < 6 ? 'l2' : h < 8 ? 'l3' : 'l4';
}

function renderDial(ms) {
  const arc = $('dialArc');
  if (!arc) return;
  const done = totalFor(dateKey(new Date())) + (swState === 'idle' ? 0 : ms / 1000);
  const goal = goalSec();
  const frac = goal ? Math.min(1, done / goal) : 0;
  arc.setAttribute('stroke-dasharray', (ARC_LEN * frac).toFixed(1) + ' ' + ARC_LEN.toFixed(1));
  $('dialSweep').style.transform = 'rotate(' + (Math.floor(ms / 1000) * 6) + 'deg)';
  $('dialGoal').textContent = fmtDur(done) + (goal ? ' of ' + fmtGoal(goal) : '') + ' today';
}

/* Day timeline: 7 AM - 7 PM by default, widened to fit earlier/later sessions */
function minuteOf(d) { return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; }
function hourLabel(h) { h = h % 24; return (h % 12 || 12) + (h < 12 ? 'a' : 'p'); }
const liveRibbons = new Map(); // today's ribbons (timer + day page): el -> { startMin, spanMin }
function paintTimerProject() {
  const sel = $('timerProject');
  if (sel) sel.style.setProperty('--proj', projectColor(sel.value));
}
function renderRibbon(el, list, key, isToday) {
  if (!el) return;
  const spans = list.map(s => {
    const st = new Date(s.start), en = new Date(s.end);
    const a = minuteOf(st);
    const b = dateKey(en) === key ? minuteOf(en) : 24 * 60; // crossed midnight: run to the end of the day
    return { s, a, b: Math.max(b, a + 1) };
  });
  const nowMin = minuteOf(new Date());
  let startH = 7, endH = 19;
  spans.forEach(x => { startH = Math.min(startH, Math.floor(x.a / 60)); endH = Math.max(endH, Math.ceil(x.b / 60)); });
  if (isToday) { startH = Math.min(startH, Math.floor(nowMin / 60)); endH = Math.max(endH, Math.ceil(nowMin / 60)); }
  if ((endH - startH) % 2) endH < 24 ? endH++ : startH--;
  const startMin = startH * 60, spanMin = (endH - startH) * 60;
  const pct = m => Math.min(100, Math.max(0, (m - startMin) / spanMin * 100));
  el.style.setProperty('--cols', String((endH - startH) / 2));
  el.innerHTML = spans.map(x =>
    '<span class="rib-block" title="' + escapeHtml(getProject(x.s.projectId).name) + ' · ' + fmtDur(x.s.seconds) + '" style="left:' +
    pct(x.a).toFixed(2) + '%;width:' + Math.max(0.6, pct(x.b) - pct(x.a)).toFixed(2) + '%;background:' + projectColor(x.s.projectId) + '"></span>'
  ).join('') + (isToday ? '<span class="rib-live"></span><span class="rib-now"></span>' : '');
  const axis = el.nextElementSibling;
  if (axis) {
    let html = '';
    for (let h = startH; h <= endH; h += 2) html += '<span>' + hourLabel(h) + '</span>';
    axis.innerHTML = html;
  }
  if (isToday) { liveRibbons.set(el, { startMin, spanMin }); updateLiveRibbon(); }
  else liveRibbons.delete(el);
}
function updateLiveRibbon() {
  const now = new Date();
  liveRibbons.forEach(({ startMin, spanMin }, el) => {
    if (!el.isConnected) { liveRibbons.delete(el); return; }
    const pct = m => Math.min(100, Math.max(0, (m - startMin) / spanMin * 100));
    const nowEl = el.querySelector('.rib-now'), liveEl = el.querySelector('.rib-live');
    if (nowEl) nowEl.style.left = pct(minuteOf(now)).toFixed(2) + '%';
    if (!liveEl) return;
    if (swState === 'idle' || !swFirstStart || dateKey(new Date(swFirstStart)) !== dateKey(now)) { liveEl.style.display = 'none'; return; }
    const a = minuteOf(new Date(swFirstStart)), b = minuteOf(now);
    liveEl.style.display = 'block';
    liveEl.style.left = pct(a).toFixed(2) + '%';
    liveEl.style.width = Math.max(0.6, pct(b) - pct(a)).toFixed(2) + '%';
    liveEl.classList.toggle('paused', swState === 'paused');
  });
}

/* Week chart: one stacked bar per day (by project), with the daily goal line */
function renderStackedWeek(chart, legend, days, filter) {
  if (!chart) return;
  const per = days.map(d => {
    const by = {};
    filteredSessions(sessionsFor(dateKey(d)), filter).forEach(x => { by[x.projectId] = (by[x.projectId] || 0) + x.seconds; });
    return by;
  });
  const totals = per.map(by => Object.values(by).reduce((a, b) => a + b, 0));
  const goal = goalSec();
  const scale = Math.max(goal ? goal * 1.15 : 3600, Math.max.apply(null, totals));
  const dowNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const todayK = dateKey(new Date());
  const used = {};
  chart.innerHTML = goal ? '<div class="goal-line" style="bottom:' + (goal / scale * 100).toFixed(1) + '%"><span>' + fmtGoal(goal) + '</span></div>' : '';
  days.forEach((d, i) => {
    const col = document.createElement('div');
    col.className = 'bar-col' + (dateKey(d) === todayK ? ' today' : '');
    const t = totals[i];
    const segs = Object.entries(per[i]).sort((a, b) => projIndex(a[0]) - projIndex(b[0])).map(([pid, sec]) => {
      used[pid] = true;
      return '<span style="height:' + (sec / t * 100).toFixed(2) + '%;background:' + projectColor(pid) + '"></span>';
    }).join('');
    col.innerHTML = '<div class="bar' + (t ? '' : ' empty') + '" style="height:' + (t ? Math.max(2, t / scale * 100).toFixed(1) : 2) + '%" title="' + fmtDur(t) + '">' + segs + '</div><div class="bar-lbl">' + dowNames[i] + '</div>';
    chart.appendChild(col);
  });
  if (legend) {
    legend.innerHTML = getProjects().filter(p => used[p.id]).map(p =>
      '<span><i style="background:' + projectColor(p.id) + '"></i>' + escapeHtml(p.name) + '</span>').join('');
  }
}

function renderDonut(el, labelEl, entries, totalSec) {
  if (!el) return;
  let acc = 0;
  const stops = [];
  entries.forEach(([pid, sec]) => {
    const a = acc / totalSec * 100, b = (acc + sec) / totalSec * 100;
    stops.push(projectColor(pid) + ' ' + a.toFixed(2) + '% ' + Math.max(a, b - 0.6).toFixed(2) + '%', 'var(--card) ' + Math.max(a, b - 0.6).toFixed(2) + '% ' + b.toFixed(2) + '%');
    acc += sec;
  });
  el.style.background = totalSec > 0 ? 'conic-gradient(' + stops.join(', ') + ')' : 'var(--track)';
  if (labelEl) labelEl.textContent = Math.round(totalSec / 3600) + 'h';
}

/* Sparkline: hours per week for the last 12 weeks */
function renderSpark(svg, list) {
  if (!svg) return;
  const ws = weekStart(new Date());
  const weeks = new Array(12).fill(0);
  list.forEach(x => {
    const diff = Math.round((ws - weekStart(parseKey(x.date))) / (7 * 86400000));
    if (diff >= 0 && diff < 12) weeks[11 - diff] += x.seconds / 3600;
  });
  const max = Math.max(1, Math.max.apply(null, weeks));
  const pts = weeks.map((v, i) => [(i * 320 / 11), 72 - v / max * 64]);
  const line = pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
  const last = pts[pts.length - 1];
  svg.innerHTML = '<polyline class="spark-area" points="0,80 ' + line + ' 320,80"/>' +
    '<polyline class="spark-line" points="' + line + '"/>' +
    '<circle class="spark-dot" cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) + '" r="4"/>';
}

/* Desktop dashboard row on the Timer page (hidden on small screens by CSS) */
function renderDash() {
  if (!$('dashWeekChart')) return;
  const ws = weekStart(new Date());
  const days = [];
  for (let i = 0; i < 7; i++) { const d = new Date(ws); d.setDate(d.getDate() + i); days.push(d); }
  renderStackedWeek($('dashWeekChart'), null, days, 'all');
  $('dashWeekTotal').textContent = fmtDur(days.reduce((a, d) => a + totalFor(dateKey(d)), 0));
  // month heatmap (current month)
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  const daysIn = new Date(y, m + 1, 0).getDate(), firstDow = new Date(y, m, 1).getDay();
  let html = '', monthSec = 0;
  ['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach(n => { html += '<b>' + n + '</b>'; });
  for (let i = 0; i < firstDow; i++) html += '<span class="pad"></span>';
  const todayK = dateKey(now);
  for (let d = 1; d <= daysIn; d++) {
    const k = y + '-' + pad(m + 1) + '-' + pad(d);
    const sec = totalFor(k); monthSec += sec;
    html += '<span class="' + (sec ? heatLevel(sec) : 'l0') + (k === todayK ? ' today' : '') + '" title="' + k + ' · ' + (sec ? fmtDur(sec) : 'no hours') + '"></span>';
  }
  $('dashMonthGrid').innerHTML = html;
  $('dashMonthLabel').textContent = now.toLocaleDateString('en-US', { month: 'long' });
  $('dashMonthTotal').textContent = fmtDur(monthSec);
  // projects, all time
  const byProj = {};
  activeSessions().forEach(x => { byProj[x.projectId] = (byProj[x.projectId] || 0) + x.seconds; });
  const entries = Object.entries(byProj).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, e) => a + e[1], 0);
  renderDonut($('dashDonut'), $('dashDonutTotal'), entries, total);
  $('dashLegend').innerHTML = entries.map(([pid, sec]) =>
    '<span><i style="background:' + projectColor(pid) + '"></i>' + escapeHtml(getProject(pid).name) +
    '<b>' + (total ? Math.round(sec / total * 100) : 0) + '%</b></span>').join('') || '<span class="muted">No hours yet</span>';
}

/* ---------- Theme: Auto / Light / Dark (a device preference, not synced) ---------- */
const LS_THEME = 'wh_theme';
const darkMQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function getThemeChoice() {
  try { const t = localStorage.getItem(LS_THEME); return t === 'light' || t === 'dark' ? t : 'auto'; } catch (e) { return 'auto'; }
}
function applyTheme() {
  const choice = getThemeChoice();
  if (choice === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  const dark = choice === 'dark' || (choice === 'auto' && !!darkMQ && darkMQ.matches);
  const meta = $('metaTheme');
  if (meta) meta.setAttribute('content', dark ? '#111113' : '#F4F2ED');
  document.querySelectorAll('[data-theme-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice)));
}
document.querySelectorAll('[data-theme-choice]').forEach(b => {
  b.onclick = () => {
    try {
      if (b.dataset.themeChoice === 'auto') localStorage.removeItem(LS_THEME);
      else localStorage.setItem(LS_THEME, b.dataset.themeChoice);
    } catch (e) {}
    applyTheme();
  };
});
if (darkMQ && darkMQ.addEventListener) darkMQ.addEventListener('change', applyTheme);
applyTheme();

/* ---------- Daily goal (Account) ---------- */
function renderGoalSetting() {
  const sel = $('dailyGoal');
  if (!sel) return;
  const cur = goalSec() / 60;
  if (!sel.options.length) {
    const opts = [[0, 'No goal']];
    for (let m = 60; m <= 12 * 60; m += 30) opts.push([m, fmtGoal(m * 60)]);
    sel.innerHTML = opts.map(([v, t]) => '<option value="' + v + '">' + t + '</option>').join('');
  }
  if (![...sel.options].some(o => Number(o.value) === cur)) {
    // a value set elsewhere (e.g. a backup) that is not in the list
    const o = document.createElement('option');
    o.value = String(cur); o.textContent = fmtGoal(cur * 60);
    sel.appendChild(o);
  }
  sel.value = String(cur);
}
$('dailyGoal').onchange = e => {
  const v = Number(e.target.value);
  if (!Number.isFinite(v) || v < 0 || v > 24 * 60) return;
  settings.dailyGoalMinutes = v;
  settings.dailyGoalUpdatedAt = new Date().toISOString();
  saveSettings(settings);
  drivePush();
  renderAll();
  toast(v ? 'Daily goal: ' + fmtGoal(v * 60) : 'Daily goal off');
};

/* ---------- PWA install ---------- */
let deferredPrompt = null;

function isAppInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
}

function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function updateInstallUI() {
  const installed = isAppInstalled();
  const dismissed = (() => { try { return localStorage.getItem('wh_install_dismissed') === '1'; } catch (e) { return false; } })();
  // Banner: only if not installed, not dismissed, and browser can prompt
  $('installBanner').classList.toggle('hidden', installed || dismissed || !deferredPrompt);
  // Settings card: only if not installed
  $('installCard').style.display = installed ? 'none' : '';
  renderInstallSteps();
}

function renderInstallSteps() {
  const box = $('installSteps');
  if (!box) return;
  if (deferredPrompt) {
    box.innerHTML = '<p style="margin:8px 0 0">Tap <b>Install App</b> above — it takes one second.</p>';
    $('btnInstall').style.display = '';
  } else if (isIOS()) {
    $('btnInstall').style.display = 'none';
    box.innerHTML = '<ol>' +
      '<li>Tap the <b>Share</b> button in Safari (square with arrow up)</li>' +
      '<li>Scroll down and tap <b>Add to Home Screen</b></li>' +
      '<li>Tap <b>Add</b> — done!</li></ol>';
  } else {
    $('btnInstall').style.display = 'none';
    box.innerHTML = '<ol>' +
      '<li>Tap the <b>⋮ menu</b> (top right)</li>' +
      '<li>Tap <b>Add to Home screen</b> or <b>Install app</b></li></ol>' +
      '<p style="margin:8px 0 0">On desktop Chrome/Edge: click the <b>install icon</b> in the address bar.</p>';
  }
}

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredPrompt = e;
  updateInstallUI();
});

window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  try { localStorage.removeItem('wh_install_dismissed'); } catch (e) {}
  updateInstallUI();
  toast('App installed!');
});

async function triggerInstall() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  try {
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      try { localStorage.removeItem('wh_install_dismissed'); } catch (e) {}
    }
  } catch (e) {}
  deferredPrompt = null;
  updateInstallUI();
}

$('btnInstallBanner').onclick = triggerInstall;
$('btnInstall').onclick = triggerInstall;
$('btnDismissBanner').onclick = () => {
  try { localStorage.setItem('wh_install_dismissed', '1'); } catch (e) {}
  updateInstallUI();
};

// Register service worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW failed', e));
  });
}

/* ---------- Init ---------- */
function renderAll() {
  renderToday();
  renderDay();
  renderWeek();
  renderMonth();
  renderStats();
  renderDash();
  renderGoalSetting();
  renderTimer(true);
}

$('todayLabel').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
migrateSessions();
restoreTimerState(); // before refreshProjectUI, so the timer's saved project is selected
refreshProjectUI();
if (swState === 'idle') setState('idle');
renderAll();
showGate();
initAuth();
updateInstallUI();
