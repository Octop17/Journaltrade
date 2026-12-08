'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadAnalytics, createHarness, plain } = require('./helpers/harness');
const { buildFixtures, toCreatePayload, EXPECTED } = require('./fixtures/mockup-trades');

const A = loadAnalytics();
const MINUS = '−';

function kpisFor(category) {
  const fx = buildFixtures();
  return plain(A.computeKpis(A.realizedInMonth(fx[category], 2026, 11)));
}

for (const category of ['FOREX', 'STOCK']) {
  test(category + ' KPIs match the mockup', () => {
    const e = EXPECTED[category];
    const ccy = category === 'FOREX' ? 'USD' : 'IDR';
    const k = kpisFor(category);
    assert.equal(k.count, e.realized);
    assert.equal(k.wins, e.wins);
    assert.equal(k.losses, e.losses);
    assert.equal(k.net, e.net);
    assert.equal(k.netR, e.netR);
    assert.equal(k.grossWin, e.grossWin);
    assert.equal(k.grossLoss, e.grossLoss);
    assert.equal(A.formatMoney(k.net, ccy), e.netText);
    assert.equal(A.formatPercent(k.winRate), e.winRateText);
    assert.equal(A.formatPF(k.profitFactor), e.pfText);
    assert.equal(A.formatR(k.expectancy, 2), e.expectancyText);
    assert.deepEqual(k.bestDay, { date: e.bestDay.date, count: e.bestDay.count, pnl: e.bestDay.pnl, r: k.bestDay.r });
  });
}

test('open positions never count in the KPIs', () => {
  const fx = buildFixtures().FOREX;
  assert.equal(A.openOnly(fx).length, EXPECTED.FOREX.open);
  const withOpen = plain(A.computeKpis(fx));
  const withoutOpen = plain(A.computeKpis(A.realizedOnly(fx)));
  assert.deepEqual(withOpen, withoutOpen);
});

test('a REALIZED row without a close date is not counted', () => {
  const fx = buildFixtures().FOREX;
  fx[0].Close_Date = '';
  assert.equal(A.computeKpis(fx).count, 32);
});

test('categories stay apart: Forex numbers never include Stock rows', () => {
  const fx = buildFixtures();
  const forexOnly = plain(A.computeKpis(fx.FOREX));
  const mixed = plain(A.computeKpis(fx.FOREX.concat(fx.STOCK)));
  assert.notEqual(mixed.net, forexOnly.net, 'mixing changes the result, so the app must never mix');
  assert.equal(forexOnly.net, EXPECTED.FOREX.net);
});

test('KPIs of an empty month are empty, not zero-divided', () => {
  const k = plain(A.computeKpis([]));
  assert.equal(k.count, 0);
  assert.equal(k.winRate, null);
  assert.equal(k.profitFactor, null);
  assert.equal(k.expectancy, null);
  assert.equal(k.bestDay, null);
  assert.equal(A.formatPF(null), '—');
  assert.equal(A.formatPercent(null), '—');
});

test('profit factor with no losing trade is infinite', () => {
  const k = A.computeKpis([{ Status: 'REALIZED', Close_Date: '2026-11-02 10:00', PnL_R: 1, PnL_Nominal: 100 }]);
  assert.equal(k.profitFactor, Infinity);
  assert.equal(A.formatPF(k.profitFactor), '∞');
});

test('November 2026 heatmap: Mon-first grid of 42 cells with the right days', () => {
  const cells = plain(A.buildMonthGrid(buildFixtures().FOREX, 2026, 11));
  assert.equal(cells.length, 42);
  assert.equal(cells[0].key, '2026-10-26');
  assert.equal(cells[0].inMonth, false);
  assert.equal(cells[0].tone, 'outside');
  assert.equal(cells[6].key, '2026-11-01');
  assert.equal(cells[6].weekday, 'Sun');
  assert.equal(cells[35].key, '2026-11-30');
  assert.equal(cells[35].weekday, 'Mon');
  assert.equal(cells[41].key, '2026-12-06');
  assert.equal(cells.filter((c) => c.inMonth).length, 30);
});

test('heatmap colour (hue) and strength (opacity) follow the rules', () => {
  const byKey = Object.fromEntries(plain(A.buildMonthGrid(buildFixtures().FOREX, 2026, 11)).map((c) => [c.key, c]));
  const check = (key, tone, count, level, opacity, pnl) => {
    const c = byKey[key];
    assert.equal(c.tone, tone, key + ' tone');
    assert.equal(c.count, count, key + ' count');
    assert.equal(c.level, level, key + ' level');
    assert.equal(c.opacity, opacity, key + ' opacity');
    if (pnl !== undefined) assert.equal(c.pnl, pnl, key + ' pnl');
  };
  check('2026-11-03', 'profit', 1, 1, 0.3, 240);    // 1 trade -> 30 %
  check('2026-11-04', 'loss', 3, 2, 0.6, -140);     // 2-3 trades -> 60 %
  check('2026-11-09', 'profit', 4, 3, 0.95, 330);   // 4+ trades -> 95 %
  check('2026-11-19', 'loss', 4, 3, 0.95, -170);
  check(EXPECTED.FOREX.flatDay, 'flat', 2, 2, 0.6, 0); // net 0 with trades -> neutral
  check('2026-11-05', 'none', 0, 0, 0);             // no trades
  check('2026-11-07', 'none', 0, 0, 0);             // Saturday
  check('2026-11-30', 'profit', 3, 2, 0.6, 260);
});

test('other months: February 2026 has 35 cells, December 2026 starts on Tuesday', () => {
  const feb = plain(A.buildMonthGrid([], 2026, 2));
  assert.equal(feb.length, 35);
  assert.equal(feb[6].key, '2026-02-01');
  const dec = plain(A.buildMonthGrid([], 2026, 12));
  assert.equal(dec[1].key, '2026-12-01');
  assert.equal(dec[1].weekday, 'Tue');
});

test('the Nov 30 day filter lists its 3 trades, latest first', () => {
  const list = plain(A.tradesOnDay(buildFixtures().FOREX, '2026-11-30'));
  assert.deepEqual(list.map((t) => t.Ticker), EXPECTED.FOREX.nov30.tickers);
  const agg = plain(A.dailyAggregates(list))['2026-11-30'];
  assert.deepEqual(agg, { date: '2026-11-30', count: 3, pnl: 260, r: 2.6 });
});

test('recentRealized gives the latest 6 trades of the month', () => {
  const recent = plain(A.recentRealized(buildFixtures().FOREX, 6));
  assert.equal(recent.length, 6);
  assert.deepEqual(recent.map((t) => t.Close_Date), [
    '2026-11-30 21:05', '2026-11-30 14:55', '2026-11-30 09:10',
    '2026-11-27 16:30', '2026-11-25 10:45', '2026-11-23 20:15'
  ]);
});

test('money, R, percent and date formats', () => {
  assert.equal(A.formatMoney(1600, 'USD'), '+$1,600.00');
  assert.equal(A.formatMoney(-1450, 'USD'), MINUS + '$1,450.00');
  assert.equal(A.formatMoney(0, 'USD'), '$0.00');
  assert.equal(A.formatMoney(-0.001, 'USD'), '$0.00');
  assert.equal(A.formatMoney(10000, 'USD', { signed: false }), '$10,000.00');
  assert.equal(A.formatMoney(5000000, 'IDR'), '+Rp 5.000.000');
  assert.equal(A.formatMoney(-200000, 'IDR'), MINUS + 'Rp 200.000');
  assert.equal(A.formatMoney(12.5, 'EUR'), '+EUR 12.50');
  assert.equal(A.formatMoney(null, 'USD'), '—');
  assert.equal(A.formatMoneyShort(440, 'USD'), '+$440');
  assert.equal(A.formatMoneyShort(-1450.4, 'USD'), MINUS + '$1,450');
  assert.equal(A.formatMoneyShort(1750000, 'IDR'), '+Rp 1.8M');
  assert.equal(A.formatMoneyShort(-500000, 'IDR'), MINUS + 'Rp 500K');
  assert.equal(A.formatR(2.6), '+2.6R');
  assert.equal(A.formatR(-1), MINUS + '1.0R');
  assert.equal(A.formatR(0), '±0.0R');
  assert.equal(A.formatR(-0.04), '±0.0R');
  assert.equal(A.formatPercent(18 / 33), '54.5%');
  assert.equal(A.formatDayLabel('2026-11-30'), 'Mon, Nov 30');
  assert.equal(A.formatDayLabel('2026-11-23 15:30'), 'Mon, Nov 23');
  assert.equal(A.shortDate('2026-11-20 14:40'), 'Nov 20');
  assert.equal(A.timeOf('2026-11-20 14:40'), '14:40');
  assert.equal(A.monthLabel(2026, 11), 'November 2026');
  assert.equal(A.formatPrice(8950, 0, 'IDR'), '8.950');
  assert.equal(A.formatPrice(1.152, 5, 'USD'), '1.15200');
});

test('date text moves between the API format and the datetime-local format', () => {
  assert.equal(A.toApiDateTime('2026-11-20T09:15'), '2026-11-20 09:15');
  assert.equal(A.toApiDateTime('2026-11-20T09:15:30'), '2026-11-20 09:15');
  assert.equal(A.toInputDateTime('2026-11-20 09:15'), '2026-11-20T09:15');
  assert.equal(A.toInputDateTime(''), '');
});

test('parseNumber accepts only plain numbers with a dot', () => {
  assert.equal(A.parseNumber('1.152'), 1.152);
  assert.equal(A.parseNumber(' 14250 '), 14250);
  assert.equal(A.parseNumber(''), null);
  assert.equal(A.parseNumber(null), null);
  assert.ok(Number.isNaN(A.parseNumber('1,152')));
  assert.ok(Number.isNaN(A.parseNumber('abc')));
});

test('pips and percent move', () => {
  const fx = buildFixtures();
  const nov20 = fx.FOREX.find((t) => t.Trade_ID === 'TRD-1795137300000');
  assert.equal(A.pips(nov20), 33);
  assert.equal(A.formatMove(nov20), '+33 pips');
  const jpy = fx.FOREX.find((t) => t.Ticker === 'USDJPY' && t.Close_Date === '2026-11-19 21:25');
  assert.equal(A.formatMove(jpy), '+19.5 pips');
  const gold = fx.FOREX.find((t) => t.Ticker === 'XAUUSD' && t.Close_Date === '2026-11-30 14:55');
  assert.equal(A.formatMove(gold), '+70 pips');
  const mdka = fx.STOCK.find((t) => t.Ticker === 'MDKA.JK');
  assert.equal(A.formatMove(mdka), '+14.0%');
  assert.equal(A.pipSize('USDJPY'), 0.01);
  assert.equal(A.pipSize('XAUUSD'), 0.1);
  assert.equal(A.pipSize('EURUSD=X'), 0.0001);
  assert.equal(A.priceDecimals('BBCA.JK', 'STOCK'), 0);
  assert.equal(A.priceDecimals('NVDA', 'STOCK'), 2);
  assert.equal(A.priceDecimals('GBPJPY', 'FOREX'), 3);
});

test('the browser and the server calculate the same R and nominal for every trade', () => {
  const h = createHarness();
  const fx = buildFixtures();
  for (const category of ['FOREX', 'STOCK']) {
    const balance = category === 'FOREX' ? 10000 : 50000000;
    for (const t of A.realizedOnly(fx[category])) {
      const client = A.calcR(t.Direction, t.Entry_Price, t.Stop_Loss, t.Exit_Price);
      const server = h.gas.calcR_(t.Direction, t.Entry_Price, t.Stop_Loss, t.Exit_Price);
      assert.equal(client, t.PnL_R, t.Ticker + ' ' + t.Close_Date + ' client R');
      assert.equal(server, t.PnL_R, t.Ticker + ' ' + t.Close_Date + ' server R');
      assert.equal(A.estimateNominal(client, balance, t.Risk_Percent), t.PnL_Nominal, t.Ticker + ' nominal');
    }
  }
  for (const v of [0.005, 1.005, -1.005, 2.675, -0.5, 1e-10, -1e-10]) {
    assert.equal(A.round(v, 2), h.gas.round_(v, 2), 'round ' + v);
  }
});

test('validateDraft passes a good trade and flags the same fields as the server', () => {
  const h = createHarness();
  const good = toCreatePayload(buildFixtures().FOREX.find((t) => t.Trade_ID === 'TRD-1795137300000'));
  assert.deepEqual(plain(A.validateDraft(good)), []);
  const cases = [
    { Ticker: '' }, { Ticker: 'EUR$USD' }, { Entry_Price: NaN }, { Stop_Loss: 1.16 }, { Take_Profit: 1.14 },
    { Risk_Percent: 0 }, { Open_Date: '20/11/2026' }, { Exit_Price: null }, { Close_Date: '' }, { Close_Date: '2026-11-19 10:00' }
  ];
  for (const change of cases) {
    const draft = { ...good, ...change };
    const clientFields = plain(A.validateDraft(draft)).map((e) => e.field);
    const serverDraft = { ...draft };
    if (Number.isNaN(serverDraft.Entry_Price)) serverDraft.Entry_Price = 'not a number';
    const server = h.create(serverDraft);
    assert.equal(server.ok, false, JSON.stringify(change));
    assert.ok(clientFields.includes(server.error.field),
      JSON.stringify(change) + ': client ' + JSON.stringify(clientFields) + ' vs server ' + server.error.field);
  }
});
