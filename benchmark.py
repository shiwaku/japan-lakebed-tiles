"""Offline smoke test with repeated synthetic PNGs, no network."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from tests.test_lakebed import sample
from lakebed import DEPTH, SURFACE, generate, tile_path


def run():
    with TemporaryDirectory(dir=".") as d:
        root = Path(d)
        keys = {(x, y) for x in range(40) for y in range(26) if x < 38 or y < 6}
        pair = sample()
        for key in keys:
            for name, png in zip((DEPTH, SURFACE), pair):
                p = tile_path(root, name, key)
                p.parent.mkdir(exist_ok=True, parents=True)
                p.write_bytes(png)
        start = perf_counter()
        result = generate(root, root/"tiles", keys, "synthetic")
        print(len(keys), result["tiles"], round(perf_counter()-start, 2), "s", result["webp_bytes"], "WebP bytes", result["archive_bytes"], "PMTiles bytes")


if __name__ == "__main__":
    run()
