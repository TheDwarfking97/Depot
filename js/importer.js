import { parseCsv } from './csv.js';

export const REQUIRED = ['date', 'status', 'description', 'type', 'isin', 'shares', 'price', 'amount', 'fee', 'tax', 'currency'];
export const OPTIONAL = ['time', 'reference', 'assetType'];
export const KNOWN_TYPES = {
  'Buy': 'buy', 'Sell': 'sell', 'Savings plan': 'buy',
  'Distribution': 'distribution', 'Dividend': 'dividend',
  'Deposit': 'deposit', 'Withdrawal': 'withdrawal',
  'Fee': 'fee', 'Tax': 'tax', 'Taxes': 'tax', 'Interest': 'interest', // Taxes: positiver Betrag = Erstattung, negativer = gezahlt
  'Cash Transfer In': 'deposit', 'Cash Transfer Out': 'withdrawal',
  // Depotübertrag: Richtung folgt aus dem Vorzeichen der Stückzahl (+ Einlieferung, − Auslieferung)
  'Security transfer': 'securityTransfer',
  // Kapitalmaßnahme (z. B. Abspaltung, Split): ändert den Bestand ohne Zahlung, wird immer mitgerechnet
  'Corporate action': 'securityTransfer',
};
const LOOKUP = new Map(Object.entries(KNOWN_TYPES).map(([k, v]) => [k.toLowerCase(), v]));
export const typeOf = (raw) => LOOKUP.get(String(raw ?? '').trim().toLowerCase());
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
  let transfers = 0, corps = 0;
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
    let type = typeOf(typeRaw);
    const isTransfer = type === 'securityTransfer', isCorp = isTransfer && /corporate action/i.test(typeRaw);
    if (!type) err('type', `Unbekannter Buchungstyp „${typeRaw}“.`);
    const nums = {};
    for (const c of ['shares', 'price', 'amount', 'fee', 'tax']) {
      const r = parseDeNumber(get(c));
      if (r.error) err(c, `„${get(c)}“ ist keine gültige Zahl (erwartet z. B. 1.234,56).`);
      nums[c] = r.empty ? null : r.value;
    }
    if (nums.amount === null && !isTransfer && !errs.some((e) => e.col === 'amount')) err('amount', 'Betrag fehlt.');
    if (isTransfer) {
      if (!get('isin')) err('isin', 'ISIN fehlt bei einem Depotübertrag.');
      if (nums.shares === null && !errs.some((e) => e.col === 'shares')) err('shares', 'Stückzahl fehlt bei einem Depotübertrag.');
      else if (nums.shares === 0) err('shares', 'Stückzahl 0 bei einem Depotübertrag.');
      else if (nums.shares !== null) { type = nums.shares < 0 ? 'transferOut' : 'transferIn'; nums.shares = Math.abs(nums.shares); if (isCorp) corps++; else transfers++; }
    }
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
      isin: get('isin'), corp: isCorp || undefined, reference: get('reference'), assetType: get('assetType'),
      shares: nums.shares, price: nums.price, amount: nums.amount ?? 0, fee: nums.fee ?? 0, tax: nums.tax ?? 0, currency,
    });
  }
  res.errorLines = new Set(res.errors.map((e) => e.line)).size;
  if (transfers) res.warnings.push(`${transfers} Depotübertrag/-überträge erkannt. Sie werden standardmäßig nicht mitgerechnet, weil die ursprünglichen Käufe meist schon in der Historie stehen (Einstellung unter „Import“ → Depotüberträge).`);
  if (corps) res.warnings.push(`${corps} Kapitalmaßnahme(n) erkannt (z. B. Abspaltung oder Split): Der Bestand wird angepasst, der Einstand ist 0 €, weil keine Zahlung fließt.`);
  return res;
}

// Fasst Typfehler je Wert zusammen („… in 12 Zeilen“), damit die Liste lesbar bleibt.
export function summarizeErrors(errors, limit = 20) {
  const groups = new Map(), singles = [];
  for (const e of errors) {
    if (e.col === 'type') groups.set(e.value, [...(groups.get(e.value) ?? []), e.line]);
    else singles.push(formatError(e));
  }
  const out = [...groups].map(([v, ls]) => `Unbekannter Buchungstyp „${v}“ in ${ls.length} Zeile(n), z. B. Zeile ${ls.slice(0, 3).join(', ')}.`).concat(singles);
  return { shown: out.slice(0, limit), more: Math.max(out.length - limit, 0) };
}

export function formatError(e) {
  return `Zeile ${e.line}${e.col ? `, Spalte „${e.col}“` : ''}: ${e.msg}`;
}
