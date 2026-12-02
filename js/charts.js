// Diagramme als reines SVG (kein Inline-Style, passt zur CSP). Farben über CSS-Klassen/Variablen.
// Marken nach den Regeln: Linie 2 px, Marker r=4 mit 2-px-Ring in Flächenfarbe, Raster als solide Haarlinie,
// Balken max. 24 px mit 4 px runder Kappe. Werte erreichst du per Berührung/Hover/Pfeiltasten (Anzeige über dem Diagramm).
import { toMs, fromMs, lastOnOrBefore } from './series.js';
import { fmtDate, fmtPctPlain, esc } from './format.js';

const W = 360, H = 220, L = 48, R = 12, T = 10, B = 24;
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
export { MONTHS };
const REG = new Map();

const range = (vals) => {
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
};
const ticks = (lo, hi) => [0, 1, 2, 3].map((i) => lo + ((hi - lo) * i) / 3);
const thin = (pts, max = 320) => (pts.length <= max ? pts : pts.filter((_, i) => i % Math.ceil(pts.length / max) === 0 || i === pts.length - 1));
const readout = (id) => `<div class="readout" data-readout="${id}" aria-live="polite"></div>`;

// lines: [{cls, label, points: [[ISO-Datum, y]], area?}]; erste Linie ist die Leitlinie für das Einrasten.
export function lineChart({ id, lines, yFormat, valFormat, label }) {
  const all = lines.flatMap((l) => l.points);
  if (all.length < 2) return '';
  const xs = all.map((p) => toMs(p[0])), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const [lo, hi] = range(all.map((p) => p[1]));
  const X = (d) => L + ((toMs(d) - x0) / (x1 - x0 || 1)) * (W - L - R);
  const Y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  REG.set(id, { type: 'line', lines, x0, x1, X, Y, valFormat, yFormat });
  const f = (n) => n.toFixed(1);
  const grid = ticks(lo, hi).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${f(Y(v))}" y2="${f(Y(v))}"/><text class="ax" x="${L - 6}" y="${f(Y(v) + 3)}" text-anchor="end">${esc(yFormat(v))}</text>`).join('');
  const zero = lo < 0 && hi > 0 ? `<line class="zero" x1="${L}" x2="${W - R}" y1="${f(Y(0))}" y2="${f(Y(0))}"/>` : '';
  const paths = lines.map((l) => {
    const pts = thin(l.points), d = pts.map((p, i) => `${i ? 'L' : 'M'}${f(X(p[0]))} ${f(Y(p[1]))}`).join('');
    const area = l.area ? `<defs><linearGradient id="ga-${id}" class="${l.cls}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="gs0"/><stop offset="1" class="gs1"/></linearGradient></defs><path class="area ${l.cls}" fill="url(#ga-${id})" d="${d}L${f(X(pts.at(-1)[0]))} ${H - B}L${f(X(pts[0][0]))} ${H - B}Z"/>` : '';
    return `${area}<path class="line ${l.cls}" d="${d}"/>`;
  }).join('');
  const ends = lines.map((l) => { const p = l.points.at(-1); return `<circle class="mk ring ${l.cls}" cx="${f(X(p[0]))}" cy="${f(Y(p[1]))}" r="4"/>`; }).join('');
  const hover = lines.map((l, i) => `<circle class="mk ring ${l.cls}" data-s="${i}" r="4" visibility="hidden"/>`).join('');
  const first = fmtDate(fromMs(x0)), last = fmtDate(fromMs(x1));
  return `${readout(id)}<svg class="chart" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${esc(label)}">${grid}${zero}<line class="axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>${paths}${ends}<line class="xh" data-xh y1="${T}" y2="${H - B}" visibility="hidden"/>${hover}<text class="ax" x="${L}" y="${H - 6}">${first}</text><text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">${last}</text></svg>`;
}

const topRounded = (x, y, w, h, r) => {
  if (h <= 0) return '';
  r = Math.min(r, h, w / 2);
  return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
};

// Mehrere Jahre je Monat (Balken). series: [{label, slot, values: 12 Werte oder null}]; totals: [{label, slot, value}].
// Farbe folgt dem Jahr (slot), nicht der Reihenfolge der Auswahl.
export function multiBars({ id, series, totals, yFormat, valFormat, label }) {
  const max = Math.max(...series.flatMap((s) => s.values.filter((v) => v !== null)), 0.01);
  const n = series.length, gw = (W - L - R) / 12, bw = Math.max(Math.min(10, (gw * 0.82 - (n - 1)) / n), 2), Y = (v) => T + (1 - v / max) * (H - T - B);
  REG.set(id, { type: 'multibars', series, totals, valFormat });
  const f = (x) => x.toFixed(1);
  const grid = ticks(0, max).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${f(Y(v))}" y2="${f(Y(v))}"/><text class="ax" x="${L - 6}" y="${f(Y(v) + 3)}" text-anchor="end">${esc(yFormat(v))}</text>`).join('');
  const groups = MONTHS.map((m, i) => {
    const x = L + i * gw, cx = x + gw / 2, start = cx - (n * bw + (n - 1)) / 2;
    const bars = series.map((s, k) => { const v = s.values[i]; return v === null || v <= 0 ? '' : `<path class="yb yc${s.slot}" d="${topRounded(+f(start + k * (bw + 1)), +f(Y(v)), +f(bw), +f(H - B - Y(v)), 3)}"/>`; }).join('');
    return `<g class="bargrp">${bars}<text class="ax" x="${f(cx)}" y="${H - 8}" text-anchor="middle">${m[0]}</text><rect class="hit" data-i="${i}" x="${f(x)}" y="${T}" width="${f(gw)}" height="${H - T - B}"/></g>`;
  }).join('');
  return `${readout(id)}<svg class="chart" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}<line class="axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>${groups}</svg>`;
}

// Kumulierte Linien je Jahr über die Monate. series: [{label, slot, cum: 12 Werte oder null}].
export function cumLines({ id, series, totals, yFormat, valFormat, label }) {
  const max = Math.max(...series.flatMap((s) => s.cum.filter((v) => v !== null)), 0.01) * 1.06;
  const gw = (W - L - R) / 12, X = (i) => L + (i + 0.5) * gw, Y = (v) => T + (1 - v / max) * (H - T - B), f = (x) => x.toFixed(1);
  REG.set(id, { type: 'cum', series, totals, valFormat, X, Y });
  const grid = ticks(0, max).map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${f(Y(v))}" y2="${f(Y(v))}"/><text class="ax" x="${L - 6}" y="${f(Y(v) + 3)}" text-anchor="end">${esc(yFormat(v))}</text>`).join('');
  const lines = series.map((s) => {
    const pts = s.cum.map((v, i) => (v === null ? null : [i, v])).filter(Boolean);
    return `<path class="line yc${s.slot}" d="${pts.map((p, k) => `${k ? 'L' : 'M'}${f(X(p[0]))} ${f(Y(p[1]))}`).join('')}"/>`;
  }).join('');
  const ends = series.map((s) => { const last = s.cum.reduce((a, v, i) => (v !== null ? i : a), -1); return last < 0 ? '' : `<circle class="mk ring yc${s.slot}" cx="${f(X(last))}" cy="${f(Y(s.cum[last]))}" r="4"/>`; }).join('');
  const hover = series.map((s, k) => `<circle class="mk ring yc${s.slot}" data-s="${k}" r="4" visibility="hidden"/>`).join('');
  const labels = MONTHS.map((m, i) => `<text class="ax" x="${f(X(i))}" y="${H - 8}" text-anchor="middle">${m[0]}</text>`).join('');
  return `${readout(id)}<svg class="chart" data-chart="${id}" viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${esc(label)}">${grid}<line class="axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>${lines}${ends}<line class="xh" data-xh y1="${T}" y2="${H - B}" visibility="hidden"/>${hover}${labels}</svg>`;
}

// Kompakte Farbkacheln ohne Werte: Zeilen = Jahre, Spalten = Monate; levels 0..5 (0 = keine Investition, 1 rot … 5 grün), null = Zukunft.
export function heatMap({ rows, label }) {
  const cw = (W - 38) / 12, rh = 24, top = 16, hgt = top + rows.length * rh + 2, f = (x) => x.toFixed(1);
  const head = MONTHS.map((m, i) => `<text class="ax" x="${f(38 + i * cw + cw / 2 - 1.5)}" y="11" text-anchor="middle">${m[0]}</text>`).join('');
  const body = rows.map((r, k) => {
    const y = top + k * rh;
    const tiles = r.levels.map((lv, i) => (r.cells[i] === null ? '' : `<rect class="hl${lv}" x="${f(38 + i * cw)}" y="${y}" width="${f(cw - 3)}" height="${rh - 3}" rx="4"/>`)).join('');
    return `<text class="ax yr" x="0" y="${y + rh / 2 + 1}">${r.year}</text>${tiles}`;
  }).join('');
  return `<svg class="heat" viewBox="0 0 ${W} ${hgt}" role="img" aria-label="${esc(label)}">${head}${body}</svg>`;
}

// Eine Ganzheit in Teile (Klassen). Breite proportional, 2 px Abstand, 4 px Ecken, Anteil im Block wenn Platz ist.
export function segBar({ parts, label }) {
  const ps = parts.filter((p) => p.share > 0);
  if (!ps.length) return '';
  const gap = 2, total = W - gap * (ps.length - 1);
  let x = 0;
  const blocks = ps.map((p) => {
    const w = Math.max(p.share * total, 0), cur = x; x += w + gap;
    const txt = w >= 46 ? `<text class="seg-t k${p.slot}" x="${(cur + 8).toFixed(1)}" y="19">${fmtPctPlain(p.share)}</text>` : '';
    return `<rect class="k${p.slot}" x="${cur.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="28" rx="4"/>${txt}`;
  }).join('');
  const aria = ps.map((p) => `${p.label} ${fmtPctPlain(p.share)}`).join(', ');
  return `<svg class="segbar" viewBox="0 0 ${W} 28" role="img" aria-label="${esc(`${label}: ${aria}`)}">${blocks}</svg>`;
}

// ---------- Interaktion ----------
function fill(el, date, rows) {
  el.textContent = '';
  const d = document.createElement('div'); d.className = 'd'; d.textContent = date; el.append(d);
  for (const r of rows) {
    const s = document.createElement('span'); s.className = 'ro';
    const k = document.createElement('i'); k.className = `key ${r.cls}`;
    const n = document.createElement('span'); n.textContent = r.label;
    const v = document.createElement('b'); v.textContent = r.value;
    s.append(k, n, v); el.append(s);
  }
}

function bindLine(svg, el, e) {
  const lead = e.lines[0].points, xh = svg.querySelector('[data-xh]'), marks = [...svg.querySelectorAll('[data-s]')];
  let idx = lead.length - 1;
  const show = (i, active) => {
    idx = Math.max(0, Math.min(lead.length - 1, i));
    const date = lead[idx][0], px = e.X(date);
    xh.setAttribute('x1', px.toFixed(1)); xh.setAttribute('x2', px.toFixed(1));
    xh.setAttribute('visibility', active ? 'visible' : 'hidden');
    const rows = e.lines.map((l, s) => {
      const j = lastOnOrBefore(l.points, date, (p) => p[0]);
      const m = marks[s];
      if (j >= 0 && active) { m.setAttribute('cx', e.X(l.points[j][0]).toFixed(1)); m.setAttribute('cy', e.Y(l.points[j][1]).toFixed(1)); m.setAttribute('visibility', 'visible'); } else m.setAttribute('visibility', 'hidden');
      return { cls: l.cls, label: l.label, value: j >= 0 ? e.valFormat(l.points[j][1]) : '–' };
    });
    fill(el, fmtDate(date), rows);
  };
  const at = (ev) => {
    const r = svg.getBoundingClientRect(), vx = ((ev.clientX - r.left) / r.width) * W;
    const t = e.x0 + ((vx - L) / (W - L - R)) * (e.x1 - e.x0), d = fromMs(Math.round(t));
    let j = lastOnOrBefore(lead, d, (p) => p[0]);
    if (j < 0) j = 0; else if (j < lead.length - 1 && toMs(lead[j + 1][0]) - t < t - toMs(lead[j][0])) j++;
    show(j, true);
  };
  svg.addEventListener('pointermove', at); svg.addEventListener('pointerdown', at);
  svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') show(lead.length - 1, false); });
  svg.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); show(idx + (ev.key === 'ArrowLeft' ? -1 : 1), true); }
  });
  show(lead.length - 1, false);
}

// Summen aller Jahre stehen immer da; ein angetippter Monat kommt darüber.
function totalsRows(e) { return e.totals.map((t) => ({ cls: `yc${t.slot}`, label: t.label, value: e.valFormat(t.value) })); }
function fillTotals(el, head, rows, e) {
  fill(el, head, rows);
  const d = document.createElement('div'); d.className = 'd sumhead'; d.textContent = 'Summe'; el.append(d);
  for (const r of totalsRows(e)) {
    const s = document.createElement('span'); s.className = 'ro';
    const k = document.createElement('i'); k.className = `key ${r.cls}`;
    const n = document.createElement('span'); n.textContent = r.label;
    const v = document.createElement('b'); v.textContent = r.value;
    s.append(k, n, v); el.append(s);
  }
}

function bindMulti(svg, el, e, key) {
  const show = (i) => fillTotals(el, i === null ? '' : MONTHS[i], i === null ? [] : e.series.map((s) => ({ cls: `yc${s.slot}`, label: s.label, value: s[key][i] === null ? '–' : e.valFormat(s[key][i]) })), e);
  if (e.type === 'multibars') {
    svg.querySelectorAll('.hit').forEach((h) => { const i = +h.dataset.i; h.addEventListener('pointerenter', () => show(i)); h.addEventListener('pointerdown', () => show(i)); });
    svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') show(null); });
  } else {
    const xh = svg.querySelector('[data-xh]'), marks = [...svg.querySelectorAll('[data-s]')], gw = (W - L - R) / 12;
    const at = (ev) => {
      const r = svg.getBoundingClientRect(), vx = ((ev.clientX - r.left) / r.width) * W, i = Math.max(0, Math.min(11, Math.floor((vx - L) / gw)));
      xh.setAttribute('x1', e.X(i).toFixed(1)); xh.setAttribute('x2', e.X(i).toFixed(1)); xh.setAttribute('visibility', 'visible');
      e.series.forEach((s, k) => { const v = s.cum[i]; if (v === null) marks[k].setAttribute('visibility', 'hidden'); else { marks[k].setAttribute('cx', e.X(i).toFixed(1)); marks[k].setAttribute('cy', e.Y(v).toFixed(1)); marks[k].setAttribute('visibility', 'visible'); } });
      show(i);
    };
    svg.addEventListener('pointermove', at); svg.addEventListener('pointerdown', at);
    svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') { xh.setAttribute('visibility', 'hidden'); marks.forEach((m) => m.setAttribute('visibility', 'hidden')); show(null); } });
  }
  show(null);
}

export function bindCharts(root = document) {
  root.querySelectorAll('svg.chart[data-chart]').forEach((svg) => {
    const e = REG.get(svg.dataset.chart), el = root.querySelector(`[data-readout="${svg.dataset.chart}"]`);
    if (!e || !el) return;
    if (e.type === 'line') bindLine(svg, el, e); else bindMulti(svg, el, e, e.type === 'cum' ? 'cum' : 'values');
  });
}
