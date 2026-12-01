// Kurshistorie: Antwort-Parsing, Abruf-Planung mit Tageskontingent. Reine Funktionen.
export const BENCHMARKS = [
  { id: 'ftse', label: 'FTSE All-World' },
  { id: 'sp500', label: 'S&P 500' },
  { id: 'dax', label: 'DAX' },
];
// EUR-notierte, thesaurierende ETFs (Xetra) als Benchmark: gleiche Währung wie das Depot, Erträge wiederangelegt.
export const DEFAULT_BENCHMARKS = { ftse: 'VWCE:XETR', sp500: 'SXR8:XETR', dax: 'EXS1:XETR' };
export const benchId = (key) => `bm:${key}`;

// "VWCE:XETR" -> Symbol + Börsenplatz (MIC); ohne Doppelpunkt nur Symbol.
export function parseSymbol(s) {
  const [symbol, mic] = String(s ?? '').trim().split(':');
  return { symbol, mic: mic || null };
}

export function buildUrl(host, sym, apiKey, startDate) {
  const { symbol, mic } = parseSymbol(sym);
  const q = new URLSearchParams({ symbol, interval: '1day', outputsize: '5000', order: 'ASC', apikey: apiKey });
  if (mic) q.set('mic_code', mic);
  if (startDate) q.set('start_date', startDate);
  return `${host}/time_series?${q}`;
}

export function parseTimeSeries(json, expectedCurrency = 'EUR') {
  if (!json || json.status === 'error' || !Array.isArray(json.values)) {
    throw new Error(json?.message || 'Keine Kursdaten in der Antwort');
  }
  const cur = json.meta?.currency ?? null;
  if (cur && cur !== expectedCurrency) {
    throw new Error(`Kurse sind in ${cur}, erwartet ${expectedCurrency}. Bitte ein EUR-Symbol (z. B. Xetra) zuordnen`);
  }
  const byDate = new Map();
  for (const v of json.values) {
    const d = String(v.datetime ?? '').slice(0, 10), p = Number(v.close);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(p) && p > 0) byDate.set(d, p);
  }
  const points = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (!points.length) throw new Error('Die Antwort enthält keine gültigen Kurse');
  return { points, currency: cur };
}

export function mergePoints(oldPoints = [], fresh = []) {
  const m = new Map(oldPoints);
  for (const [d, p] of fresh) m.set(d, p);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

// series: nach Priorität sortiert [{id, symbol, lastDate, fetchedDay}]. Ein Abruf = ein Symbol = ein Kontingent.
// Reihen mit demselben Symbol (z. B. Position und Benchmark) werden zu EINEM Abruf zusammengefasst.
// Heute bereits aktualisierte Symbole und Reihen ohne Symbol werden übersprungen.
export function planFetch({ series, used, limit, today }) {
  const missing = series.filter((s) => !String(s.symbol ?? '').trim());
  const groups = new Map();
  for (const s of series) {
    const sym = String(s.symbol ?? '').trim();
    if (!sym) continue;
    const key = sym.toUpperCase();
    if (!groups.has(key)) groups.set(key, { symbol: sym, ids: [], items: [] });
    const g = groups.get(key); g.ids.push(s.id); g.items.push(s);
  }
  const due = [...groups.values()].filter((g) => g.items.some((x) => x.fetchedDay !== today)).map((g) => ({
    ...g, lastDate: g.items.some((x) => !x.lastDate) ? null : g.items.map((x) => x.lastDate).sort()[0], id: g.ids[0],
  }));
  const budget = Math.max(limit - used, 0);
  return { toFetch: due.slice(0, budget), deferred: due.slice(budget), missing, budget };
}
