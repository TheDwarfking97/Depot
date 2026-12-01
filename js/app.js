import { parseExport, formatError, summarizeErrors } from './importer.js';
import * as db from './db.js';
import * as A from './analysis.js';
import * as S from './series.js';
import * as R from './reports.js';
import { BENCHMARKS, DEFAULT_BENCHMARKS, ISIN_RE, mergePoints, benchIsin } from './history.js';
import { parsePriceCsv, parsePastedPrices } from './pricecsv.js';
import { lineChart, groupedBars, MONTHS } from './charts.js';
import { fmtEur, fmtEur0, fmtNum, fmtNum0, fmtPct, fmtPctPlain, fmtDate, cls, esc } from './format.js';

const TABS = [['kpi', 'Kennzahlen'], ['portfolio', 'Portfolio'], ['earn', 'Erträge'], ['invest', 'Investiert'], ['import', 'Import']];
const state = {
  tab: 'kpi', txs: [], history: {}, pos: [], series: null,
  settings: { benchmarks: { ...DEFAULT_BENCHMARKS }, transfers: 'ignore', savingsPaidIn: true }, allTxs: [],
  period: 'YTD', mode: 'perf', bench: { ftse: true, sp500: true, dax: true }, cat: 'income', metric: 'paidIn',
  importResult: null, priceResult: null, message: null,
};
const BM_CLS = { ftse: 'c1', sp500: 'c2', dax: 'c3' };
const $ = (s) => document.querySelector(s);
const msg = (kind, html) => `<div class="msg ${kind}" role="${kind === 'err' ? 'alert' : 'status'}">${html}</div>`;
const todayIso = () => new Date().toLocaleDateString('en-CA');
const orDash = (x, f) => (x === null || x === undefined || Number.isNaN(x) ? '–' : f(x));
const ro = () => ({ savingsPaidIn: state.settings.savingsPaidIn });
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
  // Depotüberträge verschieben nur Bestände, die Käufe stehen schon in der Historie: standardmäßig ausklammern.
  state.txs = state.settings.transfers === 'include' ? state.allTxs : state.allTxs.filter((t) => t.type !== 'transferIn' && t.type !== 'transferOut');
  recompute();
}
function recompute() {
  state.pos = A.positions(state.txs, S.latestQuotes(state.history));
  state.series = S.buildSeries(state.txs, state.history);
}

function render() {
  $('#tabs').innerHTML = TABS.map(([id, l]) => `<button data-tab="${id}" ${id === state.tab ? 'aria-current="page"' : ''}>${l}</button>`).join('');
  $('#title').textContent = TABS.find(([id]) => id === state.tab)[1];
  const m = state.message ? msg(state.message.kind, state.message.html) : '';
  state.message = null;
  $('#view').innerHTML = m + views[state.tab]();
}

const needData = () => `<div class="empty">Noch keine Daten.<div class="actions center"><button class="primary" data-go="import">CSV importieren</button></div></div>`;
const kpi = (l, v, c = '', sub = '') => `<div class="card kpi"><small>${l}</small><b class="${c}">${v}</b>${sub ? `<div class="small mute">${sub}</div>` : ''}</div>`;
const chips = (items, active, attr, fit = false) => `<div class="chips${fit ? ' fit' : ''}" role="group">${items.map(([id, l]) => `<button class="chip" data-${attr}="${id}" aria-pressed="${id === active}">${l}</button>`).join('')}</div>`;
const benchChips = () => `<div class="chips" role="group" aria-label="Benchmarks">${BENCHMARKS.map((b) => `<button class="chip bm ${BM_CLS[b.id]}" data-bench="${b.id}" aria-pressed="${state.bench[b.id]}">${b.label}</button>`).join('')}</div>`;
const sign = (x) => (x > 0 ? '+' : '');

function statusLine() {
  const dates = Object.values(state.history).map((h) => h.lastDate).filter(Boolean).sort();
  const need = coverage().filter((c) => !c.points);
  return `<div class="card status"><div class="small mute">${dates.length ? `Schlusskurse bis ${fmtDate(dates.at(-1))}` : 'Noch keine Kurse'}${need.length ? ` · ohne Kurse: ${need.map((c) => esc(c.label)).join(', ')}` : ''}</div>
    <button class="primary" data-go="import">Kurse eintragen</button></div>`;
}

function noSeriesHint() {
  return `${statusLine()}${msg('info', 'Für Zeitreihen und Kennzahlen werden Schlusskurse benötigt. Trage sie unter „Import“ ein (Einfügen oder Kurs-CSV).')}`;
}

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

const views = {
  kpi() {
    if (!state.txs.length) return needData();
    const pos = state.pos, t = A.totals(pos), al = A.allocation(pos), today = todayIso();
    const w = seriesWindow();
    let perf = '', cmp = '';
    const ttm = R.sumRange(state.txs, 'income', S.addDays(today, -365), today);
    const inv = R.investKpis(state.txs, today, ro());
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
        ${kpi('Max. Rückgang', orDash(dd, fmtPct), cls(dd), 'größter Verlust vom Hoch')}</div>`;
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
      ${w ? chips(S.PERIODS, state.period, 'period', true) : msg('info', 'Für Rendite, Volatilität und Benchmark-Vergleich werden Kurse benötigt (Tab „Import“ → Kurshistorie).')}
      ${w?.r.short ? msg('info', `Zeitraum reicht weiter zurück als die Daten – gezeigt ab ${fmtDate(w.r.from)}.`) : ''}
      <h2>Wert</h2><div class="grid">
        ${kpi('Portfoliowert', t.value !== null ? fmtEur(t.value) : '–', '', t.missingQuotes ? `${t.missingQuotes} Position(en) ohne Kurs` : '')}
        ${kpi('Einstandswert', fmtEur(t.cost))}
        ${kpi('Unrealisiert', t.unrealized !== null ? fmtEur(t.unrealized) : '–', cls(t.unrealized), t.value !== null && t.cost > 0 ? fmtPct(t.unrealized / t.cost) : '')}
        ${kpi('Realisiert', fmtEur(t.realized), cls(t.realized))}</div>
      ${perf}${cmp}
      <h2>Erträge & Kosten</h2><div class="grid">
        ${kpi('Dividendenrendite', t.value ? fmtPctPlain(ttm / t.value) : '–', '', `letzte 12 Monate, auf Marktwert · ${fmtEur(ttm)}`)}
        ${kpi('Rendite auf Einstand', t.cost ? fmtPctPlain(ttm / t.cost) : '–', '', 'Yield on Cost, 12 Monate')}
        ${kpi('Gebühren + Steuern', fmtEur(costs), '', inv.paidIn > 0 ? `${fmtPctPlain(costs / inv.paidIn)} des eingezahlten Kapitals` : '')}
        ${kpi('Erträge gesamt', fmtEur(t.distributions))}</div>
      <h2>Aufbau</h2><div class="grid">
        ${kpi('Positionen', al.items.length)}
        ${kpi('Größte Position', top ? fmtPctPlain(top.share) : '–', '', top ? esc(top.name || top.isin) : '')}
        ${kpi('Investiert Ø/Monat', fmtEur0(inv.investedAvg12), '', 'Käufe minus Verkäufe, 12 Monate')}
        ${kpi('Eingezahlt', fmtEur0(inv.paidIn), '', 'Einzahlungen + Sparplan')}</div>`;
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
    lines.push({ cls: 'c0', points: pLine });
    legend.push(['Portfolio', 'c0', perf ? fmtPct(st.pct) : fmtEur0(st.valueEnd), perf ? '' : '']);
    for (const b of BENCHMARKS) {
      if (!state.bench[b.id]) continue;
      const pts = S.rebasedLine(bmPoints(b.id), s.dates, r.start, r.end);
      if (pts.length < 2) { legend.push([b.label, BM_CLS[b.id], 'keine Kurse', '']); continue; }
      lines.push({ cls: BM_CLS[b.id], points: pts.map(([d, f]) => [d, perf ? (f - 1) * 100 : f * v0]) });
      legend.push([b.label, BM_CLS[b.id], perf ? fmtPct(pts.at(-1)[1] - 1) : fmtEur0(pts.at(-1)[1] * v0), '']);
    }
    const chart = lineChart({ lines, label: perf ? 'Performance im Zeitraum' : 'Portfoliowert im Zeitraum', yFormat: perf ? (v) => `${v.toFixed(0)} %` : (v) => fmtEur0(v) });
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
      ${r.short ? msg('info', `Zeitraum reicht weiter zurück als die Daten – gezeigt ab ${fmtDate(r.from)}.`) : ''}
      <div class="card"><div class="grid"><div class="kpi"><small>${perf ? `Rendite ${label}` : 'Portfoliowert'}</small><b class="${perf ? cls(st.pct) : ''}">${perf ? fmtPct(st.pct) : fmtEur(st.valueEnd)}</b></div>
        <div class="kpi"><small>Gewinn/Verlust ${label}</small><b class="${cls(st.gain)}">${sign(st.gain)}${fmtEur(st.gain)}</b></div></div>
        ${chart}
        <div class="legend">${legend.map(([l, c, v]) => `<span><i class="dot ${c}"></i>${l} <b>${v}</b></span>`).join('')}</div>
        ${perf ? '' : '<p class="small mute">Benchmarks sind auf den Startwert des Portfolios normiert.</p>'}</div>
      <h2>Positionen · ${label}</h2>
      ${list.map((p) => `<div class="card pos-row"><div><b>${esc(p.name)}</b><div class="small mute">${esc(p.isin)}</div></div>
        <div class="right">${perf ? `<b class="${cls(p.pct)}">${orDash(p.pct, fmtPct)}</b><div class="small ${cls(p.gain)}">${sign(p.gain)}${fmtEur(p.gain)}</div>`
          : `<b>${fmtEur(p.value)}</b><div class="small ${cls(p.gain)}">${sign(p.gain)}${fmtEur(p.gain)}</div>`}</div></div>`).join('') || '<div class="empty">Keine Positionen im Zeitraum.</div>'}
      <div class="actions"><button class="ghost" data-go="import">Kurse eintragen</button></div>`;
  },

  earn() {
    if (!state.txs.length) return needData();
    const today = todayIso(), y = Number(today.slice(0, 4));
    const cats = ['dividend', 'distribution', 'interest', 'fee', 'tax'];
    const card = (c) => {
      const x = R.ytdSummary(state.txs, c, today), neg = c === 'fee' || c === 'tax';
      return kpi(`${R.CATEGORIES[c].label} ${y} YTD`, fmtEur(x.ytd), '', `Vorjahr bis heute ${fmtEur(x.ytdPrev)}${x.deltaPct !== null ? ` (${fmtPct(x.deltaPct)})` : ''}<br>Vorjahr gesamt ${fmtEur(x.prevYear)}`);
    };
    const m = R.monthlyComparison(state.txs, state.cat, today), label = R.CATEGORIES[state.cat].label;
    const chart = groupedBars({ a: m.cur, b: m.prev, yFormat: fmtEur0, label: `${label} je Monat ${y} gegen ${y - 1}` });
    return `<h2>Laufendes Jahr</h2><div class="grid">${cats.map(card).join('')}${kpi('Erträge gesamt YTD', fmtEur(R.ytdSummary(state.txs, 'income', today).ytd), '', 'Dividenden + Ausschüttungen')}</div>
      <h2>Monatsvergleich</h2>${chips(Object.entries(R.CATEGORIES).map(([id, c]) => [id, c.label]), state.cat, 'cat')}
      <div class="card">${chart}<div class="legend"><span><i class="dot sa"></i>${y}</span><span><i class="dot sb"></i>${y - 1}</span></div>
      <table class="cmp"><thead><tr><th>Monat</th><th>${y}</th><th>${y - 1}</th></tr></thead><tbody>
      ${MONTHS.map((n, i) => `<tr><th>${n}</th><td>${m.cur[i] === null ? '·' : fmtEur(m.cur[i])}</td><td>${fmtEur(m.prev[i])}</td></tr>`).join('')}</tbody></table>
      <p class="small mute">„Betrag“ ist der gebuchte Wert laut Export; Steuern werden separat ausgewiesen.</p></div>`;
  },

  invest() {
    if (!state.txs.length) return needData();
    const today = todayIso(), k = R.investKpis(state.txs, today, ro()), mx = R.investMatrix(state.txs, state.metric, today, ro()), bd = R.paidInBreakdown(state.txs, today);
    return `<div class="grid">
      ${kpi('Eingezahlt', fmtEur0(k.paidIn), '', `Einzahlungen + Sparplan, davon Sparplan ${fmtEur0(k.savingsTotal)}`)}
      ${kpi('Investiert', fmtEur0(k.invested), '', 'alle Käufe minus alle Verkäufe')}
      ${kpi('Eingezahlt YTD', fmtEur0(k.paidInYtd), '', `Ø ${fmtEur0(k.paidInAvg12)} pro Monat (12 M.)`)}
      ${kpi('Investiert YTD', fmtEur0(k.investedYtd), '', `Ø ${fmtEur0(k.investedAvg12)} pro Monat (12 M.)`)}</div>
      <h2>Monate im Jahresvergleich</h2>${chips(Object.entries(R.MATRIX_METRICS).map(([id, c]) => [id, c.label]), state.metric, 'metric')}
      <div class="card scroll"><table class="matrix"><thead><tr><th></th>${MONTHS.map((m) => `<th>${m}</th>`).join('')}<th>Σ</th></tr></thead><tbody>
      ${mx.rows.map((r) => `<tr><th>${r.year}</th>${r.cells.map((v, i) => `<td class="l${r.levels[i]}">${v === null ? '·' : Math.abs(v) < 0.5 ? '–' : fmtNum0(v)}</td>`).join('')}<td class="tot">${fmtNum0(r.total)}</td></tr>`).join('')}
      </tbody></table></div><p class="small mute">Beträge in EUR, neuestes Jahr oben, Auszahlungen und Verkäufe mindern den Wert. Dunklere Felder = mehr Kapital.</p>
      <h2>Woraus „Eingezahlt“ besteht</h2><div class="card">
        ${bd.map((r) => `<div class="row"><div>${esc(r.label)}<div class="small mute">${r.count} Buchung(en)${r.label === 'Sparplan-Käufe' && !state.settings.savingsPaidIn ? ' · nicht mitgezählt' : ''}</div></div><div class="${cls(r.amount)}">${fmtEur0(r.amount)}</div></div>`).join('') || '<span class="mute">Keine Einzahlungen gefunden.</span>'}
        <div class="row"><div><b>Eingezahlt</b></div><div><b>${fmtEur0(k.paidIn)}</b></div></div>
        <label>Sparplan-Käufe als Einzahlung zählen</label>
        ${chips([['yes', 'Ja'], ['no', 'Nein']], state.settings.savingsPaidIn ? 'yes' : 'no', 'savings')}
        <p class="small mute">Wähle „Nein“, wenn das Geld für den Sparplan schon über „Cash Transfer In“ oder „Deposit“ gezählt ist, sonst würde es doppelt zählen.</p>
        <p class="small mute">Plausibilität: Eingezahlt minus Investiert = <b>${fmtEur0(k.paidIn - k.invested)}</b>. Das sollte ungefähr dem Bargeld im Scalable-Verrechnungskonto entsprechen (zuzüglich Erträge, abzüglich Kosten). Weicht es stark ab, zählt etwas doppelt.</p></div>`;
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
          + (r.rows.length ? `<div class="actions"><button class="primary" id="commit">${r.errors.length ? 'Nur fehlerfreie Zeilen importieren' : 'Importieren'}</button><button class="ghost" id="cancel">Abbrechen</button></div>` : '');
      }
    }
    const cov = coverage();
    return `<div class="card"><b>Scalable-Export (CSV) importieren</b>
      <p class="mute">Die Datei wird nur in deinem Browser gelesen und in IndexedDB gespeichert. Erneuter Import erzeugt keine Duplikate.</p>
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
      <h2>Benchmarks</h2><div class="card">
        <p class="mute">Vergleich in EUR über thesaurierende ETFs. Die Kurse trägst du wie oben für die ISIN ein. Bitte prüfe die ISINs.</p>
        ${BENCHMARKS.map((b) => `<label for="bm-${b.id}">${b.label} (ISIN)</label><input type="text" id="bm-${b.id}" value="${esc(benchIsin(st, b.id))}" autocapitalize="characters" spellcheck="false">`).join('')}
        <div class="actions"><button class="ghost" id="saveSettings">Speichern</button></div></div>
      <h2>Kursabdeckung</h2><div class="card">${cov.map((c) => `<div class="row"><div>${esc(c.label)}<div class="small mute">${esc(c.isin)}</div></div><div>${c.points ? `${c.points} Kurse<div class="small mute">bis ${fmtDate(c.last)}</div>` : '<span class="warn">keine Kurse</span>'}</div></div>`).join('') || '<span class="mute">Importiere zuerst deine Buchungen.</span>'}</div>
      <h2>Depotüberträge</h2><div class="card">
        <p class="mute">${state.allTxs.filter((t) => t.type === 'transferIn' || t.type === 'transferOut').length} Depotübertrag/-überträge (Security transfer) in den Daten. Stehen die Käufe dieser Werte schon in der Historie, würden Überträge den Bestand verdoppeln. Darum werden sie standardmäßig ignoriert.</p>
        ${chips([['ignore', 'Ignorieren'], ['include', 'Mitrechnen']], st.transfers, 'transfers')}</div>
      <h2>Daten</h2><div class="card"><p class="mute">${state.allTxs.length} Buchungen, ${Object.keys(state.history).length} Kursreihen gespeichert.</p><button class="ghost danger" id="wipe">Alle lokalen Daten löschen</button></div>`;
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
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const d = b.dataset;
  if (d.tab || d.go) { state.tab = d.tab || d.go; render(); scrollTo(0, 0); return; }
  if (d.period) { state.period = d.period; return render(); }
  if (d.mode) { state.mode = d.mode; return render(); }
  if (d.bench) { state.bench[d.bench] = !state.bench[d.bench]; return render(); }
  if (d.cat) { state.cat = d.cat; return render(); }
  if (d.metric) { state.metric = d.metric; return render(); }
  if (d.savings) { state.settings = { ...state.settings, savingsPaidIn: d.savings === 'yes' }; await db.saveSettings(state.settings); await load(); return render(); }
  if (d.transfers) { state.settings = { ...state.settings, transfers: d.transfers }; await db.saveSettings(state.settings); await load(); return render(); }
  if (b.id === 'pick') $('#file').click();
  else if (b.id === 'ppick') $('#pfile').click();
  else if (b.id === 'pcancel') { state.priceResult = null; render(); }
  else if (b.id === 'pparse') {
    state.priceResult = parsePastedPrices($('#paste').value, { defaultDate: $('#pdate').value || yesterdayIso(), today: todayIso(), knownIsins: coverage().map((c) => c.isin) });
    render();
  } else if (b.id === 'pcommit') {
    const n = state.priceResult.rows.length; await savePrices(state.priceResult.rows); state.priceResult = null;
    state.message = { kind: 'ok', html: `${n} Kurs(e) übernommen.` }; state.tab = 'portfolio'; render();
  } else if (b.id === 'cancel') { state.importResult = null; render(); }
  else if (b.id === 'commit') {
    const r = await db.addTransactions(state.importResult.rows);
    state.importResult = null; await load();
    state.message = { kind: 'ok', html: `${r.added} Buchung(en) importiert${r.duplicates ? `, ${r.duplicates} bereits vorhanden` : ''}.` };
    state.tab = 'kpi'; render();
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
  }
});

await load(); render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
