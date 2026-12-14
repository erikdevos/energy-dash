"""Tests voor de Pi-collector. Draaien op de Mac en op de Pi:  python3 -m unittest discover -s pi/tests -v"""
import json
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import collector as c  # noqa: E402

# Verzonnen telegram met neppe waarden (geen echte meterdata).
TELEGRAM = (
    "/XXX5\\TEST\r\n\r\n"
    "1-0:1.8.1(001000.100*kWh)\r\n"
    "1-0:1.7.0(00.450*kW)\r\n"
    "1-0:2.7.0(00.000*kW)\r\n"
    "1-0:21.7.0(00.150*kW)\r\n"
    "1-0:41.7.0(00.200*kW)\r\n"
    "1-0:61.7.0(00.100*kW)\r\n"
    "1-0:22.7.0(00.000*kW)\r\n"
    "1-0:42.7.0(00.000*kW)\r\n"
    "1-0:62.7.0(00.000*kW)\r\n"
    "!ABCD\r\n"
)

DATA = {
    "total_power_import_t1_kwh": 1000.1234,
    "total_power_import_t2_kwh": 2000.5,
    "total_power_export_t1_kwh": 10.0,
    "total_power_export_t2_kwh": 20.0,
    "active_power_w": 450,
    "active_power_l1_w": 150,
    "active_power_l2_w": 200,
    "active_power_l3_w": 100,
    "active_voltage_l1_v": 230.04,
    "active_voltage_l2_v": 231.0,
    "active_voltage_l3_v": 229.0,
}


class ParseTests(unittest.TestCase):
    def test_telegram_vermogens(self):
        tg = c.parse_telegram_power(TELEGRAM)
        self.assertEqual(tg["importW"], 450)
        self.assertEqual(tg["exportW"], 0)
        self.assertEqual([p["importW"] for p in tg["phases"]], [150, 200, 100])
        self.assertEqual([p["exportW"] for p in tg["phases"]], [0, 0, 0])

    def test_telegram_ontbreekt(self):
        tg = c.parse_telegram_power("niets")
        self.assertIsNone(tg["importW"])
        self.assertIsNone(tg["phases"][0]["importW"])

    def test_zonder_telegram_negatief_is_teruglevering(self):
        r = c.to_reading({"active_power_w": -300, "active_power_l1_w": -300})
        self.assertEqual((r["importW"], r["exportW"]), (0, 300))
        self.assertEqual((r["phases"][0]["importW"], r["phases"][0]["exportW"]), (0, 300))

    def test_telegram_wint_van_data(self):
        r = c.to_reading(DATA, c.parse_telegram_power(TELEGRAM))
        self.assertEqual((r["importW"], r["exportW"]), (450, 0))
        self.assertEqual(r["phases"][1]["voltage"], 231.0)
        self.assertEqual(r["meter"]["importT2"], 2000.5)

    def test_afronden_zoals_javascript(self):
        self.assertEqual(c.js_round(0.5), 1)
        self.assertEqual(c.js_round(2.5), 3)  # Python round() geeft 2
        self.assertEqual(c.js_round(-0.5), 0)


class MinuteStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.store = c.MinuteStore(self.dir)

    def tearDown(self):
        self.tmp.cleanup()

    def lines(self):
        out = []
        for f in sorted((self.dir / "p1" / "minuut").glob("*.jsonl")):
            out += [json.loads(x) for x in f.read_text().splitlines()]
        return out

    def test_zes_metingen_worden_een_regel(self):
        base = 1_700_000_000_000 // 60000 * 60000  # begin van een minuut
        for k in range(6):
            self.store.add(base + k * 10_000, c.to_reading(DATA, c.parse_telegram_power(TELEGRAM)))
        self.assertEqual(self.lines(), [])  # nog niet afgesloten
        self.store.add(base + 60_000, c.to_reading(DATA, c.parse_telegram_power(TELEGRAM)))
        rows = self.lines()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0], [
            base // 1000, 6, 150, 200, 100, 0, 0, 0, 230, 231, 229, 450, 0, 1000.123, 2000.5, 10, 20,
        ])

    def test_flush_schrijft_lopende_minuut(self):
        self.store.add(1_700_000_000_000, c.to_reading(DATA))
        self.store.flush()
        self.assertEqual(len(self.lines()), 1)
        self.store.flush()  # niets nieuws, dus niets erbij
        self.assertEqual(len(self.lines()), 1)

    def test_gemiddelde_en_piek(self):
        base = 1_700_000_000_000 // 60000 * 60000
        for k, w in enumerate((100, 300)):
            r = c.to_reading({**DATA, "active_power_l1_w": w, "active_power_w": w})
            self.store.add(base + k * 10_000, r)
        self.store.flush()
        row = self.lines()[0]
        self.assertEqual(row[1], 2)
        self.assertEqual(row[2], 200)  # gemiddelde van 100 en 300 op fase 1
        self.assertEqual(row[11], 300)  # piek

    def test_geen_meter_geen_regel(self):
        self.store.flush()
        self.assertEqual(self.lines(), [])


class FakeSparky(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):  # noqa: N802
        if self.path == "/api/v1/data":
            body = json.dumps(DATA).encode()
        elif self.path == "/api/v1/telegram":
            body = TELEGRAM.encode()
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class EndToEndTests(unittest.TestCase):
    """Nepte Sparky -> poller -> opslag -> API, allemaal op localhost."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.sparky = serve(FakeSparky)
        self.cfg = c.Config()
        self.cfg.chargee_host = "127.0.0.1:%d" % self.sparky.server_address[1]
        self.cfg.data_dir = Path(self.tmp.name).resolve()
        self.cfg.api_token = ""
        self.stats = c.Stats()
        self.store = c.MinuteStore(self.cfg.data_dir)
        self.api = serve(c.make_handler(self.cfg, self.stats))
        self.base = "http://127.0.0.1:%d" % self.api.server_address[1]

    def tearDown(self):
        self.sparky.shutdown()
        self.api.shutdown()
        self.tmp.cleanup()

    def get(self, path, headers=None):
        req = urllib.request.Request(self.base + path, headers=headers or {})
        return urllib.request.urlopen(req, timeout=5)

    def test_poll_en_uitlezen(self):
        c.poll_p1_once(self.cfg, self.store, self.stats)
        self.store.flush()
        health = json.load(self.get("/health"))
        self.assertEqual(health["bronnen"]["p1"]["ok"], 1)
        self.assertEqual(health["bronnen"]["p1"]["last"]["importW"], 450)
        files = json.load(self.get("/manifest"))["bestanden"]
        self.assertEqual(len(files), 1)
        resp = self.get("/files/" + files[0]["path"])
        self.assertEqual(len(json.loads(resp.read().decode().strip())), 17)

    def test_offset_is_incrementeel_en_knipt_halve_regels_af(self):
        p = self.cfg.data_dir / "p1" / "minuut"
        p.mkdir(parents=True)
        (p / "x.jsonl").write_bytes(b'[1,2]\n[3,4]\n[5,')  # laatste regel is nog niet af
        r = self.get("/files/p1/minuut/x.jsonl")
        self.assertEqual(r.read(), b"[1,2]\n[3,4]\n")
        nxt = int(r.headers["X-Next-Offset"])
        self.assertEqual(nxt, 12)
        (p / "x.jsonl").write_bytes(b'[1,2]\n[3,4]\n[5,6]\n')
        r2 = self.get("/files/p1/minuut/x.jsonl?offset=%d" % nxt)
        self.assertEqual(r2.read(), b"[5,6]\n")

    def test_pad_buiten_datamap_geweigerd(self):
        outside = self.cfg.data_dir.parent / "geheim.jsonl"
        outside.write_text("nee\n")
        try:
            for bad in ("/files/../geheim.jsonl", "/files/%2e%2e/geheim.jsonl", "/files//etc/passwd", "/files/x.txt"):
                with self.assertRaises(urllib.error.HTTPError, msg=bad) as cm:
                    self.get(bad)
                self.assertEqual(cm.exception.code, 404, bad)
        finally:
            outside.unlink()

    def test_token(self):
        self.cfg.api_token = "testtoken"
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.get("/health")
        self.assertEqual(cm.exception.code, 401)
        self.assertEqual(self.get("/health", {"Authorization": "Bearer testtoken"}).status, 200)

    def test_sparky_onbereikbaar_telt_als_fout(self):
        self.sparky.shutdown()
        self.sparky.server_close()
        c.poll_p1_once(self.cfg, self.store, self.stats)
        s = self.stats.snapshot()["p1"]
        self.assertEqual((s["ok"], s["fail"]), (0, 1))
        self.assertIsNotNone(s["last_error"])


if __name__ == "__main__":
    unittest.main()
