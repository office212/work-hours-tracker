'use strict';
// Multi-device scenarios. Each is async (t) => {...}; see run.js for `t`.
// TOP RULE enforced throughout: no user data may ever be lost.
const { DATA_NAME, sleep } = require('./drive-mock');
const F = require('./fixtures');
const { mkSession, stamped, unstamped, settings, cloudDoc, activeIds, allIds, missing } = F;

/* ---------- S0: harness self-test (no app logic involved) ---------- */
async function S0_harness(t) {
  const mock = t.mock;
  const d = await t.device({ name: 'probe', extraLocalStorage: { __e2e_probe: 'seeded' } });
  t.require(await d.gateVisible(), 'signed-out device should show #loginGate (sanity)');
  // one-time seeding: a reload must not re-seed
  await d.page.evaluate(() => localStorage.setItem('__e2e_probe', 'changed'));
  await d.reload();
  t.require((await d.storage()).__e2e_probe === 'changed', 'harness re-seeded localStorage on reload');

  const f = (url, init) => d.page.evaluate(async ([url, init]) => {
    try {
      const r = await fetch(url, init);
      return { status: r.status, ct: r.headers.get('content-type'), text: await r.text() };
    } catch (e) { return { error: String(e) }; }
  }, [url, init || {}]);
  const H = tok => ({ Authorization: 'Bearer ' + (tok || 'tok') });
  const api = 'https://www.googleapis.com';
  const listUrl = api + '/drive/v3/files?q=' + encodeURIComponent("'appDataFolder' in parents and name='" + DATA_NAME + "' and trashed=false") +
    '&spaces=appDataFolder&orderBy=modifiedTime%20desc&fields=' + encodeURIComponent('files(id,name,modifiedTime,version)');

  // create (multipart)
  const b = 'BND';
  const body = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({ name: DATA_NAME, parents: ['appDataFolder'] }) + '\r\n--' + b + '\r\nContent-Type: application/json\r\n\r\n{"sessions":[{"id":"x"}]}\r\n--' + b + '--';
  let r = await f(api + '/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: Object.assign(H(), { 'Content-Type': 'multipart/related; boundary=' + b }), body });
  t.require(r.status === 200, 'create status ' + JSON.stringify(r));
  const id = JSON.parse(r.text).id;
  t.require(id && mock.files.get(id) && mock.files.get(id).body === '{"sessions":[{"id":"x"}]}', 'multipart media part stored exactly: ' + JSON.stringify(mock.files.get(id)));
  // a file created without appDataFolder parent is invisible to appDataFolder listing
  mock.createFile(DATA_NAME, '{}', { parents: ['root'] });
  r = await f(listUrl, { headers: H() });
  let files = JSON.parse(r.text).files;
  t.require(files.length === 1 && files[0].id === id && files[0].version === '1' && files[0].modifiedTime && files[0].name === DATA_NAME, 'list: ' + r.text);
  r = await f(api + '/drive/v3/files/' + id + '?alt=media', { headers: H() });
  t.require(r.status === 200 && r.text === '{"sessions":[{"id":"x"}]}' && /json/.test(r.ct), 'media: ' + JSON.stringify(r));
  r = await f(api + '/upload/drive/v3/files/' + id + '?uploadType=media', { method: 'PATCH', headers: Object.assign(H(), { 'Content-Type': 'application/json' }), body: '{"v":2}' });
  t.require(r.status === 200 && JSON.parse(r.text).id === id, 'upload: ' + JSON.stringify(r));
  r = await f(api + '/drive/v3/files/' + id + '?fields=id,name,modifiedTime,version', { headers: H() });
  t.require(JSON.parse(r.text).version === '2' && !('parents' in JSON.parse(r.text)), 'meta honours fields + version bump: ' + r.text);
  // newest first ordering
  const older = mock.createFile(DATA_NAME, '{"old":1}', { modifiedTime: '2020-01-01T00:00:00.000Z' });
  r = await f(listUrl, { headers: H() });
  files = JSON.parse(r.text).files;
  t.require(files.length === 2 && files[0].id === id && files[1].id === older.id, 'list order newest first: ' + r.text);
  // rename
  r = await f(api + '/drive/v3/files/' + older.id, { method: 'PATCH', headers: Object.assign(H(), { 'Content-Type': 'application/json' }), body: JSON.stringify({ name: 'work-hours.corrupt.json' }) });
  t.require(r.status === 200 && mock.files.get(older.id).name === 'work-hours.corrupt.json', 'rename: ' + r.text);
  r = await f(listUrl, { headers: H() });
  t.require(JSON.parse(r.text).files.length === 1, 'renamed file no longer listed under data name');
  // 401 for configured token, 401 for missing auth
  mock.tokenStatus.BAD = 401;
  r = await f(listUrl, { headers: H('BAD') });
  t.require(r.status === 401, '401 injection: ' + r.status);
  r = await f(listUrl, {});
  t.require(r.status === 401, 'missing auth -> 401');
  // failNext 500 / abort
  mock.failNext(1, 500);
  r = await f(listUrl, { headers: H() });
  t.require(r.status === 500, 'failNext 500');
  mock.failNext(1, 'abort');
  r = await f(listUrl, { headers: H() });
  t.require(!!r.error, 'failNext abort -> network error');
  r = await f(listUrl, { headers: H() });
  t.require(r.status === 200, 'rules expire after N');
  // corrupt body served raw
  mock.files.get(id).body = 'not json{';
  r = await f(api + '/drive/v3/files/' + id + '?alt=media', { headers: H() });
  t.require(r.text === 'not json{', 'corrupt body served raw');
  // revoke, unknown
  r = await f('https://oauth2.googleapis.com/revoke?token=tok', { method: 'POST' });
  t.require(r.status === 200, 'revoke 200');
  r = await f('https://www.googleapis.com/drive/v3/about', { headers: H() });
  t.require(r.status === 500 && mock.requestsOf('unknown').length === 1, 'unknown -> 500 + recorded');
  // delete recorded
  r = await f(api + '/drive/v3/files/' + older.id, { method: 'DELETE', headers: H() });
  t.require(r.status === 204 && mock.requestsOf('drive.delete').length === 1 && !mock.files.has(older.id), 'delete recorded');
  await mock.waitIdle({ quietMs: 300 });
  t.require(mock.pending === 0, 'pending counter returns to 0');
  // these destructive/unknown calls were made by the self-test itself: clear them so post-checks pass
  mock.requests = mock.requests.filter(x => x.kind !== 'drive.delete' && x.kind !== 'unknown');
  mock.log = [];
}

/* ---------- S1: old device B must not shrink the cloud ---------- */
async function S1_olderDeviceDoesNotOverwrite(t) {
  const ten = Array.from({ length: 10 }, (_, i) => stamped(mkSession('a' + i, '2026-11-' + F.pad(2 + i), '09:00', 2)));
  const bLegacy = mkSession('b_legacy', '2026-10-30', '14:00', 1.5); // unstamped, B only
  t.mock.createFile(DATA_NAME, cloudDoc(ten));
  const all = allIds(ten.concat([bLegacy]));

  t.step('open A (10 sessions) and B (3 of them, unstamped, + 1 legacy of its own)');
  const A = await t.device({ name: 'A', sessions: ten, settings: settings(), token: 'tokA' });
  const B = await t.device({ name: 'B', sessions: ten.slice(0, 3).map(unstamped).concat([bLegacy]), settings: settings(), token: 'tokB' });
  t.step('B syncs');
  await B.sync();
  const c1 = t.cloud();
  t.check(missing(activeIds(c1.sessions), all).length === 0, 'cloud after B sync is missing ' + JSON.stringify(missing(activeIds(c1.sessions), all)));
  t.step('A syncs');
  await A.sync();
  const c2 = t.cloud();
  t.check(missing(activeIds(c2.sessions), all).length === 0, 'cloud after A sync is missing ' + JSON.stringify(missing(activeIds(c2.sessions), all)));
  t.check(missing(activeIds(await A.sessions()), all).length === 0, 'A is missing ' + JSON.stringify(missing(activeIds(await A.sessions()), all)));
  t.check(missing(activeIds(await B.sessions()), all).length === 0, 'B is missing ' + JSON.stringify(missing(activeIds(await B.sessions()), all)));
  t.check(t.mock.liveFiles(DATA_NAME).length === 1, 'expected exactly one ' + DATA_NAME + ', found ' + t.mock.liveFiles(DATA_NAME).length);
  await B.close();

  // The real-world loss: the old device starts while Drive is unreachable (its
  // startup pull fails), the user adds hours, the network comes back and the
  // device's automatic upload must MERGE, not replace the cloud with its subset.
  t.step('B2 (3 old sessions + 1 legacy) starts offline, adds hours, network returns before its auto-upload');
  const b2Legacy = mkSession('b2_legacy', '2026-10-29', '08:00', 1);
  const offline = t.mock.addRule({ action: 'abort', match: r => r.device === 'B2' && r.kind.startsWith('drive.') });
  const B2 = await t.device({ name: 'B2', sessions: ten.slice(0, 3).map(unstamped).concat([b2Legacy]), settings: settings(), token: 'tokB2' });
  t.check(await B2.mainVisible(), 'B2: main UI not shown when Drive is unreachable at startup');
  await B2.addHoursUI('2026-12-04', '07:00', '08:00', { note: 'B2 offline entry' });
  t.mock.removeRule(offline);
  await B2.idle();
  const c3 = t.cloud();
  t.check(missing(activeIds(c3.sessions), all).length === 0, 'cloud after B2 auto-upload is missing ' + JSON.stringify(missing(activeIds(c3.sessions), all)) +
    ' (an old device replaced the cloud with its subset)');
  await B2.sync();
  await A.sync();
  const all2 = all.concat(['b2_legacy']).sort();
  const b2New = s => (s || []).some(x => x && !x.deleted && x.start === '2026-12-04T07:00:00.000Z');
  for (const [who, arr] of [['cloud', t.cloud().sessions], ['A', await A.sessions()], ['B2', await B2.sessions()]]) {
    t.check(missing(activeIds(arr), all2).length === 0, who + ' (final) is missing ' + JSON.stringify(missing(activeIds(arr), all2)));
    t.check(b2New(arr), who + ' (final) is missing B2\'s offline entry');
  }
}

/* ---------- S2: concurrent saves on two devices ---------- */
async function S2_concurrentSaves(t) {
  const base = [stamped(mkSession('base1', '2026-11-20', '09:00', 1)), stamped(mkSession('base2', '2026-11-21', '09:00', 1))];
  t.mock.createFile(DATA_NAME, cloudDoc(base));
  const A = await t.device({ name: 'A', sessions: base, settings: settings(), token: 'tokA' });
  const B = await t.device({ name: 'B', sessions: base, settings: settings(), token: 'tokB' });
  t.step('fill the Add Hours modal on both devices, save at the same moment');
  await A.addHoursUI('2026-12-01', '09:00', '10:00', { deferSave: true, note: 'from A' });
  await B.addHoursUI('2026-12-01', '13:00', '14:30', { deferSave: true, note: 'from B' });
  await Promise.all([A.click('btnModalSave'), B.click('btnModalSave')]);
  await t.mock.waitIdle();
  const aStart = '2026-12-01T09:00:00.000Z', bStart = '2026-12-01T13:00:00.000Z';
  const aLocal = (await A.activeSessions()).find(s => s.start === aStart);
  const bLocal = (await B.activeSessions()).find(s => s.start === bStart);
  t.require(aLocal, 'A did not save its manual session locally (start ' + aStart + ')');
  t.require(bLocal, 'B did not save its manual session locally (start ' + bStart + ')');
  t.check(aLocal.id !== bLocal.id, 'both devices generated the same session id ' + aLocal.id + ' (id collision would merge two different sessions into one)');
  t.step('sync both, then both again');
  await A.sync(); await B.sync(); await A.sync(); await B.sync();
  const want = ['base1', 'base2'];
  const has = (arr, start) => (arr || []).some(s => s && !s.deleted && s.start === start);
  const cloud = t.cloud();
  for (const [who, arr] of [['cloud', cloud.sessions], ['A', await A.sessions()], ['B', await B.sessions()]]) {
    t.check(has(arr, aStart), who + ' is missing A\'s new session');
    t.check(has(arr, bStart), who + ' is missing B\'s new session');
    t.check(missing(activeIds(arr), want).length === 0, who + ' lost baseline sessions ' + JSON.stringify(missing(activeIds(arr), want)));
  }
}

/* ---------- S3: day notes — legacy load, edit vs stale pull, Clear all ---------- */
async function S3_dayNotes(t) {
  const DAY = '2026-11-20';
  const LEGACY = 'Legacy note from old app';
  const legacySessions = [mkSession('L1', DAY, '09:00', 3), mkSession('L2', '2026-11-21', '10:00', 2)];
  const legacyIds = allIds(legacySessions);
  t.mock.createFile(DATA_NAME, cloudDoc(legacySessions, { dayNotes: { [DAY]: LEGACY } })); // no dayNotesMeta

  t.step('fresh device C loads a legacy cloud note');
  const C = await t.device({ name: 'C', token: 'tokC' });
  await C.setDay(DAY);
  t.check(await C.value('dayNote') === LEGACY, '#dayNote on fresh device shows ' + JSON.stringify(await C.value('dayNote')) + ', expected the legacy note');
  t.check(missing(activeIds(await C.sessions()), legacyIds).length === 0, 'fresh device did not load legacy sessions');

  t.step('C edits the note; pulls of the older cloud value happen while the upload cannot get through');
  // Keep the cloud on the old value: C's uploads fail until the edit has been
  // saved locally AND a pull of the older cloud value has been applied.
  const holdUploads = t.mock.addRule({ action: 500, match: r => r.device === 'C' && (r.kind === 'drive.upload' || r.kind === 'drive.create') });
  await C.page.click('#dayNote');
  await C.page.fill('#dayNote', 'Edited on C');
  const pull = () => C.page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.getElementById('btnSyncNow').click(); });
  await pull();            // right away: edit maybe not yet saved locally
  await sleep(1500);
  await C.page.evaluate(() => document.activeElement && document.activeElement.blur());
  await sleep(300);
  await pull();            // edit saved locally, cloud still has the older value
  await C.idle();
  t.check((t.cloud().dayNotes || {})[DAY] === LEGACY, 'harness: upload hold did not keep the cloud on the old value');
  t.check(((await C.settings()).dayNotes || {})[DAY] === 'Edited on C', 'C local note after pulling the older cloud value is ' + JSON.stringify(((await C.settings()).dayNotes || {})[DAY]) + ', expected "Edited on C"');
  t.mock.removeRule(holdUploads);
  await C.sync();
  await C.setDay(DAY);
  t.check(((await C.settings()).dayNotes || {})[DAY] === 'Edited on C', 'C local note is ' + JSON.stringify(((await C.settings()).dayNotes || {})[DAY]) + ', expected "Edited on C"');
  t.check(await C.value('dayNote') === 'Edited on C', '#dayNote on C shows ' + JSON.stringify(await C.value('dayNote')));
  t.check((t.cloud().dayNotes || {})[DAY] === 'Edited on C', 'cloud note is ' + JSON.stringify((t.cloud().dayNotes || {})[DAY]));

  t.step('an old app version rewrites the cloud file (legacy shape, old note, no dayNotesMeta); C pulls');
  t.mock.updateJson(t.mock.primary().id, d => cloudDoc(legacySessions, { dayNotes: { [DAY]: LEGACY } }));
  await C.sync();
  t.check(((await C.settings()).dayNotes || {})[DAY] === 'Edited on C', 'C note after pulling an old-client overwrite is ' + JSON.stringify(((await C.settings()).dayNotes || {})[DAY]));
  t.check((t.cloud().dayNotes || {})[DAY] === 'Edited on C', 'cloud note after C re-synced is ' + JSON.stringify((t.cloud().dayNotes || {})[DAY]));

  t.step('old device D (legacy unstamped note) syncs: must not overwrite the edit');
  const oldLocal = { sessions: legacySessions, settings: settings({ dayNotes: { [DAY]: LEGACY } }) };
  const D = await t.device(Object.assign({ name: 'D', token: 'tokD' }, oldLocal));
  await D.sync();
  await C.sync();
  t.check((t.cloud().dayNotes || {})[DAY] === 'Edited on C', 'after old device D synced, cloud note is ' + JSON.stringify((t.cloud().dayNotes || {})[DAY]) + ', expected "Edited on C"');
  t.check(((await C.settings()).dayNotes || {})[DAY] === 'Edited on C', 'after old device D synced, C note is ' + JSON.stringify(((await C.settings()).dayNotes || {})[DAY]));
  await D.close();

  t.step('C: Clear all (accept confirm) and sync');
  C.dialogPolicy = 'accept';
  await C.tab('settings');
  const dlg0 = C.dialogs.length;
  await C.click('btnClear');
  await C.idle();
  t.require(C.dialogs.length > dlg0, 'Clear all did not ask for confirmation');
  await C.sync();
  t.check(activeIds(await C.sessions()).length === 0, 'C still has active sessions after Clear all: ' + JSON.stringify(activeIds(await C.sessions())));
  t.check(activeIds(t.cloud().sessions).length === 0, 'cloud still has active sessions after Clear all + sync: ' + JSON.stringify(activeIds(t.cloud().sessions)));
  t.check(!(t.cloud().dayNotes || {})[DAY], 'cloud still has the note after Clear all: ' + JSON.stringify((t.cloud().dayNotes || {})[DAY]));

  t.step('another device E with the old data loads and syncs; C syncs again');
  const E = await t.device(Object.assign({ name: 'E', token: 'tokE' }, oldLocal));
  await E.sync();
  await C.sync();
  await C.setDay(DAY);
  t.check(activeIds(t.cloud().sessions).filter(id => legacyIds.includes(id)).length === 0, 'cleared sessions came back in cloud: ' + JSON.stringify(activeIds(t.cloud().sessions)));
  t.check(!(t.cloud().dayNotes || {})[DAY], 'cleared note came back in cloud: ' + JSON.stringify((t.cloud().dayNotes || {})[DAY]));
  t.check(activeIds(await C.sessions()).length === 0, 'cleared sessions came back on C: ' + JSON.stringify(activeIds(await C.sessions())));
  t.check(!((await C.settings()).dayNotes || {})[DAY] && !(await C.value('dayNote')), 'cleared note came back on C: ' + JSON.stringify(await C.value('dayNote')));
  t.check(activeIds(await E.sessions()).filter(id => legacyIds.includes(id)).length === 0, 'old device E still shows cleared sessions after syncing: ' + JSON.stringify(activeIds(await E.sessions())));
}

/* ---------- S4: token handling ---------- */
async function waitForOAuthReturn(t, dev, prevCount) {
  const t0 = Date.now();
  while (t.mock.oauthRequests.length <= prevCount) {
    if (Date.now() - t0 > 10000) {
      const err = new Error('[' + dev.name + '] app never navigated to the Google OAuth endpoint (accounts.google.com/o/oauth2/v2/auth)');
      throw err;
    }
    await sleep(100);
  }
  while (!dev.page.url().startsWith(t.baseUrl)) {
    if (Date.now() - t0 > 15000) throw new Error('[' + dev.name + '] did not return from fake OAuth page, url=' + dev.page.url());
    await sleep(100);
  }
  await dev.page.waitForLoadState('domcontentloaded');
  await dev.waitBoot();
  await dev.idle();
  return t.mock.oauthRequests[t.mock.oauthRequests.length - 1];
}

async function S4_tokens(t) {
  const mock = t.mock;
  const cloudSessions = [stamped(mkSession('c1', '2026-11-10', '09:00', 1)), stamped(mkSession('c2', '2026-11-11', '09:00', 1))];
  mock.createFile(DATA_NAME, cloudDoc(cloudSessions));

  t.step('(a) expired token answered 401 at startup');
  mock.tokenStatus.EXPIRED = 401;
  const local = [1, 2, 3].map(i => stamped(mkSession('r' + i, '2026-11-1' + (4 + i), '09:00', 1)));
  const R = await t.device({ name: 'R', sessions: local, settings: settings(), token: 'EXPIRED' });
  t.check(await R.mainVisible(), '#mainApp not visible after 401 at startup (user is locked out of local data)');
  t.check(!(await R.gateVisible()), '#loginGate shown after 401 at startup');
  t.check(missing(activeIds(await R.sessions()), allIds(local)).length === 0, 'local sessions lost after 401');
  await R.tab('settings');
  t.check(await R.isShown('btnReconnect') && await R.page.isVisible('#btnReconnect'), '#btnReconnect not visible after 401');

  t.step('(b) change while disconnected, then reconnect via OAuth redirect');
  await R.addHoursUI('2026-12-02', '08:00', '09:00', { note: 'offline work' });
  await R.idle();
  const offStart = '2026-12-02T08:00:00.000Z';
  t.require((await R.activeSessions()).some(s => s.start === offStart), 'offline session not saved locally');
  mock.oauth = { mode: 'grant', token: 'NEWTOKEN' };
  const n0 = mock.oauthRequests.length;
  await R.click('btnReconnect');
  const req = await waitForOAuthReturn(t, R, n0);
  t.check(!!req.state, 'OAuth request carries no `state` parameter (CSRF protection; expected value from sessionStorage wh_oauth_state)');
  t.check(req.response_type === 'token' && /drive\.appdata/.test(req.scope || ''), 'unexpected OAuth params: ' + JSON.stringify(req));
  t.check((await R.storage()).wh_token === 'NEWTOKEN', 'wh_token after reconnect is ' + JSON.stringify((await R.storage()).wh_token));
  t.check(await R.mainVisible(), '#mainApp not visible after reconnect');
  const want = allIds(local.concat(cloudSessions));
  const hasOff = () => (t.cloud().sessions || []).some(s => s && !s.deleted && s.start === offStart);
  t.check(hasOff(), 'offline change was not uploaded automatically after reconnect');
  if (!hasOff()) await R.sync();
  t.check(hasOff(), 'offline change not in cloud even after Sync Now');
  t.check(missing(activeIds(t.cloud().sessions), want).length === 0, 'cloud missing after reconnect: ' + JSON.stringify(missing(activeIds(t.cloud().sessions), want)));
  t.check(missing(activeIds(await R.sessions()), want).length === 0, 'R missing after reconnect: ' + JSON.stringify(missing(activeIds(await R.sessions()), want)));
  t.check(mock.requests.some(r => r.token === 'NEWTOKEN' && r.kind.startsWith('drive.')), 'no Drive request used the new token');
  await R.close();

  t.step('(c) OAuth redirect with wrong / missing state is rejected');
  const W = await t.device({ name: 'W' });
  for (const [mode, tok] of [['wrongState', 'EVIL1'], ['noState', 'EVIL2']]) {
    mock.oauth = { mode, token: tok };
    const n = mock.oauthRequests.length;
    await W.click('btnGoogleSignin');
    await waitForOAuthReturn(t, W, n);
    t.check((await W.storage()).wh_token !== tok, mode + ': token from a redirect with ' + (mode === 'noState' ? 'no' : 'a wrong') + ' state was stored in wh_token');
    t.check(!mock.requests.some(r => r.token === tok), mode + ': app used the unsolicited token for Drive requests');
  }
  // token injected without the app ever starting a sign-in
  await W.goto(t.baseUrl + '/index.html#access_token=EVIL3&token_type=Bearer&expires_in=3599&state=whatever');
  t.check((await W.storage()).wh_token !== 'EVIL3', 'unsolicited #access_token (no sign-in started) was stored');
  t.check(!mock.requests.some(r => r.token === 'EVIL3'), 'app used an unsolicited token');
  // positive control: the correct state is accepted
  mock.oauth = { mode: 'grant', token: 'GOODTOKEN' };
  const n1 = mock.oauthRequests.length;
  await W.click('btnGoogleSignin');
  await waitForOAuthReturn(t, W, n1);
  t.check((await W.storage()).wh_token === 'GOODTOKEN', 'valid OAuth redirect (correct state) not accepted: wh_token=' + JSON.stringify((await W.storage()).wh_token));
  t.check(await W.mainVisible(), 'main UI not shown after a valid sign-in');
  await W.close();

  t.step('(d) sign out with unsynced changes while uploads fail -> warning; dismiss keeps data');
  const X = await t.device({ name: 'X', sessions: cloudSessions, settings: settings(), token: 'tokX' });
  const failRule = mock.addRule({ action: 500, match: r => r.kind === 'drive.upload' || r.kind === 'drive.create' });
  await X.addHoursUI('2026-12-03', '10:00', '11:00', { note: 'unsynced' });
  await X.idle();
  const unsyncedStart = '2026-12-03T10:00:00.000Z';
  t.require((await X.activeSessions()).some(s => s.start === unsyncedStart), 'unsynced session not saved locally');
  t.check(!(t.cloud().sessions || []).some(s => s.start === unsyncedStart), 'harness: upload failure injection did not hold');
  X.dialogPolicy = 'dismiss';
  const d0 = X.dialogs.length;
  await X.tab('settings');
  await X.click('btnGoogleOut');
  await X.idle();
  const dl = X.dialogs.slice(d0);
  t.check(dl.some(d => d.type === 'confirm'), 'no confirm() warning when signing out with unsynced changes (dialogs: ' + JSON.stringify(dl) + ')');
  t.check((await X.activeSessions()).some(s => s.start === unsyncedStart), 'unsynced session was lost after dismissing sign-out warning');
  t.check(missing(activeIds(await X.sessions()), allIds(cloudSessions)).length === 0, 'local data lost after dismissing sign-out warning');
  mock.removeRule(failRule);
  await X.close();

  t.step('(e) sign out with everything synced clears local data and revokes');
  const Y = await t.device({ name: 'Y', sessions: cloudSessions.concat([stamped(mkSession('y1', '2026-11-25', '09:00', 1))]), settings: settings(), token: 'tokY' });
  await Y.sync();
  t.require((t.cloud().sessions || []).some(s => s.id === 'y1'), 'Y could not sync before sign-out');
  Y.dialogPolicy = 'accept';
  await Y.tab('settings');
  await Y.click('btnGoogleOut');
  await Y.idle();
  const st = await Y.storage();
  t.check(mock.requests.some(r => r.kind === 'revoke' && r.device === 'Y'), 'sign-out did not call https://oauth2.googleapis.com/revoke');
  t.check(!st.wh_token, 'wh_token still present after sign-out');
  t.check(activeIds(JSON.parse(st.wht_sessions_v1 || '[]')).length === 0, 'local sessions not cleared after sign-out (privacy)');
  t.check(await Y.gateVisible(), '#loginGate not shown after sign-out');
  t.check(missing(activeIds(t.cloud().sessions), ['c1', 'c2', 'y1']).length === 0, 'sign-out removed data from the cloud');
}

/* ---------- S5a: corrupt cloud file is preserved, never deleted ---------- */
async function S5a_corruptFile(t) {
  const corrupt = t.mock.createFile(DATA_NAME, 'not json{');
  const local = [1, 2, 3].map(i => stamped(mkSession('g' + i, '2026-11-0' + i, '09:00', 1)));
  const G = await t.device({ name: 'G', sessions: local, settings: settings(), token: 'tokG' });
  await G.sync();
  const cf = t.mock.files.get(corrupt.id);
  t.check(!!cf, 'corrupt cloud file no longer exists (deleted)');
  if (cf) {
    t.check(cf.name !== DATA_NAME, 'corrupt file was not renamed (still named ' + DATA_NAME + ')');
    t.check(!cf.trashed, 'corrupt file was trashed (will be purged by Drive)');
    t.check(cf.body === 'not json{', 'corrupt file content was modified: ' + JSON.stringify(cf.body.slice(0, 80)));
  }
  const live = t.mock.liveFiles(DATA_NAME);
  t.check(live.length === 1, 'expected exactly one valid ' + DATA_NAME + ', found ' + live.length);
  const doc = t.cloud();
  t.check(!doc.__corrupt, 'primary ' + DATA_NAME + ' is still the corrupt one');
  t.check(missing(activeIds(doc.sessions), allIds(local)).length === 0, 'new ' + DATA_NAME + ' is missing device data ' + JSON.stringify(missing(activeIds(doc.sessions), allIds(local))));
  t.check(missing(activeIds(await G.sessions()), allIds(local)).length === 0, 'device lost local data');
}

/* ---------- S5b: duplicate cloud files are merged, never deleted ---------- */
async function S5b_duplicateFiles(t) {
  const s0 = stamped(mkSession('s0', '2026-10-01', '09:00', 1));
  const xs = [s0, stamped(mkSession('x1', '2026-10-02', '09:00', 1)), stamped(mkSession('x2', '2026-10-03', '09:00', 1))];
  const ys = [s0, stamped(mkSession('y1', '2026-10-04', '09:00', 1)), stamped(mkSession('y2', '2026-10-05', '09:00', 1))];
  const fOld = t.mock.createFile(DATA_NAME, cloudDoc(xs, { dayNotes: { '2026-10-02': 'note in older file' } }), { modifiedTime: '2026-10-10T00:00:00.000Z' });
  const fNew = t.mock.createFile(DATA_NAME, cloudDoc(ys), { modifiedTime: '2026-10-11T00:00:00.000Z' });
  const h1 = stamped(mkSession('h1', '2026-10-06', '09:00', 1));
  const H = await t.device({ name: 'H', sessions: [h1], settings: settings(), token: 'tokH' });
  await H.sync();
  const want = ['h1', 's0', 'x1', 'x2', 'y1', 'y2'];
  const doc = t.cloud();
  t.check(missing(activeIds(doc.sessions), want).length === 0, 'primary file missing ' + JSON.stringify(missing(activeIds(doc.sessions), want)));
  t.check((doc.dayNotes || {})['2026-10-02'] === 'note in older file', 'day note from the older duplicate lost in primary');
  t.check(missing(activeIds(await H.sessions()), want).length === 0, 'H missing ' + JSON.stringify(missing(activeIds(await H.sessions()), want)));
  t.check(t.mock.files.has(fOld.id) && t.mock.files.has(fNew.id), 'a duplicate file was removed');
  t.step('fresh device K reads the cloud');
  const K = await t.device({ name: 'K', token: 'tokK' });
  t.check(missing(activeIds(await K.sessions()), want).length === 0, 'fresh device missing ' + JSON.stringify(missing(activeIds(await K.sessions()), want)));
}

/* ---------- S6: running timer keeps its project ---------- */
async function S6_timerProject(t) {
  const projs = F.projects([{ id: 'p_x', name: 'Project X' }, { id: 'p_y', name: 'Project Y' }]);
  const base = [stamped(mkSession('t0', '2026-11-05', '09:00', 1))];
  const file = t.mock.createFile(DATA_NAME, cloudDoc(base, { projects: projs, defaultProjectUpdatedAt: '2026-11-01T00:00:00.000Z' }));
  const T = await t.device({ name: 'T', sessions: base, settings: settings({ projects: projs, defaultProjectUpdatedAt: '2026-11-01T00:00:00.000Z' }), token: 'tokT' });
  await T.tab('timer');
  await T.page.selectOption('#timerProject', 'p_x');
  await T.click('btnToggle');
  const t0 = Date.now();
  t.require(await T.isShown('btnStop'), 'timer did not start (#btnStop hidden)');
  t.step('another device changes the default project (newer stamp); T pulls');
  t.mock.updateJson(file.id, d => { d.defaultProjectId = 'p_y'; d.defaultProjectUpdatedAt = new Date().toISOString(); });
  await T.sync();
  t.check(await T.value('timerProject') === 'p_x', 'running timer project changed to ' + JSON.stringify(await T.value('timerProject')) + ' after pull');
  t.check((await T.settings()).defaultProjectId === 'p_y', 'newer cloud default project not applied locally (got ' + JSON.stringify((await T.settings()).defaultProjectId) + ')');
  t.step('reload');
  await T.reload();
  t.check(await T.isShown('btnStop'), 'timer not running after reload');
  t.check(await T.value('timerProject') === 'p_x', '#timerProject after reload is ' + JSON.stringify(await T.value('timerProject')));
  if (Date.now() - t0 < 2000) await sleep(2000 - (Date.now() - t0));
  const before = allIds(await T.sessions());
  await T.click('btnStop');
  await T.idle();
  const added = (await T.sessions()).filter(s => s && !before.includes(s.id));
  t.require(added.length === 1, 'Stop & Save added ' + added.length + ' sessions');
  t.check(added[0].projectId === 'p_x', 'saved session projectId is ' + JSON.stringify(added[0].projectId) + ', expected p_x');
  await T.sync();
  const inCloud = (t.cloud().sessions || []).find(s => s.id === added[0].id);
  t.check(inCloud && inCloud.projectId === 'p_x', 'saved session missing from cloud or wrong project: ' + JSON.stringify(inCloud));
}

/* ---------- S7: daily goal syncs between devices ---------- */
async function S7_dailyGoal(t) {
  const base = [stamped(mkSession('g0', '2026-11-05', '09:00', 1))];
  const file = t.mock.createFile(DATA_NAME, cloudDoc(base)); // old-format file: no goal field
  const A = await t.device({ name: 'A', sessions: base, settings: settings(), token: 'tokA' });
  const B = await t.device({ name: 'B', sessions: base, settings: settings(), token: 'tokB' });
  t.step('A sets the goal to 6h and syncs');
  await A.tab('settings');
  await A.page.selectOption('#dailyGoal', '360');
  await A.sync();
  t.check(t.cloud().dailyGoalMinutes === 360, 'cloud goal is ' + JSON.stringify(t.cloud().dailyGoalMinutes));
  t.check(allIds(t.cloud().sessions).includes('g0'), 'session g0 lost from cloud');
  t.step('B pulls');
  await B.sync();
  t.check((await B.settings()).dailyGoalMinutes === 360, 'B goal is ' + JSON.stringify((await B.settings()).dailyGoalMinutes));
  t.check(await B.value('dailyGoal') === '360', 'B #dailyGoal shows ' + JSON.stringify(await B.value('dailyGoal')));
  t.step('an old app version rewrites the cloud file without the goal field; A syncs');
  t.mock.updateJson(file.id, d => { delete d.dailyGoalMinutes; delete d.dailyGoalUpdatedAt; });
  await A.sync();
  t.check(t.cloud().dailyGoalMinutes === 360, 'goal not restored to cloud: ' + JSON.stringify(t.cloud().dailyGoalMinutes));
  t.step('B turns the goal off (newer); A pulls');
  await B.tab('settings');
  await B.page.selectOption('#dailyGoal', '0');
  await B.sync();
  await A.sync();
  t.check((await A.settings()).dailyGoalMinutes === 0, 'A goal after B turned it off: ' + JSON.stringify((await A.settings()).dailyGoalMinutes));
}

/* ---------- S8: spacebar starts, pauses and resumes the timer ---------- */
async function S8_spacebarTimer(t) {
  const T = await t.device({ name: 'T', sessions: [], settings: settings({}), token: 'tokT' });
  await T.tab('timer');
  await T.page.evaluate(() => document.activeElement && document.activeElement.blur());
  const label = () => T.page.textContent('#btnToggle');
  t.require((await label()).trim() === 'Start', 'timer not idle at start (button: ' + JSON.stringify(await label()) + ')');
  t.step('Space from idle starts the timer');
  await T.page.keyboard.press('Space');
  t.require(await T.isShown('btnStop'), 'Space did not start the timer from idle (#btnStop hidden)');
  t.check((await label()).trim() === 'Pause', 'button not "Pause" after Space start');
  t.step('Space pauses');
  await T.page.keyboard.press('Space');
  t.check((await label()).trim() === 'Resume', 'Space did not pause the running timer');
  t.step('Space resumes');
  await T.page.keyboard.press('Space');
  t.check((await label()).trim() === 'Pause', 'Space did not resume the paused timer');
}

module.exports = [
  ['S0 harness self-test', S0_harness],
  ['S1 older device does not overwrite newer data', S1_olderDeviceDoesNotOverwrite],
  ['S2 concurrent saves on two devices', S2_concurrentSaves],
  ['S3 day notes: legacy, edit vs stale pull, clear all', S3_dayNotes],
  ['S4 token expiry, reconnect, state check, sign out', S4_tokens],
  ['S5a corrupt cloud file preserved', S5a_corruptFile],
  ['S5b duplicate cloud files merged', S5b_duplicateFiles],
  ['S6 running timer keeps its project', S6_timerProject],
  ['S7 daily goal syncs between devices', S7_dailyGoal],
  ['S8 spacebar starts, pauses and resumes the timer', S8_spacebarTimer],
];
