# Tests

The rule every test enforces: **no user data may ever be lost.**

Nothing to install for the unit tests (Node 22+). The e2e harness needs Playwright
with Chromium; it is not a dependency in `package.json`.

## Unit tests (`tests/unit`)

```sh
npm test                    # = node --test tests/unit
node --test tests/unit/*.test.js
```

These test the merge contract of `core.js` (`pickRecord`, `mergeById`, `mergeDayNotes`,
`mergeDefault`, `mergeDocs`, `mergeAll`, `docsEqual`, `newId`, `computeRange`).
DST cases run in child processes with `TZ=America/New_York` and `TZ=Asia/Jerusalem`.
`property.test.js` merges random two- and three-device histories (seeded PRNG, so
a failure prints a seed you can reproduce).

`tests/unit/index.js` exists only because `node --test tests/unit` resolves the
directory as a module. It loads every `*.test.js`.

## End-to-end multi-device harness (`tests/e2e`)

```sh
npm run test:e2e            # = node tests/e2e/run.js
node tests/e2e/run.js S1 S5b    # only some scenarios
node tests/e2e/run.js -v        # step log + full request log for failures
E2E_ROOT=/path/to/other/checkout node tests/e2e/run.js   # test another version of the app
```

- `server.js` is a static server for the repo root on a random port.
- `drive-mock.js` is an in-memory Google Drive (appDataFolder) shared by all devices. It
  handles files.list, get (`alt=media` / metadata), media upload PATCH, multipart create,
  metadata PATCH (rename/trash) and DELETE, plus OAuth revoke and the OAuth redirect
  page. GIS (`accounts.google.com/gsi/*`) is aborted, so the app has to fall back to
  the redirect flow. Every request is recorded. Responses include only the requested
  `fields`, as the real API does. Failure injection: `tokenStatus[token] = 401` and
  `addRule({match, action: 500|'abort', times})`. Corrupt files are added with
  `createFile(name, 'not json{')`.
- `device.js` gives each "device" its own browser context (service workers blocked,
  TZ UTC). localStorage is seeded once on a blank same-origin page before the app's
  first load, so reloads and OAuth redirects never re-seed it. The helpers sync with
  `#btnSyncNow`, add hours through the modal, record `confirm()` dialogs (accept or
  dismiss) and read localStorage.
- "Idle" means no mock request is in flight and none has started for 3 s. That is
  longer than the app's 1.5 s upload debounce and its 0.8 s day-note debounce.
- `scenarios.js` holds the scenarios. S0 is a self-test of the harness itself; S1–S6 are
  app scenarios.

Each scenario ends with these checks: no Drive DELETE, no file trashed, no request to
an endpoint the mock does not know.

Possible results:
- **PASS**
- **FAIL**: the app broke the contract. Every failed check is listed, together with
  the steps reached and the last requests.
- **ERROR**: a harness problem or an unexpected exception.

The exit code is 1 unless everything passes.

All data in the tests is fake sample data.
