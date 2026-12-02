// Auswertungen für Erträge und Investitionen. Reine Funktionen.
import { addDays, addMonths } from './series.js';

export const CATEGORIES = {
  income: { label: 'Erträge', f: (t) => (t.type === 'dividend' || t.type === 'distribution' ? t.amount : 0) },
  dividend: { label: 'Dividenden', f: (t) => (t.type === 'dividend' ? t.amount : 0) },
  distribution: { label: 'Ausschüttungen', f: (t) => (t.type === 'distribution' ? t.amount : 0) },
  interest: { label: 'Zinsen', f: (t) => (t.type === 'interest' ? t.amount : 0) },
  fee: { label: 'Gebühren', f: (t) => (t.type === 'fee' ? Math.abs(t.amount) : 0) + Math.abs(t.fee || 0) },
  tax: { label: 'Steuern', f: (t) => (t.type === 'tax' ? -t.amount : 0) + Math.abs(t.tax || 0) }, // Buchung „Taxes“: Betrag < 0 = gezahlt, > 0 = Erstattung
};

export function sumRange(txs, cat, from, to) {
  const f = CATEGORIES[cat].f;
  let s = 0;
  for (const t of txs) if (t.date >= from && t.date <= to) s += f(t);
  return s;
}

export function sameDayLastYear(d) {
  const [y, m, dd] = d.split('-');
  return `${Number(y) - 1}-${m}-${m === '02' && dd === '29' ? '28' : dd}`;
}

// Laufendes Jahr bis heute, gleicher Zeitraum im Vorjahr und gesamtes Vorjahr.
export function ytdSummary(txs, cat, today) {
  const y = Number(today.slice(0, 4));
  const ytd = sumRange(txs, cat, `${y}-01-01`, today);
  const ytdPrev = sumRange(txs, cat, `${y - 1}-01-01`, sameDayLastYear(today));
  return { ytd, ytdPrev, prevYear: sumRange(txs, cat, `${y - 1}-01-01`, `${y - 1}-12-31`), deltaPct: ytdPrev > 0 ? ytd / ytdPrev - 1 : null };
}

// 12 Monate: laufendes Jahr (null für künftige Monate) gegen Vorjahr.
export function monthlyComparison(txs, cat, today) {
  const f = CATEGORIES[cat].f, y = Number(today.slice(0, 4)), curM = Number(today.slice(5, 7));
  const cur = Array(12).fill(0), prev = Array(12).fill(0);
  for (const t of txs) {
    const ty = Number(t.date.slice(0, 4)), m = Number(t.date.slice(5, 7)) - 1;
    if (ty === y) cur[m] += f(t); else if (ty === y - 1) prev[m] += f(t);
  }
  return { year: y, cur: cur.map((v, i) => (i < curM ? v : null)), prev };
}

const isSavings = (t) => t.type === 'buy' && String(t.typeRaw).toLowerCase() === 'savings plan';
// Eingezahlt = Einzahlungen + (optional) Sparplan-Beiträge − Auszahlungen; Investiert = alle Käufe − alle Verkäufe.
// savingsPaidIn=false, wenn Sparplan-Käufe schon über Cash Transfers/Einzahlungen finanziert und dort gezählt sind.
export function metricFns(opts = {}) {
  const sp = opts.savingsPaidIn !== false;
  return {
    paidIn: { label: 'Eingezahlt', f: (t) => (t.type === 'deposit' ? t.amount : t.type === 'withdrawal' ? -Math.abs(t.amount) : sp && isSavings(t) ? -t.amount + t.fee : 0) },
    invested: { label: 'Investiert', f: (t) => (t.type === 'buy' ? -t.amount + t.fee : t.type === 'sell' ? -(t.amount - t.fee) : 0) },
  };
}
export const MATRIX_METRICS = metricFns();

// Woraus sich „Eingezahlt“ zusammensetzt (je Buchungstyp), zur Plausibilitätsprüfung.
export function paidInBreakdown(txs, today) {
  const rows = new Map();
  const add = (label, amount) => { const r = rows.get(label) ?? { label, amount: 0, count: 0 }; r.amount += amount; r.count++; rows.set(label, r); };
  for (const t of txs) {
    if (t.date > today) continue;
    if (t.type === 'deposit') add(t.typeRaw || 'Einzahlung', t.amount);
    else if (t.type === 'withdrawal') add(t.typeRaw || 'Auszahlung', -Math.abs(t.amount));
    else if (isSavings(t)) add('Sparplan-Käufe', -t.amount + t.fee);
  }
  return [...rows.values()].sort((a, b) => b.amount - a.amount);
}

// Zeilen = Jahre (neuestes oben), Spalten = Monate. Level 0..4 für die Farbabstufung.
export function investMatrix(txs, metric, today, opts = {}) {
  const f = metricFns(opts)[metric].f, y1 = Number(today.slice(0, 4)), curM = Number(today.slice(5, 7));
  const y0 = txs.length ? Math.min(...txs.map((t) => Number(t.date.slice(0, 4)))) : y1;
  const sums = {};
  for (let y = y0; y <= y1; y++) sums[y] = Array(12).fill(0);
  for (const t of txs) { const y = Number(t.date.slice(0, 4)); if (sums[y]) sums[y][Number(t.date.slice(5, 7)) - 1] += f(t); }
  let max = 0;
  const rows = [];
  for (let y = y1; y >= y0; y--) {
    const cells = sums[y].map((v, m) => (y === y1 && m >= curM ? null : v));
    for (const v of cells) if (v !== null) max = Math.max(max, v);
    rows.push({ year: y, cells, total: cells.reduce((s, v) => s + (v ?? 0), 0) });
  }
  for (const r of rows) r.levels = r.cells.map((v) => (v === null || v <= 0 || max <= 0 ? 0 : Math.min(4, Math.ceil((v / max) * 4))));
  return { rows, max };
}

export function investKpis(txs, today, opts = {}) {
  const sum = (f, from = '0000-00-00') => txs.reduce((s, t) => (t.date >= from && t.date <= today ? s + f(t) : s), 0);
  const y = today.slice(0, 4), from12 = addDays(addMonths(today, -12), 1);
  const M = metricFns(opts), P = M.paidIn.f, I = M.invested.f;
  return {
    paidIn: sum(P), paidInYtd: sum(P, `${y}-01-01`), paidInAvg12: sum(P, from12) / 12,
    invested: sum(I), investedYtd: sum(I, `${y}-01-01`), investedAvg12: sum(I, from12) / 12,
    savingsTotal: sum((t) => (isSavings(t) ? -t.amount + t.fee : 0)),
  };
}
