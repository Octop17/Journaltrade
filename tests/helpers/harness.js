'use strict';
/**
 * Loads src/Code.gs into a Node sandbox with the fake Google services,
 * and loads the TJAnalytics block of src/App.html.
 */
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createGasEnvironment, SRC_DIR } = require('./gas-mocks');

/** Values from the sandbox have other prototypes. JSON makes them plain for deepStrictEqual. */
function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function loadCodeGs(env, globals) {
  const context = vm.createContext({ ...globals });
  const code = fs.readFileSync(path.join(SRC_DIR, 'Code.gs'), 'utf8');
  vm.runInContext(code, context, { filename: 'Code.gs' });
  // Code.gs reads the time with Date.now(). The fake clock makes every run the same.
  const ContextDate = vm.runInContext('Date', context);
  ContextDate.now = () => env.tick();
  env.evalInScript = (expr) => vm.runInContext(expr, context);
  return context;
}

/**
 * A fresh fake Google account with Code.gs loaded.
 * options:
 *   bound      true (default): the script belongs to a spreadsheet; false: standalone script
 *   setup      true (default): run setupJournal() first
 *   timezone, now, autoTickMs: see gas-mocks.js
 */
function createHarness(options = {}) {
  const { env, globals } = createGasEnvironment(options);
  const bound = options.bound !== false;
  const ss = bound ? env.createSpreadsheet('Trading Journal', { active: true }) : null;
  const gas = loadCodeGs(env, globals);
  if (bound && options.setup !== false) gas.setupJournal();

  const h = {
    env,
    gas,
    ss,
    drive: env.drive,
    api: (payload) => plain(gas.api(payload)),
    post: (payload) => {
      const out = gas.doPost({
        postData: { contents: typeof payload === 'string' ? payload : JSON.stringify(payload), type: 'application/json' }
      });
      return { mimeType: out.getMimeType(), body: JSON.parse(out.getContent()) };
    },
    sheet: (name) => ss.getSheetByName(name),
    configValue: (key) => {
      const sheet = ss.getSheetByName('Config');
      const last = sheet.getLastRow();
      if (last < 2) return undefined;
      const row = sheet.getRange(2, 1, last - 1, 2).getValues().find((r) => r[0] === key);
      return row ? row[1] : undefined;
    },
    setConfig: (key, value) => {
      const sheet = ss.getSheetByName('Config');
      const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
      const index = values.findIndex((r) => r[0] === key);
      if (index === -1) sheet.appendRow([key, value, '']);
      else sheet.getRange(index + 2, 2).setValue(value);
    },
    folder: () => env.drive.folders.get(String(h.configValue('DRIVE_FOLDER_ID'))),
    create: (trade, image) => h.api({ action: 'CREATE', trade, image }),
    update: (tradeId, trade, image) => h.api({ action: 'UPDATE', tradeId, trade, image }),
    remove: (tradeId) => h.api({ action: 'DELETE', tradeId }),
    read: () => h.api({ action: 'READ' })
  };
  return h;
}

/** Runs the TJAnalytics block of App.html in a sandbox and returns the module. */
function loadAnalytics() {
  const html = fs.readFileSync(path.join(SRC_DIR, 'App.html'), 'utf8');
  const start = html.indexOf('/* @@ANALYTICS:START */');
  const end = html.indexOf('/* @@ANALYTICS:END */');
  if (start === -1 || end === -1 || end < start) throw new Error('App.html has no @@ANALYTICS block.');
  const code = html.slice(start, end) + '\n;TJAnalytics;';
  return vm.runInNewContext(code, {}, { filename: 'App.html#analytics' });
}

module.exports = { createHarness, loadAnalytics, plain, SRC_DIR };
