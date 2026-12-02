// Reine Funktionen: keine DOM-/DB-Zugriffe.
const sortTx = (txs) => [...txs].sort((a, b) => (a.date + a.time + a.key).localeCompare(b.date + b.time + b.key));
const round = (x, d = 8) => Math.round(x * 10 ** d) / 10 ** d;

export function positions(txs, quotes = {}) {
  const map = new Map();
  for (const t of sortTx(txs)) {
    if (!t.isin || (t.type !== 'buy' && t.type !== 'sell' && t.type !== 'distribution' && t.type !== 'dividend' && t.type !== 'transferIn' && t.type !== 'transferOut')) continue;
    const p = map.get(t.isin) ?? { isin: t.isin, name: t.description, shares: 0, cost: 0, bought: 0, boughtShares: 0, realized: 0, realizedYears: {}, realizedLog: [], distributions: 0, warning: null };
    if (t.description) p.name = t.description;
    if (t.type === 'buy') {
      const c = -t.amount + t.fee;
      p.shares += t.shares; p.cost += c; p.bought += c; p.boughtShares += t.shares;
    } else if (t.type === 'sell') {
      const avg = p.shares > 0 ? p.cost / p.shares : 0;
      if (t.shares > p.shares + 1e-9) p.warning = 'Mehr verkauft als gekauft – Export unvollständig?';
      const matched = Math.min(t.shares, Math.max(p.shares, 0));
      const removed = avg * matched;
      // Nur der Teil mit bekanntem Einstand zählt als realisiert (sonst wären die Erlöse fälschlich reiner Gewinn).
      const gain = (t.amount - t.fee) * (matched / t.shares) - removed;
      p.realized += gain; p.realizedLog.push([t.date, gain]); p.realizedYears[t.date.slice(0, 4)] = (p.realizedYears[t.date.slice(0, 4)] ?? 0) + gain;
      p.shares -= t.shares; p.cost -= removed;
    } else if (t.type === 'transferIn') {
      const c = t.price > 0 ? t.shares * t.price : 0;
      if (!(t.price > 0)) p.warning ??= t.corp ? 'Einstand einer Kapitalmaßnahme: 0 € (keine Zahlung)' : 'Einstandswert einer Einlieferung unbekannt';
      p.shares += t.shares; p.cost += c;
      if (c > 0) { p.bought += c; p.boughtShares += t.shares; }
    } else if (t.type === 'transferOut') {
      const avg = p.shares > 0 ? p.cost / p.shares : 0;
      if (t.shares > p.shares + 1e-9) p.warning = 'Mehr ausgeliefert als vorhanden – Export unvollständig?';
      const removed = avg * Math.min(t.shares, Math.max(p.shares, 0));
      p.shares -= t.shares; p.cost -= removed; // kein Erlös, kein realisierter Gewinn
    } else p.distributions += t.amount;
    p.shares = round(p.shares); if (Math.abs(p.shares) < 1e-9) { p.shares = 0; p.cost = 0; }
    map.set(t.isin, p);
  }
  return [...map.values()].map((p) => {
    const q = quotes[p.isin];
    const value = q && p.shares > 0 ? p.shares * q.price : null;
    return {
      ...p,
      avgPrice: p.boughtShares > 0 ? p.bought / p.boughtShares : null,
      quote: q ?? null, value,
      unrealized: value !== null ? value - p.cost : null,
      unrealizedPct: value !== null && p.cost > 0 ? (value - p.cost) / p.cost : null,
    };
  }).sort((a, b) => (b.value ?? b.cost) - (a.value ?? a.cost));
}

export function allocation(pos) {
  const open = pos.filter((p) => p.shares > 0);
  const useValue = open.length > 0 && open.every((p) => p.value !== null);
  const total = open.reduce((s, p) => s + (useValue ? p.value : p.cost), 0);
  return { basis: useValue ? 'Marktwert' : 'Einstandswert', total, items: open.map((p) => ({ isin: p.isin, name: p.name, amount: useValue ? p.value : p.cost, share: total ? (useValue ? p.value : p.cost) / total : 0 })) };
}

export function totals(pos) {
  const open = pos.filter((p) => p.shares > 0);
  const cost = open.reduce((s, p) => s + p.cost, 0);
  const complete = open.length > 0 && open.every((p) => p.value !== null);
  const value = complete ? open.reduce((s, p) => s + p.value, 0) : null;
  return { cost, value, unrealized: value !== null ? value - cost : null, realized: pos.reduce((s, p) => s + p.realized, 0), distributions: pos.reduce((s, p) => s + p.distributions, 0), missingQuotes: open.filter((p) => p.value === null).length };
}
