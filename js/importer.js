import { parseCsv } from './csv.js';

export const REQUIRED = ['date', 'status', 'description', 'type', 'isin', 'shares', 'price', 'amount', 'fee', 'tax', 'currency'];
export const OPTIONAL = ['time', 'reference', 'assetType'];
export const KNOWN_TYPES = {
  'Buy': 'buy', 'Sell': 'sell', 'Savings plan': 'buy',
  'Distribution': 'distribution', 'Dividend': 'distribution',
  'Deposit': 'deposit', 'Withdrawal': 'withdrawal',
  'Fee': 'fee', 'Tax': 'tax', 'Interest': 'interest',
};
const TRADE = new Set(['buy', 'sell']);

// Deutsches Zahlenformat: Dezimalkomma, Punkt als Tausendertrenner. Streng, damit "5,921,364" auffällt.
export function parseDeNumber(s) {
  const t = String(s ?? '').trim();
  if (t === '') return { empty: true };
  if (!/^-?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(t)) return { error: true };
  return { value: Number(t.replace(/\./g, '').replace(',', '.')) };
}

function validDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
const validTime = (s) => /^([01]?\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(s);
const normTime = (s) => (s ? s.padStart(8, '0') : '00:00:00');

export function parseExport(text) {
  const res = { fatal: [], warnings: [], errors: [], rows: [], skipped: 0, delimiter: null, total: 0 };
  if (!text || !text.trim()) { res.fatal.push('Die Datei ist leer.'); return res; }
  const parsed = parseCsv(text);
  res.delimiter = parsed.delimiter;
  if (parsed.unterminatedQuote) { res.fatal.push('Die Datei ist beschädigt: Ein Anführungszeichen wird nie geschlossen.'); return res; }
  const [head, ...body] = parsed.rows;
  if (!head) { res.fatal.push('Die Datei enthält keine Kopfzeile.'); return res; }
  const header = head.cells.map((h) => h.trim());
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const missing = REQUIRED.filter((c) => !(c in idx));
  if (missing.length) {
    res.fatal.push(`Es fehlen die Spalten: ${missing.join(', ')}. Gefunden wurden: ${header.join(', ') || '(keine)'}.` +
      (header.length <= 1 ? ' Vermutlich wurde das falsche Trennzeichen oder eine falsche Datei gewählt.' : ''));
    return res;
  }
  const known = new Set([...REQUIRED, ...OPTIONAL]);
  const extra = header.filter((h) => !known.has(h));
  if (extra.length) res.warnings.push(`Unbekannte Spalten werden ignoriert: ${extra.join(', ')}.`);
  if (!body.length) { res.fatal.push('Die Datei enthält nur eine Kopfzeile, aber keine Buchungen.'); return res; }

  const seen = new Map();
  res.total = body.length;
  for (const { line, cells } of body) {
    const get = (c) => (c in idx ? (cells[idx[c]] ?? '').trim() : '');
    const errs = [];
    const err = (col, msg) => errs.push({ line, col, value: get(col), msg });
    if (cells.length !== header.length) {
      errs.push({ line, col: null, value: '', msg: `Zeile hat ${cells.length} statt ${header.length} Spalten.` });
    }
    const status = get('status');
    if (status && status !== 'Executed') { res.skipped++; continue; }
    if (!status) err('status', 'Status fehlt.');
    const date = get('date');
    if (!validDate(date)) err('date', `„${date}“ ist kein gültiges Datum (erwartet JJJJ-MM-TT).`);
    const time = get('time');
    if (time && !validTime(time)) err('time', `„${time}“ ist keine gültige Uhrzeit (erwartet H:MM:SS).`);
    const typeRaw = get('type');
    const type = KNOWN_TYPES[typeRaw];
    if (!type) err('type', `Unbekannter Buchungstyp „${typeRaw}“.`);
    const nums = {};
    for (const c of ['shares', 'price', 'amount', 'fee', 'tax']) {
      const r = parseDeNumber(get(c));
      if (r.error) err(c, `„${get(c)}“ ist keine gültige Zahl (erwartet z. B. 1.234,56).`);
      nums[c] = r.empty ? null : r.value;
    }
    if (nums.amount === null && !errs.some((e) => e.col === 'amount')) err('amount', 'Betrag fehlt.');
    const currency = get('currency');
    if (currency !== 'EUR') err('currency', `Währung „${currency}“ wird nicht unterstützt (nur EUR).`);
    if (type && TRADE.has(type)) {
      if (!get('isin')) err('isin', 'ISIN fehlt bei einer Wertpapier-Order.');
      if (nums.shares === null && !errs.some((e) => e.col === 'shares')) err('shares', 'Stückzahl fehlt bei einer Wertpapier-Order.');
      if (type === 'buy' && nums.amount > 0) err('amount', 'Kauf mit positivem Betrag ist unplausibel.');
      if (type === 'sell' && nums.amount < 0) err('amount', 'Verkauf mit negativem Betrag ist unplausibel.');
      if (nums.shares !== null && nums.price !== null && nums.amount !== null && !errs.length) {
        const expected = nums.shares * nums.price;
        if (Math.abs(Math.abs(nums.amount) - expected) > Math.max(1, expected * 0.01))
          errs.push({ line, col: 'amount', value: get('amount'), msg: `Betrag passt nicht zu Stückzahl × Kurs (≈ ${expected.toFixed(2)}).` });
      }
    }
    if (errs.length) { res.errors.push(...errs); continue; }
    const base = [date, normTime(time), type, get('isin'), get('reference'), get('description'), nums.shares, nums.amount].join('|');
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    res.rows.push({
      key: `${base}#${n}`, date, time: normTime(time), type, typeRaw, description: get('description'),
      isin: get('isin'), reference: get('reference'), assetType: get('assetType'),
      shares: nums.shares, price: nums.price, amount: nums.amount, fee: nums.fee ?? 0, tax: nums.tax ?? 0, currency,
    });
  }
  res.errorLines = new Set(res.errors.map((e) => e.line)).size;
  return res;
}

export function formatError(e) {
  return `Zeile ${e.line}${e.col ? `, Spalte „${e.col}“` : ''}: ${e.msg}`;
}
