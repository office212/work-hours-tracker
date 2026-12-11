'use strict';
// In-memory Google Drive (appDataFolder) + OAuth mock, shared by every "device"
// (browser context). Installed with context.route; records every request.
//
// Faithful to Drive v3 where it matters for the app:
//  - list honours q (name='...', trashed=false), spaces=appDataFolder (only files
//    whose parents include appDataFolder) and orderBy modifiedTime [desc]
//  - responses only include the requested `fields` (Drive's default otherwise)
//  - version is a string, bumped on every content/metadata change
//  - errors use Google's JSON error shape

const DATA_NAME = 'work-hours.json';

class DriveMock {
  constructor() {
    this.files = new Map();   // id -> {id,name,parents,mimeType,body,modifiedTime,version,trashed}
    this.requests = [];       // every intercepted external request
    this.rules = [];          // failure injection rules
    this.tokenStatus = {};    // token -> forced HTTP status (e.g. 401)
    this.oauth = { mode: 'grant', token: 'NEWTOKEN' };
    this.oauthRequests = [];
    this.pending = 0;
    this.lastActivity = Date.now();
    this._seq = 0; this._clock = 0; this._idn = 0;
    this.log = [];
  }

  reset() {
    this.files.clear(); this.requests = []; this.rules = []; this.tokenStatus = {};
    this.oauth = { mode: 'grant', token: 'NEWTOKEN' }; this.oauthRequests = []; this.log = [];
  }

  /* ---------- store helpers (used by scenarios) ---------- */
  _now() { this._clock = Math.max(Date.now(), this._clock + 1); return new Date(this._clock).toISOString(); }
  createFile(name, body, opts) {
    opts = opts || {};
    const id = opts.id || ('f' + (++this._idn) + '_' + Math.random().toString(36).slice(2, 8));
    const f = {
      id, name, parents: opts.parents || ['appDataFolder'], mimeType: 'application/json',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      modifiedTime: opts.modifiedTime || this._now(), version: String(opts.version || 1), trashed: false
    };
    this.files.set(id, f);
    return f;
  }
  _touch(f) { f.modifiedTime = this._now(); f.version = String(Number(f.version) + 1); }
  liveFiles(name) {
    return [...this.files.values()].filter(f => !f.trashed && (!name || f.name === name))
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
  }
  /** Newest non-trashed work-hours.json (what a fresh device would read). */
  primary() { return this.liveFiles(DATA_NAME)[0] || null; }
  primaryJson() {
    const f = this.primary();
    if (!f) return null;
    try { return JSON.parse(f.body); } catch (e) { return { __corrupt: f.body }; }
  }
  updateJson(id, fn) {
    const f = this.files.get(id);
    const doc = JSON.parse(f.body);
    const out = fn(doc) || doc;
    f.body = JSON.stringify(out);
    this._touch(f);
  }
  requestsOf(kind) { return this.requests.filter(r => r.kind === kind); }

  /* ---------- failure injection ----------
   * addRule({ match: rec => bool, action: 401|500|...|'abort'|'corrupt', times: N })
   * rec = { method, host, path, query, kind, token, device } */
  addRule(rule) { const r = Object.assign({ times: Infinity, hits: 0 }, rule); this.rules.push(r); return r; }
  removeRule(r) { this.rules = this.rules.filter(x => x !== r); }
  failNext(n, action, match) { return this.addRule({ times: n, action: action || 500, match: match || (rec => rec.kind && rec.kind.startsWith('drive.')) }); }

  /* ---------- request handling ---------- */
  async install(context, device) {
    // Intercept everything that is not the app's own origin.
    await context.route(url => !String(url).startsWith(this.baseUrl), (route, request) => this._handle(route, request, device));
  }

  _classify(method, u) {
    const host = u.hostname, p = u.pathname, q = u.searchParams;
    if (host === 'www.googleapis.com') {
      let m;
      if (p === '/drive/v3/files' && method === 'GET') return 'drive.list';
      if ((m = p.match(/^\/drive\/v3\/files\/([^/]+)$/))) {
        if (method === 'GET') return q.get('alt') === 'media' ? 'drive.media' : 'drive.meta';
        if (method === 'PATCH') return 'drive.metaUpdate';
        if (method === 'DELETE') return 'drive.delete';
      }
      if (p === '/upload/drive/v3/files' && method === 'POST') return 'drive.create';
      if (/^\/upload\/drive\/v3\/files\/[^/]+$/.test(p) && (method === 'PATCH' || method === 'PUT')) return 'drive.upload';
      return 'unknown';
    }
    if (host === 'oauth2.googleapis.com' && p === '/revoke') return 'revoke';
    if (host === 'accounts.google.com' && p.startsWith('/gsi/')) return 'gsi';
    if (host === 'accounts.google.com' && p.startsWith('/o/oauth2/')) return 'oauth';
    if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com') return 'fonts';
    return 'unknown';
  }

  async _handle(route, request, device) {
    const u = new URL(request.url());
    const method = request.method();
    const kind = this._classify(method, u);
    const headers = request.headers();
    const auth = headers['authorization'] || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : (u.searchParams.get('token') || u.searchParams.get('access_token') || null);
    const rec = { seq: ++this._seq, t: Date.now(), device, method, url: u.href, host: u.hostname, path: u.pathname,
                  query: Object.fromEntries(u.searchParams), kind, token, status: null };
    if (kind !== 'fonts') { this.requests.push(rec); this.pending++; this.lastActivity = Date.now(); }
    try {
      await this._respond(route, request, u, method, kind, rec, headers);
    } catch (e) {
      rec.status = 'harness-error';
      rec.error = String(e && e.stack || e);
      this.log.push('HARNESS ERROR handling ' + method + ' ' + u.href + ': ' + rec.error);
      try { await route.fulfill({ status: 500, body: 'mock error' }); } catch (_) {}
    } finally {
      if (kind !== 'fonts') { this.pending--; this.lastActivity = Date.now(); }
    }
  }

  _json(route, rec, status, obj) {
    rec.status = status;
    return route.fulfill({ status, contentType: 'application/json; charset=UTF-8', body: obj === undefined ? '' : JSON.stringify(obj) });
  }
  _err(route, rec, status, message) {
    return this._json(route, rec, status, { error: { code: status, message, errors: [{ message, reason: String(status) }] } });
  }

  async _respond(route, request, u, method, kind, rec, headers) {
    if (kind === 'fonts') return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (kind === 'gsi') { rec.status = 'aborted'; return route.abort('failed'); } // GIS unavailable: app must fall back
    if (kind === 'unknown') {
      this.log.push('UNMOCKED request: ' + method + ' ' + u.href);
      return this._err(route, rec, 500, 'unmocked endpoint in test harness');
    }
    if (kind === 'oauth') return this._oauth(route, rec, u);

    // injected failures
    for (const r of this.rules) {
      if (r.hits >= r.times) continue;
      if (r.match && !r.match(rec)) continue;
      r.hits++;
      rec.injected = r.action;
      if (r.action === 'abort') { rec.status = 'aborted'; return route.abort('failed'); }
      if (typeof r.action === 'number') return this._err(route, rec, r.action, 'injected failure');
    }
    if (kind === 'revoke') { rec.status = 200; return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); }

    // auth
    if (!rec.token) return this._err(route, rec, 401, 'Request is missing required authentication credential.');
    if (this.tokenStatus[rec.token]) return this._err(route, rec, this.tokenStatus[rec.token], 'Invalid Credentials');

    const q = u.searchParams;
    const fields = q.get('fields');
    if (kind === 'drive.list') {
      const query = q.get('q') || '';
      const nameM = query.match(/name\s*=\s*'((?:[^'\\]|\\.)*)'/);
      const name = nameM ? nameM[1].replace(/\\(.)/g, '$1') : null;
      const wantTrashed = /trashed\s*=\s*true/.test(query);
      const spaces = (q.get('spaces') || 'drive').split(',');
      let list = [...this.files.values()].filter(f =>
        (name == null || f.name === name) && (wantTrashed ? f.trashed : !f.trashed) &&
        (spaces.includes('appDataFolder') ? f.parents.includes('appDataFolder') : !f.parents.includes('appDataFolder')));
      const orderBy = q.get('orderBy') || '';
      if (/modifiedTime/.test(orderBy)) {
        const desc = /modifiedTime\s+desc/.test(orderBy);
        list.sort((a, b) => desc ? b.modifiedTime.localeCompare(a.modifiedTime) : a.modifiedTime.localeCompare(b.modifiedTime));
      }
      rec.listedIds = list.map(f => f.id);
      return this._json(route, rec, 200, pickFields({ kind: 'drive#fileList', incompleteSearch: false, files: list.map(fileResource) }, fields,
        { kind: true, incompleteSearch: true, files: { kind: true, id: true, name: true, mimeType: true } }));
    }

    const idm = u.pathname.match(/\/files\/([^/]+)$/);
    const id = idm ? decodeURIComponent(idm[1]) : null;
    rec.fileId = id;

    if (kind === 'drive.create') {
      const ct = headers['content-type'] || '';
      const raw = (request.postDataBuffer() || Buffer.alloc(0)).toString('utf8');
      let meta = {}, media = '';
      const ut = q.get('uploadType');
      if (ut === 'multipart' || /multipart\//i.test(ct)) {
        const parts = parseMultipart(raw, ct);
        if (!parts) return this._err(route, rec, 400, 'bad multipart body');
        try { meta = JSON.parse(parts[0].body || '{}'); } catch (e) { return this._err(route, rec, 400, 'bad metadata json'); }
        media = parts[1] ? parts[1].body : '';
      } else { media = raw; }
      const f = this.createFile(meta.name || 'Untitled', media, { parents: meta.parents || ['root'] });
      rec.created = f.id; rec.createdName = f.name;
      return this._json(route, rec, 200, pickFields(fileResource(f), fields, DEFAULT_FILE_FIELDS));
    }

    const f = id && this.files.get(id);
    if (!f) return this._err(route, rec, 404, 'File not found: ' + id + '.');

    if (kind === 'drive.media') {
      rec.status = 200;
      return route.fulfill({ status: 200, contentType: f.mimeType || 'application/json', body: f.body });
    }
    if (kind === 'drive.meta') return this._json(route, rec, 200, pickFields(fileResource(f), fields, DEFAULT_FILE_FIELDS));
    if (kind === 'drive.upload') {
      const ct = headers['content-type'] || '';
      const raw = (request.postDataBuffer() || Buffer.alloc(0)).toString('utf8');
      if (q.get('uploadType') === 'multipart' || /multipart\//i.test(ct)) {
        const parts = parseMultipart(raw, ct);
        if (!parts) return this._err(route, rec, 400, 'bad multipart body');
        let meta = {};
        try { meta = JSON.parse(parts[0].body || '{}'); } catch (e) { return this._err(route, rec, 400, 'bad metadata json'); }
        applyMeta(f, meta, rec);
        f.body = parts[1] ? parts[1].body : f.body;
      } else {
        f.body = raw;
      }
      this._touch(f);
      return this._json(route, rec, 200, pickFields(fileResource(f), fields, DEFAULT_FILE_FIELDS));
    }
    if (kind === 'drive.metaUpdate') {
      let meta = {};
      try { meta = JSON.parse(request.postData() || '{}'); } catch (e) { return this._err(route, rec, 400, 'bad json'); }
      rec.oldName = f.name;
      applyMeta(f, meta, rec);
      this._touch(f);
      if (meta.name !== undefined && meta.name !== rec.oldName) rec.renamedTo = meta.name;
      return this._json(route, rec, 200, pickFields(fileResource(f), fields, DEFAULT_FILE_FIELDS));
    }
    if (kind === 'drive.delete') {
      rec.deletedFile = { id: f.id, name: f.name, body: f.body };
      this.files.delete(f.id);
      rec.status = 204;
      return route.fulfill({ status: 204, body: '' });
    }
    return this._err(route, rec, 500, 'unhandled');
  }

  _oauth(route, rec, u) {
    const p = Object.fromEntries(u.searchParams);
    this.oauthRequests.push(p);
    rec.status = 'redirect';
    const mode = this.oauth.mode;
    const redirect = p.redirect_uri || (this.baseUrl + '/index.html');
    const h = new URLSearchParams();
    if (mode === 'deny') { h.set('error', 'access_denied'); if (p.state) h.set('state', p.state); }
    else {
      h.set('access_token', this.oauth.token); h.set('token_type', 'Bearer'); h.set('expires_in', '3599');
      h.set('scope', p.scope || '');
      if (mode === 'grant' && p.state != null) h.set('state', p.state);
      if (mode === 'wrongState') h.set('state', 'WRONG-' + Math.random().toString(36).slice(2));
      // mode 'noState': no state param
    }
    const target = redirect + '#' + h.toString();
    rec.redirectTo = target;
    return route.fulfill({ status: 200, contentType: 'text/html',
      body: '<!doctype html><title>Fake Google</title><script>location.replace(' + JSON.stringify(target) + ')</script>' });
  }

  /** Resolves once no request is pending and none has started for quietMs (measured from the call too). */
  async waitIdle(opts) {
    opts = opts || {};
    const quietMs = opts.quietMs || 3000, timeoutMs = opts.timeoutMs || 30000;
    const start = Date.now();
    for (;;) {
      const now = Date.now();
      const since = now - Math.max(this.lastActivity, start);
      if (this.pending === 0 && since >= quietMs) return;
      if (now - start > timeoutMs) throw new HarnessError('waitIdle timed out after ' + timeoutMs + 'ms (pending=' + this.pending + ')');
      await sleep(100);
    }
  }
}

class HarnessError extends Error {}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const DEFAULT_FILE_FIELDS = { kind: true, id: true, name: true, mimeType: true };

function fileResource(f) {
  return { kind: 'drive#file', id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents.slice(),
           modifiedTime: f.modifiedTime, version: f.version, trashed: f.trashed };
}

function applyMeta(f, meta, rec) {
  if (meta.name !== undefined) f.name = meta.name;
  if (meta.trashed !== undefined) { f.trashed = !!meta.trashed; if (rec) rec.trashed = f.trashed; }
  if (meta.mimeType !== undefined) f.mimeType = meta.mimeType;
  if (meta.appProperties) f.appProperties = Object.assign({}, f.appProperties, meta.appProperties);
}

/* fields selector: "files(id,name),nextPageToken" | "id,name" | "*" */
function parseFields(s) {
  const out = {}; let i = 0;
  function parseList(end) {
    const obj = {};
    while (i < s.length && s[i] !== end) {
      let name = '';
      while (i < s.length && !',()'.includes(s[i])) name += s[i++];
      name = name.trim();
      let val = true;
      if (s[i] === '(') { i++; val = parseList(')'); i++; }
      if (name.includes('/')) { const [a, b] = name.split('/'); obj[a] = Object.assign(obj[a] && typeof obj[a] === 'object' ? obj[a] : {}, { [b]: true }); }
      else if (name) obj[name] = val;
      if (s[i] === ',') i++;
    }
    return obj;
  }
  Object.assign(out, parseList(undefined));
  return out;
}
function project(obj, sel) {
  if (sel === true || sel['*']) return obj;
  if (Array.isArray(obj)) return obj.map(x => project(x, sel));
  const r = {};
  Object.keys(sel).forEach(k => { if (obj && obj[k] !== undefined) r[k] = (sel[k] === true || typeof obj[k] !== 'object') ? obj[k] : project(obj[k], sel[k]); });
  return r;
}
function pickFields(obj, fields, defSel) {
  return project(obj, fields ? parseFields(fields) : defSel);
}

function parseMultipart(raw, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = '--' + (m[1] || m[2]);
  const segs = raw.split(boundary).slice(1); // drop preamble
  const parts = [];
  for (let seg of segs) {
    if (seg.startsWith('--')) break; // closing delimiter
    seg = seg.replace(/^\r?\n/, '');
    const idx = seg.search(/\r?\n\r?\n/);
    if (idx === -1) continue;
    const head = seg.slice(0, idx);
    let body = seg.slice(idx).replace(/^\r?\n\r?\n/, '');
    body = body.replace(/\r?\n$/, '');
    parts.push({ headers: head, body });
  }
  return parts.length ? parts : null;
}

module.exports = { DriveMock, HarnessError, DATA_NAME, sleep, parseMultipart, parseFields };
