#!/usr/bin/env python3
"""
Build Clearway's offline OpenStreetMap data: every height limit, weight limit, axle limit and truck ban,
plus truck stops, rest areas and truck parking, one small file per state. With these files the app checks
a cross-country route in under a second instead of making dozens of slow queries to the public Overpass server.

Source: Geofabrik's free daily state extracts (https://download.geofabrik.de/north-america/us.html).

Setup (once):   pip3 install osmium
Usage:
  python3 tools/build_osm_data.py NJ NY PA            # the states you drive
  python3 tools/build_osm_data.py --all               # all 50 states + DC + PR (about 11 GB of downloads)
  python3 tools/build_osm_data.py NJ --pbf ~/Downloads/new-jersey-latest.osm.pbf   # use a file you already have

Output (default ./data/osm/):  index.json (state outlines + file names) and NJ.json, NY.json, …
Downloads are cached in data/raw/ (delete them afterwards with --clean). Re-run monthly to pick up map edits.
Python 3.8+.
"""
import argparse, datetime, json, os, re, sys, urllib.request

GEOFABRIK = "https://download.geofabrik.de/north-america/us/"
STATES = {"AL": "alabama", "AK": "alaska", "AZ": "arizona", "AR": "arkansas", "CA": "california", "CO": "colorado",
          "CT": "connecticut", "DE": "delaware", "DC": "district-of-columbia", "FL": "florida", "GA": "georgia",
          "HI": "hawaii", "ID": "idaho", "IL": "illinois", "IN": "indiana", "IA": "iowa", "KS": "kansas",
          "KY": "kentucky", "LA": "louisiana", "ME": "maine", "MD": "maryland", "MA": "massachusetts",
          "MI": "michigan", "MN": "minnesota", "MS": "mississippi", "MO": "missouri", "MT": "montana",
          "NE": "nebraska", "NV": "nevada", "NH": "new-hampshire", "NJ": "new-jersey", "NM": "new-mexico",
          "NY": "new-york", "NC": "north-carolina", "ND": "north-dakota", "OH": "ohio", "OK": "oklahoma",
          "OR": "oregon", "PA": "pennsylvania", "RI": "rhode-island", "SC": "south-carolina", "SD": "south-dakota",
          "TN": "tennessee", "TX": "texas", "UT": "utah", "VT": "vermont", "VA": "virginia", "WA": "washington",
          "WV": "west-virginia", "WI": "wisconsin", "WY": "wyoming", "PR": "puerto-rico"}

RESTRICTION_KEYS = ("maxheight", "maxheight:physical", "maxweight", "maxweight:hgv", "maxaxleload")
TRUCK_BAN = ("no", "destination", "delivery")
KEEP = RESTRICTION_KEYS + ("hgv", "name", "ref", "bridge", "tunnel", "barrier", "covered", "amenity", "parking", "building")
KEEP_POI = ("amenity", "highway", "hgv", "name", "brand", "opening_hours", "service", "operator")
WEIGH_NAME = re.compile(r"\b(weigh|inspection|port of entry|scale house)\b", re.I)
TRUCK_BRANDS = re.compile(r"\b(pilot|flying j|love'?s|travelcenters|ta|petro|ambest|sapp bros|kwik trip|bosselman|speedway)\b", re.I)
COLS = ["id", "k", "lat", "lng", "t", "g"]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------- what to keep (pure, unit-tested) ----------
def is_restriction(tags):
    return any(k in tags for k in RESTRICTION_KEYS) or tags.get("hgv") in TRUCK_BAN


def is_truck_poi(tags):
    hgv = tags.get("hgv") in ("yes", "designated")
    if tags.get("amenity") == "fuel":
        return hgv or bool(TRUCK_BRANDS.search(f"{tags.get('name', '')} {tags.get('brand', '')}"))
    if tags.get("highway") in ("services", "rest_area"):
        return tags.get("hgv") != "no"
    return tags.get("amenity") == "parking" and hgv


def is_weigh_station(tags):
    """Public truck weigh stations. amenity=weighbridge alone is skipped: it also covers private scales at quarries and farms."""
    if tags.get("amenity") in ("weigh_station", "truck_scale") or tags.get("service") == "weigh_station":
        return True
    return tags.get("amenity") == "weighbridge" and bool(WEIGH_NAME.search(tags.get("name", "")))


def make_row(kind, osm_id, tags, pts):
    """kind: 'w' way, 'n' node, 'p' truck-stop POI; pts: [(lat, lng), …]"""
    keep = KEEP_POI if kind == "p" else KEEP
    t = {k: v for k, v in tags.items() if k in keep}
    lat, lng = pts[0] if kind != "w" else pts[len(pts) // 2]
    g = [round(c, 5) for p in pts for c in p] if kind == "w" else None
    return [osm_id, kind, round(lat, 5), round(lng, 5), t, g]


def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


# ---------- state outlines ----------
def parse_poly(text):
    """Geofabrik/Osmosis .poly → outer rings [[lat, lng], …] (holes, marked with '!', are dropped)"""
    rings, cur, skip = [], None, False
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    for line in lines[1:]:
        if line == "END":
            if cur is not None:
                if not skip and len(cur) >= 3:
                    rings.append(cur)
                cur = None
            continue
        if cur is None:
            skip, cur = line.startswith("!"), []
            continue
        lon, lat = (float(x) for x in line.split()[:2])
        cur.append([lat, lon])
    return rings


def simplify_ring(ring, tol=0.01):
    """Douglas–Peucker in degrees; keeps outlines small (a few hundred points per state).
    A closed ring (first point == last) is split at its farthest point first, or it would collapse."""
    if len(ring) < 4:
        return ring
    if ring[0] == ring[-1]:
        far = max(range(len(ring)), key=lambda i: (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2)
        if 0 < far < len(ring) - 1:
            return simplify_ring(ring[:far + 1], tol)[:-1] + simplify_ring(ring[far:], tol)
    keep = [False] * len(ring)
    keep[0] = keep[-1] = True
    stack = [(0, len(ring) - 1)]
    while stack:
        s, e = stack.pop()
        (ay, ax), (by, bx) = ring[s], ring[e]
        dx, dy = bx - ax, by - ay
        norm = (dx * dx + dy * dy) ** 0.5 or 1e-12
        best, idx = 0, -1
        for i in range(s + 1, e):
            y, x = ring[i]
            d = abs((x - ax) * dy - (y - ay) * dx) / norm
            if d > best:
                best, idx = d, i
        if best > tol:
            keep[idx] = True
            stack += [(s, idx), (idx, e)]
    return [[round(p[0], 4), round(p[1], 4)] for p, k in zip(ring, keep) if k]


# ---------- reading an extract ----------
def read_pbf(path):
    try:
        import osmium
    except ImportError:
        raise SystemExit("This script needs pyosmium. Install it with:  pip3 install osmium")

    rows = []

    class Handler(osmium.SimpleHandler):
        def node(self, n):
            tags = {t.k: t.v for t in n.tags}
            if not tags or not n.location.valid():
                return
            pt = [(n.location.lat, n.location.lon)]
            if "maxheight" in tags or "maxheight:physical" in tags:
                rows.append(make_row("n", n.id, tags, pt))
            elif is_truck_poi(tags) or is_weigh_station(tags):
                rows.append(make_row("p", n.id, tags, pt))

        def way(self, w):
            tags = {t.k: t.v for t in w.tags}
            restriction, poi = is_restriction(tags), is_truck_poi(tags) or is_weigh_station(tags)
            if not (restriction or poi):
                return
            pts = []
            for nd in w.nodes:
                if not nd.location.valid():
                    return
                pts.append((nd.location.lat, nd.location.lon))
            if len(pts) < 2:
                return
            if restriction and "highway" in tags:
                rows.append(make_row("w", w.id, tags, pts))
            elif poi:
                rows.append(make_row("p", w.id, tags, [centroid(pts)]))

    log(f"  reading {os.path.basename(path)} (this takes a while for big states)…")
    Handler().apply_file(path, locations=True, idx="flex_mem")
    return rows


def candidates(slug, suffix):
    """Geofabrik keeps each state's files in its own folder (seen Dec 2026); older mirrors used a flat layout"""
    return [f"{GEOFABRIK}{slug}/{slug}{suffix}", f"{GEOFABRIK}{slug}{suffix}"]


def fetch_first(urls, opener=None):
    """First URL that answers, as (url, response); raises the last error if none do"""
    opener = opener or (lambda u: urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "Clearway data builder"}), timeout=300))
    err = None
    for u in urls:
        try:
            return u, opener(u)
        except Exception as e:  # noqa: BLE001 - try the next layout
            err = e
    raise SystemExit(f"Couldn't download {urls[0]} ({err}). Download it in a browser and pass it with --pbf.")


def download(urls, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return dest
    url, resp = fetch_first(urls)
    log(f"  downloading {url}")
    tmp = dest + ".part"
    with resp as r, open(tmp, "wb") as f:
        total, got, last = int(r.headers.get("Content-Length") or 0), 0, 0
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
            got += len(b)
            if total and got - last > total / 10:
                last = got
                log(f"    {got / total:.0%}")
    os.replace(tmp, dest)
    return dest


# ---------- output ----------
def write_state(out_dir, code, rows, rings, source):
    os.makedirs(out_dir, exist_ok=True)
    rows.sort(key=lambda r: (r[2], r[3]))
    with open(os.path.join(out_dir, f"{code}.json"), "w", encoding="utf-8") as f:
        json.dump({"v": 1, "state": code, "cols": COLS, "rows": rows}, f, separators=(",", ":"))
    pts = [p for ring in rings for p in ring] or [[r[2], r[3]] for r in rows]
    lats, lngs = [p[0] for p in pts], [p[1] for p in pts]
    counts = {k: sum(1 for r in rows if r[1] == k) for k in "wnp"}
    return {"file": f"{code}.json", "n": len(rows), "counts": counts, "source": source,
            "built": datetime.date.today().isoformat(),
            "bbox": [min(lats), min(lngs), max(lats), max(lngs)], "poly": [simplify_ring(r) for r in rings]}


def update_index(out_dir, entries):
    path = os.path.join(out_dir, "index.json")
    index = {"v": 1, "states": {}}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            index = json.load(f)
    index["states"].update(entries)
    index["built"] = datetime.date.today().isoformat()
    with open(path, "w", encoding="utf-8") as f:
        json.dump(index, f, separators=(",", ":"))
    return index


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("states", nargs="*", help="two-letter state codes, e.g. NJ NY PA")
    ap.add_argument("--all", action="store_true", help="every state + DC + PR")
    ap.add_argument("--pbf", help="use this .osm.pbf instead of downloading (one state only)")
    ap.add_argument("--out", default="data/osm")
    ap.add_argument("--raw", default="data/raw")
    ap.add_argument("--clean", action="store_true", help="delete each downloaded extract after it is processed")
    a = ap.parse_args()
    codes = list(STATES) if a.all else [s.upper() for s in a.states]
    bad = [c for c in codes if c not in STATES]
    if not codes or bad:
        ap.error(f"give state codes (e.g. NJ NY) or --all{'; unknown: ' + ' '.join(bad) if bad else ''}")
    if a.pbf and len(codes) != 1:
        ap.error("--pbf works with exactly one state code")
    os.makedirs(a.raw, exist_ok=True)
    for code in codes:
        slug = STATES[code]
        log(f"{code} ({slug})")
        _, resp = fetch_first(candidates(slug, ".poly"))
        rings = parse_poly(resp.read().decode())
        pbf = a.pbf or download(candidates(slug, "-latest.osm.pbf"), os.path.join(a.raw, slug + "-latest.osm.pbf"))
        rows = read_pbf(pbf)
        entry = write_state(a.out, code, rows, rings, "OpenStreetMap via Geofabrik, " + os.path.basename(pbf))
        update_index(a.out, {code: entry})
        log(f"  {entry['counts']['w']:,} restricted roads, {entry['counts']['n']:,} barriers, {entry['counts']['p']:,} truck stops")
        if a.clean and not a.pbf:
            os.remove(pbf)
    log(f"Done. Files are in {a.out}/. Map data © OpenStreetMap contributors (ODbL).")


if __name__ == "__main__":
    main()
