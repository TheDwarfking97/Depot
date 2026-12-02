// Früh geladen (blockierend), damit der gewählte Modus ohne Aufblitzen gilt. Gespeichert wird nur die Darstellung
// (hell/dunkel), keine Depotdaten; die Quelle der Wahrheit bleibt die Einstellung in IndexedDB.
try { const t = localStorage.getItem('depot-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch { /* ohne Speicher gilt „System“ */ }
