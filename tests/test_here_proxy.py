import json, os, sys, threading, unittest, urllib.request, urllib.error
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))
import here_proxy  # noqa: E402
import app  # noqa: E402

KEY = "secret-here-key-123"


class Clock:
    def __init__(self): self.t = 1_800_000_000.0
    def __call__(self): return self.t


class FakeHere:
    def __init__(self): self.urls = []
    def __call__(self, url, timeout=25):
        self.urls.append(url)
        return 200, json.dumps({"routes": [{"id": "r1"}], "echo": url}).encode()


class ProxyTest(unittest.TestCase):
    def setUp(self):
        self.here, self.clock = FakeHere(), Clock()
        self.p = here_proxy.HereProxy(key=KEY, daily_cap=50, per_ip_min=5, per_ip_day=20, fetch=self.here, clock=self.clock)

    def test_adds_the_key_and_never_returns_it(self):
        st, body = self.p.handle("GET", "/router/v8/routes", "transportMode=truck&origin=1,2&destination=3,4", "1.1.1.1")
        self.assertEqual(st, 200)
        self.assertTrue(self.here.urls[0].startswith("https://router.hereapi.com/v8/routes?transportMode=truck"))
        self.assertIn("apiKey=" + KEY, self.here.urls[0])
        self.assertNotIn(KEY.encode(), body, "the key must never be sent back to the phone")

    def test_a_key_sent_by_the_app_is_ignored(self):
        self.p.handle("GET", "/geocode/v1/geocode", "q=Edison&apiKey=someone-elses", "1.1.1.1")
        self.assertNotIn("someone-elses", self.here.urls[0])

    def test_only_the_five_services_and_only_reading(self):
        for path in ("/router/v8/matrix", "/other/v1/x", "/geocode/v1/geocode/../../admin", "/router"):
            self.assertEqual(self.p.handle("GET", path, "", "1.1.1.1")[0], 404, path)
        self.assertEqual(self.p.handle("POST", "/router/v8/routes", "", "1.1.1.1")[0], 405)
        for name in ("router/v8/routes", "geocode/v1/geocode", "revgeocode/v1/revgeocode", "autosuggest/v1/autosuggest", "traffic/v7/incidents"):
            self.assertEqual(self.p.handle("GET", "/" + name, "a=1", "2.2.2.%d" % len(name))[0], 200, name)

    def test_limits_per_phone_and_for_the_whole_server(self):
        for i in range(5):
            self.assertEqual(self.p.handle("GET", "/router/v8/routes", f"o={i}", "9.9.9.9")[0], 200)
        st, out = self.p.handle("GET", "/router/v8/routes", "o=6", "9.9.9.9")
        self.assertEqual(st, 429); self.assertIn("Wait a minute", out["error"])
        self.clock.t += 61
        self.assertEqual(self.p.handle("GET", "/router/v8/routes", "o=7", "9.9.9.9")[0], 200, "the minute limit resets")
        for i in range(60):                                             # many phones
            self.p.handle("GET", "/router/v8/routes", f"x={i}", f"10.0.{i}.1")
        st, out = self.p.handle("GET", "/router/v8/routes", "y=1", "10.1.1.1")
        self.assertEqual(st, 429); self.assertIn("today's limit", out["error"])
        self.assertLessEqual(len(self.here.urls), 50, "never more than the daily cap reaches HERE")
        self.clock.t += 86400
        self.assertEqual(self.p.handle("GET", "/router/v8/routes", "z=1", "10.2.2.2")[0], 200, "a new day starts fresh")

    def test_stops_at_the_free_monthly_allowance_and_remembers_across_restarts(self):
        import tempfile
        f = os.path.join(tempfile.mkdtemp(), "usage.json")
        mk = lambda: here_proxy.HereProxy(key=KEY, fetch=self.here, clock=self.clock, per_ip_min=999, per_ip_day=999,
                                          limits=here_proxy.monthly_limits("truck=3"), usage_file=f)
        p = mk()
        for i in range(3):
            self.assertEqual(p.handle("GET", "/router/v8/routes", f"transportMode=truck&o={i}", "1.1.1.1")[0], 200)
        p = mk()                                                        # the server restarted
        st, out = p.handle("GET", "/router/v8/routes", "transportMode=truck&o=9", "1.1.1.1")
        self.assertEqual(st, 429); self.assertIn("free HERE allowance", out["error"])
        self.assertEqual(p.handle("GET", "/router/v8/routes", "transportMode=car&o=9", "1.1.1.1")[0], 200, "car routing is its own price line")
        self.clock.t += 32 * 86400                                      # next month
        self.assertEqual(p.handle("GET", "/router/v8/routes", "transportMode=truck&o=10", "1.1.1.1")[0], 200)
        self.assertEqual(p.status()["usedThisMonth"], {"truck": 1})

    def test_default_limits_keep_the_HERE_bill_at_zero(self):
        lim = here_proxy.monthly_limits("")
        for line, free in here_proxy.MONTHLY_FREE.items():
            self.assertLessEqual(lim[line], free, line)
        self.assertEqual(here_proxy.price_line("revgeocode", []), "geocode")
        self.assertEqual(here_proxy.monthly_limits("truck=20000,bogus=5,car=x")["truck"], 20000)

    def test_address_searches_are_cached(self):
        for _ in range(3):
            self.assertEqual(self.p.handle("GET", "/geocode/v1/geocode", "q=Edison", "1.1.1.1")[0], 200)
        self.assertEqual(len(self.here.urls), 1)
        self.p.handle("GET", "/router/v8/routes", "a=1", "1.1.1.1"); self.p.handle("GET", "/router/v8/routes", "a=1", "1.1.1.1")
        self.assertEqual(len(self.here.urls), 3, "routes are never cached: traffic and closures change")

    def test_without_a_key_it_says_so(self):
        p = here_proxy.HereProxy(key="", fetch=self.here)
        self.assertEqual(p.handle("GET", "/status", "", "1")[1]["here"], False)
        self.assertEqual(p.handle("GET", "/router/v8/routes", "", "1")[0], 503)


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["PARKING_DB"] = ":memory:"
        cls.srv = app.make_server(port=0, host="127.0.0.1")
        app.Handler.here_proxy = here_proxy.HereProxy(key=KEY, fetch=FakeHere())
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def get(self, path):
        try:
            r = urllib.request.urlopen(self.base + path)
            return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_one_server_for_routing_and_parking(self):
        st, body, h = self.get("/api/here/status")
        self.assertEqual((st, json.loads(body)["here"]), (200, True))
        self.assertEqual(h["Access-Control-Allow-Origin"], "*")
        st, body, _ = self.get("/api/here/router/v8/routes?transportMode=truck")
        self.assertEqual(st, 200); self.assertNotIn(KEY.encode(), body)
        self.assertEqual(self.get("/api/parking/status?ids=way/1")[0], 200)
        self.assertEqual(json.loads(self.get("/health")[1])["ok"], True)
        self.assertEqual(self.get("/nothing")[0], 404)


if __name__ == "__main__":
    unittest.main()
