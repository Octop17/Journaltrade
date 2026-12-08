'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, plain } = require('./helpers/harness');

/** A Yahoo Finance v8 chart answer. */
function yahooBody(symbol, candles, extra = {}) {
  return {
    chart: {
      result: [{
        meta: { symbol, currency: 'USD', exchangeTimezoneName: 'UTC' },
        timestamp: candles.map((c) => c[0]),
        indicators: {
          quote: [{
            open: candles.map((c) => c[1]),
            high: candles.map((c) => c[2]),
            low: candles.map((c) => c[3]),
            close: candles.map((c) => c[4]),
            volume: candles.map(() => 0)
          }]
        },
        ...extra
      }],
      error: null
    }
  };
}

const T0 = Date.UTC(2026, 10, 20, 0, 0, 0) / 1000; // 2026-11-20 00:00 UTC, in seconds

function hourly(count, startPrice = 1.15) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = startPrice + i * 0.0001;
    out.push([T0 + i * 3600, o, o + 0.0005, o - 0.0004, o + 0.0002]);
  }
  return out;
}

test('ticker to Yahoo symbol', () => {
  const h = createHarness();
  const cases = {
    EURUSD: 'EURUSD=X', eurusd: 'EURUSD=X', 'EUR/USD': 'EURUSD=X', ' gbpjpy ': 'GBPJPY=X', USDIDR: 'USDIDR=X',
    XAUUSD: 'GC=F', XAGUSD: 'SI=F', BTCUSD: 'BTC-USD', ETHUSDT: 'ETH-USD',
    'BBCA.JK': 'BBCA.JK', NVDA: 'NVDA', AAPL: 'AAPL', 'BRK-B': 'BRK-B', '^JKSE': '^JKSE', 'GC=F': 'GC=F', 'EURUSD=X': 'EURUSD=X',
    GOOGLE: 'GOOGLE' // 6 letters, but not two currency codes
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(h.gas.toYahooSymbol_(input), expected, input);
  }
});

test('EURUSD H1 asks Yahoo for EURUSD=X, 60m, 1mo, with a browser User-Agent', () => {
  const h = createHarness();
  h.env.fetchHandler = () => ({ code: 200, body: yahooBody('EURUSD=X', hourly(3)) });
  const res = plain(h.gas.fetchMarketOHLC('EURUSD', 'H1'));
  assert.equal(res.ok, true, JSON.stringify(res.error));
  assert.equal(h.env.fetchCalls.length, 1);
  const call = h.env.fetchCalls[0];
  assert.equal(call.url, 'https://query1.finance.yahoo.com/v8/finance/chart/EURUSD%3DX?interval=60m&range=1mo&includePrePost=false');
  assert.equal(call.params.muteHttpExceptions, true);
  assert.match(call.params.headers['User-Agent'], /^Mozilla\/5\.0/);
  assert.equal(res.data.symbol, 'EURUSD=X');
  assert.equal(res.data.ticker, 'EURUSD');
  assert.equal(res.data.timeframe, 'H1');
  assert.equal(res.data.candles.length, 3);
  assert.deepEqual(Object.keys(res.data.candles[0]).sort(), ['close', 'high', 'low', 'open', 'time']);
});

test('each timeframe uses the right Yahoo interval and range', () => {
  const expected = {
    M1: '1m&range=1d', M5: '5m&range=5d', M15: '15m&range=5d', M30: '30m&range=1mo',
    H1: '60m&range=1mo', H4: '60m&range=3mo', D1: '1d&range=1y', W1: '1wk&range=5y', MN: '1mo&range=max'
  };
  for (const [tf, part] of Object.entries(expected)) {
    const h = createHarness();
    h.env.fetchHandler = () => ({ code: 200, body: yahooBody('NVDA', hourly(2, 180)) });
    const res = plain(h.gas.fetchMarketOHLC('NVDA', tf.toLowerCase()));
    assert.equal(res.ok, true, tf);
    assert.ok(h.env.fetchCalls[0].url.endsWith('?interval=' + part + '&includePrePost=false'), tf + ' -> ' + h.env.fetchCalls[0].url);
  }
});

test('candles with null values are skipped; duplicates and order are fixed; high/low cover open and close', () => {
  const h = createHarness();
  const rows = [
    [T0 + 7200, 1.1520, 1.1530, 1.1510, 1.1525],
    [T0, 1.1500, 1.1505, 1.1495, 1.1502],
    [T0 + 3600, null, 1.1515, 1.1500, 1.1510],     // null open: skipped
    [T0 + 7200, 1.1521, 1.1531, 1.1511, 1.1526],   // same time again: the last one stays
    [T0 + 10800, 1.1530, 1.1529, 1.1531, 1.1540]   // high < close and low > open: fixed
  ];
  h.env.fetchHandler = () => ({ code: 200, body: yahooBody('EURUSD=X', rows) });
  const candles = plain(h.gas.fetchMarketOHLC('EURUSD', 'H1')).data.candles;
  assert.deepEqual(candles.map((c) => c.time), [T0, T0 + 7200, T0 + 10800]);
  assert.equal(candles[1].open, 1.1521);
  assert.equal(candles[2].high, 1.154);
  assert.equal(candles[2].low, 1.153);
});

test('H4 joins 60-minute candles into 4-hour candles', () => {
  const h = createHarness();
  h.env.fetchHandler = () => ({ code: 200, body: yahooBody('EURUSD=X', hourly(8)) });
  const res = plain(h.gas.fetchMarketOHLC('EURUSD', 'H4'));
  assert.equal(res.data.interval, '4h');
  assert.equal(res.data.candles.length, 2);
  const [first] = res.data.candles;
  const src = hourly(8);
  assert.equal(first.time, T0);
  assert.equal(first.open, src[0][1]);
  assert.equal(first.close, src[3][4]);
  assert.equal(first.high, Math.max(...src.slice(0, 4).map((c) => c[2])));
  assert.equal(first.low, Math.min(...src.slice(0, 4).map((c) => c[3])));
  assert.equal(res.data.candles[1].time, T0 + 4 * 3600);
});

test('only the latest 500 candles are sent to the browser', () => {
  const h = createHarness();
  h.env.fetchHandler = () => ({ code: 200, body: yahooBody('EURUSD=X', hourly(600)) });
  const candles = plain(h.gas.fetchMarketOHLC('EURUSD', 'H1')).data.candles;
  assert.equal(candles.length, 500);
  assert.equal(candles[499].time, T0 + 599 * 3600);
});

test('a second request within 5 minutes comes from the cache, not from Yahoo', () => {
  const h = createHarness();
  h.env.fetchHandler = () => ({ code: 200, body: yahooBody('EURUSD=X', hourly(5)) });
  const first = plain(h.gas.fetchMarketOHLC('EURUSD', 'H1'));
  const second = plain(h.gas.fetchMarketOHLC('eurusd', 'h1'));
  assert.equal(first.data.cached, false);
  assert.equal(second.data.cached, true);
  assert.equal(h.env.fetchCalls.length, 1);
  assert.deepEqual(second.data.candles, first.data.candles);
});

test('Yahoo errors become ok:false with a code, so the browser can show the manual upload', () => {
  const cases = [
    ['HTTP 429', () => ({ code: 429, body: 'Too Many Requests' }), 'RATE_LIMITED'],
    ['unknown symbol', () => ({ code: 404, body: { chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } } }), 'NO_DATA'],
    ['server error page', () => ({ code: 500, body: '<html>oops</html>' }), 'UPSTREAM_ERROR'],
    ['HTTP 503 with JSON', () => ({ code: 503, body: { chart: { result: [] } } }), 'UPSTREAM_ERROR'],
    ['no candles', () => ({ code: 200, body: yahooBody('CUAN.JK', []) }), 'NO_DATA'],
    ['all values null', () => ({ code: 200, body: yahooBody('CUAN.JK', [[T0, null, null, null, null]]) }), 'NO_DATA'],
    ['network failure', () => new Error('Address unavailable: https://query1.finance.yahoo.com'), 'UPSTREAM_ERROR']
  ];
  for (const [name, handler, code] of cases) {
    const h = createHarness();
    h.env.fetchHandler = handler;
    const res = plain(h.gas.fetchMarketOHLC('CUAN.JK', 'D1'));
    assert.equal(res.ok, false, name);
    assert.equal(res.error.code, code, name + ': ' + res.error.message);
    assert.equal(h.env.cache.size, 0, name + ': errors are not cached');
  }
});

test('the NO_DATA message keeps the Yahoo description', () => {
  const h = createHarness();
  h.env.fetchHandler = () => ({ code: 404, body: { chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } } });
  const res = plain(h.gas.fetchMarketOHLC('ZZZZ', 'D1'));
  assert.match(res.error.message, /No data found, symbol may be delisted \(ZZZZ\)/);
});

test('bad input is refused before any request', () => {
  const h = createHarness();
  h.env.fetchHandler = () => { throw new Error('must not be called'); };
  assert.equal(plain(h.gas.fetchMarketOHLC('', 'H1')).error.code, 'VALIDATION');
  assert.equal(plain(h.gas.fetchMarketOHLC('EUR USD!', 'H1')).error.code, 'VALIDATION');
  const tf = plain(h.gas.fetchMarketOHLC('EURUSD', 'H2'));
  assert.equal(tf.error.code, 'VALIDATION');
  assert.equal(tf.error.field, 'Timeframe');
  assert.equal(h.env.fetchCalls.length, 0);
});

test('the OHLC action of the API gives the same answer', () => {
  const h = createHarness();
  h.env.fetchHandler = () => ({ code: 200, body: yahooBody('GC=F', hourly(4, 4100)) });
  const res = h.api({ action: 'OHLC', ticker: 'XAUUSD', timeframe: 'H1' });
  assert.equal(res.ok, true);
  assert.equal(res.data.symbol, 'GC=F');
  assert.match(h.env.fetchCalls[0].url, /chart\/GC%3DF\?/);
});
