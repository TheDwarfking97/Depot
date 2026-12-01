import { parseCsv } from './csv.js';
import { parseDeNumber } from './importer.js';
import { ISIN_RE } from './history.js';

// Kurse: Pflichtspalten isin, price; optional date (JJJJ-MM-TT) und currency (nur EUR).
// Mehrere Zeilen je ISIN (verschiedene Tage) sind erlaubt und füllen die Historie.
export const PRICE_REQUIRED = ['isin', 'price'];

const validDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

// entries: [{line, isin, priceRaw, dateRaw, currency}] -> geprüftes Ergebnis
function validate(entries, { defaultDate, today, knownIsins = [] }, res) {
  const byKey = new Map(), known = new Set(knownIsins);
  for (const e of entries) {
    const errs = [], err = (col, value, msg) => errs.push({ line: e.line, col, value, msg });
    const isin = e.isin.trim().toUpperCase();
    if (!ISIN_RE.test(isin)) err('isin', e.isin, `„${e.isin}“ ist keine gültige ISIN (12 Zeichen, z. B. IE00BK5BQT80).`);
    const p = parseDeNumber(e.priceRaw);
    if (p.empty) err('price', e.priceRaw, 'Kurs fehlt.');
    else if (p.error) err('price', e.priceRaw, `„${e.priceRaw}“ ist keine gültige Zahl (erwartet z. B. 123,45).`);
    else if (!(p.value > 0)) err('price', e.priceRaw, 'Der Kurs muss größer als 0 sein.');
    const date = (e.dateRaw ?? '').trim() || defaultDate;
    if (!date) err('date', '', 'Datum fehlt.');
    else if (!validDate(date)) err('date', date, `„${date}“ ist kein gültiges Datum (erwartet JJJJ-MM-TT).`);
    else if (today && date > today) err('date', date, `Das Datum ${date} liegt in der Zukunft.`);
    if (e.currency && e.currency.trim() && e.currency.trim() !== 'EUR') err('currency', e.currency, `Währung „${e.currency}“ wird nicht unterstützt (nur EUR).`);
    if (errs.length) { res.errors.push(...errs); continue; }
    const key = `${isin}|${date}`;
    if (byKey.has(key)) res.warnings.push(`Zeile ${e.line}: ${isin} am ${date} kommt mehrfach vor – der letzte Kurs gilt.`);
    byKey.set(key, { isin, date, price: p.value });
  }
  res.rows = [...byKey.values()].sort((a, b) => a.isin.localeCompare(b.isin) || a.date.localeCompare(b.date));
  res.errorLines = new Set(res.errors.map((x) => x.line)).size;
  const unknown = [...new Set(res.rows.map((r) => r.isin))].filter((i) => !known.has(i));
  if (knownIsins.length && unknown.length) res.warnings.push(`Weder Position noch Benchmark: ${unknown.join(', ')} (wird trotzdem gespeichert).`);
  return res;
}
const fresh = () => ({ fatal: [], warnings: [], errors: [], rows: [], total: 0 });

export function parsePriceCsv(text, opts = {}) {
  const res = fresh();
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
  const get = (cells, c) => (c in idx ? (cells[idx[c]] ?? '').trim() : '');
  const entries = [];
  for (const { line, cells } of body) {
    if (cells.length !== header.length) { res.errors.push({ line, col: null, value: '', msg: `Zeile hat ${cells.length} statt ${header.length} Spalten.` }); continue; }
    entries.push({ line, isin: get(cells, 'isin'), priceRaw: get(cells, 'price'), dateRaw: get(cells, 'date'), currency: get(cells, 'currency') });
  }
  return validate(entries, opts, res);
}

// Eingefügter Text: je Zeile "ISIN Kurs [Datum]", getrennt durch Leerzeichen, Tab, ; oder =. Datum JJJJ-MM-TT oder TT.MM.JJJJ.
export function parsePastedPrices(text, opts = {}) {
  const res = fresh();
  const lines = String(text ?? '').split(/\r?\n/).map((l, i) => ({ line: i + 1, t: l.trim() })).filter((l) => l.t);
  if (!lines.length) { res.fatal.push('Es wurde nichts eingefügt.'); return res; }
  res.total = lines.length;
  const entries = [];
  for (const { line, t } of lines) {
    const tok = t.split(/[\s;=]+/).filter(Boolean);
    if (tok.length < 2) { res.errors.push({ line, col: null, value: t, msg: `„${t}“ hat zu wenige Angaben (erwartet: ISIN Kurs [Datum]).` }); continue; }
    let dateRaw = tok[2] ?? '';
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(dateRaw);
    if (m) dateRaw = `${m[3]}-${m[2]}-${m[1]}`;
    entries.push({ line, isin: tok[0], priceRaw: tok[1], dateRaw, currency: '' });
  }
  return validate(entries, opts, res);
}
