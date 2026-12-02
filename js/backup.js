// Sicherung und Wiederherstellung (alles lokal als JSON-Datei). Reine Funktionen.
import { DEFAULT_BENCHMARKS, ISIN_RE } from './history.js';
import { checkBriefing } from './briefing.js';

export const BACKUP_VERSION = 1;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function buildBackup({ transactions, history, settings, briefings = [] }, now = new Date()) {
  const { id, ...rest } = settings;
  return { app: 'depot', version: BACKUP_VERSION, exportedAt: now.toISOString(), transactions, history: history.map(({ id, points, lastDate }) => ({ id, points, lastDate })), settings: rest, briefings };
}

// Einstellungen aus Datei oder Datenbank bereinigen: unbekannte Felder fallen weg, ungültige Werte werden durch Standards ersetzt.
export function sanitizeSettings(s = {}) {
  const benchmarks = { ...DEFAULT_BENCHMARKS };
  for (const [k, v] of Object.entries(s.benchmarks ?? {})) if (k in benchmarks && ISIN_RE.test(v)) benchmarks[k] = v;
  const strMap = (m) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([k, v]) => typeof k === 'string' && typeof v === 'string'));
  const strList = (l) => (Array.isArray(l) ? l.filter((c) => typeof c === 'string' && c.trim() && c.length <= 24) : []);
  const dim = (o, f) => Object.fromEntries(['region', 'sector'].map((d) => [d, f(o?.[d])]));
  const num = (x, lo, hi, d) => (Number.isFinite(x) && x >= lo && x <= hi ? x : d);
  const g = s.goal && typeof s.goal === 'object' ? s.goal : {};
  return {
    benchmarks, transfers: s.transfers === 'include' ? 'include' : 'ignore', savingsPaidIn: s.savingsPaidIn !== false,
    classMap: strMap(s.classMap), customClasses: strList(s.customClasses), theme: ['light', 'dark'].includes(s.theme) ? s.theme : 'system',
    dimMaps: dim(s.dimMaps, strMap), dimCustom: dim(s.dimCustom, strList), allowance: s.allowance === 2000 ? 2000 : 1000,
    goal: { target: num(g.target, 0, 1e9, 0), rate: num(g.rate, -0.5, 0.5, 0.05), monthly: num(g.monthly, 0, 1e7, null) },
  };
}

// Prüft eine Sicherungsdatei (Text). Liefert ok + bereinigte Daten + Zählwerte oder verständliche Fehler.
export function validateBackup(text) {
  const fail = (...errors) => ({ ok: false, errors });
  let j;
  try { j = JSON.parse(text); } catch { return fail('Die Datei ist keine gültige JSON-Datei. Bitte eine Sicherung der Depot-App wählen.'); }
  if (!j || typeof j !== 'object' || j.app !== 'depot') return fail('Das ist keine Sicherung der Depot-App (Kennung „depot“ fehlt).');
  if (j.version > BACKUP_VERSION) return fail(`Die Sicherung stammt von einer neueren App-Version (${j.version}). Bitte die App aktualisieren.`);
  if (j.version !== BACKUP_VERSION) return fail('Die Version der Sicherung ist unbekannt.');
  const errors = [];
  if (!Array.isArray(j.transactions)) errors.push('Die Liste der Buchungen („transactions“) fehlt.');
  if (!Array.isArray(j.history)) errors.push('Die Liste der Kurse („history“) fehlt.');
  if (errors.length) return fail(...errors);
  const txs = [], keys = new Set();
  j.transactions.forEach((t, i) => {
    const bad = (m) => errors.push(`Buchung ${i + 1}: ${m}`);
    if (!t || typeof t !== 'object') return bad('kein Objekt.');
    if (typeof t.key !== 'string' || !t.key) return bad('Schlüssel („key“) fehlt.');
    if (keys.has(t.key)) return bad('Schlüssel kommt doppelt vor.');
    if (!DATE.test(t.date ?? '')) return bad(`ungültiges Datum „${t.date}“.`);
    if (typeof t.type !== 'string') return bad('Typ fehlt.');
    if (!Number.isFinite(t.amount) || !Number.isFinite(t.fee ?? 0) || !Number.isFinite(t.tax ?? 0)) return bad('Betrag, Gebühr oder Steuer ist keine Zahl.');
    keys.add(t.key); txs.push(t);
  });
  const hist = [];
  j.history.forEach((h, i) => {
    const bad = (m) => errors.push(`Kursreihe ${i + 1}: ${m}`);
    if (!h || typeof h.id !== 'string' || !h.id) return bad('Kennung fehlt.');
    if (!Array.isArray(h.points) || !h.points.every((p) => Array.isArray(p) && DATE.test(p[0]) && Number.isFinite(p[1]) && p[1] > 0)) return bad(`„${h.id}“ enthält ungültige Kurse.`);
    hist.push({ id: h.id, points: h.points, lastDate: h.points.at(-1)?.[0] ?? null });
  });
  const briefs = [];
  (Array.isArray(j.briefings) ? j.briefings : []).forEach((b, i) => { const r = checkBriefing(b, null); if (r.ok) briefs.push(r.data); else errors.push(`Briefing ${i + 1}: ${r.errors[0]}`); });
  if (errors.length) return fail(...errors.slice(0, 10), ...(errors.length > 10 ? [`… und ${errors.length - 10} weitere Fehler.`] : []));
  return { ok: true, errors: [], data: { transactions: txs, history: hist, settings: sanitizeSettings(j.settings), briefings: briefs },
    counts: { transactions: txs.length, history: hist.length, points: hist.reduce((s, h) => s + h.points.length, 0), briefings: briefs.length }, exportedAt: j.exportedAt ?? null };
}
