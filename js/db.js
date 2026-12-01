// IndexedDB: einziger Speicherort für Depotdaten. Nichts verlässt den Browser.
import { DEFAULT_BENCHMARKS } from './history.js';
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
export async function addTransactions(rows) {
  const db = await open();
  const existing = new Set(await wrap(db.transaction('transactions').objectStore('transactions').getAllKeys()));
  const fresh = rows.filter((r) => !existing.has(r.key));
  await new Promise((res, rej) => {
    const tx = db.transaction('transactions', 'readwrite');
    fresh.forEach((r) => tx.objectStore('transactions').put(r));
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
  return { added: fresh.length, duplicates: rows.length - fresh.length };
}
export async function getSettings() {
  const d = { id: 'main', apiKey: '', symbols: {}, benchmarks: { ...DEFAULT_BENCHMARKS }, dailyLimit: 8, quota: { day: null, used: 0 } };
  const s = (await wrap((await store('settings')).get('main'))) ?? {};
  return { ...d, ...s, benchmarks: { ...d.benchmarks, ...s.benchmarks } };
}
export const saveSettings = (s) => put('settings', { ...s, id: 'main' });
export async function deleteAll() { for (const n of ['transactions', 'quotes', 'settings', 'history']) await clearStore(n); }
