// Diagramme als reines SVG (kein Inline-Style, passt zur CSP). Farben über CSS-Klassen.
import { toMs } from './series.js';
import { fmtDate, esc } from './format.js';
const W = 360, H = 220, L = 50, R = 8, T = 10, B = 24;

function range(vals) {
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.06;
  return [lo - pad, hi + pad];
}
const ticks = (lo, hi) => [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
const thin = (pts, max = 300) => (pts.length <= max ? pts : pts.filter((_, i) => i % Math.ceil(pts.length / max) === 0 || i === pts.length - 1));

// lines: [{cls, points: [[ISO-Datum, y]]}]
export function lineChart({ lines, yFormat, label }) {
  const all = lines.flatMap((l) => l.points);
  if (all.length < 2) return '';
  const xs = all.map((p) => toMs(p[0])), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const [lo, hi] = range(all.map((p) => p[1]));
  const X = (d) => L + ((toMs(d) - x0) / (x1 - x0 || 1)) * (W - L - R);
  const Y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const grid = ticks(lo, hi).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ax" x="${L - 4}" y="${(Y(v) + 3).toFixed(1)}" text-anchor="end">${esc(yFormat(v))}</text>`).join('');
  const zero = lo < 0 && hi > 0 ? `<line class="zero" x1="${L}" x2="${W - R}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}"/>` : '';
  const paths = lines.map((l) => `<path class="line ${l.cls}" d="${thin(l.points).map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('')}"/>`).join('');
  const first = fmtDate(new Date(x0).toISOString().slice(0, 10)), last = fmtDate(new Date(x1).toISOString().slice(0, 10));
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}${zero}${paths}<text class="ax" x="${L}" y="${H - 6}">${first}</text><text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">${last}</text></svg>`;
}

const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
export { MONTHS };

// Zwei Reihen je Monat: a = laufendes Jahr (Werte null = noch keine Daten), b = Vorjahr.
export function groupedBars({ a, b, yFormat, label }) {
  const max = Math.max(...a.filter((v) => v !== null), ...b, 0.01);
  const gw = (W - L - R) / 12, bw = gw * 0.36, Y = (v) => T + (1 - v / max) * (H - T - B);
  const grid = ticks(0, max).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="ax" x="${L - 4}" y="${(Y(v) + 3).toFixed(1)}" text-anchor="end">${esc(yFormat(v))}</text>`).join('');
  const bar = (v, x, c) => (v === null || v <= 0 ? '' : `<rect class="${c}" x="${x.toFixed(1)}" y="${Y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - B - Y(v)).toFixed(1)}"/>`);
  const groups = MONTHS.map((m, i) => { const x = L + i * gw; return `${bar(b[i], x + gw * 0.1, 'sb')}${bar(a[i], x + gw * 0.1 + bw + 1, 'sa')}<text class="ax" x="${(x + gw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${m[0]}</text>`; }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}${groups}</svg>`;
}
