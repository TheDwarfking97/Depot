# Depot – Projektregeln

Mobile-first PWA zur Auswertung eines Wertpapierdepots aus einem Scalable-Capital-CSV-Export.

## Verbindliche Regeln

1. **Alles lokal im Browser.** CSV-Import und Auswertung laufen vollständig clientseitig.
2. **Keine Server-Kommunikation.** Kein `fetch`/XHR/WebSocket/Beacon zu fremden oder eigenen Backends, keine Analytics, keine CDN-Skripte oder Web-Fonts zur Laufzeit. Alle Abhängigkeiten werden mitgeliefert (gebündelt oder im Repo). Nur der Service Worker lädt die eigenen statischen Dateien (Offline-Cache).
   - **Einzige, vom Nutzer beschlossene Ausnahme: opt-in Abruf der Kurshistorie** (`js/quotes.js`, Anbieter Twelve Data). Nur auf Knopfdruck nach Bestätigungsdialog, nur an den dort festgelegten Host. Gesendet werden ausschließlich Kurs-Symbole, Börsenplatz, Startdatum und der eigene API-Schlüssel – nie Mengen, Beträge oder Buchungen. Die CSP in `index.html` (`connect-src`) erlaubt nur diesen Host; jeder weitere Host braucht eine ausdrückliche Entscheidung des Nutzers. Ohne Klick findet nie Netzwerkverkehr statt. Alternativen ohne Netz: Kurse manuell eintragen oder per Kurs-CSV importieren.
   - **Tageskontingent:** Der Nutzer hat nur ca. 8 Abrufe pro Tag (einstellbar). Ein Abruf = ein Symbol; Reihen mit gleichem Symbol teilen sich einen Abruf (`planFetch`). Erster Abruf lädt die gesamte Historie, danach nur Neues ab dem letzten Datum. Pro Symbol höchstens einmal täglich aktualisieren; was nicht ins Kontingent passt, folgt am nächsten Tag. Fehlversuche zählen mit.
3. **Daten nur lokal in IndexedDB.** Keine Speicherung in localStorage/Cookies für Depotdaten, kein Export an Dritte. Der Nutzer kann alle Daten in der App löschen.
4. **Mobile-first.** Entwurf für ca. 360 px Breite, Touch-Ziele ≥ 44 px, danach erst größere Viewports. Installierbar (Manifest, Icons) und offlinefähig (Service Worker).
5. **Import prüft die Spalten** und meldet Fehler verständlich auf Deutsch (siehe unten). Nie stillschweigend Zeilen verwerfen oder Werte raten.
6. **Echte Daten nie ins Repo.** Im Repo liegen nur erfundene Beispieldaten (`beispieldaten/`). Echte Exporte gehören nicht in Commits.

## CSV-Format (Scalable-Export, siehe `beispieldaten/beispiel_export.csv`)

- Trennzeichen `,`, Zeilenende CRLF, Textfelder mit `"` gequotet, Kopfzeile vorhanden.
- Spalten (14, Namen englisch, Reihenfolge nicht annehmen – über Kopfzeile zuordnen):
  `date, time, status, reference, description, assetType, type, isin, shares, price, amount, fee, tax, currency`
- Datum `YYYY-MM-DD`, Uhrzeit `H:MM:SS` (Stunde ohne führende Null möglich).
- Zahlen im deutschen Format: Dezimalkomma, Punkt als Tausendertrenner (`"1.715,34"`), daher gequotet.
- Vorzeichen: Käufe/Sparplan/Gebühren negativ, Verkäufe/Einzahlungen/Ausschüttungen positiv.
- `type`-Werte u. a.: `Buy`, `Sell`, `Savings plan`, `Distribution`, `Deposit`, `Fee`. Unbekannte Werte melden, nicht ignorieren.
- Leere Felder sind normal (z. B. `isin`, `shares`, `price`, `tax` bei Cash-Buchungen).

## Fehlermeldungen beim Import

- Fehlende Pflichtspalten mit Namen auflisten („Es fehlen die Spalten: isin, amount“).
- Fehlerhafte Zeilen mit Zeilennummer, Spalte und Wert nennen („Zeile 7, Spalte ‚shares‘: ‚5,921,364‘ ist keine gültige Zahl“).
- Kein Import in IndexedDB, solange Pflichtspalten fehlen; bei Einzelzeilenfehlern dem Nutzer die Wahl lassen (abbrechen oder fehlerfreie Zeilen übernehmen).
- Erneuter Import darf keine Duplikate erzeugen (Zeilen anhand stabiler Merkmale abgleichen).

## Entwicklung

- Kein Build-Schritt: statische Dateien, ES-Module, kein Framework. Lokal starten z. B. mit `python3 -m http.server` im Repo-Root (Service Worker/IndexedDB brauchen `http://localhost` oder HTTPS, nicht `file://`).
- Tests: `node --test tests/depot.test.mjs tests/series.test.mjs`.
- Veröffentlichung: `.github/workflows/pages.yml` stellt nur die statischen App-Dateien auf GitHub Pages (Push auf `main`). Neue App-Dateien/-Ordner dort im `cp`-Schritt ergänzen. Der Host liefert nur Code aus, nie Depotdaten.
- Service Worker (`sw.js`) arbeitet „Netzwerk zuerst“, der Cache dient nur offline. Neue Dateien trotzdem in `FILES` eintragen, sonst fehlen sie offline. Bei jeder Änderung `CACHE` hochzählen.
- Keine Inline-Styles/-Skripte: die CSP erlaubt nur eigene Dateien.

## Auswertungen (Definitionen)

- **Rendite = zeitgewichtet (TWR):** Käufe/Verkäufe sind neutrale Zahlungsströme, Ausschüttungen/Dividenden zählen als Ertrag. Persönliche Rendite = XIRR. Volatilität = annualisierte Streuung der Tagesrenditen (mind. 20 Werte). Rückgang = Max. Drawdown.
- **Benchmarks** (FTSE All-World, S&P 500, DAX) sind EUR-notierte, thesaurierende Xetra-ETFs, damit Währung und Wiederanlage vergleichbar sind. Kurse in anderer Währung als EUR werden beim Abruf abgelehnt.
- Fehlen Kurse, werden Handelskurse aus den Buchungen als grobe Näherung genutzt; Tages-/Wochenwerte brauchen die Kurshistorie.
- Dividende (`Dividend`) und Ausschüttung (`Distribution`) werden getrennt geführt.

## Roadmap (vom Nutzer gewünscht, noch nicht umgesetzt)

- **Auto-Update beim App-Start (beschlossen, noch NICHT bauen):** Beim ersten App-Start eines Tages werden die Kurse automatisch aktualisiert, innerhalb des Tageskontingents und mit denselben Regeln wie der Update-Button (`planFetch`, ein Abruf pro Symbol und Tag). Grund: Eine PWA ohne eigenen Server kann nicht verlässlich im Hintergrund laufen (Periodic Background Sync nur Chrome/Android, nicht garantiert). Beim Bauen klären: Opt-in-Schalter (Standard aus, wegen der Regel „Ohne Klick findet nie Netzwerkverkehr statt“ – diese Regel in Abschnitt 2 dann ausdrücklich anpassen), kein Bestätigungsdialog bei Autostart, Fehler und Kontingent sichtbar anzeigen. Erst bauen, wenn der Nutzer es ausdrücklich freigibt.

## Arbeitsweise

- Vor dem Bauen neuer Auswertungen mit dem Nutzer klären, was gebraucht wird.
- Berechnungslogik (Parser, Auswertungen) als reine Funktionen getrennt von der UI halten und mit Tests gegen `beispieldaten/beispiel_export.csv` absichern.
- Kommentare, UI-Texte und Fehlermeldungen auf Deutsch.
