// Zusätzliche Ansichten: Positionsdetail, Buchungsliste, Sicherung, Dividenden, Steuerjahr, Sparplan, Ziel, Risiko, Beitrag.
// Alle Funktionen liefern HTML-Text; Beschriftungen aus Daten laufen durch esc().
import * as A from './analysis.js';
import * as S from './series.js';
import * as R from './reports.js';
import { lineChart } from './charts.js';
import { weights, concentration, DIMENSIONS } from './weights.js';
import { isStale, STALE_DAYS } from './briefing.js';
import { fmtEur, fmtEur0, fmtNum, fmtPct, fmtPctPlain, fmtDate, cls, esc } from './format.js';

const MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const monthName = (ym) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const dePct = (x) => `${(x * 100).toFixed(1).replace('.', ',')} %`;

export function makeExtras({ state, kpi, chips, msg, orDash, sign, todayIso }) {
  const nameOf = (isin) => state.pos.find((p) => p.isin === isin)?.name || state.allTxs.findLast((t) => t.isin === isin)?.description || isin;
  const tapRow = (isin, inner, extra = '') => `<div class="card ${extra} tap" data-pos="${esc(isin)}" role="button" tabindex="0">${inner}</div>`;
  const back = (label = 'Zurück') => `<button class="ghost back" data-back>‹ ${label}</button>`;

  // ---------- Positionsdetail ----------
  function detail() {
    const isin = state.detail, p = state.pos.find((q) => q.isin === isin);
    if (!p) return `${back()}<div class="empty">Diese Position gibt es nicht mehr.</div>`;
    const today = todayIso(), ds = R.dividendStats(state.txs, state.pos, today).rows.find((r) => r.isin === isin);
    const held = p.shares > 0, mv = held ? (p.value ?? p.cost) : null;
    const s = state.series?.byIsin?.[isin], dates = state.series?.dates ?? [];
    let chart = '';
    if (s && dates.length > 1) {
      const r = S.periodRange(dates, state.period), pts = [];
      for (let i = r.start; i <= r.end; i++) pts.push([dates[i], s.value[i]]);
      if (pts.some((x) => x[1] > 0)) chart = chips(S.PERIODS, state.period, 'period', true) + lineChart({ id: 'pos', lines: [{ cls: 'c0', label: p.name || isin, points: pts, area: true }], label: `Wert von ${p.name}`, yFormat: fmtEur0, valFormat: fmtEur });
    }
    const list = R.filterTxs(state.txs, { isin }), shown = list.slice(0, 12);
    return `${back()}
      <section class="hero"><small>${esc(isin)}</small><div class="hero-num">${held ? fmtEur0(mv) : 'Geschlossen'}</div>
        <div class="hero-sub ${held && p.unrealized !== null ? cls(p.unrealized) : 'mute'}">${held ? (p.unrealized !== null ? `${sign(p.unrealized)}${fmtEur(p.unrealized)} (${fmtPct(p.unrealizedPct)}) unrealisiert` : 'Kein Kurs: Wert = Einstand') : `Realisiert ${sign(p.realized)}${fmtEur(p.realized)}`}</div></section>
      <div class="grid">
        ${kpi('Stück', held ? fmtNum(p.shares) : '0')}
        ${kpi('Ø Kaufkurs', orDash(p.avgPrice, fmtEur), '', 'aus allen Käufen')}
        ${kpi('Einstand', fmtEur(p.cost))}
        ${kpi('Kurs', p.quote ? fmtEur(p.quote.price) : '–', '', p.quote ? `Stand ${fmtDate(S.fromMs(p.quote.ts))}` : 'noch kein Kurs')}
        ${kpi('Realisiert', fmtEur(p.realized), cls(p.realized))}
        ${kpi('Auszahlungen', fmtEur(p.distributions), '', 'netto, gesamt')}
        ${kpi('Letzte 12 Monate', ds ? fmtEur(ds.ttm) : '–', '', ds && ds.yoc !== null ? `Yield on Cost ${dePct(ds.yoc)}` : '')}
        ${kpi('Anzahl Buchungen', list.length)}</div>
      ${p.warning ? msg('info', esc(p.warning)) : ''}
      ${chart ? `<h2>Verlauf</h2><div class="card">${chart}</div>` : ''}
      <h2>Buchungen</h2><div class="card">${shown.map(txRow).join('') || '<span class="mute">Keine Buchungen.</span>'}
        ${list.length > shown.length ? `<div class="actions"><button class="ghost" data-alltx="${esc(isin)}">Alle ${list.length} Buchungen</button></div>` : ''}</div>`;
  }

  // ---------- Buchungsliste ----------
  const txRow = (t) => {
    const money = t.type === 'transferIn' || t.type === 'transferOut' ? `${t.type === 'transferOut' ? '−' : '+'}${fmtNum(t.shares)} Stück` : fmtEur(t.amount);
    const sub = [t.shares && !(t.type === 'transferIn' || t.type === 'transferOut') ? `${fmtNum(t.shares)} × ${t.price ? fmtEur(t.price) : '–'}` : '', t.fee ? `Gebühr ${fmtEur(t.fee)}` : '', t.tax ? `Steuer ${fmtEur(t.tax)}` : ''].filter(Boolean).join(' · ');
    return `<div class="row"><div>${esc(fmtDate(t.date))} · <b>${esc(R.typeLabel(t))}</b><div class="small mute">${esc(t.description || t.isin || '')}${sub ? ` · ${esc(sub)}` : ''}</div></div><div class="${cls(t.type === 'transferIn' || t.type === 'transferOut' ? 0 : t.amount)}">${money}</div></div>`;
  };
  function txList() {
    const f = state.txf, list = R.filterTxs(state.txs, { q: f.q, kind: f.kind, year: f.year, isin: f.isin }), shown = list.slice(0, f.limit);
    return `<p class="small mute">${list.length} Buchung(en)</p>${shown.map(txRow).join('') || '<div class="empty">Keine Buchungen gefunden.</div>'}
      ${list.length > shown.length ? `<div class="actions center"><button class="ghost" id="txmore">Mehr anzeigen</button></div>` : ''}`;
  }
  function txView() {
    const f = state.txf, years = [...new Set(state.txs.map((t) => t.date.slice(0, 4)))].sort().reverse();
    return `${back()}
      ${f.isin ? `<div class="msg info">Nur Buchungen von <b>${esc(nameOf(f.isin))}</b>. <button class="ghost" id="txclear">Filter entfernen</button></div>` : ''}
      <label for="txq">Suche (Name oder ISIN)</label><input id="txq" type="text" value="${esc(f.q)}" autocomplete="off" placeholder="z. B. Apple">
      ${chips(R.TX_KINDS, f.kind, 'txkind')}
      <label for="txyear">Jahr</label><select id="txyear"><option value="all">Alle Jahre</option>${years.map((y) => `<option value="${y}" ${f.year === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
      <div class="card gap" id="txlist">${txList()}</div>`;
  }

  // ---------- Sicherung ----------
  function backupCard() {
    const b = state.backup;
    let preview = '';
    if (b) {
      preview = b.ok
        ? msg('info', `Sicherung${b.exportedAt ? ` vom ${esc(fmtDate(b.exportedAt.slice(0, 10)))}` : ''}: <b>${b.counts.transactions}</b> Buchungen, <b>${b.counts.history}</b> Kursreihen (${b.counts.points} Kurse) und Einstellungen. Beim Wiederherstellen wird <b>alles</b> in der App ersetzt.`) + `<div class="actions"><button class="primary" id="rcommit">Alles ersetzen</button><button class="ghost" id="rcancel">Abbrechen</button></div>`
        : msg('err', `<b>Wiederherstellung nicht möglich</b><ul>${b.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`);
    }
    return `<h2>Sicherung</h2><div class="card"><p class="mute">Deine Daten liegen nur in diesem Browser. Löscht das Handy Websitedaten oder wechselst du das Gerät, sind sie weg. Sichere sie regelmäßig als Datei.</p>
      <div class="actions"><button class="primary" id="backupDl">Sicherung herunterladen</button>
      <input type="file" id="rfile" accept=".json,application/json" hidden><button class="ghost" id="rpick">Sicherung wiederherstellen</button></div>${preview}</div>`;
  }

  // ---------- Dividenden ----------
  function dividends() {
    const today = todayIso(), d = R.dividendStats(state.txs, state.pos, today);
    if (!d.rows.length) return '';
    const cal = R.payoutCalendar(state.txs, state.pos.filter((p) => p.shares > 0).map((p) => p.isin), today, 6), calTotal = cal.reduce((s, c) => s + c.amount, 0);
    const row = (r) => tapRow(r.isin, `<div class="top"><span class="name">${esc(r.name)}</span><span class="pct">${fmtEur(r.ttm)}</span></div>
      <div class="sub"><span>${r.yoc !== null ? `Yield on Cost ${dePct(r.yoc)}` : r.open ? '–' : 'nicht mehr gehalten'}</span><span>${r.growth !== null ? `Wachstum ${fmtPct(r.growth)}` : ''}</span></div>`, 'rank');
    return `<h2>Dividenden je Position</h2><div class="grid">
        ${kpi('Letzte 12 Monate', fmtEur(d.ttm), '', 'Auszahlungen netto')}
        ${kpi('Steuerquote', orDash(d.taxRate, dePct), '', 'einbehaltene Steuer / Brutto, seit Beginn')}</div>
      ${d.rows.slice(0, 8).map(row).join('')}
      ${d.rows.length > 8 ? `<details class="card"><summary>Alle ${d.rows.length} Positionen</summary>${d.rows.slice(8).map(row).join('')}</details>` : ''}
      <p class="small mute">Yield on Cost = Auszahlungen der letzten 12 Monate geteilt durch den Einstand. Wachstum = letztes volles Jahr gegen das Jahr davor.</p>
      <h2>Voraussichtliche Auszahlungen</h2><div class="card">
        ${cal.map((c) => `<div class="row"><div>${esc(monthName(c.ym))}<div class="small mute">${c.names.length ? esc(c.names.slice(0, 3).join(', ') + (c.names.length > 3 ? ` +${c.names.length - 3}` : '')) : 'nichts erwartet'}</div></div><div>${c.amount ? fmtEur(c.amount) : '–'}</div></div>`).join('')}
        <div class="row"><div><b>Summe 6 Monate</b></div><div><b>${fmtEur(calTotal)}</b></div></div>
        <p class="small mute">Schätzung nach den gleichen Monaten des Vorjahres bei noch gehaltenen Positionen. Beträge und Termine ändern sich.</p></div>`;
  }

  // ---------- Steuerjahr ----------
  function taxYearSection() {
    const years = R.taxYears(state.txs, state.pos);
    if (!years.length) return '';
    const y = years.includes(state.taxYear) ? state.taxYear : years[0], al = state.settings.allowance, t = R.taxYear(state.txs, state.pos, y, al);
    const rows = [['Realisierte Gewinne/Verluste', t.realized], ['Auszahlungen (brutto)', t.grossPayouts], ['Zinsen', t.interest]];
    return `<h2>Steuerjahr (grobe Übersicht)</h2>${chips(years.slice(0, 6).map((x) => [x, x]), y, 'taxyear')}
      <div class="card">${rows.map(([l, v]) => `<div class="row"><div>${l}</div><div class="${cls(v)}">${fmtEur(v)}</div></div>`).join('')}
        <div class="row"><div><b>Summe Kapitalerträge</b></div><div><b>${fmtEur(t.total)}</b></div></div>
        <label>Sparer-Pauschbetrag</label>${chips([['1000', '1.000 €'], ['2000', '2.000 €']], String(al), 'allow')}
        <progress max="100" value="${(t.usedShare * 100).toFixed(1)}" aria-label="Pauschbetrag ausgeschöpft"></progress>
        <div class="row"><div>${dePct(t.usedShare)} ausgeschöpft${t.over > 0 ? '<div class="small warn">darüber steuerpflichtig</div>' : ''}</div><div>${t.over > 0 ? `${fmtEur(t.over)} darüber` : `${fmtEur(Math.max(al - Math.max(t.total, 0), 0))} frei`}</div></div>
        <div class="row"><div>Steuern auf Auszahlungen und „Taxes“, netto<div class="small mute">negativ = Erstattung</div></div><div>${fmtEur(t.withheld)}</div></div>
        <p class="small mute">Grobe Hilfe, <b>keine Steuerberechnung</b>: ohne Teilfreistellung der ETFs, Verlustverrechnung, Vorabpauschale und Freistellungsaufträge bei anderen Banken. Maßgeblich ist deine Steuerbescheinigung.</p></div>`;
  }

  // ---------- Sparplan ----------
  function savings() {
    const s = R.savingsStats(state.txs, todayIso());
    if (!s.rows.length) return '';
    const o = s.overall;
    return `<h2>Sparplan</h2><div class="grid">
        ${kpi('Sparplan gesamt', fmtEur0(s.total), '', `seit ${fmtDate(o.first)}`)}
        ${kpi('Aktive Monate', `${o.active} von ${o.months}`, '', o.missed ? `${o.missed} Monat(e) ohne Ausführung` : 'keine Lücke')}</div>
      ${s.rows.map((r) => {
        const cur = state.pos.find((p) => p.isin === r.isin)?.quote?.price, vs = cur && r.avgPrice ? cur / r.avgPrice - 1 : null;
        return tapRow(r.isin, `<div class="top"><span class="name">${esc(r.name)}</span><span class="pct">${fmtEur0(r.total)}</span></div>
          <div class="sub"><span>${r.count}× · Ø Kurs ${orDash(r.avgPrice, fmtEur)}</span><span>${vs !== null ? `Kurs ${fmtPct(vs)} zum Ø` : ''}</span></div>
          ${r.missed ? `<div class="small warn">${r.missed} Monat(e) ohne Ausführung</div>` : ''}`, 'rank');
      }).join('')}`;
  }

  // ---------- Zielvermögen ----------
  function goal(start, avgMonthly) {
    const g = state.settings.goal, monthly = g.monthly ?? Math.max(Math.round(avgMonthly), 0), months = R.monthsToGoal({ start, monthly, ratePa: g.rate, goal: g.target });
    const when = months === null ? null : (() => { const d = new Date(todayIso()); d.setMonth(d.getMonth() + months); return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; })();
    let result = '<p class="small mute">Trage ein Zielvermögen ein, dann rechne ich aus, wann du es bei deiner Sparrate erreichst.</p>';
    if (g.target > 0) {
      const yrs = months === null ? null : `${Math.floor(months / 12)} Jahr(e) und ${months % 12} Monat(e)`;
      result = `<progress max="100" value="${Math.min(start / g.target * 100, 100).toFixed(1)}" aria-label="Fortschritt zum Ziel"></progress>
        <div class="row"><div>Fortschritt</div><div>${dePct(Math.min(start / g.target, 1))}</div></div>
        <div class="row"><div>Ziel erreicht in</div><div><b>${months === 0 ? 'bereits erreicht' : months === null ? 'nicht absehbar' : `${yrs} (${when})`}</b></div></div>
        <p class="small mute">Rechenbeispiel mit festen Annahmen, <b>keine Prognose</b>. Startwert ist dein ${state.pos.some((p) => p.shares > 0 && p.value !== null) ? 'Portfoliowert' : 'Einstandswert'}.</p>`;
    }
    return `<h2>Zielvermögen</h2><div class="card">
      <label for="goalTarget">Zielvermögen (€)</label><input id="goalTarget" type="text" inputmode="decimal" value="${g.target ? String(g.target).replace('.', ',') : ''}" placeholder="z. B. 250000">
      <label for="goalMonthly">Sparrate pro Monat (€)</label><input id="goalMonthly" type="text" inputmode="decimal" value="${g.monthly !== null ? String(g.monthly).replace('.', ',') : ''}" placeholder="${Math.round(avgMonthly)} (Ø der letzten 12 Monate)">
      <label for="goalRate">Rendite pro Jahr (%)</label><input id="goalRate" type="text" inputmode="decimal" value="${String(+(g.rate * 100).toFixed(2)).replace('.', ',')}">
      ${result}</div>`;
  }

  // ---------- Risiko-Karten (Kennzahlen) ----------
  function riskCards(w, bmPts) {
    const { s, r } = w, ddNow = S.currentDrawdown(s.total.index.slice(0, r.end + 1)), mr = S.monthlyReturns(s.dates, s.total.index);
    const best = mr.length ? mr.reduce((a, b) => (b.ret > a.ret ? b : a)) : null, worst = mr.length ? mr.reduce((a, b) => (b.ret < a.ret ? b : a)) : null;
    const bc = S.betaCorr(s.dates, s.total.rets, bmPts, r.start, r.end);
    return `${kpi('Abstand zum Hoch', orDash(ddNow, fmtPct), cls(ddNow), 'aktuell, seit Beginn der Kurse')}
      ${kpi('Bester Monat', best ? fmtPct(best.ret) : '–', best ? 'pos' : '', best ? esc(monthName(best.ym)) : 'zu wenige Kurse')}
      ${kpi('Schlechtester Monat', worst ? fmtPct(worst.ret) : '–', worst ? 'neg' : '', worst ? esc(monthName(worst.ym)) : 'zu wenige Kurse')}
      ${kpi('Beta zum FTSE All-World', bc ? bc.beta.toFixed(2).replace('.', ',') : '–', '', bc ? '1 = bewegt sich wie der Markt' : 'braucht FTSE-Kurse, 20+ Tage')}
      ${kpi('Korrelation zum FTSE', bc ? bc.corr.toFixed(2).replace('.', ',') : '–', '', bc ? 'von −1 bis 1, Zeitraum oben' : '')}`;
  }

  // ---------- Konzentration (Kennzahlen) ----------
  function concentrationCards() {
    const w = weights(state.pos), c = concentration(w.items);
    if (!c.count) return '';
    return `${kpi('Top 3', dePct(c.top3), '', `größte: ${esc(w.items[0].name)} (${dePct(c.top1)})`)}
      ${kpi('Top 5', dePct(c.top5), '', `Basis ${w.basis}`)}
      ${kpi('Effektive Positionen', c.effective.toFixed(1).replace('.', ','), '', `von ${c.count} · je gleichmäßiger, desto höher`)}`;
  }

  // ---------- Beitrag zum Gewinn (Portfolio) ----------
  function contribution(w) {
    const { s, r } = w, all = S.contributions(s, r.start, r.end);
    if (all.length < 2) return '';
    const max = Math.max(...all.map((x) => Math.abs(x.gain)), 0.01), pick = all.length <= 10 ? all : [...all.slice(0, 5), ...all.slice(-5)];
    const row = (x) => tapRow(x.isin, `<div class="top"><span class="name">${esc(nameOf(x.isin))}</span><span class="pct ${cls(x.gain)}">${sign(x.gain)}${fmtEur(x.gain)}</span></div>
      <progress class="${x.gain >= 0 ? 'up' : 'down'}" max="100" value="${(Math.abs(x.gain) / max * 100).toFixed(1)}" aria-label="${esc(nameOf(x.isin))}"></progress>
      <div class="sub"><span>${x.share !== null ? `${dePct(x.share)} vom Gesamtgewinn` : ''}</span></div>`, 'rank');
    return `<h2>Beitrag zum Gewinn · ${state.period === 'MAX' ? 'Max' : state.period}</h2>${pick.map(row).join('')}
      ${all.length > 10 ? '<p class="small mute">Gezeigt: die 5 größten Gewinner und Verlierer.</p>' : ''}`;
  }

  // ---------- News (Wochenbriefing aus Datei) ----------
  const link = (url) => (url ? ` <a class="src" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Quelle</a>` : '');
  // Wochenbewegung aus echten Kursen (nur wenn eine Zeitreihe existiert); Kurs-TWR der Position über die letzten 7 Tage.
  function weekMove(isin) {
    const s = state.series;
    if (!s?.total || !s.byIsin?.[isin]) return null;
    const r = S.periodRange(s.dates, '1W'), x = s.byIsin[isin];
    if (!(x.value[r.end] > 0) && !(x.value[r.start] > 0)) return null;
    return { pct: S.periodStats(x, r.start, r.end).pct, to: r.to };
  }
  function newsIntro() {
    return `<div class="card"><b>Wochenbriefing</b>
      <p class="mute">Die App ruft selbst keine Nachrichten ab. Stattdessen lässt du dir von Claude ein Briefing erstellen und lädst die Datei hier. Es enthält den Marktüberblick, marktbewegende Entscheidungen, die Termine der nächsten Woche und Meldungen zu deinen Positionen.</p>
      <ol class="small mute"><li>„Positionsliste kopieren“ tippen und im Chat einfügen mit der Bitte um ein Wochenbriefing.</li><li>Die erhaltene Datei hier mit „Briefing laden“ auswählen.</li></ol></div>`;
  }
  function news() {
    const list = state.briefings, p = state.briefPreview, today = todayIso();
    const tools = `<div class="actions"><input type="file" id="bfile" accept=".json,application/json" hidden><button class="primary" id="bpick">Briefing laden</button><button class="ghost" id="bcopy">Positionsliste kopieren</button></div>`;
    let preview = '';
    if (p) {
      preview = p.ok
        ? msg('info', `Briefing vom <b>${esc(fmtDate(p.data.created))}</b>: ${p.counts.holdings} Werte mit ${p.counts.items} Meldungen, ${p.counts.calendar} Termine, ${p.counts.decisions} Entscheidungen.${list.some((b) => b.id === p.data.id) ? ' Das Briefing vom selben Tag wird ersetzt.' : ''}`) + `<div class="actions"><button class="primary" id="bcommit">Übernehmen</button><button class="ghost" id="bcancel">Abbrechen</button></div>`
        : msg('err', `<b>Briefing nicht möglich</b><ul>${p.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`);
    }
    if (!list.length) return `${newsIntro()}${tools}${preview}`;
    const b = list.find((x) => x.id === state.briefId) ?? list[0], open = new Map(state.pos.filter((q) => q.shares > 0).map((q) => [q.isin, q.name]));
    const nameFor = (isin, fallback) => open.get(isin) || state.pos.find((q) => q.isin === isin)?.name || fallback || '';
    const range = (r) => (r?.from && r?.to ? `${fmtDate(r.from)} bis ${fmtDate(r.to)}` : '');
    const covered = new Set(b.holdings.map((h) => h.isin)), missing = [...open].filter(([isin]) => !covered.has(isin)).map(([, n]) => n);
    const cal = [...b.calendar].sort((a, c) => a.date.localeCompare(c.date));
    return `${preview}${isStale(b, today) ? msg('info', `Dieses Briefing ist älter als ${STALE_DAYS} Tage. Bitte ein neues erstellen lassen.`) : ''}
      <section class="hero"><small>Wochenbriefing</small><div class="hero-num">${esc(fmtDate(b.created))}</div>
        <div class="hero-sub mute">${[b.period && `Rückblick ${range(b.period)}`, b.next && `Ausblick ${range(b.next)}`].filter(Boolean).map(esc).join(' · ')}</div></section>
      ${list.length > 1 ? chips(list.map((x) => [x.id, fmtDate(x.created)]), b.id, 'brief') : ''}
      ${tools}
      ${b.market.summary || b.market.indices.length ? `<h2>Marktüberblick</h2><div class="card">${b.market.summary ? `<p class="prose">${esc(b.market.summary)}</p>` : ''}
        ${b.market.indices.map((i) => `<div class="entry"><div><b>${esc(i.name)}</b><div class="small mute">${esc(i.note)}</div></div></div>`).join('')}</div>` : ''}
      ${b.decisions.length ? `<h2>Marktbewegende Entscheidungen</h2>${b.decisions.map((d) => `<div class="card"><div class="small mute">${esc(fmtDate(d.date))}</div><b>${esc(d.title)}</b>${d.why ? `<p class="prose">${esc(d.why)}</p>` : ''}${d.source ? `<div class="small">${link(d.source).trim()}</div>` : ''}</div>`).join('')}` : ''}
      ${cal.length ? `<h2>Termine nächste Woche</h2><div class="card">${cal.map((c) => { const nm = nameFor(c.isin, c.name), mine = c.isin && open.has(c.isin);
        return `<div class="entry"><div><div class="small mute">${esc(fmtDate(c.date))}${mine ? ' · deine Position' : ''}</div><b>${esc(c.title)}</b>${nm ? ` <span class="mute">${esc(nm)}</span>` : ''}${c.note ? `<div class="small mute">${esc(c.note)}</div>` : ''}</div></div>`; }).join('')}</div>` : ''}
      ${b.holdings.length ? `<h2>Rückblick je Wert</h2>${b.holdings.map((h) => {
        const mv = weekMove(h.isin), known = state.pos.some((q) => q.isin === h.isin);
        const inner = `<div class="top"><span class="name">${esc(nameFor(h.isin, h.name))}</span><span class="pct ${mv ? cls(mv.pct) : ''}">${mv ? fmtPct(mv.pct) : ''}</span></div>
          <div class="small mute">${mv ? `Kurs letzte 7 Tage, Stand ${esc(fmtDate(mv.to))}` : 'Keine Kursbewegung (Kurse fehlen)'}</div>
          ${h.items.map((it) => `<div class="news-item"><b>${esc(it.headline)}</b>${it.date ? ` <span class="small mute">${esc(fmtDate(it.date))}</span>` : ''}${it.summary ? `<p class="prose">${esc(it.summary)}</p>` : ''}${it.source ? `<div class="small">${link(it.source).trim()}</div>` : ''}</div>`).join('') || '<p class="small mute">Keine Meldungen in dieser Woche.</p>'}`;
        return known ? tapRow(h.isin, inner, 'rank newsrow') : `<div class="card rank newsrow">${inner}</div>`;
      }).join('')}${missing.length ? `<p class="small mute">Nicht im Briefing: ${esc(missing.join(', '))}</p>` : ''}` : ''}
      <p class="small mute">${esc(b.disclaimer || 'Keine Anlageberatung. Inhalte stammen aus einer Websuche, bitte Quellen prüfen.')}</p>
      <div class="actions"><button class="ghost danger" data-bdel="${esc(b.id)}">Dieses Briefing löschen</button></div>`;
  }

  return { news, detail, txView, txList, backupCard, dividends, taxYearSection, savings, goal, riskCards, concentrationCards, contribution, tapRow };
}
