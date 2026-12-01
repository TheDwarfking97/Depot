import { parseCsv } from './csv.js';
import { parseDeNumber } from './importer.js';

// Kurs-CSV: Pflichtspalten isin, price; optional date (JJJJ-MM-TT) und currency (nur EUR).
export const PRICE_REQUIRED = ['isin', 'price'];
const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

export function parsePriceCsv(text, knownIsins = []) {
  const res = { fatal: [], warnings: [], errors: [], rows: [], total: 0 };
  if (!text || !text.trim()) { res.fatal.push('Die Datei ist leer.'); return res; }
  const parsed = parseCsv(text);
  if (parsed.unterminatedQuote) { res.fatal.push('Die Datei ist beschädigt: Ein Anführungszeichen wird nie geschlossen.'); return res; }
  const [head, ...body] = parsed.rows;
  const header = (head?.cells ?? []).map((h) => h.trim());
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const missing = PRICE_REQUIRED.filter((c) => !(c in idx));
  if (missing.length) {
    res.fatal.push(`Es fehlen die Spalten: ${missing.join(', ')}. Gefunden wurden: ${header.join(', ') || '(keine)'}. Erwartet: isin, price (optional: date, currency).`);
    return res;
  }
  if (!body.length) { res.fatal.push('Die Datei enthält nur eine Kopfzeile, aber keine Kurse.'); return res; }
  res.total = body.length;
  const byIsin = new Map(), known = new Set(knownIsins);
  for (const { line, cells } of body) {
    const get = (c) => (c in idx ? (cells[idx[c]] ?? '').trim() : '');
    const errs = [], err = (col, msg) => errs.push({ line, col, value: get(col), msg });
    if (cells.length !== header.length) errs.push({ line, col: null, value: '', msg: `Zeile hat ${cells.length} statt ${header.length} Spalten.` });
    const isin = get('isin').toUpperCase();
    if (!ISIN.test(isin)) err('isin', `„${get('isin')}“ ist keine gültige ISIN (12 Zeichen, z. B. IE00BK5BQT80).`);
    const p = parseDeNumber(get('price'));
    if (p.empty) err('price', 'Kurs fehlt.');
    else if (p.error) err('price', `„${get('price')}“ ist keine gültige Zahl (erwartet z. B. 123,45).`);
    else if (!(p.value > 0)) err('price', 'Der Kurs muss größer als 0 sein.');
    const date = get('date');
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) err('date', `„${date}“ ist kein gültiges Datum (erwartet JJJJ-MM-TT).`);
    const cur = get('currency');
    if (cur && cur !== 'EUR') err('currency', `Währung „${cur}“ wird nicht unterstützt (nur EUR).`);
    if (errs.length) { res.errors.push(...errs); continue; }
    if (byIsin.has(isin)) res.warnings.push(`Zeile ${line}: ISIN ${isin} kommt mehrfach vor – der letzte Kurs gilt.`);
    byIsin.set(isin, { isin, price: p.value, ts: date ? Date.parse(`${date}T12:00:00Z`) : Date.now(), source: 'csv' });
  }
  res.rows = [...byIsin.values()];
  res.errorLines = new Set(res.errors.map((e) => e.line)).size;
  const unknown = res.rows.filter((r) => !known.has(r.isin)).map((r) => r.isin);
  if (knownIsins.length && unknown.length) res.warnings.push(`Kein Bestand zu: ${unknown.join(', ')} (wird trotzdem gespeichert).`);
  return res;
}
