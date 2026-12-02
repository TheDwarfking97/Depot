import test from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../js/analysis.js';
import * as S from '../js/series.js';
import * as R from '../js/reports.js';
import { weights, concentration, DIMENSIONS, UNASSIGNED } from '../js/weights.js';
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
  const cal = R.payoutCalendar(t, ['AAA'], '2026-06-15', 6);
  assert.equal(cal.length, 6); assert.deepEqual(cal.map((c) => c.ym), ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  near(cal[5].amount, 31); assert.deepEqual(cal[5].names, ['X']); assert.equal(cal[2].amount, 0); // BBB nicht gehalten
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
    settings: { id: 'main', theme: 'dark', classMap: { AAA: 'ETF' }, customClasses: ['X'], savingsPaidIn: false, benchmarks: { ftse: 'IE00BK5BQT80', dax: 'kaputt' }, apiKey: 'GEHEIM' } };
  const file = JSON.stringify(buildBackup(data, new Date('2026-12-02T10:00:00Z')));
  assert.ok(!file.includes('"id":"main"'));
  const r = validateBackup(file);
  assert.ok(r.ok); assert.deepEqual(r.counts, { transactions: 1, history: 1, points: 1, briefings: 0 });
  assert.equal(r.data.settings.theme, 'dark'); assert.equal(r.data.settings.savingsPaidIn, false); assert.equal(r.data.settings.benchmarks.dax, 'DE0005933931');
  assert.ok(!('apiKey' in r.data.settings));
  assert.match(validateBackup('kein json').errors[0], /keine gültige JSON/);
  assert.match(validateBackup('{"a":1}').errors[0], /keine Sicherung der Depot-App/);
  assert.match(validateBackup('{"app":"depot","version":9,"transactions":[],"history":[]}').errors[0], /neueren App-Version/);
  const bad = validateBackup(JSON.stringify({ app: 'depot', version: 1, transactions: [{ key: 'a', date: '2026-13', type: 'x', amount: 1 }, { key: 'a', date: '2026-01-01', type: 'x', amount: 'b' }], history: [{ id: 'A', points: [['2026-01-01', -1]] }] }));
  assert.ok(!bad.ok); assert.ok(bad.errors.some((e) => /Buchung 1: ungültiges Datum/.test(e))); assert.ok(bad.errors.some((e) => /Kursreihe 1/.test(e)));
  assert.deepEqual(sanitizeSettings({ goal: { target: 'x' } }).goal, { target: 0, rate: 0.05, monthly: null });
});

import { validateBriefing, checkBriefing, mergeBriefings, positionsListText, isStale } from '../js/briefing.js';
import { readFileSync } from 'node:fs';
const sample = readFileSync(new URL('../beispieldaten/beispiel_briefing.json', import.meta.url), 'utf8');

test('Briefing: Beispieldatei ist gültig und wird aufbereitet', () => {
  const r = validateBriefing(sample, '2026-12-05');
  assert.ok(r.ok, r.errors.join('|'));
  assert.deepEqual(r.counts, { holdings: 2, items: 1, calendar: 2, decisions: 1 });
  assert.equal(r.data.id, '2026-12-05'); assert.equal(r.data.calendar[1].isin, '');
  assert.equal(r.data.decisions[0].source, 'https://example.org/zinsentscheid');
});

test('Briefing: verständliche Fehler statt stillschweigendem Verwerfen', () => {
  assert.match(validateBriefing('kein json').errors[0], /keine gültige JSON/);
  assert.match(validateBriefing('{"a":1}').errors[0], /Kennung „depot-briefing“/);
  assert.match(validateBriefing('{"app":"depot-briefing","version":9}').errors[0], /neueren Version/);
  const j = JSON.parse(sample);
  const bad = (f) => { const c = structuredClone(j); f(c); return checkBriefing(c, '2026-12-05'); };
  assert.ok(bad((c) => { c.decisions[0].source = 'javascript:alert(1)'; }).errors.some((e) => /Link.*ungültig/.test(e)));
  assert.ok(bad((c) => { c.holdings[0].items[0].source = 'ftp://x.example'; }).errors.some((e) => /Link/.test(e)));
  assert.ok(bad((c) => { c.created = '2026-13-40'; }).errors.some((e) => /Erstellungsdatum/.test(e)));
  assert.ok(bad((c) => { c.created = '2027-01-30'; }).errors.some((e) => /in der Zukunft/.test(e)));
  assert.ok(bad((c) => { c.holdings[0].isin = 'XYZ'; }).errors.some((e) => /Wert 1.*keine gültige ISIN/.test(e)));
  assert.ok(bad((c) => { c.calendar[0].isin = 'kaputt'; }).errors.some((e) => /Termin 1/.test(e)));
  assert.ok(bad((c) => { c.calendar[0].date = '2026-02-30'; }).errors.some((e) => /Termin 1: ungültiges Datum/.test(e)));
  assert.ok(bad((c) => { c.holdings[0].items[0].headline = 'x'.repeat(300); }).errors.some((e) => /zu lang/.test(e)));
  assert.ok(bad((c) => { c.decisions = 'nein'; }).errors.some((e) => /muss eine Liste sein/.test(e)));
  assert.ok(bad((c) => { c.market = {}; c.decisions = []; c.calendar = []; c.holdings = []; }).errors.some((e) => /keine Inhalte/.test(e)));
  assert.ok(bad((c) => { c.decisions = Array(14).fill({ date: 'x', title: 'a' }); }).errors.at(-1).includes('weitere Fehler'));
});

test('Briefing: Texte bleiben Daten (kein HTML-Umbau), Sortierung, Alter, Positionsliste', () => {
  const j = JSON.parse(sample); j.holdings[0].name = '<img src=x onerror=alert(1)>';
  assert.equal(checkBriefing(j, '2026-12-05').data.holdings[0].name, '<img src=x onerror=alert(1)>');   // unverändert, Anzeige maskiert
  const mk = (d) => ({ id: d, created: d });
  const m = mergeBriefings([mk('2026-11-21'), mk('2026-11-28')], mk('2026-12-05'), 2);
  assert.deepEqual(m.kept.map((b) => b.id), ['2026-12-05', '2026-11-28']); assert.deepEqual(m.dropped.map((b) => b.id), ['2026-11-21']);
  assert.deepEqual(mergeBriefings([mk('2026-12-05')], mk('2026-12-05')).kept.length, 1);          // gleicher Tag ersetzt
  assert.equal(isStale(mk('2026-11-20'), '2026-12-05'), true); assert.equal(isStale(mk('2026-11-30'), '2026-12-05'), false);
  const txt = positionsListText([{ isin: 'B', name: 'Zeta', shares: 1 }, { isin: 'A', name: 'Alpha', shares: 2 }, { isin: 'C', name: 'Alt', shares: 0 }]);
  assert.equal(txt, 'Aktuelle Positionen (ISIN;Name):\nA;Alpha\nB;Zeta');
});

test('Sicherung enthält Briefings, prüft sie und akzeptiert alte Sicherungen ohne Briefings', () => {
  const b = checkBriefing(JSON.parse(sample), '2026-12-05').data;
  const data = { transactions: [], history: [], settings: { id: 'main' }, briefings: [b] };
  const r = validateBackup(JSON.stringify(buildBackup(data)));
  assert.ok(r.ok, r.errors.join('|')); assert.equal(r.counts.briefings, 1); assert.equal(r.data.briefings[0].id, '2026-12-05');
  const old = JSON.parse(JSON.stringify(buildBackup(data))); delete old.briefings;
  assert.equal(validateBackup(JSON.stringify(old)).counts.briefings, 0);
  const broken = JSON.parse(JSON.stringify(buildBackup(data))); broken.briefings[0].decisions[0].source = 'javascript:x';
  const bad = validateBackup(JSON.stringify(broken)); assert.ok(!bad.ok); assert.match(bad.errors[0], /Briefing 1:.*Link/);
});
