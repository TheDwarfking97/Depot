import datetime as dt, http.cookiejar, http.server, importlib.util, json, os, tempfile, threading, time, unittest, urllib.request
from unittest import mock

spec = importlib.util.spec_from_file_location("kurse_laden", os.path.join(os.path.dirname(__file__), "..", "tools", "kurse_laden.py"))
K = importlib.util.module_from_spec(spec); spec.loader.exec_module(K)

HEAD = "date;time;status;reference;description;assetType;type;isin;shares;price;amount;fee;tax;currency\r\n"
def export(*lines):
    f = tempfile.NamedTemporaryFile("w", suffix="_Transactions.csv", delete=False, encoding="utf-8", newline="")
    f.write(HEAD + "".join(l + "\r\n" for l in lines)); f.close(); return f.name

class Export(unittest.TestCase):
    def test_bestand_und_zeitraum(self):
        p = export('2024-01-10;12:00:00;Executed;;ETF A;Security;Savings plan;IE00AAAAAAA1;"1,5";"100,00";"-150,00";"0,00";"0,00";EUR',
                   '2024-02-10;12:00:00;Executed;;ETF A;Security;Buy;IE00AAAAAAA1;"2";"100,00";"-200,00";"0,00";"0,00";EUR',
                   '2024-03-10;12:00:00;Executed;;Aktie B;Security;Buy;US00BBBBBBB2;"10";"5,00";"-50,00";"0,00";"0,00";EUR',
                   '2024-04-10;12:00:00;Executed;;Aktie B;Security;Sell;US00BBBBBBB2;"10";"6,00";"60,00";"0,00";"0,00";EUR',
                   '2024-05-10;12:00:00;Cancelled;;Aktie C;Security;Buy;US00CCCCCCC3;"1";"1,00";"-1,00";"0,00";"0,00";EUR',
                   '2024-05-11;1:00:00;Executed;;;Cash;Deposit;;;;"500,00";"0,00";;EUR')
        pos = K.read_export(p); os.unlink(p)
        self.assertEqual(set(pos), {"IE00AAAAAAA1", "US00BBBBBBB2"})  # Abgebrochenes und Cash zählen nicht
        self.assertAlmostEqual(pos["IE00AAAAAAA1"]["net"], 3.5)
        self.assertEqual(pos["US00BBBBBBB2"]["net"], 0); self.assertEqual(pos["US00BBBBBBB2"]["last_sell"], "2024-04-10")

    def test_fenster(self):
        today = dt.date(2026, 12, 2)
        pos = {"IE00AAAAAAA1": {"name": "A", "first": "2024-01-10", "last": "2024-02-10", "net": 3.5, "last_sell": None},
               "US00BBBBBBB2": {"name": "B", "first": "2024-03-10", "last": "2024-04-10", "net": 0, "last_sell": "2024-04-10"},
               "US00OLD00003": {"name": "Alt", "first": "2019-01-01", "last": "2019-02-01", "net": 0, "last_sell": "2019-02-01"}}
        j = K.windows(pos, today, 5)
        self.assertEqual(j["IE00AAAAAAA1"][1], today)                      # noch gehalten: bis heute
        self.assertEqual(j["US00BBBBBBB2"][1], dt.date(2024, 4, 17))        # verkauft: bis Verkauf + 7 Tage
        self.assertNotIn("US00OLD00003", j)                                 # vor dem Zeitraum
        for isin in K.BENCHMARKS:                                           # Benchmarks: volle 5 Jahre bis heute
            self.assertEqual(j[isin][1], today); self.assertLessEqual(j[isin][0], dt.date(2021, 12, 3))

class Kurse(unittest.TestCase):
    def test_split_rohkurs(self):
        pts = [("2024-06-07", 12.0), ("2024-06-11", 12.5)]
        out = dict(K.unadjust(pts, [("2024-06-10", 10.0)]))
        self.assertAlmostEqual(out["2024-06-07"], 120.0); self.assertAlmostEqual(out["2024-06-11"], 12.5)

    def test_chart_parsen(self):
        d = {"chart": {"result": [{"meta": {"currency": "EUR", "gmtoffset": 3600}, "timestamp": [1717750800, 1717837200, 1717923600],
              "indicators": {"quote": [{"close": [10.0, None, 11.0]}]},
              "events": {"splits": {"1": {"date": 1717998000, "numerator": 10, "denominator": 1}}}}]}}
        ch = K.fetch_chart("X.DE", dt.date(2024, 6, 1), fetch=lambda url: d)
        self.assertEqual(ch["currency"], "EUR"); self.assertEqual(len(ch["points"]), 2)   # None-Kurs übersprungen
        self.assertEqual(ch["splits"][0][1], 10.0)

    @mock.patch.object(time, "sleep", lambda s: None)
    def test_beste_notierung_nur_eur(self):
        start, end = dt.date(2024, 6, 1), dt.date(2024, 7, 1)
        days = [(start + dt.timedelta(d)).isoformat() for d in range(0, 30) if (start + dt.timedelta(d)).weekday() < 5]
        def chart(cur, n):
            ts = [int(dt.datetime.fromisoformat(d).replace(tzinfo=dt.timezone.utc).timestamp()) for d in days[:n]]
            return {"chart": {"result": [{"meta": {"currency": cur, "gmtoffset": 0}, "timestamp": ts, "indicators": {"quote": [{"close": [1.0] * len(ts)}]}}]}}
        def fetch(url):
            if "search" in url: return {"quotes": [{"symbol": "ABC"}, {"symbol": "ABC.F"}, {"symbol": "ABC.DE"}]}
            if "/ABC.DE?" in url: return chart("EUR", len(days))
            if "/ABC.F?" in url: return chart("EUR", 3)
            return chart("USD", len(days))
        sym, pts, note = K.best_series("US0000000001", start, end, fetch=fetch)
        self.assertEqual(sym, "ABC.DE"); self.assertEqual(note, "")      # Xetra vor Frankfurt, USD übersprungen
        def only_usd(url): return {"quotes": [{"symbol": "ABC"}]} if "search" in url else chart("USD", len(days))
        sym, pts, note = K.best_series("US0000000001", start, end, fetch=only_usd)
        self.assertIsNone(sym); self.assertIn("keine EUR-Notierung", note)
        self.assertEqual(K.best_series("US0000000001", start, end, fetch=lambda u: {"quotes": []})[2], "kein Symbol gefunden")

    def test_preisformat(self):
        self.assertEqual(K.fmt_price(1234.5), "1234,5000")

class Abbruch(unittest.TestCase):
    def test_teilergebnis_wird_geschrieben_und_gemeldet(self):
        import io, contextlib
        exp = export('2026-01-10;12:00:00;Executed;;Aktie A;Security;Buy;US00AAAAAAA1;"2";"100,00";"-200,00";"0,00";"0,00";EUR')
        out = exp + ".kurse.csv"; calls = []
        def fake(isin, start, end, raw=True, fetch=None):
            calls.append(isin)
            if len(calls) == 1: return "A.DE", [("2026-01-12", 101.5)], ""
            raise K.RateLimited()
        buf = io.StringIO()
        with mock.patch.object(K, "best_series", fake), mock.patch.object(K.os.path, "expanduser", lambda p: tempfile.mkdtemp()), contextlib.redirect_stdout(buf):
            K.main(["--export", exp, "--ausgabe", out, "--neu"])
        text = open(out).read(); os.unlink(exp); os.unlink(out)
        self.assertEqual(len(calls), 2)                                  # nach dem Abbruch keine weiteren Abrufe
        self.assertIn('"101,5000"', text) if "US00AAAAAAA1" in calls else None
        self.assertIn("Abgebrochen", buf.getvalue()); self.assertIn("HTTP 429", buf.getvalue())
        self.assertTrue(text.startswith("isin,date,price,currency"))


class FakeYahoo(http.server.BaseHTTPRequestHandler):
    """Bildet das Verhalten nach: Cookie über /cookie, Crumb über /crumb, ohne beides oder zu früh 429."""
    fail_first = 0
    hits = []

    def log_message(self, *a): pass

    def _send(self, code, body="", headers=()):
        self.send_response(code)
        for k, v in headers: self.send_header(k, v)
        self.end_headers(); self.wfile.write(body.encode())

    def do_GET(self):
        path, _, q = self.path.partition("?")
        has_cookie = "A3=ok" in (self.headers.get("Cookie") or "")
        if path == "/cookie": return self._send(404, "", [("Set-Cookie", "A3=ok; Path=/")])
        if path == "/crumb": return self._send(200 if has_cookie else 401, "abc123" if has_cookie else "")
        FakeYahoo.hits.append(path)
        if FakeYahoo.fail_first < 0 or len(FakeYahoo.hits) <= FakeYahoo.fail_first: return self._send(429)
        if not has_cookie or "crumb=abc123" not in q: return self._send(429)
        body = {"quotes": [{"symbol": "ABC.DE"}]} if path == "/search" else {"chart": {"result": []}}
        self._send(200, json.dumps(body), [("Content-Type", "application/json")])


class Yahoo429(unittest.TestCase):
    def setUp(self):
        self.srv = http.server.HTTPServer(("127.0.0.1", 0), FakeYahoo)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{self.srv.server_port}"
        self.old = (K.COOKIE_URL, K.CRUMB_URL, K.SEARCH_URL, K.CHART_URL, K._opener, dict(K._state))
        K.COOKIE_URL, K.CRUMB_URL, K.SEARCH_URL, K.CHART_URL = base + "/cookie", base + "/crumb", base + "/search", base + "/chart/"
        K._opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        K._state.update({"crumb": None, "tried": False, "streak": 0}); FakeYahoo.hits = []
        self.sleeps = []; self.p = mock.patch.object(time, "sleep", self.sleeps.append); self.p.start()

    def tearDown(self):
        self.p.stop(); self.srv.shutdown()
        K.COOKIE_URL, K.CRUMB_URL, K.SEARCH_URL, K.CHART_URL, K._opener = self.old[:5]; K._state.update(self.old[5])

    def test_cookie_und_crumb_werden_gesendet(self):
        FakeYahoo.fail_first = 0
        self.assertEqual(K.search("US0000000001"), ["ABC.DE"])   # klappt nur mit Cookie + Crumb
        self.assertEqual(K._state["crumb"], "abc123")

    def test_wiederholt_nach_429_mit_wartezeit(self):
        FakeYahoo.fail_first = 2
        self.assertEqual(K.search("US0000000001"), ["ABC.DE"])
        self.assertEqual(self.sleeps, list(K.WAITS[:2]))          # 8 s, dann 20 s

    def test_abbruch_bei_dauerhaftem_429(self):
        FakeYahoo.fail_first = -1
        with self.assertRaises(K.RateLimited): K.search("US0000000001")
        self.assertEqual(len(FakeYahoo.hits), K.MAX_429_IN_FOLGE)


if __name__ == "__main__":
    unittest.main()
