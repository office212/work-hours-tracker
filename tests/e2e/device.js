'use strict';
// A "device" = one browser context running the app, with seeded localStorage.
const { HarnessError, sleep } = require('./drive-mock');

const LS_SESSIONS = 'wht_sessions_v1';
const LS_SETTINGS = 'wht_settings_v1';
const LS_TIMER = 'wht_timer_v1';

class Device {
  /**
   * opts: { name, sessions, settings, token (string|null), extraLocalStorage: {k:v}, dialog: 'accept'|'dismiss' }
   */
  constructor(env, opts) {
    this.env = env; // { browser, baseUrl, mock }
    this.name = opts.name;
    this.opts = opts;
    this.dialogPolicy = opts.dialog || 'accept';
    this.dialogs = [];
    this.pageErrors = [];
    this.consoleErrors = [];
  }

  get appUrl() { return this.env.baseUrl + '/index.html'; }

  async open() {
    const { browser, mock } = this.env;
    this.context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'UTC', locale: 'en-US' });
    await mock.install(this.context, this.name);
    this.page = await this.context.newPage();
    this.page.on('dialog', async d => {
      this.dialogs.push({ type: d.type(), message: d.message(), action: this.dialogPolicy });
      try { this.dialogPolicy === 'dismiss' ? await d.dismiss() : await d.accept(); } catch (e) {}
    });
    this.page.on('pageerror', e => this.pageErrors.push(String(e && e.message || e)));
    this.page.on('console', m => { if (m.type() === 'error') this.consoleErrors.push(m.text()); });

    // Seed localStorage exactly once, on a blank same-origin page, before the
    // app ever loads (so reloads / redirects never re-seed).
    const seed = {};
    if (this.opts.sessions) seed[LS_SESSIONS] = JSON.stringify(this.opts.sessions);
    if (this.opts.settings) seed[LS_SETTINGS] = JSON.stringify(this.opts.settings);
    if (this.opts.token) {
      seed.wh_token = this.opts.token;
      seed.wh_token_exp = String(Date.now() + 3600e3);
      seed.wh_signed_in = '1';
    }
    Object.assign(seed, this.opts.extraLocalStorage || {});
    await this.page.goto(this.env.baseUrl + '/__e2e_blank.html');
    await this.page.evaluate(s => { localStorage.clear(); sessionStorage.clear(); for (const k in s) localStorage.setItem(k, s[k]); }, seed);
    await this.goto(this.appUrl);
    return this;
  }

  /** Navigate and wait until the app has rendered either the gate or the main UI, then until sync is idle. */
  async goto(url, opts) {
    await this.page.goto(url);
    await this.waitBoot();
    if (!opts || opts.idle !== false) await this.idle();
  }

  async reload() {
    await this.page.reload();
    await this.waitBoot();
    await this.idle();
  }

  async waitBoot() {
    try {
      await this.page.waitForFunction(() => {
        const m = document.getElementById('mainApp'), g = document.getElementById('loginGate');
        return document.readyState !== 'loading' && m && g &&
          (!m.classList.contains('hidden') || !g.classList.contains('hidden'));
      }, null, { timeout: 15000 });
    } catch (e) {
      throw new Error('[' + this.name + '] app did not boot (neither #mainApp nor #loginGate shown): ' + e.message +
        (this.pageErrors.length ? ' | page errors: ' + this.pageErrors.join(' ; ') : ''));
    }
  }

  idle(opts) { return this.env.mock.waitIdle(opts); }

  async close() { if (this.context) await this.context.close().catch(() => {}); }

  /* ---------- state ---------- */
  async storage() {
    return this.page.evaluate(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; });
  }
  async sessionStorage() {
    return this.page.evaluate(() => { const o = {}; for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); o[k] = sessionStorage.getItem(k); } return o; });
  }
  async sessions() {
    const s = await this.storage();
    try { return JSON.parse(s[LS_SESSIONS] || '[]') || []; } catch (e) { throw new HarnessError('unparseable ' + LS_SESSIONS); }
  }
  async activeSessions() { return (await this.sessions()).filter(s => s && !s.deleted); }
  async settings() {
    const s = await this.storage();
    try { return JSON.parse(s[LS_SETTINGS] || '{}') || {}; } catch (e) { return {}; }
  }
  async timerState() {
    const s = await this.storage();
    try { return JSON.parse(s[LS_TIMER] || 'null'); } catch (e) { return null; }
  }

  /* ---------- UI ---------- */
  async isShown(id) {
    return this.page.evaluate(id => {
      const el = document.getElementById(id);
      if (!el) return false;
      for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
        if (e.classList.contains('hidden')) return false;
        const cs = getComputedStyle(e);
        if (cs.display === 'none' || cs.visibility === 'hidden') {
          // tab pages are hidden when inactive; treat as "shown" if the element itself is displayable
          if (e.classList.contains('tab-page')) continue;
          return false;
        }
      }
      return true;
    }, id);
  }
  async mainVisible() { return this.isShown('mainApp'); }
  async gateVisible() { return this.isShown('loginGate'); }
  async tab(name) {
    await this.page.evaluate(n => { const t = document.querySelector('.tab[data-page="' + n + '"]'); if (t) t.click(); }, name);
  }
  async click(id) {
    const ok = await this.page.evaluate(id => { const el = document.getElementById(id); if (!el) return false; el.click(); return true; }, id);
    if (!ok) throw new Error('[' + this.name + '] element #' + id + ' not found');
  }
  async toast() { return this.page.evaluate(() => { const t = document.getElementById('toast'); return t ? t.textContent : null; }); }
  async value(id) { return this.page.evaluate(id => { const el = document.getElementById(id); return el ? el.value : null; }, id); }

  /** Click "Sync Now" (works even when the Account tab is not visible) and wait for idle. */
  async sync() {
    await this.click('btnSyncNow');
    await this.idle();
  }

  /** Add hours via the "+ Add Hours Manually" modal. Does not wait for idle. */
  async addHoursUI(date, start, end, opts) {
    opts = opts || {};
    await this.tab('timer');
    await this.click('btnAddManual');
    await this.page.waitForFunction(() => !document.getElementById('modalBackdrop').classList.contains('hidden'), null, { timeout: 5000 });
    await this.page.fill('#editDate', date);
    await this.page.fill('#editStart', start);
    await this.page.fill('#editEnd', end);
    if (opts.note) await this.page.fill('#editNote', opts.note);
    if (opts.projectId) await this.page.selectOption('#editProject', opts.projectId);
    if (!opts.deferSave) await this.click('btnModalSave');
  }
  async setDay(date) {
    await this.tab('day');
    await this.page.evaluate(d => {
      const p = document.getElementById('dayPicker');
      p.value = d;
      p.dispatchEvent(new Event('input', { bubbles: true }));
      p.dispatchEvent(new Event('change', { bubbles: true }));
    }, date);
  }

  /** Capture diagnostics for failure reports. */
  diag() {
    const out = [];
    if (this.pageErrors.length) out.push(this.name + ' page errors: ' + this.pageErrors.slice(0, 5).join(' | '));
    if (this.dialogs.length) out.push(this.name + ' dialogs: ' + this.dialogs.map(d => d.type + '(' + d.action + '): ' + d.message).join(' | '));
    return out;
  }
}

module.exports = { Device, LS_SESSIONS, LS_SETTINGS, LS_TIMER, sleep };
