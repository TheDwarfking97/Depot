// Auswertungen für Erträge und Investitionen. Reine Funktionen.
import { addDays, addMonths } from './series.js';

export const CATEGORIES = {
  income: { label: 'Erträge', f: (t) => (t.type === 'dividend' || t.type === 'distribution' ? t.amount : 0) },
  dividend: { label: 'Dividenden', f: (t) => (t.type === 'dividend' ? t.amount : 0) },
  distribution: { label: 'Ausschüttungen', f: (t) => (t.type === 'distribution' ? t.amount : 0) },
  interest: { label: 'Zinsen', f: (t) => (t.type === 'interest' ? t.amount : 0) },
  fee: { label: 'Gebühren', f: (t) => (t.type === 'fee' ? Math.abs(t.amount) : 0) + Math.abs(t.fee || 0) },
  // Spalte tax: positiv = einbehalten, negativ = Rückbuchung. Buchung „Taxes“: Betrag < 0 = gezahlt, > 0 = Erstattung.
  tax: { label: 'Steuern', f: (t) => (t.type === 'tax' ? -t.amount : 0) + (t.tax || 0) },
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
// Eingezahlt = Einzahlungen (inkl. Cash Transfer In) − Auszahlungen (inkl. Cash Transfer Out). Sparplan-Käufe zählen NICHT:
// Scalable bezahlt sie aus dem Barbestand, der aus den Einzahlungen kommt (am echten Export bis auf 3 Cent bestätigt).
// Investiert = alle Käufe − alle Verkäufe (inkl. Gebühren).
export const MATRIX_METRICS = {
  paidIn: { label: 'Eingezahlt', f: (t) => (t.type === 'deposit' ? t.amount : t.type === 'withdrawal' ? -Math.abs(t.amount) : 0) },
  invested: { label: 'Investiert', f: (t) => (t.type === 'buy' ? -t.amount + t.fee : t.type === 'sell' ? -(t.amount - t.fee) : 0) },
};

// Barbestand laut Buchungen: alles, was das Verrechnungskonto bewegt. Geldwirkung je Buchung:
// Käufe/Verkäufe: Betrag − Gebühr − Steuer (Spalte tax, z. B. Finanztransaktionssteuer oder Steuer auf den Verkauf);
// Ein-/Auszahlungen: Betrag − Gebühr; Dividenden, Ausschüttungen, Zinsen: Betrag (bereits netto nach Steuer);
// Depotgebühren und „Taxes“-Buchungen: Betrag. Depotüberträge und Kapitalmaßnahmen bewegen kein Geld.
export function cashBalance(txs, today) {
  const R_ = new Map();
  const add = (key, label, v, force = false) => {
    if (!force && Math.abs(v) < 1e-9) return;
    const r = R_.get(key) ?? { key, label, amount: 0, count: 0 }; r.amount += v; r.count++; R_.set(key, r);
  };
  let last = null;
  for (const t of txs) {
    if (t.date > today) continue;
    const a = t.amount, f = t.fee || 0, x = t.tax || 0;
    if (t.type === 'deposit') { add('dep', 'Einzahlungen', a, true); add('fee_cash', 'Gebühren auf Ein- und Auszahlungen', -f); }
    else if (t.type === 'withdrawal') { add('wd', 'Auszahlungen', a, true); add('fee_cash', 'Gebühren auf Ein- und Auszahlungen', -f); }
    else if (t.type === 'buy') { add('buy', 'Käufe (inkl. Sparplan)', a, true); add('fee_trade', 'Gebühren auf Käufe und Verkäufe', -f); add('tax_trade', 'Steuern auf Käufe und Verkäufe', -x); }
    else if (t.type === 'sell') { add('sell', 'Verkäufe', a, true); add('fee_trade', 'Gebühren auf Käufe und Verkäufe', -f); add('tax_trade', 'Steuern auf Käufe und Verkäufe', -x); }
    else if (t.type === 'dividend' || t.type === 'distribution') add('pay', 'Dividenden und Ausschüttungen (netto)', a, true);
    else if (t.type === 'interest') add('int', 'Zinsen', a, true);
    else if (t.type === 'fee') add('fee_depot', 'Depotgebühren', a, true);
    else if (t.type === 'tax') add('taxes', 'Steuern und Erstattungen („Taxes“)', a, true);
    else continue;
    if (!last || t.date > last) last = t.date;
  }
  const order = ['dep', 'fee_cash', 'wd', 'buy', 'sell', 'fee_trade', 'tax_trade', 'pay', 'int', 'fee_depot', 'taxes'];
  const rows = order.map((k) => R_.get(k)).filter(Boolean);
  return { rows, total: rows.reduce((s, r) => s + r.amount, 0), last };
}

// Woraus sich „Eingezahlt“ zusammensetzt (je Buchungstyp).
export function paidInBreakdown(txs, today) {
  const rows = new Map();
  const add = (label, amount) => { const r = rows.get(label) ?? { label, amount: 0, count: 0 }; r.amount += amount; r.count++; rows.set(label, r); };
  for (const t of txs) {
    if (t.date > today) continue;
    if (t.type === 'deposit') add(t.typeRaw || 'Einzahlung', t.amount);
    else if (t.type === 'withdrawal') add(t.typeRaw || 'Auszahlung', -Math.abs(t.amount));
  }
  return [...rows.values()].sort((a, b) => b.amount - a.amount);
}

// Zeilen = Jahre (neuestes oben), Spalten = Monate. Level 0..4 für die Farbabstufung.
export function investMatrix(txs, metric, today) {
  const f = MATRIX_METRICS[metric].f, y1 = Number(today.slice(0, 4)), curM = Number(today.slice(5, 7));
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

export function investKpis(txs, today) {
  const sum = (f, from = '0000-00-00') => txs.reduce((s, t) => (t.date >= from && t.date <= today ? s + f(t) : s), 0);
  const y = today.slice(0, 4), from12 = addDays(addMonths(today, -12), 1);
  const P = MATRIX_METRICS.paidIn.f, I = MATRIX_METRICS.invested.f;
  return {
    paidIn: sum(P), paidInYtd: sum(P, `${y}-01-01`), paidInAvg12: sum(P, from12) / 12,
    invested: sum(I), investedYtd: sum(I, `${y}-01-01`), investedAvg12: sum(I, from12) / 12,
  };
}

const PAYOUT = (t) => t.type === 'dividend' || t.type === 'distribution';
const sumBy = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

// Auszahlungen je Position: letzte 12 Monate, Yield on Cost, Wachstum (letztes volles Jahr gegen das davor), Steuerquote.
// amount ist netto, tax die einbehaltene Steuer (Brutto = amount + tax).
export function dividendStats(txs, positions, today) {
  const y = Number(today.slice(0, 4)), from = addDays(today, -365);
  const byIsin = new Map();
  for (const t of txs) if (PAYOUT(t) && t.isin && t.date <= today) byIsin.set(t.isin, [...(byIsin.get(t.isin) ?? []), t]);
  const rows = [];
  for (const [isin, list] of byIsin) {
    const p = positions.find((q) => q.isin === isin), ttm = sumBy(list.filter((t) => t.date > from), (t) => t.amount);
    const yr = (yy) => sumBy(list.filter((t) => t.date.startsWith(String(yy))), (t) => t.amount);
    const last = yr(y - 1), prev = yr(y - 2);
    rows.push({ isin, name: p?.name || list.at(-1).description || isin, open: !!p && p.shares > 0, ttm, yoc: p && p.shares > 0 && p.cost > 0 ? ttm / p.cost : null,
      last, prev, growth: last > 0 && prev > 0 ? last / prev - 1 : null, count: list.length,
      gross: sumBy(list, (t) => t.amount + (t.tax || 0)), tax: sumBy(list, (t) => t.tax || 0) });
  }
  rows.sort((a, b) => b.ttm - a.ttm);
  const all = txs.filter((t) => PAYOUT(t) && t.date <= today);
  const gross = sumBy(all, (t) => t.amount + (t.tax || 0)), tax = sumBy(all, (t) => t.tax || 0);
  return { rows, ttm: sumBy(rows, (r) => r.ttm), taxRate: gross > 0 ? tax / gross : null, tax };
}

// Voraussichtliche Auszahlungen der nächsten Monate: gleiche Kalendermonate des Vorjahres bei noch gehaltenen Positionen.
// Nur eine Schätzung, Beträge und Termine ändern sich.
export function payoutCalendar(txs, openIsins, today, months = 6) {
  const open = new Set(openIsins), out = [];
  for (let i = 1; i <= months; i++) {
    const ym = addMonths(today.slice(0, 8) + '01', i).slice(0, 7), prevYm = `${Number(ym.slice(0, 4)) - 1}${ym.slice(4)}`;
    const hit = txs.filter((t) => PAYOUT(t) && open.has(t.isin) && t.date.startsWith(prevYm));
    out.push({ ym, amount: sumBy(hit, (t) => t.amount), names: [...new Set(hit.map((t) => t.description || t.isin))] });
  }
  return out;
}

// Steuerjahr (grob): realisierte Gewinne + Auszahlungen brutto + Zinsen. Keine Steuerberechnung (ohne Teilfreistellung,
// Verlustverrechnung, Vorabpauschale).
export function taxYear(txs, positions, year, allowance = 1000) {
  const y = String(year), inYear = txs.filter((t) => t.date.startsWith(y));
  const realized = sumBy(positions, (p) => p.realizedYears?.[y] ?? 0);
  const payouts = inYear.filter(PAYOUT), grossPayouts = sumBy(payouts, (t) => t.amount + (t.tax || 0));
  const interest = sumBy(inYear.filter((t) => t.type === 'interest'), (t) => t.amount);
  const withheld = sumBy(payouts, (t) => t.tax || 0) + sumBy(inYear.filter((t) => t.type === 'tax'), (t) => -t.amount);
  const total = realized + grossPayouts + interest;
  return { realized, grossPayouts, interest, withheld, total, allowance, used: total > 0 ? Math.min(total, allowance) : 0, usedShare: total > 0 ? Math.min(total / allowance, 1) : 0, over: Math.max(total - allowance, 0) };
}
export function taxYears(txs, positions) {
  const ys = new Set(txs.map((t) => t.date.slice(0, 4)));
  for (const p of positions) for (const y of Object.keys(p.realizedYears ?? {})) ys.add(y);
  return [...ys].sort().reverse();
}

// Sparplan je Position: Ausführungen, Summe, Durchschnittskurs, ausgefallene Monate zwischen erster und letzter Ausführung.
export function savingsStats(txs, today) {
  const sp = txs.filter(isSavings), by = new Map();
  for (const t of sp) by.set(t.isin, [...(by.get(t.isin) ?? []), t]);
  const monthsBetween = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
  const rows = [...by].map(([isin, list]) => {
    const dates = list.map((t) => t.date).sort(), first = dates[0], last = dates.at(-1), active = new Set(dates.map((d) => d.slice(0, 7)));
    const shares = sumBy(list, (t) => t.shares ?? 0), total = sumBy(list, (t) => -t.amount + t.fee);
    return { isin, name: list.at(-1).description || isin, count: list.length, total, shares, avgPrice: shares > 0 ? total / shares : null, first, last,
      missed: monthsBetween(first, last) + 1 - active.size };
  }).sort((a, b) => b.total - a.total);
  const all = new Set(sp.map((t) => t.date.slice(0, 7)));
  const first = sp.length ? sp.map((t) => t.date).sort()[0] : null;
  const span = first ? monthsBetween(first, today) + 1 : 0;
  return { rows, total: sumBy(rows, (r) => r.total), overall: { months: span, active: all.size, missed: Math.max(span - all.size, 0), first } };
}

// Zielvermögen: Monate bis zum Ziel bei monatlicher Sparrate und Rendite p. a. (monatliche Verzinsung). null = nicht in 100 Jahren.
export function monthsToGoal({ start, monthly, ratePa, goal }) {
  if (!(goal > 0)) return null;
  if (start >= goal) return 0;
  const r = (1 + ratePa) ** (1 / 12) - 1;
  let v = start;
  for (let m = 1; m <= 1200; m++) { v = v * (1 + r) + monthly; if (v >= goal) return m; }
  return null;
}

export const TYPE_LABELS = { buy: 'Kauf', sell: 'Verkauf', distribution: 'Ausschüttung', dividend: 'Dividende', deposit: 'Einzahlung', withdrawal: 'Auszahlung', fee: 'Gebühr', tax: 'Steuer', interest: 'Zinsen', transferIn: 'Einlieferung', transferOut: 'Auslieferung' };
export const typeLabel = (t) => (t.corp ? 'Kapitalmaßnahme' : isSavings(t) ? 'Sparplan' : TYPE_LABELS[t.type] ?? t.type);
export const TX_KINDS = [['all', 'Alle'], ['buy', 'Käufe'], ['savings', 'Sparplan'], ['sell', 'Verkäufe'], ['payout', 'Erträge'], ['cash', 'Ein-/Auszahlung'], ['cost', 'Kosten']];
export function filterTxs(txs, { q = '', kind = 'all', year = 'all', isin = null } = {}) {
  const needle = q.trim().toLowerCase();
  const KIND = { buy: (t) => t.type === 'buy' && !isSavings(t), savings: isSavings, sell: (t) => t.type === 'sell', payout: (t) => PAYOUT(t) || t.type === 'interest',
    cash: (t) => t.type === 'deposit' || t.type === 'withdrawal', cost: (t) => t.type === 'fee' || t.type === 'tax' };
  return txs.filter((t) => (kind === 'all' || KIND[kind](t)) && (year === 'all' || t.date.startsWith(year)) && (!isin || t.isin === isin)
    && (!needle || `${t.description} ${t.isin}`.toLowerCase().includes(needle)))
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
}
