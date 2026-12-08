'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, plain } = require('./helpers/harness');
const { HEADERS } = require('./fixtures/mockup-trades');

test('setupJournal makes Logs_Forex and Logs_Stock with the exact 20 headers', () => {
  const h = createHarness();
  for (const name of ['Logs_Forex', 'Logs_Stock']) {
    const sheet = h.sheet(name);
    assert.ok(sheet, name + ' must exist');
    assert.deepEqual(plain(sheet.getRange(1, 1, 1, 20).getValues()[0]), HEADERS);
    assert.equal(sheet.getFrozenRows(), 1);
  }
  assert.ok(h.sheet('Config'), 'Config must exist');
});

test('text columns get the plain-text format; number columns do not', () => {
  const h = createHarness();
  const sheet = h.sheet('Logs_Forex');
  HEADERS.forEach((header, i) => {
    const numeric = ['Entry_Price', 'Stop_Loss', 'Take_Profit', 'Exit_Price', 'Risk_Percent', 'PnL_Nominal', 'PnL_R'].includes(header);
    assert.equal(sheet.numberFormatOf(i + 1), numeric ? undefined : '@', header);
  });
});

test('Config gets the defaults and the ID of the snapshot folder', () => {
  const h = createHarness();
  assert.equal(h.configValue('DEFAULT_RISK_PERCENT'), 1);
  assert.equal(h.configValue('ACCOUNT_BALANCE_FOREX'), 10000);
  assert.equal(h.configValue('ACCOUNT_BALANCE_STOCK'), 50000000);
  assert.equal(h.configValue('CURRENCY_FOREX'), 'USD');
  assert.equal(h.configValue('CURRENCY_STOCK'), 'IDR');
  const folder = h.folder();
  assert.ok(folder, 'the folder in DRIVE_FOLDER_ID must exist');
  assert.equal(folder.getName(), 'Trading_Journal_Snapshots');
});

test('setupJournal can run again: no new tabs, Config rows or folders', () => {
  const h = createHarness();
  const configRows = h.sheet('Config').getLastRow();
  const sheetCount = h.ss.getSheets().length;
  h.gas.setupJournal();
  h.gas.setupJournal();
  assert.equal(h.sheet('Config').getLastRow(), configRows);
  assert.equal(h.ss.getSheets().length, sheetCount);
  const folders = [...h.drive.folders.values()].filter((f) => f.getName() === 'Trading_Journal_Snapshots');
  assert.equal(folders.length, 1);
});

test('a wrong DRIVE_FOLDER_ID is repaired: the folder is found again by name', () => {
  const h = createHarness();
  const good = h.configValue('DRIVE_FOLDER_ID');
  h.setConfig('DRIVE_FOLDER_ID', 'not-a-real-folder-id');
  h.gas.setupJournal();
  assert.equal(h.configValue('DRIVE_FOLDER_ID'), good);
});

test('setupJournal refuses a tab with other headers', () => {
  const h = createHarness({ setup: false });
  h.ss.insertSheet('Logs_Forex').appendRow(['Date', 'Pair', 'Result']);
  assert.throws(() => h.gas.setupJournal(), /Logs_Forex has "Date" in column 1/);
});

test('a standalone script creates its own spreadsheet and keeps the ID in Script Properties', () => {
  const h = createHarness({ bound: false });
  const result = plain(h.gas.setupJournal());
  assert.match(result.spreadsheetId, /^ssMock/);
  assert.equal(h.env.properties.SPREADSHEET_ID, result.spreadsheetId);
  const ss = h.env.spreadsheets.get(result.spreadsheetId);
  assert.ok(ss.getSheetByName('Logs_Forex'));
  assert.ok(ss.getSheetByName('Logs_Stock'));
  assert.ok(ss.getSheetByName('Config'));
  assert.equal(ss.getSheetByName('Sheet1'), null, 'the first default tab becomes Logs_Forex');
});

test('without a spreadsheet, READ answers NOT_CONFIGURED', () => {
  const h = createHarness({ bound: false });
  const res = h.read();
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'NOT_CONFIGURED');
});

test('doGet serves Index.html with Styles and App inside, the title and the viewport tag', () => {
  const h = createHarness();
  const out = h.gas.doGet({});
  assert.equal(out.getTitle(), 'Trade Journal');
  assert.equal(out.xFrameMode, 'DEFAULT');
  assert.ok(out.metaTags.some((m) => m.name === 'viewport' && /width=device-width/.test(m.content)));
  const html = out.getContent();
  assert.match(html, /<style>/);
  assert.match(html, /var TJAnalytics = \(function/);
  assert.match(html, /lightweight-charts@5/);
  assert.doesNotMatch(html, /<\?!=/, 'no template tag stays in the output');
});

test('PING answers with the version; an unknown action gives UNKNOWN_ACTION', () => {
  const h = createHarness();
  const ping = h.api({ action: 'PING' });
  assert.equal(ping.ok, true);
  assert.equal(ping.data.version, '1.0.0');
  const bad = h.api({ action: 'EXPORT' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'UNKNOWN_ACTION');
  assert.equal(h.api(null).error.code, 'BAD_REQUEST');
});

test('doPost answers JSON for a good body and BAD_JSON for a broken body', () => {
  const h = createHarness();
  const good = h.post({ action: 'PING' });
  assert.equal(good.mimeType, 'application/json');
  assert.equal(good.body.ok, true);
  const broken = h.post('{"action": ');
  assert.equal(broken.body.ok, false);
  assert.equal(broken.body.error.code, 'BAD_JSON');
});
