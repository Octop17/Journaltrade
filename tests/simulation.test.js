'use strict';
/**
 * End-to-end simulation through doPost (JSON in, JSON out), the way an outside tool would call the web app:
 *   1. seed all mockup trades (with two misinputs and five images)
 *   2. read back and check every stored value
 *   3. check the dashboard numbers before and after the misinput corrections
 *   4. replace an image, test the market-data fallback, delete a trade
 *   5. check that Sheets and Drive agree at the end
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, loadAnalytics, plain } = require('./helpers/harness');
const { buildFixtures, toCreatePayload, EXPECTED, PNG_1X1, JPEG_TINY } = require('./fixtures/mockup-trades');

const A = loadAnalytics();
const NOV20_ID = 'TRD-1795137300000';

describe('simulation: one month of journaling through the JSON API', () => {
  const h = createHarness({ autoTickMs: 250 });
  const fixtures = buildFixtures();
  const ids = new Map();       // fixture Trade_ID -> server Trade_ID
  const withImage = new Set();
  let nov20ServerId = null;
  let icbpServerId = null;

  const post = (payload) => {
    const res = h.post(payload);
    assert.equal(res.mimeType, 'application/json');
    return res.body;
  };
  const read = () => {
    const res = post({ action: 'READ' });
    assert.equal(res.ok, true, JSON.stringify(res.error));
    return res.data;
  };
  const kpis = (data, category) => plain(A.computeKpis(A.realizedInMonth(data.trades[category], 2026, 11)));

  it('seeds 51 trades: 36 Forex and 15 Stock, with two misinputs and five images', () => {
    const imageTargets = new Set(['2026-11-03 13:25', '2026-11-09 16:45', '2026-11-23 15:30', '2026-11-30 14:55', '2026-11-20 14:40']);
    for (const category of ['FOREX', 'STOCK']) {
      for (const t of fixtures[category]) {
        const trade = toCreatePayload(t);
        if (t.Trade_ID === NOV20_ID) trade.Exit_Price = 1.1535;              // misinput 1: exit price typo
        if (t.Ticker === 'ICBP.JK') trade.Market_Category = 'FOREX';        // misinput 2: wrong category
        const image = category === 'FOREX' && imageTargets.has(t.Close_Date) ? { dataUrl: PNG_1X1 } : null;
        const res = post({ action: 'CREATE', trade, image });
        assert.equal(res.ok, true, t.Ticker + ' ' + t.Close_Date + ': ' + JSON.stringify(res.error));
        ids.set(t.Trade_ID, res.data.trade.Trade_ID);
        if (image) withImage.add(res.data.trade.Trade_ID);
        if (t.Trade_ID === NOV20_ID) nov20ServerId = res.data.trade.Trade_ID;
        if (t.Ticker === 'ICBP.JK') icbpServerId = res.data.trade.Trade_ID;
      }
    }
    assert.equal(h.sheet('Logs_Forex').dataRowCount(), 37, '36 Forex + ICBP.JK by mistake');
    assert.equal(h.sheet('Logs_Stock').dataRowCount(), 14);
    assert.equal(new Set(ids.values()).size, 51, 'all server IDs are unique');
    assert.equal(withImage.size, 5);
  });

  it('reads back every trade with the values that the server calculated', () => {
    const data = read();
    const byId = new Map([...data.trades.FOREX, ...data.trades.STOCK].map((t) => [t.Trade_ID, t]));
    for (const category of ['FOREX', 'STOCK']) {
      for (const t of fixtures[category]) {
        const back = byId.get(ids.get(t.Trade_ID));
        assert.ok(back, t.Ticker + ' ' + t.Close_Date + ' is in READ');
        if (t.Trade_ID === NOV20_ID || t.Ticker === 'ICBP.JK') continue; // checked after the corrections
        for (const field of ['Ticker', 'Direction', 'Timeframe', 'Setup_Tag', 'Status', 'Open_Date', 'Close_Date',
          'Entry_Price', 'Stop_Loss', 'Take_Profit', 'Exit_Price', 'Risk_Percent', 'PnL_R', 'PnL_Nominal']) {
          assert.equal(back[field], t[field], t.Ticker + ' ' + t.Close_Date + ' ' + field);
        }
        assert.equal(back.Market_Category, category);
      }
    }
  });

  it('shows the misinputs in the numbers before the corrections', () => {
    const data = read();
    const fx = kpis(data, 'FOREX');
    assert.equal(fx.count, 34, '33 + ICBP.JK in the wrong tab');
    assert.equal(fx.netR, 14.4, '16.0R - 1.2R (exit typo) - 0.4R (ICBP.JK)');
    assert.equal(fx.net, 1440, '$1,600 - $120 - $40');
    const st = kpis(data, 'STOCK');
    assert.equal(st.count, 12);
    assert.equal(st.net, 5200000, 'Rp 5.000.000 without the ICBP.JK loss of Rp 200.000');
  });

  it('corrects the exit-price typo with UPDATE', () => {
    const res = post({ action: 'UPDATE', tradeId: nov20ServerId, trade: { Exit_Price: 1.1553 } });
    assert.equal(res.ok, true, JSON.stringify(res.error));
    assert.equal(res.data.trade.PnL_R, 2.2);
    assert.equal(res.data.trade.PnL_Nominal, 220);
    assert.equal(res.data.trade.Image_Drive_ID !== '', true, 'the image stays');
  });

  it('corrects the wrong category with UPDATE (the row moves to Logs_Stock)', () => {
    const res = post({ action: 'UPDATE', tradeId: icbpServerId, trade: { Market_Category: 'STOCK' } });
    assert.equal(res.ok, true, JSON.stringify(res.error));
    assert.equal(res.data.moved, true);
    assert.equal(res.data.trade.PnL_Nominal, -200000);
    assert.equal(h.sheet('Logs_Forex').dataRowCount(), 36);
    assert.equal(h.sheet('Logs_Stock').dataRowCount(), 15);
  });

  it('now gives exactly the dashboard numbers of the mockup', () => {
    const data = read();
    for (const category of ['FOREX', 'STOCK']) {
      const e = EXPECTED[category];
      const ccy = category === 'FOREX' ? 'USD' : 'IDR';
      const k = kpis(data, category);
      assert.equal(k.count, e.realized, category + ' count');
      assert.equal(A.formatMoney(k.net, ccy), e.netText, category + ' net');
      assert.equal(A.formatPercent(k.winRate), e.winRateText, category + ' win rate');
      assert.equal(A.formatPF(k.profitFactor), e.pfText, category + ' profit factor');
      assert.equal(A.formatR(k.expectancy, 2), e.expectancyText, category + ' expectancy');
      assert.equal(k.bestDay.date, e.bestDay.date, category + ' best day');
      assert.equal(A.openOnly(data.trades[category]).length, e.open, category + ' open positions');
    }
    const cells = plain(A.buildMonthGrid(data.trades.FOREX, 2026, 11));
    const nov30 = cells.find((c) => c.key === '2026-11-30');
    assert.deepEqual([nov30.count, nov30.pnl, nov30.tone, nov30.level], [3, 260, 'profit', 2]);
    const nov13 = cells.find((c) => c.key === '2026-11-13');
    assert.equal(nov13.tone, 'flat');
  });

  it('replaces the snapshot of the corrected trade: new JPEG saved, old PNG in the trash', () => {
    const before = read().trades.FOREX.find((t) => t.Trade_ID === nov20ServerId);
    const oldId = before.Image_Drive_ID;
    const res = post({ action: 'UPDATE', tradeId: nov20ServerId, trade: {}, image: { dataUrl: JPEG_TINY } });
    assert.equal(res.ok, true, JSON.stringify(res.error));
    assert.equal(res.data.trashedImageId, oldId);
    const img = post({ action: 'IMAGE', fileId: res.data.trade.Image_Drive_ID });
    assert.equal(img.ok, true);
    assert.equal(img.data.mimeType, 'image/jpeg');
    assert.equal(post({ action: 'IMAGE', fileId: oldId }).error.code, 'NOT_FOUND');
  });

  it('market data: a rate limit gives RATE_LIMITED (manual upload); the next good answer is cached', () => {
    let calls = 0;
    h.env.fetchHandler = () => {
      calls += 1;
      if (calls === 1) return { code: 429, body: 'Too Many Requests' };
      const t0 = Date.UTC(2026, 10, 20, 0, 0, 0) / 1000;
      const times = [t0, t0 + 3600, t0 + 7200];
      return {
        code: 200,
        body: {
          chart: {
            result: [{ timestamp: times, indicators: { quote: [{ open: [1.15, 1.151, 1.152], high: [1.151, 1.152, 1.153], low: [1.149, 1.15, 1.151], close: [1.151, 1.152, 1.1525] }] } }],
            error: null
          }
        }
      };
    };
    const limited = post({ action: 'OHLC', ticker: 'EURUSD', timeframe: 'H1' });
    assert.equal(limited.ok, false);
    assert.equal(limited.error.code, 'RATE_LIMITED');
    const good = post({ action: 'OHLC', ticker: 'EURUSD', timeframe: 'H1' });
    assert.equal(good.ok, true);
    assert.equal(good.data.candles.length, 3);
    const cached = post({ action: 'OHLC', ticker: 'EURUSD', timeframe: 'H1' });
    assert.equal(cached.data.cached, true);
    assert.equal(calls, 2);
  });

  it('deletes a trade with an image: the row goes and the image moves to trash', () => {
    const data = read();
    const target = data.trades.FOREX.find((t) => t.Close_Date === '2026-11-30 14:55');
    assert.ok(target.Image_Drive_ID);
    const res = post({ action: 'DELETE', tradeId: target.Trade_ID });
    assert.equal(res.ok, true);
    assert.equal(res.data.trashedImageId, target.Image_Drive_ID);
    const after = read();
    assert.equal(after.trades.FOREX.length, 35);
    const k = kpis(after, 'FOREX');
    assert.equal(k.count, 32);
    assert.equal(k.net, 1400, '$1,600 - the deleted +$200 trade');
  });

  it('ends with Sheets and Drive in agreement, and no public sharing', () => {
    const data = read();
    const rows = [...data.trades.FOREX, ...data.trades.STOCK];
    const referenced = rows.map((t) => t.Image_Drive_ID).filter(Boolean);
    assert.equal(new Set(referenced).size, referenced.length, 'no two rows share a file');
    const live = h.drive.liveFilesIn(h.folder()).map((f) => f.getId()).sort();
    assert.deepEqual(live, referenced.slice().sort(), 'every live file belongs to exactly one row');
    for (const id of referenced) assert.equal(h.drive.files.get(id).isTrashed(), false);
    assert.equal(new Set(rows.map((t) => t.Trade_ID)).size, rows.length, 'Trade_IDs stay unique');
    assert.deepEqual(h.drive.sharingCalls, []);
    assert.equal(h.env.lockHeld, false);
  });
});
