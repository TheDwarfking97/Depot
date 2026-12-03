import { parseExport, formatError, summarizeErrors } from './importer.js';
import * as db from './db.js';
import * as A from './analysis.js';
import * as S from './series.js';
import * as R from './reports.js';
import { BENCHMARKS, DEFAULT_BENCHMARKS, ISIN_RE, mergePoints, benchIsin } from './history.js';
import { parsePriceCsv, parsePastedPrices } from './pricecsv.js';
import { parsePastedAnnounced, mergeAnnounced } from './announced.js';
import { lineChart, multiBars, cumLines, segBar, bindCharts } from './charts.js';
import { weights as computeWeights, classNames, classOf, fundIsins, DIMENSIONS } from './weights.js';
import { makeExtras } from './views_extra.js';
import { buildBackup, validateBackup } from './backup.js';
import { fmtEur, fmtEur0, fmtNum, fmtNum0, fmtPct, fmtPctPlain, fmtDate, cls, esc } from './format.js';

const ICONS = {
  kpi: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  portfolio: '<path d="M3 17l5-6 4 3 8-9"/><path d="M3 21h18"/>',
  weights: '<circle cx="12" cy="12" r="9"/><path d="M12 3v9h9"/>',
  earn: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M9 13l3 3 3-3"/>',
  invest: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/>',
  import: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 20h16"/>',
};
// [id, Seitentitel, Beschriftung in der schmalen Tab-Leiste]
const TABS = [['portfolio', 'Portfolio', 'Portfolio'], ['kpi', 'Kennzahlen', 'KPIs'], ['weights', 'Gewichtung', 'Gewichte'], ['earn', 'Erträge', 'Erträge'], ['invest', 'Investiert', 'Investiert'], ['import', 'Import', 'Import']];
const state = {
  tab: 'portfolio', txs: [], history: {}, pos: [], series: null,
  settings: { benchmarks: { ...DEFAULT_BENCHMARKS }, transfers: 'ignore', classMap: {}, customClasses: [], theme: 'system', dimMaps: { region: {}, sector: {} }, dimCustom: { region: [], sector: [] }, allowance: 1000, announced: [], goal: { target: 0, rate: 0.05, monthly: null } }, allTxs: [], classOpen: false,
  earnYears: null, earnMode: 'bars',
  sub: null, detail: null, txf: { q: '', kind: 'all', year: 'all', isin: null, limit: 100 }, dim: 'cls', taxYear: null, backup: null,
  period: 'YTD', mode: 'perf', bench: { ftse: true, sp500: true, dax: true }, cat: 'income', metric: 'paidIn',
  importResult: null, priceResult: null, announcedResult: null, message: null,
};
const BM_CLS = { ftse: 'c1', sp500: 'c2', dax: 'c3' };
const $ = (s) => document.querySelector(s);
const msg = (kind, html) => `<div class="msg ${kind}" role="${kind === 'err' ? 'alert' : 'status'}">${html}</div>`;
const todayIso = () => new Date().toLocaleDateString('en-CA');
const orDash = (x, f) => (x === null || x === undefined || Number.isNaN(x) ? '–' : f(x));
const yesterdayIso = () => S.addDays(todayIso(), -1);
const bmPoints = (id) => state.history[benchIsin(state.settings, id)]?.points;

async function load() {
  state.allTxs = (await db.getAll('transactions')).map((t) => ({ ...t, type: t.typeRaw === 'Dividend' ? 'dividend' : t.type })); // alte Importe: Dividende getrennt führen
  state.history = Object.fromEntries((await db.getAll('history')).map((h) => [h.id, h]));
  // Früher einzeln gespeicherte Kurse (manuell/CSV) in die Historie übernehmen.
  const oldQuotes = await db.getAll('quotes');
  for (const q of oldQuotes) {
    const date = S.fromMs(q.ts), points = mergePoints(state.history[q.isin]?.points, [[date, q.price]]);
    state.history[q.isin] = { id: q.isin, points, lastDate: points.at(-1)[0] };
    await db.put('history', state.history[q.isin]);
  }
  if (oldQuotes.length) await db.clearStore('quotes');
  state.settings = await db.getSettings();
  applyTheme();
  applyTxSettings();
}
// Aus den rohen Buchungen die ausgewerteten machen: Depotüberträge standardmäßig ausklammern (die Käufe stehen schon in
// der Historie; Kapitalmaßnahmen bleiben), Auszahlungen nach Klasse als Dividende (Aktie) oder Ausschüttung (ETF) einordnen.
function applyTxSettings() {
  const st = state.settings, funds = fundIsins(state.allTxs, st.classMap);
  state.txs = state.allTxs
    .filter((t) => st.transfers === 'include' || t.corp || (t.type !== 'transferIn' && t.type !== 'transferOut'))
    .map((t) => (t.type === 'distribution' ? { ...t, type: funds.has(t.isin) ? 'distribution' : 'dividend' } : t));
  recompute();
}
function recompute() {
  state.pos = A.positions(state.txs, S.latestQuotes(state.history));
  state.series = S.buildSeries(state.txs, state.history);
}

function render() {
  $('#tabs').innerHTML = TABS.map(([id, title, l]) => `<button data-tab="${id}" aria-label="${title}" ${id === state.tab ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg><span>${l}</span></button>`).join('');
  $('#title').textContent = state.sub === 'tx' ? 'Buchungen' : state.sub === 'matrix' ? 'Monate im Jahresvergleich' : state.sub === 'detail' ? (state.pos.find((q) => q.isin === state.detail)?.name || 'Position') : TABS.find(([id]) => id === state.tab)[1];
  const m = state.message ? msg(state.message.kind, state.message.html) : '';
  state.message = null;
  $('#view').innerHTML = m + (state.sub === 'tx' ? X.txView() : state.sub === 'matrix' ? X.matrixView() : state.sub === 'detail' ? X.detail() : views[state.tab]());
  bindCharts($('#view'));
}

function applyTheme() {
  const t = state.settings.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  try { if (t === 'light' || t === 'dark') localStorage.setItem('depot-theme', t); else localStorage.removeItem('depot-theme'); } catch { /* egal */ }
}

const needData = () => `<div class="empty">Noch keine Daten.<div class="actions center"><button class="primary" data-go="import">CSV importieren</button></div></div>`;
const kpi = (l, v, c = '', sub = '') => `<div class="card kpi"><small>${l}</small><b class="${c}">${v}</b>${sub ? `<div class="small mute">${sub}</div>` : ''}</div>`;
const chips = (items, active, attr, fit = false) => `<div class="chips${fit ? ' fit' : ''}" role="group">${items.map(([id, l]) => `<button class="chip" data-${attr}="${id}" aria-pressed="${id === active}">${l}</button>`).join('')}</div>`;
const benchChips = () => `<div class="chips" role="group" aria-label="Benchmarks">${BENCHMARKS.map((b) => `<button class="chip bm ${BM_CLS[b.id]}" data-bench="${b.id}" aria-pressed="${state.bench[b.id]}"><i class="dot ${BM_CLS[b.id]}"></i>${b.label}</button>`).join('')}</div>`;
const sign = (x) => (x > 0 ? '+' : '');

function statusLine() {
  const dates = Object.values(state.history).map((h) => h.lastDate).filter(Boolean).sort();
  const need = coverage().filter((c) => !c.points);
  return `<div class="card status"><div class="small mute">${dates.length ? `Schlusskurse bis ${fmtDate(dates.at(-1))}` : 'Noch keine Kurse'}${need.length ? ` · ohne Kurse: ${need.map((c) => esc(c.label)).join(', ')}` : ''}</div>
    <button class="ghost" data-go="import">Kurse eintragen</button></div>`;
}

// Rendite gibt es nur aus echten Kursen. Hier steht, ab wann und welche Werte fehlen.
function nameList(isins) {
  const n = isins.map((i) => state.pos.find((p) => p.isin === i)?.name || state.allTxs.findLast((t) => t.isin === i)?.description || i);
  return esc(n.slice(0, 6).join(', ') + (n.length > 6 ? ` +${n.length - 6}` : ''));
}
function coverageNote() {
  const c = state.series?.coverage;
  if (!c) return '';
  if (!state.series.total) return msg('info', `<b>Keine Rendite ohne echte Kurse.</b> ${c.blockers.length ? `Es fehlen Kurse für: ${nameList(c.blockers)}.` : 'Es liegen noch keine Kurse vor.'} Lade unter „Import“ die Kurshistorie.`);
  if (!c.complete) return msg('info', `Rendite erst ab ${fmtDate(c.start)}. Davor fehlen Kurse für: ${nameList(c.blockers)}.`);
  return '';
}
function noSeriesHint() { return `${statusLine()}${coverageNote()}`; }

// Kursabdeckung: Positionen + Benchmarks
function coverage() {
  const isins = [...new Set(state.txs.filter((t) => t.isin).map((t) => t.isin))];
  const row = (id, label, isin) => ({ id, label, isin, points: state.history[isin]?.points?.length ?? 0, last: state.history[isin]?.lastDate ?? null });
  return [...isins.map((i) => row(i, state.pos.find((p) => p.isin === i)?.name || i, i)), ...BENCHMARKS.map((b) => row(b.id, b.label, benchIsin(state.settings, b.id)))];
}

// ---------- Ansichten ----------
function seriesWindow() {
  const s = state.series;
  if (!s?.total || s.dates.length < 2) return null;
  return { s, r: S.periodRange(s.dates, state.period) };
}

function compareRows(w) {
  const { s, r } = w, st = S.periodStats(s.total, r.start, r.end);
  const rows = [{ label: 'Portfolio', cls: 'c0', pct: st.pct, vola: S.volatility(s.dates, s.total.rets, r.start, r.end), dd: S.maxDrawdown(s.total.index.slice(r.start, r.end + 1)) }];
  for (const b of BENCHMARKS) {
    if (!state.bench[b.id]) continue;
    const ps = S.pointsStats(bmPoints(b.id), r.from, r.to);
    rows.push({ label: b.label, cls: BM_CLS[b.id], pct: ps?.pct ?? null, vola: ps?.vola ?? null, dd: ps?.dd ?? null, since: ps?.since, missing: !ps });
  }
  return rows;
}

const X = makeExtras({ state, kpi, chips, msg, orDash, sign, todayIso });
const parseDe = (v) => { const t = String(v).trim().replace(/\./g, '').replace(',', '.'); return t === '' ? null : Number(t); };
async function patchSettings(p) { state.settings = { ...state.settings, ...p }; await db.saveSettings(state.settings); }

const views = {
  kpi() {
    if (!state.txs.length) return needData();
    const pos = state.pos, t = A.totals(pos), al = A.allocation(pos), today = todayIso();
    const w = seriesWindow();
    let perf = '', cmp = '';
    const ttm = R.sumRange(state.txs, 'income', S.addDays(today, -365), today);
    const inv = R.investKpis(state.txs, today);
    const costs = R.sumRange(state.txs, 'fee', '0000-00-00', today) + R.sumRange(state.txs, 'tax', '0000-00-00', today);
    if (w) {
      const { s, r } = w, end = r.end, all = S.periodStats(s.total, 0, end), days = S.daysBetween(s.dates[0], s.dates[end]);
      const ytdR = S.periodRange(s.dates, 'YTD'), ytd = S.periodStats(s.total, ytdR.start, end), cur = S.periodStats(s.total, r.start, end);
      const pa = days >= 90 ? (1 + all.pct) ** (365 / days) - 1 : null;
      const xi = t.value !== null && days >= 90 ? S.xirrFromTxs(state.txs, t.value, s.dates[end]) : null;
      const vola = S.volatility(s.dates, s.total.rets, r.start, end), dd = S.maxDrawdown(s.total.index.slice(r.start, end + 1));
      perf = `<h2>Performance</h2><div class="grid">
        ${kpi(`Rendite ${state.period === 'MAX' ? 'gesamt' : state.period}`, orDash(cur.pct, fmtPct), cls(cur.pct), `${sign(cur.gain)}${fmtEur(cur.gain)}`)}
        ${state.period === 'YTD' ? kpi('Rendite gesamt', orDash(all.pct, fmtPct), cls(all.pct), 'seit Beginn') : kpi('Rendite YTD', orDash(ytd.pct, fmtPct), cls(ytd.pct))}
        ${kpi('Rendite p. a.', orDash(pa, fmtPct), cls(pa), 'seit Beginn, ab 3 Monaten')}
        ${kpi('Persönliche Rendite', orDash(xi, fmtPct), cls(xi), 'XIRR p. a., mit Zahlungszeitpunkten')}
        ${kpi('Volatilität p. a.', orDash(vola, fmtPctPlain), '', vola === null ? 'zu wenige Kurse' : 'Schwankung der Tagesrenditen')}
        ${kpi('Max. Rückgang', orDash(dd, fmtPct), cls(dd), 'größter Verlust vom Hoch')}
        ${X.riskCards(w, bmPoints('ftse'))}</div>`;
      const rows = compareRows(w);
      cmp = `<h2>Vergleich mit Benchmarks · ${state.period === 'MAX' ? 'Max' : state.period}</h2>${benchChips()}
        <div class="card"><table class="cmp"><thead><tr><th></th><th>Rendite</th><th>Vorsprung</th><th>Vola</th><th>Rückgang</th></tr></thead><tbody>
        ${rows.map((x, i) => `<tr><th><span class="dot ${x.cls}"></span>${x.label}${x.since ? `<div class="small mute">ab ${fmtDate(x.since)}</div>` : ''}</th>
          <td class="${cls(x.pct)}">${orDash(x.pct, fmtPct)}</td>
          <td class="${i ? cls(rows[0].pct - x.pct) : ''}">${i && x.pct !== null && rows[0].pct !== null ? `${sign(rows[0].pct - x.pct)}${((rows[0].pct - x.pct) * 100).toFixed(1).replace('.', ',')} PP` : '–'}</td>
          <td>${orDash(x.vola, fmtPctPlain)}</td><td>${orDash(x.dd, fmtPct)}</td></tr>${x.missing ? `<tr><td colspan="5" class="small warn">Keine Kurse für ${x.label} geladen.</td></tr>` : ''}`).join('')}
        </tbody></table><p class="small mute">Benchmarks sind EUR-notierte, thesaurierende ETFs (Gesamtrendite in EUR). Vorsprung = deine Rendite minus Benchmark, in Prozentpunkten (PP).</p></div>`;
    }
    const top = al.items.slice().sort((a, b) => b.share - a.share)[0];
    return `${statusLine()}
      ${w ? chips(S.PERIODS, state.period, 'period', true) : ''}
      ${coverageNote()}
      ${w?.r.short ? msg('info', `Zeitraum reicht weiter zurück als die Daten – gezeigt ab ${fmtDate(w.r.from)}.`) : ''}
      <section class="hero"><small>${t.value !== null ? 'Portfoliowert' : 'Einstandswert (ohne Kurse)'}</small>
        <div class="hero-num">${fmtEur0(t.value !== null ? t.value : t.cost)}</div>
        ${t.unrealized !== null ? `<div class="hero-sub ${cls(t.unrealized)}">${sign(t.unrealized)}${fmtEur(t.unrealized)}${t.cost > 0 ? ` (${fmtPct(t.unrealized / t.cost)})` : ''} unrealisiert</div>` : `<div class="hero-sub mute">${t.missingQuotes ? `${t.missingQuotes} Position(en) ohne Kurs` : ''}</div>`}</section>
      <div class="grid">
        ${kpi('Einstandswert', fmtEur(t.cost))}
        ${kpi('Realisiert', fmtEur(t.realized), cls(t.realized))}</div>
      ${perf}${cmp}
      <h2>Erträge & Kosten</h2><div class="grid">
        ${kpi('Dividendenrendite', t.value ? fmtPctPlain(ttm / t.value) : '–', '', `letzte 12 Monate, auf Marktwert · ${fmtEur(ttm)}`)}
        ${kpi('Rendite auf Einstand', t.cost ? fmtPctPlain(ttm / t.cost) : '–', '', 'Yield on Cost, 12 Monate')}
        ${kpi('Gebühren + Steuern', fmtEur(costs), '', inv.paidIn > 0 ? `${fmtPctPlain(costs / inv.paidIn)} des eingezahlten Kapitals` : '')}
        ${kpi('Erträge gesamt', fmtEur(t.distributions))}</div>
      <h2>Aufbau</h2><div class="grid">
        ${kpi('Positionen', al.items.length)}
        ${X.concentrationCards()}
        ${kpi('Investiert Ø/Monat', fmtEur0(inv.investedAvg12), '', 'Käufe minus Verkäufe, 12 Monate')}
        ${kpi('Eingezahlt', fmtEur0(inv.paidIn), '', 'Einzahlungen minus Auszahlungen')}</div>
      ${X.goal(t.value !== null ? t.value : t.cost, inv.paidInAvg12)}`;
  },

  portfolio() {
    if (!state.txs.length) return needData();
    const w = seriesWindow();
    if (!w) return noSeriesHint();
    const { s, r } = w, st = S.periodStats(s.total, r.start, r.end), perf = state.mode === 'perf';
    const lines = [], legend = [];
    const base = s.total.index[r.start], v0 = s.total.value[r.start] || s.total.value.find((v) => v > 0) || 1;
    const pLine = [];
    for (let i = r.start; i <= r.end; i++) pLine.push([s.dates[i], perf ? (s.total.index[i] / base - 1) * 100 : s.total.value[i]]);
    lines.push({ cls: 'c0', label: 'Portfolio', points: pLine, area: true });
    legend.push(['Portfolio', 'c0', perf ? fmtPct(st.pct) : fmtEur0(st.valueEnd)]);
    for (const b of BENCHMARKS) {
      if (!state.bench[b.id]) continue;
      const pts = S.rebasedLine(bmPoints(b.id), s.dates, r.start, r.end);
      if (pts.length < 2) { legend.push([b.label, BM_CLS[b.id], 'keine Kurse']); continue; }
      lines.push({ cls: BM_CLS[b.id], label: b.label, points: pts.map(([d, f]) => [d, perf ? (f - 1) * 100 : f * v0]) });
      legend.push([b.label, BM_CLS[b.id], perf ? fmtPct(pts.at(-1)[1] - 1) : fmtEur0(pts.at(-1)[1] * v0)]);
    }
    const chart = lineChart({ id: 'pf', lines, label: perf ? 'Performance im Zeitraum' : 'Portfoliowert im Zeitraum', yFormat: perf ? (v) => `${v.toFixed(0)} %` : (v) => fmtEur0(v), valFormat: perf ? (v) => fmtPct(v / 100) : (v) => fmtEur(v) });
    const list = s.isins.map((isin) => {
      const x = s.byIsin[isin];
      if (!(x.value[r.end] > 0) && !(x.value[r.start] > 0)) return null;
      const ps = S.periodStats(x, r.start, r.end), p = state.pos.find((q) => q.isin === isin);
      return { isin, name: p?.name || isin, value: x.value[r.end], ...ps };
    }).filter(Boolean).sort((a, b) => b.value - a.value);
    const label = state.period === 'MAX' ? 'Max' : state.period;
    return `${statusLine()}
      ${chips([['perf', 'Performance'], ['value', 'Portfoliowert']], state.mode, 'mode')}
      ${chips(S.PERIODS, state.period, 'period', true)}${benchChips()}
      ${coverageNote()}
      ${r.short ? msg('info', `Zeitraum reicht weiter zurück als die Daten – gezeigt ab ${fmtDate(r.from)}.`) : ''}
      <section class="hero"><small>${perf ? `Rendite ${label}` : 'Portfoliowert'}</small>
        <div class="hero-num ${perf ? cls(st.pct) : ''}">${perf ? fmtPct(st.pct) : fmtEur0(st.valueEnd)}</div>
        <div class="hero-sub ${cls(st.gain)}">${sign(st.gain)}${fmtEur(st.gain)} Gewinn/Verlust im Zeitraum</div></section>
      <div class="card">
        ${chart}
        ${legend.filter((x) => x[2] === 'keine Kurse').map((x) => `<p class="small warn">Keine Kurse für ${esc(x[0])} – im Import eintragen.</p>`).join('')}
        ${perf ? '' : '<p class="small mute">Benchmarks sind auf den Startwert des Portfolios normiert.</p>'}</div>
      ${X.contribution(w)}
      <h2>Positionen · ${label}</h2>
      ${list.map((p) => `<div class="card pos-row tap" data-pos="${esc(p.isin)}" role="button" tabindex="0"><div><b>${esc(p.name)}</b><div class="small mute">${esc(p.isin)}</div></div>
        <div class="right">${perf ? `<b class="${cls(p.pct)}">${orDash(p.pct, fmtPct)}</b><div class="small ${cls(p.gain)}">${sign(p.gain)}${fmtEur(p.gain)}</div>`
          : `<b>${fmtEur(p.value)}</b><div class="small ${cls(p.gain)}">${sign(p.gain)}${fmtEur(p.gain)}</div>`}</div></div>`).join('') || '<div class="empty">Keine Positionen im Zeitraum.</div>'}
      <div class="actions"><button class="ghost" data-go="import">Kurse eintragen</button></div>`;
  },

  weights() {
    if (!state.txs.length) return needData();
    const st = state.settings, dim = DIMENSIONS[state.dim], isCls = state.dim === 'cls';
    const map = isCls ? st.classMap : st.dimMaps[state.dim], custom = isCls ? st.customClasses : st.dimCustom[state.dim];
    const posF = state.pos.map((p) => ({ ...p, fund: classOf(p, st.classMap) === 'ETF' }));   // ETFs brauchen bei Region/Branche keine Zuordnung
    const w = computeWeights(posF, map, custom, dim), names = classNames(custom, dim.base);
    const dims = chips(Object.entries(DIMENSIONS).map(([id, d]) => [id, d.label]), state.dim, 'dim');
    if (!w.items.length) return dims + '<div class="empty">Keine offenen Positionen.</div>';
    const seg = segBar({ label: `Gewichtung nach ${dim.label}`, parts: w.classes.map((c) => ({ label: c.name, share: c.share, slot: c.slot })) });
    const free = dim.suggestions.filter((x) => !names.includes(x));
    return `${dims}<section class="hero"><small>${w.basis} gesamt</small><div class="hero-num">${fmtEur0(w.total)}</div>
        <div class="hero-sub mute">${w.items.length} Positionen · ${w.classes.length} ${dim.label === 'Assetklasse' ? 'Klassen' : 'Gruppen'}${w.missing ? ` · Basis Einstand, für ${w.missing} Position(en) fehlen Kurse` : ''}</div></section>
      <h2>Nach ${dim.label}</h2><div class="card">${seg}
        ${w.classes.map((c) => `<div class="row"><div><i class="dot k${c.slot}"></i> ${esc(c.name)}<div class="small mute">${c.count} Position(en)</div></div><div><b>${fmtPctPlain(c.share)}</b><div class="small mute">${fmtEur0(c.amount)}</div></div></div>`).join('')}</div>
      <h2>Nach Position</h2>
      ${w.items.map((i) => X.tapRow(i.isin, `<div class="top"><span class="name">${esc(i.name)}</span><span class="pct">${fmtPctPlain(i.share)}</span></div>
        <progress max="100" value="${(i.share * 100).toFixed(1)}" aria-label="${esc(i.name)} ${fmtPctPlain(i.share)}"></progress>
        <div class="sub"><span><i class="dot k${i.slot}"></i>${esc(i.cls)}</span><span>${fmtEur0(i.amount)}</span></div>`, 'rank')).join('')}
      <details class="card" id="classdet" ${state.classOpen ? 'open' : ''}><summary>${esc(dim.label)} zuordnen</summary>
        <p class="small mute">${isCls ? 'Die App schätzt die Klasse aus dem Namen (Aktie, ETF, Derivat). Hier kannst du jede Position umstellen und eigene Klassen anlegen.' : dim.label === 'Region' ? 'Die Region schätzt die App aus dem Länderkürzel der ISIN (Sitzland der Aktie), du kannst sie ändern. ETFs brauchen keine Zuordnung und stehen in einer eigenen Gruppe.' : 'Die Branche kann die App nicht erkennen. Lege Gruppen an und ordne deine Aktien zu. ETFs brauchen keine Zuordnung und stehen in einer eigenen Gruppe.'}</p>
        ${free.length ? `<div class="chips">${free.map((x) => `<button class="chip" data-suggest="${esc(x)}">+ ${esc(x)}</button>`).join('')}</div>` : ''}
        ${w.items.filter((i) => !i.fund || isCls).map((i, n) => `<label for="cl-${n}">${esc(i.name)}</label><select id="cl-${n}" data-cls="${esc(i.isin)}"><option value="">Automatisch (${esc(dim.guess({ name: i.name, isin: i.isin }))})</option>${names.map((c) => `<option value="${esc(c)}" ${map[i.isin] === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`).join('')}
        <label for="newclass">Neue Gruppe anlegen</label><input id="newclass" type="text" maxlength="24" placeholder="Name der Gruppe">
        <div class="actions"><button class="ghost" id="addclass">Hinzufügen</button></div>
        <p class="small mute">Die ersten sechs Gruppen haben eigene Farben, weitere erscheinen grau.</p></details>`;
  },

  earn() {
    if (!state.txs.length) return needData();
    const today = todayIso(), y = Number(today.slice(0, 4));
    const cats = ['dividend', 'distribution', 'interest', 'fee', 'tax'];
    const card = (c) => {
      const x = R.ytdSummary(state.txs, c, today), neg = c === 'fee' || c === 'tax';
      return kpi(`${R.CATEGORIES[c].label} ${y} YTD`, fmtEur(x.ytd), '', `Vorjahr bis heute ${fmtEur(x.ytdPrev)}${x.deltaPct !== null ? ` (${fmtPct(x.deltaPct)})` : ''}<br>Vorjahr gesamt ${fmtEur(x.prevYear)}`);
    };
    const realizedCard = (td, yr) => {
      const x = R.realizedSummary(state.pos, td);
      return kpi(`Realisiert ${yr} YTD`, `${sign(x.ytd)}${fmtEur(x.ytd)}`, cls(x.ytd), `Vorjahr bis heute ${fmtEur(x.ytdPrev)}${x.deltaPct !== null ? ` (${fmtPct(x.deltaPct)})` : ''}<br>Vorjahr gesamt ${fmtEur(x.prevYear)}<br>Gewinne/Verluste aus Verkäufen`);
    };
    const all = R.monthlySeries(state.txs, state.cat, today), label = R.CATEGORIES[state.cat].label;
    const avail = all.map((x) => x.year), sel = (state.earnYears ?? [y, y - 1]).filter((yr) => avail.includes(yr)).sort((a, b) => b - a).slice(0, 4);
    const picked = sel.length ? sel : [avail[0]], slot = (yr) => Math.min(y - yr + 1, 7);       // Farbe folgt dem Jahr: aktuelles Jahr = Slot 1
    const rows = picked.map((yr) => all.find((x) => x.year === yr));
    const series = rows.map((r) => ({ label: r.year === y ? `${r.year} (bisher)` : String(r.year), slot: slot(r.year), values: r.months, cum: r.cum }));
    const totals = rows.map((r, k) => ({ label: series[k].label, slot: series[k].slot, value: r.total }));
    const common = { id: 'earn', series, totals, yFormat: fmtEur0, valFormat: fmtEur };
    const chart = state.earnMode === 'cum' ? cumLines({ ...common, label: `${label}, kumuliert je Monat` }) : multiBars({ ...common, label: `${label} je Monat` });
    const yearChips = `<div class="chips" role="group" aria-label="Jahre">${avail.slice(0, 8).map((yr) => `<button class="chip" data-year="${yr}" aria-pressed="${picked.includes(yr)}"><i class="dot yc${slot(yr)}"></i>${yr}</button>`).join('')}</div>`;
    const MN = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
    return `<h2>Laufendes Jahr</h2><p class="small mute">Auszahlungen von Aktien zählen als Dividenden, die von ETFs und Fonds als Ausschüttungen (nach der Klasse unter „Gewichtung“).</p><div class="grid">${cats.map(card).join('')}${kpi('Erträge gesamt YTD', fmtEur(R.ytdSummary(state.txs, 'income', today).ytd), '', 'Dividenden + Ausschüttungen')}${realizedCard(today, y)}</div>
      <h2>Monatsvergleich</h2>${chips(Object.entries(R.CATEGORIES).map(([id, c]) => [id, c.label]), state.cat, 'cat')}
      ${yearChips}${chips([['bars', 'Balken'], ['cum', 'Kumuliert']], state.earnMode, 'emode')}
      <div class="card">${chart}
      <table class="cmp"><thead><tr><th>Monat</th>${series.map((x) => `<th>${esc(x.label)}</th>`).join('')}</tr></thead><tbody>
      ${MN.map((n, i) => `<tr><th>${n}</th>${rows.map((r) => `<td>${r.months[i] === null ? '·' : fmtEur(r.months[i])}</td>`).join('')}</tr>`).join('')}
      <tr class="sum"><th>Summe</th>${rows.map((r) => `<td>${fmtEur(r.total)}</td>`).join('')}</tr></tbody></table>
      <p class="small mute">Bis zu 4 Jahre wählbar. Beträge netto laut Export (nach Quellensteuer). Das laufende Jahr zählt bis heute.</p></div>
      ${X.dividends()}${X.taxYearSection()}`;
  },

  invest() {
    if (!state.txs.length) return needData();
    const today = todayIso(), k = R.investKpis(state.txs, today), cb = R.cashBalance(state.txs, today);
    return `<div class="grid">
      ${kpi('Eingezahlt', fmtEur0(k.paidIn), '', 'Einzahlungen minus Auszahlungen')}
      ${kpi('Investiert', fmtEur0(k.invested), '', 'alle Käufe minus alle Verkäufe')}
      ${kpi('Eingezahlt YTD', fmtEur0(k.paidInYtd), '', `Ø ${fmtEur0(k.paidInAvg12)} pro Monat (12 M.)`)}
      ${kpi('Investiert YTD', fmtEur0(k.investedYtd), '', `Ø ${fmtEur0(k.investedAvg12)} pro Monat (12 M.)`)}</div>
      <h2>Monate im Jahresvergleich</h2>${X.heatCard()}
      <h2>Barbestand laut Buchungen</h2><div class="card">
        <div class="row"><div><b>Rechnerischer Barbestand</b><div class="small mute">${cb.last ? `Stand letzte Buchung ${esc(fmtDate(cb.last))}` : ''}</div></div><div><b>${fmtEur(cb.total)}</b></div></div>
        <p class="small mute">Das sollte deinem Kontostand (Verrechnungskonto) bei Scalable entsprechen. Weicht er ab, fehlt eine Buchung im Export oder eine Zeile wurde nicht übernommen.</p>
        ${cb.rows.map((r) => `<div class="row"><div>${esc(r.label)}<div class="small mute">${r.count} Buchung(en)</div></div><div class="${cls(r.amount)}">${fmtEur(r.amount)}</div></div>`).join('')}
        <p class="small mute">Sparplan-Käufe sind in „Käufe“ enthalten und werden aus dem Barbestand bezahlt, der aus deinen Einzahlungen stammt. Deshalb zählen sie nicht zusätzlich als Einzahlung.</p></div>
      ${X.savings()}`;
  },

  import() {
    const st = state.settings, r = state.importResult;
    let result = '';
    if (r) {
      if (r.fatal.length) result = msg('err', `<b>Import nicht möglich</b><ul>${r.fatal.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
      else {
        const sum = summarizeErrors(r.errors);
        result = (r.errors.length ? msg('err', `<b>${r.errorLines} von ${r.total} Zeilen sind fehlerhaft</b><ul>${sum.shown.map((e) => `<li>${esc(e)}</li>`).join('')}${sum.more ? `<li>… und ${sum.more} weitere</li>` : ''}</ul>`) : '')
          + (r.warnings.length ? msg('info', r.warnings.map(esc).join('<br>')) : '')
          + msg(r.rows.length ? 'ok' : 'info', `${r.rows.length} gültige Buchung(en) bereit${r.skipped ? `, ${r.skipped} nicht ausgeführte übersprungen` : ''}.`)
          + (r.rows.length && state.allTxs.length ? msg('info', `Der bisherige Datensatz (${state.allTxs.length} Buchungen) wird <b>ersetzt</b>. Kurse, Klassenzuordnungen und Einstellungen bleiben erhalten.`) : '')
          + (r.rows.length ? `<div class="actions"><button class="primary" id="commit">${state.allTxs.length ? (r.errors.length ? 'Nur fehlerfreie Zeilen übernehmen und ersetzen' : 'Alten Datensatz ersetzen') : (r.errors.length ? 'Nur fehlerfreie Zeilen importieren' : 'Importieren')}</button><button class="ghost" id="cancel">Abbrechen</button></div>` : '');
      }
    }
    const cov = coverage();
    return `<div class="card"><b>Scalable-Export (CSV) importieren</b>
      <p class="mute">Die Datei wird nur in deinem Browser gelesen und in IndexedDB gespeichert. Ein neuer Import ersetzt den bisherigen Datensatz; Kurse und Einstellungen bleiben.</p>
      <input type="file" id="file" accept=".csv,text/csv" hidden><button class="primary" id="pick">CSV-Datei wählen</button></div>${result}
      <h2>Schlusskurse eintragen</h2><div class="card">
        <p class="mute">Es gibt keinen Online-Abruf. Du trägst die Schlusskurse selbst ein, jeder Tag landet in der Kurshistorie, die so mit der Zeit wächst.</p>
        <b>Einfügen</b>
        <label for="pdate">Datum für Zeilen ohne eigenes Datum (Standard: gestern)</label><input type="date" id="pdate" value="${yesterdayIso()}" max="${todayIso()}">
        <label for="paste">Eine Zeile je Wert: ISIN Kurs [Datum], z. B. IE00BK5BQT80 171,20</label>
        <textarea id="paste" rows="${Math.max(cov.length, 3)}" spellcheck="false" placeholder="IE00BK5BQT80 171,20&#10;US67066G1040 120,50 27.11.2026"></textarea>
        <div class="actions"><button class="primary" id="pparse">Prüfen</button></div>
        <hr><b>Kurs-CSV (auch mehrere Tage, z. B. zum Auffüllen der Vergangenheit)</b>
        <p class="mute">Spalten: <code>isin</code>, <code>price</code>, optional <code>date</code> (JJJJ-MM-TT), <code>currency</code> (nur EUR). Beispiel: <code>beispieldaten/beispiel_kurse.csv</code>.</p>
        <input type="file" id="pfile" accept=".csv,text/csv" hidden><button class="ghost" id="ppick">Kurs-CSV wählen</button></div>${priceHtml()}
      <h2>Angekündigte Dividenden</h2><div class="card">
        <p class="mute">Optional: Dividenden, die das Unternehmen schon angekündigt hat (z. B. aus dem Wochenbriefing). Sie zählen in der Prognose als <b>bestätigt</b>, alles andere bleibt Schätzung. Der Bruttobetrag wird mit deiner bisherigen Netto-Quote je Wert (Steuer aus deinen Buchungen) auf netto umgerechnet.</p>
        <label for="apaste">Eine Zeile je Auszahlung: ISIN Betrag je Stück (brutto, EUR) Zahltag</label>
        <textarea id="apaste" rows="3" spellcheck="false" placeholder="US0378331005 0,26 14.05.2027&#10;IE00BK5BQT80 0,12 2027-01-15"></textarea>
        <div class="actions"><button class="primary" id="aparse">Prüfen</button></div></div>${announcedHtml()}
      <h2>Benchmarks</h2><div class="card">
        <p class="mute">Vergleich in EUR über thesaurierende ETFs. Die Kurse trägst du wie oben für die ISIN ein. Bitte prüfe die ISINs.</p>
        ${BENCHMARKS.map((b) => `<label for="bm-${b.id}">${b.label} (ISIN)</label><input type="text" id="bm-${b.id}" value="${esc(benchIsin(st, b.id))}" autocapitalize="characters" spellcheck="false">`).join('')}
        <div class="actions"><button class="ghost" id="saveSettings">Speichern</button></div></div>
      <h2>Kursabdeckung</h2><div class="card">${cov.map((c) => `<div class="row"><div>${esc(c.label)}<div class="small mute">${esc(c.isin)}</div></div><div>${c.points ? `${c.points} Kurse<div class="small mute">bis ${fmtDate(c.last)}</div>` : '<span class="warn">keine Kurse</span>'}</div></div>`).join('') || '<span class="mute">Importiere zuerst deine Buchungen.</span>'}</div>
      <h2>Darstellung</h2><div class="card">${chips([['system', 'System'], ['light', 'Hell'], ['dark', 'Dunkel']], st.theme, 'theme')}<p class="small mute">„System“ folgt der Einstellung deines Handys.</p></div>
      <h2>Depotüberträge</h2><div class="card">
        <p class="mute">${state.allTxs.filter((t) => t.type === 'transferIn' || t.type === 'transferOut').length} Depotübertrag/-überträge (Security transfer) in den Daten. Stehen die Käufe dieser Werte schon in der Historie, würden Überträge den Bestand verdoppeln. Darum werden sie standardmäßig ignoriert.</p>
        ${chips([['ignore', 'Ignorieren'], ['include', 'Mitrechnen']], st.transfers, 'transfers')}</div>
      ${X.backupCard()}
      <h2>Daten</h2><div class="card"><p class="mute">${state.allTxs.length} Buchungen, ${Object.keys(state.history).length} Kursreihen gespeichert.</p><div class="actions"><button class="ghost" id="txopen">Buchungen ansehen</button><button class="ghost danger" id="wipe">Alle lokalen Daten löschen</button></div></div>`;
  },
};

function priceHtml() {
  const r = state.priceResult; if (!r) return '';
  if (r.fatal.length) return msg('err', `<b>Kurs-Import nicht möglich</b><ul>${r.fatal.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
  const shown = r.errors.slice(0, 20);
  return (r.errors.length ? msg('err', `<b>${r.errorLines} von ${r.total} Zeilen sind fehlerhaft</b><ul>${shown.map((e) => `<li>${esc(formatError(e))}</li>`).join('')}${r.errors.length > shown.length ? `<li>… und ${r.errors.length - shown.length} weitere</li>` : ''}</ul>`) : '')
    + (r.warnings.length ? msg('info', r.warnings.map(esc).join('<br>')) : '')
    + msg(r.rows.length ? 'ok' : 'info', `${r.rows.length} gültige(r) Kurs(e) bereit.`)
    + (r.rows.length ? `<div class="actions"><button class="primary" id="pcommit">${r.errors.length ? 'Nur fehlerfreie Zeilen übernehmen' : 'Kurse übernehmen'}</button><button class="ghost" id="pcancel">Abbrechen</button></div>` : '');
}

function announcedHtml() {
  const r = state.announcedResult, today = todayIso();
  const name = (isin) => state.pos.find((p) => p.isin === isin)?.name || isin;
  const stored = (state.settings.announced ?? []).filter((a) => a.date > today);
  let out = '';
  if (r) {
    if (r.fatal.length) out += msg('err', `<b>Eintragen nicht möglich</b><ul>${r.fatal.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
    else {
      const shown = r.errors.slice(0, 20);
      out += (r.errors.length ? msg('err', `<b>${r.errorLines} von ${r.total} Zeilen sind fehlerhaft</b><ul>${shown.map((e) => `<li>${esc(formatError(e))}</li>`).join('')}${r.errors.length > shown.length ? `<li>… und ${r.errors.length - shown.length} weitere</li>` : ''}</ul>`) : '')
        + (r.warnings.length ? msg('info', r.warnings.map(esc).join('<br>')) : '')
        + msg(r.rows.length ? 'ok' : 'info', `${r.rows.length} gültige Ankündigung(en) bereit.`)
        + (r.rows.length ? `<div class="actions"><button class="primary" id="acommit">${r.errors.length ? 'Nur fehlerfreie Zeilen übernehmen' : 'Übernehmen'}</button><button class="ghost" id="acancel">Abbrechen</button></div>` : '');
    }
  }
  if (stored.length) out += `<div class="card"><b>Gespeichert (${stored.length})</b>${stored.map((a) => `<div class="row"><div>${esc(name(a.isin))}<div class="small mute">Zahltag ${esc(fmtDate(a.date))}</div></div><div>${a.ps.toLocaleString("de-DE", { maximumFractionDigits: 4 })} € brutto je Stück</div></div>`).join('')}
    <div class="actions"><button class="ghost danger" id="aclear">Alle Ankündigungen löschen</button></div></div>`;
  return out;
}

// ---------- Kurse speichern ----------
async function savePrices(rows) {
  const byIsin = new Map();
  for (const r of rows) byIsin.set(r.isin, [...(byIsin.get(r.isin) ?? []), [r.date, r.price]]);
  for (const [isin, pts] of byIsin) {
    const points = mergePoints(state.history[isin]?.points, pts);
    state.history[isin] = { id: isin, points, lastDate: points.at(-1)[0] };
    await db.put('history', state.history[isin]);
  }
  await load();
}

// ---------- Ereignisse ----------
function openPos(isin) { state.sub = 'detail'; state.detail = isin; render(); scrollTo(0, 0); }
document.addEventListener('click', async (e) => {
  const posEl = e.target.closest('[data-pos]');
  if (posEl && !e.target.closest('button')) return openPos(posEl.dataset.pos);
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const d = b.dataset;
  if (d.tab || d.go) { state.tab = d.tab || d.go; state.sub = null; render(); scrollTo(0, 0); return; }
  if ('back' in d) { state.sub = null; state.detail = null; render(); scrollTo(0, 0); return; }
  if (d.year) {
    const yr = Number(d.year), cur = state.earnYears ?? [Number(todayIso().slice(0, 4)), Number(todayIso().slice(0, 4)) - 1];
    let next = cur.includes(yr) ? cur.filter((x) => x !== yr) : [...cur, yr];
    next = next.sort((a, b) => b - a).slice(0, 4);                                    // höchstens 4 Jahre, die ältesten fallen heraus
    state.earnYears = next.length ? next : cur; return render();
  }
  if (d.emode) { state.earnMode = d.emode; return render(); }
  if ('matrix' in d) { state.sub = 'matrix'; render(); scrollTo(0, 0); return; }
  if (d.dim) { state.dim = d.dim; state.classOpen = false; return render(); }
  if (d.taxyear) { state.taxYear = d.taxyear; return render(); }
  if (d.allow) { await patchSettings({ allowance: Number(d.allow) === 2000 ? 2000 : 1000 }); return render(); }
  if (d.txkind) { state.txf = { ...state.txf, kind: d.txkind, limit: 100 }; return render(); }
  if (d.alltx) { state.sub = 'tx'; state.txf = { q: '', kind: 'all', year: 'all', isin: d.alltx, limit: 100 }; render(); scrollTo(0, 0); return; }
  if (d.suggest) {
    const key = state.dim, list = [...state.settings.dimCustom[key], d.suggest];
    await patchSettings({ dimCustom: { ...state.settings.dimCustom, [key]: list } }); state.classOpen = true; return render();
  }
  if (b.id === 'txopen') { state.sub = 'tx'; state.txf = { q: '', kind: 'all', year: 'all', isin: null, limit: 100 }; render(); scrollTo(0, 0); return; }
  if (b.id === 'txmore') { state.txf = { ...state.txf, limit: state.txf.limit + 100 }; $('#txlist').innerHTML = X.txList(); return; }
  if (b.id === 'txclear') { state.txf = { ...state.txf, isin: null }; return render(); }
  if (b.id === 'backupDl') {
    const json = JSON.stringify(buildBackup(await db.exportAll())), url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `depot-sicherung-${todayIso()}.json`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    state.message = { kind: 'ok', html: 'Sicherung heruntergeladen. Bewahre die Datei sicher auf, sie enthält deine Buchungen.' }; return render();
  }
  if (b.id === 'rpick') return $('#rfile').click();
  if (b.id === 'rcancel') { state.backup = null; return render(); }
  if (b.id === 'rcommit') {
    const c = state.backup.counts; await db.replaceAll(state.backup.data); state.backup = null; await load();
    state.message = { kind: 'ok', html: `Wiederhergestellt: ${c.transactions} Buchungen und ${c.history} Kursreihen.` }; state.tab = 'portfolio'; state.sub = null; return render();
  }
  if (d.period) { state.period = d.period; return render(); }
  if (d.mode) { state.mode = d.mode; return render(); }
  if (d.bench) { state.bench[d.bench] = !state.bench[d.bench]; return render(); }
  if (d.cat) { state.cat = d.cat; return render(); }
  if (d.metric) { state.metric = d.metric; return render(); }
  if (d.theme) { state.settings = { ...state.settings, theme: d.theme }; await db.saveSettings(state.settings); applyTheme(); return render(); }
  if (b.id === 'addclass') {
    const isCls = state.dim === 'cls', dim = DIMENSIONS[state.dim], name = $('#newclass').value.trim();
    const custom = isCls ? state.settings.customClasses : state.settings.dimCustom[state.dim], names = classNames(custom, dim.base);
    state.classOpen = true;
    if (!name) { state.message = { kind: 'err', html: 'Bitte einen Namen eingeben.' }; return render(); }
    if (names.some((c) => c.toLowerCase() === name.toLowerCase())) { state.message = { kind: 'err', html: `„${esc(name)}“ gibt es schon.` }; return render(); }
    await patchSettings(isCls ? { customClasses: [...custom, name] } : { dimCustom: { ...state.settings.dimCustom, [state.dim]: [...custom, name] } });
    state.message = { kind: 'ok', html: `„${esc(name)}“ angelegt. Ordne unten Positionen zu.` }; return render();
  }
  if (d.transfers) { state.settings = { ...state.settings, transfers: d.transfers }; await db.saveSettings(state.settings); await load(); return render(); }
  if (b.id === 'pick') $('#file').click();
  else if (b.id === 'ppick') $('#pfile').click();
  else if (b.id === 'pcancel') { state.priceResult = null; render(); }
  else if (b.id === 'aparse') {
    state.announcedResult = parsePastedAnnounced($('#apaste').value, { today: todayIso(), knownIsins: state.pos.filter((p) => p.shares > 0).map((p) => p.isin) });
    render();
  } else if (b.id === 'acancel') { state.announcedResult = null; render(); }
  else if (b.id === 'acommit') {
    const rows = state.announcedResult.rows;
    await patchSettings({ announced: mergeAnnounced(state.settings.announced ?? [], rows, todayIso()) });
    state.announcedResult = null; state.message = { kind: 'ok', html: `${rows.length} Ankündigung(en) übernommen. Die Prognose unter Erträge zeigt sie als bestätigt.` }; state.tab = 'earn'; render();
  } else if (b.id === 'aclear') {
    if (confirm('Alle gespeicherten Ankündigungen löschen?')) { await patchSettings({ announced: [] }); state.message = { kind: 'ok', html: 'Ankündigungen gelöscht.' }; render(); }
  }
  else if (b.id === 'pparse') {
    state.priceResult = parsePastedPrices($('#paste').value, { defaultDate: $('#pdate').value || yesterdayIso(), today: todayIso(), knownIsins: coverage().map((c) => c.isin) });
    render();
  } else if (b.id === 'pcommit') {
    const n = state.priceResult.rows.length; await savePrices(state.priceResult.rows); state.priceResult = null;
    state.message = { kind: 'ok', html: `${n} Kurs(e) übernommen.` }; state.tab = 'portfolio'; render();
  } else if (b.id === 'cancel') { state.importResult = null; render(); }
  else if (b.id === 'commit') {
    const r = await db.replaceTransactions(state.importResult.rows);
    state.importResult = null; await load();
    state.message = { kind: 'ok', html: `${r.added} Buchung(en) importiert${r.removed ? `, der bisherige Datensatz (${r.removed} Buchungen) wurde ersetzt` : ''}.` };
    state.tab = 'portfolio'; render();
  } else if (b.id === 'saveSettings') {
    const benchmarks = {}, bad = [];
    for (const x of BENCHMARKS) { const v = $(`#bm-${x.id}`).value.trim().toUpperCase(); if (ISIN_RE.test(v)) benchmarks[x.id] = v; else bad.push(x.label); }
    if (bad.length) { state.message = { kind: 'err', html: `Keine gültige ISIN für: ${esc(bad.join(', '))} (12 Zeichen, z. B. IE00BK5BQT80).` }; return render(); }
    state.settings = { ...state.settings, benchmarks };
    await db.saveSettings(state.settings); state.message = { kind: 'ok', html: 'Benchmarks gespeichert.' }; render();
  } else if (b.id === 'wipe') {
    if (confirm('Wirklich alle lokal gespeicherten Daten löschen?')) { await db.deleteAll(); await load(); state.importResult = null; state.message = { kind: 'ok', html: 'Alle lokalen Daten gelöscht.' }; render(); }
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'file' && t.files[0]) {
    try { state.importResult = parseExport(await t.files[0].text()); }
    catch { state.importResult = { fatal: ['Die Datei konnte nicht gelesen werden.'], errors: [], warnings: [], rows: [] }; }
    render();
  } else if (t.id === 'pfile' && t.files[0]) {
    try { state.priceResult = parsePriceCsv(await t.files[0].text(), { defaultDate: yesterdayIso(), today: todayIso(), knownIsins: coverage().map((c) => c.isin) }); }
    catch { state.priceResult = { fatal: ['Die Datei konnte nicht gelesen werden.'], errors: [], warnings: [], rows: [] }; }
    render();
  } else if (t.dataset.cls !== undefined) {
    const isCls = state.dim === 'cls', map = { ...(isCls ? state.settings.classMap : state.settings.dimMaps[state.dim]) };
    if (t.value) map[t.dataset.cls] = t.value; else delete map[t.dataset.cls];
    await patchSettings(isCls ? { classMap: map } : { dimMaps: { ...state.settings.dimMaps, [state.dim]: map } });
    state.classOpen = true; if (isCls) applyTxSettings(); render();
  } else if (t.id === 'rfile' && t.files[0]) {
    try { state.backup = validateBackup(await t.files[0].text()); } catch { state.backup = { ok: false, errors: ['Die Datei konnte nicht gelesen werden.'] }; }
    render();
  } else if (t.id === 'txyear') {
    state.txf = { ...state.txf, year: t.value, limit: 100 }; $('#txlist').innerHTML = X.txList();
  } else if (t.id === 'goalTarget' || t.id === 'goalMonthly' || t.id === 'goalRate') {
    const g = { ...state.settings.goal }, v = parseDe(t.value);
    if (t.value.trim() !== '' && (v === null || !Number.isFinite(v) || v < 0 && t.id !== 'goalRate')) { state.message = { kind: 'err', html: 'Bitte eine Zahl eingeben, z. B. 250000 oder 5,5.' }; return render(); }
    if (t.id === 'goalTarget') g.target = v ?? 0;
    else if (t.id === 'goalMonthly') g.monthly = v;
    else g.rate = v === null ? 0.05 : Math.max(-50, Math.min(50, v)) / 100;
    await patchSettings({ goal: g }); render();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'txq') { state.txf = { ...state.txf, q: e.target.value, limit: 100 }; $('#txlist').innerHTML = X.txList(); }
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-pos]')) { e.preventDefault(); openPos(e.target.dataset.pos); }
});

// Aufklapp-Zustand der Klassenzuordnung merken (toggle sprudelt nicht hoch, daher Capture)
document.addEventListener('toggle', (e) => { if (e.target.id === 'classdet') state.classOpen = e.target.open; }, true);

await load(); render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
