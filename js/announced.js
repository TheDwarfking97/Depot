// Angekündigte Dividenden (vom Nutzer eingetragen, z. B. aus dem Wochenbriefing). Reine Funktionen, kein Netzwerk.
// Eine Zeile je Auszahlung: ISIN Betrag-je-Stück Zahltag (JJJJ-MM-TT oder TT.MM.JJJJ), Betrag brutto in EUR (die Prognose rechnet
// mit der bisherigen Netto-Quote des Werts auf netto um).
import { parseDeNumber } from './importer.js';
import { ISIN_RE } from './history.js';

const validDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

export function parsePastedAnnounced(text, { today, knownIsins = null } = {}) {
  const res = { fatal: [], warnings: [], errors: [], rows: [], total: 0, errorLines: 0 };
  const lines = String(text ?? '').split(/\r?\n/).map((l, i) => ({ line: i + 1, t: l.trim() })).filter((l) => l.t);
  if (!lines.length) { res.fatal.push('Es wurde nichts eingefügt.'); return res; }
  res.total = lines.length;
  const known = knownIsins ? new Set(knownIsins) : null, byKey = new Map();
  for (const { line, t } of lines) {
    const tok = t.split(/[\s;=]+/).filter(Boolean), errs = [];
    const err = (col, value, msg) => errs.push({ line, col, value, msg });
    if (tok.length < 3) { res.errors.push({ line, col: null, value: t, msg: `„${t}“ hat zu wenige Angaben (erwartet: ISIN Betrag Zahltag, z. B. IE00BK5BQT80 0,12 15.01.2027).` }); continue; }
    const isin = tok[0].toUpperCase();
    if (!ISIN_RE.test(isin)) err('isin', tok[0], `„${tok[0]}“ ist keine gültige ISIN (12 Zeichen, z. B. IE00BK5BQT80).`);
    else if (known && !known.has(isin)) err('isin', isin, `${isin} gehört nicht zu deinen aktuellen Positionen.`);
    const p = parseDeNumber(tok[1]);
    if (p.error) err('amount', tok[1], `„${tok[1]}“ ist keine gültige Zahl (erwartet z. B. 0,12).`);
    else if (!(p.value > 0)) err('amount', tok[1], 'Der Betrag je Stück muss größer als 0 sein.');
    let date = tok[2];
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(date);
    if (m) date = `${m[3]}-${m[2]}-${m[1]}`;
    if (!validDate(date)) err('date', tok[2], `„${tok[2]}“ ist kein gültiges Datum (erwartet JJJJ-MM-TT oder TT.MM.JJJJ).`);
    else if (today && date <= today) err('date', tok[2], `Der Zahltag ${date} liegt nicht in der Zukunft (bereits gebucht oder verpasst).`);
    if (tok.length > 3 && tok[3].toUpperCase() !== 'EUR') err('currency', tok[3], `„${tok[3]}“ wird nicht unterstützt (nur Beträge in EUR).`);
    if (errs.length) { res.errors.push(...errs); continue; }
    const key = `${isin}|${date}`;
    if (byKey.has(key)) res.warnings.push(`Zeile ${line}: ${isin} am ${date} kommt mehrfach vor – die letzte Angabe gilt.`);
    byKey.set(key, { isin, date, ps: p.value });
  }
  res.rows = [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date) || a.isin.localeCompare(b.isin));
  res.errorLines = new Set(res.errors.map((x) => x.line)).size;
  return res;
}

// Neue Einträge ersetzen gleiche (ISIN, Zahltag); Vergangenes fällt weg (steht dann in den Buchungen).
export function mergeAnnounced(existing, rows, today) {
  const m = new Map();
  for (const a of [...existing, ...rows]) if (!today || a.date > today) m.set(`${a.isin}|${a.date}`, a);
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date) || a.isin.localeCompare(b.isin));
}
