import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseExport, parseDeNumber } from '../js/importer.js';
import * as A from '../js/analysis.js';
import { parsePriceCsv } from '../js/pricecsv.js';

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
  const d = A.distributions(tx);
  assert.equal(d.byYear[0].amount, 10.96); assert.equal(d.byYear[0].tax, 2.67);
  const c = A.cashflow(tx, 'month').find((m) => m.period === '2026-11');
  assert.equal(c.deposit, 1250); assert.equal(c.fees, 4.99); assert.equal(c.taxes, 2.67);
});
test('Marktwert mit Kurs', () => {
  const tx = parseExport(sample).rows;
  const pos = A.positions(tx, { US67066G1040: { price: 120 } });
  assert.equal(pos.find((p) => p.isin === 'US67066G1040').value, 1680);
});

test('Kurs-CSV: Beispiel, Fehler, fehlende Spalten', () => {
  const ok = parsePriceCsv(readFileSync(new URL('../beispieldaten/beispiel_kurse.csv', import.meta.url), 'utf8'), ['US67066G1040']);
  assert.equal(ok.rows.length, 2); assert.equal(ok.rows[0].price, 120.5); assert.match(ok.warnings[0], /IE00BK5BQT80/);
  const bad = parsePriceCsv('isin,price\nXX,5\nUS67066G1040,"1,2,3"\nUS67066G1040,0\n');
  assert.equal(bad.errors.length, 3); assert.equal(bad.rows.length, 0);
  assert.match(parsePriceCsv('isin,kurs\nUS67066G1040,5').fatal[0], /fehlen die Spalten: price/);
});
