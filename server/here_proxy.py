"""HERE key server: the app asks this server for routes and addresses; the server adds your HERE key and asks HERE.

Drivers get HERE truck routing without ever seeing or needing a key. The key lives only in the server's
environment (HERE_API_KEY), never in the app, the website or GitHub.

Only the five HERE services Clearway uses are passed through, read-only (GET), and with limits so that
someone copying the address can't run up your HERE bill:
  - per address (IP): 60 requests a minute and 600 a day
  - for the whole server: HERE_DAILY_CAP requests a day (default 900)
  - each HERE price line stops a little under its free monthly allowance (MONTHLY_FREE below), so by default
    the HERE bill stays at $0. Raise them with HERE_MONTHLY_LIMITS, e.g. "truck=20000,traffic=10000", once
    you're ready to pay HERE for more. When a limit is reached the app falls back to free routing.
The counts are saved to HERE_USAGE_FILE so a restart doesn't reset them.
Address lookups are cached for a day, so the same search twice costs one HERE request.
"""
import json, os, threading, time, urllib.error, urllib.parse, urllib.request
from collections import OrderedDict

PREFIX = "/api/here"
SERVICES = {                      # /api/here/<name>/<path> → HERE host, allowed path
    "router": ("router.hereapi.com", "/v8/routes"),
    "geocode": ("geocode.search.hereapi.com", "/v1/geocode"),
    "revgeocode": ("revgeocode.search.hereapi.com", "/v1/revgeocode"),
    "autosuggest": ("autosuggest.search.hereapi.com", "/v1/autosuggest"),
    "traffic": ("data.traffic.hereapi.com", "/v7/incidents"),
}
CACHED = {"geocode": 86400, "revgeocode": 86400, "autosuggest": 3600}
# HERE Base Plan free transactions a month, per price line (developers.here.com/plans, checked Dec 2026)
MONTHLY_FREE = {"truck": 5000, "car": 30000, "geocode": 30000, "autosuggest": 5000, "traffic": 5000}
MARGIN = 0.95                     # stop at 95% of the free allowance: HERE counts a few calls this server can't see


def price_line(name, params):
    """Which HERE price line a request is billed under"""
    if name == "router":
        mode = dict(params).get("transportMode", "car")
        return "truck" if mode == "truck" else "car"
    return {"revgeocode": "geocode"}.get(name, name)


def monthly_limits(spec=None):
    out = {k: int(v * MARGIN) for k, v in MONTHLY_FREE.items()}
    for part in (spec if spec is not None else os.environ.get("HERE_MONTHLY_LIMITS", "")).split(","):
        k, _, v = part.partition("=")
        if k.strip() in out and v.strip().isdigit():
            out[k.strip()] = int(v)
    return out


def _real_fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "ClearwayTruckGPS-server/1"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class HereProxy:
    def __init__(self, key=None, daily_cap=None, per_ip_min=60, per_ip_day=600, fetch=_real_fetch, clock=time.time,
                 limits=None, usage_file=None):
        self.key = (key if key is not None else os.environ.get("HERE_API_KEY", "")).strip()
        self.daily_cap = int(daily_cap if daily_cap is not None else os.environ.get("HERE_DAILY_CAP", 900))
        self.per_ip_min, self.per_ip_day = per_ip_min, per_ip_day
        self.fetch, self.clock = fetch, clock
        self.lock = threading.Lock()
        self.hits = {}                # ip -> [timestamps in the last day]
        self.day, self.used = None, 0  # HERE requests sent today (UTC)
        self.cache = OrderedDict()     # url -> (expires, status, body)
        self.limits = limits if limits is not None else monthly_limits()
        self.usage_file = usage_file if usage_file is not None else os.environ.get("HERE_USAGE_FILE", "")
        self.month, self.monthly = None, {}
        self._load()

    def _load(self):
        try:
            with open(self.usage_file) as f:
                saved = json.load(f)
            self.day, self.used = saved.get("day"), int(saved.get("used", 0))
            self.month, self.monthly = saved.get("month"), {k: int(v) for k, v in saved.get("monthly", {}).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    def _save(self):
        if not self.usage_file:
            return
        try:
            tmp = self.usage_file + ".tmp"
            with open(tmp, "w") as f:
                json.dump({"day": self.day, "used": self.used, "month": self.month, "monthly": self.monthly}, f)
            os.replace(tmp, self.usage_file)
        except OSError:
            pass

    @property
    def enabled(self):
        return bool(self.key)

    def status(self):
        self._roll_day()
        return {"here": self.enabled, "usedToday": self.used, "dailyCap": self.daily_cap,
                "month": self.month, "usedThisMonth": dict(self.monthly), "monthlyLimits": dict(self.limits)}

    def _roll_day(self):
        t = time.gmtime(self.clock())
        d, m = time.strftime("%Y-%m-%d", t), time.strftime("%Y-%m", t)
        if d != self.day:
            self.day, self.used = d, 0
        if m != self.month:
            self.month, self.monthly = m, {}

    def _limit(self, ip):
        now = self.clock()
        h = [t for t in self.hits.get(ip, []) if now - t < 86400]
        if sum(1 for t in h if now - t < 60) >= self.per_ip_min:
            return "Too many requests from this device. Wait a minute and try again."
        if len(h) >= self.per_ip_day:
            return "This device has reached today's limit for truck routing. It resets in 24 hours."
        h.append(now)
        self.hits[ip] = h
        if len(self.hits) > 50000:                                  # forget idle addresses
            for k in [k for k, v in self.hits.items() if not v or now - v[-1] > 86400]:
                del self.hits[k]
        return None

    def handle(self, method, path, query, ip="?"):
        """(status, json-able dict or raw bytes) for a request to /api/here/<path>"""
        if path == "/status":
            return 200, self.status()
        if method != "GET":
            return 405, {"error": "read-only"}
        if not self.enabled:
            return 503, {"error": "This server has no HERE key (set HERE_API_KEY)."}
        name, _, rest = path.lstrip("/").partition("/")
        if name not in SERVICES or "/" + rest != SERVICES[name][1]:
            return 404, {"error": "not a HERE service this server passes on"}
        host, hpath = SERVICES[name]
        params = [(k, v) for k, v in urllib.parse.parse_qsl(query, keep_blank_values=True) if k.lower() != "apikey"]
        if len(query) > 12000:
            return 414, {"error": "request too long"}
        url = f"https://{host}{hpath}?{urllib.parse.urlencode(params)}"
        with self.lock:
            hit = self.cache.get(url)
            if hit and hit[0] > self.clock():
                self.cache.move_to_end(url)
                return hit[1], hit[2]
            why = self._limit(ip)
            if why:
                return 429, {"error": why}
            self._roll_day()
            line = price_line(name, params)
            if self.monthly.get(line, 0) >= self.limits.get(line, 0):
                return 429, {"error": "The truck-routing server has used this month's free HERE allowance. Clearway falls back to free routing until the 1st."}
            if self.used >= self.daily_cap:
                return 429, {"error": "The truck-routing server has reached today's limit. Clearway falls back to free routing until midnight UTC."}
            self.used += 1
            self.monthly[line] = self.monthly.get(line, 0) + 1
            self._save()
        status, body = self.fetch(url + "&apiKey=" + urllib.parse.quote(self.key))
        body = body.replace(self.key.encode(), b"***")                 # never echo the key back
        if status == 200 and name in CACHED:
            with self.lock:
                self.cache[url] = (self.clock() + CACHED[name], status, body)
                while len(self.cache) > 5000:
                    self.cache.popitem(last=False)
        return status, body


class ProxyMixin:
    """Mix into an http.server handler (with parking.ApiMixin's _cors): answers /api/here/*"""
    here_proxy = None

    def _here(self, method):
        u = urllib.parse.urlparse(self.path)
        if not u.path.startswith(PREFIX + "/") or self.here_proxy is None:
            return False
        if method == "OPTIONS":
            self.send_response(204); self._cors(); self.send_header("Access-Control-Max-Age", "86400"); self.end_headers()
            return True
        ip = (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[0].strip()
        status, out = self.here_proxy.handle(method, u.path[len(PREFIX):], u.query, ip)
        data = out if isinstance(out, (bytes, bytearray)) else json.dumps(out).encode()
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        return True
