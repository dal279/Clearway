"""
End-to-end test of the real page in headless Chromium with every outside service mocked.
Needs:  pip install playwright && playwright install chromium   and Leaflet 1.9.4 unpacked into tests/e2e/vendor/
        (npm pack leaflet@1.9.4 && tar xzf leaflet-1.9.4.tgz -C tests/e2e/vendor)
Run:    python3 tests/e2e/e2e.py            (screenshots go to tests/e2e/out/)
"""
import datetime, functools, gzip, http.server, json, math, os, re, shutil, socketserver, sys, tempfile, threading, urllib.parse
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
VENDOR = os.path.join(os.path.dirname(__file__), "vendor", "package", "dist")
OUT = os.path.join(os.path.dirname(__file__), "out")
PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000" "1f15c4890000000d49444154789c6360f8cf000000030101005b0d3a3a0000000049454e44ae426082")
fails = []


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond:
        fails.append(msg)


# ---------- mock services ----------
def line(stops, per_leg=200):
    """straight legs between stops, [lat, lng] points"""
    pts = []
    for (a, b) in zip(stops, stops[1:]):
        for i in range(per_leg + (1 if (a, b) == (stops[-2], stops[-1]) else 0)):
            t = i / per_leg
            pts.append([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
    return pts


def hav(a, b):
    r = math.pi / 180
    x = math.sin((b[0] - a[0]) * r / 2) ** 2 + math.cos(a[0] * r) * math.cos(b[0] * r) * math.sin((b[1] - a[1]) * r / 2) ** 2
    return 2 * 6371008.8 * math.asin(math.sqrt(x))


def osrm(url, speed=31.0):
    coords = urllib.parse.unquote(url.split("/driving/")[1].split("?")[0]).split(";")
    stops = [[float(c.split(",")[1]), float(c.split(",")[0])] for c in coords]
    legs, all_pts = [], []
    for k, (a, b) in enumerate(zip(stops, stops[1:])):
        pts = line([a, b], 200)
        d = sum(hav(p, q) for p, q in zip(pts, pts[1:]))
        mid = pts[len(pts) // 2]
        legs.append({"steps": [
            {"distance": d / 2, "duration": d / 2 / speed, "name": "Test Turnpike", "ref": "I 80", "maneuver": {"type": "depart", "location": [a[1], a[0]]}},
            {"distance": d / 2, "duration": d / 2 / speed, "name": "Main Street", "maneuver": {"type": "turn", "modifier": "left", "location": [mid[1], mid[0]]}},
            {"distance": 0, "duration": 0, "maneuver": {"type": "arrive", "location": [b[1], b[0]]}}]})
        all_pts += pts if not all_pts else pts[1:]
    dist = sum(hav(p, q) for p, q in zip(all_pts, all_pts[1:]))
    return {"code": "Ok", "routes": [{"distance": dist, "duration": dist / speed, "geometry": {"coordinates": [[p[1], p[0]] for p in all_pts]}, "legs": legs}]}


# Reroute scenarios: the fastest way runs straight along lat 40.0 under a 12'6" bridge at -74.5;
# the other way bends north through 40.1, -74.5 and passes nothing.
RR_A, RR_B, RR_VIA = [40.0, -75.0], [40.0, -74.0], [40.3, -74.5]
RR_BRIDGE = {"type": "way", "id": 801, "tags": {"highway": "primary", "maxheight": "12'6\"", "name": "Low Rail Bridge"},
             "geometry": [{"lat": 40.0, "lon": -74.502}, {"lat": 40.0, "lon": -74.498}]}


def osrm_one_leg(pts, speed=31.0):
    d = sum(hav(p, q) for p, q in zip(pts, pts[1:]))
    return {"distance": d, "duration": d / speed, "geometry": {"coordinates": [[p[1], p[0]] for p in pts]},
            "legs": [{"steps": [{"distance": d, "duration": d / speed, "name": "Test Road", "maneuver": {"type": "depart", "location": [pts[0][1], pts[0][0]]}},
                                {"distance": 0, "duration": 0, "maneuver": {"type": "arrive", "location": [pts[-1][1], pts[-1][0]]}}]}]}


def flex(pts):
    """HERE flexible polyline, precision 5, no third dimension"""
    alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    def uvar(u):
        out = ""
        while u >= 32:
            out += alpha[(u & 31) | 32]; u >>= 5
        return out + alpha[u]
    enc, plat, plng = uvar(1) + uvar(5), 0, 0
    for lat, lng in pts:
        la, ln = round(lat * 1e5), round(lng * 1e5)
        for dv in (la - plat, ln - plng):
            enc += uvar((dv << 1) if dv >= 0 else ((-dv << 1) - 1))
        plat, plng = la, ln
    return enc


def here_route(pts, speed=25.0):
    d = sum(hav(p, q) for p, q in zip(pts, pts[1:]))
    return {"routes": [{"sections": [{"polyline": flex(pts), "summary": {"duration": round(d / speed), "length": round(d)},
                                      "actions": [{"action": "depart", "instruction": "Head east on Test Road", "offset": 0, "length": round(d), "duration": round(d / speed)},
                                                  {"action": "arrive", "instruction": "Arrive at your destination", "offset": len(pts) - 1, "length": 0, "duration": 0}],
                                      "spans": [], "notices": []}]}]}


def here_multi(routes, speed=25.0):
    """HERE response with several routes; each: pts, toll (USD or None), violated (couldn't avoid tolls), restricted (truck notice at mid)"""
    out = []
    for r in routes:
        pts = r["pts"]; d = sum(hav(p, q) for p, q in zip(pts, pts[1:]))
        sec = {"polyline": flex(pts), "summary": {"duration": round(d / speed), "length": round(d)},
               "actions": [{"action": "depart", "instruction": "Head east", "offset": 0, "length": round(d), "duration": round(d / speed)},
                           {"action": "arrive", "instruction": "Arrive", "offset": len(pts) - 1, "length": 0, "duration": 0}],
               "spans": [{"offset": 0, "maxSpeed": 24.58}, {"offset": len(pts) // 3, "maxSpeed": 29.06}], "notices": [], "tolls": []}
        if r.get("traffic"):                                              # live traffic: a jam from 10% to 30% of the way, 9 minutes lost
            n = len(pts)
            sec["summary"]["baseDuration"] = sec["summary"]["duration"] - 540
            sec["spans"] = [{"offset": 0, "maxSpeed": 24.58, "dynamicSpeedInfo": {"trafficSpeed": 24, "baseSpeed": 25}},
                            {"offset": n // 10, "maxSpeed": 24.58, "dynamicSpeedInfo": {"trafficSpeed": 5, "baseSpeed": 25}},
                            {"offset": 3 * n // 10, "maxSpeed": 24.58, "dynamicSpeedInfo": {"trafficSpeed": 24, "baseSpeed": 25}}]
        if r.get("toll"):
            sec["tolls"] = [{"fares": [{"price": {"value": r["toll"] + 3}}, {"price": {"value": r["toll"]}}]}]   # cash, then cheaper E-ZPass
            sec["summary"]["tolls"] = {"total": {"type": "value", "currency": "USD", "value": r["toll"]}}
        if r.get("violated"):
            sec["notices"].append({"code": "violatedAvoidTollRoad", "severity": "critical", "title": "Violated avoid toll road"})
        if r.get("restricted"):
            sec["notices"].append({"code": "violatedVehicleRestriction", "severity": "critical", "title": "Violated vehicle restriction.", "details": [{"maxHeight": 380, "cause": "Low bridge"}]})
            sec["spans"] = [{"offset": 0, "maxSpeed": 24.58}, {"offset": len(pts) // 2, "maxSpeed": 24.58, "notices": [len(sec["notices"]) - 1]}]
        out.append({"sections": [sec]})
    return {"routes": out}


def way_on(pts, i, wid, tags):
    a, b = pts[i], pts[i + 1]
    return {"type": "way", "id": wid, "tags": tags, "geometry": [{"lat": a[0], "lon": a[1]}, {"lat": b[0], "lon": b[1]}]}


CLOSURE = {"location": {"shape": {"links": [{"points": [{"lat": 40.0, "lng": -74.503}, {"lat": 40.0, "lng": -74.5}, {"lat": 40.0, "lng": -74.497}]}]}},
           "incidentDetails": {"id": 4242, "roadClosed": True, "type": "construction", "description": {"value": "Route 33 bridge work, all lanes closed"}, "endTime": "2026-12-23T06:00:00Z"}}


class Mock:
    def __init__(self, scenario):
        self.scenario, self.calls, self.last_route = scenario, [], None
        self.closure = False            # is the Route 33 bridge closed right now?
        self.here_knows = False         # does the mocked HERE router already plan around the closure?
        self.tollfree = True            # tolls scenario: is there a toll-free way?
        self.restricted = False         # tolls scenario: do the toll routes break a truck restriction?

    def handle(self, route):
        req = route.request
        url = req.url
        self.calls.append(url)
        host = urllib.parse.urlparse(url).hostname or ""
        def js(body, status=200):
            route.fulfill(status=status, content_type="application/json", body=json.dumps(body), headers={"Access-Control-Allow-Origin": "*"})
        if host == "unpkg.com":
            name = url.split("/dist/")[1]
            return route.fulfill(path=os.path.join(VENDOR, name))
        if "fonts.g" in host:
            return route.fulfill(status=200, content_type="text/css", body="")
        if host == "tile.openstreetmap.org":
            return route.fulfill(status=200, content_type="image/png", body=PNG)
        if host == "tiles.openfreemap.org":                                 # the free vector map: a tiny style and the test tiles
            GL_HITS.append(url)
            cors = {"Access-Control-Allow-Origin": "*"}
            path = urllib.parse.urlparse(url).path
            if path.startswith("/styles/"):
                return route.fulfill(status=200, content_type="application/json", headers=cors, body=json.dumps({
                    "version": 8, "sources": {"openmaptiles": {"type": "vector", "url": "https://tiles.openfreemap.org/planet",
                                                              "attribution": "OpenFreeMap © OpenMapTiles Data from OpenStreetMap"}},
                    "layers": [{"id": "bg", "type": "background", "paint": {"background-color": "#f2efe9"}},
                               {"id": "roads", "type": "line", "source": "openmaptiles", "source-layer": "roads", "paint": {"line-color": "#e5a000", "line-width": 4}}]}))
            if path == "/planet":
                return route.fulfill(status=200, content_type="application/json", headers=cors,
                                     body=json.dumps({"tilejson": "3.0.0", "tiles": ["https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf"], "minzoom": 0, "maxzoom": 14}))
            m = re.search(r"/(\d+)/(\d+)/(\d+)\.pbf$", path)
            if m:
                return route.fulfill(status=200, content_type="application/x-protobuf", headers=cors, body=gzip.decompress(make_pack.tile(*map(int, m.groups()))))
            return route.fulfill(status=404, headers=cors, body="")
        if host == "photon.komoot.io" and "/reverse" in url:
            return js({"features": [{"geometry": {"coordinates": [-74.38, 40.53]}, "properties": {"name": "Amazon LGA9", "housenumber": "2170", "street": "Lincoln Highway", "city": "Edison", "state": "New Jersey"}}]})
        if host == "photon.komoot.io":
            return js({"features": [
                {"geometry": {"coordinates": [-74.172, 40.735]}, "properties": {"name": "Amazon Fulfillment Center LGA9", "housenumber": "2170", "street": "Lincoln Highway", "city": "Edison", "state": "New Jersey"}},
                {"geometry": {"coordinates": [-74.0, 40.6]}, "properties": {"name": "Amazon Hub", "city": "Somewhere", "state": "New Jersey"}}]})
        if host == "nominatim.openstreetmap.org":
            q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["q"][0]
            if "Hunts Point" in q:
                return js([{"lat": "40.81", "lon": "-73.88", "display_name": "Hunts Point, The Bronx, New York"}])
            if "Chicago" in q:
                return js([{"lat": "40.5", "lon": "-91.0", "display_name": "Test Destination, Illinois"}])
            return js([])
        if host == "router.project-osrm.org" and self.scenario == "reroute-free":
            straight, bent = line([RR_A, RR_B]), line([RR_A, RR_VIA, RR_B])
            routes = [osrm_one_leg(straight)] + ([osrm_one_leg(bent)] if "alternatives=2" in url else [])
            self.last_route = straight
            return js({"code": "Ok", "routes": routes})
        if host == "data.traffic.hereapi.com":
            return js({"results": [CLOSURE] if self.closure else []})
        if host == "router.hereapi.com" and self.scenario in ("tolls", "car"):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            o, d = [list(map(float, q[k][0].split(";")[0].split(","))) for k in ("origin", "destination")]
            straight, middle, north = line([o, d]), line([o, [40.12, -74.5], d]), line([o, RR_VIA, d])
            feats = q.get("avoid[features]", [""])[0]
            if "avoid[areas]" in q:
                routes = [{"pts": north}]
            elif "tollRoad" in feats:
                routes = [{"pts": north}] if self.tollfree else [{"pts": straight, "toll": 18.5, "violated": True, "restricted": self.restricted}]
            else:
                routes = [{"pts": straight, "toll": 18.5, "restricted": self.restricted, "traffic": self.scenario == "car"}, {"pts": middle, "toll": 6.25, "restricted": self.restricted}][:1 + int(q.get("alternatives", ["0"])[0])]
            self.last_route = routes[0]["pts"]
            return js(here_multi(routes))
        if host.endswith("hereapi.com") and self.scenario in ("reroute-here", "closure"):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            o, d = [list(map(float, q[k][0].split(";")[0].split(","))) for k in ("origin", "destination")]
            detour = "avoid[areas]" in q or (self.here_knows and self.closure and q.get("departureTime") != ["any"])
            pts = line([o, RR_VIA, d]) if detour else line([o, d])
            self.last_route = pts
            return js(here_route(pts))
        if host == "router.project-osrm.org":
            body = osrm(url)
            self.last_route = [[c[1], c[0]] for c in body["routes"][0]["geometry"]["coordinates"]]
            if (url.split("?")[0].count(";") >= 2 and "waypoints=" not in url) or not getattr(self, "full_route", None):
                self.full_route = self.last_route                               # restrictions sit at fixed places on the whole trip
            return js(body)
        if host.endswith("interpreter") or "/interpreter" in url:
            data = urllib.parse.unquote_plus((req.post_data or "")[5:])
            if self.scenario == "overpass-down":
                return js({"remark": "bad"}, 400)
            pts = self.last_route
            if self.scenario == "parking" and 'rest_area' in data:              # two rest areas beside the route
                return js({"elements": [{"type": "way", "id": 7001, "center": {"lat": pts[40][0] + 0.002, "lon": pts[40][1]}, "tags": {"highway": "rest_area", "name": "Delaware Valley Rest Area"}},
                                        {"type": "node", "id": 7002, "lat": pts[120][0] + 0.002, "lon": pts[120][1], "tags": {"amenity": "parking", "hgv": "designated", "name": "Truck Lot 9"}}]})
            if self.scenario in ("offroute", "closure", "offline", "tolls", "car", "places", "parking") and '"amenity"="fuel"' not in data:
                return js({"elements": []})
            if self.scenario.startswith("reroute") and '"amenity"="fuel"' not in data:
                return js({"elements": [RR_BRIDGE]})
            if '"amenity"="fuel"' in data:                                     # truck-stop search for the HOS plan
                if self.scenario == "reroute-free":                             # truck stops on both the blocked road and the detour
                    pts = line([RR_A, RR_B]) + line([RR_A, RR_VIA, RR_B])
                els = []
                for k, i in enumerate(range(10, len(pts) - 10, 15)):
                    els.append({"type": "node", "id": 9000 + k, "lat": pts[i][0] + 0.003, "lon": pts[i][1], "tags": {"amenity": "fuel", "hgv": "yes", "name": f"Pilot Travel Center #{k}"}})
                return js({"elements": els})
            if self.scenario == "short":
                pts = self.full_route
                return js({"elements": [way_on(pts, 60, 501, {"highway": "primary", "maxheight": "13'8\"", "name": "Old Rail Underpass"}),
                                        way_on(pts, 205, 502, {"highway": "secondary", "hgv": "destination", "name": "Bay Parkway"}),
                                        way_on(pts, 140, 503, {"highway": "primary", "maxweight": "40", "bridge": "yes"}),
                                        {"type": "way", "id": 504, "tags": {"highway": "primary", "incline": "7%", "name": "Watchung Grade"},
                                         "geometry": [{"lat": a, "lon": b} for a, b in pts[110:124]]},
                                        {"type": "node", "id": 505, "lat": pts[330][0], "lon": pts[330][1], "tags": {"railway": "level_crossing"}},
                                        {"type": "node", "id": 506, "lat": pts[360][0], "lon": pts[360][1], "tags": {"highway": "traffic_signals"}},
                                        {"type": "node", "id": 507, "lat": pts[385][0], "lon": pts[385][1], "tags": {"highway": "stop"}},
                                        {"type": "way", "id": 508, "tags": {"highway": "primary", "oneway": "yes", "turn:lanes": "left|through|through"},     # lanes before the left turn
                                         "geometry": [{"lat": a, "lon": b} for a, b in pts[92:100]]}]})
            if self.scenario == "no-route":                                   # every way the free router finds crosses a no-trucks road
                pts = self.last_route
                return js({"elements": [way_on(pts, len(pts) // 2, 901, {"highway": "secondary", "hgv": "no", "name": "Ferry Street"})]})
            # long scenario: the uncovered stretch has a truck ban at about -80.0
            i = min(range(len(pts)), key=lambda j: abs(pts[j][1] - -80.0))
            return js({"elements": [way_on(pts, i, 601, {"highway": "primary", "maxweight": "37", "name": "Ridge Parkway"})]})
        if host == "api.open-meteo.com":                                   # windy in the short scenario, calm elsewhere
            q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            n = len(q["latitude"][0].split(","))
            t0 = datetime.datetime.now(datetime.timezone.utc).replace(minute=0, second=0, microsecond=0) - datetime.timedelta(hours=2)
            times = [(t0 + datetime.timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(170)]
            gust = 48 if self.scenario == "short" else 12
            one = {"hourly": {"time": times, "wind_gusts_10m": [gust] * 170, "wind_speed_10m": [20] * 170, "temperature_2m": [45] * 170,
                              "precipitation": [0] * 170, "snowfall": [0] * 170, "weather_code": [3] * 170, "visibility": [20000] * 170}}
            return js([one] * n if n > 1 else one)
        if host == "api.weather.gov":
            now = datetime.datetime.now(datetime.timezone.utc)
            feats = [{"properties": {"id": "nws-1", "event": "High Wind Warning", "headline": "High Wind Warning until tomorrow", "areaDesc": "Middlesex; Union",
                                     "severity": "Severe", "status": "Actual", "onset": (now - datetime.timedelta(hours=1)).isoformat(), "ends": (now + datetime.timedelta(days=2)).isoformat()}}] if self.scenario == "short" else []
            return js({"features": feats})
        if host.endswith("hereapi.com") or host == "api.openrouteservice.org":
            return js({"error": "not expected in this test"}, 500)
        return route.continue_()


# ---------- the app, served from a temp copy (with optional offline data) ----------
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.dirname(__file__))
import make_pack  # noqa: E402  (test vector tiles, also served as the fake OpenFreeMap)
from serve import RangeHandler, parking, here_proxy  # noqa: E402  (the same server users run, parking reports and HERE key server included)
PACK_HITS = []
GL_HITS = []


SERVER_KEY_CALLS = []


def fake_here_upstream(url, timeout=25):
    """What HERE answers the Clearway server (the real server code runs; only HERE itself is faked)"""
    SERVER_KEY_CALLS.append(url)
    u = urllib.parse.urlparse(url); q = urllib.parse.parse_qs(u.query)
    if u.hostname == "router.hereapi.com" and "destination" not in q: print("  fake HERE got:", url[:300])
    if u.hostname == "router.hereapi.com":
        o, d = [list(map(float, q[k][0].split(";")[0].split(","))) for k in ("origin", "destination")]
        return 200, json.dumps(here_route(line([o, d]))).encode()
    if u.hostname == "data.traffic.hereapi.com":
        return 200, b'{"results": []}'
    return 200, b'{"items": []}'


def serve(app_dir, here_key=None):
    class Quiet(RangeHandler):
        def log_message(self, *a):
            pass

        def send_head(self):
            if self.path.endswith(".pmtiles") and self.command == "GET":
                PACK_HITS.append(self.headers.get("Range"))
            return super().send_head()
    Quiet.parking_store = parking.ParkingStore(":memory:")            # the real parking reports server, fresh for each run
    SERVER_KEY_CALLS.clear()
    Quiet.here_proxy = here_proxy.HereProxy(key=here_key, fetch=fake_here_upstream, usage_file="",
                                            limits=here_proxy.monthly_limits("truck=0") if here_key == "used-up" else None) if here_key else None
    handler = functools.partial(Quiet, directory=app_dir)
    srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/"


def app_copy(with_data, pack=False):
    d = tempfile.mkdtemp()
    shutil.copytree(os.path.join(ROOT, "vendor"), os.path.join(d, "vendor"))
    if pack:
        import make_pack
        os.makedirs(os.path.join(d, "data", "map"))
        make_pack.main(os.path.join(d, "data", "map", "clearway.pmtiles"))
    for name in ("index.html", "styles.css", "manifest.webmanifest", "sw.js"):
        shutil.copy(os.path.join(ROOT, name), d)
    shutil.copytree(os.path.join(ROOT, "js"), os.path.join(d, "js"))
    shutil.copytree(os.path.join(ROOT, "icons"), os.path.join(d, "icons"))
    if with_data:
        os.makedirs(os.path.join(d, "data", "osm")); os.makedirs(os.path.join(d, "data", "clearances"))
        nj = [[38.9, -75.6], [38.9, -73.9], [41.4, -73.9], [41.4, -75.6]]
        json.dump({"v": 1, "built": "2026-12-22", "states": {"NJ": {"file": "NJ.json", "bbox": [38.9, -75.6, 41.4, -73.9], "poly": [nj]}}}, open(os.path.join(d, "data/osm/index.json"), "w"))
        # route runs along lat 40.5 from -74.4 west: a 13'0" bridge at -74.8 (inside NJ)
        json.dump({"cols": ["id", "k", "lat", "lng", "t", "g"], "rows": [[701, "w", 40.5, -74.8, {"maxheight": "13'8\"", "name": "Canal Bridge", "bridge": "yes"}, [40.5, -74.795, 40.5, -74.805]],
                                                                          [702, "p", 40.5008, -75.1, {"amenity": "weigh_station", "name": "Delaware Valley Weigh Station"}, None],
                                                                          [703, "p", 40.5005, -75.3, {"amenity": "weighbridge", "name": "Gravel Pit Scale"}, None]]},
                  open(os.path.join(d, "data/osm/NJ.json"), "w"))
        json.dump({"built": "2026-12-22", "states": {"PA": {"file": "PA.json", "n": 1, "bbox": [39.7, -80.6, 42.3, -74.6]}}}, open(os.path.join(d, "data/clearances/index.json"), "w"))
        json.dump({"v": 2, "cols": ["id", "lat", "lng", "k", "v", "h", "lr", "ll", "under", "over", "yr", "ps", "or", "pb", "wt"],
                   "rows": [["PA-0001", 40.5, -77.0, "K", None, None, None, None, "CREEK", "OLD MILL RD", "1921", "K", None, "0", None]]},
                  open(os.path.join(d, "data/clearances/PA.json"), "w"))
    return d


def run(p, scenario):
    print(f"\n== {scenario} ==")
    mock = Mock(scenario)
    srv, base = serve(app_copy(scenario == "long", pack=scenario == "offline"), here_key={"server-here": "server-secret-key", "server-used-up": "used-up"}.get(scenario))
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1400, "height": 1000}, service_workers="block", accept_downloads=True,
                              geolocation={"latitude": 40.5279, "longitude": -74.381})
    ctx.grant_permissions(["clipboard-read", "clipboard-write", "geolocation"], origin=base.rstrip("/"))
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    ctx.route("**/*", lambda r: mock.handle(r) if not r.request.url.startswith(base) else r.continue_())
    if scenario == "car":                                                # pretend to be the native app: record what the car screen gets
        page.add_init_script("""
          window.__car = { updates: [], alerts: [], listeners: {}, fix: null };
          window.Capacitor = { isNativePlatform: () => true, Plugins: {
            CarNav: { update: async p => { __car.updates.push(p); }, alert: async a => { __car.alerts.push(a); }, addListener: (ev, fn) => { __car.listeners[ev] = fn; } },
            BackgroundGeolocation: { addWatcher: async (o, cb) => { __car.opts = o; __car.fix = (lat, lng, mph) => cb({ latitude: lat, longitude: lng, accuracy: 8, speed: mph * 0.44704, bearing: 90 }); return 'w1'; },
                                     removeWatcher: async () => { __car.removed = true; } } } };""")
    page.add_init_script("window.__said = []; try { speechSynthesis.speak = u => __said.push(u.text); } catch (e) {}")
    if scenario == "places":                                             # a saved customer, as if starred earlier
        page.add_init_script("if (!localStorage.getItem('cw.places')) localStorage.setItem('cw.places', JSON.stringify([{ label: 'Acme DC', lat: 40.0, lng: -74.0 }]))")
        page.add_init_script("navigator.getBattery = async () => ({ level: 0.15, charging: false, addEventListener() {} })")   # a phone at 15%
    if scenario in ("reroute-here", "closure", "tolls", "car"):          # a saved HERE key, as if typed into Settings
        page.add_init_script("localStorage.setItem('cw.hereKey', JSON.stringify('test-key'))")
    page.goto(base)
    page.wait_for_selector("#stopList .stop-row input")
    check(page.locator("#stopList .stop-row").count() == 2, "starts with From and To")
    frm, to = page.locator("#stopList input").nth(0), page.locator("#stopList input").nth(1)

    if scenario == "short":
        page.click("#myLoc")
        page.wait_for_function("() => document.querySelector('#stopList input').value.startsWith('Near ')", timeout=5000)
        check(frm.input_value() == "Near Amazon LGA9, 2170 Lincoln Highway, Edison, New Jersey" and frm.get_attribute("data-lat") == "40.5279", "start from my location fills a readable address")
        frm.fill(""); frm.type("amazon edi", delay=20)
        page.wait_for_selector(".suggest li", timeout=4000)
        check("Amazon Fulfillment Center LGA9" in page.locator(".suggest").first.inner_text(), "suggestions appear while typing")
        frm.press("ArrowDown"); frm.press("Enter")
        check(frm.get_attribute("data-lat") == "40.735", "choosing a suggestion stores its position")
        check(frm.input_value().startswith("Amazon Fulfillment Center LGA9, 2170 Lincoln Highway"), "suggestion label fills the box")
        page.click("#addStop")
        check(page.locator("#stopList .stop-row").count() == 3 and page.locator("#stopList label").nth(1).inner_text() == "Stop 1", "adding a stop puts it before the destination")
        page.locator("#stopList input").nth(1).fill("40.7, -74.0")
        page.locator("#stopList input").last.fill("Hunts Point, Bronx, NY")
    elif scenario == "long":
        frm.fill("40.5, -74.4"); to.fill("Chicago test destination")
    elif scenario == "car":
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
    elif scenario == "tolls":
        page.select_option("#tollPref", "avoid")
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
    elif scenario in ("closure", "offline"):
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
    elif scenario == "offroute":
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
        page.click("#addStop")
        page.locator("#stopList input").nth(1).fill("40.0, -74.5")
    elif scenario in ("no-route", "parking", "server-here", "server-used-up"):
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
    elif scenario == "places":
        page.locator("details:has(#savedPlaces) > summary").click()
        page.click("#savedPlaces .edit")
        page.fill("#savedPlaces textarea", "Gate 3 after 6 PM. Check in at the guard shack.")
        page.click("#savedPlaces .save")
        check(page.evaluate("JSON.parse(localStorage.getItem('cw.places'))[0].note").startswith("Gate 3"), "notes are saved with the place")
        page.click("#savedPlaces .edit"); page.click("#savedPlaces .pin")
        check("Tap the truck entrance" in page.inner_text("#banner"), "asks to tap the truck entrance on the map")
        page.wait_for_timeout(400)
        box = page.locator("#map").bounding_box()
        page.mouse.click(box["x"] + box["width"] / 2 + 60, box["y"] + box["height"] / 2 - 40)
        ent = page.evaluate("JSON.parse(localStorage.getItem('cw.places'))[0].entrance")
        print("  entrance:", ent)
        check(ent and abs(ent["lat"] - 40.0) < 0.01 and ent["lng"] > -74.0, "tapping the map saves the truck entrance")
        check("truck entrance" in page.inner_text("#savedPlaces"), "the place shows it has a truck entrance")
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
    elif scenario.startswith("reroute"):
        if scenario == "reroute-here":
            page.locator("details:has(#osmCheck)").evaluate("e => e.open = true")
            page.check("#osmCheck")                                      # bridge data comes from the map check here
        frm.fill("40.0, -75.0"); to.fill("40.0, -74.0")
    else:
        frm.fill("40.735, -74.172"); to.fill("40.81, -73.88")

    page.click("#planBtn")
    if scenario == "no-route":
        page.wait_for_function("() => !document.querySelector('#planBtn').disabled && document.querySelector('#status').textContent.includes('No route')", timeout=60000)
        status = page.inner_text("#status")
        print("  status:", status)
        check(status.startswith("No route your truck is allowed on was found") and "Ferry Street" in status and "HERE key" in status, "status says no legal route was found, what blocks it, and what to try")
        check(page.is_hidden("#results") and page.evaluate("clearway.state.route") is None, "no route is drawn or offered")
        check(page.locator(".leaflet-overlay-pane path").count() == 0, "no route line on the map")
        check(page.locator(".sign.t-ban").count() >= 1, "the no-trucks road is marked on the map")
        check(any("waypoints=" in u for u in mock.calls), "the free router was asked to go around through a side point")
        real_errors = [e for e in errors if "favicon" not in e and "404 (File not found)" not in e]
        check(not real_errors, "no script errors" + (": " + "; ".join(real_errors[:3]) if real_errors else ""))
        page.screenshot(path=os.path.join(OUT, "no-route.png"))
        browser.close(); srv.shutdown()
        return
    try:
        page.wait_for_selector("#results:not([hidden])", timeout=20000)
    except Exception:
        print("  status at timeout:", page.inner_text("#status"), "| errors:", errors[:3]); raise
    page.wait_for_function("() => !document.querySelector('#planBtn').disabled", timeout=60000)
    status = page.inner_text("#status")
    print("  status:", status)
    haz = page.inner_text("#hazList")
    # every planned route gets a weather check and a fuel plan
    if scenario not in ("overpass-down",):
        page.wait_for_function("() => !document.querySelector('#wxStatus').textContent.startsWith('Checking')", timeout=15000)
        wx = page.inner_text("#wxCard")
        if scenario == "short":
            check("Gusts to 48 mph: risky with a light or empty trailer" in wx and "High Wind Warning" in wx, "windy forecast and the weather service's wind warning are listed")
            check(page.locator("#wxList li.lvl-strike").count() >= 2, "both count as serious")
        else:
            check("No strong wind, snow, ice, storms or fog expected" in wx, "calm weather says so")
        check(any("api.open-meteo.com" in u and "wind_gusts_10m" in u for u in mock.calls), "forecast asked for wind gusts along the route")
    check("gallons of diesel" in page.inner_text("#fuelSummary"), "fuel plan shows how much diesel the trip burns")

    if scenario == "server-here":
        check(page.evaluate("localStorage.getItem('cw.hereKey')") in (None, '""', ""), "this phone has no HERE key of its own")
        check(page.evaluate("clearway.state.route.engine") == "here", "the route is HERE truck routing anyway, through the Clearway server")
        check(any("/v8/routes" in u for u in SERVER_KEY_CALLS) and all("apiKey=server-secret-key" in u for u in SERVER_KEY_CALLS), "the server added its own key when it asked HERE")
        check(not any("hereapi.com" in u for u in mock.calls), "the phone never talked to HERE directly")
        check(not any("server-secret-key" in u for u in mock.calls), "the key never appeared in anything the phone sent")
        page.locator("details:has(#serverNote) > summary").click()
        check("through the Clearway server" in page.inner_text("#serverNote"), "Settings says truck routing comes from the server")
        check("HERE truck routing" in page.inner_text("#results"), "the results say HERE truck routing")

    if scenario == "server-used-up":
        check(page.evaluate("clearway.state.route.engine") == "osrm", "out of free HERE allowance: the route still comes, from free routing")
        check("isn't available right now" in page.inner_text("#results"), "and the results say why it isn't truck routing")
        check(not any("/v8/routes" in u for u in SERVER_KEY_CALLS), "the server didn't ask HERE past the limit")

    if scenario == "parking":
        page.click("#findCard .chip[data-cat=parking]")
        page.wait_for_function("() => document.querySelectorAll('#findList .pk').length === 2 && ![...document.querySelectorAll('#findList .pk')].some(p => p.textContent.includes('Checking'))", timeout=15000)
        first = page.locator("#findList li").nth(0)
        check("No one checked in" in first.inner_text() and "Delaware Valley Rest Area" in first.inner_text(), "each rest area shows its parking report (none yet)")
        loc = mock.last_route[40]
        ctx.set_geolocation({"latitude": loc[0] + 0.03, "longitude": loc[1]})       # about 2 miles away
        first.locator(".park").click()
        check(first.locator(".rate").is_visible() and first.locator(".rate [data-busy]").count() == 5, "I'm parked here asks how busy it is, 1 to 5")
        first.locator(".rate [data-busy='4']").click()
        try: page.wait_for_function("() => (document.querySelector('#findList li .pk')?.textContent || '').includes('mi away')", timeout=8000)
        except Exception: print("  pk:", page.inner_text("#findList li .pk"), "| status:", page.inner_text("#status")); raise
        check(True, "checking in from miles away is refused, with how far you are")
        ctx.set_geolocation({"latitude": loc[0] + 0.002, "longitude": loc[1]})      # at the rest area
        first.locator(".rate [data-busy='4']").click()
        try: page.wait_for_function("() => /1 driver parked now · Nearly full \\(4\\/5, 1 report/.test((document.querySelector('#findList li .pk')?.textContent || ''))", timeout=8000)
        except Exception: print("  pk2:", page.inner_text("#findList li .pk"), "| status:", page.inner_text("#status")); raise
        check(True, "checking in counts you and your rating shows right away")
        check(page.is_visible("#parkedBar") and "Delaware Valley Rest Area" in page.inner_text("#parkedBar"), "a bar shows where you're checked in")
        # another driver, another phone, says it's packed
        page.evaluate("""p => fetch('/api/parking/checkin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'second-phone-0123456789', busy: 5, lat: p[0], lng: p[1], place: { id: 'way/7001', name: 'x', lat: p[0], lng: p[1] } }) })""", [loc[0] + 0.002, loc[1]])
        page.click("#findCard .chip[data-cat=parking]")
        page.wait_for_function("() => (document.querySelector('#findList li .pk')?.textContent || '').includes('2 drivers parked now')", timeout=8000)
        txt = page.inner_text("#findList li .pk")
        print("  report:", txt)
        check("4.5/5, 2 reports" in txt and page.get_attribute("#findList li .pk", "data-level") == "full", "two drivers: the tally and the average rating, colored as nearly full")
        check(page.locator("#findList li").nth(1).locator(".pk").inner_text().startswith("🅿 No one checked in"), "the other lot has its own count")
        page.click("#parkedBar [data-busy='2']")
        page.wait_for_function("() => document.querySelector('#parkedBar').textContent.includes('Some room')", timeout=8000)
        check(page.evaluate("JSON.parse(localStorage.getItem('cw.parked')).busy") == 2, "you can update how busy it is while parked")
        page.click("#parkedBar .leave")
        page.wait_for_timeout(500)
        check(page.is_hidden("#parkedBar"), "Leaving checks you out")
        page.click("#findCard .chip[data-cat=parking]")
        page.wait_for_function("() => (document.querySelector('#findList li .pk')?.textContent || '').includes('1 driver parked now')", timeout=8000)
        check(True, "after you leave, only the other driver is counted")
        # check in again, then drive away: checked out by itself
        first = page.locator("#findList li").nth(0)
        first.locator(".park").click(); first.locator(".rate [data-busy='3']").click()
        page.wait_for_function("() => !!localStorage.getItem('cw.parked') && localStorage.getItem('cw.parked') !== 'null'", timeout=8000)
        ctx.set_geolocation({"latitude": mock.last_route[160][0], "longitude": mock.last_route[160][1]})
        page.click("#gpsBtn")
        page.wait_for_function("() => localStorage.getItem('cw.parked') === 'null'", timeout=10000)
        check(True, "driving off checks you out by itself")
        page.click("#stopBtn") if page.is_visible("#stopBtn") else page.click("#dbStop")
        page.locator("details:has(#parkingApi) > summary").click()
        check("connected" in page.inner_text("#parkingNote"), "Settings shows the parking server is connected")
        page.screenshot(path=os.path.join(OUT, "parking.png"))

    if scenario == "places":
        last = page.evaluate("clearway.state.stops.at(-1)")
        check(last.get("entrance") and abs(last["lng"] - -74.0) > 1e-4 and last["label"] == "Acme DC", "the trip ends at the saved truck entrance (shown by its saved name), not the address")
        end = page.evaluate("clearway.state.route.coords.at(-1)")
        check(abs(end[0] - last["lat"]) < 1e-4 and abs(end[1] - last["lng"]) < 1e-4, "the route line ends at the entrance")
        check(page.is_visible("#stopNotes") and "Gate 3 after 6 PM" in page.inner_text("#stopNotes") and "truck entrance" in page.inner_text("#stopNotes"), "the stop's notes and entrance show with the route")
        check("No fill-up needed" in page.inner_text("#fuelSummary"), "a short trip on a full tank needs no fuel")
        page.locator("#fuelCard details > summary").click()
        page.fill("#f-fuelPct", "20")
        page.wait_for_function("() => document.querySelector('#fuelList').textContent.includes('Fuel before you leave')")
        check(page.evaluate("JSON.parse(localStorage.getItem('cw.fuel')).fuelPct") == 20, "fuel settings are saved")
        page.click("#fuelList button[data-fuel]")
        try: page.wait_for_function("() => /in the first 10 miles/.test(document.querySelector('#findStatus').textContent)", timeout=10000)
        except Exception: print("  find status:", page.inner_text("#findStatus")); raise
        check(page.locator("#findList li").count() >= 1, "Find diesel lists stations before the fill-up point")
        near = page.evaluate("(() => { const R = clearway.state.route, a = R.distance - 1500, i = R.cum.findIndex(c => c > a), f = (a - R.cum[i - 1]) / (R.cum[i] - R.cum[i - 1]); return [0, 1].map(k => R.coords[i - 1][k] + (R.coords[i][k] - R.coords[i - 1][k]) * f); })()")
        ctx.set_geolocation({"latitude": near[0], "longitude": near[1]})
        page.click("#gpsBtn")
        page.wait_for_function("() => document.body.classList.contains('saver')", timeout=5000)
        check("battery saver is on" in page.inner_text("#status") and page.get_attribute("#dbSaver", "aria-pressed") == "true", "low battery turns battery saver on by itself, and says so")
        check(page.evaluate("getComputedStyle(document.querySelector('#map')).visibility") == "hidden", "battery saver hides the map")
        center0 = page.evaluate("[clearway.map.getCenter().lat, clearway.map.getCenter().lng]")
        page.wait_for_function("() => document.querySelector('#banner').textContent.includes('Gate 3')", timeout=10000)
        check(page.evaluate("[clearway.map.getCenter().lat, clearway.map.getCenter().lng]") == center0, "with the map hidden, GPS updates don't move or redraw it")
        check(page.is_visible("#banner") and page.is_visible("#driveBar"), "directions and the drive bar stay on screen")
        check(True, "approaching the stop shows its notes on the drive banner")
        close = page.evaluate("(() => { const R = clearway.state.route, a = R.distance - 300, i = R.cum.findIndex(c => c > a), f = (a - R.cum[i - 1]) / (R.cum[i] - R.cum[i - 1]); return [0, 1].map(k => R.coords[i - 1][k] + (R.coords[i][k] - R.coords[i - 1][k]) * f); })()")
        ctx.set_geolocation({"latitude": close[0], "longitude": close[1]})
        try: page.wait_for_function("() => __said.some(t => /^In a quarter mile, arrive/.test(t))", timeout=10000)
        except Exception: print("  said:", page.evaluate("__said"), "banner:", page.inner_text("#banner"), "steps:", page.evaluate("clearway.state.route.steps.map(s => [s.man, Math.round(s.along), s.text])"), "dist:", page.evaluate("clearway.state.route.distance"), "last:", page.evaluate("clearway.state.drive && clearway.state.drive.lastAlong")); raise
        check(True, "the turn is spoken a quarter mile ahead")
        page.click("#dbSaver")
        page.wait_for_timeout(200)
        check(not page.evaluate("document.body.classList.contains('saver')") and page.evaluate("getComputedStyle(document.querySelector('#map')).visibility") == "visible", "🔋 brings the map back")
        pt = page.evaluate(f"(() => {{ const p = clearway.map.latLngToContainerPoint([{close[0]}, {close[1]}]), s = clearway.map.getSize(); return [p.x / s.x, p.y / s.y]; }})()")
        check(0.2 < pt[0] < 0.8 and 0.2 < pt[1] < 0.8, f"the map comes back following the truck (truck at {pt[0]:.2f}, {pt[1]:.2f} of the screen)")
        page.click("#dbSaver"); page.wait_for_timeout(100)
        check(page.evaluate("document.body.classList.contains('saver')"), "and 🔋 turns battery saver back on")
        page.screenshot(path=os.path.join(OUT, "saver.png"))
        page.click("#stopBtn")

    if scenario == "short":
        notes = page.inner_text("#notesCard")
        check("1 steep grade" in notes and "1 railroad crossing" in notes, "the grade and the railroad crossing are listed")
        page.locator("#notesBox > summary").click()
        check("7% upgrade" in page.inner_text("#notesList") and "Watchung Grade" in page.inner_text("#notesList"), "the grade reads uphill, with its name")
        check(page.locator(".leaflet-marker-pane .note-ico").count() >= 2, "grade and crossing are marked on the map")
        osrm_url = next(u for u in mock.calls if "project-osrm" in u)
        check(osrm_url.count(";") == 2, "OSRM asked for a 3-stop route")
        check("Inside your buffer" in haz and "Local deliveries only" in haz, "tight-height and local-deliveries warnings listed")
        check("40 T" not in haz, "a weight limit the truck is under isn't listed")
        check(page.inner_text("#sumRisk") == "2", "summary counts 2 warnings")
        page.wait_for_function("() => clearway.state.mapMode", timeout=8000)
        print("  map:", page.evaluate("clearway.state.mapMode"), "· vector tiles fetched:", len([u for u in GL_HITS if u.endswith(".pbf")]))
        check(page.evaluate("clearway.state.mapMode") == "gl" and not page.evaluate("clearway.map.hasLayer(clearway.osmLayer)"), "the low-data map (OpenFreeMap) is used, with nothing to set up")
        page.wait_for_function("() => document.querySelector('.leaflet-gl-layer canvas')", timeout=8000)
        check(any(u.endswith(".pbf") for u in GL_HITS) and "OpenFreeMap" in page.text_content("#mapNote"), "its vector tiles load, and Settings says which map is in use")
        check(page.locator(".leaflet-tile-pane img[src*='tile.openstreetmap.org']").count() == 0, "no picture tiles are downloaded")
        check("OpenFreeMap" in page.text_content(".leaflet-control-attribution") and "OpenStreetMap" in page.text_content(".leaflet-control-attribution"), "the map credits OpenFreeMap and OpenStreetMap")
        page.wait_for_function("() => clearway.glMap() && clearway.glMap().loaded()", timeout=10000)
        page.evaluate("clearway.map.setView([40.0, -74.5], 12, { animate: false })")
        page.wait_for_function("() => clearway.glMap().loaded() && clearway.glMap().querySourceFeatures('openmaptiles', { sourceLayer: 'roads' }).length > 0", timeout=15000)
        page.wait_for_timeout(1500)
        page.locator("#mapwrap").screenshot(path=os.path.join(OUT, "vector-map.png"))
        check(True, "the vector map loads and reads the road from its tiles")
        check(page.locator("#gpsBtn.start").is_visible() and "Start navigation" in page.inner_text("#gpsBtn"), "a big Start navigation button")
        check(page.locator("#startFab").is_visible(), "and a Start button on the map")
        check("Live traffic comes with HERE truck routing" in page.inner_text("#sumTraffic"), "free routing says it has no live traffic")
        check(page.evaluate("clearway.state.controls.map(c => c.type).join()") == "signal,stop", "the traffic light and the stop sign are on the route")
        check(page.evaluate("clearway.state.route.steps.filter(s => s.lanes).map(s => s.lanes.map(l => l.use ? 1 : 0).join('')).join()") == "100", "the left turn knows to use the left lane")
        steps = page.text_content("#steps")
        check("Turn left onto Main Street" in steps and "I-80 (Test Turnpike)" in steps, "directions use route numbers")
        check("No required breaks" in page.inner_text("#planSummary"), "short trip needs no HOS break")
        page.click("#hazList button >> nth=0")
        page.wait_for_selector(".leaflet-popup-content")
        check("Old Rail Underpass" in page.inner_text(".leaflet-popup-content"), "clicking a warning opens its map popup")
        # accessibility: no serious or critical WCAG 2.1 A/AA problems with every panel open and all limits shown
        page.check("#showOk")
        for d in page.locator("details").all():
            d.evaluate("e => e.open = true")
        page.wait_for_timeout(300)
        page.add_script_tag(path=os.path.join(os.path.dirname(__file__), "vendor", "axe.min.js"))
        for pref, look in (("night", "dark"), ("day", "light")):           # both looks pass the same contrast rules
            page.check(f"input[name=theme][value={pref}]", force=True)
            page.wait_for_function(f"() => document.documentElement.dataset.theme === '{look}'")
            check(page.evaluate("JSON.parse(localStorage.getItem('cw.theme'))") == pref, f"'{pref}' look is saved")
            res = page.evaluate("axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa'] } })")
            bad = [f"{v['id']} ({len(v['nodes'])}: {v['nodes'][0]['target']})" for v in res["violations"] if v["impact"] in ("serious", "critical")]
            check(not bad, f"accessibility scan clean in the {look} look" + (": " + "; ".join(bad) if bad else ""))
            page.screenshot(path=os.path.join(OUT, f"look-{look}.png"))
            page.locator("#results").screenshot(path=os.path.join(OUT, f"results-{look}.png"))
        check("Dark all the time" in page.inner_text("#themeNote") or "Light all the time" in page.inner_text("#themeNote"), "the setting explains itself")
        page.check("input[name=theme][value=auto]", force=True)
        check("sunset" in page.inner_text("#themeNote"), "auto says it follows sunset and sunrise")
        page.uncheck("#showOk")
        page.click("#copyBtn")
        page.wait_for_function("() => document.querySelector('#status').textContent.includes('copied')")
        clip = page.evaluate("navigator.clipboard.readText()")
        check("Clearway Truck GPS trip:" in clip and "13′8″" in clip and "Posted signs always win" in clip, "trip summary copied")
        with page.expect_download() as dl:
            page.click("#gpxBtn")
        gpx = open(dl.value.path()).read()
        print("  gpx waypoints:", re.findall(r"<name>([^<]*)</name>", gpx))
        check(gpx.count("<wpt") == 5 and "<trkpt" in gpx and "Old Rail Underpass" not in gpx and "13′8″" in gpx, "GPX has 3 stops + 2 warnings and the track")
        page.evaluate("""() => { window.__seen = { lanes: false, light: false, stop: false };
          new MutationObserver(() => { const b = document.querySelector('#banner');
            if (b.querySelector('.lane-strip .lane.use path.on')) __seen.lanes = true;
            if (/Traffic light in/.test(b.textContent)) __seen.light = true;
            if (/Stop sign in/.test(b.textContent)) __seen.stop = true; }).observe(document.querySelector('#banner'), { childList: true, subtree: true, characterData: true }); }""")
        page.click("#simBtn")
        page.wait_for_selector("#banner:not([hidden])", timeout=5000)
        check(page.locator("#stopBtn").is_visible(), "simulation runs with a Stop button")
        check(page.locator("#startFab").is_hidden(), "the map's Start button goes away while driving")
        page.wait_for_function("() => document.body.classList.contains('rotated')", timeout=5000)
        rot = page.evaluate("""() => { const m = document.querySelector('#map'), w = document.querySelector('#mapwrap').getBoundingClientRect(), r = m.getBoundingClientRect();
            return { t: m.style.transform, b: getComputedStyle(document.documentElement).getPropertyValue('--bearing'), side: m.offsetWidth, diag: Math.hypot(w.width, w.height),
                     sign: getComputedStyle(document.querySelector('.leaflet-marker-icon.clr > .sign')).rotate, attr: document.querySelector('#rotAttr').textContent }; }""")
        print("  rotation:", rot)
        check(rot["t"].startswith("rotate(-") and rot["side"] >= rot["diag"], "heading-up: the map turns, and is big enough to cover the screen at any angle")
        check(abs(float(rot["sign"].replace("deg", "")) - float(rot["b"].strip().replace("deg", ""))) < 0.01, "warning signs on the map are turned back so they read upright")
        check("OpenStreetMap" in rot["attr"], "the map credits stay on screen")
        check(page.locator("#compassBtn").is_visible(), "a compass button while driving")
        page.click("#compassBtn")
        page.wait_for_function("() => !document.body.classList.contains('rotated')", timeout=3000)
        check(page.evaluate("document.querySelector('#map').style.transform") == "" and page.evaluate("localStorage.getItem('cw.mapTurn')") == '"north"', "the compass switches to north up, and remembers it")
        page.click("#compassBtn")
        page.wait_for_function("() => document.body.classList.contains('rotated')", timeout=5000)
        check(True, "and back to heading up")
        spot = "(() => { const r = document.querySelectorAll('.leaflet-marker-icon .dot')[1].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()"
        page.mouse.move(700, 500); page.mouse.down(); page.mouse.move(690, 500, steps=3); page.mouse.up()   # a nudge: stop following
        page.wait_for_timeout(300)
        before = page.evaluate(spot)
        print("  bearing/zoom before:", page.evaluate("[document.querySelector('#map').style.transform, clearway.map.getZoom(), clearway.map.dragging.enabled()]"))
        page.mouse.move(700, 500); page.mouse.down(); page.mouse.move(600, 420, steps=8); page.mouse.up()
        after = page.evaluate(spot)
        print("  bearing/zoom after:", page.evaluate("[document.querySelector('#map').style.transform, clearway.map.getZoom(), clearway.map.dragging.enabled()]"))
        print(f"  dragged (-100, -80): a stop moved ({after[0] - before[0]:.0f}, {after[1] - before[1]:.0f})")
        check(page.locator("#recenterBtn").is_visible() and not page.evaluate("clearway.state.drive.follow"), "moving the map stops following and shows Recenter")
        check(page.evaluate("document.body.classList.contains('rotated')"), "freehand: the map stays turned while you move it")
        check(abs(after[0] - before[0] + 100) < 12 and abs(after[1] - before[1] + 80) < 12, "and the map moves the way the finger went")
        page.wait_for_timeout(5000)
        check(not page.evaluate("clearway.state.drive.follow") and page.locator("#recenterBtn").is_visible(), "it stays where you put it: no jumping back on its own")
        page.click("#recenterBtn")
        check(page.locator("#recenterBtn").is_hidden() and page.evaluate("clearway.state.drive.follow") and page.evaluate("document.body.classList.contains('rotated')"), "Recenter follows the truck again, turned with it")
        page.wait_for_function("() => document.querySelector('#banner').className === 'alert'", timeout=20000)
        check("clearance" in page.inner_text("#banner"), "drive banner warns about the low clearance ahead")
        page.wait_for_selector("#banner .lane-strip", timeout=60000)
        page.locator("#mapwrap").screenshot(path=os.path.join(OUT, "drive-lanes.png"))
        page.wait_for_function("() => __said.some(t => t.startsWith('Steep grade in one mile. 7 percent uphill'))", timeout=30000)
        check(True, "the steep grade is announced a mile ahead")
        check(page.evaluate("__seen.lanes"), "the turn card showed which lane to use")
        check(page.evaluate("__said.some(t => /Main Street\\. Use the left lane\\./.test(t))"), "and said it with the turn")
        try: page.wait_for_function("() => __said.some(t => t === 'Stop sign ahead.')", timeout=120000)
        except Exception: print("  said:", page.evaluate("__said"), page.evaluate("__seen"), page.evaluate("[clearway.state.drive && clearway.state.drive.lastAlong, clearway.state.route.distance, clearway.state.controls.map(c => Math.round(c.along))]")); raise
        check(page.evaluate("__seen.light") and page.evaluate("__seen.stop"), "the turn card showed the traffic light and the stop sign coming up")
        check(True, "the stop sign is spoken")
        page.click("#stopBtn")
        page.screenshot(path=os.path.join(OUT, "short-desktop.png"))
        # a copied trip link opens with the same stops
        page.click("#linkBtn")
        page.wait_for_function("() => document.querySelector('#status').textContent.includes('link copied')")
        link = page.evaluate("navigator.clipboard.readText()")
        check("?trip=" in link, "trip link copied")
        other = ctx.new_page(); other.goto(link); other.wait_for_selector("#stopList .stop-row input")
        labels = other.locator("#stopList input").evaluate_all("els => els.map(e => [e.value, e.dataset.lat])")
        check(len(labels) == 3 and labels[1] == ["40.7, -74.0", "40.7"] and labels[0][1] == "40.735", "trip link opens with the same 3 stops")
        check("Shared trip with 3 stops loaded" in other.inner_text("#status"), "shared trip is announced")
        other.close()
        # recent places come back on the next visit
        page.reload(); page.wait_for_selector("#stopList input")
        page.locator("#stopList input").nth(0).fill("")
        page.wait_for_selector(".suggest li")
        check("Recent" in page.inner_text(".suggest"), "recent places offered on focus")
        # profile change re-judges without re-planning: a 12-foot truck fits under 12'6"
        page.reload(); page.wait_for_selector("#stopList input")
    elif scenario == "long":
        check("Offline map data checked (NJ)" in page.inner_text("#dataNote"), "offline data used for New Jersey")
        check(any("interpreter" in u for u in mock.calls), "live check only for the stretch outside offline data")
        check("Canal Bridge" in haz and "Ridge Parkway" in haz, "warnings from offline and live data")
        fed = page.inner_text("#fedList")
        check("Closed to traffic" in fed and "OLD MILL RD" in fed, "federal closed bridge listed")
        weigh = page.inner_text("#weighList") if page.locator("#weighCard").is_visible() else ""
        check("Delaware Valley Weigh Station" in weigh and "Gravel Pit" not in weigh, "weigh station listed, private scale skipped")
        page.wait_for_function("() => !document.querySelector('#planList').textContent.includes('Finding')", timeout=20000)
        plan = page.inner_text("#planList")
        print("  plan:", plan.replace("\n", " | ")[:300])
        check("30-minute break" in plan and "10-hour rest" in plan, "HOS plan has a 30-minute break and a 10-hour rest")
        check("Pilot Travel Center" in plan, "truck stops suggested before each HOS stop")
        check(page.locator(".poi").count() >= 2, "truck stops shown on the map")
        page.screenshot(path=os.path.join(OUT, "long-desktop.png"))
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(300)
        page.screenshot(path=os.path.join(OUT, "long-phone.png"), full_page=True)
    elif scenario == "closure":
        max_lat = lambda: page.evaluate("Math.max(...clearway.state.route.coords.map(c => c[0]))")
        here_calls = lambda: [u for u in mock.calls if "hereapi.com/v8/routes" in u]
        check("Live road closures checked" in page.inner_text("#dataNote") and max_lat() < 40.01, "no closures yet: straight route, closures checked")
        ctx.set_geolocation({"latitude": 40.0, "longitude": -75.0, "accuracy": 10})
        page.click("#gpsBtn")
        page.wait_for_selector("#banner:not([hidden])", timeout=5000)
        ctx.set_geolocation({"latitude": 40.0, "longitude": -74.95, "accuracy": 10}); page.wait_for_timeout(300)
        # 1. the bridge closes while we drive
        mock.closure = True
        page.evaluate("clearway.checkClosuresNow()")
        page.wait_for_function("() => !clearway.state.drive.rerouting && clearway.state.stops[0].label === 'Your position'", timeout=15000)
        check(max_lat() > 40.2, "a closure ahead triggers a detour while driving")
        check(page.evaluate("clearway.state.detours.map(d => d.text)") == ["Route 33 bridge work, all lanes closed"], "the detour remembers which closure it avoids")
        check(page.locator("#offer").is_hidden(), "no offer while the road is still closed")
        page.evaluate("clearway.checkClosuresNow()"); page.wait_for_timeout(300)
        check(page.locator("#offer").is_hidden(), "still closed: no offer on the next check")
        # 2. it reopens
        ctx.set_geolocation({"latitude": 40.0, "longitude": -74.944, "accuracy": 10}); page.wait_for_timeout(300)   # a GPS fix on the old road, near where it rejoins
        mock.closure = False
        n = len(here_calls())
        page.evaluate("clearway.checkClosuresNow()")
        page.wait_for_selector("#offer:not([hidden])", timeout=10000)
        offer = page.inner_text("#offer")
        print("  offer:", offer.replace("\n", " | "))
        check("Road reopened" in offer and "Route 33 bridge work" in offer and re.search(r"saves about \d+ min", offer), "offers the faster way when the closure is lifted, with time saved")
        check(len(here_calls()) == n + 1 and "avoid%5Bareas%5D" not in here_calls()[-1] and "avoid%5Bfeatures%5D=ferry" in here_calls()[-1], "time saved comes from a route through the reopened road")
        page.screenshot(path=os.path.join(OUT, "closure-offer.png"))
        page.click("#offerYes")
        page.wait_for_function("() => !clearway.state.drive.rerouting && Math.max(...clearway.state.route.coords.map(c => c[0])) < 40.05", timeout=15000)
        check(page.locator("#offer").is_hidden() and page.evaluate("clearway.state.detours.length") == 0, "accepting switches to the reopened road")
        check(page.locator("#stopBtn").is_visible(), "still driving after switching back")
        # 3. declining: closed again, detour, reopened, say no
        mock.closure = True
        page.evaluate("clearway.checkClosuresNow()")
        page.wait_for_function("() => !clearway.state.drive.rerouting && clearway.state.detours.length === 1", timeout=15000)
        mock.closure = False
        page.evaluate("clearway.checkClosuresNow()")
        page.wait_for_selector("#offer:not([hidden])", timeout=10000)
        page.click("#offerNo")
        page.evaluate("clearway.checkClosuresNow()"); page.wait_for_timeout(300)
        check(page.locator("#offer").is_hidden() and max_lat() > 40.2, "declining keeps the detour and doesn't ask again")
        page.click("#stopBtn")
        # 4. at planning time HERE already avoids the closure: Clearway still notices the detour
        mock.closure, mock.here_knows = True, True
        page.click("#planBtn")
        page.wait_for_function("() => document.querySelector('#rerouteNote').textContent.includes('Detouring around a road closure')", timeout=15000)
        print("  note:", page.inner_text("#rerouteNote"))
        check("Route 33 bridge work" in page.inner_text("#rerouteNote") and "departureTime=any" in "".join(here_calls()), "a closure HERE avoided quietly is found by comparing with the all-roads-open route")
    elif scenario == "tolls":
        here = lambda: [urllib.parse.unquote(u) for u in mock.calls if "router.hereapi.com/v8/routes" in u and "departureTime=any" not in u]
        max_lat = lambda: page.evaluate("Math.max(...clearway.state.route.coords.map(c => c[0]))")
        choice_text = lambda: [page.inner_text(f"#choiceList .choice >> nth={i}").replace("\n", " ") for i in range(page.locator("#choiceList .choice").count())]
        # 1. avoid tolls, and a toll-free way exists
        print("  choices:", choice_text())
        check("No tolls on this route." in status and max_lat() > 40.25, "avoid tolls: the toll-free route is chosen")
        check(any("tollRoad" in u for u in here()) and all("vehicle[axleCount]=5" in u and "return=polyline,summary,actions,instructions,tolls" in u and "currency=USD" in u for u in here()), "HERE asked to avoid tolls, with toll prices for 5 axles")
        ch = choice_text()
        check(len(ch) == 3 and ch[0].startswith("No tolls 1h 12m 67 mi") and ch[0].count("No tolls") == 1 and "$6.25 tolls" in ch[1] and ch[2].startswith("Fastest 57 min") and "$18.50 tolls" in ch[2], "three real options: toll-free first, then cheapest tolls, with time, miles and price")
        page.screenshot(path=os.path.join(OUT, "tolls-choices.png"))
        page.click("#choiceList .choice >> nth=2")
        page.wait_for_function("() => Math.max(...clearway.state.route.coords.map(c => c[0])) < 40.01", timeout=10000)
        check(page.get_attribute("#choiceList .choice >> nth=2", "aria-pressed") == "true" and page.get_attribute("#choiceList .choice >> nth=0", "aria-pressed") == "false", "tapping an option switches to it")
        check(page.evaluate("clearway.state.chosen.route.tolls.cost") == 18.5, "the switched route carries its toll price")
        # 2. no toll-free way: cheapest tolls
        mock.tollfree = False
        page.click("#planBtn")
        page.wait_for_function("() => !document.querySelector('#planBtn').disabled && /cheapest toll route/.test(document.querySelector('#status').textContent)", timeout=20000)
        st = page.inner_text("#status")
        print("  status:", st)
        check("no toll-free route your truck can take, so this is the cheapest toll route: about $6.25" in st and "The fastest route costs $18.50" in st, "no toll-free way: the cheapest toll route, and what the fastest would cost")
        check(abs(max_lat() - 40.12) < 0.01, "the cheapest-toll route is the one drawn")
        check("Cheapest tolls" in choice_text()[0], "tagged Cheapest tolls")
        # 3. allow tolls: fastest, with its price
        page.select_option("#tollPref", "allow")
        page.click("#planBtn")
        page.wait_for_function("() => !document.querySelector('#planBtn').disabled && /Tolls: about/.test(document.querySelector('#status').textContent)", timeout=20000)
        check("Tolls: about $18.50" in page.inner_text("#status") and max_lat() < 40.01, "allow tolls: the fastest route and its toll price")
        check(all("tollRoad" not in u for u in here()[-1:]), "allow tolls doesn't ask to avoid them")
        # 4. HERE says its routes break a truck restriction: never chosen, rerouted around
        mock.restricted = True
        page.click("#planBtn")
        page.wait_for_function("() => !document.querySelector('#planBtn').disabled && clearway.state.chosen", timeout=20000)
        page.wait_for_timeout(300)
        st = page.inner_text("#status")
        print("  status:", st)
        check(st.startswith("Rerouted around") and max_lat() > 40.25, "a route HERE flags as breaking a truck restriction is never used")
        check("avoid[areas]" in here()[-1], "HERE asked again, avoiding the restricted spot")
        check(page.locator("#choiceList .choice").count() == 0 or all("warning" not in c or "no warnings" in c for c in choice_text()), "only routes the truck can drive are offered")
    elif scenario == "car":
        car = lambda js: page.evaluate(js)
        check("spans=notices,maxSpeed" in urllib.parse.unquote([u for u in mock.calls if "router.hereapi.com" in u][-1]), "HERE asked for the speed limits along the route")
        print("  traffic:", page.inner_text("#sumTraffic"))
        check(page.inner_text("#sumTraffic").startswith("Traffic adds about 9 min · 1 slow stretch"), "the summary says how much traffic adds")
        check(page.locator(".leaflet-overlay-pane path[stroke='#d63a3f']").count() == 1, "the jammed stretch is drawn in red on the route")
        # simulated drive: phone banner, speed box and the car screen feed
        page.click("#simBtn")
        page.wait_for_function("() => window.__car.updates.length >= 2", timeout=8000)
        check(page.locator("#banner svg.arrow").count() >= 1, "the phone banner shows a turn arrow")
        page.wait_for_function("() => __said.some(t => /^(Heavy|Slow) traffic ahead in/.test(t))", timeout=30000)
        check(True, "the jam ahead is announced")
        check(page.is_visible("#speedBox") and page.inner_text("#limitVal") == "55" and page.inner_text("#speedVal") == "55", "speed limit 55 and the truck's speed shown")
        page.screenshot(path=os.path.join(OUT, "car-drive.png"))
        u = car("__car.updates.at(-1)")
        print("  car update:", {k: u[k] for k in ("step", "remainingM", "speedLimitMph", "speedMph", "destination")}, "route pts:", len(u["route"]))
        check(u["navigating"] and u["step"]["man"] in ("arrive", "straight", "depart") and u["speedLimitMph"] == 55 and len(u["route"]) > 10 and u["etaMs"] > 0, "the car screen gets the maneuver, speed limit, arrival time and the road ahead")
        n = car("__car.updates.length"); page.wait_for_timeout(1200); n2 = car("__car.updates.length")
        check(1 <= n2 - n <= 3, "car updates are sent about once a second, not on every tick")
        page.click("#stopBtn")
        print("  after stop:", car("__car.updates.at(-1)").get("navigating"), page.is_hidden("#speedBox"), errors[-2:] if errors else "")
        check(car("__car.updates.at(-1).navigating") is False and page.is_hidden("#speedBox"), "stopping tells the car screen and hides the speed box")
        # GPS through the native background-location plugin
        page.click("#gpsBtn")
        page.wait_for_function("() => typeof window.__car.fix === 'function'", timeout=5000)
        check(car("__car.opts.requestPermissions") and "navigating" in car("__car.opts.backgroundTitle"), "the native app asks for background location so the screen can be off")
        for i in range(8):                                               # 70 mph in a 55 for over 5 seconds
            car(f"__car.fix(40.0, {-74.99 + i * 0.002}, 70)"); page.wait_for_timeout(800)
        check("over" in (page.get_attribute("#speedBox", "class") or "") and page.inner_text("#speedVal") == "70", "well over the limit for a while: the speed box turns red")
        car("__car.fix(40.0, -74.97, 54)"); page.wait_for_timeout(200)
        check("over" not in (page.get_attribute("#speedBox", "class") or ""), "back under the limit: it clears")
        car("__car.listeners.stopNavigation()")
        page.wait_for_timeout(200)
        check(page.is_hidden("#stopBtn") and car("__car.removed") and "stopped from the car screen" in page.inner_text("#status"), "Stop on the car screen ends navigation on the phone")
    elif scenario == "offline":
        failed = []
        page.on("requestfailed", lambda r: failed.append(r.url))
        # 0. with a vector map source next to the app, the low-data map is used online too
        page.wait_for_function("() => clearway.state.vectorMap === true", timeout=8000)
        check(not page.evaluate("clearway.map.hasLayer(clearway.osmLayer)") and "Low-data map" in page.text_content("#mapNote"), "online, the low-data vector map is used instead of the picture map")
        check(len(PACK_HITS) > 0, "and its tiles come from the map file in pieces")
        page.locator("details:has(#mapNote) > summary").click()
        check(page.is_visible("#stateBox") and page.inner_text("#stateSel option:checked") == "New Jersey" and "MB" in page.inner_text("#stateEst"), "whole-state downloads are offered, with the size")
        check("too big" in page.evaluate("document.querySelector('#stateSel').value = 'TX'; document.querySelector('#stateSel').dispatchEvent(new Event('change')); document.querySelector('#stateEst').textContent")
              and page.is_disabled("#stateGo"), "a huge state (Texas) is refused with a reason")
        page.select_option("#stateSel", "NJ")
        # a whole-state download is the same code with a longer tile list: run it on a small list here
        page.evaluate("""async () => { const O = await import('./js/offline.js');
            const src = new O.VectorSource('data/map/clearway.pmtiles', window.pmtiles);
            const tiles = []; for (let x = 4779; x <= 4784; x++) for (let y = 6199; y <= 6202; y++) tiles.push([14, x, y]);
            await O.downloadTiles(src, tiles, 'NJ'); }""")
        page.select_option("#stateSel", "DE"); page.select_option("#stateSel", "NJ")
        page.evaluate("document.querySelector('#mapPack').dispatchEvent(new Event('change'))")   # re-reads the saved packs
        page.wait_for_function("() => document.querySelector('#stateList').textContent.includes('New Jersey')", timeout=5000)
        check(True, "a downloaded state is listed under Saved on this phone")
        page.locator("details:has(#mapNote) > summary").click()
        # 1. the save dialog warns before anything is downloaded
        page.click("#offlineBtn")
        page.wait_for_function("() => document.querySelector('#offlineMap').textContent.includes('MB')", timeout=10000)
        dlg = page.inner_text("#offlineDlg")
        check("can only follow this planned route" in dlg and "give you alternative routes" in dlg and "reroute you if you miss a turn" in dlg, "dialog warns: no alternative routes or rerouting offline")
        check(page.is_disabled("#offlineGo"), "Download stays off until the warning is acknowledged")
        page.check("#offlineAck")
        page.click("#offlineGo")
        page.wait_for_function("() => document.querySelector('#offlineDone').textContent.startsWith('Saved')", timeout=30000)
        done = page.inner_text("#offlineDone")
        print("  saved:", done)
        n_tiles = int(re.search(r"([\d,]+) map tiles", done).group(1).replace(",", ""))
        check(n_tiles > 100 and "MB" in done, "the trip and the map along it are saved")
        check(all(h and h.startswith("bytes=") for h in PACK_HITS), "the map pack is read in pieces, never downloaded whole")
        page.screenshot(path=os.path.join(OUT, "offline-dialog.png"))
        page.click("#offlineClose")
        check(page.is_visible("#savedCard") and "40.0, -75.0 → 40.0, -74.0" in page.inner_text("#savedCard") and page.inner_text("#offlineBtn") == "Saved for offline ✓", "saved trip card shows the trip")
        # 2. service drops
        PACK_HITS.clear(); failed.clear()
        ctx.set_offline(True)
        page.wait_for_function("() => clearway.state.offlineMap === true", timeout=5000)
        check("You're offline" in page.inner_text("#status") and "can't reroute you" in page.inner_text("#status"), "going offline says what still works and what doesn't")
        for z, lat, lng in ((9, 40.0, -74.5), (12, 40.0, -74.7), (14, 40.0, -74.3), (16, 40.0, -74.5)):
            page.evaluate(f"clearway.map.setView([{lat}, {lng}], {z}, {{animate: false}})")
            page.wait_for_timeout(700)
        canv = page.evaluate("[...document.querySelectorAll('.leaflet-tile-pane canvas')].length")
        painted = page.evaluate("""[...document.querySelectorAll('.leaflet-tile-pane canvas')].some(c => {
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const seen = new Set();
            for (let i = 0; i < d.length; i += 4 * 97) seen.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]); return seen.size > 2; })""")
        check(canv > 0 and painted, "the offline map draws from the saved tiles at every zoom")
        check(not [u for u in failed if ".pmtiles" in u] and not PACK_HITS, "no map requests needed the network")
        page.screenshot(path=os.path.join(OUT, "offline-map.png"))
        # 3. driving offline: off route can't reroute, and says so
        ctx.set_geolocation({"latitude": 40.0, "longitude": -75.0, "accuracy": 10})
        page.click("#gpsBtn")
        page.wait_for_selector("#banner:not([hidden])", timeout=5000)
        for lng in (-74.8, -74.801, -74.802):
            ctx.set_geolocation({"latitude": 40.03, "longitude": lng, "accuracy": 10}); page.wait_for_timeout(300)
        check("No service" in page.inner_text("#banner") and "head back to the planned route" in page.inner_text("#banner"), "off route without service: tells the driver to head back")
        check(page.evaluate("clearway.state.stops[0].label") != "Your position", "no reroute attempted offline")
        page.click("#stopBtn")
        page.click("#planBtn")
        check("planning a route needs service" in page.inner_text("#status") and "Open your saved trip" in page.inner_text("#status"), "planning offline points to the saved trip")
        # 4. opening the app with no service goes straight to the saved trip
        ctx.set_offline(False)
        p2 = ctx.new_page()
        p2.add_init_script("Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false })")
        p2.goto(base)
        p2.wait_for_function("() => clearway.state.route && clearway.state.offlineMap", timeout=10000)
        check("opened your saved trip" in p2.inner_text("#status") and "can't reroute you or give you alternative routes" in p2.inner_text("#status"), "reopened without service: the saved trip opens by itself, with the warning")
        ctx.set_offline(True)
        check("Following your saved trip" in p2.inner_text("#status"), "losing service on the saved trip keeps the warning")
        check(p2.evaluate("clearway.state.route.coords.length") > 10 and p2.is_visible("#results"), "route, directions and warnings restored")
        p2.screenshot(path=os.path.join(OUT, "offline-reopened.png"))
        ctx.set_offline(False)
        p2.click("#savedDelete")
        p2.wait_for_selector("#savedCard", state="hidden", timeout=5000)
        check(p2.is_hidden("#savedCard"), "the saved trip can be deleted")
        p2.close()
    elif scenario == "offroute":
        osrm_calls = lambda: [u for u in mock.calls if "project-osrm" in u]
        ctx.set_geolocation({"latitude": 40.0, "longitude": -75.0, "accuracy": 10})
        page.click("#gpsBtn")
        page.wait_for_selector("#banner:not([hidden])", timeout=5000)
        for lng in (-74.95, -74.9, -74.85):                              # driving along the route
            ctx.set_geolocation({"latitude": 40.0, "longitude": lng, "accuracy": 10}); page.wait_for_timeout(250)
        check(page.get_attribute("#banner", "class") != "warn", "on route: no off-route warning")
        n0 = len(osrm_calls())
        ctx.set_geolocation({"latitude": 40.03, "longitude": -74.8, "accuracy": 10}); page.wait_for_timeout(300)   # wrong turn
        check("Leaving the route?" in page.inner_text("#banner") and len(osrm_calls()) == n0, "one fix off route only warns, no reroute yet")
        ctx.set_geolocation({"latitude": 40.0002, "longitude": -74.84, "accuracy": 10}); page.wait_for_timeout(300)  # back on: GPS noise
        check("Leaving" not in page.inner_text("#banner"), "coming back on route clears the warning")
        for lng in (-74.8, -74.801, -74.802):                            # now really off route
            ctx.set_geolocation({"latitude": 40.03, "longitude": lng, "accuracy": 10}); page.wait_for_timeout(300)
        page.wait_for_function(f"() => [...performance.getEntriesByType('resource')].length >= 0 && window.clearway.state.stops[0].label === 'Your position'", timeout=10000)
        page.wait_for_function("() => window.clearway.state.route.coords[0][0] > 40.02", timeout=15000)
        new = osrm_calls()[n0:]
        print("  reroute request:", urllib.parse.unquote(new[0].split('/driving/')[1].split('?')[0]) if new else None)
        check(len(new) >= 1 and urllib.parse.unquote(new[0]).split("/driving/")[1].startswith("-74.801,40.03"), "heading away from the route: rerouted after 2 fixes, from the truck's position")
        brg = re.search(r"bearings=(\d+),60;", urllib.parse.unquote(new[0])) if new else None
        check(brg and 260 <= int(brg.group(1)) <= 280, f"the new route starts the way the truck is facing (west), not with a U-turn ({brg and brg.group(1)})")
        check(new and urllib.parse.unquote(new[0]).split("/driving/")[1].split("?")[0].count(";") == 2, "the stop not reached yet is kept on the new route")
        check(page.locator("#stopBtn").is_visible(), "still driving after the reroute")
        page.wait_for_function("() => !window.clearway.state.drive.rerouting", timeout=15000)
        nxt = page.evaluate("window.clearway.state.route.coords[8]")      # drive on along the new route
        ctx.set_geolocation({"latitude": nxt[0], "longitude": nxt[1], "accuracy": 10}); page.wait_for_timeout(400)
        page.wait_for_function("() => !document.querySelector('#banner').textContent.includes('Finding')", timeout=10000)
        print("  banner:", page.inner_text("#banner").replace("\n", " | "))
        check("Off route" not in page.inner_text("#banner"), "banner back to directions on the new route")
        check("GPS" not in page.inner_text("#status"), "no GPS error in the status line")
        page.evaluate("navigator.geolocation.watchPosition(() => {}, () => {})")
        page.screenshot(path=os.path.join(OUT, "offroute.png"))
        page.click("#stopBtn")
    elif scenario.startswith("reroute"):
        rr = page.inner_text("#rerouteNote") if page.locator("#rerouteNote").is_visible() else ""
        print("  reroute note:", rr)
        check(status.startswith("Rerouted around 1 spot your truck can't pass") and ("+" in status or scenario == "reroute-via"), "status says the route was changed to avoid the low bridge, and what it costs")
        check(rr.startswith("Rerouted around 1 spot"), "results card explains the reroute")
        check("Will not fit" not in haz and "Low Rail Bridge" not in haz, "the chosen route has no spot the truck can't pass")
        check(page.locator(".sign.s-avoided").count() == 1, "the avoided bridge is shown crossed out on the map")
        if scenario == "reroute-via":
            via = [u for u in mock.calls if "project-osrm" in u and "waypoints=0;2" in u]
            check(len(via) >= 1, "the free router went around through a side point (one route, no extra stop)")
            check(page.evaluate("Math.max(...clearway.state.route.coords.map(c => Math.abs(c[0] - 40)))") > 0.01, "the drawn route is the detour")
        else:
            check(page.evaluate("Math.max(...clearway.state.route.coords.map(c => c[0]))") > 40.09, "the drawn route is the detour")
        if scenario == "reroute-free":
            check(sum("alternatives=2" in u for u in mock.calls) == 1, "the free router was asked for alternatives once")
        elif scenario == "reroute-here":
            here = [u for u in mock.calls if "hereapi.com/v8/routes" in u and "departureTime=any" not in u]
            check(len(here) == 2 and "avoid%5Bareas%5D=bbox%3A-74.50" in here[1], "HERE asked a second time, avoiding the bridge")
            check("avoiding 1 spot" in page.inner_text("#engineNote"), "engine note says a spot is avoided")
        page.click(".sign.s-avoided")
        page.wait_for_selector(".leaflet-popup-content")
        check("Avoided" in page.inner_text(".leaflet-popup-content"), "the avoided bridge explains itself")
        page.screenshot(path=os.path.join(OUT, scenario + ".png"))
        check(page.locator("#autoReroute").count() == 0, "avoiding roads the truck can't use can't be switched off")
    elif scenario == "overpass-down":
        check("Live map check didn't finish" in page.inner_text("#dataNote"), "a failed map server is explained, not fatal")
        check("may be incomplete" in haz, "warnings list says it may be incomplete")
        check("err" in page.get_attribute("#status", "class") and "didn't finish" in status and "No height" not in status, "status says the check didn't finish instead of 'nothing found'")

    real_errors = [e for e in errors if "favicon" not in e and "404 (File not found)" not in e and not (scenario == "overpass-down" and "400 (Bad Request)" in e)
                   and not (scenario == "server-used-up" and "429 (Too Many Requests)" in e)]   # missing optional data files are expected
    check(not real_errors, "no script errors" + (": " + "; ".join(real_errors[:3]) if real_errors else ""))
    browser.close(); srv.shutdown()


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        for s in (sys.argv[1:] or ["short", "long", "overpass-down", "reroute-free", "reroute-via", "no-route", "places", "parking", "server-here", "server-used-up", "reroute-here", "offroute", "closure", "offline", "tolls", "car"]):
            run(p, s)
    print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILED'}")
    sys.exit(1 if fails else 0)
