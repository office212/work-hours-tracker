#!/usr/bin/env node
'use strict';
/*
 * Multi-device e2e harness for Work Hours Tracker.
 *   node tests/e2e/run.js            run all scenarios
 *   node tests/e2e/run.js S1 S5b     run scenarios whose name starts with these ids
 *   node tests/e2e/run.js --verbose  dump the full mock request log for failing scenarios
 * Exit code 1 if any scenario FAILs (app violated the contract) or ERRORs
 * (harness / infrastructure problem, or an unexpected exception).
 */
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer } = require('./server');
const { DriveMock, HarnessError } = require('./drive-mock');
const { Device } = require('./device');
const scenarios = require('./scenarios');

// E2E_ROOT: serve another checkout (e.g. an older version, to see the harness catch its bugs)
const ROOT = process.env.E2E_ROOT ? path.resolve(process.env.E2E_ROOT) : path.join(__dirname, '..', '..');
const SCENARIO_TIMEOUT = 150000;

class AppFailure extends Error {}

function makeT(env, name) {
  const t = {
    mock: env.mock, baseUrl: env.baseUrl, failures: [], steps: [], devices: [],
    step(s) { t.steps.push(s); if (env.verbose) console.log('    · ' + s); },
    check(cond, msg) { if (!cond) t.failures.push((t.steps.length ? '[' + t.steps[t.steps.length - 1] + '] ' : '') + msg); return !!cond; },
    require(cond, msg) { if (!cond) throw new AppFailure(msg); },
    cloud() { return env.mock.primaryJson() || {}; },
    async device(opts) {
      const d = new Device(env, opts);
      t.devices.push(d);
      await d.open();
      return d;
    }
  };
  return t;
}

function withTimeout(p, ms, what) {
  let h;
  return Promise.race([p, new Promise((_, rej) => { h = setTimeout(() => rej(new HarnessError(what + ' timed out after ' + ms + 'ms')), ms); })])
    .finally(() => clearTimeout(h));
}

function summarizeRequests(reqs) {
  return reqs.map(r => `#${r.seq} ${r.device || '?'} ${r.method} ${r.kind} ${r.status}${r.injected ? ' (injected ' + r.injected + ')' : ''}` +
    `${r.fileId ? ' file=' + r.fileId : ''}${r.created ? ' created=' + r.created + '(' + r.createdName + ')' : ''}${r.renamedTo ? ' renamed->' + r.renamedTo : ''}` +
    `${r.token ? ' tok=' + r.token : ''}`);
}

async function main() {
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose') || args.includes('-v');
  const filters = args.filter(a => !a.startsWith('-'));
  const selected = scenarios.filter(([name]) => !filters.length || filters.some(f => name.split(' ')[0].toLowerCase() === f.toLowerCase() || name.toLowerCase().startsWith(f.toLowerCase() + ' ')));
  if (!selected.length) { console.error('No scenario matches ' + filters.join(', ')); process.exit(2); }

  const server = await startServer(ROOT);
  const browser = await chromium.launch();
  const mock = new DriveMock();
  mock.baseUrl = server.url;
  const env = { browser, baseUrl: server.url, mock, verbose };
  const results = [];
  console.log('Serving ' + ROOT + ' at ' + server.url + '\n');

  try {
    for (const [name, fn] of selected) {
      mock.reset();
      const t = makeT(env, name);
      const t0 = Date.now();
      let status = 'PASS', reasons = [];
      if (verbose) console.log('  ' + name);
      try {
        await withTimeout(fn(t), SCENARIO_TIMEOUT, name);
      } catch (e) {
        if (e instanceof AppFailure) { status = 'FAIL'; reasons.push(e.message); }
        else if (e instanceof HarnessError) { status = 'ERROR'; reasons.push('harness: ' + e.message); }
        else { status = 'ERROR'; reasons.push('exception (check whether harness or app): ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e)); }
      }
      // let in-flight work settle before the global checks
      try { await mock.waitIdle({ quietMs: 500, timeoutMs: 10000 }); } catch (e) { /* reported below if pending */ }
      // Global invariants for every scenario
      const deletes = mock.requestsOf('drive.delete');
      if (deletes.length) t.failures.push('DELETE called on Drive ' + deletes.length + 'x: ' + deletes.map(r => r.deletedFile ? r.deletedFile.name + ' ' + JSON.stringify(r.deletedFile.body.slice(0, 60)) : r.url).join('; '));
      const trashes = mock.requests.filter(r => r.trashed);
      if (trashes.length) t.failures.push('file trashed on Drive (purged after 30 days = data loss): ' + trashes.map(r => r.fileId).join(', '));
      const unknown = mock.requestsOf('unknown');
      if (unknown.length) t.failures.push('app called endpoints the mock does not implement (got 500): ' + unknown.map(r => r.method + ' ' + r.url).join('; '));
      const herr = mock.requests.filter(r => r.status === 'harness-error');
      if (herr.length) { status = 'ERROR'; reasons.push('mock handler crashed: ' + herr.map(r => r.error).join(' | ')); }
      if (t.failures.length) { if (status === 'PASS') status = 'FAIL'; reasons = reasons.concat(t.failures); }
      const diag = [];
      t.devices.forEach(d => diag.push(...d.diag()));
      for (const d of t.devices) await d.close();
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      results.push({ name, status });
      console.log(`${status.padEnd(5)} ${name} (${secs}s)`);
      reasons.forEach(r => console.log('      - ' + r));
      if (status !== 'PASS') {
        diag.forEach(x => console.log('      diag: ' + x));
        if (t.steps.length) console.log('      steps reached: ' + t.steps.join(' > '));
        const reqs = summarizeRequests(mock.requests);
        const show = verbose ? reqs : reqs.slice(-15);
        if (reqs.length) console.log('      requests (' + (verbose ? 'all ' : 'last ' + show.length + ' of ') + reqs.length + '):\n        ' + show.join('\n        '));
      }
    }
  } finally {
    await browser.close().catch(() => {});
    await server.close();
  }

  const count = s => results.filter(r => r.status === s).length;
  console.log(`\n${count('PASS')} passed, ${count('FAIL')} failed (app), ${count('ERROR')} errored (harness/exception) of ${results.length}`);
  process.exit(count('PASS') === results.length ? 0 : 1);
}

main().catch(e => { console.error('HARNESS CRASH', e); process.exit(1); });
