"""Lake extents traced from synthetic masks, and checks on the published CSV."""
import csv
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from build_bounds import CUTS, PARTS, lonlat, trace, write_bounds
from prepare import add_bounds

ROOT = Path(__file__).resolve().parents[1]
X, Y = 7280, 3200


def masks(*keys):
    return {key: np.zeros((512, 512), dtype=bool) for key in keys}


def at(px, py):
    """Coordinates of a position in pixels from the corner of tile X, Y."""
    return lonlat(X*512 + px, Y*512 + py)


def extent(x0, y0, x1, y1):
    west, north = at(x0, y0)
    east, south = at(x1, y1)
    return west, south, east, north


class Trace(unittest.TestCase):
    def check(self, lake, expected, pixels):
        np.testing.assert_allclose(lake["bounds"], extent(*expected), atol=1e-9)
        self.assertEqual(lake["pixels"], pixels)

    def test_outer_pixel_edges_and_isolated_water(self):
        tiles = masks((X, Y))
        tiles[X, Y][10:20, 30:50] = True
        tiles[X, Y][20, 50] = True  # touches only at a corner
        tiles[X, Y][100:110, 100:110] = True
        lake, = trace(tiles, {"lake": at(35.5, 15.5)})[0].values()
        self.check(lake, (30, 10, 51, 21), 201)

    def test_concave_shape(self):
        tiles = masks((X, Y))
        tiles[X, Y][10:60, 10] = tiles[X, Y][10:60, 40] = True
        tiles[X, Y][59, 10:41] = True
        lakes, _ = trace(tiles, {"lake": at(10.5, 10.5)})
        self.check(lakes["lake"], (10, 10, 41, 60), 129)

    def test_across_tiles(self):
        tiles = masks((X, Y), (X+1, Y), (X, Y+1), (X+1, Y+1))
        tiles[X, Y][500:, 500:] = True
        tiles[X+1, Y+1][:5, :7] = True  # shares only the corner of four tiles
        lakes, _ = trace(tiles, {"lake": at(505.5, 505.5)})
        self.check(lakes["lake"], (500, 500, 519, 517), 144 + 35)
        tiles[X+1, Y][510, :20] = True
        lakes, _ = trace(tiles, {"lake": at(505.5, 505.5)})
        self.check(lakes["lake"], (500, 500, 532, 517), 144 + 35 + 20)

    def test_cut_separates_lakes(self):
        points = {"a": at(105.5, 105.5), "b": at(195.5, 195.5)}
        for line in ([at(150.5, 90), at(150.5, 210)],
                     [at(90, 210), at(210, 90)], [at(130, 95), at(170, 205)]):
            with self.subTest(line=line):
                tiles = masks((X, Y))
                tiles[X, Y][100:200, 100:200] = True
                with self.assertRaisesRegex(ValueError, "a.*b"):
                    trace(tiles, points)
                lakes, _ = trace(tiles, points, [line])
                self.assertLess(lakes["a"]["pixels"] + lakes["b"]["pixels"], 10000)
                self.assertGreater(lakes["a"]["pixels"] + lakes["b"]["pixels"], 9790)
                self.assertTrue(tiles[X, Y][100:200, 100:200].all())
        short = [at(150.5, 90), at(150.5, 180)]
        with self.assertRaisesRegex(ValueError, "a.*b"):
            trace(tiles, points, [short])

    def test_invalid_point(self):
        tiles = masks((X, Y))
        tiles[X, Y][10:20, 10:20] = True
        for point in (at(9.5, 15.5), at(20.5, 15.5), at(15.5, 25.5), at(600, 15)):
            with self.subTest(point=point), self.assertRaisesRegex(ValueError, "lake"):
                trace(tiles, {"lake": point})

    def test_detached_part(self):
        tiles = masks((X, Y), (X+1, Y))
        tiles[X, Y][10:20, 10:20] = True
        tiles[X+1, Y][30:35, 5:15] = True
        tiles[X, Y][100:110, 100:110] = tiles[X, Y][200:210, 200:210] = True
        points = {"a": at(15.5, 15.5), "b": at(105.5, 105.5)}
        lakes, rest = trace(tiles, points, parts={"a": at(520.5, 32.5)})
        self.check(lakes["a"], (10, 10, 527, 35), 150)
        self.check(lakes["b"], (100, 100, 110, 110), 100)
        self.assertEqual(len(rest), 10)
        for parts, message in (({"a": at(50.5, 50.5)}, "確認点.*a"),
                               ({"a": at(105.5, 105.5)}, "b.*a"),
                               ({"c": at(520.5, 32.5)}, "c")):
            with self.subTest(parts=parts), self.assertRaisesRegex(ValueError, message):
                trace(tiles, points, parts=parts)


class Published(unittest.TestCase):
    def setUp(self):
        with (ROOT / "docs/lakes.csv").open(encoding="utf-8-sig", newline="") as f:
            self.sites = [dict(prefecture=r["都道府県"], name=r["湖沼名"],
                               center=[float(r["確認点経度"]), float(r["確認点緯度"])])
                          for r in csv.DictReader(f) if r["配布単位"]]

    def test_csv(self):
        path = ROOT / "docs/lake-bounds.csv"
        with path.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        self.assertEqual(list(rows[0]), ["都道府県", "湖沼名", "西", "南", "東", "北"])
        self.assertEqual([(r["都道府県"], r["湖沼名"]) for r in rows],
                         [(s["prefecture"], s["name"]) for s in self.sites])
        self.assertEqual(len(rows), 67)
        for r, site in zip(rows, self.sites):
            with self.subTest(lake=r["湖沼名"]):
                west, south, east, north = (float(r[k]) for k in "西南東北")
                self.assertTrue(west < site["center"][0] < east)
                self.assertTrue(south < site["center"][1] < north)
                self.assertTrue(all(len(r[k].partition(".")[2]) <= 6 for k in "西南東北"))
        self.assertEqual(len({tuple(r[k] for k in "西南東北") for r in rows}), 67)
        boxes = {(r["都道府県"], r["湖沼名"]): [float(r[k]) for k in "西南東北"] for r in rows}
        self.assertEqual(set(PARTS), {("石川・福井", "北潟湖"), ("山梨", "精進湖")})
        for name, (lon, lat) in PARTS.items():
            west, south, east, north = boxes[name]
            self.assertTrue(west < lon < east and south < lat < north, name)

    def test_menu_requires_matching_bounds(self):
        good = {(s["prefecture"], s["name"]): (s["center"][0]-.01, s["center"][1]-.01,
                                                s["center"][0]+.01, s["center"][1]+.01)
                for s in self.sites}
        first = next(iter(good))
        missing = {k: v for k, v in good.items() if k != first}
        cases = {"missing": missing, "renamed": {**missing, ("北海道", "別の湖"): good[first]},
                 "extra": {**good, ("北海道", "別の湖"): good[first]},
                 "outside": {**good, first: (130, 30, 131, 31)}}
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "bounds.csv"
            write_bounds(path, good)
            self.assertTrue(path.read_bytes().startswith(b"\xef\xbb\xbf"))
            self.assertNotIn(b"\r", path.read_bytes())
            sites = add_bounds(self.sites, path)
            self.assertEqual(list(sites[0]), ["prefecture", "name", "center", "bounds"])
            np.testing.assert_allclose(sites[0]["bounds"], good[first], atol=1e-6)
            for name, bounds in cases.items():
                with self.subTest(case=name), self.assertRaises(ValueError):
                    write_bounds(path, bounds)
                    add_bounds(self.sites, path)
            write_bounds(path, good)
            with path.open("a", encoding="utf-8") as f:
                f.write(path.read_text(encoding="utf-8-sig").splitlines()[1] + "\n")
            with self.assertRaises(ValueError):
                add_bounds(self.sites, path)

    def test_cuts_are_short(self):
        self.assertTrue(CUTS)
        for (west, south), (east, north) in CUTS:
            self.assertLess(abs(east - west) + abs(north - south), 0.05)


if __name__ == "__main__":
    unittest.main()
