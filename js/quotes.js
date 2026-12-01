// EINZIGE Ausnahme von "keine Server-Kommunikation": opt-in, nur auf Knopfdruck.
// Gesendet werden ausschließlich Kurs-Symbole (Standard: ISIN) und der eigene API-Schlüssel – nie Mengen oder Beträge.
// Passend dazu erlaubt die CSP in index.html connect-src nur für diesen Host.
export const QUOTE_HOST = 'https://api.twelvedata.com';

export async function fetchQuote(symbol, apiKey, fetchImpl = fetch) {
  const url = `${QUOTE_HOST}/price?symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(apiKey)}`;
  const r = await fetchImpl(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (j.status === 'error' || j.price === undefined) throw new Error(j.message || 'Kein Kurs in der Antwort');
  const price = Number(j.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error('Ungültiger Kurs');
  return price;
}
