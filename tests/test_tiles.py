"""Synthetic projected grid and independent checks on the resulting PNG pixels."""
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile
import json

import mercantile
import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_origin
from rasterio.warp import transform

from legacy.preview import make_preview
from legacy.lake_tiles import build, decode, encode, read_source, MISSING


def fixture(folder):
    folder.mkdir(exist_ok=True, parents=True)
    # Centre the grid on a corner shared by four XYZ tiles.
    corner = mercantile.ul(*mercantile.tile(144.34, 43.95, 14))
    x, y = transform("EPSG:4326", "EPSG:6681", [corner.lng], [corner.lat])
    grid = from_origin(x[0] - 1000, y[0] + 900, 10, 10)
    j, i = np.indices((180, 200))
    r = ((i-105)/93)**2 + ((j-88 + 17*np.sin(i/28))/75)**2
    values = np.round(np.maximum(0, 1-r) * (22 + 7*np.cos(i/21)), 2).astype("float32")
    values[r > 1] = MISSING
    values[(i-61)**2 + (j-62)**2 < 144] = -1111
    values[70:80, 120:135] = 0
    tif = folder / "sample-dem-2026_ras.tif"
    with rasterio.open(tif, "w", driver="GTiff", crs="EPSG:6681", transform=grid,
                       width=200, height=180, count=1, dtype="float32", nodata=MISSING) as dst:
        dst.write(values, 1)
    archive = folder / "sample.zip"
    with ZipFile(archive, "w") as z:
        z.write(tif, "dem/" + tif.name)
        z.writestr("background.tif", b"ignored")
    meta = dict(id="sample", name="テスト湖（合成データ）", surface_m=12.34,
                source="動作確認用の架空の湖。実測値ではありません。", survey_year=None)
    (folder / "sample.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    return archive, meta, values, grid


class TestTiles(unittest.TestCase):
    def test_roundtrip(self):
        values = np.array([[MISSING, 0, 0.01, 2.55, 2.56, 423.45, 655.36]], dtype="float32")
        rgba = encode(values)
        self.assertEqual(rgba[0, 0, 3], 0)
        self.assertEqual(rgba[0, 1].tolist(), [0, 0, 0, 255])
        self.assertTrue(np.isnan(decode(rgba)[0, 0]))
        np.testing.assert_allclose(decode(rgba)[0, 1:], values[0, 1:], atol=0.00005)

    def test_archive_and_direct(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            archive, meta, original, grid = fixture(root)
            arr = read_source(archive)[0]
            np.testing.assert_array_equal(arr, read_source(next(root.glob("*.tif")))[0])
            np.testing.assert_array_equal(arr, np.where(original < 0, MISSING, original))
            report = build(archive, meta, root / "out", 10, 15)
            self.assertEqual(report["zoom_counts"][14], 4)
            self.assertGreater(report["grid"]["unmeasured_cells"], 0)
            self.assertEqual(report["grid"]["min_m"], 0)
            self.assertTrue((root / "out/sample/metadata.json").is_file())
            preview = make_preview(root / "out/sample").read_text(encoding="utf-8")
            self.assertIn("テスト湖（合成データ）", preview)
            self.assertIn("data:image/png;base64,", preview)
            self.assertNotIn("https://", preview)
            with self.assertRaises(FileExistsError):
                build(archive, meta, root / "out", 14, 14)
            # Transform centres of sampled PNG pixels back to the original grid.
            # Check both sides of all tile seams, including transparent pixels.
            sample = [0, 1, 15, 63, 95, 127, 160, 191, 223, 254, 255]
            rows, cols = np.meshgrid(sample, sample)
            for p in (root / "out/sample").glob("*/*/*.png"):
                t = mercantile.Tile(int(p.parent.name), int(p.stem), int(p.parent.parent.name))
                left, bottom, right, top = mercantile.xy_bounds(t)
                x = left + (cols.ravel()+0.5)*(right-left)/256
                y = top - (rows.ravel()+0.5)*(top-bottom)/256
                east, north = transform("EPSG:3857", "EPSG:6681", x, y)
                ix, iy = ~grid * (np.array(east), np.array(north))
                ix, iy = np.floor(ix).astype(int), np.floor(iy).astype(int)
                inside = (ix >= 0) & (ix < 200) & (iy >= 0) & (iy < 180)
                expected = np.full(ix.shape, np.nan)
                expected[inside] = original[iy[inside], ix[inside]]
                expected[expected < 0] = np.nan
                with Image.open(p) as im:
                    actual = decode(np.asarray(im))[rows, cols].ravel()
                np.testing.assert_allclose(actual, expected, atol=0.005, err_msg=str(t))

    def test_bad_input(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            archive, meta, _, _ = fixture(root)
            with self.assertRaises(ValueError):
                build(archive, dict(meta, bounds_check=[130, 30, 131, 31]), root, 12, 14)
            with self.assertRaises(ValueError):
                build(archive, dict(meta, id="../bad"), root, 12, 14)
            tif = next(root.glob("*.tif"))
            with rasterio.open(tif, "r+") as ds:
                ds.nodata = 0
            with self.assertRaises(ValueError):
                read_source(tif)


if __name__ == "__main__":
    unittest.main()
