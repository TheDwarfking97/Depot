// Zeitreihen und Kennzahlen: reine Funktionen ohne DOM/DB. Datum immer als ISO-String JJJJ-MM-TT.
const DAY = 86400000;
export const toMs = (d) => Date.parse(`${d}T00:00:00Z`);
export const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => fromMs(toMs(d) + n * DAY);
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
export function addMonths(d, n) {
  const t = new Date(toMs(d)), day = t.getUTCDate();
  t.setUTCDate(1); t.setUTCMonth(t.getUTCMonth() + n);
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return fromMs(t.getTime());
}

// Letzter Index mit key(arr[i]) <= d (arr aufsteigend sortiert), sonst -1.
export function lastOnOrBefore(arr, d, key = (x) => x) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (key(arr[m]) <= d) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

export const PERIODS = [['1W', '1W'], ['1M', '1M'], ['YTD', 'YTD'], ['1J', '1J'], ['5J', '5J'], ['MAX', 'Max']];

export function periodRange(dates, period) {
  const end = dates.length - 1;
  if (end < 0) return null;
  const last = dates[end];
  let start = 0, cutoff = null;
  if (period !== 'MAX') {
    cutoff = period === '1W' ? addDays(last, -7) : period === '1M' ? addMonths(last, -1)
      : period === '1J' ? addMonths(last, -12) : period === '5J' ? addMonths(last, -60)
      : `${Number(last.slice(0, 4)) - 1}-12-31`;
    start = Math.max(lastOnOrBefore(dates, cutoff), 0);
  }
  return { start, end, from: dates[start], to: last, short: cutoff !== null && dates[0] > cutoff };
}

const round8 = (x) => Math.round(x * 1e8) / 1e8;

// Neueste bekannte Kurse je ISIN: Historie oder manuell/CSV eingetragener Kurs, je nachdem was neuer ist.
export function latestQuotes(history = {}, quotes = {}) {
  const out = {};
  for (const [id, h] of Object.entries(history)) {
    const p = h.points?.at(-1);
    if (p) out[id] = { price: p[1], ts: toMs(p[0]), source: 'api' };
  }
  for (const [isin, q] of Object.entries(quotes)) if (!out[isin] || q.ts >= out[isin].ts) out[isin] = q;
  return out;
}

// Zeitgewichtete Rendite (TWR): Käufe/Verkäufe sind Zahlungsströme (neutral), Ausschüttungen zählen als Ertrag.
export function twrIndex(values, flows, incomes) {
  const index = [100], rets = [null];
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1];
    if (prev > 1e-9) {
      const r = (values[i] + incomes[i] - flows[i]) / prev - 1;
      rets.push(r); index.push(index[i - 1] * (1 + r));
    } else { rets.push(null); index.push(index[i - 1]); }
  }
  return { index, rets };
}

// Zeitreihe aus ECHTEN Kursen (Kurshistorie). Es gibt keine Näherung über Handelskurse: Ein Tag zählt nur, wenn für ALLE an
// diesem Tag gehaltenen Positionen ein Kurs (am Tag oder davor) vorliegt. Gültig ist der lückenlose Abschnitt bis heute;
// davor und bei zu wenig Daten gibt es keine Rendite. coverage nennt Start und die Positionen, denen davor Kurse fehlen.
export function buildSeries(txs, history = {}) {
  const KINDS = ['buy', 'sell', 'distribution', 'dividend', 'transferIn', 'transferOut'];
  const ev = txs.filter((t) => t.isin && KINDS.includes(t.type))
    .sort((a, b) => (a.date + a.time + a.key).localeCompare(b.date + b.time + b.key));
  const none = (blockers = []) => ({ dates: [], total: null, byIsin: {}, isins: [], coverage: { start: null, blockers, complete: false } });
  if (!ev.length) return none();
  const isins = [...new Set(ev.map((t) => t.isin))];
  const first = ev[0].date, pts = {}, dateSet = new Set(ev.map((t) => t.date));
  for (const isin of isins) {
    pts[isin] = history[isin]?.points ?? [];
    for (const p of pts[isin]) if (p[0] >= first) dateSet.add(p[0]);
  }
  const price = (isin, d) => { const i = lastOnOrBefore(pts[isin], d, (p) => p[0]); return i >= 0 ? pts[isin][i][1] : null; };
  const dates = [...dateSet].sort();
  const mk = () => ({ value: [], flow: [], income: [] });
  const byIsin = Object.fromEntries(isins.map((i) => [i, mk()]));
  const total = mk(), sh = Object.fromEntries(isins.map((i) => [i, 0])), lacking = [];
  let e = 0;
  for (const d of dates) {
    const fl = {}, inc = {};
    while (e < ev.length && ev[e].date <= d) {
      const t = ev[e++];
      if (t.type === 'buy') { sh[t.isin] += t.shares; fl[t.isin] = (fl[t.isin] ?? 0) + (-t.amount + t.fee); }
      else if (t.type === 'sell') { sh[t.isin] -= t.shares; fl[t.isin] = (fl[t.isin] ?? 0) - (t.amount - t.fee); }
      else if (t.type === 'transferIn' || t.type === 'transferOut') {
        // Depotübertrag/Kapitalmaßnahme = Zahlungsstrom in Höhe des Wertes (Zeilenkurs, sonst echter Kurs des Tages)
        const v = t.shares * (t.price > 0 ? t.price : price(t.isin, t.date) ?? 0);
        if (t.type === 'transferIn') { sh[t.isin] += t.shares; fl[t.isin] = (fl[t.isin] ?? 0) + v; }
        else { sh[t.isin] -= t.shares; fl[t.isin] = (fl[t.isin] ?? 0) - v; }
      } else inc[t.isin] = (inc[t.isin] ?? 0) + t.amount;
      sh[t.isin] = round8(sh[t.isin]);
    }
    let tv = 0, tf = 0, ti = 0; const miss = [];
    for (const isin of isins) {
      const held = Math.max(sh[isin], 0), px = held > 1e-9 ? price(isin, d) : 0;
      if (held > 1e-9 && px === null) miss.push(isin);
      const value = held > 1e-9 ? held * (px ?? 0) : 0, s = byIsin[isin];
      s.value.push(value); s.flow.push(fl[isin] ?? 0); s.income.push(inc[isin] ?? 0);
      tv += value; tf += fl[isin] ?? 0; ti += inc[isin] ?? 0;
    }
    total.value.push(tv); total.flow.push(tf); total.income.push(ti); lacking.push(miss);
  }
  let lastBad = -1;
  lacking.forEach((m, i) => { if (m.length) lastBad = i; });
  const cut = lastBad + 1, blockers = lastBad >= 0 ? lacking[lastBad] : [];
  if (dates.length - cut < 2) return none(blockers);          // weniger als zwei echte Tage: keine Rendite
  const trimmed = dates.slice(cut), cutAll = (s) => { s.value = s.value.slice(cut); s.flow = s.flow.slice(cut); s.income = s.income.slice(cut); return s; };
  cutAll(total); isins.forEach((i) => cutAll(byIsin[i]));
  for (const s of [total, ...Object.values(byIsin)]) Object.assign(s, twrIndex(s.value, s.flow, s.income));
  return { dates: trimmed, total, byIsin, isins, coverage: { start: trimmed[0], blockers, complete: cut === 0 } };
}

export function periodStats(s, start, end) {
  let flows = 0, income = 0;
  for (let i = start + 1; i <= end; i++) { flows += s.flow[i]; income += s.income[i]; }
  return {
    pct: s.index[end] / s.index[start] - 1,
    gain: s.value[end] - s.value[start] - flows + income,
    valueStart: s.value[start], valueEnd: s.value[end], flows, income,
  };
}

// Annualisierte Volatilität der Tagesrenditen (nur Renditen zwischen nahen Handelstagen). null bei < 20 Werten.
export function volatility(dates, rets, start, end) {
  const r = [];
  for (let i = start + 1; i <= end; i++) if (rets[i] !== null && daysBetween(dates[i - 1], dates[i]) <= 5) r.push(rets[i]);
  if (r.length < 20) return null;
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v) * Math.sqrt(252);
}

export function maxDrawdown(values) {
  let peak = -Infinity, dd = 0;
  for (const v of values) { peak = Math.max(peak, v); if (peak > 0) dd = Math.min(dd, v / peak - 1); }
  return values.length > 1 ? dd : null;
}

// Benchmark über ein Fenster [from, to]: Rendite, Volatilität, Drawdown. Startet beim letzten Kurs <= from,
// sonst beim ersten Kurs im Fenster (since gesetzt).
export function pointsStats(points, from, to) {
  if (!points?.length) return null;
  let i0 = lastOnOrBefore(points, from, (p) => p[0]), since = null;
  if (i0 < 0) { i0 = 0; since = points[0][0]; }
  const i1 = lastOnOrBefore(points, to, (p) => p[0]);
  if (i1 <= i0) return null;
  const win = points.slice(i0, i1 + 1), dates = win.map((p) => p[0]);
  const rets = [null, ...win.slice(1).map((p, i) => p[1] / win[i][1] - 1)];
  return {
    pct: win.at(-1)[1] / win[0][1] - 1, since,
    vola: volatility(dates, rets, 0, win.length - 1),
    dd: maxDrawdown(win.map((p) => p[1])),
  };
}

// Benchmark-Linie auf die Portfolio-Zeitachse [start..end]: [[date, Faktor relativ zum Start]].
export function rebasedLine(points, dates, start, end) {
  if (!points?.length) return [];
  let base = null; const out = [];
  for (let i = start; i <= end; i++) {
    const j = lastOnOrBefore(points, dates[i], (p) => p[0]);
    if (j < 0) continue;
    if (base === null) base = points[j][1];
    out.push([dates[i], points[j][1] / base]);
  }
  return out;
}

export function xirr(cfs) {
  if (!cfs.some((c) => c.amount > 0) || !cfs.some((c) => c.amount < 0)) return null;
  const t0 = Math.min(...cfs.map((c) => toMs(c.date)));
  const f = (r) => cfs.reduce((s, c) => s + c.amount / (1 + r) ** ((toMs(c.date) - t0) / (365 * DAY)), 0);
  let lo = -0.99, hi = 10;
  if (f(lo) * f(hi) > 0) return null;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (f(lo) * f(mid) <= 0) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

export function xirrFromTxs(txs, endValue, endDate) {
  const cfs = [];
  for (const t of txs) {
    if (t.type === 'buy') cfs.push({ date: t.date, amount: t.amount - t.fee });
    else if (t.type === 'sell') cfs.push({ date: t.date, amount: t.amount - t.fee });
    else if (t.type === 'distribution' || t.type === 'dividend') cfs.push({ date: t.date, amount: t.amount });
    else if ((t.type === 'transferIn' || t.type === 'transferOut') && t.price > 0) cfs.push({ date: t.date, amount: (t.type === 'transferIn' ? -1 : 1) * t.shares * t.price });
  }
  if (endValue > 0) cfs.push({ date: endDate, amount: endValue });
  return xirr(cfs);
}

// Aktueller Abstand zum bisherigen Hoch (≤ 0).
export function currentDrawdown(values) {
  if (values.length < 2) return null;
  const peak = Math.max(...values);
  return peak > 0 ? values.at(-1) / peak - 1 : null;
}

// Kalendermonats-Renditen aus dem Index: Monatsende gegen Vormonatsende (erster Monat ab erstem Wert).
export function monthlyReturns(dates, index) {
  const last = new Map();
  dates.forEach((d, i) => last.set(d.slice(0, 7), i));
  const out = []; let prev = 0;
  for (const [ym, i] of last) { if (i > prev) out.push({ ym, ret: index[i] / index[prev] - 1 }); prev = i; }
  return out;
}

// Beta und Korrelation der Portfolio-Tagesrenditen zu einer Benchmark (Kurspunkte). null bei < 20 gemeinsamen Tagen.
export function betaCorr(dates, rets, points, start, end) {
  if (!points?.length) return null;
  const xs = [], ys = [];
  for (let i = start + 1; i <= end; i++) {
    const a = lastOnOrBefore(points, dates[i - 1], (p) => p[0]), b = lastOnOrBefore(points, dates[i], (p) => p[0]);
    if (rets[i] === null || a < 0 || b < 0 || a === b || daysBetween(dates[i - 1], dates[i]) > 5) continue;
    xs.push(points[b][1] / points[a][1] - 1); ys.push(rets[i]);
  }
  if (xs.length < 20) return null;
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length, mx = mean(xs), my = mean(ys);
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < xs.length; i++) { cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; vy += (ys[i] - my) ** 2; }
  return vx > 0 && vy > 0 ? { beta: cov / vx, corr: cov / Math.sqrt(vx * vy), n: xs.length } : null;
}

// Beitrag der Positionen zum Gesamtgewinn im Zeitraum (in €, absteigend).
export function contributions(series, start, end) {
  const total = periodStats(series.total, start, end).gain;
  return series.isins.map((isin) => {
    const x = series.byIsin[isin];
    if (!(x.value[end] > 0) && !(x.value[start] > 0) && !x.flow.slice(start + 1, end + 1).some((f) => f !== 0)) return null;
    const gain = periodStats(x, start, end).gain;
    return { isin, gain, share: total !== 0 ? gain / total : null };
  }).filter(Boolean).sort((a, b) => b.gain - a.gain);
}
