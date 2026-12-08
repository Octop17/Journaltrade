'use strict';
/**
 * In-memory fakes of the Apps Script services that Code.gs uses.
 * They copy the behaviour that matters for these tests, not every API detail:
 *  - Sheets reads text that starts with = (or + / - before a letter) as a formula,
 *    unless the text starts with an apostrophe.
 *  - Sheets turns date-like and number-like text into Date / Number values,
 *    unless the column has the plain-text format '@'.
 *  - Utilities.base64Decode returns signed bytes (-128..127), like Java.
 *  - DriveApp.getFileById / getFolderById throw for an unknown ID.
 *  - UrlFetchApp throws on HTTP >= 400 unless muteHttpExceptions is true.
 * No network, no Google account, no npm packages.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SRC_DIR = path.join(__dirname, '..', '..', 'src');

/* ---------- Time zones (Intl only) ---------- */

function isDateValue(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !Number.isNaN(v.getTime());
}

function tzParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const p = {};
  for (const part of fmt.formatToParts(date.getTime())) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour === 24 ? 0 : p.hour, minute: p.minute, second: p.second };
}

function tzOffsetMinutes(date, timeZone) {
  const p = tzParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const wholeSeconds = date.getTime() - date.getUTCMilliseconds();
  return Math.round((asUtc - wholeSeconds) / 60000);
}

/** Wall-clock time in a zone -> Date. */
function zonedToDate(y, mo, d, h, mi, s, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s || 0);
  const offset = tzOffsetMinutes(new Date(guess), timeZone);
  let result = guess - offset * 60000;
  const offset2 = tzOffsetMinutes(new Date(result), timeZone);
  if (offset2 !== offset) result = guess - offset2 * 60000;
  return new Date(result);
}

function pad(n, width = 2) { return String(n).padStart(width, '0'); }

/** Subset of Java SimpleDateFormat: yyyy yy MM dd HH mm ss SSS XXX Z and 'quoted text'. */
function formatDate(date, timeZone, pattern) {
  if (!isDateValue(date)) throw new Error('Utilities.formatDate needs a valid Date.');
  const p = tzParts(date, timeZone);
  const off = tzOffsetMinutes(date, timeZone);
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  const tokens = {
    yyyy: String(p.year), yy: String(p.year).slice(-2), MM: pad(p.month), dd: pad(p.day),
    HH: pad(p.hour), mm: pad(p.minute), ss: pad(p.second), SSS: pad(date.getUTCMilliseconds(), 3),
    XXX: off === 0 ? 'Z' : sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60),
    Z: sign + pad(Math.floor(abs / 60)) + pad(abs % 60)
  };
  const order = ['yyyy', 'SSS', 'XXX', 'yy', 'MM', 'dd', 'HH', 'mm', 'ss', 'Z'];
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === "'") {
      const j = pattern.indexOf("'", i + 1);
      out += pattern.slice(i + 1, j === -1 ? undefined : j);
      i = j === -1 ? pattern.length : j + 1;
      continue;
    }
    const tok = order.find((t) => pattern.startsWith(t, i));
    if (tok) { out += tokens[tok]; i += tok.length; } else { out += pattern[i]; i += 1; }
  }
  return out;
}

/* ---------- Spreadsheet ---------- */

const DATE_TEXT_RE = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const NUMBER_TEXT_RE = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;

class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet; this.row = row; this.col = col; this.numRows = numRows; this.numCols = numCols;
  }
  getRow() { return this.row; }
  getColumn() { return this.col; }
  getNumRows() { return this.numRows; }
  getNumColumns() { return this.numCols; }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) line.push(this.sheet._read(this.row + r, this.col + c));
      out.push(line);
    }
    return out;
  }
  getValue() { return this.sheet._read(this.row, this.col); }
  setValues(values) {
    if (!Array.isArray(values) || values.length !== this.numRows) {
      throw new Error('The number of rows in the data does not match the number of rows in the range. The data has ' +
        (Array.isArray(values) ? values.length : 0) + ' but the range has ' + this.numRows + '.');
    }
    values.forEach((line) => {
      if (!Array.isArray(line) || line.length !== this.numCols) {
        throw new Error('The number of columns in the data does not match the number of columns in the range. The data has ' +
          (Array.isArray(line) ? line.length : 0) + ' but the range has ' + this.numCols + '.');
      }
    });
    values.forEach((line, r) => line.forEach((v, c) => this.sheet._write(this.row + r, this.col + c, v)));
    return this;
  }
  setValue(v) { this.sheet._write(this.row, this.col, v); return this; }
  setNumberFormat(fmt) {
    for (let c = 0; c < this.numCols; c++) this.sheet._formats[this.col + c] = fmt;
    return this;
  }
  setFontWeight() { return this; }
  setBackground() { return this; }
}

class MockSheet {
  constructor(spreadsheet, name) {
    this._ss = spreadsheet;
    this._name = name;
    this._rows = [];
    this._formats = {};
    this._frozenRows = 0;
    this._maxRows = 1000;
  }
  getName() { return this._name; }
  setName(name) { this._name = name; return this; }
  getParent() { return this._ss; }
  getLastRow() {
    for (let i = this._rows.length - 1; i >= 0; i--) {
      const row = this._rows[i];
      if (row && row.some((v) => v !== '' && v !== null && v !== undefined)) return i + 1;
    }
    return 0;
  }
  getLastColumn() {
    let max = 0;
    this._rows.forEach((row) => {
      for (let c = row.length - 1; c >= 0; c--) {
        if (row[c] !== '' && row[c] !== null && row[c] !== undefined) { max = Math.max(max, c + 1); break; }
      }
    });
    return max;
  }
  getMaxRows() { return Math.max(this._maxRows, this._rows.length); }
  getMaxColumns() { return 26; }
  getRange(row, col, numRows = 1, numCols = 1) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 1 || col < 1 || numRows < 1 || numCols < 1) {
      throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
    }
    return new MockRange(this, row, col, numRows, numCols);
  }
  appendRow(values) {
    const r = this.getLastRow() + 1;
    values.forEach((v, i) => this._write(r, i + 1, v));
    return this;
  }
  deleteRow(row) {
    if (!Number.isInteger(row) || row < 1 || row > this.getMaxRows()) throw new Error('Those rows are out of bounds.');
    this._rows.splice(row - 1, 1);
    return this;
  }
  setFrozenRows(n) { this._frozenRows = n; return this; }
  getFrozenRows() { return this._frozenRows; }
  clear() { this._rows = []; return this; }

  /* test helpers */
  dataRowCount() { return Math.max(this.getLastRow() - 1, 0); }
  numberFormatOf(col) { return this._formats[col]; }
  putRaw(row, col, value) {
    while (this._rows.length < row) this._rows.push([]);
    const line = this._rows[row - 1];
    while (line.length < col) line.push('');
    line[col - 1] = value;
  }

  _read(r, c) {
    const row = this._rows[r - 1];
    const v = row ? row[c - 1] : undefined;
    if (v === undefined || v === null) return '';
    if (typeof v === 'object' && v.__formula) return '#FORMULA ' + v.__formula;
    if (isDateValue(v)) return new Date(v.getTime());
    return v;
  }
  _write(r, c, value) {
    while (this._rows.length < r) this._rows.push([]);
    const row = this._rows[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = this._convert(value, c);
  }
  _convert(value, c) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (isDateValue(value)) return new Date(value.getTime());
    const s = String(value);
    if (s.startsWith("'")) return s.slice(1);                         // apostrophe forces text
    if (/^=/.test(s) || /^[+-][^\d.]/.test(s)) return { __formula: s }; // Sheets reads this as a formula
    if (this._formats[c] === '@') return s;                            // plain-text column keeps the text
    const m = DATE_TEXT_RE.exec(s);
    if (m) {
      return zonedToDate(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0),
        Number(m[6] || 0), this._ss._env.timezone);
    }
    if (NUMBER_TEXT_RE.test(s)) return Number(s);
    return s;
  }
}

class MockSpreadsheet {
  constructor(env, id, name) {
    this._env = env;
    this._id = id;
    this._name = name;
    this._sheets = [];
  }
  getId() { return this._id; }
  getName() { return this._name; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this._id + '/edit'; }
  getSheetByName(name) { return this._sheets.find((s) => s.getName() === name) || null; }
  getSheets() { return this._sheets.slice(); }
  insertSheet(name) {
    if (this.getSheetByName(name)) throw new Error('A sheet with the name "' + name + '" already exists. Please enter another name.');
    const sheet = new MockSheet(this, name);
    this._sheets.push(sheet);
    return sheet;
  }
  deleteSheet(sheet) { this._sheets = this._sheets.filter((s) => s !== sheet); }
}

/* ---------- Drive ---------- */

function toSignedBytes(bytes) {
  return Array.from(bytes || [], (b) => (b > 127 ? b - 256 : b));
}

class MockBlob {
  constructor(bytes, contentType, name) {
    this._bytes = toSignedBytes(bytes);
    this._type = contentType || null;
    this._name = name || null;
  }
  getBytes() { return this._bytes.slice(); }
  getContentType() { return this._type; }
  setContentType(t) { this._type = t; return this; }
  getName() { return this._name; }
  setName(n) { this._name = n; return this; }
  getDataAsString() { return Buffer.from(this._bytes.map((b) => b & 0xff)).toString('utf8'); }
  copyBlob() { return new MockBlob(this._bytes, this._type, this._name); }
}

function iterator(items) {
  let i = 0;
  return {
    hasNext: () => i < items.length,
    next: () => {
      if (i >= items.length) throw new Error('No more items.');
      return items[i++];
    }
  };
}

class MockFolder {
  constructor(drive, id, name, parent) {
    this._drive = drive; this._id = id; this._name = name; this._parent = parent; this._trashed = false;
  }
  getId() { return this._id; }
  getName() { return this._name; }
  isTrashed() { return this._trashed; }
  setTrashed(v) { this._trashed = !!v; return this; }
  createFile(blob) { return this._drive._createFile(this, blob); }
  getFiles() { return iterator(this._drive.allFiles().filter((f) => f._parent === this && !f._trashed)); }
  getParents() { return iterator(this._parent ? [this._parent] : []); }
  setSharing(access, permission) { this._drive.sharingCalls.push({ id: this._id, access, permission }); return this; }
  getUrl() { return 'https://drive.google.com/drive/folders/' + this._id; }
}

class MockFile {
  constructor(drive, id, parent, blob) {
    this._drive = drive; this._id = id; this._parent = parent;
    this._blob = blob.copyBlob();
    this._name = blob.getName() || 'Untitled';
    this._trashed = false;
  }
  getId() { return this._id; }
  getName() { return this._name; }
  getMimeType() { return this._blob.getContentType(); }
  getSize() { return this._blob.getBytes().length; }
  getBlob() { return this._blob.copyBlob(); }
  isTrashed() { return this._trashed; }
  setTrashed(v) { this._trashed = !!v; return this; }
  getParents() { return iterator(this._parent ? [this._parent] : []); }
  setSharing(access, permission) { this._drive.sharingCalls.push({ id: this._id, access, permission }); return this; }
  getUrl() { return 'https://drive.google.com/file/d/' + this._id + '/view'; }
}

class MockDrive {
  constructor() {
    this.files = new Map();
    this.folders = new Map();
    this.sharingCalls = [];
    this._n = 0;
    this.root = new MockFolder(this, this._newId('root'), 'My Drive', null);
    this.folders.set(this.root.getId(), this.root);
  }
  _newId(kind) {
    this._n += 1;
    return '1' + kind.slice(0, 2).toUpperCase() + 'mock' + String(this._n).padStart(8, '0') + 'xYz_-';
  }
  _createFile(folder, blob) {
    if (!blob || typeof blob.copyBlob !== 'function') throw new Error('createFile needs a Blob.');
    const file = new MockFile(this, this._newId('file'), folder, blob);
    this.files.set(file.getId(), file);
    return file;
  }
  createFolderIn(parent, name) {
    const folder = new MockFolder(this, this._newId('folder'), name, parent);
    this.folders.set(folder.getId(), folder);
    return folder;
  }
  allFiles() { return [...this.files.values()]; }
  liveFilesIn(folder) { return this.allFiles().filter((f) => f._parent === folder && !f._trashed); }
  service() {
    const drive = this;
    const notFound = () => new Error('No item with the given ID could be found. Possibly because you have not edited this item or you do not have permission to access it.');
    return {
      getFileById(id) { const f = drive.files.get(String(id)); if (!f) throw notFound(); return f; },
      getFolderById(id) { const f = drive.folders.get(String(id)); if (!f) throw notFound(); return f; },
      getFoldersByName(name) { return iterator([...drive.folders.values()].filter((f) => f.getName() === name)); },
      createFolder(name) { return drive.createFolderIn(drive.root, name); },
      getRootFolder() { return drive.root; },
      Access: { ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', PRIVATE: 'PRIVATE' },
      Permission: { VIEW: 'VIEW', EDIT: 'EDIT' }
    };
  }
}

/* ---------- HTML output ---------- */

class MockHtmlOutput {
  constructor(content) {
    this._content = content;
    this.title = '';
    this.metaTags = [];
    this.xFrameMode = null;
  }
  getContent() { return this._content; }
  setTitle(t) { this.title = t; return this; }
  getTitle() { return this.title; }
  addMetaTag(name, content) { this.metaTags.push({ name, content }); return this; }
  setXFrameOptionsMode(mode) { this.xFrameMode = mode; return this; }
  setSandboxMode() { return this; }
  setFaviconUrl() { return this; }
}

function readSrc(file) {
  return fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
}

/* ---------- Environment ---------- */

/**
 * options:
 *   timezone    script time zone (default Asia/Makassar)
 *   now         start time in epoch ms (default 2026-12-07 09:00 WITA)
 *   autoTickMs  ms added to the clock after each Date.now() call (default 0 = fixed clock)
 */
function createGasEnvironment(options = {}) {
  const env = {
    timezone: options.timezone || 'Asia/Makassar',
    now: options.now !== undefined ? options.now : Date.UTC(2026, 11, 7, 1, 0, 0),
    autoTickMs: options.autoTickMs || 0,
    logs: [],
    fetchCalls: [],
    fetchHandler: null,
    lockBusy: false,
    lockHeld: false,
    lockReleases: 0,
    properties: {},
    cache: new Map(),
    spreadsheets: new Map(),
    activeSpreadsheetId: null,
    drive: new MockDrive(),
    evalInScript: null,
    ssCounter: 0
  };
  env.tick = () => { const t = env.now; env.now += env.autoTickMs; return t; };
  env.advance = (ms) => { env.now += ms; };
  env.createSpreadsheet = (name = 'Trading Journal', opts = {}) => {
    env.ssCounter += 1;
    const ss = new MockSpreadsheet(env, 'ssMock' + String(env.ssCounter).padStart(6, '0'), name);
    ss.insertSheet('Sheet1');
    env.spreadsheets.set(ss.getId(), ss);
    if (opts.active) env.activeSpreadsheetId = ss.getId();
    return ss;
  };

  const globals = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => (env.activeSpreadsheetId ? env.spreadsheets.get(env.activeSpreadsheetId) : null),
      openById: (id) => {
        const ss = env.spreadsheets.get(String(id));
        if (!ss) throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
        return ss;
      },
      create: (name) => env.createSpreadsheet(name, { active: false })
    },

    DriveApp: env.drive.service(),

    Utilities: {
      base64Decode(text) {
        if (typeof text !== 'string' || /[^A-Za-z0-9+/=]/.test(text)) throw new Error('Could not decode string.');
        return toSignedBytes(Buffer.from(text, 'base64'));
      },
      base64Encode(data) {
        if (typeof data === 'string') return Buffer.from(data, 'utf8').toString('base64');
        return Buffer.from(Array.from(data, (b) => b & 0xff)).toString('base64');
      },
      newBlob(data, contentType, name) {
        const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        return new MockBlob(bytes, contentType, name);
      },
      formatDate(date, timeZone, pattern) { return formatDate(date, timeZone, pattern); },
      getUuid() { return crypto.randomUUID(); },
      sleep() {}
    },

    UrlFetchApp: {
      fetch(url, params) {
        const call = { url: String(url), params: params ? JSON.parse(JSON.stringify(params)) : {} };
        env.fetchCalls.push(call);
        if (!env.fetchHandler) throw new Error('The test set no env.fetchHandler for ' + url);
        const res = env.fetchHandler(call.url, call.params);
        if (res instanceof Error) throw res;
        const code = res && res.code !== undefined ? res.code : 200;
        if (code >= 400 && !(params && params.muteHttpExceptions)) {
          throw new Error('Request failed for ' + url + ' returned code ' + code);
        }
        const body = res && res.body !== undefined ? (typeof res.body === 'string' ? res.body : JSON.stringify(res.body)) : '';
        return {
          getResponseCode: () => code,
          getContentText: () => body,
          getHeaders: () => (res && res.headers) || {}
        };
      }
    },

    CacheService: {
      getScriptCache() {
        return {
          get: (key) => (env.cache.has(key) ? env.cache.get(key) : null),
          put: (key, value) => {
            const s = String(value);
            if (s.length > 100 * 1024) throw new Error('Argument too large: value');
            env.cache.set(key, s);
          },
          remove: (key) => { env.cache.delete(key); }
        };
      }
    },

    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (key) => (Object.prototype.hasOwnProperty.call(env.properties, key) ? env.properties[key] : null),
          setProperty(key, value) { env.properties[key] = String(value); return this; },
          deleteProperty(key) { delete env.properties[key]; return this; },
          getProperties: () => ({ ...env.properties })
        };
      }
    },

    LockService: {
      getScriptLock() {
        return {
          tryLock: () => {
            if (env.lockBusy) return false;
            env.lockHeld = true;
            return true;
          },
          waitLock: () => {
            if (env.lockBusy) throw new Error('Lock timeout: another process was holding the lock for too long.');
            env.lockHeld = true;
          },
          releaseLock: () => { env.lockHeld = false; env.lockReleases += 1; },
          hasLock: () => env.lockHeld
        };
      }
    },

    Session: {
      getScriptTimeZone: () => env.timezone,
      getActiveUser: () => ({ getEmail: () => 'me@example.com' })
    },

    Logger: {
      log: (...args) => { env.logs.push(args.map(String).join(' ')); }
    },

    HtmlService: {
      createTemplateFromFile(name) {
        const content = readSrc(name + '.html');
        return {
          evaluate() {
            const html = content.replace(/<\?!=([\s\S]*?)\?>/g, (m, expr) => String(env.evalInScript(expr.trim().replace(/;$/, ''))));
            return new MockHtmlOutput(html);
          }
        };
      },
      createHtmlOutputFromFile(name) { return new MockHtmlOutput(readSrc(name + '.html')); },
      createHtmlOutput(html) { return new MockHtmlOutput(String(html || '')); },
      XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' },
      SandboxMode: { IFRAME: 'IFRAME' }
    },

    ContentService: {
      createTextOutput(text) {
        return {
          _content: String(text === undefined ? '' : text),
          _mime: 'text/plain',
          getContent() { return this._content; },
          setMimeType(m) { this._mime = m; return this; },
          getMimeType() { return this._mime; }
        };
      },
      MimeType: { JSON: 'application/json', TEXT: 'text/plain' }
    }
  };

  return { env, globals };
}

module.exports = { createGasEnvironment, formatDate, zonedToDate, isDateValue, SRC_DIR };
