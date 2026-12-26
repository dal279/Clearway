#!/usr/bin/env python3
"""
Build Clearway's US bridge dataset (clearances, widths, weight postings) from federal data.

Sources
  1. FHWA National Bridge Inventory (NBI), delimited "all records" file
     (includes the "route under the bridge" records). ~620k highway bridges.
     Gives vertical clearances, horizontal openings and lateral clearances.
     https://www.fhwa.dot.gov/bridge/nbi/ascii.cfm  -> 2025 Data -> Delimited -> "all records"
  2. FRA Railroad Bridges (optional). Locates ~18,600 rail bridges over roads.
     These are the classic truck-strike bridges and are mostly NOT in the NBI.
     The file has no heights, so Clearway marks them "height unknown".
     https://data.transportation.gov/d/sqhc-f96h  (Export -> CSV)

Usage
  python3 tools/build_clearances.py --nbi ~/Downloads/2025allstatesallrecsdel.zip \
                                    --fra ~/Downloads/Railroad_Bridges.csv
  python3 tools/build_clearances.py --download        # try to fetch both automatically

Output (default ./data/clearances/)
  index.json          state -> bbox, record count, file name
  NJ.json, NY.json …  compact records the app loads for the states a route touches
  us_all.csv          every clearance record (no height filter), for analysis

Record kinds
  U  structure over a road: vertical clearance for traffic passing UNDER it
  O  overhead limit on the bridge deck (truss, portal bracing): for traffic driving ACROSS it
  W  narrow bridge deck: curb-to-curb width for traffic driving across (oversize loads)
  R  railroad bridge over a road (FRA): location only, height not in federal data
  P  bridge posted for load (Item 41 = P, or B = posting recommended, or R = other restriction)
  K  bridge closed to traffic (Item 41 = K)
     For P/K: "ps" = Item 41 code, "or" = operating rating in metric tons (rough capacity, not the sign),
     "pb" = Item 70 code, "wt" = posted limit in metric tons (filled from SNBI B.EP.04 once available)
Units are meters. Python 3.8+, standard library only.
"""
import argparse, csv, datetime, io, json, os, re, sys, urllib.request, zipfile
from collections import defaultdict

NBI_URL = "https://www.fhwa.dot.gov/bridge/nbi/2025allstatesallrecsdel.zip"
FRA_URL = "https://data.transportation.gov/api/views/sqhc-f96h/rows.csv?accessType=DOWNLOAD"

FIPS = {"01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC",
        "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY",
        "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT",
        "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH",
        "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT",
        "50": "VT", "51": "VA", "53": "WA", "54": "WV", "55": "WI", "56": "WY", "72": "PR", "78": "VI"}
NAMES = {"alabama": "AL", "alaska": "AK", "arizona": "AZ", "arkansas": "AR", "california": "CA", "colorado": "CO",
         "connecticut": "CT", "delaware": "DE", "district of columbia": "DC", "florida": "FL", "georgia": "GA",
         "hawaii": "HI", "idaho": "ID", "illinois": "IL", "indiana": "IN", "iowa": "IA", "kansas": "KS",
         "kentucky": "KY", "louisiana": "LA", "maine": "ME", "maryland": "MD", "massachusetts": "MA",
         "michigan": "MI", "minnesota": "MN", "mississippi": "MS", "missouri": "MO", "montana": "MT",
         "nebraska": "NE", "nevada": "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM",
         "new york": "NY", "north carolina": "NC", "north dakota": "ND", "ohio": "OH", "oklahoma": "OK",
         "oregon": "OR", "pennsylvania": "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
         "tennessee": "TN", "texas": "TX", "utah": "UT", "vermont": "VT", "virginia": "VA", "washington": "WA",
         "west virginia": "WV", "wisconsin": "WI", "wyoming": "WY", "puerto rico": "PR"}
ROUTE_PREFIX = {"1": "I-", "2": "US ", "3": "State Rte ", "4": "County Rd ", "5": "", "6": "", "7": "", "8": ""}

# NBI items we use: column suffix -> decimals implied when the value has no decimal point
NBI_COLS = {
    "state": ("_001", None), "struct": ("_008", None), "rec": ("_005A", None), "prefix": ("_005B", None),
    "routeno": ("_005D", None), "features": ("_006A", None), "carried": ("_007", None), "location": ("_009", None),
    "vclr_route": ("_010", 2),     # Item 10  inventory route minimum vertical clearance
    "lat": ("_016", None), "lon": ("_017", None), "year": ("_027", None),
    "hclr_route": ("_047", 1),     # Item 47  inventory route total horizontal clearance
    "roadway_w": ("_051", 1),      # Item 51  bridge roadway width curb-to-curb
    "vclr_over": ("_053", 2),      # Item 53  min vertical clearance over bridge roadway
    "under_ref": ("_054A", None),  # Item 54A reference feature (H highway / R railroad / N other)
    "vclr_under": ("_054B", 2),    # Item 54B min vertical underclearance
    "lat_ref": ("_055A", None),
    "lat_right": ("_055B", 1),     # Item 55B min lateral underclearance on right
    "lat_left": ("_056", 1),       # Item 56  min lateral underclearance on left
    "posting": ("_041", None),     # Item 41  open / posted / closed (A B D E G K P R)
    "or_method": ("_063", None),   # Item 63  operating rating method (6, 7, 8 = rating factor, not tons)
    "op_rating": ("_064", 1),      # Item 64  operating rating, metric tons
    "bridge_posting": ("_070", None),  # Item 70  capacity vs legal loads (5 = at/above legal ... 0 = 40%+ below)
}
REQUIRED = ["state", "struct", "rec", "lat", "lon", "vclr_route", "vclr_over", "under_ref", "vclr_under"]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def download(url, dest):
    log(f"Downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "Clearway data builder"})
    with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    return dest


def open_text(path):
    """Open a .csv/.txt, or the first text file inside a .zip, as text."""
    if path.lower().endswith(".zip"):
        z = zipfile.ZipFile(path)
        names = [n for n in z.namelist() if n.lower().endswith((".txt", ".csv"))]
        if not names:
            raise SystemExit(f"No .txt/.csv inside {path}")
        log(f"Reading {names[0]} from {os.path.basename(path)}")
        return io.TextIOWrapper(z.open(names[0]), encoding="latin-1", newline="")
    return open(path, encoding="latin-1", newline="")


def resolve_columns(header):
    up = [h.strip().strip("'\"").upper() for h in header]
    idx = {}
    for key, (suffix, _) in NBI_COLS.items():
        hit = [i for i, h in enumerate(up) if h.endswith(suffix)]
        if hit:
            idx[key] = hit[0]
    missing = [k for k in REQUIRED if k not in idx]
    if missing:
        raise SystemExit(f"NBI file is missing columns for {missing}.\nHeader starts: {up[:25]}")
    return idx


def detect_explicit_decimals(path, idx, sample=60000):
    """Some NBI exports write 4.75, others the raw digits 475. Decide per column."""
    explicit = {k: False for k, (_, d) in NBI_COLS.items() if d is not None and k in idx}
    with open_text(path) as f:
        rd = csv.reader(f, quotechar="'")
        next(rd)
        for n, row in enumerate(rd):
            if n >= sample:
                break
            for k in explicit:
                if not explicit[k] and idx[k] < len(row) and "." in row[idx[k]]:
                    explicit[k] = True
    return explicit


def num(raw, decimals, explicit):
    s = (raw or "").strip().strip("'\"")
    if not s:
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return v if explicit else v / (10 ** decimals)


def dms(raw, width):
    """NBI lat DDMMSSss (8 digits) / lon DDDMMSSss (9 digits) -> decimal degrees."""
    s = re.sub(r"\D", "", (raw or "").split(".")[0])
    if not s or int(s) == 0:
        return None
    s = s.zfill(width)
    d, m, sec = int(s[: width - 6]), int(s[width - 6: width - 4]), int(s[width - 4:]) / 100
    if m >= 60 or sec >= 60:
        return None
    return d + m / 60 + sec / 3600


def real_clearance(v, lo=2.0, hi=30.0):
    """NBI uses 99.99 for 'no restriction' and 0 for 'not applicable'."""
    return v if v is not None and lo <= v < hi else None


def clean(s):
    return re.sub(r"\s+", " ", (s or "").strip().strip("'\"")).strip()


def route_name(prefix, number):
    n = clean(number).lstrip("0")
    p = ROUTE_PREFIX.get(clean(prefix), "")
    return (p + n).strip() if n else ""


def read_nbi(path, narrow_m):
    with open_text(path) as f:
        header = next(csv.reader(f, quotechar="'"))
    idx = resolve_columns(header)
    explicit = detect_explicit_decimals(path, idx)
    log("Decimal style per item:", {k: ("explicit" if v else "implied") for k, v in explicit.items()})

    def g(row, key):
        i = idx.get(key)
        return row[i] if i is not None and i < len(row) else ""

    def n(row, key):
        return num(g(row, key), NBI_COLS[key][1], explicit.get(key, False))

    under_route = defaultdict(list)   # (state, struct) -> facts from "route under" records
    under_54 = {}                     # (state, struct) -> fact from item 54 on the bridge record
    others = []
    total = bad_loc = 0
    with open_text(path) as f:
        rd = csv.reader(f, quotechar="'")
        next(rd)
        for row in rd:
            total += 1
            if total % 100000 == 0:
                log(f"  {total:,} records…")
            sc = clean(g(row, "state"))
            st = FIPS.get(sc[:2] if len(sc) == 3 else sc.zfill(2))
            if not st:
                continue
            lat, lon = dms(g(row, "lat"), 8), dms(g(row, "lon"), 9)
            if lat is None or lon is None:
                bad_loc += 1
                continue
            lon = -lon
            if not (13 <= lat <= 72 and -180 <= lon <= -64):
                bad_loc += 1
                continue
            struct = clean(g(row, "struct"))
            key = (st, struct)
            base = {"state": st, "id": f"{st}-{struct}", "lat": round(lat, 6), "lng": round(lon, 6),
                    "yr": clean(g(row, "year")) or None}
            rec = clean(g(row, "rec")) or "1"
            if rec != "1":
                # A highway passing UNDER this structure; items 10 and 47 describe that route.
                v = real_clearance(n(row, "vclr_route"))
                h = real_clearance(n(row, "hclr_route"), 0.5, 200)
                if v is not None:
                    under_route[key].append({**base, "k": "U", "v": v, "h": h, "lr": None, "ll": None,
                                             "under": route_name(g(row, "prefix"), g(row, "routeno")) or clean(g(row, "features")),
                                             "over": clean(g(row, "carried"))})
                continue
            # Bridge ("on") record.
            over, feats = clean(g(row, "carried")), clean(g(row, "features"))
            if clean(g(row, "under_ref")).upper() == "H":
                v = real_clearance(n(row, "vclr_under"))
                if v is not None:
                    lr = real_clearance(n(row, "lat_right"), 0.1, 100) if clean(g(row, "lat_ref")).upper() == "H" else None
                    under_54[key] = {**base, "k": "U", "v": v, "h": None, "lr": lr,
                                     "ll": real_clearance(n(row, "lat_left"), 0.1, 100), "under": feats, "over": over}
            pst = clean(g(row, "posting")).upper()
            if pst in ("P", "B", "R", "K"):
                op = n(row, "op_rating") if clean(g(row, "or_method")) not in ("6", "7", "8") else None
                others.append({**base, "k": "K" if pst == "K" else "P", "v": None, "h": None, "lr": None, "ll": None,
                               "under": feats, "over": over, "ps": pst,
                               "or": op if op is not None and 2 <= op < 99 else None,
                               "pb": clean(g(row, "bridge_posting")) or None})
            v_on = real_clearance(n(row, "vclr_over"))
            w_on = real_clearance(n(row, "hclr_route"), 0.5, 200) or real_clearance(n(row, "roadway_w"), 0.5, 200)
            if v_on is not None:
                others.append({**base, "k": "O", "v": v_on, "h": w_on, "lr": None, "ll": None, "under": feats, "over": over})
            elif w_on is not None and w_on < narrow_m:
                others.append({**base, "k": "W", "v": None, "h": w_on, "lr": None, "ll": None, "under": feats, "over": over})

    facts = others[:]
    for key, f in under_54.items():
        if key not in under_route:          # prefer the route-under record (it has the horizontal opening)
            facts.append(f)
        else:
            for u in under_route[key]:      # copy lateral clearances onto it
                u["lr"], u["ll"] = f["lr"], f["ll"]
    for lst in under_route.values():
        facts.extend(lst)
    log(f"NBI: {total:,} records read, {bad_loc:,} without usable location, {len(facts):,} clearance records")
    return facts


def read_fra(path):
    out = []
    with open_text(path) as f:
        rd = csv.DictReader(f)
        cols = {c.lower(): c for c in rd.fieldnames or []}
        def g(row, name):
            c = cols.get(name)
            return row.get(c, "") if c else ""
        for row in rd:
            if "road" not in g(row, "crossing_type").lower():
                continue
            try:
                lat, lon = float(g(row, "latitude")), float(g(row, "longitude"))
            except ValueError:
                continue
            raw = clean(g(row, "state"))
            st = raw.upper() if len(raw) == 2 else NAMES.get(raw.lower())
            if not st:
                continue
            owner = clean(g(row, "rrowner"))
            out.append({"state": st, "id": f"FRA-{clean(g(row, 'uniqueid')) or clean(g(row, 'objectid'))}",
                        "lat": round(lat, 6), "lng": round(lon, 6), "yr": None, "k": "R", "v": None, "h": None,
                        "lr": None, "ll": None, "under": clean(g(row, "secondary_streetnames")),
                        "over": " ".join(x for x in [clean(g(row, "name")), f"({owner})" if owner else ""] if x)})
    log(f"FRA: {len(out):,} railroad bridges over roads")
    return out


COLS = ["id", "lat", "lng", "k", "v", "h", "lr", "ll", "under", "over", "yr", "ps", "or", "pb", "wt"]
NUMERIC = ("v", "h", "lr", "ll", "or", "wt")


def write(facts, out_dir, max_m, sources):
    os.makedirs(out_dir, exist_ok=True)
    rnd = lambda x: None if x is None else round(x, 2)
    with open(os.path.join(out_dir, "us_all.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["state"] + COLS)
        for r in facts:
            w.writerow([r["state"]] + [rnd(r.get(c)) if c in NUMERIC else r.get(c) for c in COLS])

    by_state = defaultdict(list)
    for r in facts:
        keep = r["k"] in ("R", "W", "P", "K") or (r["v"] is not None and r["v"] <= max_m)
        if keep:
            by_state[r["state"]].append(r)
    index = {"built": datetime.date.today().isoformat(), "maxClearanceM": max_m, "sources": sources, "states": {}}
    for st, rows in sorted(by_state.items()):
        rows.sort(key=lambda r: (r["lat"], r["lng"]))
        data = {"v": 2, "state": st, "cols": COLS,
                "rows": [[rnd(r.get(c)) if c in NUMERIC else r.get(c) for c in COLS] for r in rows]}
        with open(os.path.join(out_dir, f"{st}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, separators=(",", ":"))
        lats, lngs = [r["lat"] for r in rows], [r["lng"] for r in rows]
        index["states"][st] = {"file": f"{st}.json", "n": len(rows),
                               "bbox": [min(lats), min(lngs), max(lats), max(lngs)],
                               "counts": {k: sum(1 for r in rows if r["k"] == k) for k in "UOWRPK"}}
    with open(os.path.join(out_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, indent=1)
    n = sum(len(v) for v in by_state.values())
    log(f"Wrote {n:,} records for {len(by_state)} states to {out_dir}/ (plus us_all.csv with {len(facts):,})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--nbi", help="NBI delimited all-records file (.zip or .txt)")
    ap.add_argument("--fra", help="FRA Railroad Bridges CSV (optional)")
    ap.add_argument("--download", action="store_true", help="download missing source files into ./data/raw/")
    ap.add_argument("--out", default="data/clearances")
    ap.add_argument("--max-ft", type=float, default=16.5, help="keep vertical clearances at or under this in the app files")
    ap.add_argument("--narrow-ft", type=float, default=24, help="flag bridge decks narrower than this (oversize loads)")
    a = ap.parse_args()

    if a.download:
        os.makedirs("data/raw", exist_ok=True)
        try:
            a.nbi = a.nbi or download(NBI_URL, "data/raw/nbi_2025_all.zip")
        except Exception as e:
            raise SystemExit(f"NBI download failed ({e}).\nDownload the 2025 delimited 'all records' zip from "
                             "https://www.fhwa.dot.gov/bridge/nbi/ascii.cfm and pass it with --nbi PATH")
        try:
            a.fra = a.fra or download(FRA_URL, "data/raw/fra_railroad_bridges.csv")
        except Exception as e:
            log(f"FRA download failed ({e}); continuing without rail bridges.")
    if not a.nbi:
        ap.error("give --nbi PATH or --download")

    facts = read_nbi(a.nbi, a.narrow_ft * 0.3048)
    sources = ["FHWA National Bridge Inventory: " + os.path.basename(a.nbi)]
    if a.fra:
        facts += read_fra(a.fra)
        sources.append("FRA Railroad Bridges: " + os.path.basename(a.fra))
    write(facts, a.out, a.max_ft * 0.3048, sources)


if __name__ == "__main__":
    main()
