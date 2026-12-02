#!/usr/bin/env python3
"""Lädt einmalig Tagesschlusskurse (EUR) für alle Werte deiner Scalable-Export-CSV und schreibt eine
Kurs-CSV im Format der Depot-App (isin,date,price,currency). Läuft auf dem Handy (Termux) oder am Rechner,
nur Python-Standardbibliothek, keine Anmeldung. Quelle: Yahoo Finance (inoffiziell, Nutzung auf eigene Verantwortung).

Aufruf:  python kurse_laden.py [--export DATEI] [--ausgabe DATEI] [--jahre 5] [--adjustiert] [--neu]
"""
import argparse, csv, datetime as dt, glob, http.cookiejar, json, os, sys, time, urllib.error, urllib.parse, urllib.request

UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36"
# Benchmarks der App (EUR, thesaurierend). Der FTSE-All-World-ETF ist zugleich eine eigene Position.
BENCHMARKS = {"IE00BK5BQT80": "FTSE All-World (Vanguard)", "IE00B5BMR087": "S&P 500 (iShares)", "DE0005933931": "DAX (iShares)"}
# Börsenplätze in EUR, in dieser Reihenfolge bevorzugt (Xetra, Frankfurt, Amsterdam, Paris, ...)
PREFERRED = [".DE", ".F", ".AS", ".PA", ".MI", ".SG", ".BE", ".DU", ".MU", ".HM", ".HA", ".VI", ".MC", ".BR", ".LS"]
BUY_TYPES, SELL_TYPES = {"buy", "savings plan"}, {"sell"}


def de_num(s):
    s = (s or "").strip()
    return float(s.replace(".", "").replace(",", ".")) if s else None


def read_export(path):
    """ISIN -> {name, first, last, net, last_sell}; nur ausgeführte Käufe/Verkäufe zählen für den Bestand."""
    with open(path, newline="", encoding="utf-8-sig") as f:
        head = f.readline()
        f.seek(0)
        delim = ";" if head.count(";") > head.count(",") else ","
        out = {}
        for r in csv.DictReader(f, delimiter=delim):
            isin = (r.get("isin") or "").strip()
            if not isin or (r.get("status") or "Executed").strip() != "Executed":
                continue
            a = out.setdefault(isin, {"name": r.get("description", ""), "first": r["date"], "last": r["date"], "net": 0.0, "last_sell": None})
            a["first"], a["last"] = min(a["first"], r["date"]), max(a["last"], r["date"])
            t, shares = (r.get("type") or "").strip().lower(), de_num(r.get("shares"))
            if shares is None:
                continue
            if t in BUY_TYPES:
                a["net"] += shares
            elif t in SELL_TYPES:
                a["net"] -= shares
                a["last_sell"] = max(a["last_sell"] or r["date"], r["date"])
    return out


def windows(positions, today, years):
    """Zeitfenster je ISIN: Benchmarks volle Jahre bis heute; Positionen ab erstem Kauf, bis heute wenn noch gehalten."""
    five = today - dt.timedelta(days=int(years * 365.25))
    jobs = {}
    for isin, a in positions.items():
        first = dt.date.fromisoformat(a["first"]) - dt.timedelta(days=7)
        held = a["net"] > 1e-6
        end = today if held else min(today, dt.date.fromisoformat(a["last_sell"] or a["last"]) + dt.timedelta(days=7))
        if end < five:
            continue  # lag komplett vor dem Zeitraum
        jobs[isin] = (max(first, five), end, a["name"])
    for isin, label in BENCHMARKS.items():
        s, e, n = jobs.get(isin, (five, today, label))
        jobs[isin] = (min(s, five), today, n if isin in jobs else label)
    return jobs


# Adressen als Konstanten, damit der Test sie auf einen lokalen Nachbau umbiegen kann.
COOKIE_URL = "https://fc.yahoo.com"
CRUMB_URL = "https://query1.finance.yahoo.com/v1/test/getcrumb"
SEARCH_URL = "https://query2.finance.yahoo.com/v1/finance/search"
CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/"
WAITS = (8, 20, 45)      # Wartezeiten (Sekunden) nach HTTP 429, bevor erneut versucht wird
MAX_429_IN_FOLGE = len(WAITS) + 1  # danach brechen wir ab, um Yahoo nicht weiter zu belasten


class RateLimited(Exception):
    """Yahoo antwortet dauerhaft mit 429 (zu viele Anfragen)."""


_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
_state = {"crumb": None, "tried": False, "streak": 0}


def _open(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json,text/plain,*/*", "Accept-Language": "en-US,en;q=0.9"})
    return _opener.open(req, timeout=timeout)


def crumb():
    """Yahoo verlangt ein Cookie plus 'Crumb'-Schlüssel (wie im Browser). Einmal holen, dann an jede Anfrage hängen."""
    if not _state["tried"]:
        _state["tried"] = True
        try:
            try:
                _open(COOKIE_URL).read()          # antwortet mit 404, setzt aber das Cookie
            except urllib.error.HTTPError:
                pass
            c = _open(CRUMB_URL).read().decode("utf-8", "replace").strip()
            _state["crumb"] = c if c and "<" not in c and len(c) < 64 else None
        except Exception:
            _state["crumb"] = None                # ohne Crumb trotzdem versuchen
    return _state["crumb"]


def get_json(url, retries=len(WAITS) + 1):
    c = crumb()
    if c:
        url += ("&" if "?" in url else "?") + "crumb=" + urllib.parse.quote(c)
    for i in range(retries):
        try:
            with _open(url) as r:
                _state["streak"] = 0
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (404, 400):
                return None
            if e.code == 429:
                _state["streak"] += 1
                if _state["streak"] >= MAX_429_IN_FOLGE:
                    raise RateLimited()
            elif e.code not in (500, 502, 503, 504) or i == retries - 1:
                raise
            if i == retries - 1:
                raise
        except (urllib.error.URLError, TimeoutError):
            if i == retries - 1:
                raise
        time.sleep(WAITS[min(i, len(WAITS) - 1)])


def rank(symbol):
    for i, suf in enumerate(PREFERRED):
        if symbol.upper().endswith(suf):
            return i
    return 99


def search(isin, fetch=get_json):
    d = fetch(SEARCH_URL + "?" + urllib.parse.urlencode({"q": isin, "quotesCount": 12, "newsCount": 0}))
    syms = [q["symbol"] for q in (d or {}).get("quotes", []) if q.get("symbol")]
    return sorted(dict.fromkeys(syms), key=rank)


def fetch_chart(symbol, start, fetch=get_json):
    """Tageskurse von start bis heute (immer bis heute, damit spätere Splits erfasst sind)."""
    p1 = int(dt.datetime.combine(start - dt.timedelta(days=5), dt.time(), dt.timezone.utc).timestamp())
    p2 = int(time.time()) + 86400
    d = fetch(CHART_URL + urllib.parse.quote(symbol) + "?" + urllib.parse.urlencode({"period1": p1, "period2": p2, "interval": "1d", "events": "div,splits"}))
    res = ((d or {}).get("chart") or {}).get("result")
    if not res:
        return None
    r = res[0]
    meta, ts = r.get("meta", {}), r.get("timestamp") or []
    closes = ((r.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    off = meta.get("gmtoffset", 0)
    pts = {}
    for t, c in zip(ts, closes):
        if c is not None and c > 0:
            pts[dt.datetime.fromtimestamp(t + off, dt.timezone.utc).date().isoformat()] = c
    splits = []
    for s in ((r.get("events") or {}).get("splits") or {}).values():
        if s.get("denominator"):
            splits.append((dt.datetime.fromtimestamp(s["date"] + off, dt.timezone.utc).date().isoformat(), s["numerator"] / s["denominator"]))
    return {"currency": meta.get("currency"), "points": sorted(pts.items()), "splits": sorted(splits)}


def unadjust(points, splits):
    """Yahoo liefert splitbereinigte Kurse. Gebucht sind die damaligen Stückzahlen, daher Rohkurs = bereinigt × spätere Splitfaktoren."""
    out = []
    for d, p in points:
        f = 1.0
        for sd, ratio in splits:
            if sd > d:
                f *= ratio
        out.append((d, p * f))
    return out


def best_series(isin, start, end, raw=True, fetch=get_json):
    """Wählt das beste EUR-Symbol (bevorzugte Börse, gute Abdeckung). Rückgabe (symbol, punkte, hinweis) oder (None, [], grund)."""
    cands = search(isin, fetch)[:8]
    time.sleep(1.0)
    if not cands:
        return None, [], "kein Symbol gefunden"
    expected = max((end - start).days * 5 / 7, 1)
    best = None
    for sym in cands:
        time.sleep(1.0)
        ch = fetch_chart(sym, start, fetch)
        if not ch or ch["currency"] != "EUR":
            continue
        pts = unadjust(ch["points"], ch["splits"]) if raw else ch["points"]
        pts = [(d, p) for d, p in pts if start.isoformat() <= d <= end.isoformat()]
        if best is None or len(pts) > len(best[1]):
            best = (sym, pts)
        if len(pts) >= 0.6 * expected:
            break
    if best is None:
        return None, [], f"keine EUR-Notierung gefunden (probiert: {', '.join(cands[:4])})"
    note = "" if len(best[1]) >= 0.6 * expected else f"lückenhaft ({len(best[1])} von ca. {int(expected)} Tagen)"
    return best[0], best[1], note


def fmt_price(p):
    return f"{p:.4f}".replace(".", ",")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--export", help="Scalable-Export-CSV (Standard: neueste *Transactions*.csv in Downloads)")
    ap.add_argument("--ausgabe", help="Ziel der Kurs-CSV (Standard: kurse.csv neben der Export-Datei)")
    ap.add_argument("--jahre", type=float, default=5, help="Zeitraum in Jahren (Standard 5)")
    ap.add_argument("--adjustiert", action="store_true", help="splitbereinigte Kurse behalten (Standard: Rohkurse passend zu den gebuchten Stückzahlen)")
    ap.add_argument("--neu", action="store_true", help="Zwischenspeicher ignorieren")
    a = ap.parse_args(argv)
    path = a.export
    if not path:
        home = os.path.expanduser("~")
        found = [f for d in (f"{home}/storage/downloads", f"{home}/storage/shared/Download", ".") for f in glob.glob(os.path.join(d, "*Transactions*.csv"))]
        if not found:
            sys.exit("Keine Export-CSV gefunden. Aufruf: python kurse_laden.py --export PFAD/zur/Datei.csv\n(In Termux vorher einmal 'termux-setup-storage' ausführen.)")
        path = max(found, key=os.path.getmtime)
    out_path = a.ausgabe or os.path.join(os.path.dirname(os.path.abspath(path)), "kurse.csv")
    cache = os.path.expanduser("~/.cache/depot_kurse")
    os.makedirs(cache, exist_ok=True)
    jobs = windows(read_export(path), dt.date.today(), a.jahre)
    print(f"Export: {path}\n{len(jobs)} Werte (inkl. Benchmarks), Zeitraum {a.jahre:g} Jahre. Quelle: Yahoo Finance.\n")
    rows, problems, aborted = [], [], False
    for n, (isin, (start, end, name)) in enumerate(sorted(jobs.items(), key=lambda x: x[1][2].lower()), 1):
        cf = os.path.join(cache, f"{isin}_{start}_{end}_{'adj' if a.adjustiert else 'raw'}.json")
        try:
            if os.path.exists(cf) and not a.neu:
                sym, pts, note = json.load(open(cf))
            else:
                sym, pts, note = best_series(isin, start, end, raw=not a.adjustiert)
                if sym:
                    json.dump([sym, pts, note], open(cf, "w"))
        except RateLimited:
            print("\nYahoo blockiert die Anfragen (HTTP 429). Bisherige Ergebnisse sind gespeichert.\n"
                  "Warte 15–30 Minuten oder wechsle zwischen WLAN und Mobilfunk und starte denselben Befehl erneut,\n"
                  "bereits geladene Werte werden nicht neu abgerufen.")
            aborted = True
            break
        except Exception as e:  # Netzwerk o. Ä.: weiter mit dem nächsten Wert
            sym, pts, note = None, [], f"Fehler: {e}"
        status = f"{sym}, {len(pts)} Kurse" + (f" – {note}" if note else "") if sym else f"ÜBERSPRUNGEN – {note}"
        print(f"[{n}/{len(jobs)}] {name[:42]:<42} {isin}  {status}", flush=True)
        if not sym or note:
            problems.append((name, isin, status))
        rows += [(isin, d, p) for d, p in pts]
    rows.sort()
    with open(out_path, "w", encoding="utf-8", newline="") as f:
        f.write("isin,date,price,currency\r\n")
        for isin, d, p in rows:
            f.write(f'{isin},{d},"{fmt_price(p)}",EUR\r\n')
    print(f"\n{'Abgebrochen' if aborted else 'Fertig'}: {len(rows)} Kurse in {out_path}")
    if problems:
        print("\nBitte prüfen:")
        for name, isin, st in problems:
            print(f" - {name} ({isin}): {st}")
        print("Für fehlende Werte rechnet die App weiter mit den Handelskursen deiner Buchungen.")


if __name__ == "__main__":
    main()
