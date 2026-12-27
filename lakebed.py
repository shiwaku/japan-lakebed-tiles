"""Convert GSI lake depth and reference level tiles to a Terrarium WebP PMTiles archive."""
import argparse
from collections import deque
from contextlib import contextmanager
import csv
import gzip
from html.parser import HTMLParser
from io import BytesIO
import json
import os
from pathlib import Path
import re
import ssl
import subprocess
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

import mercantile
import numpy as np
from PIL import Image
from pmtiles.reader import Reader
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

ROOT = "https://cyberjapandata.gsi.go.jp/xyz"
CATALOG = "https://www.gsi.go.jp/kankyochiri/lakedatalist.html"
CATALOG_MIRROR = "https://web2.gsi.go.jp/kankyochiri/lakedatalist.html"
WINDOWS_CURL = (Path(os.environ["SystemRoot"]) / "System32" / "curl.exe"
                if os.name == "nt" else None)
_native_hosts = set()
CREDIT = "国土地理院の湖水深タイル・基準水面標高タイルを加工して作成"
DEPTH, SURFACE = "lakedepth", "lakedepth_standard"


def decode(data):
    with Image.open(BytesIO(data)) as im:
        if im.format != "PNG" or im.size != (256, 256):
            raise ValueError("256 px PNG が必要です")
        a = np.asarray(im.convert("RGBA"))
    value = a[..., 0].astype("int32") << 16
    value |= a[..., 1].astype("int32") << 8
    value |= a[..., 2]
    value[a[..., 3] == 0] = 0x800000
    return np.where(value >= 0x800000, value - 0x1000000, value)


def convert(depth_png, surface_png):
    d, s = decode(depth_png), decode(surface_png)
    valid = (d >= 0) & (s != -0x800000)
    # Signed centimetres -> integer units of 1/256 m. Match Math.round.
    v = 0x800000 + ((s.astype("int64") - d) * 256 + 50) // 100
    if np.any(valid & ((v < 0) | (v > 0xffffff))):
        raise ValueError("Terrarium 範囲外の標高")
    v[~valid] = 0
    return np.stack([v >> 16, (v >> 8) & 255, v & 255, 255 * valid], axis=2).astype("uint8")


def windows_get(url):
    # Use the OS HTTPS client only for affected hosts. Keep normal TLS checks.
    cmd = [str(WINDOWS_CURL), "--disable", "--silent", "--show-error",
           "--location", "--max-redirs", "4", "--proto", "=https", "--proto-redir",
           "=https", "--connect-timeout", "12", "--max-time", "30",
           "--user-agent", "japan-lakebed-tiles/0.1", "--write-out", "%{http_code}", url]
    result = subprocess.run(cmd, capture_output=True, timeout=35)
    if result.returncode:
        reason = result.stderr.decode("utf-8", errors="replace").strip()
        raise URLError(f"{url} curl.exe ({result.returncode}) {reason}")
    body, code = result.stdout[:-3], result.stdout[-3:]
    if not code.isdigit():
        raise URLError(f"{url} HTTP ステータスを取得できません")
    if code == b"204":
        return None
    if code != b"200":
        raise HTTPError(url, int(code), "curl.exe", {}, None)
    return body


def get(url):
    host = urlsplit(url).hostname
    if host in _native_hosts:
        return windows_get(url)
    try:
        req = Request(url, headers={"User-Agent": "japan-lakebed-tiles/0.1"})
        with urlopen(req, timeout=25) as response:
            return response.read() if response.status != 204 else None
    except (URLError, ssl.SSLError) as exc:
        err = exc.reason if isinstance(exc, URLError) else exc
        if (getattr(err, "reason", None) != "UNSAFE_LEGACY_RENEGOTIATION_DISABLED"
                or not WINDOWS_CURL or not WINDOWS_CURL.is_file()):
            raise
        print(f"{host} の取得を Windows 標準の curl.exe に切り替えます", flush=True)
        _native_hosts.add(host)
        return windows_get(url)


def fetch(url):
    for attempt in range(3):
        time.sleep(0.25 * 2**attempt)
        try:
            return get(url)
        except HTTPError as err:
            if err.code == 404:
                return None
            if err.code not in (429, 500, 502, 503, 504) or attempt == 2:
                raise
            time.sleep(2**attempt * 3)
        except (TimeoutError, URLError, ssl.SSLError) as err:
            if (attempt == 2 or isinstance(getattr(err, "reason", err), ssl.SSLError)
                    or getattr(getattr(err, "reason", None), "winerror", None) == 10013):
                raise


def tile_path(folder, name, xy):
    x, y = xy
    return folder / name / "14" / str(x) / f"{y}.png"


def cached(folder, name, xy):
    p = tile_path(folder, name, xy)
    if p.exists():
        return p.read_bytes()
    x, y = xy
    data = fetch(f"{ROOT}/{name}/14/{x}/{y}.png")
    if data is not None:
        decode(data)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(p)
    return data


def index_paths(folder, name):
    return {(int(p.parent.name), int(p.stem)) for p in (folder / name / "14").glob("*/*.png")}


def manifest(path):
    opener = gzip.open if path.suffix == ".gz" else open
    result = set()
    with opener(path, "rt", encoding="utf-8-sig") as f:
        for row in csv.reader(f):
            m = re.fullmatch(r"14/(\d+)/(\d+)\.png", row[0]) if row else None
            if m:
                x, y = map(int, m.groups())
                if max(x, y) >= 16384:
                    raise ValueError("座標範囲外")
                result.add((x, y))
    if not result:
        raise ValueError("目録に Z14 PNG がありません")
    return result


class Lakes(HTMLParser):
    def __init__(self):
        super().__init__()
        self.seeds = {}
        self.current = None

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            href = dict(attrs).get("href") or ""
            match = re.search(r"maps\.gsi\.go\.jp/.*?#\d+(?:\.\d+)?/([\d.]+)/([\d.]+)", href)
            if match:
                lat, lon = map(float, match.groups())
                if 20 <= lat <= 46 and 122 <= lon <= 154:
                    t = mercantile.tile(lon, lat, 14)
                    self.current = (t.x, t.y)

    def handle_data(self, data):
        if self.current and data.strip():
            self.seeds[self.current] = self.seeds.get(self.current, "") + data.strip()

    def handle_endtag(self, tag):
        if tag == "a":
            self.current = None


def around(x, y):
    return {(x+i, y+j) for i in (-1, 0, 1) for j in (-1, 0, 1)}


def discover(folder):
    # Fallback only. A disconnected patch away from all seeds may be missed.
    parser = Lakes()
    print("国土地理院の湖沼一覧を取得しています", flush=True)
    try:
        raw = fetch(CATALOG)
    except (URLError, ssl.SSLError, TimeoutError) as exc:
        if getattr(getattr(exc, "reason", None), "winerror", None) == 10013:
            raise
        print(f"一覧を取得できませんでした（{exc}）。国土地理院の別の配信元を試します", flush=True)
        raw = fetch(CATALOG_MIRROR)
    if not raw:
        raise ValueError("配布一覧を取得できません")
    parser.feed(raw.decode("utf-8-sig"))
    if not parser.seeds:
        raise ValueError("配布一覧から湖沼位置を抽出できません")
    print("配布一覧の開始地点", len(parser.seeds), flush=True)
    queue = deque(sorted(set().union(*(around(*p) for p in parser.seeds))))
    seen, found = set(), set()
    while queue:
        p = queue.popleft()
        if p in seen:
            continue
        seen.add(p)
        if len(seen) % 50 == 0:
            print(f"確認済み {len(seen)} 地点、取得済み {len(found)} 組", flush=True)
        if len(seen) > 12000:
            raise RuntimeError("探索が想定範囲を超えました。応答を確認してください")
        d = cached(folder, DEPTH, p)
        if d is None:
            continue
        found.add(p)
        if cached(folder, SURFACE, p) is None:
            raise ValueError(f"基準水面タイルがありません {p}")
        if (decode(d) >= 0).any():
            queue.extend(sorted(around(*p) - seen))
    missing = [name for p, name in parser.seeds.items() if not around(*p) & found]
    return found, missing


@contextmanager
def staged_file(output):
    # Stage alongside the final file. A Windows temporary directory can give
    # the moved archive a private ACL different from the destination folder.
    with tempfile.NamedTemporaryFile(dir=output.parent, suffix=".part", delete=False) as f:
        path = Path(f.name)
    try:
        yield path
    finally:
        path.unlink(missing_ok=True)


def generate(folder, output, keys, method, unlocated=()):
    if not keys:
        raise ValueError("対象の Z14 タイルがありません")
    if output.exists():
        raise FileExistsError(f"出力先が既に存在します。別の --out を指定してください {output}")
    missing = {name: sorted(keys - index_paths(folder, name)) for name in (DEPTH, SURFACE)}
    if any(missing.values()):
        raise ValueError(f"入力不足（{', '.join(f'{k} {len(v)}枚' for k,v in missing.items())}）")
    report = dict(method=method, attribution=CREDIT, source="https://maps.gsi.go.jp/development/ichiran.html",
                  inputs=[f"{ROOT}/{name}/14/{{x}}/{{y}}.png" for name in (DEPTH, SURFACE)],
                  encoding="terrarium", format="webp", lossless=True, tileSize=512, zoom=13, scheme="xyz", pairs=len(keys),
                  valid_pixels=0, tiles=0, webp_bytes=0, unlocated=list(unlocated), source_xyz=[f"14/{x}/{y}" for x,y in sorted(keys)])
    report.update(name="Japan Lakebed Tiles", type="overlay",
                  description="国土地理院の公開タイルを加工した湖底標高（m）。透明画素は欠測。")
    output.parent.mkdir(parents=True, exist_ok=True)
    parents = sorted({(x//2, y//2) for x, y in keys}, key=lambda p: zxy_to_tileid(13, *p))
    with staged_file(output) as stage:
        written = []
        with stage.open("wb") as file:
            writer = Writer(file)
            try:
                for px, py in parents:
                    a = np.zeros((512, 512, 4), dtype="uint8")
                    for j in range(2):
                        for i in range(2):
                            k = (px*2+i, py*2+j)
                            if k in keys:
                                pair = [tile_path(folder, n, k).read_bytes() for n in (DEPTH, SURFACE)]
                                a[j*256:(j+1)*256, i*256:(i+1)*256] = convert(*pair)
                    count = int(np.count_nonzero(a[..., 3]))
                    if not count:
                        continue
                    stream = BytesIO()
                    Image.fromarray(a).save(stream, format="WEBP", lossless=True, exact=True, method=4)
                    with Image.open(stream) as check:
                        if not np.array_equal(a, np.asarray(check.convert("RGBA"))):
                            raise ValueError(f"WebP 復号値が異なります 13/{px}/{py}")
                    payload = stream.getvalue()
                    writer.write_tile(zxy_to_tileid(13, px, py), payload)
                    written.append((px, py))
                    report["valid_pixels"] += count
                    report["webp_bytes"] += len(payload)
                if not written:
                    raise ValueError("有効な湖底画素がありません")
                report["tiles"] = len(written)
                boxes = [mercantile.bounds(x, y, 13) for x, y in written]
                center = boxes[len(boxes)//2]
                header = dict(tile_type=TileType.WEBP, tile_compression=Compression.NONE,
                              min_lon_e7=round(min(b.west for b in boxes)*1e7),
                              max_lon_e7=round(max(b.east for b in boxes)*1e7),
                              min_lat_e7=round(min(b.south for b in boxes)*1e7),
                              max_lat_e7=round(max(b.north for b in boxes)*1e7),
                              center_zoom=13, center_lon_e7=round((center.west+center.east)*5e6),
                              center_lat_e7=round((center.north+center.south)*5e6))
                writer.finalize(header, report)
            finally:
                writer.tile_f.close()
        with stage.open("rb") as file:
            def get(offset, length):
                file.seek(offset)
                return file.read(length)
            reader = Reader(get)
            if reader.header()["addressed_tiles_count"] != len(written) or reader.metadata() != report:
                raise ValueError("PMTiles ヘッダーまたはメタデータが一致しません")
            for x, y in written:
                if not reader.get(13, x, y):
                    raise ValueError(f"PMTiles 読み戻し失敗 13/{x}/{y}")
        stage.rename(output)
    return dict(report, archive_bytes=output.stat().st_size)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path("data/gsi"))
    parser.add_argument("--out", type=Path, default=Path("web/japan-lakebed-tiles.pmtiles"))
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--local", action="store_true", help="保存済みの全タイルを変換")
    modes.add_argument("--manifest", type=Path, help="湖水深の目録（CSV または CSV.GZ）")
    modes.add_argument("--discover", action="store_true", help="配布一覧から湖ごとに探索")
    args = parser.parse_args()
    if args.out.exists():
        parser.error("既存の出力を保持します。別の --out を指定してください")
    missing = []
    if args.local:
        keys = index_paths(args.cache, DEPTH) | index_paths(args.cache, SURFACE)
        method = "local"
    else:
        if args.manifest:
            keys = manifest(args.manifest)
            method = "manifest"
        else:
            keys, missing = discover(args.cache)
            method = "catalog-neighbours"
        for n, key in enumerate(sorted(keys), 1):
            if n % 50 == 0:
                print(n, "/", len(keys), flush=True)
            for layer in (DEPTH, SURFACE):
                if cached(args.cache, layer, key) is None:
                    raise ValueError(f"必要な入力がありません {layer} {key}")
    report = generate(args.cache, args.out, keys, method, missing)
    print(json.dumps({k:v for k,v in report.items() if k != "source_xyz"}, ensure_ascii=False, indent=2))
    if missing:
        parser.exit(2, "未検出の湖沼があります。PMTiles メタデータの unlocated を確認してください\n")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit("処理を中断しました。保存済みの PNG は残っています。同じコマンドで再開できます。") from None
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
        raise SystemExit(f"変換を中断しました。{exc}") from exc
