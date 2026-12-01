// EINZIGE Ausnahme von "keine Server-Kommunikation": opt-in, nur auf Knopfdruck (siehe CLAUDE.md).
// Gesendet werden ausschließlich Kurs-Symbole, Startdatum und der eigene API-Schlüssel – nie Mengen oder Beträge.
// Die CSP in index.html erlaubt connect-src nur für diesen Host.
import { buildUrl, parseTimeSeries } from './history.js';
export const QUOTE_HOST = 'https://api.twelvedata.com';

export async function fetchSeries(symbol, apiKey, startDate, fetchImpl = fetch) {
  const r = await fetchImpl(buildUrl(QUOTE_HOST, symbol, apiKey, startDate), { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return parseTimeSeries(await r.json());
}
