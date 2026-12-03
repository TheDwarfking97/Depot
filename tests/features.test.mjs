import test from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../js/analysis.js';
import * as S from '../js/series.js';
import * as R from '../js/reports.js';
import { weights, concentration, DIMENSIONS, UNASSIGNED, regionOf, FUND_LABEL } from '../js/weights.js';
import { buildBackup, validateBackup, sanitizeSettings } from '../js/backup.js';

const tx = (o) => ({ key: Math.random() + '', time: '12:00:00', typeRaw: '', description: 'X', isin: 'AAA', shares: null, price: null, amount: 0, fee: 0, tax: 0, ...o });
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} !≈ ${b}`);

test('Steuern: positiv = einbehalten, negativ = Rückbuchung, Taxes-Buchung vorzeichenrichtig', () => {
  const t = [tx({ date: '2025-01-05', type: 'dividend', amount: 85, tax: 15 }), tx({ date: '2025-02-05', type: 'dividend', amount: -85, tax: -15 }),
    tx({ date: '2025-03-01', type: 'tax', amount: 10 }), tx({ date: '2025-04-01', type: 'tax', amount: -4 })];
  near(R.sumRange(t, 'tax', '2025-01-01', '2025-12-31'), 15 - 15 - 10 + 4);
});

test('Realisierte Gewinne je Jahr (Durchschnittskosten) und Steuerjahr', () => {
  const t = [
    tx({ date: '2024-01-10', type: 'buy', shares: 10, price: 10, amount: -100 }),
    tx({ date: '2024-06-10', type: 'sell', shares: 4, price: 15, amount: 60 }),   // Gewinn 60 − 40 = 20
    tx({ date: '2025-03-10', type: 'sell', shares: 2, price: 8, amount: 16, fee: 1 }), // (16−1) − 20 = −5
    tx({ date: '2025-05-01', type: 'dividend', amount: 8.5, tax: 1.5 }), tx({ date: '2025-06-01', type: 'interest', amount: 3 }),
  ];
  const pos = A.positions(t);
  near(pos[0].realizedYears['2024'], 20); near(pos[0].realizedYears['2025'], -5);
  const y = R.taxYear(t, pos, 2025, 1000);
  near(y.realized, -5); near(y.grossPayouts, 10); near(y.interest, 3); near(y.withheld, 1.5); near(y.total, 8);
  near(y.usedShare, 0.008); assert.equal(R.taxYear(t, pos, 2024).total, 20);
  assert.deepEqual(R.taxYears(t, pos), ['2025', '2024']);
  assert.equal(R.taxYear([], [], 2025, 1000).usedShare, 0);
});

test('Dividenden je Position, Wachstum, Steuerquote und Kalender', () => {
  const pos = [{ isin: 'AAA', name: 'Alpha', shares: 10, cost: 1000 }, { isin: 'BBB', name: 'Beta', shares: 0, cost: 0 }];
  const t = [
    tx({ date: '2024-03-10', type: 'dividend', amount: 20, tax: 3 }), tx({ date: '2025-03-10', type: 'dividend', amount: 30, tax: 4.5 }),
    tx({ date: '2025-12-10', type: 'dividend', amount: 31, tax: 4.5 }), tx({ date: '2025-09-10', type: 'distribution', isin: 'BBB', amount: 5 }),
  ];
  const d = R.dividendStats(t, pos, '2026-06-15');
  const a = d.rows.find((r) => r.isin === 'AAA');
  near(a.last, 61); near(a.prev, 20); near(a.growth, 61 / 20 - 1); near(a.ttm, 31);        // 2025: 30 + 31; zuletzt: 31 seit 2025-06-15
  near(a.yoc, 31 / 1000); assert.equal(d.rows.find((r) => r.isin === 'BBB').yoc, null);       // geschlossene Position
  near(d.taxRate, 12 / (20 + 30 + 31 + 5 + 12));
});

test('Dividendenkalender: Auszahlung je Stück aus dem Vorjahr mal aktuelle Stückzahl, 12 Monate', () => {
  const t = [
    tx({ date: '2024-01-01', type: 'buy', isin: 'AAA', shares: 10, price: 10, amount: -100, description: 'Alpha' }),
    tx({ date: '2024-01-01', type: 'buy', isin: 'BBB', shares: 5, price: 10, amount: -50, description: 'Beta' }),
    tx({ date: '2024-12-10', type: 'dividend', isin: 'AAA', amount: 12, description: 'Alpha' }),   // 1,2 je Stück bei 10 Stück
    tx({ date: '2025-03-10', type: 'dividend', isin: 'AAA', amount: 20, description: 'Alpha' }),   // 2,0 je Stück bei 10 Stück
    tx({ date: '2025-06-01', type: 'buy', isin: 'AAA', shares: 10, price: 10, amount: -100, description: 'Alpha' }),   // jetzt 20 Stück
    tx({ date: '2025-09-10', type: 'distribution', isin: 'BBB', amount: 5, description: 'Beta' }),
    tx({ date: '2026-02-10', type: 'dividend', isin: 'AAA', amount: 24, description: 'Alpha' }),   // 1,2 je Stück bei 20 Stück
  ];
  const cal = R.payoutCalendar(t, [{ isin: 'AAA', shares: 20 }], '2026-06-15', 12);   // BBB wird nicht mehr gehalten
  assert.equal(cal.length, 12); assert.equal(cal[0].ym, '2026-07'); assert.equal(cal[11].ym, '2027-06');
  const at = (ym) => cal.find((c) => c.ym === ym);
  near(at('2026-12').amount, 1.2 * 20);          // Dezember: 2025 fehlt, also 2024 (1,2 je Stück) × 20 Stück
  near(at('2027-02').amount, 1.2 * 20);          // Februar: 2026 (1,2 je Stück)
  near(at('2027-03').amount, 2 * 20);            // März: 2026 fehlt, also 2025 (2,0 je Stück) × 20 Stück statt 10
  assert.equal(at('2026-09').amount, 0);         // Beta nicht mehr gehalten
  assert.deepEqual(at('2027-03').names, ['Alpha']);
  near(cal.reduce((s, c) => s + c.amount, 0), 24 + 24 + 40);
  assert.equal(R.payoutCalendar(t, [], '2026-06-15').every((c) => c.amount === 0), true);
});

test('Monatsreihen je Jahr: Summen, kumuliert, Zukunft ist null', () => {
  const t = [tx({ date: '2025-01-10', type: 'dividend', amount: 5 }), tx({ date: '2025-03-10', type: 'dividend', amount: 7 }), tx({ date: '2026-02-10', type: 'distribution', amount: 4 }), tx({ date: '2026-07-10', type: 'dividend', amount: 99 })];
  const s = R.monthlySeries(t, 'income', '2026-06-15');
  assert.deepEqual(s.map((x) => x.year), [2026, 2025]);                 // neuestes zuerst, ab erstem Jahr mit Buchungen
  const y26 = s[0], y25 = s[1];
  assert.equal(y26.months[1], 4); assert.equal(y26.months[6], null); assert.equal(y26.cum[5], 4); assert.equal(y26.cum[6], null);
  assert.equal(y26.total, 4);                                           // Buchung nach heute zählt nicht
  assert.deepEqual(y25.cum.slice(0, 4), [5, 5, 12, 12]); assert.equal(y25.total, 12);
  assert.equal(R.monthlySeries([], 'income', '2026-06-15').length, 1);
});

test('Region aus ISIN, ETFs brauchen keine Zuordnung', () => {
  assert.deepEqual(['US0378331005', 'NL0010273215', 'CH0038863350', 'JP3633400001', 'BR1234567890'].map(regionOf), ['USA', 'Europa', 'Europa', 'Asien-Pazifik', UNASSIGNED]);
  const pos = [{ isin: 'US1', name: 'Apple', shares: 1, cost: 100, value: 300 }, { isin: 'IE1', name: 'Welt ETF (Acc)', shares: 1, cost: 100, value: 700, fund: true },
    { isin: 'BR1', name: 'Brasil AG', shares: 1, cost: 100, value: 100 }];
  const w = weights(pos, {}, [], DIMENSIONS.region);
  const by = Object.fromEntries(w.classes.map((c) => [c.name, c.share]));
  assert.ok(Math.abs(by.USA - 300 / 1100) < 1e-9); assert.ok(Math.abs(by[FUND_LABEL] - 700 / 1100) < 1e-9); assert.ok(by[UNASSIGNED] > 0);
  assert.equal(w.items.find((i) => i.isin === 'IE1').fund, true);
  // manuelle Zuordnung gewinnt bei Aktien, wird bei ETFs ignoriert
  const m = weights(pos, { US1: 'Europa', IE1: 'USA' }, [], DIMENSIONS.region);
  assert.equal(m.items.find((i) => i.isin === 'US1').cls, 'Europa'); assert.equal(m.items.find((i) => i.isin === 'IE1').cls, FUND_LABEL);
  assert.equal(weights(pos, {}, [], DIMENSIONS.cls).items.find((i) => i.isin === 'IE1').cls, 'ETF');   // Assetklasse unverändert
});

test('Sparplan: Durchschnittskurs und ausgefallene Monate', () => {
  const sp = (date, shares, amount, isin = 'AAA') => tx({ date, isin, type: 'buy', typeRaw: 'Savings plan', shares, amount, fee: 0, description: isin });
  const t = [sp('2026-01-03', 2, -100), sp('2026-02-03', 1, -60), sp('2026-04-03', 2, -140), sp('2026-02-10', 1, -10, 'BBB')];
  const s = R.savingsStats(t, '2026-05-20');
  const a = s.rows.find((r) => r.isin === 'AAA');
  assert.equal(a.count, 3); near(a.total, 300); near(a.avgPrice, 60); assert.equal(a.missed, 1);   // März fehlt
  assert.equal(s.overall.months, 5); assert.equal(s.overall.active, 3); assert.equal(s.overall.missed, 2); // Mär + Mai
  assert.equal(R.savingsStats([], '2026-05-20').rows.length, 0);
});

test('Zielvermögen', () => {
  assert.equal(R.monthsToGoal({ start: 1000, monthly: 0, ratePa: 0.05, goal: 500 }), 0);
  assert.equal(R.monthsToGoal({ start: 0, monthly: 100, ratePa: 0, goal: 1000 }), 10);
  assert.equal(R.monthsToGoal({ start: 0, monthly: 100, ratePa: 0, goal: 1010 }), 11);
  assert.equal(R.monthsToGoal({ start: 0, monthly: 100, ratePa: 0.05, goal: 1010 }), 10);   // Zinsen sparen einen Monat
  assert.equal(R.monthsToGoal({ start: 0, monthly: 0, ratePa: 0.05, goal: 1000 }), null);
  assert.equal(R.monthsToGoal({ start: 0, monthly: 1, ratePa: 0, goal: 0 }), null);
});

test('Buchungsliste: Filter, Suche und Beschriftung', () => {
  const t = [tx({ date: '2025-01-05', type: 'buy', typeRaw: 'Savings plan', description: 'Welt ETF' }), tx({ date: '2025-02-05', type: 'buy', description: 'Apple', isin: 'US1' }),
    tx({ date: '2026-03-05', type: 'dividend', description: 'Apple', isin: 'US1' }), tx({ date: '2026-04-05', type: 'transferIn', corp: true })];
  assert.equal(R.filterTxs(t, { kind: 'savings' }).length, 1); assert.equal(R.filterTxs(t, { kind: 'buy' }).length, 1);
  assert.equal(R.filterTxs(t, { q: 'apple' }).length, 2); assert.equal(R.filterTxs(t, { year: '2026' }).length, 2);
  assert.equal(R.filterTxs(t, { isin: 'US1', kind: 'payout' }).length, 1);
  assert.equal(R.filterTxs(t, {})[0].date, '2026-04-05');
  assert.deepEqual(t.map(R.typeLabel), ['Sparplan', 'Kauf', 'Dividende', 'Kapitalmaßnahme']);
});

test('Konzentration und Gewichtungs-Sichten (Region/Branche manuell)', () => {
  const items = [0.4, 0.3, 0.15, 0.1, 0.05].map((share, i) => ({ share, isin: 'I' + i }));
  const c = concentration(items);
  near(c.top1, 0.4); near(c.top3, 0.85); near(c.top5, 1); near(c.effective, 1 / (0.16 + 0.09 + 0.0225 + 0.01 + 0.0025)); assert.equal(c.count, 5);
  assert.equal(concentration([]).effective, null);
  const pos = [{ isin: 'A', name: 'Apple', shares: 1, cost: 100, value: 300 }, { isin: 'B', name: 'Welt ETF', shares: 1, cost: 100, value: 700 }];
  const w = weights(pos, { A: 'USA' }, ['USA'], DIMENSIONS.region);
  assert.deepEqual(w.classes.map((x) => [x.name, x.slot]), [[UNASSIGNED, 6], ['USA', 0]]);   // nicht Zugeordnetes grau
  assert.equal(weights(pos).classes.length, 2);
});

test('Risiko: Abstand zum Hoch, Monatsrenditen, Beta und Korrelation', () => {
  near(S.currentDrawdown([100, 120, 90]), -0.25); assert.equal(S.currentDrawdown([100]), null);
  const dates = ['2026-01-02', '2026-01-30', '2026-02-27', '2026-03-31'], idx = [100, 110, 99, 120];
  const m = S.monthlyReturns(dates, idx);
  assert.deepEqual(m.map((x) => x.ym), ['2026-01', '2026-02', '2026-03']);
  near(m[0].ret, 0.1); near(m[1].ret, -0.1); near(m[2].ret, 120 / 99 - 1);
  // Portfolio = 2 × Benchmark-Rendite → Beta 2, Korrelation 1
  const ds = Array.from({ length: 40 }, (_, i) => S.addDays('2026-01-01', i)), bm = [], rets = [null];
  let p = 100;
  ds.forEach((d, i) => { p *= 1 + (i % 3 === 0 ? 0.01 : -0.004); bm.push([d, p]); });
  for (let i = 1; i < ds.length; i++) rets.push(2 * (bm[i][1] / bm[i - 1][1] - 1));
  const bc = S.betaCorr(ds, rets, bm, 0, ds.length - 1);
  near(bc.beta, 2, 1e-9); near(bc.corr, 1, 1e-9); assert.equal(S.betaCorr(ds, rets, bm, 0, 5), null);
});

test('Beitrag der Positionen zum Gewinn', () => {
  const hist = { A: { points: [['2026-01-01', 10], ['2026-01-02', 12]] }, B: { points: [['2026-01-01', 10], ['2026-01-02', 9]] } };
  const t = [tx({ date: '2026-01-01', isin: 'A', type: 'buy', shares: 10, price: 10, amount: -100 }), tx({ date: '2026-01-01', isin: 'B', type: 'buy', shares: 10, price: 10, amount: -100 })];
  const s = S.buildSeries(t, hist), c = S.contributions(s, 0, 1);
  assert.deepEqual(c.map((x) => x.isin), ['A', 'B']); near(c[0].gain, 20); near(c[1].gain, -10); near(c[0].share, 2); near(c[1].share, -1);
});

test('Sicherung: Roundtrip, Einstellungen bereinigen, verständliche Fehler', () => {
  const data = { transactions: [tx({ key: 'k1', date: '2026-01-01', type: 'deposit', amount: 5 })], history: [{ id: 'AAA', points: [['2026-01-01', 1.5]], lastDate: '2026-01-01' }],
    settings: { id: 'main', theme: 'dark', classMap: { AAA: 'ETF' }, customClasses: ['X'], benchmarks: { ftse: 'IE00BK5BQT80', dax: 'kaputt' }, apiKey: 'GEHEIM' } };
  const file = JSON.stringify(buildBackup(data, new Date('2026-12-02T10:00:00Z')));
  assert.ok(!file.includes('"id":"main"'));
  const r = validateBackup(file);
  assert.ok(r.ok); assert.deepEqual(r.counts, { transactions: 1, history: 1, points: 1 });
  assert.equal(r.data.settings.theme, 'dark'); assert.ok(!('savingsPaidIn' in r.data.settings)); assert.equal(r.data.settings.benchmarks.dax, 'DE0005933931');
  assert.ok(!('apiKey' in r.data.settings));
  assert.match(validateBackup('kein json').errors[0], /keine gültige JSON/);
  assert.match(validateBackup('{"a":1}').errors[0], /keine Sicherung der Depot-App/);
  assert.match(validateBackup('{"app":"depot","version":9,"transactions":[],"history":[]}').errors[0], /neueren App-Version/);
  const bad = validateBackup(JSON.stringify({ app: 'depot', version: 1, transactions: [{ key: 'a', date: '2026-13', type: 'x', amount: 1 }, { key: 'a', date: '2026-01-01', type: 'x', amount: 'b' }], history: [{ id: 'A', points: [['2026-01-01', -1]] }] }));
  assert.ok(!bad.ok); assert.ok(bad.errors.some((e) => /Buchung 1: ungültiges Datum/.test(e))); assert.ok(bad.errors.some((e) => /Kursreihe 1/.test(e)));
  assert.deepEqual(sanitizeSettings({ goal: { target: 'x' } }).goal, { target: 0, rate: 0.05, monthly: null });
});

test('realizedSummary: Gewinn je Verkauf nach Datum, Vorjahr bis heute und gesamt', () => {
  const tx = (date, type, shares, amount) => ({ date, time: '10:00:00', key: date + type, type, isin: 'XX0000000001', description: 'Test AG', shares, price: 0, amount, fee: 0, tax: 0 });
  const txs = [tx('2025-01-10', 'buy', 10, -1000), tx('2025-03-01', 'sell', 2, 300), tx('2025-09-01', 'sell', 2, 250), tx('2026-02-01', 'sell', 2, 280)];
  const pos = A.positions(txs);
  const r = R.realizedSummary(pos, '2026-06-15');
  assert.equal(Math.round(r.ytd), 80);        // 280 − 2 × 100
  assert.equal(Math.round(r.ytdPrev), 100);   // nur der Verkauf bis 15.06.2025
  assert.equal(Math.round(r.prevYear), 150);
  assert.equal(r.deltaPct !== null && r.deltaPct < 0, true);
});
test('investMatrix: Stufe 0 ohne Investition, 5 für den größten Monat, nach Rang', () => {
  const tx = (date, amount) => ({ date, time: '10:00:00', key: date, type: 'buy', isin: 'XX0000000001', shares: 1, price: 1, amount: -amount, fee: 0, tax: 0 });
  const m = R.investMatrix([tx('2026-01-05', 10), tx('2026-02-05', 20), tx('2026-03-05', 5000)], 'invested', '2026-06-15');
  const lv = m.rows[0].levels;
  assert.deepEqual([lv[3], lv[4]], [0, 0]);
  assert.equal(lv[2], 5); assert.ok(lv[0] < lv[1] && lv[1] < lv[2]);
});

test('payoutCalendar: Monatszahler ohne Vorjahresbuchung nutzt den Durchschnitt der letzten 6 Monate', () => {
  const base = { time: '10:00:00', isin: 'XX0000000009', description: 'Monats-ETF (Dist)', price: 0, fee: 0, tax: 0 };
  const txs = [{ ...base, key: 'b', date: '2026-04-01', type: 'buy', shares: 100, amount: -1000 }];
  [['2026-06-15', 10], ['2026-07-15', 12], ['2026-08-15', 14], ['2026-09-15', 10], ['2026-10-15', 12], ['2026-11-15', 14]]
    .forEach(([date, amount], i) => txs.push({ ...base, key: 'd' + i, date, type: 'distribution', shares: 0, amount }));
  const cal = R.payoutCalendar(txs, A.positions(txs), '2026-12-03');
  assert.equal(cal[0].ym, '2027-01');
  assert.equal(Math.round(cal[0].amount * 100) / 100, 12);      // Ø 12 € je 100 Stück
  assert.equal(cal[5].ym, '2027-06'); assert.equal(Math.round(cal[5].amount), 10);   // Vorjahresmonat hat Vorrang
  // kein Monatszahler: nur 3 Auszahlungen -> Januar bleibt leer
  const few = txs.filter((t) => t.type !== 'distribution' || ['2026-09-15', '2026-10-15', '2026-11-15'].includes(t.date));
  assert.equal(R.payoutCalendar(few, A.positions(few), '2026-12-03')[0].amount, 0);
});

import { parsePastedAnnounced, mergeAnnounced } from '../js/announced.js';
test('Angekündigte Dividenden: Zeilen prüfen, Fehler verständlich, nichts stillschweigend verwerfen', () => {
  const r = parsePastedAnnounced('IE00BK5BQT80 0,12 15.01.2027\nUS0378331005;0,26;2027-05-14\nXX 1 2027-01-01\nIE00BK5BQT80 abc 2027-02-01\nIE00BK5BQT80 0,1 2026-12-01\nDE0005933931 0,3 2027-03-01',
    { today: '2026-12-03', knownIsins: ['IE00BK5BQT80', 'US0378331005'] });
  assert.equal(r.total, 6); assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows[0], { isin: 'IE00BK5BQT80', date: '2027-01-15', ps: 0.12 });
  assert.equal(r.errors.length, 4); assert.equal(r.errorLines, 4);
  assert.match(r.errors.map((e) => e.msg).join('|'), /keine gültige ISIN/); assert.match(r.errors.map((e) => e.msg).join('|'), /nicht zu deinen aktuellen Positionen/);
  assert.match(r.errors.map((e) => e.msg).join('|'), /keine gültige Zahl/); assert.match(r.errors.map((e) => e.msg).join('|'), /nicht in der Zukunft/);
  assert.equal(parsePastedAnnounced('  ', {}).fatal.length, 1);
  const m = mergeAnnounced([{ isin: 'A', date: '2027-01-15', ps: 1 }, { isin: 'B', date: '2026-11-01', ps: 1 }], [{ isin: 'A', date: '2027-01-15', ps: 2 }], '2026-12-03');
  assert.deepEqual(m, [{ isin: 'A', date: '2027-01-15', ps: 2 }]);
  assert.deepEqual(sanitizeSettings({ announced: [{ isin: 'IE00BK5BQT80', date: '2027-01-15', ps: 0.1 }, { isin: 'x', date: '2027-01-15', ps: 1 }, { isin: 'IE00BK5BQT80', date: 'kaputt', ps: 1 }] }).announced, [{ isin: 'IE00BK5BQT80', date: '2027-01-15', ps: 0.1 }]);
});
test('payoutCalendar: bestätigt (gebucht im laufenden Monat, angekündigt) und geschätzt getrennt', () => {
  const base = { time: '10:00:00', price: 0, fee: 0, tax: 0 };
  const A1 = { ...base, isin: 'AA0000000001', description: 'Alpha' }, B1 = { ...base, isin: 'BB0000000002', description: 'Beta' };
  const txs = [
    { ...A1, key: '1', date: '2025-01-05', type: 'buy', shares: 10, amount: -100 }, { ...B1, key: '2', date: '2025-01-05', type: 'buy', shares: 10, amount: -100 },
    { ...A1, key: '3', date: '2025-12-10', type: 'dividend', shares: 0, amount: 10 },   // Vorjahr Dezember: 1,0 je Stück
    { ...B1, key: '4', date: '2025-12-12', type: 'dividend', shares: 0, amount: 20 },   // 2,0 je Stück
    { ...A1, key: '5', date: '2026-12-02', type: 'dividend', shares: 0, amount: 11 },   // Alpha im Dezember schon gebucht
    { ...A1, key: '6', date: '2026-01-15', type: 'dividend', shares: 0, amount: 5 },
  ];
  const cal = R.payoutCalendar(txs, A.positions(txs), '2026-12-03', 12, [{ isin: 'AA0000000001', date: '2027-01-20', ps: 0.8 }], { withCurrent: true });
  assert.equal(cal.length, 13); assert.equal(cal[0].ym, '2026-12'); assert.equal(cal[0].current, true);
  near(cal[0].confirmed, 11); near(cal[0].estimated, 20);    // Alpha gebucht; Beta nach Vorjahr (2,0 × 10)
  assert.equal(cal[1].ym, '2027-01'); near(cal[1].confirmed, 8); near(cal[1].estimated, 0);   // angekündigt ersetzt die Schätzung (5 € Vorjahr)
  near(cal[1].amount, 8);
  // ohne Ankündigung und ohne withCurrent: wie bisher
  const plain = R.payoutCalendar(txs, A.positions(txs), '2026-12-03', 12);
  assert.equal(plain[0].ym, '2027-01'); near(plain[0].estimated, 5); near(plain[0].confirmed, 0);
});
test('payoutCalendar: angekündigter Bruttobetrag wird mit der bisherigen Netto-Quote auf netto umgerechnet', () => {
  const base = { time: '10:00:00', price: 0, fee: 0 };
  const txs = [
    { ...base, key: '1', isin: 'AA0000000001', description: 'Alpha', date: '2025-01-05', type: 'buy', shares: 10, amount: -100, tax: 0 },
    { ...base, key: '2', isin: 'AA0000000001', description: 'Alpha', date: '2026-03-10', type: 'dividend', shares: 0, amount: 8, tax: 2 },   // brutto 10, netto 8 → Quote 0,8
  ];
  const cal = R.payoutCalendar(txs, A.positions(txs), '2026-12-03', 12, [{ isin: 'AA0000000001', date: '2027-03-12', ps: 1 }]);
  near(cal.find((c) => c.ym === '2027-03').confirmed, 1 * 10 * 0.8);
});
