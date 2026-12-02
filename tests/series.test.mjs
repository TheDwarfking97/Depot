import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../js/series.js';
import * as H from '../js/history.js';
import { parsePriceCsv, parsePastedPrices } from '../js/pricecsv.js';
import * as R from '../js/reports.js';
import { parseExport } from '../js/importer.js';

const tx = (o) => ({ key: Math.random() + '', time: '12:00:00', typeRaw: '', description: 'X', isin: 'AAA', shares: null, price: null, amount: 0, fee: 0, tax: 0, ...o });
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} !≈ ${b}`);

test('Datumshelfer und Suche', () => {
  assert.equal(S.addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(S.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(S.lastOnOrBefore(['2026-01-01', '2026-01-05'], '2026-01-04'), 0);
  assert.equal(S.lastOnOrBefore(['2026-01-05'], '2026-01-04'), -1);
});

// Handgerechnet: 10 Stück @10 → 11 (+10 %) → 10 nachkaufen @11 → 12,1 (+10 %) ⇒ Index 121
const hist = { AAA: { points: [['2026-01-01', 10], ['2026-01-02', 11], ['2026-01-03', 11], ['2026-01-04', 12.1]] } };
const txs = [
  tx({ date: '2026-01-01', type: 'buy', shares: 10, price: 10, amount: -100 }),
  tx({ date: '2026-01-03', type: 'buy', shares: 10, price: 11, amount: -110 }),
];
test('TWR neutralisiert Käufe', () => {
  const s = S.buildSeries(txs, hist);
  assert.deepEqual(s.dates, ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']);
  near(s.total.index.at(-1), 121, 1e-6);
  const st = S.periodStats(s.total, 0, 3);
  near(st.pct, 0.21, 1e-9); near(st.gain, 242 - 100 - 110, 1e-9);
});
test('Ausschüttung zählt als Ertrag', () => {
  const s = S.buildSeries([...txs.slice(0, 1), tx({ date: '2026-01-02', type: 'dividend', amount: 5 })], hist);
  near(S.periodStats(s.total, 0, 1).pct, (110 + 5) / 100 - 1, 1e-9);
});
test('Zeiträume', () => {
  const dates = ['2025-12-30', '2026-01-02', '2026-06-01', '2026-12-01'];
  assert.equal(S.periodRange(dates, '1W').start, 2);
  assert.ok(!S.PERIODS.some(([id]) => id === '1T'));
  assert.equal(S.periodRange(dates, 'YTD').from, '2025-12-30');
  assert.equal(S.periodRange(dates, 'MAX').start, 0);
  assert.equal(S.periodRange(dates, '5J').short, true);
});
test('XIRR: 1000 → 1100 nach einem Jahr = 10 %', () => {
  near(S.xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }]), 0.1, 1e-6);
  assert.equal(S.xirr([{ date: '2025-01-01', amount: -1 }]), null);
});
test('Volatilität und Drawdown', () => {
  const dates = Array.from({ length: 30 }, (_, i) => S.addDays('2026-01-01', i));
  near(S.volatility(dates, dates.map((_, i) => (i ? 0.01 : null)), 0, 29), 0, 1e-9);
  assert.equal(S.volatility(dates.slice(0, 5), [null, 0, 0, 0, 0], 0, 4), null);
  near(S.maxDrawdown([100, 120, 90, 110]), -0.25);
});
test('Benchmark-Statistik', () => {
  const pts = [['2026-01-01', 100], ['2026-01-02', 110]];
  near(S.pointsStats(pts, '2026-01-01', '2026-01-02').pct, 0.1);
  assert.equal(S.pointsStats(pts, '2026-01-01', '2026-01-02').since, null);
  assert.equal(S.pointsStats(pts, '2025-12-01', '2026-01-02').since, '2026-01-01');
});
test('Neuester Kurs: manuell vs. Historie', () => {
  const l = S.latestQuotes({ AAA: { points: [['2026-01-04', 12.1]] } }, { AAA: { price: 99, ts: S.toMs('2026-01-10'), source: 'manuell' } });
  assert.equal(l.AAA.price, 99);
});

test('Kurse zusammenführen', () => {
  assert.deepEqual(H.mergePoints([['2026-01-01', 1], ['2026-01-02', 2]], [['2026-01-02', 3], ['2026-01-03', 4]]), [['2026-01-01', 1], ['2026-01-02', 3], ['2026-01-03', 4]]);
  assert.equal(H.benchIsin({ benchmarks: { dax: 'DE0005933931' } }, 'ftse'), 'IE00BK5BQT80');
});
const opts = { defaultDate: '2026-11-27', today: '2026-12-01', knownIsins: ['US67066G1040'] };
test('Kurs-CSV: mehrere Tage, Fehler, fehlende Spalten', () => {
  const ok = parsePriceCsv(readFileSync(new URL('../beispieldaten/beispiel_kurse.csv', import.meta.url), 'utf8'), opts);
  assert.equal(ok.rows.length, 4); assert.deepEqual(ok.rows[2], { isin: 'US67066G1040', date: '2026-11-26', price: 119.8 });
  assert.match(ok.warnings[0], /IE00BK5BQT80/);
  const bad = parsePriceCsv('isin,price,date\nXX,5,2026-01-01\nUS67066G1040,"1,2,3",2026-01-01\nUS67066G1040,0,2026-01-01\nUS67066G1040,5,2027-01-01\nUS67066G1040,5,2026-02-30\n', opts);
  assert.equal(bad.errors.length, 5); assert.equal(bad.rows.length, 0);
  assert.match(parsePriceCsv('isin,kurs\nUS67066G1040,5').fatal[0], /fehlen die Spalten: price/);
  const dup = parsePriceCsv('isin,price,date\nUS67066G1040,5,2026-11-01\nUS67066G1040,6,2026-11-01', opts);
  assert.equal(dup.rows.length, 1); assert.equal(dup.rows[0].price, 6); assert.match(dup.warnings[0], /mehrfach/);
});
test('Eingefügte Kurse: Standarddatum, deutsches Datum, Fehler', () => {
  const r = parsePastedPrices('IE00BK5BQT80 171,20\nUS67066G1040;120,50;26.11.2026\nus67066g1040 = 119,00 2026-11-25', opts);
  assert.equal(r.errors.length, 0);
  assert.deepEqual(r.rows.map((x) => [x.isin, x.date, x.price]), [['IE00BK5BQT80', '2026-11-27', 171.2], ['US67066G1040', '2026-11-25', 119], ['US67066G1040', '2026-11-26', 120.5]]);
  const bad = parsePastedPrices('nur-ein-wort\nIE00BK5BQT80 abc', opts);
  assert.equal(bad.errors.length, 2); assert.match(bad.errors[0].msg, /zu wenige Angaben/); assert.equal(bad.errors[1].line, 2);
  assert.match(parsePastedPrices('  \n', opts).fatal[0], /nichts eingefügt/);
});

const ytx = [
  tx({ date: '2025-03-10', type: 'dividend', amount: 10 }), tx({ date: '2025-11-30', type: 'distribution', amount: 7 }),
  tx({ date: '2026-03-05', type: 'dividend', amount: 12 }), tx({ date: '2026-02-01', type: 'fee', amount: -5 }),
  tx({ date: '2026-04-01', type: 'buy', typeRaw: 'Savings plan', amount: -100, fee: 1 }),
  tx({ date: '2026-04-15', type: 'buy', typeRaw: 'Buy', amount: -200 }),
  tx({ date: '2025-12-01', type: 'deposit', amount: 500 }),
];
test('Erträge: YTD, Vorjahr, Monatsvergleich', () => {
  const y = R.ytdSummary(ytx, 'income', '2026-06-15');
  assert.equal(y.ytd, 12); assert.equal(y.ytdPrev, 10); assert.equal(y.prevYear, 17);
  assert.equal(R.ytdSummary(ytx, 'fee', '2026-06-15').ytd, 6); // 5 Fee-Buchung + 1 Order-Gebühr
  const ms = R.monthlySeries(ytx, 'income', '2026-06-15'), m = { cur: ms.find((x) => x.year === 2026).months, prev: ms.find((x) => x.year === 2025).months };
  assert.equal(m.cur[2], 12); assert.equal(m.prev[2], 10); assert.equal(m.cur[6], null); assert.equal(m.prev[10], 7);
  assert.equal(R.sameDayLastYear('2024-02-29'), '2023-02-28');
});
test('Investiert: Matrix Jahre × Monate; Sparplan zählt nicht als Einzahlung', () => {
  const m = R.investMatrix(ytx, 'invested', '2026-06-15');
  assert.deepEqual(m.rows.map((r) => r.year), [2026, 2025]);
  assert.equal(m.rows[0].cells[3], 301); assert.equal(m.rows[0].cells[6], null); assert.equal(m.rows[0].levels[3], 4);
  const p = R.investMatrix(ytx, 'paidIn', '2026-06-15');
  assert.equal(p.rows[0].cells[3], 0);     // Sparplan (100 + 1 Gebühr) und Kauf sind keine Einzahlungen
  assert.equal(p.rows[1].cells[11], 500);  // Einzahlung
  const k = R.investKpis(ytx, '2026-06-15');
  assert.equal(k.paidIn, 500); assert.equal(k.invested, 301); assert.equal(k.investedYtd, 301); assert.ok(!('savingsTotal' in k));
});
test('Aufschlüsselung von Eingezahlt', () => {
  const t3 = [...ytx, tx({ date: '2026-02-02', type: 'deposit', typeRaw: 'Cash Transfer In', amount: 1000 }), tx({ date: '2026-02-03', type: 'withdrawal', typeRaw: 'Cash Transfer Out', amount: -300 })];
  assert.deepEqual(R.paidInBreakdown(t3, '2026-06-15').map((r) => [r.label, r.amount, r.count]), [['Cash Transfer In', 1000, 1], ['Einzahlung', 500, 1], ['Cash Transfer Out', -300, 1]]);
  assert.equal(R.investKpis(t3, '2026-06-15').paidIn, 500 + 1000 - 300);
});
test('Barbestand laut Buchungen: Geldwirkung je Buchungsart (erfundene Werte)', () => {
  const t = [
    tx({ date: '2026-01-02', type: 'deposit', amount: 1000, fee: 2 }),                                 // +998
    tx({ date: '2026-01-03', type: 'deposit', typeRaw: 'Cash Transfer In', amount: 100 }),             // +100
    tx({ date: '2026-01-04', type: 'withdrawal', amount: -50 }),                                       // −50
    tx({ date: '2026-02-01', type: 'buy', typeRaw: 'Savings plan', shares: 1, price: 100, amount: -100 }),   // −100
    tx({ date: '2026-02-02', type: 'buy', shares: 2, price: 100, amount: -200, fee: 1, tax: 0.5 }),   // −201,5
    tx({ date: '2026-03-01', type: 'sell', shares: 1, price: 150, amount: 150, fee: 1, tax: 4 }),     // +145
    tx({ date: '2026-03-05', type: 'distribution', amount: 8.5, tax: 1.5 }),                            // +8,5 (netto)
    tx({ date: '2026-03-06', type: 'interest', amount: 2, tax: 0.5 }),                                  // +2
    tx({ date: '2026-03-07', type: 'fee', amount: -1.5 }), tx({ date: '2026-03-08', type: 'tax', amount: 3 }),     // −1,5 und +3
    tx({ date: '2026-03-09', type: 'transferIn', shares: 5 }), tx({ date: '2026-03-10', type: 'transferOut', corp: true, shares: 1 }), // bewegen kein Geld
    tx({ date: '2027-01-01', type: 'deposit', amount: 999 }),                                          // Zukunft, zählt nicht
  ];
  const c = R.cashBalance(t, '2026-12-02');
  near(c.total, 998 + 100 - 50 - 100 - 201.5 + 145 + 8.5 + 2 - 1.5 + 3, 1e-9);
  assert.equal(c.last, '2026-03-08');
  assert.deepEqual(c.rows.map((r) => r.key), ['dep', 'fee_cash', 'wd', 'buy', 'sell', 'fee_trade', 'tax_trade', 'pay', 'int', 'fee_depot', 'taxes']);
  near(c.rows.find((r) => r.key === 'tax_trade').amount, -4.5); near(c.rows.find((r) => r.key === 'fee_trade').amount, -2);
  assert.equal(R.cashBalance([], '2026-12-02').total, 0);
});
test('Investiert zieht Verkäufe und Eingezahlt Auszahlungen ab', () => {
  const t2 = [...ytx, tx({ date: '2026-05-02', type: 'sell', shares: 1, price: 50, amount: 50, fee: 1 }), tx({ date: '2026-05-03', type: 'withdrawal', amount: -40 })];
  const k = R.investKpis(t2, '2026-06-15');
  assert.equal(k.invested, 301 - 49); assert.equal(k.paidIn, 500 - 40);
  assert.equal(R.investMatrix(t2, 'invested', '2026-06-15').rows[0].cells[4], -49);
});
test('Ohne Kurshistorie gibt es keine Zeitreihe und damit keine Rendite', () => {
  const rows = parseExport(readFileSync(new URL('../beispieldaten/beispiel_export.csv', import.meta.url), 'utf8')).rows;
  const s = S.buildSeries(rows, {});
  assert.equal(s.total, null); assert.deepEqual(s.dates, []);
  assert.ok(s.coverage.blockers.includes('US67066G1040'));       // gehaltene Position ohne Kurse
  assert.equal(S.buildSeries([], {}).total, null);
});
test('Teilweise Kursdaten: Rendite erst ab dem lückenlosen Abschnitt, Blocker werden genannt', () => {
  const t = [tx({ date: '2026-01-01', isin: 'A', type: 'buy', shares: 10, price: 10, amount: -100 }), tx({ date: '2026-01-01', isin: 'B', type: 'buy', shares: 10, price: 10, amount: -100 })];
  const hA = { points: [['2026-01-01', 10], ['2026-01-02', 11], ['2026-01-03', 12], ['2026-01-04', 12]] }, hB = { points: [['2026-01-03', 10], ['2026-01-04', 11]] };
  const s = S.buildSeries(t, { A: hA, B: hB });
  assert.deepEqual(s.dates, ['2026-01-03', '2026-01-04']);                // erst ab dem ersten Kurs von B
  assert.equal(s.coverage.complete, false); assert.equal(s.coverage.start, '2026-01-03'); assert.deepEqual(s.coverage.blockers, ['B']);
  near(s.total.value[0], 10 * 12 + 10 * 10);
  // B hat gar keine Kurse und wird gehalten: keine Rendite
  const none = S.buildSeries(t, { A: hA });
  assert.equal(none.total, null); assert.deepEqual(none.coverage.blockers, ['B']);
  // B wurde verkauft, bevor A-Kurse beginnen: blockiert nur die Zeit davor, nicht danach
  const t2 = [...t, tx({ date: '2026-01-02', isin: 'B', type: 'sell', shares: 10, price: 10, amount: 100 })];
  const s2 = S.buildSeries(t2, { A: hA });
  assert.equal(s2.coverage.start, '2026-01-02'); assert.equal(s2.dates[0], '2026-01-02');
  assert.equal(S.buildSeries(t, { A: { points: [['2026-01-04', 12]] }, B: { points: [['2026-01-04', 11]] } }).total, null); // nur ein Tag
});


import { guessClass, weights, classNames } from '../js/weights.js';
test('Assetklassen: grobe Einordnung aus dem Namen', () => {
  const e = ['Vanguard FTSE All-World (Acc)', 'Invesco Global Clean Energy UCITS ETF', 'L&G Global Quality Dividends (Dist)', 'Xtrackers Artificial Intelligence & Big Data (Acc)', 'iShares MSCI India UCITS ETF USD (Acc)'];
  for (const n of e) assert.equal(guessClass(n), 'ETF', n);
  for (const n of ['Apple', 'Linde', 'Nestlé', 'British American Tobacco', 'LVMH Moët Henn. L. Vuitton', 'MasterCard A']) assert.equal(guessClass(n), 'Aktie', n);
  assert.equal(guessClass('GS Optionsschein Classic bezogen auf Tesla, Inc.'), 'Derivat');
});
test('Gewichtung: Basis, Klassen, manuelle Zuordnung, Farben-Slots', () => {
  const pos = [
    { isin: 'A', name: 'Apple', shares: 2, cost: 100, value: 300 },
    { isin: 'B', name: 'World ETF (Acc)', shares: 1, cost: 600, value: 700 },
    { isin: 'C', name: 'Alt', shares: 0, cost: 0, value: null },
  ];
  const w = weights(pos);
  assert.equal(w.basis, 'Marktwert'); assert.equal(w.total, 1000);
  assert.deepEqual(w.items.map((i) => [i.isin, i.share, i.cls]), [['B', 0.7, 'ETF'], ['A', 0.3, 'Aktie']]);
  assert.deepEqual(w.classes.map((c) => [c.name, c.slot]), [['ETF', 1], ['Aktie', 0]]);
  const m = weights(pos, { A: 'Wachstum' }, ['Wachstum']);   // eigene Klasse, Farbe folgt der Klasse (Slot 3)
  assert.equal(m.classes.find((c) => c.name === 'Wachstum').slot, 3); assert.equal(m.items.find((i) => i.isin === 'A').auto, false);
  const noPrice = weights([{ ...pos[0], value: null }, pos[1]]);          // fehlt ein Kurs: für alle Einstandswert
  assert.equal(noPrice.basis, 'Einstandswert'); assert.equal(noPrice.total, 700); assert.equal(noPrice.missing, 1);
  assert.deepEqual(classNames(['X', 'ETF']), ['Aktie', 'ETF', 'Derivat', 'X']);
});
