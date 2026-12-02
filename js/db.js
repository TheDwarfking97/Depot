// IndexedDB: einziger Speicherort für Depotdaten. Nichts verlässt den Browser.
import { sanitizeSettings } from './backup.js';
const NAME = 'depot', VERSION = 3;
let dbp;
function open() {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result; // Migration: vorhandene Daten bleiben, neue Speicher kommen hinzu
      for (const [n, k] of [['transactions', 'key'], ['quotes', 'isin'], ['settings', 'id'], ['history', 'id'], ['briefings', 'id']]) {
        if (!db.objectStoreNames.contains(n)) db.createObjectStore(n, { keyPath: k });
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
async function store(name, mode = 'readonly') { return (await open()).transaction(name, mode).objectStore(name); }

export const getAll = async (n) => wrap((await store(n)).getAll());
export const put = async (n, v) => wrap((await store(n, 'readwrite')).put(v));
export const clearStore = async (n) => wrap((await store(n, 'readwrite')).clear());
// Ersetzt den gesamten Buchungsbestand durch den neuen Datensatz (eine Transaktion: alles oder nichts).
// Kurse, Klassenzuordnungen und Einstellungen bleiben unberührt.
export async function replaceTransactions(rows) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('transactions', 'readwrite'), st = tx.objectStore('transactions');
    let removed = 0;
    st.count().onsuccess = (e) => { removed = e.target.result; st.clear(); rows.forEach((r) => st.put(r)); };
    tx.oncomplete = () => resolve({ added: rows.length, removed });
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export async function getSettings() {
  const s = (await wrap((await store('settings')).get('main'))) ?? {};
  const clean = { id: 'main', ...sanitizeSettings(s) };
  // Altlasten früherer Versionen (API-Schlüssel, Symbole) entfernen – der API-Abruf existiert nicht mehr.
  if ('apiKey' in s || 'symbols' in s || 'quota' in s) await put('settings', clean);
  return clean;
}
// Sicherung: alles lesen bzw. alles in einer Transaktion ersetzen (Buchungen, Kurse, Einstellungen).
// Briefings ersetzen (neues Briefing einsortiert, überzählige entfernt) – eine Transaktion.
export async function replaceBriefings(list) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('briefings', 'readwrite'), st = tx.objectStore('briefings');
    st.clear(); list.forEach((b) => st.put(b));
    tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export async function exportAll() {
  return { transactions: await getAll('transactions'), history: await getAll('history'), settings: await getSettings(), briefings: await getAll('briefings') };
}
export async function replaceAll({ transactions, history, settings, briefings = [] }) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['transactions', 'history', 'quotes', 'settings', 'briefings'], 'readwrite');
    for (const n of ['transactions', 'history', 'quotes', 'settings', 'briefings']) tx.objectStore(n).clear();
    briefings.forEach((b) => tx.objectStore('briefings').put(b));
    transactions.forEach((t) => tx.objectStore('transactions').put(t));
    history.forEach((h) => tx.objectStore('history').put(h));
    tx.objectStore('settings').put({ ...settings, id: 'main' });
    tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export const saveSettings = (s) => put('settings', { ...s, id: 'main' });
export async function deleteAll() { for (const n of ['transactions', 'quotes', 'settings', 'history', 'briefings']) await clearStore(n); }
