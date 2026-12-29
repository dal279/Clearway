#!/usr/bin/env python3
"""Clearway Truck GPS parking reports: drivers tell each other where they're parked and how full a lot is.

A driver at a rest area, truck parking lot or truck stop taps "I'm parked here" and rates how busy it is,
1 (plenty of room) to 5 (packed). Everyone else sees, for each place, how many Clearway drivers are parked
there now and how busy recent drivers said it was.

Standard library only (sqlite3 + http.server), so it runs anywhere Python 3.9+ does:

    python3 server/parking.py --port 8080 --db parking.db

Then put that server's address (e.g. https://parking.example.com/api/parking) in Clearway's
Settings → Parking reports. `python3 tools/serve.py` also serves this API at /api/parking for local testing.

API (JSON):
    GET  /api/parking/status?ids=node/1,way/2     → {"places": {id: {parked, busy, reports, lastAt}}, "now"}
    GET  /api/parking/me?device=…                 → {"checkin": {...} | null}
    POST /api/parking/checkin  {device, place: {id, name, lat, lng}, busy: 1-5, lat, lng}
    POST /api/parking/checkout {device}

No accounts and no names: a device is a random id the app makes. A check-in only counts while the driver
is at the place (they must be within 1.5 km of it), ends when they tap "Leaving" or drive off, and expires
on its own after 14 hours. Reports older than 7 days are deleted.
"""
import argparse, json, math, re, sqlite3, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PREFIX = "/api/parking"
CHECKIN_HOURS = 14          # a 10-hour break plus margin
RECENT_HOURS = 3            # how far back "how busy" looks
NEAR_M = 1500               # you have to be at the place to check in there
KEEP_DAYS = 7
MAX_IDS = 60
BUSY_WORDS = {1: "Plenty of room", 2: "Some room", 3: "Filling up", 4: "Nearly full", 5: "Packed"}

PLACE_ID = re.compile(r"^(node|way|relation)/\d{1,15}$")
DEVICE_ID = re.compile(r"^[A-Za-z0-9_-]{16,64}$")


def meters(a_lat, a_lng, b_lat, b_lng):
    r = 6371008.8
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp, dl = p2 - p1, math.radians(b_lng - a_lng)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


class BadRequest(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


class ParkingStore:
    """All the rules live here; the HTTP layer only parses and answers."""

    def __init__(self, path=":memory:", clock=time.time):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        self.clock = clock
        self.hits = {}          # rate limiting: key -> [timestamps]
        with self.lock, self.db:
            self.db.executescript("""
                CREATE TABLE IF NOT EXISTS places (id TEXT PRIMARY KEY, name TEXT, lat REAL, lng REAL);
                CREATE TABLE IF NOT EXISTS checkins (device TEXT PRIMARY KEY, place TEXT NOT NULL, at REAL NOT NULL, expires REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY, place TEXT NOT NULL, device TEXT NOT NULL, busy INTEGER NOT NULL, at REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS reports_place ON reports(place, at);
                CREATE INDEX IF NOT EXISTS checkins_place ON checkins(place, expires);
            """)

    # ---------- checks ----------
    def limit(self, key, n, per_s):
        now = self.clock()
        hits = [t for t in self.hits.get(key, []) if now - t < per_s]
        if len(hits) >= n:
            raise BadRequest("Too many reports from this device. Try again later.", 429)
        hits.append(now)
        self.hits[key] = hits

    @staticmethod
    def device(v):
        if not isinstance(v, str) or not DEVICE_ID.match(v):
            raise BadRequest("bad device id")
        return v

    @staticmethod
    def place(p):
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) or not PLACE_ID.match(p["id"]):
            raise BadRequest("bad place")
        try:
            lat, lng = float(p["lat"]), float(p["lng"])
        except (KeyError, TypeError, ValueError):
            raise BadRequest("bad place position")
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            raise BadRequest("bad place position")
        name = str(p.get("name") or "")[:120]
        return p["id"], name, lat, lng

    # ---------- reads ----------
    def status(self, ids):
        ids = [i for i in dict.fromkeys(ids) if PLACE_ID.match(i)][:MAX_IDS]
        now = self.clock()
        out = {i: {"parked": 0, "busy": None, "word": None, "reports": 0, "lastAt": None} for i in ids}
        if not ids:
            return {"places": out, "now": now}
        q = ",".join("?" * len(ids))
        with self.lock:
            for r in self.db.execute(f"SELECT place, COUNT(*) n FROM checkins WHERE place IN ({q}) AND expires > ? GROUP BY place", (*ids, now)):
                out[r["place"]]["parked"] = r["n"]
            since = now - RECENT_HOURS * 3600
            rows = self.db.execute(f"SELECT place, busy, at FROM reports WHERE place IN ({q}) AND at > ? ORDER BY at", (*ids, since)).fetchall()
        for pid in ids:
            mine = [r for r in rows if r["place"] == pid]
            if not mine:
                continue
            # newer reports count more: weight halves every hour
            w = [0.5 ** ((now - r["at"]) / 3600) for r in mine]
            busy = sum(r["busy"] * x for r, x in zip(mine, w)) / sum(w)
            out[pid].update(busy=round(busy, 1), word=BUSY_WORDS[min(5, max(1, round(busy)))], reports=len(mine), lastAt=mine[-1]["at"])
        return {"places": out, "now": now}

    def me(self, device):
        device = self.device(device)
        with self.lock:
            r = self.db.execute("SELECT c.place, c.at, c.expires, p.name, p.lat, p.lng, (SELECT busy FROM reports WHERE device = c.device AND place = c.place ORDER BY at DESC LIMIT 1) busy "
                                "FROM checkins c LEFT JOIN places p ON p.id = c.place WHERE c.device = ? AND c.expires > ?", (device, self.clock())).fetchone()
        return {"checkin": dict(r) if r else None}

    # ---------- writes ----------
    def checkin(self, body, ip="?"):
        device = self.device(body.get("device"))
        pid, name, plat, plng = self.place(body.get("place"))
        busy = body.get("busy")
        if not isinstance(busy, int) or isinstance(busy, bool) or not 1 <= busy <= 5:
            raise BadRequest("busy must be a whole number from 1 (plenty of room) to 5 (packed)")
        try:
            lat, lng = float(body["lat"]), float(body["lng"])
        except (KeyError, TypeError, ValueError):
            raise BadRequest("your position is needed to check in")
        self.limit("dev:" + device, 12, 3600)
        self.limit("ip:" + ip, 120, 3600)
        now = self.clock()
        with self.lock, self.db:
            known = self.db.execute("SELECT lat, lng FROM places WHERE id = ?", (pid,)).fetchone()
            if known:                                   # the first report fixes where the place is
                plat, plng = known["lat"], known["lng"]
            far = meters(lat, lng, plat, plng)
            if far > NEAR_M:
                raise BadRequest(f"You need to be at this place to check in (you're {far / 1609.344:.1f} mi away).", 403)
            if not known:
                self.db.execute("INSERT INTO places (id, name, lat, lng) VALUES (?, ?, ?, ?)", (pid, name, plat, plng))
            self.db.execute("INSERT INTO checkins (device, place, at, expires) VALUES (?, ?, ?, ?) "
                            "ON CONFLICT(device) DO UPDATE SET place = excluded.place, at = CASE WHEN checkins.place = excluded.place THEN checkins.at ELSE excluded.at END, expires = excluded.expires",
                            (device, pid, now, now + CHECKIN_HOURS * 3600))
            # one rating per driver per place every 10 minutes: a newer one replaces it
            self.db.execute("DELETE FROM reports WHERE device = ? AND place = ? AND at > ?", (device, pid, now - 600))
            self.db.execute("INSERT INTO reports (place, device, busy, at) VALUES (?, ?, ?, ?)", (pid, device, busy, now))
            self.db.execute("DELETE FROM reports WHERE at < ?", (now - KEEP_DAYS * 86400,))
            self.db.execute("DELETE FROM checkins WHERE expires < ?", (now,))
        return {"ok": True, "expiresAt": now + CHECKIN_HOURS * 3600, "status": self.status([pid])["places"][pid]}

    def checkout(self, body, ip="?"):
        device = self.device(body.get("device"))
        self.limit("ip:" + ip, 120, 3600)
        with self.lock, self.db:
            n = self.db.execute("DELETE FROM checkins WHERE device = ?", (device,)).rowcount
        return {"ok": True, "was": bool(n)}


def handle(store, method, path, query, raw_body, ip="?"):
    """(status, json-able dict) for one API request; path is the part after /api/parking"""
    try:
        if method == "GET" and path == "/status":
            ids = (parse_qs(query).get("ids", [""])[0]).split(",")
            return 200, store.status([i.strip() for i in ids if i.strip()])
        if method == "GET" and path == "/me":
            return 200, store.me(parse_qs(query).get("device", [""])[0])
        if method == "POST" and path in ("/checkin", "/checkout"):
            if len(raw_body or b"") > 4096:
                raise BadRequest("request too large", 413)
            try:
                body = json.loads(raw_body or b"{}")
            except ValueError:
                raise BadRequest("not JSON")
            if not isinstance(body, dict):
                raise BadRequest("not a JSON object")
            return 200, (store.checkin(body, ip) if path == "/checkin" else store.checkout(body, ip))
        return 404, {"error": "not found"}
    except BadRequest as e:
        return e.status, {"error": str(e)}


class ApiMixin:
    """Mix into an http.server handler: answers /api/parking/* (with CORS) and leaves everything else alone"""
    parking_store = None
    allow_origin = "*"

    def _api(self, method):
        u = urlparse(self.path)
        if not u.path.startswith(PREFIX + "/") or self.parking_store is None:
            return False
        if method == "OPTIONS":
            self.send_response(204)
            self._cors()
            self.send_header("Access-Control-Max-Age", "86400")
            self.end_headers()
            return True
        n = min(int(self.headers.get("Content-Length") or 0), 8192)
        raw = self.rfile.read(n) if method == "POST" else b""
        status, out = handle(self.parking_store, method, u.path[len(PREFIX):], u.query, raw, self.client_address[0])
        data = json.dumps(out).encode()
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        return True

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", self.allow_origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")


class Handler(ApiMixin, BaseHTTPRequestHandler):
    def do_GET(self):
        if not self._api("GET"):
            self.send_error(404)

    def do_POST(self):
        if not self._api("POST"):
            self.send_error(404)

    def do_OPTIONS(self):
        if not self._api("OPTIONS"):
            self.send_error(404)

    def log_message(self, fmt, *args):
        pass


def main():
    a = argparse.ArgumentParser(description="Clearway Truck GPS parking reports server")
    a.add_argument("--port", type=int, default=8080)
    a.add_argument("--host", default="0.0.0.0")
    a.add_argument("--db", default="parking.db", help="SQLite file (created if missing)")
    a.add_argument("--origin", default="*", help="the app's address, e.g. https://dal279.github.io (default: any)")
    o = a.parse_args()
    Handler.parking_store = ParkingStore(o.db)
    Handler.allow_origin = o.origin
    srv = ThreadingHTTPServer((o.host, o.port), Handler)
    print(f"Clearway Truck GPS parking reports at http://{o.host or 'localhost'}:{o.port}{PREFIX}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
