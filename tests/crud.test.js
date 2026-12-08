'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');
const { buildFixtures, toCreatePayload, seedSheets, HEADERS } = require('./fixtures/mockup-trades');

const NOV20_ID = 'TRD-1795137300000';

function nov20Payload(overrides = {}) {
  const t = buildFixtures().FOREX.find((x) => x.Trade_ID === NOV20_ID);
  return { ...toCreatePayload(t), ...overrides };
}

function dataRows(h, name) {
  return h.sheet(name).dataRowCount();
}

test('CREATE stores a realized trade; the server sets ID, R, nominal and Updated_At', () => {
  const h = createHarness();
  const res = h.create(nov20Payload());
  assert.equal(res.ok, true, JSON.stringify(res.error));
  const t = res.data.trade;
  assert.match(t.Trade_ID, /^TRD-\d{13}$/);
  assert.equal(t.Trade_ID, 'TRD-' + Date.UTC(2026, 11, 7, 1, 0, 0), 'ID = TRD-{epoch ms of the fake clock}');
  assert.equal(t.PnL_R, 2.2);
  assert.equal(t.PnL_Nominal, 220);
  assert.equal(t.Updated_At, '2026-12-07T09:00:00+08:00');
  assert.equal(dataRows(h, 'Logs_Forex'), 1);

  const read = h.read();
  assert.equal(read.ok, true);
  assert.equal(read.data.trades.FOREX.length, 1);
  assert.equal(read.data.trades.STOCK.length, 0);
  const back = read.data.trades.FOREX[0];
  assert.deepEqual(back, t, 'READ gives back exactly what CREATE stored');
  assert.equal(back.Open_Date, '2026-11-20 09:15');
  assert.equal(back.Notes, nov20Payload().Notes);
});

test('CREATE ignores a Trade_ID, PnL_R and image fields sent by the client', () => {
  const h = createHarness();
  const res = h.create(nov20Payload({ Trade_ID: 'TRD-1', PnL_R: 99, Image_Drive_ID: 'abc', Image_URL: 'https://x.test/a.png' }));
  assert.equal(res.ok, true);
  assert.notEqual(res.data.trade.Trade_ID, 'TRD-1');
  assert.equal(res.data.trade.PnL_R, 2.2);
  assert.equal(res.data.trade.Image_Drive_ID, '');
  assert.equal(res.data.trade.Image_URL, '');
});

test('CREATE of an OPEN trade leaves exit, close date and results empty', () => {
  const h = createHarness();
  const res = h.create(nov20Payload({ Status: 'OPEN', Exit_Price: 1.2, Close_Date: '2026-11-21 10:00', PnL_Nominal: 50 }));
  assert.equal(res.ok, true);
  const t = res.data.trade;
  assert.equal(t.Status, 'OPEN');
  assert.equal(t.Exit_Price, null);
  assert.equal(t.Close_Date, '');
  assert.equal(t.PnL_R, null);
  assert.equal(t.PnL_Nominal, null);
});

test('number text and the datetime-local format are accepted; an empty risk uses the default', () => {
  const h = createHarness();
  const res = h.create(nov20Payload({
    Entry_Price: '1.15200', Stop_Loss: ' 1.15050 ', Take_Profit: '', Exit_Price: '1.15530',
    Open_Date: '2026-11-20T09:15', Close_Date: '2026-11-20 14:40:59', Risk_Percent: ''
  }));
  assert.equal(res.ok, true, JSON.stringify(res.error));
  const t = res.data.trade;
  assert.equal(t.Entry_Price, 1.152);
  assert.equal(t.Take_Profit, null);
  assert.equal(t.Open_Date, '2026-11-20 09:15');
  assert.equal(t.Close_Date, '2026-11-20 14:40');
  assert.equal(t.Risk_Percent, 1);
  assert.equal(t.PnL_R, 2.2);
});

const INVALID = [
  ['missing ticker', { Ticker: '' }, 'Ticker'],
  ['ticker with a character that is not allowed', { Ticker: 'EUR$USD' }, 'Ticker'],
  ['unknown category', { Market_Category: 'CRYPTO' }, 'Market_Category'],
  ['unknown status', { Status: 'CLOSED' }, 'Status'],
  ['unknown direction', { Direction: 'BUY' }, 'Direction'],
  ['unknown timeframe', { Timeframe: 'H2' }, 'Timeframe'],
  ['LONG with stop above entry', { Stop_Loss: 1.16 }, 'Stop_Loss'],
  ['SHORT with stop below entry', { Direction: 'SHORT', Take_Profit: 1.14, Exit_Price: 1.149 }, 'Stop_Loss'],
  ['LONG with take profit below entry', { Take_Profit: 1.14 }, 'Take_Profit'],
  ['realized without exit price', { Exit_Price: '' }, 'Exit_Price'],
  ['realized without close date', { Close_Date: '' }, 'Close_Date'],
  ['close date before open date', { Close_Date: '2026-11-19 10:00' }, 'Close_Date'],
  ['impossible date', { Open_Date: '2026-02-30 10:00' }, 'Open_Date'],
  ['other date format', { Open_Date: '20/11/2026 09:15' }, 'Open_Date'],
  ['comma as decimal mark', { Entry_Price: '1,152' }, 'Entry_Price'],
  ['zero entry', { Entry_Price: 0 }, 'Entry_Price'],
  ['risk 0 %', { Risk_Percent: 0 }, 'Risk_Percent'],
  ['risk 101 %', { Risk_Percent: 101 }, 'Risk_Percent'],
  ['setup tag over 60 characters', { Setup_Tag: 'x'.repeat(61) }, 'Setup_Tag'],
  ['notes over 5000 characters', { Notes: 'n'.repeat(5001) }, 'Notes']
];

for (const [name, change, field] of INVALID) {
  test('CREATE refuses: ' + name, () => {
    const h = createHarness();
    const res = h.create(nov20Payload(change));
    assert.equal(res.ok, false, 'must fail');
    assert.equal(res.error.code, 'VALIDATION');
    assert.equal(res.error.field, field);
    assert.equal(dataRows(h, 'Logs_Forex'), 0, 'no row is written');
  });
}

test('CREATE without trade data answers VALIDATION', () => {
  const h = createHarness();
  const res = h.api({ action: 'CREATE' });
  assert.equal(res.error.code, 'VALIDATION');
  assert.equal(res.error.field, 'trade');
});

test('three trades in the same millisecond still get three different IDs', () => {
  const h = createHarness(); // fixed clock: Date.now() never moves
  const ids = [1, 2, 3].map(() => h.create(nov20Payload()).data.trade.Trade_ID);
  const base = Date.UTC(2026, 11, 7, 1, 0, 0);
  assert.deepEqual(ids, ['TRD-' + base, 'TRD-' + (base + 1), 'TRD-' + (base + 2)]);
});

test('UPDATE corrects a misinput: the exit typo changes R and nominal again', () => {
  const h = createHarness();
  const created = h.create(nov20Payload({ Exit_Price: 1.1535 })).data.trade;
  assert.equal(created.PnL_R, 1);
  assert.equal(created.PnL_Nominal, 100);
  h.env.advance(60 * 60 * 1000);
  const res = h.update(created.Trade_ID, { Exit_Price: 1.1553 });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  const t = res.data.trade;
  assert.equal(t.Trade_ID, created.Trade_ID);
  assert.equal(t.Exit_Price, 1.1553);
  assert.equal(t.PnL_R, 2.2);
  assert.equal(t.PnL_Nominal, 220);
  assert.equal(t.Updated_At, '2026-12-07T10:00:00+08:00');
  assert.equal(res.data.moved, false);
  assert.equal(dataRows(h, 'Logs_Forex'), 1, 'the row is changed in place');
});

test('UPDATE keeps the fields that the patch does not send, and ignores locked fields', () => {
  const h = createHarness();
  const created = h.create(nov20Payload()).data.trade;
  const res = h.update(created.Trade_ID, {
    Notes: 'Only the notes change.', Trade_ID: 'TRD-1', Image_Drive_ID: 'x', Updated_At: '2000-01-01', PnL_R: 50, Unknown_Column: 1
  });
  assert.equal(res.ok, true);
  const t = res.data.trade;
  assert.equal(t.Notes, 'Only the notes change.');
  assert.equal(t.Trade_ID, created.Trade_ID);
  assert.equal(t.Image_Drive_ID, '');
  assert.equal(t.PnL_R, 2.2);
  assert.equal(t.Ticker, 'EURUSD');
  assert.equal(t.Entry_Price, 1.152);
  assert.equal(Object.keys(t).length, HEADERS.length);
});

test('PnL_Nominal: a sent value stays; without it the server estimates R x 1R', () => {
  const h = createHarness();
  const manual = h.create(nov20Payload({ PnL_Nominal: 205.37 })).data.trade;
  assert.equal(manual.PnL_Nominal, 205.37);
  const estimated = h.update(manual.Trade_ID, { Notes: 'no nominal in this patch' }).data.trade;
  assert.equal(estimated.PnL_Nominal, 220);
});

test('Config balance changes the estimate: 20,000 USD x 1 % = $200 per R', () => {
  const h = createHarness();
  h.setConfig('ACCOUNT_BALANCE_FOREX', 20000);
  const t = h.create(nov20Payload()).data.trade;
  assert.equal(t.PnL_Nominal, 440);
});

test('UPDATE of the category moves the row to the other tab and keeps the Trade_ID', () => {
  const h = createHarness();
  const stock = buildFixtures().STOCK.find((t) => t.Ticker === 'ICBP.JK');
  const wrong = h.create({ ...toCreatePayload(stock), Market_Category: 'FOREX' }).data.trade;
  assert.equal(wrong.PnL_Nominal, -40, 'estimated with the Forex balance');
  assert.equal(dataRows(h, 'Logs_Forex'), 1);
  const res = h.update(wrong.Trade_ID, { Market_Category: 'STOCK' });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  assert.equal(res.data.moved, true);
  assert.equal(res.data.previousCategory, 'FOREX');
  assert.equal(res.data.trade.PnL_Nominal, -200000, 'estimated again with the Stock balance');
  assert.equal(dataRows(h, 'Logs_Forex'), 0);
  assert.equal(dataRows(h, 'Logs_Stock'), 1);
  const read = h.read().data.trades;
  assert.equal(read.STOCK[0].Trade_ID, wrong.Trade_ID);
});

test('UPDATE and DELETE of an unknown ID answer NOT_FOUND; a missing ID answers VALIDATION', () => {
  const h = createHarness();
  assert.equal(h.update('TRD-404', { Notes: 'x' }).error.code, 'NOT_FOUND');
  assert.equal(h.remove('TRD-404').error.code, 'NOT_FOUND');
  assert.equal(h.update('', { Notes: 'x' }).error.code, 'VALIDATION');
  assert.equal(h.remove(undefined).error.code, 'VALIDATION');
});

test('DELETE removes only the chosen row', () => {
  const h = createHarness({ autoTickMs: 1000 });
  const a = h.create(nov20Payload()).data.trade;
  const b = h.create(nov20Payload({ Notes: 'second' })).data.trade;
  const res = h.remove(a.Trade_ID);
  assert.equal(res.ok, true);
  assert.equal(res.data.tradeId, a.Trade_ID);
  assert.equal(res.data.trashedImageId, null);
  const left = h.read().data.trades.FOREX;
  assert.deepEqual(left.map((t) => t.Trade_ID), [b.Trade_ID]);
});

test('text that starts with = + - is stored as text, never as a formula', () => {
  const h = createHarness();
  const notes = '=HYPERLINK("https://evil.test","click")';
  const setup = '-Breakout';
  const t = h.create(nov20Payload({ Notes: notes, Setup_Tag: setup })).data.trade;
  const back = h.read().data.trades.FOREX[0];
  assert.equal(back.Notes, notes);
  assert.equal(back.Setup_Tag, setup);
  assert.equal(back.Trade_ID, t.Trade_ID);
  const raw = h.sheet('Logs_Forex').getRange(2, 19).getValue();
  assert.equal(raw, notes, 'the cell keeps the text, not a formula');
});

test('READ turns Date cells into "YYYY-MM-DD HH:mm" text (a tab without the plain-text format)', () => {
  const h = createHarness();
  h.create(nov20Payload());
  const sheet = h.sheet('Logs_Forex');
  sheet.putRaw(2, 3, new Date(Date.UTC(2026, 10, 20, 1, 15)));      // Open_Date as a Date value
  sheet.putRaw(2, 20, new Date(Date.UTC(2026, 11, 7, 1, 0, 30)));   // Updated_At as a Date value
  const back = h.read().data.trades.FOREX[0];
  assert.equal(back.Open_Date, '2026-11-20 09:15');
  assert.equal(back.Updated_At, '2026-12-07T09:00:30+08:00');
});

test('READ skips blank rows, and the tab decides the category', () => {
  const h = createHarness();
  seedSheets(h, buildFixtures());
  const sheet = h.sheet('Logs_Forex');
  sheet.putRaw(5, 1, '');                     // a blank Trade_ID: the row is skipped
  for (let c = 2; c <= 20; c++) sheet.putRaw(5, c, '');
  sheet.putRaw(3, 2, 'STOCK');                // a hand edit in the Forex tab
  const read = h.read().data.trades;
  assert.equal(read.FOREX.length, 35);
  assert.ok(read.FOREX.every((t) => t.Market_Category === 'FOREX'));
  assert.equal(read.STOCK.length, 15);
});

test('READ gives the public config (no Drive folder ID) and the time zone', () => {
  const h = createHarness();
  const data = h.read().data;
  assert.deepEqual(data.config, {
    DEFAULT_RISK_PERCENT: 1, ACCOUNT_BALANCE_FOREX: 10000, ACCOUNT_BALANCE_STOCK: 50000000,
    CURRENCY_FOREX: 'USD', CURRENCY_STOCK: 'IDR'
  });
  assert.equal(data.timezone, 'Asia/Makassar');
  assert.equal(data.version, '1.0.0');
});

test('a busy lock answers BUSY and writes nothing; the lock is always released', () => {
  const h = createHarness();
  h.env.lockBusy = true;
  const busy = h.create(nov20Payload());
  assert.equal(busy.error.code, 'BUSY');
  assert.equal(dataRows(h, 'Logs_Forex'), 0);
  h.env.lockBusy = false;
  const before = h.env.lockReleases;
  h.create(nov20Payload());
  h.create(nov20Payload({ Ticker: '' })); // fails inside the lock
  assert.equal(h.env.lockReleases, before + 2);
  assert.equal(h.env.lockHeld, false);
});

test('a header that is changed by hand stops READ with BAD_SHEET', () => {
  const h = createHarness();
  h.sheet('Logs_Stock').getRange(1, 5).setValue('State');
  const res = h.read();
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'BAD_SHEET');
  assert.match(res.error.message, /Logs_Stock has "State" in column 5/);
});
