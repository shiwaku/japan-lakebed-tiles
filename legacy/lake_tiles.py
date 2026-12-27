"""国土地理院の湖沼水深グリッドを湖沼別の XYZ PNG にする。"""
import argparse
import json
import math
from pathlib import Path
import re
import tempfile
from urllib.error import URLError
from zipfile import BadZipFile, ZipFile
from urllib.request import urlopen

import mercantile
import numpy as np
from PIL import Image
import rasterio
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds
from rasterio.warp import transform_bounds, reproject, Resampling

SIZE = 256
MISSING = -9999.0
UNSURVEYED = -1111.0


def acquire(meta, folder):
    """Download only the configured official archive. Keep existing files intact."""
    url = meta["url"]
    if not re.fullmatch(r"https://www1\.gsi\.go\.jp/geowww/lake/download/[\w./-]+\.zip", url):
        raise ValueError("国土地理院の配布 ZIP の URL を指定してください")
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / url.rsplit("/", 1)[-1]
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            part = Path(tmp) / "lake.zip"
            with urlopen(url, timeout=90) as response, part.open("wb") as f:
                while chunk := response.read(1024 * 1024):
                    f.write(chunk)
            with ZipFile(part) as z:
                if z.testzip() is not None:
                    raise ValueError("ZIP の検証に失敗しました")
            part.rename(target)
    return target


def read_raster(src):
    if not src.crs or src.count != 1 or src.transform.is_identity:
        raise ValueError("座標参照系と位置情報のある単バンドの水深 GeoTIFF が必要です")
    raw = src.read(1, out_dtype="float32")
    mask = src.read_masks(1) == 0
    if src.nodata == 0:
        raise ValueError("NoData が 0 です。水深 0 m と区別できる入力を使用してください")
    missing = mask | ~np.isfinite(raw) | (raw == MISSING) | (raw == UNSURVEYED)
    arr = raw * src.scales[0] + src.offsets[0]
    arr[missing] = MISSING
    valid = arr[~missing]
    if valid.size == 0 or not np.isfinite(valid).all() or valid.min() < 0 or valid.max() > 1000:
        raise ValueError("有効な水深がないか、想定範囲（0〜1000 m）外です。単位と欠測値を確認してください")
    bounds = transform_bounds(src.crs, "EPSG:4326", *src.bounds, densify_pts=41)
    info = dict(crs=src.crs.to_string(), valid_cells=int(valid.size),
                min_m=round(float(valid.min()), 4), max_m=round(float(valid.max()), 4),
                unmeasured_cells=int((raw == UNSURVEYED).sum()),
                nodata_cells=int(missing.sum()), dimensions=[src.width, src.height], resolution=list(src.res))
    return arr, src.transform, src.crs, bounds, info


def read_source(path):
    if path.suffix.lower() == ".zip":
        with ZipFile(path) as z:
            names = [n for n in z.namelist() if re.search(r"-dem-[^/]+_ras\.tiff?$", n, re.I)]
            if len(names) != 1:
                raise ValueError(f"ZIP 内の水深 GeoTIFF が {len(names)} 件です。対象の GeoTIFF を直接指定してください")
            with MemoryFile(z.read(names[0])) as mem, mem.open() as src:
                return read_raster(src)
    with rasterio.open(path) as src:
        return read_raster(src)


def encode(depth):
    # Positive centimetres in big-endian RGB. Alpha is the validity mask.
    good = depth != MISSING
    cm = np.rint(np.where(good, depth, 0).astype("float64") * 100).astype("uint32")
    rgba = np.zeros((*depth.shape, 4), dtype="uint8")
    rgba[..., 0] = cm >> 16
    rgba[..., 1] = (cm >> 8) & 255
    rgba[..., 2] = cm & 255
    rgba[..., 3] = good * 255
    return rgba


def decode(rgba):
    r, g, b, a = rgba.astype("uint32").transpose(2, 0, 1)
    return np.where(a > 0, ((r << 16) + (g << 8) + b) / 100, np.nan)


def tile_depth(arr, transform, crs, tile):
    dst = np.full((SIZE, SIZE), MISSING, dtype="float32")
    # A common Web Mercator grid across all tiles. Sample each zoom from the source.
    reproject(arr, dst, src_transform=transform, src_crs=crs, src_nodata=MISSING,
              dst_transform=from_bounds(*mercantile.xy_bounds(tile), SIZE, SIZE),
              dst_crs="EPSG:3857", dst_nodata=MISSING, resampling=Resampling.nearest,
              ERROR_THRESHOLD=0.0)
    return dst


def build(path, meta, target, zmin, zmax):
    if not 0 <= zmin <= zmax <= 22:
        raise ValueError("ズーム範囲が不正です")
    for key in ("id", "name", "source", "survey_year", "surface_m"):
        if key not in meta:
            raise ValueError(f"メタデータに {key} がありません")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", meta["id"]) or not math.isfinite(meta["surface_m"]):
        raise ValueError("湖沼 ID または基準水面標高が不正です")
    output = target / meta["id"]
    if output.exists():
        raise FileExistsError(f"{output} が存在します。別の --out を指定してください")
    arr, transform, crs, bounds, info = read_source(path)
    w, s, e, n = bounds
    west, south, east, north = meta.get("bounds_check", [122, 20, 154, 46])
    if not (west <= w < e <= east and south <= s < n <= north):
        raise ValueError(f"想定範囲外です。入力とメタデータの組み合わせを確認してください {bounds}")
    nw, se = mercantile.tile(w, n, zmax), mercantile.tile(e, s, zmax)
    if (se.x - nw.x + 1) * (se.y - nw.y + 1) > 50000:
        raise ValueError("生成範囲が大きすぎます。最大ズームを下げてください")
    target.mkdir(parents=True, exist_ok=True)
    counts = {}
    with tempfile.TemporaryDirectory(dir=target) as tmp:
        stage = Path(tmp) / "tiles"
        for z in range(zmin, zmax + 1):
            for tile in mercantile.tiles(*bounds, zooms=[z]):
                depth = tile_depth(arr, transform, crs, tile)
                if (depth == MISSING).all():
                    continue
                dest = stage / str(z) / str(tile.x) / f"{tile.y}.png"
                dest.parent.mkdir(parents=True, exist_ok=True)
                Image.fromarray(encode(depth)).save(dest)
                counts[z] = counts.get(z, 0) + 1
        if zmax not in counts:
            raise ValueError("最大ズームで水深画素がありません。座標系とズーム範囲を確認してください")
        report = dict(lake=meta, grid=info, bounds=bounds, tiles="{z}/{x}/{y}.png",
                      scheme="xyz", tile_size=SIZE, zoom_counts=counts,
                      encoding="depth_m = (65536*R + 256*G + B)/100; A=0 means NoData",
                      resampling="nearest")
        (stage / "metadata.json").write_text(json.dumps(report, ensure_ascii=False, indent=2)
                                             + "\n", encoding="utf-8")
        stage.rename(output)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("metadata", type=Path, help="湖沼の JSON")
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--input", type=Path, help="水深 GeoTIFF または公式 ZIP")
    choice.add_argument("--download", action="store_true", help="配布 ZIP を data/ に保存して使用")
    parser.add_argument("--out", type=Path, default=Path("output"))
    parser.add_argument("--minzoom", type=int, default=10)
    parser.add_argument("--maxzoom", type=int, default=15)
    args = parser.parse_args()
    meta = json.loads(args.metadata.read_text(encoding="utf-8-sig"))
    try:
        path = args.input or acquire(meta, Path("data"))
    except (URLError, TimeoutError, BadZipFile) as error:
        parser.exit(1, f"ZIP の取得に失敗しました。{error}\n{meta['url']} を保存し、--input で指定できます。\n")
    result = build(path, meta, args.out, args.minzoom, args.maxzoom)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
