"""Check every archived pixel against the source PNG pairs and map the input tile footprints."""
import argparse
import csv
import re
from collections import defaultdict
from io import BytesIO
import json
from pathlib import Path

import mercantile
import numpy as np
from PIL import Image
from pmtiles.reader import Reader
from pmtiles.tile import TileType

from lakebed import DEPTH, SURFACE, decode, tile_path


def checkpoints(path):
    points = defaultdict(list)
    with path.open(encoding="utf-8-sig", newline="") as file:
        for lake in csv.DictReader(file):
            if not lake["配布単位"]:
                continue
            name = lake["都道府県"] + "・" + lake["湖沼名"]
            lon, lat = float(lake["確認点経度"]), float(lake["確認点緯度"])
            # Z14 / 256 px and the Z22 tile grid share their boundaries.
            x, y, _ = mercantile.tile(lon, lat, 22)
            levels = {round(float(s)*100) for s in re.findall(r"-?\d+(?:\.\d+)?", lake["基準水面m"])}
            points[x//256, y//256].append((x%256, y%256, name, levels))
    if not points:
        raise ValueError("確認点がありません")
    return points


def verify(archive, cache, footprints=None, lakes=None):
    blob = archive.read_bytes()
    reader = Reader(lambda start, length: blob[start:start+length])
    meta, header = reader.metadata(), reader.header()
    if (header["tile_type"] != TileType.WEBP or header["min_zoom"] != 13
            or header["max_zoom"] != 13 or meta["encoding"] != "terrarium"
            or meta["tileSize"] != 512):
        raise ValueError("出力形式が異なります")
    groups = defaultdict(set)
    for xyz in meta["source_xyz"]:
        z, x, y = map(int, xyz.split("/"))
        if z != 14 or not (0 <= x < 16384 and 0 <= y < 16384):
            raise ValueError(xyz)
        groups[x//2, y//2].add((x, y))
    if sum(map(len, groups.values())) != meta["pairs"] or len(meta["source_xyz"]) != meta["pairs"]:
        raise ValueError("入力座標数が一致しません")

    points = checkpoints(lakes) if lakes else {}
    checked = 0
    footprints_data = []
    count = total = 0
    maximum_error = 0.0
    for (px, py), pairs in groups.items():
        payload = reader.get(13, px, py)
        if payload:
            with Image.open(BytesIO(payload)) as image:
                if image.format != "WEBP" or image.size != (512, 512):
                    raise ValueError(f"不正な画像 13/{px}/{py}")
                rgba = np.array(image.convert("RGBA"))
            count += 1
        else:
            rgba = np.zeros((512, 512, 4), dtype=np.uint8)
        has_data = False
        for i, j in ((0, 0), (1, 0), (0, 1), (1, 1)):
            xy = (2*px+i, 2*py+j)
            tile = rgba[j*256:j*256+256, i*256:i*256+256]
            if xy not in pairs:
                if tile[..., 3].any():
                    raise ValueError(f"入力がない区画に有効画素があります {xy}")
                continue
            depth, level = (decode(tile_path(cache, name, xy).read_bytes())
                            for name in (DEPTH, SURFACE))
            valid = (depth >= 0) & (level != -8388608)
            if not np.array_equal(tile[..., 3], valid * 255):
                raise ValueError(f"欠測マスクが異なります {xy}")
            for x, y, name, levels in points.pop(xy, []):
                if not valid[y, x] or level[y, x] not in levels:
                    raise ValueError(f"確認点に有効値がないか基準水面が異なります {name}")
                checked += 1
            n = int(valid.sum())
            total += n
            if n:
                has_data = True
                r, g, b = tile[valid, :3].astype(float).T
                elevation = r * 256 + g + b / 256 - 32768
                expected = (level[valid] - depth[valid]) / 100
                error = float(np.abs(elevation - expected).max())
                if error > 1/512 + 1e-10:
                    raise ValueError(f"標高の変換誤差が許容範囲を超えました {xy} {error}")
                maximum_error = max(maximum_error, error)
            if footprints:
                feature = mercantile.feature(mercantile.Tile(*xy, 14), precision=8)
                feature["properties"] = dict(x=xy[0], y=xy[1], z=14, valid_pixels=n,
                    levels_m=", ".join(str(h/100) for h in np.unique(level[valid])),
                    max_depth_m=float(depth[valid].max()/100) if n else None,
                    parent=f"13/{px}/{py}" if payload else None)
                footprints_data.append(feature)
        if bool(payload) != has_data:
            raise ValueError(f"出力タイルの有無が異なります 13/{px}/{py}")
    if not (total == meta["valid_pixels"] and count == meta["tiles"] == header["addressed_tiles_count"]):
        raise ValueError("画素数またはタイル数が一致しません")
    if points:
        raise ValueError("入力にない確認点 " + "、".join(p[2] for group in points.values() for p in group))
    if footprints:
        footprints.parent.mkdir(parents=True, exist_ok=True)
        footprints.write_text(json.dumps(dict(type="FeatureCollection", features=footprints_data),
                                         ensure_ascii=False), encoding="utf-8")
    return dict(pairs=meta["pairs"], tiles=count, valid_pixels=total, max_error_m=round(maximum_error, 10),
                checked_lakes=checked, archive_bytes=len(blob), unlocated=meta["unlocated"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=Path("web/japan-lakebed-tiles.pmtiles"))
    parser.add_argument("--cache", type=Path, default=Path("data/gsi"))
    parser.add_argument("--footprints", type=Path, help="確認用の入力タイル範囲を GeoJSON に保存")
    parser.add_argument("--lakes", type=Path, help="対象湖沼の確認点 CSV（docs/lakes.csv）")
    args = parser.parse_args()
    if args.footprints and args.footprints.suffix.lower() != ".geojson":
        parser.error("--footprints には .geojson を指定してください")
    result = verify(args.archive, args.cache, args.footprints, args.lakes)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if result["unlocated"]:
        parser.exit(2, "未検出の配布地点があります\n")
