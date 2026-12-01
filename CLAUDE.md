# Depot – Projektregeln

Mobile-first PWA zur Auswertung eines Wertpapierdepots aus einem Scalable-Capital-CSV-Export.

## Verbindliche Regeln

1. **Alles lokal im Browser.** CSV-Import und Auswertung laufen vollständig clientseitig.
2. **Keine Server-Kommunikation.** Kein `fetch`/XHR/WebSocket/Beacon zu fremden oder eigenen Backends, keine Analytics, keine CDN-Skripte oder Web-Fonts zur Laufzeit. Alle Abhängigkeiten werden mitgeliefert (gebündelt oder im Repo). Nur der Service Worker lädt die eigenen statischen Dateien (Offline-Cache).
   - **Einzige, vom Nutzer beschlossene Ausnahme: opt-in Kursabruf** (`js/quotes.js`). Nur auf Knopfdruck nach Bestätigungsdialog, nur an den dort festgelegten Host, gesendet werden ausschließlich Kurs-Symbole/ISINs und der eigene API-Schlüssel – nie Mengen, Beträge oder Buchungen. Die CSP in `index.html` (`connect-src`) erlaubt nur diesen Host; jeder weitere Host braucht eine ausdrückliche Entscheidung des Nutzers. Ohne Klick findet nie Netzwerkverkehr statt. Alternative ohne Netz: Kurse manuell eintragen.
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
- Tests: `node --test tests/depot.test.mjs`.
- Veröffentlichung: `.github/workflows/pages.yml` stellt nur die statischen App-Dateien auf GitHub Pages (Push auf `main`). Neue App-Dateien/-Ordner dort im `cp`-Schritt ergänzen. Der Host liefert nur Code aus, nie Depotdaten.
- Neue Dateien in `sw.js` (`FILES`) eintragen und `CACHE` hochzählen, sonst bleibt die alte Version im Offline-Cache.
- Keine Inline-Styles/-Skripte: die CSP erlaubt nur eigene Dateien.

## Arbeitsweise

- Vor dem Bauen neuer Auswertungen mit dem Nutzer klären, was gebraucht wird.
- Berechnungslogik (Parser, Auswertungen) als reine Funktionen getrennt von der UI halten und mit Tests gegen `beispieldaten/beispiel_export.csv` absichern.
- Kommentare, UI-Texte und Fehlermeldungen auf Deutsch.
