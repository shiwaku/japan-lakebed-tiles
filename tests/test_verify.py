import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from lakebed import DEPTH, SURFACE, generate, tile_path
from tests.test_lakebed import png
from verify import checkpoints, verify


class Verify(unittest.TestCase):
    def test_public_coverage(self):
        path = Path(__file__).resolve().parents[1] / "docs/lakes.csv"
        with path.open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        self.assertEqual(len(rows), 80)
        groups = {r["配布単位"] for r in rows if r["配布単位"]}
        self.assertEqual(len(groups), 57)
        names = [p[2] for points in checkpoints(path).values() for p in points]
        self.assertEqual(len(set(names)), 67)

    def test_archive_and_points(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            csv_path = root / "check.csv"
            csv_path.write_text("都道府県,湖沼名,配布単位,基準水面m,確認点経度,確認点緯度\n"
                                "秋田,田沢湖,田沢湖,249.0,140.66195,39.720359\n", encoding="utf8")
            xy, = checkpoints(csv_path)
            keys = {xy, (xy[0]+2, xy[1])}
            for key in keys:
                for name, value in ((DEPTH, 42340 if key == xy else 0x800000), (SURFACE, 24900)):
                    p = tile_path(root, name, key)
                    p.parent.mkdir(exist_ok=True, parents=True)
                    p.write_bytes(png(value))
            out = root / "test.pmtiles"
            geo = root / "footprints.geojson"
            generate(root, out, keys, "test")
            stats = verify(out, root, geo, csv_path)
            self.assertEqual(stats["checked_lakes"], 1)
            self.assertEqual(stats["tiles"], 1)
            self.assertEqual(stats["valid_pixels"], 65536)
            self.assertLessEqual(stats["max_error_m"], 1/512)
            self.assertEqual(len(json.loads(geo.read_text(encoding="utf8"))["features"]), 2)
            tile_path(root, DEPTH, xy).write_bytes(png(40000))
            with self.assertRaisesRegex(ValueError, "標高の変換誤差"):
                verify(out, root)
            tile_path(root, DEPTH, xy).write_bytes(png(0x800000))
            with self.assertRaisesRegex(ValueError, "欠測マスク"):
                verify(out, root)
