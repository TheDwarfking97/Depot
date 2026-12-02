import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseExport, parseDeNumber } from '../js/importer.js';
import * as A from '../js/analysis.js';
import * as S from '../js/series.js';
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} !≈ ${b}`);

const sample = readFileSync(new URL('../beispieldaten/beispiel_export.csv', import.meta.url), 'utf8');

test('Zahlenformat', () => {
  assert.equal(parseDeNumber('1.715,34').value, 1715.34);
  assert.equal(parseDeNumber('-4,99').value, -4.99);
  assert.ok(parseDeNumber('5,921,364').error);
  assert.ok(parseDeNumber('').empty);
});
test('Beispieldatei: 5 gültige Zeilen, Sparplan-Zeile mit Fehlern', () => {
  const r = parseExport(sample);
  assert.equal(r.fatal.length, 0);
  assert.equal(r.rows.length, 5);
  assert.equal(r.errorLines, 1);
  assert.ok(r.errors.every((e) => e.line === 7));
  assert.deepEqual(r.errors.map((e) => e.col).sort(), ['amount', 'shares']);
});
test('Fehlende Spalten werden benannt', () => {
  const r = parseExport('date,type\n2026-01-01,Buy\n');
  assert.match(r.fatal[0], /fehlen die Spalten: .*isin/);
});
test('Leere Datei und falsches Trennzeichen', () => {
  assert.match(parseExport('').fatal[0], /leer/);
  assert.match(parseExport('a b c\n1 2 3').fatal[0], /falsche/);
});
test('Semikolon-Export wird erkannt', () => {
  const semi = sample.split('\r\n')[0].replace(/,/g, ';') + '\r\n';
  assert.match(parseExport(semi).fatal[0], /keine Buchungen/);
});
test('Analyse: Bestand, Realisiert, Cashflow, Ausschüttung', () => {
  const tx = parseExport(sample).rows;
  const pos = A.positions(tx);
  const nv = pos.find((p) => p.isin === 'US67066G1040');
  assert.equal(nv.shares, 14); assert.equal(nv.cost, 1623.16);
  const bat = pos.find((p) => p.isin === 'GB0002875804');
  assert.equal(bat.warning !== null, true); // Verkauf ohne Kauf im Export
  assert.equal(bat.realized, 0); // ohne bekannten Einstand kein Gewinn behauptet
  assert.equal(bat.distributions, 0);
  assert.equal(pos.find((p) => p.isin === 'IE0005AJA0P1').distributions, 10.96);
});
test('Marktwert mit Kurs', () => {
  const tx = parseExport(sample).rows;
  const pos = A.positions(tx, { US67066G1040: { price: 120 } });
  assert.equal(pos.find((p) => p.isin === 'US67066G1040').value, 1680);
});

import { summarizeErrors, typeOf } from '../js/importer.js';
const HEAD = 'date,time,status,reference,description,assetType,type,isin,shares,price,amount,fee,tax,currency\r\n';
test('Cash Transfer In/Out und Security transfer werden erkannt', () => {
  const csv = HEAD
    + '2026-01-02,1:00:00,Executed,,,Cash,Cash Transfer In,,,,"500,00","0,00",,EUR\r\n'
    + '2026-01-03,1:00:00,Executed,,,Cash,Cash Transfer Out,,,,"-200,00","0,00",,EUR\r\n'
    + '2026-01-04,1:00:00,Executed,,ETF A,Security,Security transfer,IE00BK5BQT80,"10","100,00",,,,EUR\r\n'
    + '2026-01-05,1:00:00,Executed,,ETF A,Security,security transfer,IE00BK5BQT80,"-4",,,,,EUR\r\n';
  const r = parseExport(csv);
  assert.equal(r.errors.length, 0);
  assert.deepEqual(r.rows.map((x) => x.type), ['deposit', 'withdrawal', 'transferIn', 'transferOut']);
  assert.equal(r.rows[3].shares, 4); assert.equal(r.rows[3].amount, 0);
  assert.match(r.warnings.at(-1), /2 Depotübertrag.*nicht mitgerechnet/);
  assert.equal(typeOf('CASH TRANSFER IN'), 'deposit');
  const pos = A.positions(r.rows)[0];
  assert.equal(pos.shares, 6); assert.equal(pos.cost, 600); assert.equal(pos.realized, 0);
  const s = S.buildSeries(r.rows, { IE00BK5BQT80: { points: [['2026-01-04', 100], ['2026-01-05', 110]] } });
  near(s.total.index.at(-1), 110, 1e-6); // +10 % trotz Ein-/Auslieferung (Zahlungsströme neutral)
});
test('Depotübertrag ohne Stückzahl und gruppierte Typfehler', () => {
  const bad = parseExport(HEAD + '2026-01-04,1:00:00,Executed,,X,Security,Security transfer,IE00BK5BQT80,,,,,,EUR\r\n'
    + '2026-01-04,1:00:00,Executed,,,Cash,Foo,,,,"1,00",,,EUR\r\n2026-01-05,1:00:00,Executed,,,Cash,Foo,,,,"1,00",,,EUR\r\n');
  assert.ok(bad.errors.some((e) => e.col === 'shares' && /Depotübertrag/.test(e.msg)));
  const sum = summarizeErrors(bad.errors);
  assert.ok(sum.shown.some((l) => /„Foo“ in 2 Zeile\(n\)/.test(l)));
  assert.equal(sum.more, 0);
});

import { fundIsins } from '../js/weights.js';
import * as R2 from '../js/reports.js';
test('Typen aus dem Scalable-Export: Taxes und Corporate action werden erkannt (erfundene Werte)', () => {
  const csv = HEAD
    + '2024-01-02,12:00:00,Executed,,US0000000001,Security,Corporate action,US0000000001,"0,5","0,00","0,00",,,EUR\r\n'
    + '2024-02-03,12:00:00,Executed,,SPIN CORP,Security,Corporate action,US0000000001,"-0,5","0,00","0,00",,,EUR\r\n'
    + '2024-02-03,12:00:00,Executed,,SPIN CORP,Security,Corporate action,US0000000001,"0,5","0,00","0,00",,,EUR\r\n'
    + '2024-03-03,1:00:00,Executed,,,Cash,Taxes,,,,"10,00","0,00",,EUR\r\n'
    + '2024-04-10,1:00:00,Executed,,,Cash,Taxes,,,,"-2,00","0,00",,EUR\r\n';
  const r = parseExport(csv);
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.deepEqual(r.rows.map((x) => x.type).sort(), ['tax', 'tax', 'transferIn', 'transferIn', 'transferOut']);
  assert.ok(r.rows.filter((x) => x.corp).length === 3);
  assert.match(r.warnings.join(' '), /3 Kapitalmaßnahme/); assert.ok(!/Depotübertrag/.test(r.warnings.join(' ')));
  const pos = A.positions(r.rows)[0];
  assert.equal(pos.shares, 0.5); assert.equal(pos.cost, 0);          // Abspaltung: Bestand ja, Einstand 0
  // Steuern vorzeichenrichtig: +10 Erstattung, −2 gezahlt
  assert.ok(Math.abs(R2.sumRange(r.rows, 'tax', '2020-01-01', '2025-01-01') - (2 - 10)) < 1e-9);
});
test('Auszahlungen: ETF = Ausschüttung, Aktie = Dividende, manuelle Zuordnung gewinnt', () => {
  const txs = [
    { isin: 'IE00BK5BQT80', description: 'Vanguard FTSE All-World (Acc)' }, { isin: 'US0378331005', description: 'Apple' },
    { isin: 'US0378331005', description: 'Apple Inc' }, { isin: 'IE000S9YS762', description: 'Linde' },
  ];
  assert.deepEqual([...fundIsins(txs)].sort(), ['IE00BK5BQT80']);
  assert.deepEqual([...fundIsins(txs, { 'IE00BK5BQT80': 'Aktie', IE000S9YS762: 'ETF' })].sort(), ['IE000S9YS762']);
});
