// Gewichtung nach Position und Assetklasse. Reine Funktionen.
export const BASE_CLASSES = ['Aktie', 'ETF', 'Derivat'];
export const UNASSIGNED = 'Nicht zugeordnet';
// Gewichtungs-Sichten: Assetklasse wird geschätzt, Region und Branche ordnet der Nutzer selbst zu (Vorschläge zum Anlegen).
const EUROPE = new Set(['AT', 'BE', 'CH', 'CZ', 'DE', 'DK', 'ES', 'FI', 'FR', 'GB', 'GR', 'HU', 'IE', 'IT', 'LU', 'NL', 'NO', 'PL', 'PT', 'SE']);
const ASIA = new Set(['JP', 'CN', 'HK', 'KR', 'TW', 'SG', 'IN', 'AU', 'NZ']);
// Region einer Aktie grob aus dem ISIN-Länderkürzel (Sitzland). Bei ETFs bedeutungslos, sie brauchen keine Zuordnung.
export function regionOf(isin) {
  const c = String(isin ?? '').slice(0, 2).toUpperCase();
  return c === 'US' ? 'USA' : EUROPE.has(c) ? 'Europa' : ASIA.has(c) ? 'Asien-Pazifik' : UNASSIGNED;
}
export const FUND_LABEL = 'ETFs (keine Zuordnung nötig)';
export const DIMENSIONS = {
  cls: { label: 'Assetklasse', base: BASE_CLASSES, guess: (p) => guessClass(p.name), suggestions: [] },
  region: { label: 'Region', base: ['USA', 'Europa', 'Asien-Pazifik'], guess: (p) => regionOf(p.isin), fundLabel: FUND_LABEL, suggestions: ['Welt', 'Schwellenländer', 'Kanada', 'Sonstige'] },
  sector: { label: 'Branche', base: [], guess: () => UNASSIGNED, fundLabel: FUND_LABEL, suggestions: ['Technologie', 'Gesundheit', 'Konsum', 'Finanzen', 'Industrie', 'Rohstoffe', 'Immobilien', 'Energie', 'Versorger'] },
};
export const MAX_CLASS_SLOTS = 6; // so viele Klassen bekommen eine eigene Farbe, der Rest wird grau

// Grobe automatische Einordnung aus dem Namen. Der Nutzer kann jede Position umstellen.
export function guessClass(name = '') {
  const n = String(name);
  if (/optionsschein|warrant|zertifikat|turbo|knock/i.test(n)) return 'Derivat';
  if (/\b(UCITS|ETF|ETC|ETN)\b|\((Acc|Dist)\)|\b(MSCI|FTSE)\b|iShares|Xtrackers|Invesco|Vanguard|Amundi|SPDR|Lyxor|WisdomTree|VanEck|\bL&G\b/i.test(n)) return 'ETF';
  return 'Aktie';
}

export const classNames = (custom = [], base = BASE_CLASSES) => [...base, ...custom.filter((c) => !base.includes(c))];
export const classOf = (p, map = {}, guess = (q) => guessClass(q.name)) => map[p.isin] || guess(p);

// positions: Ergebnis von A.positions (mit value, falls Kurs vorhanden). Basis: Marktwert, wenn ALLE offenen Positionen
// einen Kurs haben, sonst Einstandswert (nie gemischt).
export function weights(positions, map = {}, custom = [], dim = DIMENSIONS.cls) {
  const open = positions.filter((p) => p.shares > 0);
  const useValue = open.length > 0 && open.every((p) => p.value !== null);
  const amountOf = (p) => (useValue ? p.value : p.cost);
  const total = open.reduce((s, p) => s + amountOf(p), 0);
  const names = classNames(custom, dim.base);
  const slotOf = (c) => { const i = names.indexOf(c); return i >= 0 && i < MAX_CLASS_SLOTS ? i : MAX_CLASS_SLOTS; };
  const items = open.map((p) => ({ isin: p.isin, name: p.name || p.isin, amount: amountOf(p), share: total ? amountOf(p) / total : 0, cls: p.fund && dim.fundLabel ? dim.fundLabel : classOf(p, map, dim.guess), auto: p.fund ? true : !map[p.isin], fund: !!p.fund }))
    .sort((a, b) => b.amount - a.amount);
  const by = new Map();
  for (const it of items) {
    const c = by.get(it.cls) ?? { name: it.cls, amount: 0, share: 0, count: 0, slot: slotOf(it.cls) };
    c.amount += it.amount; c.share += it.share; c.count++; by.set(it.cls, c);
  }
  const classes = [...by.values()].sort((a, b) => b.amount - a.amount);
  for (const it of items) it.slot = slotOf(it.cls);
  return { basis: useValue ? 'Marktwert' : 'Einstandswert', total, items, classes, missing: open.filter((p) => p.value === null).length };
}

// Auszahlungen von ETFs/Fonds heißen „Ausschüttung“, die von Aktien „Dividende“. Scalable bucht beides als „Distribution“.
// Fonds = Klasse ETF (manuelle Zuordnung gewinnt, sonst Schätzung aus irgendeinem Namen der ISIN).
export function fundIsins(txs, classMap = {}) {
  const names = new Map();
  for (const t of txs) if (t.isin) names.set(t.isin, [...(names.get(t.isin) ?? []), t.description || '']);
  const out = new Set();
  for (const [isin, list] of names) {
    if (classMap[isin] ? classMap[isin] === 'ETF' : list.some((n) => guessClass(n) === 'ETF')) out.add(isin);
  }
  return out;
}

// Konzentration: Anteil der größten 3/5 Positionen und effektive Anzahl (1 / Summe der quadrierten Anteile).
export function concentration(items) {
  const sh = items.map((i) => i.share).sort((a, b) => b - a), sum = (n) => sh.slice(0, n).reduce((s, x) => s + x, 0);
  const hhi = sh.reduce((s, x) => s + x * x, 0);
  return { top1: sum(1), top3: sum(3), top5: sum(5), effective: hhi > 0 ? 1 / hhi : null, count: sh.length };
}
