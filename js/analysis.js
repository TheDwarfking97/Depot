// Reine Funktionen: keine DOM-/DB-Zugriffe.
const sortTx = (txs) => [...txs].sort((a, b) => (a.date + a.time + a.key).localeCompare(b.date + b.time + b.key));
const round = (x, d = 8) => Math.round(x * 10 ** d) / 10 ** d;

export function positions(txs, quotes = {}) {
  const map = new Map();
  for (const t of sortTx(txs)) {
    if (!t.isin || (t.type !== 'buy' && t.type !== 'sell' && t.type !== 'distribution')) continue;
    const p = map.get(t.isin) ?? { isin: t.isin, name: t.description, shares: 0, cost: 0, bought: 0, boughtShares: 0, realized: 0, distributions: 0, warning: null };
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
      p.realized += (t.amount - t.fee) * (matched / t.shares) - removed;
      p.shares -= t.shares; p.cost -= removed;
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

const emptyBucket = () => ({ deposit: 0, withdrawal: 0, buy: 0, sell: 0, distribution: 0, interest: 0, fees: 0, taxes: 0 });
export function cashflow(txs, by = 'month') {
  const out = new Map();
  for (const t of txs) {
    const k = by === 'year' ? t.date.slice(0, 4) : t.date.slice(0, 7);
    const b = out.get(k) ?? emptyBucket();
    if (t.type === 'deposit') b.deposit += t.amount;
    else if (t.type === 'withdrawal') b.withdrawal += Math.abs(t.amount);
    else if (t.type === 'buy') b.buy += Math.abs(t.amount);
    else if (t.type === 'sell') b.sell += t.amount;
    else if (t.type === 'distribution') b.distribution += t.amount;
    else if (t.type === 'interest') b.interest += t.amount;
    else if (t.type === 'fee') b.fees += Math.abs(t.amount);
    else if (t.type === 'tax') b.taxes += Math.abs(t.amount);
    b.fees += Math.abs(t.fee || 0); b.taxes += Math.abs(t.tax || 0);
    out.set(k, b);
  }
  return [...out.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([period, b]) => ({ period, ...b, net: b.deposit - b.withdrawal }));
}

export function distributions(txs) {
  const rows = txs.filter((t) => t.type === 'distribution');
  const byIsin = new Map(), byYear = new Map();
  for (const t of rows) {
    const a = byIsin.get(t.isin) ?? { isin: t.isin, name: t.description, amount: 0, tax: 0, count: 0 };
    a.amount += t.amount; a.tax += t.tax; a.count++; a.name = t.description || a.name; byIsin.set(t.isin, a);
    const y = t.date.slice(0, 4); const b = byYear.get(y) ?? { year: y, amount: 0, tax: 0 };
    b.amount += t.amount; b.tax += t.tax; byYear.set(y, b);
  }
  return {
    byIsin: [...byIsin.values()].sort((a, b) => b.amount - a.amount),
    byYear: [...byYear.values()].sort((a, b) => b.year.localeCompare(a.year)),
    list: rows.sort((a, b) => b.date.localeCompare(a.date)),
  };
}

export function costs(txs) {
  const byYear = new Map();
  for (const t of txs) {
    const y = t.date.slice(0, 4); const b = byYear.get(y) ?? { year: y, fees: 0, taxes: 0 };
    b.fees += Math.abs(t.fee || 0) + (t.type === 'fee' ? Math.abs(t.amount) : 0);
    b.taxes += Math.abs(t.tax || 0) + (t.type === 'tax' ? Math.abs(t.amount) : 0);
    byYear.set(y, b);
  }
  const years = [...byYear.values()].sort((a, b) => b.year.localeCompare(a.year));
  return { years, fees: years.reduce((s, y) => s + y.fees, 0), taxes: years.reduce((s, y) => s + y.taxes, 0) };
}
