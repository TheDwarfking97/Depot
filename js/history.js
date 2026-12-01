// Kurshistorie: nur lokale Daten (CSV/Einfügen), keine Netzwerkabrufe.
export const BENCHMARKS = [
  { id: 'ftse', label: 'FTSE All-World' },
  { id: 'sp500', label: 'S&P 500' },
  { id: 'dax', label: 'DAX' },
];
// EUR-notierte, thesaurierende ETFs als Benchmark: gleiche Währung wie das Depot, Erträge wiederangelegt.
// Standard-ISINs bitte vor Gebrauch prüfen; sie sind in „Import“ änderbar.
export const DEFAULT_BENCHMARKS = { ftse: 'IE00BK5BQT80', sp500: 'IE00B5BMR087', dax: 'DE0005933931' };
export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

export function mergePoints(oldPoints = [], fresh = []) {
  const m = new Map(oldPoints);
  for (const [d, p] of fresh) m.set(d, p);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

export const benchIsin = (settings, id) => settings.benchmarks?.[id] ?? DEFAULT_BENCHMARKS[id];
