// Wochenbriefing: eine Datei (JSON), die der Nutzer in die App lädt. Die App ruft nie selbst Nachrichten ab.
// Reine Funktionen: Prüfen, Aufbereiten, Positionsliste. Texte aus der Datei sind untrusted: Anzeige immer escaped,
// Links nur http(s).
import { ISIN_RE } from './history.js';
import { daysBetween } from './series.js';

export const BRIEFING_VERSION = 1;
export const MAX_BRIEFINGS = 8;
export const STALE_DAYS = 8;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMIT = { title: 160, name: 80, headline: 220, text: 2500, note: 600 };

const validDate = (s) => {
  if (!DATE.test(s ?? '')) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// Prüft ein bereits geparstes Briefing-Objekt. Rückgabe: { ok, errors, data, counts }.
export function checkBriefing(j, today) {
  const errors = [], err = (m) => errors.push(m);
  if (!j || typeof j !== 'object' || j.app !== 'depot-briefing') return { ok: false, errors: ['Das ist kein Briefing der Depot-App (Kennung „depot-briefing“ fehlt).'] };
  if (j.version > BRIEFING_VERSION) return { ok: false, errors: [`Das Briefing stammt von einer neueren Version (${j.version}). Bitte die App aktualisieren.`] };
  if (j.version !== BRIEFING_VERSION) return { ok: false, errors: ['Die Version des Briefings ist unbekannt.'] };
  if (!validDate(j.created)) err(`Erstellungsdatum („created“) fehlt oder ist ungültig: „${j.created}“. Erwartet JJJJ-MM-TT.`);
  else if (today && daysBetween(today, j.created) > 1) err(`Das Erstellungsdatum ${j.created} liegt in der Zukunft.`);
  const str = (v, max, what, required = false) => {
    if (v === undefined || v === null || v === '') { if (required) err(`${what} fehlt.`); return ''; }
    if (typeof v !== 'string') { err(`${what} ist kein Text.`); return ''; }
    const t = v.trim();
    if (t.length > max) { err(`${what} ist zu lang (${t.length} von höchstens ${max} Zeichen).`); return ''; }
    if (required && !t) err(`${what} fehlt.`);
    return t;
  };
  const url = (v, what) => {
    if (v === undefined || v === null || v === '') return '';
    try { const u = new URL(v); if (u.protocol === 'http:' || u.protocol === 'https:') return u.href; } catch { /* fällt durch */ }
    err(`${what}: Der Link „${String(v).slice(0, 60)}“ ist ungültig (nur http und https sind erlaubt).`); return '';
  };
  const list = (v, what) => { if (v === undefined) return []; if (!Array.isArray(v)) { err(`${what} muss eine Liste sein.`); return []; } return v; };
  const date = (v, what, required = true) => {
    if (!v && !required) return '';
    if (!validDate(v)) { err(`${what}: ungültiges Datum „${v ?? ''}“ (erwartet JJJJ-MM-TT).`); return ''; }
    return v;
  };
  const range = (r, what) => (r && typeof r === 'object' ? { from: date(r.from, `${what} (von)`, false), to: date(r.to, `${what} (bis)`, false) } : null);

  const m = j.market && typeof j.market === 'object' ? j.market : {};
  const market = {
    summary: str(m.summary, LIMIT.text, 'Marktüberblick'),
    indices: list(m.indices, 'Indizes').map((x, i) => ({ name: str(x?.name, LIMIT.name, `Index ${i + 1}: Name`, true), note: str(x?.note, LIMIT.note, `Index ${i + 1}: Text`) })),
  };
  const decisions = list(j.decisions, 'Entscheidungen').map((x, i) => ({
    date: date(x?.date, `Entscheidung ${i + 1}`), title: str(x?.title, LIMIT.title, `Entscheidung ${i + 1}: Titel`, true),
    why: str(x?.why, LIMIT.text, `Entscheidung ${i + 1}: Begründung`), source: url(x?.source, `Entscheidung ${i + 1}`),
  }));
  const calendar = list(j.calendar, 'Kalender').map((x, i) => {
    const isin = x?.isin ? String(x.isin).trim().toUpperCase() : '';
    if (isin && !ISIN_RE.test(isin)) err(`Termin ${i + 1}: „${x.isin}“ ist keine gültige ISIN.`);
    return { date: date(x?.date, `Termin ${i + 1}`), title: str(x?.title, LIMIT.title, `Termin ${i + 1}: Titel`, true), isin, name: str(x?.name, LIMIT.name, `Termin ${i + 1}: Name`), note: str(x?.note, LIMIT.note, `Termin ${i + 1}: Text`) };
  });
  const holdings = list(j.holdings, 'Werte').map((h, i) => {
    const isin = String(h?.isin ?? '').trim().toUpperCase();
    if (!ISIN_RE.test(isin)) err(`Wert ${i + 1}: „${h?.isin ?? ''}“ ist keine gültige ISIN.`);
    return {
      isin, name: str(h?.name, LIMIT.name, `Wert ${i + 1}: Name`, true),
      items: list(h?.items, `Wert ${i + 1}: Meldungen`).map((it, k) => ({
        headline: str(it?.headline, LIMIT.headline, `Wert ${i + 1}, Meldung ${k + 1}: Überschrift`, true), summary: str(it?.summary, LIMIT.text, `Wert ${i + 1}, Meldung ${k + 1}: Text`),
        source: url(it?.source, `Wert ${i + 1}, Meldung ${k + 1}`), date: date(it?.date, `Wert ${i + 1}, Meldung ${k + 1}`, false),
      })),
    };
  });
  const data = { app: 'depot-briefing', version: BRIEFING_VERSION, id: j.created, created: j.created, period: range(j.period, 'Rückblick'), next: range(j.next, 'Ausblick'), market, decisions, calendar, holdings, disclaimer: str(j.disclaimer, LIMIT.text, 'Hinweistext') };
  if (!market.summary && !market.indices.length && !decisions.length && !calendar.length && !holdings.length) err('Das Briefing enthält keine Inhalte.');
  if (errors.length) return { ok: false, errors: errors.slice(0, 10).concat(errors.length > 10 ? [`… und ${errors.length - 10} weitere Fehler.`] : []) };
  return { ok: true, errors: [], data, counts: { holdings: holdings.length, items: holdings.reduce((s, h) => s + h.items.length, 0), calendar: calendar.length, decisions: decisions.length } };
}

export function validateBriefing(text, today) {
  let j;
  try { j = JSON.parse(text); } catch { return { ok: false, errors: ['Die Datei ist keine gültige JSON-Datei. Bitte ein Briefing der Depot-App wählen.'] }; }
  return checkBriefing(j, today);
}

export const isStale = (b, today) => daysBetween(b.created, today) > STALE_DAYS;

// Neues Briefing einsortieren: gleicher Tag ersetzt, neueste zuerst, höchstens MAX_BRIEFINGS.
export function mergeBriefings(existing, fresh, max = MAX_BRIEFINGS) {
  const all = [fresh, ...existing.filter((b) => b.id !== fresh.id)].sort((a, b) => b.created.localeCompare(a.created));
  return { kept: all.slice(0, max), dropped: all.slice(max) };
}

// Liste für den Chat: ISIN;Name je offene Position, keine Beträge.
export function positionsListText(positions) {
  const open = positions.filter((p) => p.shares > 0).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  return ['Aktuelle Positionen (ISIN;Name):', ...open.map((p) => `${p.isin};${p.name || p.isin}`)].join('\n');
}
