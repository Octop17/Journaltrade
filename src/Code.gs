/**
 * Trade Journal — Google Apps Script backend (Code.gs)
 *
 * Serves the web app (Index.html + Styles.html + App.html) and a small JSON API.
 *
 *   READ    all rows of Logs_Forex and Logs_Stock in one payload
 *   CREATE  validate, upload the image (optional), append the row
 *   UPDATE  find by Trade_ID, merge fields, replace the image, move tab if the category changed
 *   DELETE  remove the row and move its Drive image to the trash
 *   OHLC    Yahoo Finance chart proxy for the snapshot chart
 *   IMAGE   private Drive image as a data URL (images are never shared by link)
 *   PING    version check
 *
 * The browser calls api(payload), fetchMarketOHLC() and getImageData() through google.script.run.
 * doPost() accepts the same payload as JSON for other clients.
 *
 * Deploy as a web app: Execute as "Me", Who has access "Only myself".
 * Run setupJournal() once from the editor before the first use.
 */

var TJ_VERSION = '1.0.0';

var SHEET_NAMES = { FOREX: 'Logs_Forex', STOCK: 'Logs_Stock', CONFIG: 'Config' };

var HEADERS = [
  'Trade_ID', 'Market_Category', 'Open_Date', 'Close_Date', 'Status', 'Ticker',
  'Direction', 'Timeframe', 'Setup_Tag', 'Entry_Price', 'Stop_Loss', 'Take_Profit',
  'Exit_Price', 'Risk_Percent', 'PnL_Nominal', 'PnL_R', 'Image_Drive_ID', 'Image_URL',
  'Notes', 'Updated_At'
];

var NUMBER_FIELDS = ['Entry_Price', 'Stop_Loss', 'Take_Profit', 'Exit_Price', 'Risk_Percent', 'PnL_Nominal', 'PnL_R'];

// Fields that an UPDATE request can not set directly. The server sets them.
var LOCKED_FIELDS = ['Trade_ID', 'Image_Drive_ID', 'Image_URL', 'Updated_At', 'PnL_R'];

var CATEGORIES = ['FOREX', 'STOCK'];
var STATUSES = ['OPEN', 'REALIZED'];
var DIRECTIONS = ['LONG', 'SHORT'];

// Trade timeframes and the Yahoo Finance request for each chart timeframe.
// Yahoo has no 4-hour interval, so H4 aggregates 60-minute candles.
var TIMEFRAMES = {
  M1: { interval: '1m', range: '1d' },
  M5: { interval: '5m', range: '5d' },
  M15: { interval: '15m', range: '5d' },
  M30: { interval: '30m', range: '1mo' },
  H1: { interval: '60m', range: '1mo' },
  H4: { interval: '60m', range: '3mo', aggregateHours: 4 },
  D1: { interval: '1d', range: '1y' },
  W1: { interval: '1wk', range: '5y' },
  MN: { interval: '1mo', range: 'max' }
};

var CONFIG_DEFAULTS = {
  DRIVE_FOLDER_ID: '',
  DEFAULT_RISK_PERCENT: 1,
  ACCOUNT_BALANCE_FOREX: 10000,
  ACCOUNT_BALANCE_STOCK: 50000000,
  CURRENCY_FOREX: 'USD',
  CURRENCY_STOCK: 'IDR'
};

var CONFIG_NOTES = {
  DRIVE_FOLDER_ID: 'Drive folder for snapshots. setupJournal() fills this in.',
  DEFAULT_RISK_PERCENT: 'Risk % used when a trade has no Risk_Percent.',
  ACCOUNT_BALANCE_FOREX: 'Forex account balance. 1R = balance x Risk_Percent / 100.',
  ACCOUNT_BALANCE_STOCK: 'Stock account balance. 1R = balance x Risk_Percent / 100.',
  CURRENCY_FOREX: 'Base currency of Logs_Forex amounts.',
  CURRENCY_STOCK: 'Base currency of Logs_Stock amounts.'
};

var SNAPSHOT_FOLDER_NAME = 'Trading_Journal_Snapshots';
var MAX_IMAGE_BYTES = 5 * 1024 * 1024;
var IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
var MAX_NOTES_LENGTH = 5000;
var MAX_SETUP_TAG_LENGTH = 60;
var MAX_CANDLES = 500;
var OHLC_CACHE_SECONDS = 300;
var LOCK_WAIT_MS = 15000;

var YAHOO_CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';
// Yahoo rejects requests that have no browser User-Agent.
var HTTP_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

var DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
var TICKER_RE = /^[A-Z0-9^][A-Z0-9.=^\-]{0,19}$/;
var NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

var CURRENCY_CODES = [
  'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'SGD', 'HKD', 'CNH', 'CNY',
  'IDR', 'MYR', 'THB', 'INR', 'KRW', 'SEK', 'NOK', 'DKK', 'PLN', 'MXN', 'ZAR', 'TRY', 'BRL'
];
var METAL_SYMBOLS = { XAUUSD: 'GC=F', XAGUSD: 'SI=F', XPTUSD: 'PL=F', XPDUSD: 'PA=F' };
var CRYPTO_BASES = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'ADA', 'DOGE', 'LTC'];


/* ============================== Web app entry points ============================== */

/*
 * Error handling: each public entry point (doGet, doPost, api, getImageData, fetchMarketOHLC,
 * setupJournal, include) has its own try/catch. Private helpers (names that end with "_") throw
 * tjError_() and do not catch. The entry point catches the error and returns
 * { ok: false, error: { code, message, field } }. The browser shows that message in a toast.
 */

function doGet(e) {
  try {
    return HtmlService.createTemplateFromFile('Index')
      .evaluate()
      .setTitle('Trade Journal')
      // Apps Script ignores a viewport <meta> tag in the HTML file. It must come from here.
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
  } catch (err) {
    Logger.log('Trade Journal doGet error: ' + (err && err.stack ? err.stack : err));
    var safe = String(err && err.message ? err.message : err).replace(/[<>&"]/g, '');
    return HtmlService.createHtmlOutput(
      '<p style="font-family:sans-serif">The Trade Journal could not open: ' + safe +
      '. Make sure the files Index, Styles and App exist, then open the web app again.</p>'
    ).setTitle('Trade Journal: error');
  }
}

/** Used by Index.html: <?!= include('Styles'); ?> */
function include(filename) {
  try {
    return HtmlService.createHtmlOutputFromFile(filename).getContent();
  } catch (err) {
    Logger.log('Trade Journal include error (' + filename + '): ' + err);
    // An HTML comment keeps the page alive; doGet still serves the other files.
    return '<!-- include("' + String(filename).replace(/[^A-Za-z0-9_]/g, '') + '") failed: the file is missing. -->';
  }
}

function doPost(e) {
  var payload;
  try {
    var body = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    payload = JSON.parse(body);
  } catch (err) {
    return jsonOutput_(fail_('BAD_JSON', 'The request body is not valid JSON.'));
  }
  try {
    return jsonOutput_(handleRequest_(payload));
  } catch (err) {
    return jsonOutput_(errorResult_(err));
  }
}

/** Client entry point: google.script.run.api({ action: 'READ' }) */
function api(payload) {
  try {
    return handleRequest_(payload);
  } catch (err) {
    // handleRequest_ catches its own errors. This is a second guard so the client always gets JSON.
    return errorResult_(err);
  }
}


/* ============================== One-time setup ============================== */

/**
 * Creates or repairs the three tabs, the Config defaults and the snapshot folder.
 * Safe to run more than one time. A bound script uses its own spreadsheet;
 * a standalone script creates a new spreadsheet and keeps its ID in Script Properties.
 */
function setupJournal() {
  try {
    var ss = getSpreadsheetOrNull_();
    if (!ss) {
      ss = SpreadsheetApp.create('Trading Journal');
      PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
      var first = ss.getSheets()[0];
      if (first && !ss.getSheetByName(SHEET_NAMES.FOREX)) first.setName(SHEET_NAMES.FOREX);
    }
    ensureLogSheet_(ss, SHEET_NAMES.FOREX);
    ensureLogSheet_(ss, SHEET_NAMES.STOCK);
    ensureConfigSheet_(ss);
    var folder = getSnapshotFolder_(ss);
    var result = { spreadsheetId: ss.getId(), spreadsheetUrl: ss.getUrl(), folderId: folder.getId() };
    Logger.log('Trade Journal is ready: ' + JSON.stringify(result));
    return result;
  } catch (err) {
    // Run from the editor: write a clear log line, then throw again so the editor shows a red error.
    Logger.log('setupJournal failed: ' + (err && err.stack ? err.stack : err));
    throw new Error('setupJournal failed: ' + (err && err.message ? err.message : err) +
      '. Check that you accepted the permissions, then run setupJournal again.');
  }
}


/* ============================== Request router ============================== */

function handleRequest_(payload) {
  try {
    if (!payload || typeof payload !== 'object') {
      throw tjError_('BAD_REQUEST', 'The request must be an object with an action.');
    }
    var action = String(payload.action || '').toUpperCase();
    switch (action) {
      case 'READ':
        return readAll_();
      case 'CREATE':
        return withLock_(function () { return createTrade_(payload.trade, payload.image); });
      case 'UPDATE':
        return withLock_(function () { return updateTrade_(payload.tradeId, payload.trade, payload.image); });
      case 'DELETE':
        return withLock_(function () { return deleteTrade_(payload.tradeId); });
      case 'OHLC':
        return fetchMarketOHLC(payload.ticker, payload.timeframe);
      case 'IMAGE':
        return getImageData(payload.fileId);
      case 'PING':
        return ok_({ version: TJ_VERSION, serverTime: nowStamp_() });
      default:
        throw tjError_('UNKNOWN_ACTION', 'Unknown action "' + (payload.action || '') +
          '". Use READ, CREATE, UPDATE, DELETE, OHLC, IMAGE or PING.');
    }
  } catch (err) {
    return errorResult_(err);
  }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    throw tjError_('BUSY', 'Another save is still running. Try again in a few seconds.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}


/* ============================== READ ============================== */

function readAll_() {
  var ss = getSpreadsheet_();
  var tz = Session.getScriptTimeZone();
  var cfg = getConfig_(ss);
  return ok_({
    trades: {
      FOREX: readSheet_(ss, 'FOREX', tz),
      STOCK: readSheet_(ss, 'STOCK', tz)
    },
    config: publicConfig_(cfg),
    timezone: tz,
    serverTime: nowStamp_(),
    version: TJ_VERSION
  });
}

function readSheet_(ss, category, tz) {
  var sheet = getLogSheet_(ss, category);
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === '') continue; // blank row
    var trade = fromRow_(values[i], tz);
    // The tab is the source of truth for the category. This keeps currencies apart.
    trade.Market_Category = category;
    out.push(trade);
  }
  return out;
}


/* ============================== CREATE / UPDATE / DELETE ============================== */

function createTrade_(input, image) {
  var ss = getSpreadsheet_();
  var cfg = getConfig_(ss);
  var trade = normalizeTrade_(input, cfg);
  var sheet = getLogSheet_(ss, trade.Market_Category);
  trade.Trade_ID = newTradeId_(ss);
  var img = applyImage_(ss, trade, image, null);
  trade.Updated_At = nowStamp_();
  try {
    sheet.appendRow(toRow_(trade));
  } catch (err) {
    if (img.uploadedId) trashSnapshot_(ss, img.uploadedId);
    throw err;
  }
  return ok_({ trade: trade });
}

function updateTrade_(tradeId, patch, image) {
  var ss = getSpreadsheet_();
  var tz = Session.getScriptTimeZone();
  var found = findTrade_(ss, tradeId, tz);
  if (!found) throw tjError_('NOT_FOUND', 'Trade ' + tradeId + ' does not exist.', 'tradeId');
  if (patch !== null && patch !== undefined && typeof patch !== 'object') {
    throw tjError_('VALIDATION', 'The trade data must be an object.', 'trade');
  }
  var cfg = getConfig_(ss);

  var merged = {};
  HEADERS.forEach(function (h) { merged[h] = found.trade[h]; });
  // The server calculates these again. A request can send PnL_Nominal to keep a manual value.
  delete merged.PnL_R;
  delete merged.PnL_Nominal;
  patch = patch || {};
  Object.keys(patch).forEach(function (key) {
    if (HEADERS.indexOf(key) === -1 || LOCKED_FIELDS.indexOf(key) !== -1) return;
    merged[key] = patch[key];
  });

  var trade = normalizeTrade_(merged, cfg);
  trade.Trade_ID = found.trade.Trade_ID;
  var img = applyImage_(ss, trade, image, found.trade);
  trade.Updated_At = nowStamp_();

  var target = getLogSheet_(ss, trade.Market_Category);
  var moved = target.getName() !== found.sheet.getName();
  try {
    if (moved) {
      target.appendRow(toRow_(trade));
      found.sheet.deleteRow(found.row);
    } else {
      found.sheet.getRange(found.row, 1, 1, HEADERS.length).setValues([toRow_(trade)]);
    }
  } catch (err) {
    if (img.uploadedId) trashSnapshot_(ss, img.uploadedId);
    throw err;
  }

  // Image replacement rule: the old Drive file goes to the trash only after the row
  // points to the new image. If the save fails, the old image stays.
  var trashedImageId = null;
  if (img.replacedId && trashSnapshot_(ss, img.replacedId)) trashedImageId = img.replacedId;

  return ok_({ trade: trade, moved: moved, previousCategory: found.category, trashedImageId: trashedImageId });
}

function deleteTrade_(tradeId) {
  var ss = getSpreadsheet_();
  var found = findTrade_(ss, tradeId, Session.getScriptTimeZone());
  if (!found) throw tjError_('NOT_FOUND', 'Trade ' + tradeId + ' does not exist.', 'tradeId');
  found.sheet.deleteRow(found.row);
  var trashedImageId = null;
  if (found.trade.Image_Drive_ID && trashSnapshot_(ss, found.trade.Image_Drive_ID)) {
    trashedImageId = found.trade.Image_Drive_ID;
  }
  return ok_({ tradeId: found.trade.Trade_ID, category: found.category, trashedImageId: trashedImageId });
}


/* ============================== Validation and derived values ============================== */

/**
 * Checks every field and returns a clean trade object.
 * PnL_R always comes from the prices. PnL_Nominal keeps a number that the request sends;
 * if there is none, the server estimates it: R x balance x Risk_Percent / 100.
 */
function normalizeTrade_(input, cfg) {
  if (!input || typeof input !== 'object') {
    throw tjError_('VALIDATION', 'The trade data is missing.', 'trade');
  }
  var t = {};
  t.Trade_ID = '';

  t.Market_Category = upper_(input.Market_Category);
  if (CATEGORIES.indexOf(t.Market_Category) === -1) {
    throw tjError_('VALIDATION', 'Market_Category must be FOREX or STOCK.', 'Market_Category');
  }
  t.Status = upper_(input.Status) || 'OPEN';
  if (STATUSES.indexOf(t.Status) === -1) {
    throw tjError_('VALIDATION', 'Status must be OPEN or REALIZED.', 'Status');
  }
  t.Ticker = upper_(input.Ticker).replace(/\s+/g, '');
  if (!t.Ticker) throw tjError_('VALIDATION', 'Ticker is required.', 'Ticker');
  if (!TICKER_RE.test(t.Ticker)) {
    throw tjError_('VALIDATION', 'Ticker can only have letters, digits and . = ^ - (20 characters or less).', 'Ticker');
  }
  t.Direction = upper_(input.Direction);
  if (DIRECTIONS.indexOf(t.Direction) === -1) {
    throw tjError_('VALIDATION', 'Direction must be LONG or SHORT.', 'Direction');
  }
  t.Timeframe = upper_(input.Timeframe);
  if (!TIMEFRAMES.hasOwnProperty(t.Timeframe)) {
    throw tjError_('VALIDATION', 'Timeframe must be one of: ' + Object.keys(TIMEFRAMES).join(', ') + '.', 'Timeframe');
  }
  t.Setup_Tag = text_(input.Setup_Tag, MAX_SETUP_TAG_LENGTH, 'Setup_Tag', false);
  t.Open_Date = dateTime_(input.Open_Date, 'Open_Date', true);

  t.Entry_Price = positive_(input.Entry_Price, 'Entry_Price', true);
  t.Stop_Loss = positive_(input.Stop_Loss, 'Stop_Loss', true);
  if (t.Direction === 'LONG' && !(t.Stop_Loss < t.Entry_Price)) {
    throw tjError_('VALIDATION', 'For a LONG trade, Stop_Loss must be below Entry_Price.', 'Stop_Loss');
  }
  if (t.Direction === 'SHORT' && !(t.Stop_Loss > t.Entry_Price)) {
    throw tjError_('VALIDATION', 'For a SHORT trade, Stop_Loss must be above Entry_Price.', 'Stop_Loss');
  }
  t.Take_Profit = positive_(input.Take_Profit, 'Take_Profit', false);
  if (t.Take_Profit !== null) {
    if (t.Direction === 'LONG' && !(t.Take_Profit > t.Entry_Price)) {
      throw tjError_('VALIDATION', 'For a LONG trade, Take_Profit must be above Entry_Price.', 'Take_Profit');
    }
    if (t.Direction === 'SHORT' && !(t.Take_Profit < t.Entry_Price)) {
      throw tjError_('VALIDATION', 'For a SHORT trade, Take_Profit must be below Entry_Price.', 'Take_Profit');
    }
  }

  t.Risk_Percent = number_(input.Risk_Percent, 'Risk_Percent', false);
  if (t.Risk_Percent === null) t.Risk_Percent = cfg.DEFAULT_RISK_PERCENT;
  if (!(t.Risk_Percent > 0 && t.Risk_Percent <= 100)) {
    throw tjError_('VALIDATION', 'Risk_Percent must be more than 0 and not more than 100.', 'Risk_Percent');
  }
  t.Notes = text_(input.Notes, MAX_NOTES_LENGTH, 'Notes', true);

  if (t.Status === 'REALIZED') {
    t.Close_Date = dateTime_(input.Close_Date, 'Close_Date', true);
    if (t.Close_Date < t.Open_Date) {
      throw tjError_('VALIDATION', 'Close_Date must not be before Open_Date.', 'Close_Date');
    }
    t.Exit_Price = positive_(input.Exit_Price, 'Exit_Price', true);
    t.PnL_R = calcR_(t.Direction, t.Entry_Price, t.Stop_Loss, t.Exit_Price);
    var nominal = number_(input.PnL_Nominal, 'PnL_Nominal', false);
    t.PnL_Nominal = nominal !== null ? round_(nominal, 2) : estimateNominal_(t, cfg);
  } else {
    // An OPEN trade has no result yet. These fields stay empty.
    t.Close_Date = '';
    t.Exit_Price = null;
    t.PnL_R = null;
    t.PnL_Nominal = null;
  }

  t.Image_Drive_ID = '';
  t.Image_URL = '';
  t.Updated_At = '';
  return t;
}

function calcR_(direction, entry, stop, exit) {
  var risk = Math.abs(entry - stop);
  if (!(risk > 0)) throw tjError_('VALIDATION', 'Entry_Price and Stop_Loss must be different.', 'Stop_Loss');
  var move = direction === 'SHORT' ? entry - exit : exit - entry;
  return round_(move / risk, 2);
}

function estimateNominal_(t, cfg) {
  var balance = t.Market_Category === 'FOREX' ? cfg.ACCOUNT_BALANCE_FOREX : cfg.ACCOUNT_BALANCE_STOCK;
  return round_(t.PnL_R * balance * t.Risk_Percent / 100, 2);
}

/** Rounds half away from zero. App.html uses the same rule (TJAnalytics.round). */
function round_(value, digits) {
  var f = Math.pow(10, digits);
  var r = (value < 0 ? -1 : 1) * Math.round(Math.abs(value) * f + 1e-9) / f;
  return r === 0 ? 0 : r;
}

function toNumber_(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : NaN;
  var s = String(v).trim();
  if (s === '') return null;
  if (!NUMBER_RE.test(s)) return NaN;
  return Number(s);
}

function number_(v, field, required) {
  var n = toNumber_(v);
  if (n === null) {
    if (required) throw tjError_('VALIDATION', field + ' is required.', field);
    return null;
  }
  if (isNaN(n)) {
    throw tjError_('VALIDATION', field + ' must be a number. Use . as the decimal mark and no thousands separator.', field);
  }
  return n;
}

function positive_(v, field, required) {
  var n = number_(v, field, required);
  if (n !== null && !(n > 0)) throw tjError_('VALIDATION', field + ' must be more than 0.', field);
  return n;
}

function dateTime_(v, field, required) {
  var s = isDate_(v) ? formatDateTime_(v) : String(v === null || v === undefined ? '' : v).trim();
  if (s === '') {
    if (required) throw tjError_('VALIDATION', field + ' is required.', field);
    return '';
  }
  s = s.replace('T', ' ');
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) s = s.slice(0, 16);
  var m = DATE_TIME_RE.exec(s);
  if (!m) throw tjError_('VALIDATION', field + ' must use the format YYYY-MM-DD HH:mm.', field);
  var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
  var check = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) {
    throw tjError_('VALIDATION', field + ' is not a real date and time.', field);
  }
  return s;
}

function text_(v, max, field, multiline) {
  var s = v === null || v === undefined ? '' : String(v);
  s = multiline ? s.replace(/\r\n?/g, '\n').trim() : s.replace(/\s+/g, ' ').trim();
  if (s.length > max) throw tjError_('VALIDATION', field + ' is longer than ' + max + ' characters.', field);
  return s;
}

function upper_(v) {
  return v === null || v === undefined ? '' : String(v).trim().toUpperCase();
}


/* ============================== Sheet helpers ============================== */

function getSpreadsheetOrNull_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  return SpreadsheetApp.getActiveSpreadsheet(); // null for a standalone script
}

function getSpreadsheet_() {
  var ss = getSpreadsheetOrNull_();
  if (!ss) {
    throw tjError_('NOT_CONFIGURED', 'No spreadsheet is linked. Run setupJournal() one time from the Apps Script editor.');
  }
  return ss;
}

function getLogSheet_(ss, category) {
  if (CATEGORIES.indexOf(category) === -1) {
    throw tjError_('VALIDATION', 'Market_Category must be FOREX or STOCK.', 'Market_Category');
  }
  var name = SHEET_NAMES[category];
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw tjError_('NOT_CONFIGURED', 'Tab ' + name + ' is missing. Run setupJournal() one time.');
  assertHeaders_(sheet, sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0]);
  return sheet;
}

function ensureLogSheet_(ss, name) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  var headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
  var current = headerRange.getValues()[0];
  var empty = current.every(function (v) { return String(v).trim() === ''; });
  if (empty) {
    headerRange.setValues([HEADERS]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  } else {
    assertHeaders_(sheet, current);
  }
  // Text columns stay plain text. Then Sheets keeps "YYYY-MM-DD HH:mm" strings and IDs as written.
  var rows = Math.max(sheet.getMaxRows() - 1, 1);
  HEADERS.forEach(function (header, i) {
    if (NUMBER_FIELDS.indexOf(header) === -1) sheet.getRange(2, i + 1, rows, 1).setNumberFormat('@');
  });
  return sheet;
}

function assertHeaders_(sheet, current) {
  for (var i = 0; i < HEADERS.length; i++) {
    if (String(current[i]).trim() !== HEADERS[i]) {
      throw tjError_('BAD_SHEET', 'Tab ' + sheet.getName() + ' has "' + current[i] + '" in column ' + (i + 1) +
        ', but the app needs "' + HEADERS[i] + '". Fix the header row or run setupJournal() on an empty tab.');
    }
  }
}

function ensureConfigSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.CONFIG) || ss.insertSheet(SHEET_NAMES.CONFIG);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, 3).setValues([['Key', 'Value', 'Description']]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  var existing = readConfigRows_(sheet);
  Object.keys(CONFIG_DEFAULTS).forEach(function (key) {
    if (!existing.hasOwnProperty(key)) sheet.appendRow([key, CONFIG_DEFAULTS[key], CONFIG_NOTES[key] || '']);
  });
  return sheet;
}

function readConfigRows_(sheet) {
  var out = {};
  var last = sheet.getLastRow();
  if (last < 2) return out;
  var values = sheet.getRange(2, 1, last - 1, 2).getValues();
  for (var i = 0; i < values.length; i++) {
    var key = String(values[i][0]).trim();
    if (key && !out.hasOwnProperty(key)) out[key] = { row: i + 2, value: values[i][1] };
  }
  return out;
}

function getConfig_(ss) {
  ss = ss || getSpreadsheet_();
  var cfg = {};
  Object.keys(CONFIG_DEFAULTS).forEach(function (k) { cfg[k] = CONFIG_DEFAULTS[k]; });
  var sheet = ss.getSheetByName(SHEET_NAMES.CONFIG);
  if (!sheet) return cfg;
  var rows = readConfigRows_(sheet);
  Object.keys(rows).forEach(function (key) {
    if (!CONFIG_DEFAULTS.hasOwnProperty(key)) return;
    var raw = rows[key].value;
    if (typeof CONFIG_DEFAULTS[key] === 'number') {
      var n = toNumber_(raw);
      if (n !== null && !isNaN(n) && n > 0) cfg[key] = n;
    } else if (raw !== '' && raw !== null && raw !== undefined) {
      cfg[key] = String(raw).trim();
    }
  });
  return cfg;
}

function setConfigValue_(ss, key, value) {
  var sheet = ensureConfigSheet_(ss);
  var rows = readConfigRows_(sheet);
  if (rows[key]) sheet.getRange(rows[key].row, 2).setValue(value);
  else sheet.appendRow([key, value, CONFIG_NOTES[key] || '']);
}

function publicConfig_(cfg) {
  return {
    DEFAULT_RISK_PERCENT: cfg.DEFAULT_RISK_PERCENT,
    ACCOUNT_BALANCE_FOREX: cfg.ACCOUNT_BALANCE_FOREX,
    ACCOUNT_BALANCE_STOCK: cfg.ACCOUNT_BALANCE_STOCK,
    CURRENCY_FOREX: cfg.CURRENCY_FOREX,
    CURRENCY_STOCK: cfg.CURRENCY_STOCK
  };
}

function findTrade_(ss, tradeId, tz) {
  var id = String(tradeId === null || tradeId === undefined ? '' : tradeId).trim();
  if (!id) throw tjError_('VALIDATION', 'tradeId is required.', 'tradeId');
  for (var c = 0; c < CATEGORIES.length; c++) {
    var sheet = getLogSheet_(ss, CATEGORIES[c]);
    var last = sheet.getLastRow();
    if (last < 2) continue;
    var ids = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]).trim() === id) {
        var row = i + 2;
        var values = sheet.getRange(row, 1, 1, HEADERS.length).getValues()[0];
        var trade = fromRow_(values, tz);
        trade.Market_Category = CATEGORIES[c];
        return { sheet: sheet, row: row, category: CATEGORIES[c], trade: trade };
      }
    }
  }
  return null;
}

function allTradeIds_(ss) {
  var used = {};
  CATEGORIES.forEach(function (category) {
    var sheet = getLogSheet_(ss, category);
    var last = sheet.getLastRow();
    if (last < 2) return;
    sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) {
      var id = String(r[0]).trim();
      if (id) used[id] = true;
    });
  });
  return used;
}

/** Trade_ID = TRD-{epoch ms}. Two trades in the same millisecond get the next free number. */
function newTradeId_(ss) {
  var used = allTradeIds_(ss);
  var ms = Date.now();
  while (used['TRD-' + ms]) ms += 1;
  return 'TRD-' + ms;
}

function toRow_(t) {
  return HEADERS.map(function (h) {
    var v = t[h];
    if (NUMBER_FIELDS.indexOf(h) !== -1) return v === null || v === undefined ? '' : v;
    var s = v === null || v === undefined ? '' : String(v);
    // Sheets reads text that starts with = + - @ as a formula. The apostrophe keeps it as text.
    return /^[=+\-@]/.test(s) ? "'" + s : s;
  });
}

function fromRow_(row, tz) {
  var t = {};
  HEADERS.forEach(function (h, i) {
    var v = row[i];
    if (NUMBER_FIELDS.indexOf(h) !== -1) {
      var n = toNumber_(v);
      t[h] = n === null || isNaN(n) ? null : n;
    } else if (isDate_(v)) {
      // A tab without the plain-text format can turn date text into Date values.
      t[h] = h === 'Updated_At'
        ? Utilities.formatDate(v, tz, "yyyy-MM-dd'T'HH:mm:ssXXX")
        : Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm');
    } else {
      t[h] = v === null || v === undefined ? '' : String(v);
    }
  });
  return t;
}


/* ============================== Images (private Drive files) ============================== */

/**
 * image can be:
 *   null / undefined          keep the current image
 *   { dataUrl: 'data:...' }   upload a new file to the snapshot folder
 *   { url: 'https://...' }    use an external image link (no Drive file)
 *   { remove: true }          remove the image
 * Files stay private: this code never calls setSharing().
 */
function applyImage_(ss, trade, image, previous) {
  var prevId = previous ? String(previous.Image_Drive_ID || '') : '';
  trade.Image_Drive_ID = prevId;
  trade.Image_URL = previous ? String(previous.Image_URL || '') : '';
  var result = { uploadedId: null, replacedId: null };
  if (image === null || image === undefined) return result;
  if (typeof image !== 'object') throw tjError_('VALIDATION', 'image must be an object.', 'image');

  if (image.remove === true) {
    trade.Image_Drive_ID = '';
    trade.Image_URL = '';
    result.replacedId = prevId || null;
    return result;
  }
  if (image.dataUrl) {
    var parsed = parseImageDataUrl_(image.dataUrl);
    var folder = getSnapshotFolder_(ss);
    var name = trade.Trade_ID + '_' +
      Utilities.formatDate(now_(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss') + '.' + parsed.ext;
    var file = folder.createFile(Utilities.newBlob(parsed.bytes, parsed.mimeType, name));
    trade.Image_Drive_ID = file.getId();
    trade.Image_URL = 'https://drive.google.com/file/d/' + file.getId() + '/view';
    result.uploadedId = file.getId();
    result.replacedId = prevId || null;
    return result;
  }
  if (image.url) {
    trade.Image_Drive_ID = '';
    trade.Image_URL = externalUrl_(image.url);
    result.replacedId = prevId || null;
    return result;
  }
  throw tjError_('VALIDATION', 'image needs dataUrl, url or remove: true.', 'image');
}

function parseImageDataUrl_(dataUrl) {
  var m = /^data:(image\/[a-z0-9+.\-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl));
  if (!m) throw tjError_('VALIDATION', 'The image must be a base64 data URL (data:image/png;base64,...).', 'image');
  var mimeType = m[1].toLowerCase();
  var ext = IMAGE_TYPES[mimeType];
  if (!ext) throw tjError_('VALIDATION', 'Image type ' + mimeType + ' is not supported. Use PNG, JPEG, WebP or GIF.', 'image');
  var bytes = Utilities.base64Decode(m[2].replace(/\s/g, ''));
  if (!bytes.length) throw tjError_('VALIDATION', 'The image is empty.', 'image');
  if (bytes.length > MAX_IMAGE_BYTES) throw tjError_('VALIDATION', 'The image is larger than 5 MB. Make it smaller first.', 'image');
  if (!magicMatches_(bytes, mimeType)) throw tjError_('VALIDATION', 'The image data is not a real ' + mimeType + ' file.', 'image');
  return { mimeType: mimeType, ext: ext, bytes: bytes };
}

function magicMatches_(bytes, mimeType) {
  function b(i) { return bytes[i] & 0xff; }
  if (mimeType === 'image/png') return b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47;
  if (mimeType === 'image/jpeg') return b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff;
  if (mimeType === 'image/gif') return b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46;
  if (mimeType === 'image/webp') {
    return b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 &&
      b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50;
  }
  return false;
}

function externalUrl_(raw) {
  var s = String(raw || '').trim();
  if (s.length > 2000 || !/^https:\/\/[^\s"'<>]+$/i.test(s)) {
    throw tjError_('VALIDATION', 'The image URL must start with https:// and have no spaces.', 'image');
  }
  return s;
}

function getSnapshotFolder_(ss) {
  ss = ss || getSpreadsheet_();
  var cfg = getConfig_(ss);
  if (cfg.DRIVE_FOLDER_ID) {
    try {
      var byId = DriveApp.getFolderById(cfg.DRIVE_FOLDER_ID);
      if (!byId.isTrashed()) return byId;
    } catch (err) {
      // The folder was deleted or the ID is wrong. Find or make the folder again.
    }
  }
  var folder = null;
  var it = DriveApp.getFoldersByName(SNAPSHOT_FOLDER_NAME);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) { folder = f; break; }
  }
  if (!folder) folder = DriveApp.createFolder(SNAPSHOT_FOLDER_NAME);
  setConfigValue_(ss, 'DRIVE_FOLDER_ID', folder.getId());
  return folder;
}

function isInFolder_(file, folder) {
  var parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === folder.getId()) return true;
  }
  return false;
}

/** Moves a snapshot to the Drive trash. Files outside the snapshot folder are never touched. */
function trashSnapshot_(ss, fileId) {
  try {
    var file = DriveApp.getFileById(fileId);
    if (!isInFolder_(file, getSnapshotFolder_(ss))) {
      Logger.log('Not moved to trash: file ' + fileId + ' is not in ' + SNAPSHOT_FOLDER_NAME + '.');
      return false;
    }
    file.setTrashed(true);
    return true;
  } catch (err) {
    Logger.log('Could not move file ' + fileId + ' to trash: ' + err);
    return false;
  }
}

/** Client: google.script.run.getImageData(fileId). Returns the image as a data URL. */
function getImageData(fileId) {
  try {
    var id = String(fileId === null || fileId === undefined ? '' : fileId).trim();
    if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) throw tjError_('VALIDATION', 'The image file ID is not valid.', 'fileId');
    var ss = getSpreadsheet_();
    var file;
    try {
      file = DriveApp.getFileById(id);
    } catch (e) {
      throw tjError_('NOT_FOUND', 'The image file does not exist.', 'fileId');
    }
    if (!isInFolder_(file, getSnapshotFolder_(ss))) {
      throw tjError_('FORBIDDEN', 'The file is not in the ' + SNAPSHOT_FOLDER_NAME + ' folder.', 'fileId');
    }
    if (file.isTrashed()) throw tjError_('NOT_FOUND', 'The image is in the Drive trash.', 'fileId');
    var blob = file.getBlob();
    var mime = blob.getContentType() || 'image/png';
    return ok_({ fileId: id, mimeType: mime, dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes()) });
  } catch (err) {
    return errorResult_(err);
  }
}


/* ============================== Market data (Yahoo Finance proxy) ============================== */

/**
 * Client: google.script.run.fetchMarketOHLC('EURUSD', 'H1').
 * Returns { ok: true, data: { symbol, candles: [{ time, open, high, low, close }] } }
 * or { ok: false, error: { code, message } }. The client then shows the manual upload.
 * time = Unix seconds (UTC).
 */
function fetchMarketOHLC(ticker, timeframe) {
  try {
    var symbol = toYahooSymbol_(ticker);
    var tfKey = upper_(timeframe);
    var tf = TIMEFRAMES[tfKey];
    if (!tf) {
      throw tjError_('VALIDATION', 'Timeframe must be one of: ' + Object.keys(TIMEFRAMES).join(', ') + '.', 'Timeframe');
    }

    var cache = CacheService.getScriptCache();
    var cacheKey = 'ohlc|' + symbol + '|' + tfKey;
    var cached = cache.get(cacheKey);
    if (cached) {
      var hit = JSON.parse(cached);
      hit.cached = true;
      return ok_(hit);
    }

    var url = YAHOO_CHART_URL + encodeURIComponent(symbol) +
      '?interval=' + tf.interval + '&range=' + tf.range + '&includePrePost=false';
    var response = UrlFetchApp.fetch(url, {
      method: 'get',
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': HTTP_USER_AGENT, 'Accept': 'application/json' }
    });
    var code = response.getResponseCode();
    if (code === 429) {
      throw tjError_('RATE_LIMITED', 'Yahoo Finance limits requests now. Upload an image or paste a URL, or try again later.');
    }
    var json;
    try {
      json = JSON.parse(response.getContentText());
    } catch (e) {
      throw tjError_('UPSTREAM_ERROR', 'Yahoo Finance sent data that is not JSON (HTTP ' + code + ').');
    }
    var chart = json && json.chart;
    if (chart && chart.error) {
      throw tjError_('NO_DATA', 'Yahoo Finance: ' + (chart.error.description || chart.error.code || 'no data') + ' (' + symbol + ').');
    }
    if (code !== 200) throw tjError_('UPSTREAM_ERROR', 'Yahoo Finance request failed with HTTP ' + code + '.');

    var candles = parseYahooCandles_(json);
    if (tf.aggregateHours) candles = aggregateCandles_(candles, tf.aggregateHours * 3600);
    if (candles.length > MAX_CANDLES) candles = candles.slice(candles.length - MAX_CANDLES);
    if (!candles.length) throw tjError_('NO_DATA', 'Yahoo Finance sent no candles for ' + symbol + '.');

    var data = {
      ticker: upper_(ticker),
      symbol: symbol,
      timeframe: tfKey,
      interval: tf.aggregateHours ? tf.aggregateHours + 'h' : tf.interval,
      candles: candles,
      cached: false
    };
    try {
      cache.put(cacheKey, JSON.stringify(data), OHLC_CACHE_SECONDS);
    } catch (e) {
      // The value is too large for the cache. The data is still good.
    }
    return ok_(data);
  } catch (err) {
    if (err && err.tjError) return fail_(err.code, err.message, err.field);
    return fail_('UPSTREAM_ERROR', 'Market data request failed: ' + (err && err.message ? err.message : String(err)));
  }
}

/** EURUSD -> EURUSD=X, XAUUSD -> GC=F, BTCUSD -> BTC-USD; BBCA.JK and NVDA stay the same. */
function toYahooSymbol_(raw) {
  var t = upper_(raw).replace(/\s+/g, '');
  if (!t) throw tjError_('VALIDATION', 'Ticker is required.', 'Ticker');
  if (!/^[A-Z0-9.=^\-\/]{1,20}$/.test(t)) throw tjError_('VALIDATION', 'Ticker has characters that are not allowed.', 'Ticker');
  t = t.replace('/', '');
  if (METAL_SYMBOLS[t]) return METAL_SYMBOLS[t];
  if (/[=^]/.test(t)) return t; // already a Yahoo symbol: EURUSD=X, GC=F, ^JKSE
  var crypto = /^([A-Z]{2,5})(USD|USDT)$/.exec(t);
  if (crypto && CRYPTO_BASES.indexOf(crypto[1]) !== -1) return crypto[1] + '-USD';
  if (/^[A-Z]{6}$/.test(t) && CURRENCY_CODES.indexOf(t.slice(0, 3)) !== -1 && CURRENCY_CODES.indexOf(t.slice(3)) !== -1) {
    return t + '=X';
  }
  return t; // BBCA.JK, AAPL, NVDA, BRK-B
}

function parseYahooCandles_(json) {
  var result = json && json.chart && json.chart.result && json.chart.result[0];
  if (!result) return [];
  var times = result.timestamp || [];
  var quote = (result.indicators && result.indicators.quote && result.indicators.quote[0]) || {};
  var byTime = {};
  for (var i = 0; i < times.length; i++) {
    var o = quote.open ? quote.open[i] : null;
    var h = quote.high ? quote.high[i] : null;
    var l = quote.low ? quote.low[i] : null;
    var c = quote.close ? quote.close[i] : null;
    if (!isFiniteNumber_(o) || !isFiniteNumber_(h) || !isFiniteNumber_(l) || !isFiniteNumber_(c) || !isFiniteNumber_(times[i])) continue;
    byTime[times[i]] = {
      time: times[i],
      open: o,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      close: c
    };
  }
  return Object.keys(byTime)
    .map(Number)
    .sort(function (a, b) { return a - b; })
    .map(function (time) { return byTime[time]; });
}

function aggregateCandles_(candles, bucketSeconds) {
  var out = [];
  var current = null;
  candles.forEach(function (c) {
    var bucket = Math.floor(c.time / bucketSeconds) * bucketSeconds;
    if (!current || current.time !== bucket) {
      current = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close };
      out.push(current);
    } else {
      current.high = Math.max(current.high, c.high);
      current.low = Math.min(current.low, c.low);
      current.close = c.close;
    }
  });
  return out;
}


/* ============================== Small helpers ============================== */

function now_() {
  return new Date(Date.now());
}

function nowStamp_() {
  return Utilities.formatDate(now_(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function formatDateTime_(d) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

function isFiniteNumber_(v) {
  return typeof v === 'number' && isFinite(v);
}

function ok_(data) {
  return { ok: true, data: data };
}

function fail_(code, message, field) {
  return { ok: false, error: { code: code, message: message, field: field || null } };
}

function tjError_(code, message, field) {
  var err = new Error(message);
  err.tjError = true;
  err.code = code;
  err.field = field || null;
  return err;
}

function errorResult_(err) {
  if (err && err.tjError) return fail_(err.code, err.message, err.field);
  Logger.log('Trade Journal error: ' + (err && err.stack ? err.stack : err));
  return fail_('SERVER_ERROR', 'Server error: ' + (err && err.message ? err.message : String(err)));
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
