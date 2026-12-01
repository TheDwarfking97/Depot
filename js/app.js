import { parseExport, formatError } from './importer.js';
import * as db from './db.js';
import * as A from './analysis.js';
import { fetchQuote, QUOTE_HOST } from './quotes.js';
import { parsePriceCsv } from './pricecsv.js';
import { fmtEur, fmtNum, fmtPct, cls, esc } from './format.js';

const TABS = [['home', 'Übersicht'], ['holdings', 'Bestand'], ['cash', 'Cashflow'], ['dist', 'Ausschüttung'], ['costs', 'Kosten'], ['import', 'Import']];
const state = { tab: 'home', txs: [], quotes: {}, settings: { apiKey: '', symbols: {} }, importResult: null, priceResult: null, message: null };
const $ = (s) => document.querySelector(s);
const msg = (kind, html) => `<div class="msg ${kind}" role="${kind === 'err' ? 'alert' : 'status'}">${html}</div>`;

async function load() {
  state.txs = await db.getAll('transactions');
  state.quotes = Object.fromEntries((await db.getAll('quotes')).map((q) => [q.isin, q]));
  state.settings = await db.getSettings();
}

function render() {
  $('#tabs').innerHTML = TABS.map(([id, l]) => `<button data-tab="${id}" ${id === state.tab ? 'aria-current="page"' : ''}>${l}</button>`).join('');
  $('#title').textContent = TABS.find(([id]) => id === state.tab)[1];
  const m = state.message ? msg(state.message.kind, state.message.html) : '';
  state.message = null;
  $('#view').innerHTML = m + views[state.tab]();
}

const needData = () => `<div class="empty">Noch keine Daten.<div class="actions center"><button class="primary" data-go="import">CSV importieren</button></div></div>`;
const kpi = (l, v, c = '') => `<div class="card kpi"><small>${l}</small><b class="${c}">${v}</b></div>`;

function priceHtml() {
  const r = state.priceResult; if (!r) return '';
  if (r.fatal.length) return msg('err', `<b>Kurs-Import nicht möglich</b><ul>${r.fatal.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
  const shown = r.errors.slice(0, 20);
  return (r.errors.length ? msg('err', `<b>${r.errorLines} von ${r.total} Zeilen sind fehlerhaft</b><ul>${shown.map((e) => `<li>${esc(formatError(e))}</li>`).join('')}${r.errors.length > shown.length ? `<li>… und ${r.errors.length - shown.length} weitere</li>` : ''}</ul>`) : '')
    + (r.warnings.length ? msg('info', r.warnings.map(esc).join('<br>')) : '')
    + msg(r.rows.length ? 'ok' : 'info', `${r.rows.length} gültige(r) Kurs(e) bereit.`)
    + (r.rows.length ? `<div class="actions"><button class="primary" id="pcommit">${r.errors.length ? 'Nur fehlerfreie Zeilen übernehmen' : 'Kurse übernehmen'}</button><button class="ghost" id="pcancel">Abbrechen</button></div>` : '');
}

const views = {
  home() {
    if (!state.txs.length) return needData();
    const pos = A.positions(state.txs, state.quotes), t = A.totals(pos), al = A.allocation(pos);
    return `<div class="grid">
      ${kpi('Einstandswert', fmtEur(t.cost))}
      ${kpi('Marktwert', t.value !== null ? fmtEur(t.value) : '–')}
      ${kpi('Unrealisiert', t.unrealized !== null ? fmtEur(t.unrealized) : '–', cls(t.unrealized))}
      ${kpi('Realisiert', fmtEur(t.realized), cls(t.realized))}
      ${kpi('Ausschüttungen', fmtEur(t.distributions))}
      ${kpi('Positionen', al.items.length)}</div>
      ${t.missingQuotes ? msg('info', `Für ${t.missingQuotes} Position(en) fehlt ein Kurs – siehe Tab „Bestand“.`) : ''}
      <h2>Verteilung (${al.basis})</h2><div class="card">${al.items.map((i) => `<div><div class="row"><div>${esc(i.name || i.isin)}</div><div>${fmtPct(i.share).replace('+', '')}</div></div><progress max="100" value="${(i.share * 100).toFixed(1)}"></progress></div>`).join('') || '<span class="mute">Keine offenen Positionen.</span>'}</div>`;
  },
  holdings() {
    if (!state.txs.length) return needData();
    const pos = A.positions(state.txs, state.quotes);
    const st = state.settings;
    return `<div class="actions"><button class="primary" id="refresh">Kurse aktualisieren</button></div>
      <p class="small mute">Opt-in: Beim Abruf werden nur Kurs-Symbole an ${esc(new URL(QUOTE_HOST).host)} gesendet, keine Mengen oder Beträge. Einstellungen im Tab „Import“.</p>
      ${pos.map((p) => `<div class="card"><b>${esc(p.name || p.isin)}</b> <span class="mute">${esc(p.isin)}</span>
        ${p.warning ? `<div class="warn">${esc(p.warning)}</div>` : ''}
        <div class="row"><div>Stück</div><div>${fmtNum(p.shares)}</div></div>
        <div class="row"><div>Einstand${p.shares > 0 ? ` (Ø ${p.shares ? fmtEur(p.cost / p.shares) : '–'})` : ''}</div><div>${fmtEur(p.cost)}</div></div>
        <div class="row"><div>Kurs${p.quote ? ` <span class="mute">${new Date(p.quote.ts).toLocaleDateString('de-DE')}${p.quote.source === 'manuell' ? ', manuell' : ''}</span>` : ''}</div><div>${p.quote ? fmtEur(p.quote.price) : '–'}</div></div>
        <div class="row"><div>Marktwert</div><div>${p.value !== null ? fmtEur(p.value) : '–'}</div></div>
        <div class="row"><div>Unrealisiert</div><div class="${cls(p.unrealized)}">${p.unrealized !== null ? `${fmtEur(p.unrealized)} (${p.unrealizedPct !== null ? fmtPct(p.unrealizedPct) : '–'})` : '–'}</div></div>
        <div class="row"><div>Realisiert</div><div class="${cls(p.realized)}">${fmtEur(p.realized)}</div></div>
        ${p.shares > 0 ? `<label>Kurs manuell (EUR)<input type="text" inputmode="decimal" data-manual="${esc(p.isin)}" placeholder="z. B. 123,45"></label>` : ''}
      </div>`).join('')}`;
  },
  cash() {
    if (!state.txs.length) return needData();
    const rows = A.cashflow(state.txs, 'month'); const max = Math.max(...rows.map((r) => Math.max(r.buy, r.deposit, r.sell)), 1);
    return rows.map((r) => `<div class="card"><b>${esc(r.period)}</b>
      <div class="row"><div>Einzahlungen</div><div>${fmtEur(r.deposit)}</div></div>
      <progress max="100" value="${(r.deposit / max * 100).toFixed(1)}"></progress>
      <div class="row"><div>Käufe / Sparpläne</div><div>${fmtEur(r.buy)}</div></div>
      <progress max="100" value="${(r.buy / max * 100).toFixed(1)}"></progress>
      <div class="row"><div>Verkäufe</div><div>${fmtEur(r.sell)}</div></div>
      <div class="row"><div>Ausschüttungen</div><div>${fmtEur(r.distribution)}</div></div>
      <div class="row"><div>Gebühren</div><div>${fmtEur(r.fees)}</div></div>
      <div class="row"><div>Steuern</div><div>${fmtEur(r.taxes)}</div></div></div>`).join('');
  },
  dist() {
    if (!state.txs.length) return needData();
    const d = A.distributions(state.txs);
    if (!d.list.length) return '<div class="empty">Keine Ausschüttungen in den Daten.</div>';
    return `<h2>Pro Jahr</h2><div class="card">${d.byYear.map((y) => `<div class="row"><div>${y.year}<div class="mute">Steuer ${fmtEur(y.tax)}</div></div><div>${fmtEur(y.amount)}</div></div>`).join('')}</div>
      <h2>Pro Wert</h2><div class="card">${d.byIsin.map((i) => `<div class="row"><div>${esc(i.name || i.isin)}<div class="mute">${i.count}× · Steuer ${fmtEur(i.tax)}</div></div><div>${fmtEur(i.amount)}</div></div>`).join('')}</div>
      <p class="small mute">„Betrag“ ist der gebuchte Wert laut Export; die Steuer wird separat ausgewiesen, nicht hinzugerechnet.</p>`;
  },
  costs() {
    if (!state.txs.length) return needData();
    const c = A.costs(state.txs), pos = A.positions(state.txs).filter((p) => p.avgPrice !== null);
    return `<div class="grid">${kpi('Gebühren gesamt', fmtEur(c.fees))}${kpi('Steuern gesamt', fmtEur(c.taxes))}</div>
      <h2>Pro Jahr</h2><div class="card">${c.years.map((y) => `<div class="row"><div>${y.year}</div><div>Gebühren ${fmtEur(y.fees)}<br>Steuern ${fmtEur(y.taxes)}</div></div>`).join('')}</div>
      <h2>Durchschnittlicher Kaufkurs</h2><div class="card">${pos.map((p) => `<div class="row"><div>${esc(p.name || p.isin)}</div><div>${fmtEur(p.avgPrice)}</div></div>`).join('')}</div>`;
  },
  import() {
    const r = state.importResult, st = state.settings;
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
    return `<div class="card"><b>Scalable-Export (CSV) importieren</b>
      <p class="mute">Die Datei wird nur in deinem Browser gelesen und in IndexedDB gespeichert. Erneuter Import erzeugt keine Duplikate.</p>
      <input type="file" id="file" accept=".csv,text/csv" hidden><button class="primary" id="pick">CSV-Datei wählen</button></div>${result}
      <h2>Kurse per CSV (offline)</h2><div class="card">
        <p class="mute">Spalten: <code>isin</code>, <code>price</code>, optional <code>date</code> und <code>currency</code> (nur EUR). Kommazahlen wie <code>"123,45"</code> sind erlaubt. Beispiel: <code>beispieldaten/beispiel_kurse.csv</code>.</p>
        <input type="file" id="pfile" accept=".csv,text/csv" hidden><button class="ghost" id="ppick">Kurs-CSV wählen</button></div>${priceHtml()}
      <h2>Kursabruf (optional)</h2><div class="card">
        <p class="mute">Standardmäßig findet keine Netzwerkkommunikation statt. Nur der Knopf „Kurse aktualisieren“ ruft ${esc(new URL(QUOTE_HOST).host)} auf (Twelve Data, eigener API-Schlüssel nötig). Gesendet werden Symbol und Schlüssel, keine Depotdaten.</p>
        <label for="key">API-Schlüssel</label><input type="password" id="key" autocomplete="off" value="${esc(st.apiKey)}">
        <label for="syms">Symbol-Zuordnung (eine Zeile je Wert: ISIN=Symbol, sonst wird die ISIN verwendet)</label>
        <textarea id="syms" rows="4">${esc(Object.entries(st.symbols).map(([k, v]) => `${k}=${v}`).join('\n'))}</textarea>
        <div class="actions"><button class="ghost" id="saveSettings">Speichern</button></div></div>
      <h2>Daten</h2><div class="card"><p class="mute">${state.txs.length} Buchungen gespeichert.</p><button class="ghost danger" id="wipe">Alle lokalen Daten löschen</button></div>`;
  },
};

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.tab || b.dataset.go) { state.tab = b.dataset.tab || b.dataset.go; render(); scrollTo(0, 0); return; }
  if (b.id === 'pick') $('#file').click();
  else if (b.id === 'ppick') $('#pfile').click();
  else if (b.id === 'pcancel') { state.priceResult = null; render(); }
  else if (b.id === 'pcommit') {
    for (const q of state.priceResult.rows) await db.put('quotes', q);
    const n = state.priceResult.rows.length; state.priceResult = null; await load();
    state.message = { kind: 'ok', html: `${n} Kurs(e) übernommen.` }; state.tab = 'holdings'; render();
  }
  else if (b.id === 'cancel') { state.importResult = null; render(); }
  else if (b.id === 'commit') {
    const r = await db.addTransactions(state.importResult.rows);
    state.importResult = null; await load();
    state.message = { kind: 'ok', html: `${r.added} Buchung(en) importiert${r.duplicates ? `, ${r.duplicates} bereits vorhanden` : ''}.` };
    state.tab = 'home'; render();
  } else if (b.id === 'saveSettings') {
    const symbols = {};
    for (const l of $('#syms').value.split('\n')) { const [k, v] = l.split('=').map((s) => s.trim()); if (k && v) symbols[k] = v; }
    state.settings = { ...state.settings, apiKey: $('#key').value.trim(), symbols };
    await db.saveSettings(state.settings); state.message = { kind: 'ok', html: 'Einstellungen gespeichert.' }; render();
  } else if (b.id === 'wipe') {
    if (confirm('Wirklich alle lokal gespeicherten Daten löschen?')) { await db.deleteAll(); await load(); state.importResult = null; state.message = { kind: 'ok', html: 'Alle lokalen Daten gelöscht.' }; render(); }
  } else if (b.id === 'refresh') await refreshQuotes();
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'file' && e.target.files[0]) {
    const f = e.target.files[0];
    try { state.importResult = parseExport(await f.text()); }
    catch { state.importResult = { fatal: ['Die Datei konnte nicht gelesen werden.'], errors: [], warnings: [], rows: [] }; }
    render();
  } else if (e.target.id === 'pfile' && e.target.files[0]) {
    try { state.priceResult = parsePriceCsv(await e.target.files[0].text(), A.positions(state.txs).map((p) => p.isin)); }
    catch { state.priceResult = { fatal: ['Die Datei konnte nicht gelesen werden.'], errors: [], warnings: [], rows: [] }; }
    render();
  } else if (e.target.dataset.manual) {
    const v = Number(e.target.value.trim().replace(/\./g, '').replace(',', '.'));
    if (!(v > 0)) { state.message = { kind: 'err', html: 'Bitte einen gültigen Kurs eingeben, z. B. 123,45.' }; render(); return; }
    await db.put('quotes', { isin: e.target.dataset.manual, price: v, ts: Date.now(), source: 'manuell' }); await load(); render();
  }
});

async function refreshQuotes() {
  const { apiKey, symbols } = state.settings;
  if (!apiKey) { state.message = { kind: 'err', html: 'Kein API-Schlüssel hinterlegt (Tab „Import“ → Kursabruf).' }; return render(); }
  const open = A.positions(state.txs).filter((p) => p.shares > 0);
  const list = open.map((p) => symbols[p.isin] || p.isin);
  if (!confirm(`Folgende Symbole werden an ${new URL(QUOTE_HOST).host} gesendet:\n\n${list.join('\n')}\n\nMengen und Beträge werden nicht übertragen. Fortfahren?`)) return;
  const fails = []; let ok = 0;
  for (const p of open) {
    const sym = symbols[p.isin] || p.isin;
    try { await db.put('quotes', { isin: p.isin, price: await fetchQuote(sym, apiKey), ts: Date.now(), source: 'api' }); ok++; }
    catch (err) { fails.push(`${p.name || p.isin} (${sym}): ${err.message}`); }
  }
  await load();
  state.message = fails.length
    ? { kind: 'err', html: `${ok} Kurs(e) aktualisiert, ${fails.length} fehlgeschlagen:<ul>${fails.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>Tipp: Passendes Symbol unter „Import“ zuordnen oder Kurs manuell eintragen. Die API liefert evtl. Kurse in anderer Währung als EUR – bitte prüfen.` }
    : { kind: 'ok', html: `${ok} Kurs(e) aktualisiert. Hinweis: Währung der API-Kurse prüfen (Annahme: EUR).` };
  render();
}

await load(); render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
