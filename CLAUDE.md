# Depot – Projektregeln

Mobile-first PWA zur Auswertung eines Wertpapierdepots aus einem Scalable-Capital-CSV-Export.

## Verbindliche Regeln

1. **Alles lokal im Browser.** CSV-Import und Auswertung laufen vollständig clientseitig.
2. **Keine Server-Kommunikation.** Kein `fetch`/XHR/WebSocket/Beacon zu fremden oder eigenen Backends, keine Analytics, keine CDN-Skripte oder Web-Fonts zur Laufzeit. Alle Abhängigkeiten werden mitgeliefert (gebündelt oder im Repo). Nur der Service Worker lädt die eigenen statischen Dateien (Offline-Cache).
   - **Keine Ausnahme.** Der frühere Kursabruf per API (Twelve Data) wurde auf Wunsch des Nutzers entfernt (keine Anmeldung bei Drittanbietern gewünscht). Die CSP in `index.html` erlaubt `connect-src 'self'`. Kurse kommen nur durch den Nutzer: Einfügen oder Kurs-CSV. Eine neue Netzwerkquelle nur nach ausdrücklicher Entscheidung des Nutzers.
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
- `type`-Werte (Groß-/Kleinschreibung egal): `Buy`, `Sell`, `Savings plan`, `Distribution`, `Dividend`, `Deposit`, `Withdrawal`, `Fee`, `Tax`, `Interest`, `Cash Transfer In` (= Einzahlung), `Cash Transfer Out` (= Auszahlung), `Security transfer` (Depotübertrag: positive Stückzahl = Einlieferung, negative = Auslieferung; Betrag darf fehlen). Depotüberträge werden **standardmäßig ignoriert**, weil die ursprünglichen Käufe meist schon in der Historie stehen und der Bestand sonst doppelt zählt; Schalter „Mitrechnen“ unter Import → Depotüberträge (dann Einstand aus Zeilenkurs, Zahlungsstrom neutral in der Rendite). Aus dem echten Export kommen außerdem `Taxes` (= `tax`; positiver Betrag = Erstattung, negativer = gezahlt) und `Corporate action` (Kapitalmaßnahme, z. B. Abspaltung/Split: ändert den Bestand ohne Zahlung, Einstand 0 €, wird **immer** mitgerechnet, auch wenn Depotüberträge ignoriert werden; Kennzeichen `corp`). `Security transfer` kommt dort als Paar (Auslieferung und Einlieferung gleicher Stückzahl) und hebt sich auf. Scalable bucht **alle** Auszahlungen als `Distribution`, auch Aktiendividenden; `Dividend` gibt es im Export nicht. Darum: Auszahlung einer Position der Klasse ETF = Ausschüttung, sonst Dividende (`fundIsins` in `js/weights.js`, manuelle Klassenzuordnung gewinnt). Testdaten sind immer erfunden, nie Zeilen aus dem echten Export. Unbekannte Werte melden (gruppiert je Wert), nicht ignorieren. Neue Typen aus echten Exporten hier und in `KNOWN_TYPES` ergänzen.
- Leere Felder sind normal (z. B. `isin`, `shares`, `price`, `tax` bei Cash-Buchungen).

## Werkzeuge außerhalb der App

- `tools/kurse_laden.py` (Python, nur Standardbibliothek) lädt **einmalig** Tagesschlusskurse (EUR) für alle Werte der Export-CSV plus Benchmarks von Yahoo Finance und schreibt eine Kurs-CSV (`isin,date,price,currency`) für den App-Import. Es läuft vom Nutzer **selbst** auf dem Handy (Termux) oder Rechner, nicht in der App und nicht in Claudes Sitzung; die App selbst bleibt ohne Netzwerkzugriff. Es wird mit den App-Dateien auf Pages veröffentlicht (`/tools/kurse_laden.py`). Kurse werden zu Rohkursen zurückgerechnet (Splits), weil gebuchte Stückzahlen die damaligen sind. Tests: `python3 -m unittest tests/test_kurse_laden.py`.

## Fehlermeldungen beim Import

- Fehlende Pflichtspalten mit Namen auflisten („Es fehlen die Spalten: isin, amount“).
- Fehlerhafte Zeilen mit Zeilennummer, Spalte und Wert nennen („Zeile 7, Spalte ‚shares‘: ‚5,921,364‘ ist keine gültige Zahl“).
- Kein Import in IndexedDB, solange Pflichtspalten fehlen; bei Einzelzeilenfehlern dem Nutzer die Wahl lassen (abbrechen oder fehlerfreie Zeilen übernehmen).
- Ein neuer Scalable-Import **ersetzt** den bisherigen Buchungsdatensatz komplett (Entscheidung des Nutzers), in einer Transaktion. Kurse, Klassenzuordnungen und Einstellungen bleiben. Vorher zeigt die App, wie viele Buchungen ersetzt werden; bei Fehlern in der Datei (Pflichtspalten, leer) bleibt der alte Datensatz unangetastet. Die Schlüssel der Zeilen (`key`) bleiben nötig, damit gleiche Zeilen innerhalb einer Datei nicht kollidieren.

## Entwicklung

- Kein Build-Schritt: statische Dateien, ES-Module, kein Framework. Lokal starten z. B. mit `python3 -m http.server` im Repo-Root (Service Worker/IndexedDB brauchen `http://localhost` oder HTTPS, nicht `file://`).
- Tests: `node --test tests/depot.test.mjs tests/series.test.mjs tests/features.test.mjs` und `python3 -m unittest tests/test_kurse_laden.py`.
- Veröffentlichung: `.github/workflows/pages.yml` stellt nur die statischen App-Dateien auf GitHub Pages (Push auf `main`). Neue App-Dateien/-Ordner dort im `cp`-Schritt ergänzen. Der Host liefert nur Code aus, nie Depotdaten.
- Service Worker (`sw.js`) arbeitet „Netzwerk zuerst“ (nur eigene Dateien), der Cache dient nur offline. Neue Dateien trotzdem in `FILES` eintragen, sonst fehlen sie offline. Bei jeder Änderung `CACHE` hochzählen.
- Keine Inline-Styles/-Skripte: die CSP erlaubt nur eigene Dateien.

## Kurse und Auswertungen

- **Eingezahlt** = Einzahlungen (`Deposit`, `Cash Transfer In`) − Auszahlungen (`Withdrawal`, `Cash Transfer Out`). **Sparplan-Käufe zählen nicht als Einzahlung** (am echten Export bestätigt: Scalable bezahlt sie aus dem Barbestand, der aus den Einzahlungen kommt; der frühere Schalter „Sparplan als Einzahlung“ ist entfernt, weil er den Wert verdoppelt hat). **Investiert** = alle Käufe − alle Verkäufe (inkl. Gebühren). `Cash Transfer In/Out` entstehen bei Buchungen zum hinterlegten Tagesgeldkonto und bleiben bewusst als Einzahlung/Auszahlung drin (Entscheidung des Nutzers): Hin- und Herbuchungen heben sich in der Netto-Summe auf, nur einzelne Monatswerte können dadurch schwanken.
- **Barbestand laut Buchungen** (`cashBalance` in `js/reports.js`, Tab Investiert) = Summe aller Geldbewegungen: Käufe/Verkäufe als Betrag − Gebühr − Steuer (Spalte `tax` bei Käufen/Verkäufen ist eine zusätzliche Abbuchung, z. B. Finanztransaktionssteuer oder Steuer auf den Verkauf), Ein-/Auszahlungen als Betrag − Gebühr (auch Einzahlungen haben eine Gebührenspalte), Auszahlungen aus Wertpapieren und Zinsen als Betrag (netto, die `tax`-Spalte dort ist nur Information), Depotgebühren und `Taxes` als Betrag; Depotüberträge und Kapitalmaßnahmen bewegen kein Geld. Am echten Export verifiziert: 157,00 € gegen 156,97 € Kontostand (3 Cent Rundung). Der Wert dient als Plausibilitätsprüfung: Weicht er vom Kontostand ab, fehlt eine Buchung im Export oder eine Zeile wurde nicht übernommen.

- **Kurse (lokal):** Schlusskurse je ISIN liegen als Historie in IndexedDB (`history`, Punkte `[Datum, Kurs]`). Eintrag über „Import“: Einfügen (`ISIN Kurs [Datum]`, Standarddatum = gestern) oder Kurs-CSV (`isin,price` + optional `date`, `currency`; mehrere Tage erlaubt). Nur EUR, kein Datum in der Zukunft. Es gibt keine 1-Tages-Ansicht; angezeigt wird der Schlusskurs vom Vortag.
- **Rendite = zeitgewichtet (TWR):** Käufe/Verkäufe sind neutrale Zahlungsströme, Ausschüttungen/Dividenden zählen als Ertrag. Persönliche Rendite = XIRR. Volatilität = annualisierte Streuung der Tagesrenditen (mind. 20 Werte). Rückgang = Max. Drawdown.
- **Benchmarks** (FTSE All-World, S&P 500, DAX) sind EUR-notierte, thesaurierende ETFs, per ISIN in „Import“ einstellbar (Standard: `IE00BK5BQT80`, `IE00B5BMR087`, `DE0005933931`, vor Gebrauch prüfen). Ihre Kurse trägt der Nutzer wie alle anderen ein.
- **Keine Rendite aus Schätzungen (Entscheidung des Nutzers):** Rendite, Volatilität, Beta, Verlauf, Benchmark-Vergleich und Beitrag zum Gewinn nutzen ausschließlich echte Kurse aus der Kurshistorie. Handelskurse aus den Buchungen werden **nicht** als Ersatz verwendet. Ein Tag zählt nur, wenn für alle an diesem Tag gehaltenen Positionen ein echter Kurs (am Tag oder davor) vorliegt. Gültig ist der lückenlose Abschnitt bis heute (`coverage` in `buildSeries`); weniger als zwei gültige Tage = keine Zeitreihe. Die App sagt dann, ab wann Daten vorliegen und für welche Werte Kurse fehlen (`coverageNote`). Ohne Kurse bleiben exakte Größen aus den Buchungen (Einstand, realisierte Gewinne, Auszahlungen, Eingezahlt, Gewichtung nach Einstand).
- Dividende und Ausschüttung werden getrennt geführt (Einordnung nach Klasse, siehe CSV-Format).

## Darstellung (UI)

- Sechs Tabs in dieser Reihenfolge: **Portfolio (Startseite, Performance-Übersicht)**, **Kennzahlen (zweite Seite)**, Gewichtung, Erträge, Investiert, Import. In der schmalen Leiste heißen sie „KPIs“ und „Gewichte“ (sonst werden sie auf 360 px abgeschnitten), die Seitentitel bleiben ausgeschrieben. Nach Import und Wiederherstellung landet man auf Portfolio. **Farbwelt (Vorlage: dunkles Dribbble-Dashboard):** Dark Mode bleibt, mit Marine-/Violett-Hintergrund, Verlaufs-Akzent Violett→Pink für Knöpfe, aktive Chips und aktiven Tab, farbigen Kacheln (linke Farbleiste je Kachel, rein dekorativ), Hero-Karten mit Verlauf, Verlaufsfläche und leichtem Glow bei Linien. Die Datenfarben der Diagramme bleiben die validierte Palette (auf dem neuen Hintergrund `#14142a` erneut geprüft). Modernes Design mit Farb-Token in `styles.css`; Dark Mode folgt dem System oder dem Schalter „Darstellung“ im Import (Einstellung `theme`). Nur die Wahl hell/dunkel wird zusätzlich in `localStorage` (`depot-theme`, gelesen von `js/theme.js`) gespiegelt, damit nichts aufblitzt – keine Depotdaten.
- **Diagramme** (`js/charts.js`, reines SVG): Kategorienfarben fest nach Slot (Portfolio 1 blau, FTSE 2 orange, S&P 3 aqua, DAX 4 gelb; Klassen Slot 1–6), Hell/Dunkel getrennt gestuft und mit dem Validator der Skill-Palette geprüft. Linie 2 px, Marker r=4 mit Ring, solide Haarlinien, Balken ≤ 24 px mit runder Kappe, Vorjahr grau. Werte per Berührung/Hover/Pfeiltasten in der Anzeige über dem Diagramm („Readout“ mit Linien-Schlüsseln). Kein Kreis-/Donut-Diagramm: Teile eines Ganzen als segmentierter Balken (Klassen) und gerankte Balken (Positionen). Text trägt nie die Serienfarbe. Neue Diagramme gegen die Regeln der Skill `dataviz` prüfen.
- **Gewichtung:** Basis Marktwert, wenn alle offenen Positionen einen Kurs haben, sonst Einstandswert (nie gemischt). Assetklassen werden grob aus dem Namen geschätzt (`guessClass`: Aktie, ETF, Derivat), pro Position änderbar, eigene Klassen möglich (Einstellungen `classMap`, `customClasses`); die ersten sechs Klassen haben eigene Farben, weitere sind grau. Cash ist nicht enthalten.

## Weitere Funktionen

- **Positionsdetail** (Tippen auf eine Position in Portfolio, Gewichtung, Dividenden, Sparplan): Wert, Ø Kaufkurs, Einstand, Realisiert, Auszahlungen, Yield on Cost, Verlauf, Buchungen. **Buchungsliste** (Import → Buchungen ansehen) mit Suche, Typ- und Jahresfilter.
- **Sicherung/Wiederherstellung** (`js/backup.js`, Import-Tab): JSON-Datei mit Buchungen, Kursen und Einstellungen (ohne Altlasten wie API-Schlüssel), Version 1. Wiederherstellen ersetzt alles in einer Transaktion und prüft die Datei vorher mit verständlichen Fehlern. Grund: Daten liegen nur im Browser.
- **Dividenden/Steuer** (`js/reports.js`, Tab Erträge): `amount` einer Auszahlung ist **netto**, `tax` die einbehaltene Steuer (positiv; negativ = Rückbuchung), Brutto = `amount + tax` (am echten Export verifiziert: Steuer/Betrag ≈ 17,7 % bei US-Werten = 15 % Quellensteuer auf brutto). Yield on Cost, Wachstum, Steuerquote, Kalender (Schätzung nach den gleichen Monaten des Vorjahres) und „Steuerjahr (grobe Übersicht)“ mit Sparer-Pauschbetrag 1.000/2.000 €: **keine Steuerberechnung**, ohne Teilfreistellung, Verlustverrechnung, Vorabpauschale. Realisierte Gewinne nach Durchschnittskosten (`realizedYears`).
- **Kennzahlen:** Abstand zum Hoch, bester/schlechtester Monat, Beta und Korrelation zum FTSE (ab 20 Tagen, braucht FTSE-Kurse), Top 3/Top 5/effektive Positionen, Zielvermögen-Rechner (Rechenbeispiel, keine Prognose; Einstellung `goal`). **Portfolio:** Beitrag der Positionen zum Gewinn (Top 5/Flop 5). **Investiert:** Sparplan je Position (Durchschnittskurs, ausgefallene Monate). **Gewichtung:** zusätzlich Region und Branche (nur manuell zuordenbar, Vorschläge zum Anlegen).
- Gebühren im echten Export stehen **getrennt** vom Betrag (Spalte `fee` positiv); Einstand = −Betrag + Gebühr, Erlös = Betrag − Gebühr.

## Erträge, Prognose, Gewichtung, Kachel-Grafik (Stand letzte Änderung)

- **Erträge → Monatsvergleich** (`monthlySeries` in `js/reports.js`): bis zu 4 Jahre wählbar (Jahres-Chips, Standard: laufendes und Vorjahr; Farbslot folgt dem Jahr), Umschalter Balken / Kumuliert (`cumLines`). Die Anzeige über dem Diagramm zeigt standardmäßig immer die **Summe je Jahr**; Berührung eines Monats zeigt zusätzlich die Monatswerte. Monate nach heute sind leer (nicht 0).
- **Erträge → Laufendes Jahr:** zusätzlich Karte „Realisiert YTD“ (`realizedSummary`, Gewinne/Verluste nach Durchschnittskosten aus `realizedLog` je Verkauf; Vorjahr bis heute und gesamt).
- **Dividendenprognose** (`payoutCalendar`): 12 Monate. Je Monat Summe der Auszahlung **je Aktie** des gleichen Kalendermonats vor 1 Jahr (sonst vor 2 Jahren) × aktuelle Stückzahl; Monatszahler (Auszahlung in mind. 5 der letzten 6 vollen Monate) ohne Vorjahresbuchung für den Zielmonat: Durchschnitt je Stück dieser Monate. Schätzung, keine Zusage.
- **Bestätigt vs. geschätzt (Wunsch des Nutzers):** Die Prognose (`payoutCalendar`, 12 Monate plus laufender Monat) trennt je Monat `confirmed` und `estimated` (Balken, Betrag, Anteil in %). **Bestätigt** = im laufenden Monat schon gebucht oder vom Unternehmen angekündigt; angekündigte Dividenden ersetzen für diesen Wert und Monat die Schätzung. Angekündigt wird vom Nutzer eingetragen (Import → „Angekündigte Dividenden“, je Zeile `ISIN Betrag-je-Stück Zahltag`, **brutto** EUR (umgerechnet mit der bisherigen Netto-Quote des Werts aus den Buchungen, sonst Portfolio-Quote, sonst 1), Zahltag in der Zukunft, nur gehaltene ISINs; `js/announced.js`), gespeichert in den Einstellungen (`announced`, Teil der Sicherung). Die Termine/Beträge kommen aus dem Wochenbriefing (geplante Aufgabe, nicht aus der App). Vergangene Ankündigungen fallen weg (stehen dann in den Buchungen).
- **Gewichtung Region/Branche:** Zuordnung nur für Aktien (`regionOf` schlägt Region vor); ETFs brauchen keine Zuordnung (Gruppe „ETFs (keine Zuordnung nötig)“).
- **Investiert → „Monate im Jahresvergleich“:** kompakte Kachel-Grafik ohne Werte (`heatMap`, passt ohne Scrollen auf 360 px); Farbskala (Wunsch des Nutzers) **weiß = keine Investition, rot (wenig) bis grün (viel)**, Stufen 1–5 nach Rang der Monatswerte (`investMatrix`), feste Farben `--h0..--h5` in Hell und Dunkel; Tippen öffnet die Unteransicht (`state.sub === 'matrix'`) mit Werten und Kennzahl-Umschalter.
- `index.html` setzt `color-scheme: light dark`, damit Browser kein erzwungenes Dunkel darüberlegen.

## News / Wochenbriefing (nicht in der App)

- Es gibt **keinen News-Tab** in der App (Entscheidung des Nutzers; ein kurz vorhandener wurde wieder entfernt, DB-Version 4 löscht den alten Speicher `briefings`). Das Wochenbriefing (Rückblick je Wert, Termine nächste Woche, marktbewegende Entscheidungen, Marktüberblick) läuft stattdessen als **geplante Aufgabe** in einer Claude-Sitzung (samstags morgens) und wird dort gelesen. Für die Recherche gehen die Namen der Positionen (keine Beträge) in die Suche; die Liste steht im Text der geplanten Aufgabe, nicht im Repo (echte Daten nie ins Repo). Die App bleibt ohne Netzwerkzugriff.

## Roadmap (noch nicht umgesetzt)

- **`tools/kurse_laden.py` komprimiert übertragen** (Header `Accept-Encoding: gzip`, Antwort mit `gzip` entpacken): senkt das Datenvolumen vermutlich von ca. 8–15 MB auf 2–3 MB. Vom Nutzer für später vorgemerkt, noch nicht umsetzen, solange er es nicht freigibt.
- **Wochen-Workflow für Kurse** (Ziel des Nutzers: einmal pro Woche, samstags; Details noch offen): Skript `tools/kurse_laden.py` in Termux ausführen (Ideen: Update-Modus, der nur neue Tage lädt; Termux:Widget-Knopf, benötigt Termux aus F-Droid), danach `kurse.csv` wie bisher über **Import → Kurs-CSV wählen** in die App laden. Ein eigener Upload-Button ist **nicht** nötig (Entscheidung des Nutzers: der Import-Tab genügt). Offen, noch nicht beschlossen: Hinweis „Schlusskurse sind X Tage alt“ ab 8 Tagen. Nichts davon umsetzen, solange der Nutzer es nicht freigibt.
- Sonst keine offenen Punkte. Der frühere Plan „Auto-Update beim App-Start“ entfällt, weil der API-Abruf entfernt wurde. Ideen für später: Export der Kurshistorie als CSV (Sicherung), Erinnerung „Kurse von gestern eintragen“.

## Arbeitsweise

- Vor dem Bauen neuer Auswertungen mit dem Nutzer klären, was gebraucht wird.
- Berechnungslogik (Parser, Auswertungen) als reine Funktionen getrennt von der UI halten und mit Tests gegen `beispieldaten/beispiel_export.csv` absichern.
- Kommentare, UI-Texte und Fehlermeldungen auf Deutsch.
