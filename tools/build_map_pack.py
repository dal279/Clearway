#!/usr/bin/env python3
"""Build Clearway's offline map pack: OpenStreetMap vector tiles for the states you drive, in one .pmtiles file.

The app's "Save for offline" button copies the tiles along a planned route out of this file onto the phone.
(OpenStreetMap's own tile server forbids offline use and prefetching, so the app never downloads from it.)

The tiles come from the free Protomaps daily build of OpenStreetMap (ODbL; credit "© OpenStreetMap contributors").
`pmtiles extract` reads only the parts it needs over the network, so a region doesn't mean downloading the planet.

Needs the pmtiles command-line tool, a single file: https://github.com/protomaps/go-pmtiles/releases
  (on a Mac: download the Darwin zip for your chip, unzip, and put `pmtiles` on your PATH or pass --pmtiles).

Usage:
  python3 tools/build_map_pack.py NJ PA NY            # states, outlines from Geofabrik
  python3 tools/build_map_pack.py NJ --dry-run        # just print how big it would be
  python3 tools/build_map_pack.py --bbox=-75.6,38.9,-73.9,41.4 --maxzoom 14
Then host the app with data/map/clearway.pmtiles next to it (the default the app looks for).

Size guide: a state at --maxzoom 15 is roughly a few hundred MB; --maxzoom 14 is about a quarter of that.
The app draws past the last zoom by enlarging, and only copies a narrow strip along each route to the phone.
"""
import argparse, datetime, json, os, shutil, subprocess, sys, tempfile, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_osm_data import STATES, candidates, fetch_first, parse_poly, simplify_ring  # noqa: E402

BUILDS = "https://build.protomaps.com/"
UA = {"User-Agent": "Clearway map pack builder"}


def latest_build(days=10, opener=None, today=None):
    """URL of the newest Protomaps daily build that exists (they keep about a week)"""
    opener = opener or (lambda u: urllib.request.urlopen(urllib.request.Request(u, method="HEAD", headers=UA), timeout=30))
    today = today or datetime.datetime.now(datetime.timezone.utc).date()
    for i in range(days):
        url = f"{BUILDS}{today - datetime.timedelta(days=i):%Y%m%d}.pmtiles"
        try:
            opener(url)
            return url
        except Exception:  # noqa: BLE001 - not built yet / already removed
            continue
    raise SystemExit("Couldn't find a recent Protomaps build. Pick one at https://maps.protomaps.com/builds and pass --source.")


def region_geojson(rings_by_state):
    """State outlines ([[lat, lng], …] rings) → one GeoJSON MultiPolygon (lng, lat order, closed rings)"""
    polys = []
    for rings in rings_by_state:
        for ring in rings:
            r = simplify_ring(ring, 0.005)
            coords = [[round(lng, 5), round(lat, 5)] for lat, lng in r]
            if coords[0] != coords[-1]:
                coords.append(coords[0])
            if len(coords) >= 4:
                polys.append([coords])
    return {"type": "Feature", "properties": {}, "geometry": {"type": "MultiPolygon", "coordinates": polys}}


def extract_cmd(pmtiles, source, out, region=None, bbox=None, maxzoom=15, dry_run=False, threads=4):
    cmd = [pmtiles, "extract", source, out, f"--maxzoom={maxzoom}", f"--download-threads={threads}"]
    cmd.append(f"--region={region}" if region else f"--bbox={bbox}")
    if dry_run:
        cmd.append("--dry-run")
    return cmd


def main(argv=None):
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("states", nargs="*", help="two-letter state codes, e.g. NJ PA")
    a.add_argument("--bbox", help="instead of states: MIN_LON,MIN_LAT,MAX_LON,MAX_LAT")
    a.add_argument("--maxzoom", type=int, default=15, help="most detailed zoom to keep (default 15)")
    a.add_argument("--out", default=os.path.join("data", "map", "clearway.pmtiles"))
    a.add_argument("--source", help="a Protomaps build URL (default: the newest daily build)")
    a.add_argument("--pmtiles", default="pmtiles", help="path to the pmtiles tool")
    a.add_argument("--dry-run", action="store_true", help="show the size without downloading")
    o = a.parse_args(argv)
    if not o.states and not o.bbox:
        a.error("give state codes or --bbox")
    bad = [s for s in o.states if s.upper() not in STATES]
    if bad:
        a.error("unknown state code(s): " + ", ".join(bad))
    tool = shutil.which(o.pmtiles) or (o.pmtiles if os.path.exists(o.pmtiles) else None)
    if not tool:
        raise SystemExit("The pmtiles tool wasn't found. Download it from https://github.com/protomaps/go-pmtiles/releases "
                         "and put it on your PATH, or pass --pmtiles /path/to/pmtiles.")
    source = o.source or latest_build()
    print("Source:", source)
    region = None
    if o.states:
        rings = []
        for code in o.states:
            _, resp = fetch_first(candidates(STATES[code.upper()], ".poly"))
            rings.append(parse_poly(resp.read().decode()))
            print(f"  outline: {code.upper()}")
        fd, region = tempfile.mkstemp(suffix=".geojson")
        with os.fdopen(fd, "w") as f:
            json.dump(region_geojson(rings), f)
    os.makedirs(os.path.dirname(os.path.abspath(o.out)), exist_ok=True)
    cmd = extract_cmd(tool, source, o.out, region=region, bbox=o.bbox, maxzoom=o.maxzoom, dry_run=o.dry_run)
    print(" ".join(cmd))
    try:
        subprocess.run(cmd, check=True)
    finally:
        if region:
            os.remove(region)
    if not o.dry_run:
        print(f"Done: {o.out} ({os.path.getsize(o.out) / 1e6:.0f} MB). Map data © OpenStreetMap contributors (ODbL), tiles by Protomaps.")


if __name__ == "__main__":
    main()
