// IndexedDB: einziger Speicherort für Depotdaten. Nichts verlässt den Browser.
import { DEFAULT_BENCHMARKS, ISIN_RE } from './history.js';
const NAME = 'depot', VERSION = 2;
let dbp;
function open() {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result; // Migration: vorhandene Daten bleiben, neue Speicher kommen hinzu
      for (const [n, k] of [['transactions', 'key'], ['quotes', 'isin'], ['settings', 'id'], ['history', 'id']]) {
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
  const d = { id: 'main', benchmarks: { ...DEFAULT_BENCHMARKS }, transfers: 'ignore', savingsPaidIn: true, classMap: {}, customClasses: [], theme: 'system' };
  const s = (await wrap((await store('settings')).get('main'))) ?? {};
  const benchmarks = { ...d.benchmarks };
  for (const [k, v] of Object.entries(s.benchmarks ?? {})) if (ISIN_RE.test(v) && k in benchmarks) benchmarks[k] = v;
  // Altlasten früherer Versionen (API-Schlüssel, Symbole) entfernen – der API-Abruf existiert nicht mehr.
  const transfers = s.transfers === 'include' ? 'include' : 'ignore', savingsPaidIn = s.savingsPaidIn !== false;
  const classMap = s.classMap && typeof s.classMap === 'object' ? s.classMap : {};
  const customClasses = Array.isArray(s.customClasses) ? s.customClasses.filter((c) => typeof c === 'string') : [];
  const theme = ['light', 'dark'].includes(s.theme) ? s.theme : 'system';
  if ('apiKey' in s || 'symbols' in s || 'quota' in s) await put('settings', { id: 'main', benchmarks, transfers, savingsPaidIn, classMap, customClasses, theme });
  return { id: 'main', benchmarks, transfers, savingsPaidIn, classMap, customClasses, theme };
}
export const saveSettings = (s) => put('settings', { ...s, id: 'main' });
export async function deleteAll() { for (const n of ['transactions', 'quotes', 'settings', 'history']) await clearStore(n); }
