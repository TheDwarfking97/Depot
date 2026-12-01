import { parseExport, formatError, KNOWN_TYPES } from './importer.js';
import * as db from './db.js';
import * as A from './analysis.js';
import * as S from './series.js';
import * as R from './reports.js';
import { BENCHMARKS, benchId, mergePoints, planFetch } from './history.js';
import { fetchSeries, QUOTE_HOST } from './quotes.js';
import { parsePriceCsv } from './pricecsv.js';
import { lineChart, groupedBars, MONTHS } from './charts.js';
import { fmtEur, fmtEur0, fmtNum, fmtNum0, fmtPct, fmtPctPlain, fmtDate, cls, esc } from './format.js';

const TABS = [['kpi', 'Kennzahlen'], ['portfolio', 'Portfolio'], ['earn', 'Erträge'], ['invest', 'Investiert'], ['import', 'Import']];
const state = {
  tab: 'kpi', txs: [], quotes: {}, history: {}, pos: [], series: null,
  settings: { apiKey: '', symbols: {}, benchmarks: {}, dailyLimit: 8, quota: { day: null, used: 0 } },
  period: 'YTD', mode: 'perf', bench: { ftse: true, sp500: true, dax: true }, cat: 'income', metric: 'invested',
  importResult: null, priceResult: null, message: null, busy: false,
};
const BM_CLS = { ftse: 'c1', sp500: 'c2', dax: 'c3' };
const $ = (s) => document.querySelector(s);
const msg = (kind, html) => `<div class="msg ${kind}" role="${kind === 'err' ? 'alert' : 'status'}">${html}</div>`;
const todayIso = () => new Date().toLocaleDateString('en-CA');
const orDash = (x, f) => (x === null || x === undefined || Number.isNaN(x) ? '–' : f(x));
const quotaUsed = () => (state.settings.quota?.day === todayIso() ? state.settings.quota.used : 0);

async function load() {
  state.txs = (await db.getAll('transactions')).map((t) => ({ ...t, type: KNOWN_TYPES[t.typeRaw] ?? t.type }));
  state.quotes = Object.fromEntries((await db.getAll('quotes')).map((q) => [q.isin, q]));
  state.history = Object.fromEntries((await db.getAll('history')).map((h) => [h.id, h]));
  state.settings = await db.getSettings();
  recompute();
}
function recompute() {
  state.pos = A.positions(state.txs, S.latestQuotes(state.history, state.quotes));
  state.series = S.buildSeries(state.txs, state.history, state.quotes);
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
  const s = state.settings, today = todayIso(), used = quotaUsed();
  const dates = Object.values(state.history).map((h) => h.lastDate).filter(Boolean).sort();
  const plan = planFetch({ series: seriesList(), used, limit: s.dailyLimit, today });
  const upToDate = !plan.toFetch.length && !plan.deferred.length;
  const label = upToDate ? 'Heute aktuell' : plan.toFetch.length ? `Aktualisieren (${plan.toFetch.length})` : 'Tageslimit erreicht';
  return `<div class="card status"><div class="small mute">Kurse: ${dates.length ? `Stand ${fmtDate(dates.at(-1))}` : 'noch nicht geladen'} · Abrufe heute ${used}/${s.dailyLimit}${plan.missing.length ? ` · ${plan.missing.length} ohne Symbol` : ''}</div>
    <button class="primary" id="update" ${upToDate || !plan.toFetch.length ? 'disabled' : ''}>${label}</button></div>`;
}

function noSeriesHint() {
  return `${statusLine()}${msg('info', 'Für Zeitreihen und Kennzahlen werden Kurse benötigt. Hinterlege unter „Import“ API-Schlüssel und Symbole und lade die Kurshistorie einmalig.')}`;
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
    const ps = S.pointsStats(state.history[benchId(b.id)]?.points, r.from, r.to);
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
        ${kpi('Gebühren + Steuern', fmtEur(costs), '', inv.deposits > 0 ? `${fmtPctPlain(costs / inv.deposits)} der Einzahlungen` : '')}
        ${kpi('Erträge gesamt', fmtEur(t.distributions))}</div>
      <h2>Aufbau</h2><div class="grid">
        ${kpi('Positionen', al.items.length)}
        ${kpi('Größte Position', top ? fmtPctPlain(top.share) : '–', '', top ? esc(top.name || top.isin) : '')}
        ${kpi('Investiert Ø/Monat', fmtEur0(inv.avgMonthly12), '', 'Käufe, letzte 12 Monate')}
        ${kpi('Eingezahlt netto', fmtEur0(inv.deposits))}</div>`;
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
      const pts = S.rebasedLine(state.history[benchId(b.id)]?.points, s.dates, r.start, r.end);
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
      <div class="actions"><button class="ghost" data-go="import">Kurse manuell eintragen</button></div>`;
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
    const today = todayIso(), k = R.investKpis(state.txs, today), mx = R.investMatrix(state.txs, state.metric, today);
    return `<div class="grid">
      ${kpi('Eingezahlt (netto)', fmtEur0(k.deposits))}
      ${kpi('Investiert (Käufe)', fmtEur0(k.bought), '', `davon Sparplan ${fmtEur0(k.savingsTotal)}`)}
      ${kpi('Netto investiert', fmtEur0(k.netInvested), '', 'Käufe abzüglich Verkäufe')}
      ${kpi('Investiert YTD', fmtEur0(k.ytdInvested), '', `Ø ${fmtEur0(k.avgMonthly12)} pro Monat (12 M.)`)}</div>
      <h2>Monate im Jahresvergleich</h2>${chips(Object.entries(R.MATRIX_METRICS).map(([id, c]) => [id, c.label]), state.metric, 'metric')}
      <div class="card scroll"><table class="matrix"><thead><tr><th></th>${MONTHS.map((m) => `<th>${m}</th>`).join('')}<th>Σ</th></tr></thead><tbody>
      ${mx.rows.map((r) => `<tr><th>${r.year}</th>${r.cells.map((v, i) => `<td class="l${r.levels[i]}">${v === null ? '·' : v === 0 ? '–' : fmtNum0(v)}</td>`).join('')}<td class="tot">${fmtNum0(r.total)}</td></tr>`).join('')}
      </tbody></table></div><p class="small mute">Beträge in EUR, neuestes Jahr oben. Dunklere Felder = mehr Kapital.</p>`;
  },

  import() {
    const st = state.settings, r = state.importResult;
    let result = '';
    if (r) {
      if (r.fatal.length) result = msg('err', `<b>Import nicht möglich</b><ul>${r.fatal.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
      else {
        const shown = r.errors.slice(0, 20);
        result = (r.errors.length ? msg('err', `<b>${r.errorLines} von ${r.total} Zeilen sind fehlerhaft</b><ul>${shown.map((e) => `<li>${esc(formatError(e))}</li>`).join('')}${r.errors.length > shown.length ? `<li>… und ${r.errors.length - shown.length} weitere</li>` : ''}</ul>`) : '')
          + (r.warnings.length ? msg('info', r.warnings.map(esc).join('<br>')) : '')
          + msg(r.rows.length ? 'ok' : 'info', `${r.rows.length} gültige Buchung(en) bereit${r.skipped ? `, ${r.skipped} nicht ausgeführte übersprungen` : ''}.`)
          + (r.rows.length ? `<div class="actions"><button class="primary" id="commit">${r.errors.length ? 'Nur fehlerfreie Zeilen importieren' : 'Importieren'}</button><button class="ghost" id="cancel">Abbrechen</button></div>` : '');
      }
    }
    const isins = [...new Set(state.txs.filter((t) => t.isin).map((t) => t.isin))];
    const names = Object.fromEntries(state.pos.map((p) => [p.isin, p.name]));
    const symLines = isins.map((i) => `${i}=${st.symbols[i] ?? ''}`).join('\n');
    const host = new URL(QUOTE_HOST).host;
    return `<div class="card"><b>Scalable-Export (CSV) importieren</b>
      <p class="mute">Die Datei wird nur in deinem Browser gelesen und in IndexedDB gespeichert. Erneuter Import erzeugt keine Duplikate.</p>
      <input type="file" id="file" accept=".csv,text/csv" hidden><button class="primary" id="pick">CSV-Datei wählen</button></div>${result}
      <h2>Kurshistorie per API</h2><div class="card">
        <p class="mute">Opt-in. Nur ein Klick auf „Aktualisieren“ ruft ${esc(host)} auf (Twelve Data, eigener Schlüssel). Gesendet werden nur Symbol, Börsenplatz und Startdatum, keine Depotdaten. Erster Abruf lädt die gesamte Historie, danach nur noch Neues. Ein Abruf = eine Reihe = ein Kontingent.</p>
        <label for="key">API-Schlüssel</label><input type="password" id="key" autocomplete="off" value="${esc(st.apiKey)}">
        <label for="limit">Abrufe pro Tag (Kontingent deines Tarifs)</label><input type="number" id="limit" min="1" max="800" value="${st.dailyLimit}">
        <label for="syms">Symbole der Positionen (ISIN=Symbol, z. B. IE00BK5BQT80=VWCE:XETR; ohne Symbol wird nichts abgerufen)</label>
        <textarea id="syms" rows="${Math.max(isins.length, 2)}" spellcheck="false">${esc(symLines)}</textarea>
        ${isins.length ? `<p class="small mute">${isins.map((i) => `${esc(i)}: ${esc(names[i] || '')}`).join('<br>')}</p>` : ''}
        <label>Benchmark-Symbole (EUR, thesaurierend; Format SYMBOL:BÖRSE)</label>
        ${BENCHMARKS.map((b) => `<label for="bm-${b.id}" class="small">${b.label}</label><input type="text" id="bm-${b.id}" value="${esc(st.benchmarks[b.id] ?? '')}">`).join('')}
        <div class="actions"><button class="ghost" id="saveSettings">Speichern</button></div></div>
      ${statusLine()}
      <h2>Kurse manuell / per CSV</h2><div class="card">
        <p class="mute">Spalten: <code>isin</code>, <code>price</code>, optional <code>date</code>, <code>currency</code> (nur EUR). Beispiel: <code>beispieldaten/beispiel_kurse.csv</code>.</p>
        <input type="file" id="pfile" accept=".csv,text/csv" hidden><button class="ghost" id="ppick">Kurs-CSV wählen</button></div>${priceHtml()}
      ${state.pos.filter((p) => p.shares > 0).map((p) => `<div class="card"><b>${esc(p.name || p.isin)}</b><label>Kurs manuell (EUR)<input type="text" inputmode="decimal" data-manual="${esc(p.isin)}" placeholder="z. B. 123,45"></label></div>`).join('')}
      <h2>Daten</h2><div class="card"><p class="mute">${state.txs.length} Buchungen, ${Object.keys(state.history).length} Kursreihen gespeichert.</p><button class="ghost danger" id="wipe">Alle lokalen Daten löschen</button></div>`;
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

// ---------- Kursabruf mit Tageskontingent ----------
function seriesList() {
  const s = state.settings;
  const held = new Set(state.pos.filter((p) => p.shares > 0).map((p) => p.isin));
  const isins = [...new Set(state.txs.filter((t) => t.isin).map((t) => t.isin))];
  const mk = (id, symbol, label) => ({ id, symbol, label, lastDate: state.history[id]?.lastDate ?? null, fetchedDay: state.history[id]?.fetchedDay ?? null });
  const pos = isins.map((i) => mk(i, s.symbols[i], state.pos.find((p) => p.isin === i)?.name || i));
  const bm = BENCHMARKS.map((b) => mk(benchId(b.id), s.benchmarks[b.id], b.label));
  return [...pos.filter((p) => held.has(p.id)), ...bm, ...pos.filter((p) => !held.has(p.id))];
}

async function runUpdate() {
  const s = state.settings, today = todayIso();
  if (!s.apiKey) { state.message = { kind: 'err', html: 'Kein API-Schlüssel hinterlegt (Tab „Import“ → Kurshistorie per API).' }; state.tab = 'import'; return render(); }
  const plan = planFetch({ series: seriesList(), used: quotaUsed(), limit: s.dailyLimit, today });
  if (!plan.toFetch.length) { state.message = { kind: 'info', html: plan.budget === 0 ? 'Das Tageskontingent ist aufgebraucht. Morgen geht es weiter.' : 'Alle Reihen sind heute bereits aktuell.' }; return render(); }
  const lines = plan.toFetch.map((x) => `${x.symbol}${x.lastDate ? ` (ab ${x.lastDate})` : ' (gesamte Historie)'}`).join('\n');
  if (!confirm(`${plan.toFetch.length} Abruf(e) an ${new URL(QUOTE_HOST).host}:\n\n${lines}\n\nGesendet werden nur Symbole und Startdatum, keine Mengen oder Beträge.${plan.deferred.length ? `\n${plan.deferred.length} Reihe(n) folgen morgen (Tageskontingent).` : ''}\n\nFortfahren?`)) return;
  state.busy = true; const fails = []; let ok = 0;
  for (const x of plan.toFetch) {
    s.quota = { day: today, used: quotaUsed() + 1 }; await db.saveSettings(s); // vor dem Abruf zählen: Fehlversuche kosten auch Kontingent
    try {
      const res = await fetchSeries(x.symbol, s.apiKey, x.lastDate);
      for (const id of x.ids) { // gleiches Symbol (Position + Benchmark) teilt sich einen Abruf
        const points = mergePoints(state.history[id]?.points, res.points);
        await db.put('history', { id, points, lastDate: points.at(-1)[0], fetchedDay: today, symbol: x.symbol, currency: res.currency });
      }
      ok++;
    } catch (err) {
      fails.push(`${x.items.map((i) => i.label).join(' / ')} (${x.symbol}): ${err instanceof TypeError ? 'Netzwerkfehler oder vom Anbieter blockiert (CORS)' : err.message}`);
    }
  }
  state.busy = false; await load();
  const later = plan.deferred.length ? `<br>${plan.deferred.length} Reihe(n) folgen morgen (Tageskontingent).` : '';
  const miss = plan.missing.length ? `<br>${plan.missing.length} ohne Symbol übersprungen: ${plan.missing.map((m) => esc(m.label)).join(', ')}.` : '';
  state.message = fails.length
    ? { kind: 'err', html: `${ok} Reihe(n) aktualisiert, ${fails.length} fehlgeschlagen:<ul>${fails.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>${later}${miss}` }
    : { kind: 'ok', html: `${ok} Reihe(n) aktualisiert.${later}${miss}` };
  render();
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
  if (b.id === 'update') return runUpdate();
  if (b.id === 'pick') $('#file').click();
  else if (b.id === 'ppick') $('#pfile').click();
  else if (b.id === 'pcancel') { state.priceResult = null; render(); }
  else if (b.id === 'pcommit') {
    for (const q of state.priceResult.rows) await db.put('quotes', q);
    const n = state.priceResult.rows.length; state.priceResult = null; await load();
    state.message = { kind: 'ok', html: `${n} Kurs(e) übernommen.` }; state.tab = 'portfolio'; render();
  } else if (b.id === 'cancel') { state.importResult = null; render(); }
  else if (b.id === 'commit') {
    const r = await db.addTransactions(state.importResult.rows);
    state.importResult = null; await load();
    state.message = { kind: 'ok', html: `${r.added} Buchung(en) importiert${r.duplicates ? `, ${r.duplicates} bereits vorhanden` : ''}.` };
    state.tab = 'kpi'; render();
  } else if (b.id === 'saveSettings') {
    const symbols = {};
    for (const l of $('#syms').value.split('\n')) { const [k, v] = l.split('=').map((x) => x.trim()); if (k && v) symbols[k] = v; }
    const benchmarks = Object.fromEntries(BENCHMARKS.map((x) => [x.id, $(`#bm-${x.id}`).value.trim()]));
    const limit = Math.max(1, Math.min(800, Math.floor(Number($('#limit').value)) || 8));
    state.settings = { ...state.settings, apiKey: $('#key').value.trim(), symbols, benchmarks, dailyLimit: limit };
    await db.saveSettings(state.settings); state.message = { kind: 'ok', html: 'Einstellungen gespeichert.' }; render();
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
    try { state.priceResult = parsePriceCsv(await t.files[0].text(), state.pos.map((p) => p.isin)); }
    catch { state.priceResult = { fatal: ['Die Datei konnte nicht gelesen werden.'], errors: [], warnings: [], rows: [] }; }
    render();
  } else if (t.dataset.manual) {
    const v = Number(t.value.trim().replace(/\./g, '').replace(',', '.'));
    if (!(v > 0)) { state.message = { kind: 'err', html: 'Bitte einen gültigen Kurs eingeben, z. B. 123,45.' }; render(); return; }
    await db.put('quotes', { isin: t.dataset.manual, price: v, ts: Date.now(), source: 'manuell' }); await load(); render();
  }
});

await load(); render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
