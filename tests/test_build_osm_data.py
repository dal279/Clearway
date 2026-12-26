"""Unit tests for tools/build_osm_data.py (the parts that don't need pyosmium or a download).
Run:  python3 -m unittest discover -s tests -p 'test_*.py'"""
import json, os, sys, tempfile, unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import build_osm_data as b  # noqa: E402

POLY = """new-jersey
1
   -75.0   40.0
   -74.0   40.0
   -74.0   41.0
   -75.0   41.0
   -75.0   40.0
END
!2
   -74.6   40.4
   -74.4   40.4
   -74.4   40.6
   -74.6   40.4
END
END
"""


class Build(unittest.TestCase):
    def test_filters(self):
        self.assertTrue(b.is_restriction({"maxheight": "12'6\""}))
        self.assertTrue(b.is_restriction({"hgv": "no"}))
        self.assertFalse(b.is_restriction({"hgv": "designated"}))
        self.assertTrue(b.is_truck_poi({"amenity": "fuel", "name": "Love's Travel Stop"}))
        self.assertTrue(b.is_truck_poi({"amenity": "fuel", "hgv": "yes"}))
        self.assertFalse(b.is_truck_poi({"amenity": "fuel", "name": "Shell"}))
        self.assertTrue(b.is_truck_poi({"highway": "rest_area"}))
        self.assertFalse(b.is_truck_poi({"highway": "rest_area", "hgv": "no"}))
        self.assertTrue(b.is_truck_poi({"amenity": "parking", "hgv": "designated"}))

    def test_weigh_stations(self):
        self.assertTrue(b.is_weigh_station({"amenity": "weigh_station"}))
        self.assertTrue(b.is_weigh_station({"highway": "service", "service": "weigh_station"}))
        self.assertTrue(b.is_weigh_station({"amenity": "weighbridge", "name": "I-80 Weigh Station"}))
        self.assertTrue(b.is_weigh_station({"amenity": "weighbridge", "name": "Port of Entry"}))
        self.assertFalse(b.is_weigh_station({"amenity": "weighbridge", "name": "Smith Quarry Scale"}))
        self.assertFalse(b.is_weigh_station({"amenity": "weighbridge"}))

    def test_download_urls_follow_geofabrik_layouts(self):
        self.assertEqual(b.candidates("district-of-columbia", ".poly"), [
            "https://download.geofabrik.de/north-america/us/district-of-columbia/district-of-columbia.poly",
            "https://download.geofabrik.de/north-america/us/district-of-columbia.poly"])
        tried = []
        def opener(u):
            tried.append(u)
            if "/new-jersey/" in u:
                raise OSError("404")
            return "ok"
        self.assertEqual(b.fetch_first(b.candidates("new-jersey", "-latest.osm.pbf"), opener),
                         ("https://download.geofabrik.de/north-america/us/new-jersey-latest.osm.pbf", "ok"))
        self.assertEqual(len(tried), 2)
        with self.assertRaises(SystemExit):
            b.fetch_first(["x"], lambda u: (_ for _ in ()).throw(OSError("down")))

    def test_rows(self):
        w = b.make_row("w", 5, {"maxheight": "4.0", "highway": "primary", "surface": "asphalt"}, [(40.1, -74.2), (40.2, -74.3), (40.3, -74.4)])
        self.assertEqual(w, [5, "w", 40.2, -74.3, {"maxheight": "4.0"}, [40.1, -74.2, 40.2, -74.3, 40.3, -74.4]])
        p = b.make_row("p", 6, {"amenity": "fuel", "name": "Pilot", "fuel:diesel": "yes"}, [(40.123456, -74.987654)])
        self.assertEqual(p, [6, "p", 40.12346, -74.98765, {"amenity": "fuel", "name": "Pilot"}, None])

    def test_poly_drops_holes_and_simplifies(self):
        rings = b.parse_poly(POLY)
        self.assertEqual(len(rings), 1)
        self.assertEqual(rings[0][0], [40.0, -75.0])
        self.assertEqual(len(b.simplify_ring(rings[0])), 5)

    def test_write_and_index_merge(self):
        with tempfile.TemporaryDirectory() as d:
            rows = [b.make_row("w", 1, {"maxweight": "10"}, [(40.5, -74.5), (40.6, -74.5)])]
            e = b.write_state(d, "NJ", rows, b.parse_poly(POLY), "test")
            b.update_index(d, {"NJ": e})
            b.update_index(d, {"NY": dict(e, file="NY.json")})
            idx = json.load(open(os.path.join(d, "index.json")))
            self.assertEqual(sorted(idx["states"]), ["NJ", "NY"])
            self.assertEqual(idx["states"]["NJ"]["bbox"], [40.0, -75.0, 41.0, -74.0])
            data = json.load(open(os.path.join(d, "NJ.json")))
            self.assertEqual(data["cols"], b.COLS)
            self.assertEqual(data["rows"][0][5], [40.5, -74.5, 40.6, -74.5])

    def test_read_real_osm_file_with_pyosmium(self):
        try:
            import osmium  # noqa: F401
        except ImportError:
            self.skipTest("pyosmium not installed")
        xml = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6" generator="test">
  <node id="1" lat="40.50" lon="-74.50" version="1"/>
  <node id="2" lat="40.51" lon="-74.50" version="1"/>
  <node id="3" lat="40.52" lon="-74.50" version="1"><tag k="barrier" v="height_restrictor"/><tag k="maxheight" v="3.5"/></node>
  <node id="4" lat="40.53" lon="-74.49" version="1"><tag k="amenity" v="fuel"/><tag k="name" v="Pilot Travel Center"/></node>
  <node id="5" lat="40.53" lon="-74.48" version="1"><tag k="amenity" v="fuel"/><tag k="name" v="Shell"/></node>
  <node id="6" lat="40.60" lon="-74.40" version="1"/><node id="7" lat="40.60" lon="-74.39" version="1"/>
  <node id="8" lat="40.61" lon="-74.39" version="1"/><node id="9" lat="40.61" lon="-74.40" version="1"/>
  <way id="100" version="1"><nd ref="1"/><nd ref="2"/><tag k="highway" v="primary"/><tag k="maxheight" v="12'6&quot;"/><tag k="name" v="Low Rd"/></way>
  <way id="101" version="1"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/><tag k="hgv" v="no"/></way>
  <way id="102" version="1"><nd ref="1"/><nd ref="2"/><tag k="highway" v="primary"/></way>
  <way id="103" version="1"><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="9"/><nd ref="6"/><tag k="amenity" v="parking"/><tag k="hgv" v="designated"/></way>
</osm>"""
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.osm")
            open(path, "w").write(xml)
            rows = b.read_pbf(path)
        by = {(r[1], r[0]): r for r in rows}
        self.assertEqual(sorted(by), [("n", 3), ("p", 4), ("p", 103), ("w", 100), ("w", 101)])
        self.assertEqual(by[("w", 100)][4], {"maxheight": "12'6\"", "name": "Low Rd"})
        self.assertEqual(by[("w", 100)][5], [40.5, -74.5, 40.51, -74.5])
        self.assertAlmostEqual(by[("p", 103)][2], 40.604, places=3)    # centroid of the parking lot


if __name__ == "__main__":
    unittest.main()
