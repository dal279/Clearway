"""A tiny map pack for the browser tests: Protomaps-style vector tiles (earth, a highway along lat 40, a town label)
covering the test routes between lng -75 and -74. Same format as a real pack from tools/build_map_pack.py."""
import gzip, math, sys
import mapbox_vector_tile
from pmtiles.tile import zxy_to_tileid, TileType, Compression
from pmtiles.writer import Writer

BBOX = (-75.08, 39.95, -73.92, 40.35)          # lon0, lat0, lon1, lat1
MINZ, MAXZ = 5, 15


def tile_xy(lat, lng, z):
    n = 2 ** z
    s = math.sin(math.radians(lat))
    return (lng + 180) / 360 * n, (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n


def tile(z, x, y):
    px = lambda lat, lng: tuple(round((v - o) * 4096) for v, o in zip(tile_xy(lat, lng, z), (x, y)))
    road = [px(40.0, -75.2), px(40.0, -73.8)]
    layers = [
        {"name": "earth", "features": [{"geometry": "POLYGON ((-64 -64, 4160 -64, 4160 4160, -64 4160, -64 -64))", "properties": {"kind": "earth"}}]},
        {"name": "roads", "features": [{"geometry": f"LINESTRING ({road[0][0]} {road[0][1]}, {road[1][0]} {road[1][1]})",
                                         "properties": {"kind": "highway", "name": "Test Highway", "ref": "T-1"}}]},
    ]
    tx, ty = px(40.05, -74.5)
    if -64 <= tx <= 4160 and -64 <= ty <= 4160:
        layers.append({"name": "places", "features": [{"geometry": f"POINT ({tx} {ty})", "properties": {"kind": "locality", "name": "Testville", "min_zoom": 5, "population_rank": 9}}]})
    return gzip.compress(mapbox_vector_tile.encode(layers, default_options={"y_coord_down": True, "extents": 4096}))


def main(out):
    entries = []
    for z in range(MINZ, MAXZ + 1):
        x0, y1 = (int(v) for v in tile_xy(BBOX[1], BBOX[0], z))
        x1, y0 = (int(v) for v in tile_xy(BBOX[3], BBOX[2], z))
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                entries.append((zxy_to_tileid(z, x, y), z, x, y))
    entries.sort()
    with open(out, "wb") as f:
        w = Writer(f)
        for tid, z, x, y in entries:
            w.write_tile(tid, tile(z, x, y))
        w.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP, "min_zoom": MINZ, "max_zoom": MAXZ,
                    "min_lon_e7": int(BBOX[0] * 1e7), "min_lat_e7": int(BBOX[1] * 1e7), "max_lon_e7": int(BBOX[2] * 1e7), "max_lat_e7": int(BBOX[3] * 1e7),
                    "center_zoom": 10, "center_lon_e7": int(-74.5e7), "center_lat_e7": int(40.1e7)},
                   {"name": "Clearway test pack", "attribution": "© OpenStreetMap contributors"})
    return len(entries)


if __name__ == "__main__":
    print(main(sys.argv[1]), "tiles")
