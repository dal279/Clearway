#!/usr/bin/env python3
"""Serve Clearway locally: `python3 tools/serve.py` then open http://localhost:8000

Like `python3 -m http.server`, plus HTTP range requests, which the offline map pack (.pmtiles) needs:
the app reads just the pieces of the pack it needs instead of the whole file."""
import argparse, functools, http.server, os, re, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server"))
import parking  # noqa: E402  (parking reports API, served at /api/parking for local testing)
import here_proxy  # noqa: E402  (HERE key server at /api/here when HERE_API_KEY is set)


class RangeHandler(here_proxy.ProxyMixin, parking.ApiMixin, http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if not (self._here("GET") or self._api("GET")):
            super().do_GET()

    def do_HEAD(self):
        super().do_HEAD()

    def do_POST(self):
        if not self._api("POST"):
            self.send_error(405)

    def do_OPTIONS(self):
        if not (self._here("OPTIONS") or self._api("OPTIONS")):
            self.send_error(405)

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".webmanifest": "application/manifest+json", ".pmtiles": "application/octet-stream"}

    def send_head(self):
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", "").strip())
        path = self.translate_path(self.path)
        if not m or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        a, b = m.groups()
        if a == "":                                   # bytes=-N: the last N bytes
            start, end = max(0, size - int(b or 0)), size - 1
        else:
            start, end = int(a), min(int(b) if b else size - 1, size - 1)
        if start >= size or start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        self._remaining = end - start + 1
        return f

    def copyfile(self, source, outputfile):
        n = getattr(self, "_remaining", None)
        if n is None:
            return super().copyfile(source, outputfile)
        self._remaining = None
        while n > 0:
            chunk = source.read(min(65536, n))
            if not chunk:
                break
            outputfile.write(chunk)
            n -= len(chunk)

    def end_headers(self):
        if not self.headers.get("Range"):
            self.send_header("Accept-Ranges", "bytes")
        super().end_headers()


def lan_ip():
    """This computer's address on the Wi-Fi (no traffic is sent)"""
    import socket
    k = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        k.connect(("10.255.255.255", 1))
        return k.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        k.close()


def show_qr(url):
    """A QR code in the terminal to open the link on a phone (if the qrcode package is installed)"""
    try:
        import qrcode
    except ImportError:
        print("   (pip3 install qrcode to get a QR code here)")
        return
    q = qrcode.QRCode(border=1)
    q.add_data(url)
    q.print_ascii(invert=True)


TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


def start_tunnel(port, popen=None):
    """A temporary public https:// link to this computer through a free Cloudflare quick tunnel.
    Phones only allow GPS on https pages, so this is the quick way to test on a phone."""
    import shutil, subprocess, threading
    exe = shutil.which("cloudflared")
    if not exe and not popen:
        print("\n   For an https link your phone can open, install cloudflared (Mac: brew install cloudflared)\n"
              "   and run this again with --tunnel. Or deploy to GitHub Pages (see README, Test on your phone).")
        return None
    popen = popen or subprocess.Popen
    proc = popen([exe or "cloudflared", "tunnel", "--no-autoupdate", "--url", f"http://localhost:{port}"],
                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def watch():
        for line in proc.stdout:
            m = TUNNEL_URL.search(line)
            if m:
                print(f"\n   Phone link (https, works on cellular too): {m.group(0)}")
                print("   Anyone with this link can open it while this runs. Ctrl+C closes it.\n")
                show_qr(m.group(0))
    threading.Thread(target=watch, daemon=True).start()
    return proc


def main():
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument("--port", type=int, default=8000)
    a.add_argument("--dir", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    a.add_argument("--lan", action="store_true", help="also serve to phones on the same Wi-Fi (http: GPS won't work there)")
    a.add_argument("--tunnel", action="store_true", help="make a temporary https:// link for testing on a phone (needs cloudflared)")
    a.add_argument("--parking-db", default=":memory:", help="where to keep parking reports (default: in memory, gone when the server stops)")
    o = a.parse_args()
    RangeHandler.parking_store = parking.ParkingStore(o.parking_db)
    if os.environ.get("HERE_API_KEY"):
        RangeHandler.here_proxy = here_proxy.HereProxy()
    handler = functools.partial(RangeHandler, directory=o.dir)
    host = "" if (o.lan or o.tunnel) else "127.0.0.1"
    srv = http.server.ThreadingHTTPServer((host, o.port), handler)
    print(f"Clearway at http://localhost:{o.port}  (Ctrl+C to stop)")
    if o.lan:
        print(f"   Same Wi-Fi: http://{lan_ip()}:{o.port}  (the map works; phones block GPS on http, use --tunnel for GPS)")
    proc = start_tunnel(o.port) if o.tunnel else None
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if proc:
            proc.terminate()


if __name__ == "__main__":
    main()
