"""Trace each lake's extent in the archive from its checkpoint in docs/lakes.csv."""
import argparse
import csv
from io import BytesIO
import math
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
from PIL import Image
from pmtiles.reader import Reader, all_tiles
from pmtiles.tile import TileType

ARCHIVE = "https://catalog.shi-works.com/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles"
ZOOM, SIZE = 13, 512
WORLD = SIZE << ZOOM
RADIUS = 6378137

# Lakes sharing water in the archive are cut at the narrowest place in the valid-pixel mask
# (minimum vertex cut at full resolution). Each line overshoots the shore by a pixel.
# Ogawara / Uchinuma and Kitaura / Sotonasakaura are already separated by missing pixels.
CUTS = (
    # The channel between Kutcharo's Konuma and Onuma, 4 pixels wide.
    ((142.300801, 45.158165), (142.300801, 45.157863)),
    # The only link between Onuma and Konuma in Hokkaido, 3 pixels wide.
    ((140.666585, 41.989130), (140.666585, 41.988875)),
    # The opening between Lake Suigetsu and Lake Suga, 32 pixels wide.
    ((135.892682, 35.585677), (135.892682, 35.583374)),
    # The channel between Lake Suigetsu and Lake Mikata, 8 pixels wide.
    ((135.878091, 35.576323), (135.878091, 35.575695)),
)

# Parts of a lake that the archive separates from its checkpoint by missing pixels.
PARTS = {
    # Downstream of the road bridge, where the reference level differs (0.38 m, not 0.26 m).
    ("石川・福井", "北潟湖"): (136.250296, 36.291780),
    # The pool beyond the south shore, surveyed with the lake at the same 900.0 m level.
    ("山梨", "精進湖"): (138.607421, 35.481815),
}


def pixel(lon, lat):
    y = math.asinh(math.tan(math.radians(lat))) / math.pi
    return (lon + 180) / 360 * WORLD, (1 - y) / 2 * WORLD


def lonlat(x, y):
    return x / WORLD * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2*y/WORLD))))


def read_archive(source):
    if not source.startswith("https://"):
        return Path(source).read_bytes()
    request = Request(source, headers={"User-Agent": "japan-lakebed-tiles/1.0 (lake bounds)"})
    with urlopen(request, timeout=60) as response:
        return response.read()


def read_masks(blob):
    get = lambda offset, n: blob[offset:offset+n]
    reader = Reader(get)
    header, metadata = reader.header(), reader.metadata()
    if (header["tile_type"] != TileType.WEBP or header["min_zoom"] != ZOOM
            or header["max_zoom"] != ZOOM):
        raise ValueError("Z13のWebPアーカイブではありません")
    tiles = {}
    for (_, x, y), data in all_tiles(get):
        with Image.open(BytesIO(data)) as image:
            if image.size != (SIZE, SIZE):
                raise ValueError(f"不正な画像 13/{x}/{y}")
            tiles[x, y] = np.asarray(image.convert("RGBA"))[..., 3] == 255
    if len(tiles) != metadata["tiles"]:
        raise ValueError("タイル数がメタデータと異なります")
    return tiles


def cut_pixels(start, end):
    """Pixels under a line, joined by their edges so that 8-connected tracing cannot pass."""
    a, b = np.array(pixel(*start)), np.array(pixel(*end))
    steps = math.ceil(np.abs(b - a).max() * 4) + 1
    path = np.floor(a + (b - a) * np.linspace(0, 1, steps)[:, None]).astype(np.int64)
    corners = np.column_stack((path[:-1, 0], path[1:, 1]))
    return np.unique(np.concatenate((path, corners)), axis=0)


def find_runs(tiles):
    """Horizontal runs of valid pixels as global (row, first column, last column)."""
    parts = []
    for (x, y), mask in tiles.items():
        edges = np.diff(np.pad(mask, ((0, 0), (1, 1))).astype(np.int8), axis=1)
        row, first = np.nonzero(edges == 1)
        last = np.nonzero(edges == -1)[1] - 1
        parts.append(np.column_stack((row + y*SIZE, first + x*SIZE, last + x*SIZE)))
    runs = np.concatenate(parts)
    return runs[np.lexsort((runs[:, 1], runs[:, 0]))].T


def connect(row, first, last):
    """Label runs that touch at an edge or a corner, including across tiles."""
    index = np.arange(len(row))
    beside = np.flatnonzero((row[1:] == row[:-1]) & (first[1:] == last[:-1] + 1))
    # Runs are sorted, so the neighbours of each run in the next row are consecutive.
    low = np.searchsorted(row*WORLD + last, (row+1)*WORLD + first - 1, side="left")
    high = np.searchsorted(row*WORLD + first, (row+1)*WORLD + last + 1, side="right")
    count = np.maximum(high - low, 0)
    above = np.repeat(index, count)
    below = np.arange(len(above)) - np.repeat(np.cumsum(count) - count, count) + low[above]
    a, b = np.concatenate((beside, above)), np.concatenate((beside + 1, below))
    label = index.copy()
    while True:
        p, q = label[a], label[b]
        if np.array_equal(p, q):
            return label
        np.minimum.at(label, np.maximum(p, q), np.minimum(p, q))
        while not np.array_equal(label, label[label]):
            label = label[label]


def trace(tiles, points, cuts=(), parts={}):
    """Return the extent of the water connected to each lake's points, and the pixels left over."""
    if unknown := parts.keys() - points.keys():
        raise ValueError(f"確認点のない湖沼です: {unknown}")
    tiles = dict(tiles)
    for line in cuts:
        pixels = cut_pixels(*line)
        for x, y in np.unique(pixels // SIZE, axis=0).tolist():
            if (x, y) in tiles:
                column, row = pixels[(pixels // SIZE == (x, y)).all(axis=1)].T % SIZE
                tiles[x, y] = tiles[x, y].copy()
                tiles[x, y][row, column] = False
    row, first, last = find_runs(tiles)
    label = connect(row, first, last)
    owners, lakes = {}, {}
    for name, point in [*points.items(), *parts.items()]:
        x, y = map(math.floor, pixel(*point))
        found = np.flatnonzero((row == y) & (first <= x) & (x <= last))
        if not len(found):
            raise ValueError(f"確認点が有効画素にありません: {name}")
        owner = owners.setdefault(label[found[0]], name)
        if owner != name:
            raise ValueError(f"湖がつながっています: {owner} と {name}")
    for name in points:
        part = np.isin(label, [group for group, owner in owners.items() if owner == name])
        r, length = row[part], last[part] - first[part] + 1
        west, north = lonlat(int(first[part].min()), int(r.min()))
        east, south = lonlat(int(last[part].max()) + 1, int(r.max()) + 1)
        # Mercator pixels shrink on the ground with the cosine of latitude.
        ground = 2*math.pi*RADIUS / WORLD / np.cosh(math.pi * (1 - 2*(r + 0.5)/WORLD))
        lakes[name] = dict(bounds=(west, south, east, north), pixels=int(length.sum()),
                           km2=float((length * ground**2).sum()) / 1e6)
    rest = ~np.isin(label, list(owners))
    return lakes, np.column_stack((label, row, first, last))[rest]


def write_bounds(path, bounds):
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(("都道府県", "湖沼名", "西", "南", "東", "北"))
        for key, values in bounds.items():
            writer.writerow((*key, *(round(v, 6) for v in values)))


def read_points(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["配布単位"]]
    points = {(r["都道府県"], r["湖沼名"]): (float(r["確認点経度"]), float(r["確認点緯度"]))
              for r in rows}
    if len(points) != len(rows):
        raise ValueError("都道府県と湖沼名の組が重複しています")
    areas = {(r["都道府県"], r["湖沼名"]): r["面積km2"] for r in rows}
    return points, areas


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", default=ARCHIVE, help="local path or https URL")
    parser.add_argument("--lakes", type=Path, default=Path("docs/lakes.csv"))
    parser.add_argument("--out", type=Path, default=Path("docs/lake-bounds.csv"))
    args = parser.parse_args()
    points, areas = read_points(args.lakes)
    lakes, rest = trace(read_masks(read_archive(args.archive)), points, CUTS, PARTS)
    write_bounds(args.out, {name: lake["bounds"] for name, lake in lakes.items()})
    for name, lake in lakes.items():
        print("・".join(name), f'{lake["km2"]:.2f} km2', f"(公表値 {areas[name] or 'なし'})")
    print(len(lakes), "lakes,", len(np.unique(rest[:, 0])), "isolated parts,",
          int((rest[:, 3] - rest[:, 2] + 1).sum()), "pixels left over")
