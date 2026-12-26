import io, os, sys, threading, time, unittest, urllib.request, functools, http.server
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import serve  # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..")


class ServeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(serve.RangeHandler, directory=ROOT))
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}/"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def get(self, path, rng=None):
        req = urllib.request.Request(self.base + path, headers={"Range": rng} if rng else {})
        return urllib.request.urlopen(req)

    def test_range_requests_for_map_packs(self):
        whole = open(os.path.join(ROOT, "index.html"), "rb").read()
        r = self.get("index.html", "bytes=0-15")
        self.assertEqual(r.status, 206)
        self.assertEqual(r.read(), whole[:16])
        self.assertEqual(r.headers["Content-Range"], f"bytes 0-15/{len(whole)}")
        self.assertEqual(self.get("index.html", "bytes=-10").read(), whole[-10:])
        r = self.get("index.html")
        self.assertEqual((r.status, r.headers["Accept-Ranges"]), (200, "bytes"))
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.get("index.html", f"bytes={len(whole) + 5}-")
        self.assertEqual(e.exception.code, 416)
        self.assertEqual(self.get("js/app.js").headers["Content-Type"], "text/javascript")

    def test_tunnel_link_is_found_and_shown(self):
        class FakeProc:
            def __init__(self, cmd, **kw):
                self.cmd = cmd
                self.stdout = io.StringIO("INF Starting tunnel\nINF |  https://silly-truck-words.trycloudflare.com  |\n")
            def terminate(self):
                pass
        out = io.StringIO(); old = sys.stdout; sys.stdout = out
        try:
            p = serve.start_tunnel(8123, popen=FakeProc)
            time.sleep(0.2)
        finally:
            sys.stdout = old
        self.assertEqual(p.cmd[-2:], ["--url", "http://localhost:8123"])
        self.assertIn("Phone link (https, works on cellular too): https://silly-truck-words.trycloudflare.com", out.getvalue())


if __name__ == "__main__":
    unittest.main()
