#!/usr/bin/env python3
"""Clearway Truck GPS server: the HERE key server (/api/here) and parking reports (/api/parking) in one program.

Standard library only. Settings come from the environment, which is how hosting services pass them:
    HERE_API_KEY     your HERE key (required for truck routing; never put it in the code)
    HERE_DAILY_CAP   most HERE requests per day (default 900)
    ALLOW_ORIGIN     the app's address, e.g. https://dal279.github.io (default: any)
    PORT             port to listen on (hosting services set this; default 8080)
    PARKING_DB       SQLite file for parking reports (default parking.db)
    HERE_API_KEY     your HERE key (truck routing for every driver); without it only parking reports run
    HERE_MONTHLY_LIMITS  raise the free-allowance caps, e.g. "truck=20000" (default: 95% of HERE's free tiers)
    HERE_DAILY_CAP   HERE requests a day for the whole server (default 900)

Run locally:  HERE_API_KEY=... python3 server/app.py
"""
import json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import parking
import here_proxy


class Handler(here_proxy.ProxyMixin, parking.ApiMixin, BaseHTTPRequestHandler):
    def _route(self, method):
        if self._here(method) or self._api(method):
            return
        if method == "GET" and self.path.split("?")[0] in ("/", "/health"):
            data = json.dumps({"ok": True, "service": "Clearway Truck GPS server",
                               "here": bool(self.here_proxy and self.here_proxy.enabled)}).encode()
            self.send_response(200); self._cors()
            self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data)))
            self.end_headers(); self.wfile.write(data)
            return
        self.send_error(404)

    def do_GET(self): self._route("GET")
    def do_POST(self): self._route("POST")
    def do_OPTIONS(self): self._route("OPTIONS")
    def log_message(self, fmt, *args): pass


def make_server(port=None, host="0.0.0.0"):
    Handler.parking_store = parking.ParkingStore(os.environ.get("PARKING_DB", "parking.db"))
    db = os.environ.get("PARKING_DB", "parking.db")
    Handler.here_proxy = here_proxy.HereProxy(usage_file=os.environ.get("HERE_USAGE_FILE") or os.path.join(os.path.dirname(db) or ".", "here-usage.json"))
    Handler.allow_origin = os.environ.get("ALLOW_ORIGIN", "*")
    return ThreadingHTTPServer((host, int(port or os.environ.get("PORT", 8080))), Handler)


if __name__ == "__main__":
    srv = make_server()
    p = Handler.here_proxy
    print(f"Clearway Truck GPS server on port {srv.server_address[1]}: HERE key {'set' if p.enabled else 'NOT set'}, "
          f"daily cap {p.daily_cap}, allowed origin {Handler.allow_origin}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
