import json
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

import lakebed as lb
from build_levels import encode_levels


def png(cm):
    a = np.zeros((256, 256, 3), dtype="uint8")
    for i in range(3):
        a[..., i] = (cm >> (16-8*i)) & 255
    stream = BytesIO()
    Image.fromarray(a).save(stream, format="PNG")
    return stream.getvalue()


def sample():
    y, x = np.indices((256, 256))
    depth = np.rint(14000 + 12000*np.cos(x / 60)*np.sin(y / 90)).astype("int32")
    depth[x + y < 80] = 0x800000
    depth[0, :5] = [0, 42340, 55, 111, -1]
    surface = np.full_like(depth, 24900)
    surface[0, :5] = [0, 24900, -35, 0x800000, 30]
    return png(depth), png(surface)


class Lakebed(unittest.TestCase):
    def test_surface_runs(self):
        na = -8388608
        self.assertIsNone(encode_levels(np.array([na, na])))
        self.assertEqual(encode_levels(np.array([na, 0, na, 0])), 0)
        self.assertEqual(encode_levels(np.array([[na, -35, na], [-35, 24900, -35]])),
                         [0, -35, 4, 24900, 5, -35])

    def test_signed(self):
        rgba = lb.convert(*sample())
        self.assertEqual(rgba[0, :, 3][:6].tolist(), [255,255,255,0,0,0])
        r, g, b = rgba[0, :3, :3].astype(float).T
        np.testing.assert_allclose(r*256 + g + b/256 - 32768, [0, -174.4, -.9], atol=1/512)

    def test_quad(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            keys = {(40,60),(41,60),(41,61)}
            for x,y in keys:
                for name, value in [(lb.DEPTH, (x+y)*100), (lb.SURFACE, 10000)]:
                    p = lb.tile_path(root, name, (x,y))
                    p.parent.mkdir(exist_ok=True, parents=True)
                    p.write_bytes(png(value))
            out = root / "out"
            report = lb.generate(root, out, keys, "test")
            self.assertEqual(report["valid_pixels"], 3*256*256)
            self.assertEqual(report["tiles"], 1)
            packed = out.read_bytes()
            reader = lb.Reader(lambda offset, size: packed[offset:offset+size])
            self.assertEqual(reader.header()["tile_type"], lb.TileType.WEBP)
            self.assertEqual(reader.metadata()["encoding"], "terrarium")
            with Image.open(BytesIO(reader.get(13,20,30))) as im:
                self.assertEqual(im.getpixel((0,0)), (128,0,0,255))
                self.assertEqual(im.getpixel((256,0)), (127,255,0,255))
                self.assertEqual(im.getpixel((256,256)), (127,254,0,255))
                self.assertEqual(im.getpixel((0,256)), (0,0,0,0))
            with self.assertRaises(ValueError):
                lb.generate(root, root/"bad", {(40,61)}, "test")

    def test_resume_between_layers(self):
        key = (14000, 6200)
        depth, level = sample()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch.object(lb, "fetch", side_effect=[depth, KeyboardInterrupt]):
                self.assertEqual(lb.cached(root, lb.DEPTH, key), depth)
                with self.assertRaises(KeyboardInterrupt):
                    lb.cached(root, lb.SURFACE, key)
            with patch.object(lb, "fetch", return_value=level) as request:
                self.assertEqual(lb.cached(root, lb.DEPTH, key), depth)
                self.assertEqual(lb.cached(root, lb.SURFACE, key), level)
                request.assert_called_once_with(f"{lb.ROOT}/{lb.SURFACE}/14/14000/6200.png")

    def test_catalog(self):
        html = '<a href="https://maps.gsi.go.jp/#13/39.72/140.66/">湖</a>'
        with patch.object(lb, "fetch", return_value=html.encode()), patch.object(lb, "cached") as read:
            x,y,_ = lb.mercantile.tile(140.66,39.72,14)
            keys = {(x,y), (x+1,y), (x+2,y+1)}
            data = png(0)
            read.side_effect = lambda folder, name, key: data if key in keys else None
            self.assertEqual(lb.discover(Path("unused")), (keys, []))
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/"index.csv"
            p.write_text("14/32/53.png,1,100,xyz\n13/15/20.png,1,100,xyz\n")
            self.assertEqual(lb.manifest(p), {(32,53)})


if __name__ == "__main__":
    unittest.main()
