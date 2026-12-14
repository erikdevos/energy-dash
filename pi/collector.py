#!/usr/bin/env python3
"""
Energy-dash Pi-collector (proof of concept, fase 0).

Meet twee dingen en maakt ze over het netwerk uitleesbaar:
  1. P1 via de Chargee Sparky (platte HTTP op het LAN), elke 10 s, per minuut samengevat in
     hetzelfde regelformaat als server/minutestore.ts.
  2. Het weer via Open-Meteo (HTTPS), standaard elk uur. Dit is vooral de TLS-test op ARMv6.

Alleen de standaardbibliotheek, bewust compatibel met Python 3.7+ (oudere Raspberry Pi OS).
Het dashboard gebruikt dit nog niet; de Pi serveert alleen leesbare bestanden op het LAN.
"""
from __future__ import annotations

import hmac
import json
import math
import os
import re
import shutil
import signal
import ssl
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "0.1.0-poc"
MAX_CHUNK = 1024 * 1024  # nooit meer dan 1 MB per bestandsverzoek


# ---------- configuratie ----------

def load_env_file(path: Path) -> None:
    """Heel kleine .env-lezer voor handmatig draaien; systemd geeft de variabelen zelf mee."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default


class Config:
    def __init__(self) -> None:
        self.chargee_host = os.environ.get("CHARGEE_HOST", "").strip()
        self.p1_poll = max(1.0, env_float("CHARGEE_POLL_SECONDS", 10))
        self.weather_lat = os.environ.get("WEATHER_LAT", "").strip()
        self.weather_lon = os.environ.get("WEATHER_LON", "").strip()
        self.weather_poll = max(60.0, env_float("WEATHER_POLL_SECONDS", 3600))
        self.data_dir = Path(os.environ.get("DATA_DIR", "") or "data").resolve()
        self.api_host = os.environ.get("API_HOST", "0.0.0.0").strip()
        self.api_port = int(env_float("API_PORT", 8080))
        self.api_token = os.environ.get("PI_API_TOKEN", "").strip()


# ---------- P1: parsen ----------

def parse_telegram_power(telegram: str) -> dict:
    """Vermogens uit het DSMR-telegram (gelijk aan parseTelegramPower in server/chargee.ts)."""

    def kw(obis: str):
        m = re.search(r"1-0:" + obis.replace(".", r"\.") + r"\((\d+\.\d+)\*kW\)", telegram)
        return js_round(float(m.group(1)) * 1000) if m else None

    return {
        "importW": kw("1.7.0"),
        "exportW": kw("2.7.0"),
        "phases": [
            {"importW": kw("21.7.0"), "exportW": kw("22.7.0")},
            {"importW": kw("41.7.0"), "exportW": kw("42.7.0")},
            {"importW": kw("61.7.0"), "exportW": kw("62.7.0")},
        ],
    }


def to_reading(d: dict, tg: dict | None = None) -> dict:
    """Sparky-JSON (plus optioneel telegram) naar één meting (gelijk aan toReading in chargee.ts)."""
    net = d.get("active_power_w") or 0
    use_tg = tg is not None and tg["importW"] is not None and tg["exportW"] is not None
    phases = []
    for n in (1, 2, 3):
        w = d.get("active_power_l%d_w" % n)
        t = tg["phases"][n - 1] if tg else None
        from_tg = t is not None and t["importW"] is not None and t["exportW"] is not None
        if w is None and not from_tg:
            continue
        phases.append({
            "importW": t["importW"] if from_tg else max(0, w or 0),
            "exportW": t["exportW"] if from_tg else max(0, -(w or 0)),
            "voltage": d.get("active_voltage_l%d_v" % n),
        })
    return {
        "importW": tg["importW"] if use_tg else max(0, net),
        "exportW": tg["exportW"] if use_tg else max(0, -net),
        "phases": phases,
        "meter": {
            "importT1": d.get("total_power_import_t1_kwh", d.get("total_power_import_kwh")) or 0,
            "importT2": d.get("total_power_import_t2_kwh") or 0,
            "exportT1": d.get("total_power_export_t1_kwh", d.get("total_power_export_kwh")) or 0,
            "exportT2": d.get("total_power_export_t2_kwh") or 0,
        },
    }


def js_round(v: float) -> int:
    """Afronden zoals JavaScript (halven omhoog), niet zoals Python (halven naar even)."""
    return int(math.floor(v + 0.5))


def tidy(v: float):
    """Gehele getallen zonder '.0', zoals JSON.stringify in JavaScript dat schrijft."""
    return int(v) if float(v).is_integer() else v


def r1(v: float):
    return tidy(js_round(v * 10) / 10)


def r3(v: float):
    return tidy(js_round(v * 1000) / 1000)


# ---------- P1: per minuut samenvatten ----------

class MinuteStore:
    """Zelfde regel als server/minutestore.ts: [t, n, i1..i3, e1..e3, v1..v3, pm, em, T1in, T2in, T1uit, T2uit]."""

    def __init__(self, data_dir: Path) -> None:
        self.dir = data_dir / "p1" / "minuut"
        self.lock = threading.Lock()
        self._reset()
        self.minute = -1

    def _reset(self) -> None:
        self.n = 0
        self.imp = [0.0, 0.0, 0.0]
        self.exp = [0.0, 0.0, 0.0]
        self.volt = [0.0, 0.0, 0.0]
        self.volt_n = [0, 0, 0]
        self.pm = 0.0
        self.em = 0.0
        self.meter = None

    def add(self, ts_ms: int, reading: dict) -> None:
        with self.lock:
            minute = ts_ms // 60000
            if minute != self.minute:
                self._flush()
                self.minute = minute
            self.n += 1
            for k, p in enumerate(reading["phases"][:3]):
                self.imp[k] += p["importW"]
                self.exp[k] += p["exportW"]
                if p.get("voltage") is not None:
                    self.volt[k] += p["voltage"]
                    self.volt_n[k] += 1
            self.pm = max(self.pm, reading["importW"])
            self.em = max(self.em, reading["exportW"])
            self.meter = reading["meter"]

    def flush(self) -> None:
        with self.lock:
            self._flush()

    def line(self):
        """De regel voor de lopende minuut, of None als er niets te schrijven is."""
        if self.minute < 0 or self.n == 0 or not self.meter:
            return None
        m = self.meter
        return [
            self.minute * 60,
            self.n,
            *[js_round(v / self.n) for v in self.imp],
            *[js_round(v / self.n) for v in self.exp],
            *[r1(v / self.volt_n[k]) if self.volt_n[k] else 0 for k, v in enumerate(self.volt)],
            js_round(self.pm),
            js_round(self.em),
            r3(m["importT1"]),
            r3(m["importT2"]),
            r3(m["exportT1"]),
            r3(m["exportT2"]),
        ]

    def _flush(self) -> None:
        line = self.line()
        if line is None:
            return
        t = time.localtime(self.minute * 60)
        day = "%04d-%02d-%02d" % (t.tm_year, t.tm_mon, t.tm_mday)  # lokale dag, net als de Mac
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
            append_line(self.dir / (day + ".jsonl"), json.dumps(line, separators=(",", ":")))
        except OSError as err:
            log("Minuutwaarden opslaan mislukt: %s" % err)
        self._reset()


def append_line(path: Path, text: str) -> None:
    """Eén regel in één write plus fsync: bij stroomuitval is de regel er helemaal of niet."""
    with open(path, "ab") as f:
        f.write((text + "\n").encode("utf-8"))
        f.flush()
        os.fsync(f.fileno())


# ---------- gedeelde status ----------

class Stats:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.started = time.time()
        self.src = {}  # naam -> {ok, fail, last_ok, last_error, last_ms, last}

    def record(self, name: str, ok: bool, ms: float, error: str | None = None, last=None) -> None:
        with self.lock:
            s = self.src.setdefault(name, {"ok": 0, "fail": 0, "last_ok": None, "last_error": None,
                                           "last_ms": None, "last": None})
            s["ok" if ok else "fail"] += 1
            s["last_ms"] = round(ms)
            if ok:
                s["last_ok"] = time.time()
                s["last"] = last
            else:
                s["last_error"] = error

    def snapshot(self) -> dict:
        with self.lock:
            return {k: dict(v) for k, v in self.src.items()}


def log(msg: str) -> None:
    print("%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg), flush=True)


# ---------- pollers ----------

def http_get(url: str, timeout: float) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "energydash-pi/" + VERSION})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError("HTTP %d" % resp.status)
        return resp.read()


def poll_p1_once(cfg: Config, store: MinuteStore, stats: Stats) -> None:
    t0 = time.time()
    try:
        base = "http://%s" % cfg.chargee_host
        data = json.loads(http_get(base + "/api/v1/data", 4).decode("utf-8"))
        try:
            tg = parse_telegram_power(http_get(base + "/api/v1/telegram", 4).decode("utf-8", "replace"))
        except Exception:  # telegram is een extra; zonder valt het terug op /data
            tg = None
        reading = to_reading(data, tg)
        store.add(int(time.time() * 1000), reading)
        stats.record("p1", True, (time.time() - t0) * 1000,
                     last={"importW": reading["importW"], "exportW": reading["exportW"], "telegram": tg is not None})
    except Exception as err:
        stats.record("p1", False, (time.time() - t0) * 1000, error=str(err)[:200])


def p1_loop(cfg: Config, store: MinuteStore, stats: Stats, stop: threading.Event) -> None:
    while not stop.is_set():
        started = time.time()
        poll_p1_once(cfg, store, stats)
        # Vaste cadans: wacht de rest van het interval, niet het hele interval na de poll.
        stop.wait(max(0.0, cfg.p1_poll - (time.time() - started)))


def weather_url(cfg: Config) -> str:
    q = urllib.parse.urlencode({
        "latitude": cfg.weather_lat, "longitude": cfg.weather_lon,
        "current": "temperature_2m,shortwave_radiation", "timezone": "UTC",
    })
    return "https://api.open-meteo.com/v1/forecast?" + q


def poll_weather_once(cfg: Config, stats: Stats) -> None:
    t0 = time.time()
    try:
        body = http_get(weather_url(cfg), 20)
        cur = json.loads(body.decode("utf-8")).get("current", {})
        ms = (time.time() - t0) * 1000
        rec = {"t": int(time.time()), "temp": cur.get("temperature_2m"),
               "straling": cur.get("shortwave_radiation"), "ms": round(ms)}
        d = cfg.data_dir / "weer"
        d.mkdir(parents=True, exist_ok=True)
        append_line(d / (time.strftime("%Y-%m", time.localtime()) + ".jsonl"), json.dumps(rec, separators=(",", ":")))
        stats.record("weer", True, ms, last=rec)
    except Exception as err:
        stats.record("weer", False, (time.time() - t0) * 1000, error=str(err)[:200])


def weather_loop(cfg: Config, stats: Stats, stop: threading.Event) -> None:
    while not stop.is_set():
        started = time.time()
        poll_weather_once(cfg, stats)
        stop.wait(max(0.0, cfg.weather_poll - (time.time() - started)))


# ---------- API ----------

def system_info(cfg: Config) -> dict:
    info = {}
    try:
        info["load"] = [round(x, 2) for x in os.getloadavg()]
    except OSError:
        pass
    try:
        mem = {}
        for line in Path("/proc/meminfo").read_text().splitlines():
            k, _, v = line.partition(":")
            mem[k] = int(v.split()[0])
        info["mem_vrij_mb"] = round(mem.get("MemAvailable", 0) / 1024)
        info["mem_totaal_mb"] = round(mem.get("MemTotal", 0) / 1024)
    except (OSError, ValueError):
        pass
    try:
        free = shutil.disk_usage(str(cfg.data_dir if cfg.data_dir.exists() else cfg.data_dir.parent)).free
        info["schijf_vrij_mb"] = round(free / 1024 / 1024)
    except OSError:
        pass
    return info


def list_files(data_dir: Path) -> list:
    out = []
    if not data_dir.exists():
        return out
    for p in sorted(data_dir.rglob("*.jsonl")):
        if p.is_file() and not p.is_symlink():
            st = p.stat()
            out.append({"path": p.relative_to(data_dir).as_posix(), "size": st.st_size, "mtime": int(st.st_mtime)})
    return out


def safe_path(data_dir: Path, rel: str) -> Path | None:
    """Alleen .jsonl-bestanden binnen de datamap; geen '..', geen symlinks naar buiten."""
    if not rel.endswith(".jsonl") or "\x00" in rel:
        return None
    try:
        p = (data_dir / rel).resolve()
        p.relative_to(data_dir)
    except (ValueError, OSError):
        return None
    return p if p.is_file() else None


def read_chunk(path: Path, offset: int) -> tuple[bytes, int]:
    """Bytes vanaf offset, afgekapt op de laatste volledige regel. Geeft (data, volgende offset)."""
    with open(path, "rb") as f:
        f.seek(offset)
        chunk = f.read(MAX_CHUNK)
    end = chunk.rfind(b"\n") + 1
    return chunk[:end], offset + end


def make_handler(cfg: Config, stats: Stats):
    class Handler(BaseHTTPRequestHandler):
        server_version = "energydash-pi/" + VERSION

        def log_message(self, fmt, *args):  # niet elk verzoek in het journal (SD-kaart)
            pass

        def _send(self, code: int, body: bytes, ctype: str, headers: dict | None = None) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, obj) -> None:
            self._send(code, json.dumps(obj).encode("utf-8"), "application/json")

        def _authorized(self) -> bool:
            if not cfg.api_token:
                return True
            got = self.headers.get("Authorization", "")
            return hmac.compare_digest(got.encode(), ("Bearer " + cfg.api_token).encode())

        def do_GET(self):  # noqa: N802
            if not self._authorized():
                return self._json(401, {"error": "geen toegang"})
            url = urllib.parse.urlparse(self.path)
            if url.path == "/health":
                return self._json(200, {
                    "version": VERSION, "tijd": int(time.time()),
                    "uptime_s": round(time.time() - stats.started),
                    "bronnen": stats.snapshot(), "systeem": system_info(cfg),
                })
            if url.path == "/manifest":
                return self._json(200, {"bestanden": list_files(cfg.data_dir)})
            if url.path.startswith("/files/"):
                rel = urllib.parse.unquote(url.path[len("/files/"):])
                path = safe_path(cfg.data_dir, rel)
                if path is None:
                    return self._json(404, {"error": "niet gevonden"})
                try:
                    offset = max(0, int(urllib.parse.parse_qs(url.query).get("offset", ["0"])[0]))
                except ValueError:
                    return self._json(400, {"error": "ongeldige offset"})
                data, nxt = read_chunk(path, offset)
                return self._send(200, data, "application/x-ndjson", {"X-Next-Offset": str(nxt)})
            return self._json(404, {"error": "niet gevonden"})

    return Handler


# ---------- start ----------

def main() -> int:
    load_env_file(Path(__file__).resolve().parent / ".env")
    cfg = Config()
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    stats = Stats()
    store = MinuteStore(cfg.data_dir)
    stop = threading.Event()

    def shutdown(*_):
        stop.set()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    threads = []
    if cfg.chargee_host:
        threads.append(threading.Thread(target=p1_loop, args=(cfg, store, stats, stop), name="p1", daemon=True))
    else:
        log("CHARGEE_HOST niet gezet: P1 wordt niet gemeten")
    if cfg.weather_lat and cfg.weather_lon:
        threads.append(threading.Thread(target=weather_loop, args=(cfg, stats, stop), name="weer", daemon=True))
    else:
        log("WEATHER_LAT/WEATHER_LON niet gezet: weer wordt niet gemeten")
    for t in threads:
        t.start()

    server = ThreadingHTTPServer((cfg.api_host, cfg.api_port), make_handler(cfg, stats))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, name="api", daemon=True).start()
    log("Collector %s gestart, API op %s:%d, data in %s (Python %s, %s)" % (
        VERSION, cfg.api_host, cfg.api_port, cfg.data_dir, sys.version.split()[0], ssl.OPENSSL_VERSION))

    stop.wait()
    log("Afsluiten...")
    server.shutdown()
    store.flush()  # lopende minuut niet kwijtraken bij herstart
    return 0


if __name__ == "__main__":
    sys.exit(main())
