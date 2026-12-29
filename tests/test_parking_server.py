import json, os, sys, threading, unittest, urllib.request, urllib.error
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))
import parking  # noqa: E402
from http.server import ThreadingHTTPServer

STOP = {"id": "way/123", "name": "Pilot Travel Center", "lat": 40.0, "lng": -74.0}
A, B, C = "a" * 20, "b" * 20, "c" * 20


class Clock:
    def __init__(self): self.t = 1_800_000_000.0
    def __call__(self): return self.t


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.s = parking.ParkingStore(":memory:", clock=self.clock)

    def checkin(self, dev, busy, place=STOP, at=(40.001, -74.001), ip="1.1.1.1"):
        return self.s.checkin({"device": dev, "place": place, "busy": busy, "lat": at[0], "lng": at[1]}, ip)

    def test_tally_and_busy_rating(self):
        self.checkin(A, 4); self.checkin(B, 5)
        st = self.s.status(["way/123"])["places"]["way/123"]
        self.assertEqual(st["parked"], 2)
        self.assertEqual(st["reports"], 2)
        self.assertEqual(st["busy"], 4.5)
        self.assertIn(st["word"], ("Nearly full", "Packed"))

    def test_newer_reports_count_more(self):
        self.checkin(A, 1)
        self.clock.t += 2 * 3600
        self.checkin(B, 5)
        self.assertGreater(self.s.status(["way/123"])["places"]["way/123"]["busy"], 4)

    def test_old_reports_drop_out_and_checkins_expire(self):
        self.checkin(A, 5)
        self.clock.t += 4 * 3600
        st = self.s.status(["way/123"])["places"]["way/123"]
        self.assertEqual((st["parked"], st["busy"], st["reports"]), (1, None, 0), "still parked, but the rating is too old")
        self.clock.t += 11 * 3600
        self.assertEqual(self.s.status(["way/123"])["places"]["way/123"]["parked"], 0, "a check-in ends on its own after 14 hours")

    def test_one_driver_counts_once(self):
        self.checkin(A, 2); self.checkin(A, 3)
        st = self.s.status(["way/123"])["places"]["way/123"]
        self.assertEqual((st["parked"], st["reports"], st["busy"]), (1, 1, 3), "a new rating within 10 minutes replaces the old one")
        other = {"id": "node/9", "name": "Rest Area", "lat": 40.0, "lng": -74.0}
        self.checkin(A, 2, place=other)
        self.assertEqual(self.s.status(["way/123"])["places"]["way/123"]["parked"], 0, "parking somewhere else moves the check-in")
        self.assertEqual(self.s.me(A)["checkin"]["place"], "node/9")

    def test_leaving(self):
        self.checkin(A, 3)
        self.assertTrue(self.s.checkout({"device": A})["was"])
        self.assertEqual(self.s.status(["way/123"])["places"]["way/123"]["parked"], 0)
        self.assertIsNone(self.s.me(A)["checkin"])

    def test_must_be_there(self):
        with self.assertRaises(parking.BadRequest) as e:
            self.checkin(A, 3, at=(40.2, -74.0))
        self.assertEqual(e.exception.status, 403)
        self.assertIn("mi away", str(e.exception))
        self.checkin(A, 3)
        moved = dict(STOP, lat=41.0)                # someone sends the same place somewhere else
        with self.assertRaises(parking.BadRequest):
            self.checkin(B, 3, place=moved, at=(41.0, -74.0))

    def test_bad_input(self):
        for busy in (0, 6, 2.5, "3", True, None):
            with self.assertRaises(parking.BadRequest):
                self.checkin(A, busy)
        for dev in ("short", "x" * 100, "has space in it ok?", None):
            with self.assertRaises(parking.BadRequest):
                self.checkin(dev, 3)
        for place in ({"id": "javascript:alert(1)", "lat": 40, "lng": -74}, {"id": "way/1", "lat": 200, "lng": 0}, "way/1"):
            with self.assertRaises(parking.BadRequest):
                self.checkin(A, 3, place=place)

    def test_rate_limit(self):
        for i in range(12):
            self.checkin(A, 3)
        with self.assertRaises(parking.BadRequest) as e:
            self.checkin(A, 3)
        self.assertEqual(e.exception.status, 429)
        self.clock.t += 3601
        self.checkin(A, 3)

    def test_status_ignores_junk_ids(self):
        out = self.s.status(["way/1", "drop table", "node/2"] + [f"node/{i}" for i in range(100)])["places"]
        self.assertNotIn("drop table", out)
        self.assertLessEqual(len(out), parking.MAX_IDS)


class HttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        parking.Handler.parking_store = parking.ParkingStore(":memory:")
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), parking.Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}/api/parking"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def call(self, path, body=None, method=None):
        req = urllib.request.Request(self.base + path, data=None if body is None else json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json", "Origin": "https://dal279.github.io"}, method=method)
        try:
            r = urllib.request.urlopen(req)
            return r.status, json.loads(r.read() or b"null"), r.headers
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"null"), e.headers

    def test_round_trip_with_cors(self):
        code, out, h = self.call("/checkin", {"device": C, "place": STOP, "busy": 2, "lat": 40.0, "lng": -74.0})
        self.assertEqual(code, 200); self.assertEqual(out["status"]["parked"], 1)
        self.assertEqual(h["Access-Control-Allow-Origin"], "*")
        code, out, _ = self.call("/status?ids=way/123,node/5")
        self.assertEqual(out["places"]["way/123"]["parked"], 1); self.assertEqual(out["places"]["node/5"]["parked"], 0)
        code, out, _ = self.call(f"/me?device={C}")
        self.assertEqual(out["checkin"]["name"], "Pilot Travel Center")
        self.assertEqual(self.call("/checkout", {"device": C})[1]["was"], True)
        code, _, h = self.call("/checkin", method="OPTIONS")
        self.assertEqual(code, 204); self.assertIn("POST", h["Access-Control-Allow-Methods"])

    def test_errors_are_json(self):
        self.assertEqual(self.call("/checkin", {"device": C})[0], 400)
        self.assertEqual(self.call("/nope")[0], 404)
        code, out, _ = self.call("/checkin", {"device": C, "place": STOP, "busy": 3, "lat": 41, "lng": -74})
        self.assertEqual(code, 403); self.assertIn("mi away", out["error"])


if __name__ == "__main__":
    unittest.main()
