import datetime, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import build_map_pack as m  # noqa: E402


class MapPackTest(unittest.TestCase):
    def test_latest_build_steps_back_to_one_that_exists(self):
        tried = []
        def opener(u):
            tried.append(u)
            if not u.endswith("20261221.pmtiles"):
                raise OSError("404")
        url = m.latest_build(opener=opener, today=datetime.date(2026, 12, 23))
        self.assertEqual(url, "https://build.protomaps.com/20261221.pmtiles")
        self.assertEqual(len(tried), 3)
        with self.assertRaises(SystemExit):
            m.latest_build(days=2, opener=lambda u: (_ for _ in ()).throw(OSError()), today=datetime.date(2026, 12, 23))

    def test_region_is_a_closed_lng_lat_multipolygon(self):
        nj = [[38.9, -75.6], [38.9, -73.9], [41.4, -73.9], [41.4, -75.6], [38.9, -75.6]]
        pa = [[39.7, -80.5], [39.7, -74.7], [42.3, -74.7], [42.3, -80.5]]
        g = m.region_geojson([[nj], [pa]])
        polys = g["geometry"]["coordinates"]
        self.assertEqual(g["geometry"]["type"], "MultiPolygon")
        self.assertEqual(len(polys), 2)
        for (ring,) in polys:
            self.assertEqual(ring[0], ring[-1])
        self.assertEqual(polys[0][0][0], [-75.6, 38.9])          # lng first

    def test_extract_command(self):
        self.assertEqual(m.extract_cmd("pmtiles", "https://build.protomaps.com/20261221.pmtiles", "out.pmtiles", region="r.geojson", maxzoom=14),
                         ["pmtiles", "extract", "https://build.protomaps.com/20261221.pmtiles", "out.pmtiles", "--maxzoom=14", "--download-threads=4", "--region=r.geojson"])
        cmd = m.extract_cmd("pmtiles", "src", "o", bbox="-75.6,38.9,-73.9,41.4", dry_run=True)
        self.assertIn("--bbox=-75.6,38.9,-73.9,41.4", cmd)
        self.assertEqual(cmd[-1], "--dry-run")


if __name__ == "__main__":
    unittest.main()
