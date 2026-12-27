"""Compare the lakebed and Mapterhorn at the same 67 pixel centres, offline."""
import argparse
from contextlib import ExitStack
import csv
from io import BytesIO
import json
from pathlib import Path

import mercantile
from PIL import Image
from pmtiles.reader import Reader


def elevation(blob, u, v):
    if not blob:
        raise ValueError("確認点にタイルがありません")
    with Image.open(BytesIO(blob)) as im:
        if im.size != (512, 512):
            raise ValueError("512 px のタイルが必要です")
        r, g, b, a = im.convert("RGBA").getpixel((u % 512, v % 512))
        if not a:
            raise ValueError("確認点が欠測です")
        return r*256 + g + b/256 - 32768


def compare(bundles, archive):
    with ExitStack() as stack:
        readers = {}

        def reader(path):
            if path not in readers:
                f = stack.enter_context(path.open("rb"))

                def get(offset, length):
                    f.seek(offset)
                    return f.read(length)

                readers[path] = Reader(get)
            return readers[path]

        index = bundles / "download_urls.json"
        version = json.loads(index.read_text(encoding="utf-8"))["version"] if index.is_file() else ""
        with Path("docs/lakes.csv").open(encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                if not row["配布単位"]:
                    continue
                lon, lat = row["確認点経度"], row["確認点緯度"]
                u, v, _ = mercantile.tile(float(lon), float(lat), 22)
                x, y = u // 512, v // 512
                path = bundles / f"6-{x//128}-{y//128}.pmtiles"
                base = elevation(reader(path).get(13, x, y), u, v)
                bed = elevation(reader(archive).get(13, x, y), u, v)
                yield [row["都道府県"], row["湖沼名"], lon, lat, f"13/{x}/{y}", version,
                       base, bed, base-bed]


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--mapterhorn", type=Path, default=Path("../mapterhorn-municipal-dem-validation/japan"))
    p.add_argument("--archive", type=Path, default=Path("output/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles"))
    p.add_argument("--out", type=Path, default=Path("output/mapterhorn-comparison.csv"))
    opt = p.parse_args()
    results = list(compare(opt.mapterhorn, opt.archive))
    opt.out.parent.mkdir(exist_ok=True, parents=True)
    with opt.out.open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.writer(out)
        writer.writerow(["都道府県", "湖沼名", "経度", "緯度", "XYZ", "Mapterhorn版",
                         "Mapterhorn標高m", "湖底標高m", "標高差m（Mapterhorn－湖底）"])
        writer.writerows(results)
    print(len(results), "地点、湖底の方が低い地点", sum(r[-1] > 0 for r in results))
