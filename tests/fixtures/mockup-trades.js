'use strict';
/**
 * Sample data of the approved mockup (November 2026):
 *   FOREX: 33 realized trades + 3 open positions
 *   STOCK: 13 realized trades + 2 open positions
 * The prices are built so that the server calculates exactly the R values of the mockup.
 * 1R = $100 (Forex: balance 10,000 USD x 1 %) and Rp 500.000 (Stock: balance 50,000,000 IDR x 1 %).
 */

const HEADERS = [
  'Trade_ID', 'Market_Category', 'Open_Date', 'Close_Date', 'Status', 'Ticker',
  'Direction', 'Timeframe', 'Setup_Tag', 'Entry_Price', 'Stop_Loss', 'Take_Profit',
  'Exit_Price', 'Risk_Percent', 'PnL_Nominal', 'PnL_R', 'Image_Drive_ID', 'Image_URL',
  'Notes', 'Updated_At'
];
const NUMBER_FIELDS = ['Entry_Price', 'Stop_Loss', 'Take_Profit', 'Exit_Price', 'Risk_Percent', 'PnL_Nominal', 'PnL_R'];
const TZ_OFFSET_MINUTES = 8 * 60; // Asia/Makassar (WITA): UTC+8, no daylight saving

const FX = {
  EURUSD: { pip: 0.0001, digits: 5, base: 1.15 },
  GBPUSD: { pip: 0.0001, digits: 5, base: 1.32 },
  AUDUSD: { pip: 0.0001, digits: 5, base: 0.655 },
  USDCAD: { pip: 0.0001, digits: 5, base: 1.38 },
  USDJPY: { pip: 0.01, digits: 3, base: 152 },
  GBPJPY: { pip: 0.01, digits: 3, base: 201 },
  XAUUSD: { pip: 0.1, digits: 2, base: 4100 }
};
const HOLD_MINUTES = { M15: 135, H1: 330, H4: 1440, D1: 2880 };

const NOV20_NOTES = 'Pre-trade: London sweeps Asia low into H1 order block. Long while 1.1505 holds.\n' +
  'Review: Exit 2 pips before TP into NY lunch. Plan followed.';

// [close day, close time, ticker, direction, TF, setup, R, risk in pips, options]
const FOREX_REALIZED = [
  [2, '08:40', 'EURUSD', 'LONG', 'H1', 'Breakout', 1.8, 15],
  [2, '15:10', 'GBPUSD', 'SHORT', 'M15', 'SMC OB', -1.0, 15],
  [3, '13:25', 'XAUUSD', 'LONG', 'H1', 'Pullback', 2.4, 40],
  [4, '09:05', 'USDJPY', 'SHORT', 'H4', 'Breakout', -1.0, 22],
  [4, '14:30', 'EURUSD', 'LONG', 'M15', 'Pullback', -1.0, 12],
  [4, '21:15', 'GBPJPY', 'LONG', 'H1', 'SMC OB', 0.6, 30],
  [6, '20:50', 'AUDUSD', 'SHORT', 'H1', 'Breakout', 1.2, 15],
  [9, '09:20', 'EURUSD', 'LONG', 'M15', 'SMC OB', 2.0, 12],
  [9, '14:05', 'XAUUSD', 'SHORT', 'M15', 'Breakout', -1.0, 40],
  [9, '16:45', 'GBPUSD', 'LONG', 'H1', 'Pullback', 1.5, 20],
  [9, '22:10', 'USDCAD', 'SHORT', 'H1', 'Breakout', 0.8, 17.5],
  [10, '10:30', 'EURUSD', 'SHORT', 'H1', 'Pullback', -1.0, 16],
  [10, '19:40', 'XAUUSD', 'LONG', 'H4', 'SMC OB', -1.0, 55],
  [11, '15:55', 'USDJPY', 'LONG', 'H1', 'Breakout', 3.0, 22],
  [13, '09:50', 'GBPUSD', 'SHORT', 'M15', 'SMC OB', 1.0, 12],
  [13, '16:20', 'EURUSD', 'LONG', 'M15', 'Breakout', -1.0, 10],
  [16, '20:35', 'XAUUSD', 'LONG', 'H1', 'Pullback', -1.0, 38],
  [17, '08:15', 'EURUSD', 'LONG', 'H4', 'Breakout', 2.6, 20],
  [17, '15:00', 'GBPJPY', 'SHORT', 'H1', 'SMC OB', 1.1, 30],
  [17, '21:40', 'AUDUSD', 'LONG', 'M15', 'Pullback', -1.0, 11],
  [18, '14:10', 'USDCAD', 'LONG', 'H1', 'Breakout', -0.5, 18],
  [19, '09:35', 'XAUUSD', 'SHORT', 'M15', 'SMC OB', -1.0, 35],
  [19, '13:50', 'EURUSD', 'SHORT', 'M15', 'Breakout', -1.0, 11],
  [19, '16:05', 'GBPUSD', 'SHORT', 'H1', 'Pullback', -1.0, 18],
  [19, '21:25', 'USDJPY', 'LONG', 'M15', 'Breakout', 1.3, 15],
  // The trade of the edit-modal mockup: entry 1.15200, SL 1.15050, TP 1.15550, exit 1.15530.
  [20, '14:40', 'EURUSD', 'LONG', 'H1', 'SMC OB', 2.2, 15, { entry: 1.152, tpPips: 35, open: '2026-11-20 09:15', notes: NOV20_NOTES }],
  [23, '15:30', 'XAUUSD', 'LONG', 'H4', 'Breakout', 3.5, 40],
  [23, '20:15', 'GBPUSD', 'LONG', 'H1', 'Pullback', 0.9, 18],
  [25, '10:45', 'USDJPY', 'SHORT', 'H1', 'SMC OB', -1.0, 20],
  [27, '16:30', 'EURUSD', 'LONG', 'M15', 'Breakout', 1.0, 11],
  [30, '09:10', 'GBPJPY', 'LONG', 'H1', 'Pullback', 1.6, 25],
  [30, '14:55', 'XAUUSD', 'SHORT', 'H1', 'SMC OB', 2.0, 35],
  [30, '21:05', 'EURUSD', 'SHORT', 'M15', 'Breakout', -1.0, 9]
];

// [close day, close time, ticker, TF, setup, R, entry, risk in ticks, tick size]  (all LONG; IDX tick sizes)
const STOCK_REALIZED = [
  [3, '15:50', 'BBCA.JK', 'D1', 'Breakout', 1.6, 8950, 10, 25],
  [5, '15:45', 'TLKM.JK', 'D1', 'Pullback', -1.0, 3120, 10, 10],
  [9, '14:20', 'ANTM.JK', 'H4', 'Breakout', 2.8, 3040, 10, 10],
  [9, '15:55', 'BBRI.JK', 'D1', 'Pullback', 0.7, 4060, 10, 10],
  [12, '15:40', 'ASII.JK', 'D1', 'Breakout', -1.0, 5875, 10, 25],
  [17, '15:30', 'BMRI.JK', 'D1', 'Pullback', 1.9, 5150, 10, 25],
  [19, '10:15', 'GOTO.JK', 'H4', 'Breakout', -1.0, 66, 4, 1],
  [19, '14:45', 'BBCA.JK', 'D1', 'Pullback', 1.2, 8800, 10, 25],
  [19, '15:50', 'ICBP.JK', 'D1', 'Breakout', -0.4, 10400, 10, 25],
  [24, '15:35', 'ANTM.JK', 'D1', 'Pullback', 2.2, 3150, 10, 10],
  [26, '11:05', 'TLKM.JK', 'H4', 'Breakout', 0.9, 3200, 10, 10],
  [30, '10:40', 'BBRI.JK', 'D1', 'Breakout', -1.0, 4120, 10, 10],
  [30, '15:20', 'MDKA.JK', 'H4', 'SMC OB', 3.1, 2210, 10, 10]
];

const FOREX_OPEN = [
  { ticker: 'EURUSD', dir: 'LONG', tf: 'H1', setup: 'Breakout', entry: 1.1612, sl: 1.1597, tp: 1.1642, open: '2026-12-07 08:30', risk: 1 },
  { ticker: 'GBPUSD', dir: 'SHORT', tf: 'H4', setup: 'SMC OB', entry: 1.3184, sl: 1.3209, tp: 1.3134, open: '2026-12-04 15:20', risk: 0.5 },
  { ticker: 'USDJPY', dir: 'LONG', tf: 'D1', setup: 'Pullback', entry: 153.42, sl: 152.42, tp: 155.42, open: '2026-12-02 10:05', risk: 1 }
];
const STOCK_OPEN = [
  { ticker: 'BBCA.JK', dir: 'LONG', tf: 'D1', setup: 'Pullback', entry: 8950, sl: 8700, tp: 9450, open: '2026-12-03 09:15', risk: 1 },
  { ticker: 'ANTM.JK', dir: 'LONG', tf: 'H4', setup: 'Breakout', entry: 3120, sl: 3020, tp: 3320, open: '2026-12-07 09:30', risk: 0.75 }
];

/* ---------- Builders ---------- */

function round(v, digits) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}
function pad(n) { return String(n).padStart(2, '0'); }

/** 'YYYY-MM-DD HH:mm' in WITA -> epoch ms */
function epochMs(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(text);
  if (!m) throw new Error('Bad date text: ' + text);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) - TZ_OFFSET_MINUTES * 60000;
}
/** epoch ms -> 'YYYY-MM-DD HH:mm' in WITA */
function stamp(ms) {
  const d = new Date(ms + TZ_OFFSET_MINUTES * 60000);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' +
    pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
}

function makeTrade(fields) {
  const t = {};
  HEADERS.forEach((h) => {
    if (fields[h] !== undefined) t[h] = fields[h];
    else t[h] = NUMBER_FIELDS.includes(h) ? null : '';
  });
  t.Updated_At = (t.Close_Date || t.Open_Date).replace(' ', 'T') + ':00+08:00';
  return t;
}

function buildForex() {
  const realized = FOREX_REALIZED.map((row, i) => {
    const [day, time, ticker, dir, tf, setup, R, riskPips, opt = {}] = row;
    const spec = FX[ticker];
    const sign = dir === 'LONG' ? 1 : -1;
    const entry = opt.entry !== undefined ? opt.entry : round(spec.base + ((i % 7) - 3) * 10 * spec.pip, spec.digits);
    const stop = round(entry - sign * riskPips * spec.pip, spec.digits);
    const exit = round(entry + sign * R * riskPips * spec.pip, spec.digits);
    const tpPips = opt.tpPips !== undefined ? opt.tpPips : Math.max(R, 2) * riskPips;
    const tp = round(entry + sign * tpPips * spec.pip, spec.digits);
    const close = '2026-11-' + pad(day) + ' ' + time;
    const open = opt.open || stamp(epochMs(close) - HOLD_MINUTES[tf] * 60000);
    return makeTrade({
      Market_Category: 'FOREX', Open_Date: open, Close_Date: close, Status: 'REALIZED',
      Ticker: ticker, Direction: dir, Timeframe: tf, Setup_Tag: setup,
      Entry_Price: entry, Stop_Loss: stop, Take_Profit: tp, Exit_Price: exit,
      Risk_Percent: 1, PnL_Nominal: round(R * 100, 2), PnL_R: R, Notes: opt.notes || ''
    });
  });
  const open = FOREX_OPEN.map((o) => makeTrade({
    Market_Category: 'FOREX', Open_Date: o.open, Status: 'OPEN', Ticker: o.ticker, Direction: o.dir,
    Timeframe: o.tf, Setup_Tag: o.setup, Entry_Price: o.entry, Stop_Loss: o.sl, Take_Profit: o.tp, Risk_Percent: o.risk
  }));
  return realized.concat(open);
}

function buildStock() {
  const realized = STOCK_REALIZED.map((row) => {
    const [day, time, ticker, tf, setup, R, entry, riskTicks, tick] = row;
    const rewardTicks = Math.round(R * riskTicks);
    const stop = entry - riskTicks * tick;
    const exit = entry + rewardTicks * tick;
    const tp = entry + Math.max(rewardTicks, 2 * riskTicks) * tick;
    const close = '2026-11-' + pad(day) + ' ' + time;
    const open = stamp(epochMs(close) - HOLD_MINUTES[tf] * 60000);
    return makeTrade({
      Market_Category: 'STOCK', Open_Date: open, Close_Date: close, Status: 'REALIZED',
      Ticker: ticker, Direction: 'LONG', Timeframe: tf, Setup_Tag: setup,
      Entry_Price: entry, Stop_Loss: stop, Take_Profit: tp, Exit_Price: exit,
      Risk_Percent: 1, PnL_Nominal: round(R * 500000, 2), PnL_R: R
    });
  });
  const open = STOCK_OPEN.map((o) => makeTrade({
    Market_Category: 'STOCK', Open_Date: o.open, Status: 'OPEN', Ticker: o.ticker, Direction: o.dir,
    Timeframe: o.tf, Setup_Tag: o.setup, Entry_Price: o.entry, Stop_Loss: o.sl, Take_Profit: o.tp, Risk_Percent: o.risk
  }));
  return realized.concat(open);
}

/** Trade_ID = TRD-{epoch ms of Open_Date}, unique over both categories. */
function assignIds(list) {
  const used = new Set();
  return list.map((t) => {
    let ms = epochMs(t.Open_Date);
    while (used.has(ms)) ms += 1;
    used.add(ms);
    return { ...t, Trade_ID: 'TRD-' + ms };
  });
}

/** A fresh copy every call, so a test can change it without side effects. */
function buildFixtures() {
  const all = assignIds(buildForex().concat(buildStock()));
  return {
    FOREX: all.filter((t) => t.Market_Category === 'FOREX'),
    STOCK: all.filter((t) => t.Market_Category === 'STOCK')
  };
}

/** The fields a client sends to CREATE (the server sets ID, R, nominal, image fields, Updated_At). */
function toCreatePayload(t) {
  const out = { ...t };
  ['Trade_ID', 'PnL_R', 'PnL_Nominal', 'Image_Drive_ID', 'Image_URL', 'Updated_At'].forEach((k) => delete out[k]);
  return out;
}

function toRow(t) {
  return HEADERS.map((h) => (t[h] === null || t[h] === undefined ? '' : t[h]));
}

/** Writes the rows straight into the fake tabs (no API), for READ and analytics tests. */
function seedSheets(harness, fixtures) {
  fixtures.FOREX.forEach((t) => harness.sheet('Logs_Forex').appendRow(toRow(t)));
  fixtures.STOCK.forEach((t) => harness.sheet('Logs_Stock').appendRow(toRow(t)));
}

/** The numbers that the mockup shows. The analytics tests check against these. */
const EXPECTED = {
  FOREX: {
    realized: 33, open: 3, wins: 18, losses: 15,
    net: 1600, netR: 16, grossWin: 3050, grossLoss: -1450,
    netText: '+$1,600.00', winRateText: '54.5%', pfText: '2.10', expectancyText: '+0.48R',
    bestDay: { date: '2026-11-23', pnl: 440, count: 2 },
    flatDay: '2026-11-13',
    nov30: { count: 3, pnl: 260, r: 2.6, tickers: ['EURUSD', 'XAUUSD', 'GBPJPY'] }
  },
  STOCK: {
    realized: 13, open: 2, wins: 8, losses: 5,
    net: 5000000, netR: 10, grossWin: 7200000, grossLoss: -2200000,
    netText: '+Rp 5.000.000', winRateText: '61.5%', pfText: '3.27', expectancyText: '+0.77R',
    bestDay: { date: '2026-11-09', pnl: 1750000, count: 2 }
  }
};

// Tiny real image files (only their first bytes matter to Code.gs).
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const JPEG_TINY = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
const GIF_TINY = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const WEBP_TINY = 'data:image/webp;base64,' + Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x00\x00\x00\x10\x07\x10\x11\x11\x88\x88\xfe\x07\x00', 'latin1').toString('base64');

module.exports = {
  HEADERS, NUMBER_FIELDS, EXPECTED,
  PNG_1X1, JPEG_TINY, GIF_TINY, WEBP_TINY,
  buildFixtures, toCreatePayload, toRow, seedSheets, epochMs, stamp
};
