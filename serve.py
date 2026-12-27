"""Local-only development server with single-range support for PMTiles."""
import argparse
from functools import partial
from urllib.parse import urlsplit
from pmtiles.reader import Reader
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import shutil


class Handler(SimpleHTTPRequestHandler):
    terrain_dir = None
    names = None
    overlay = Path("output/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles").resolve()

    def translate_path(self, path):
        if urlsplit(path).path == "/local/lakebed.pmtiles":
            return str(self.overlay)
        if self.names and urlsplit(path).path == "/local/optimal_bvmap-v1.pmtiles":
            return str(self.names)
        asset = re.fullmatch(r"/local/((?:glyphs/[A-Za-z0-9_-]+/[0-9]+-[0-9]+\.pbf|sprite/std(?:@2x)?\.(?:json|png)))",
                             urlsplit(path).path)
        if self.names and asset:
            return str(self.names.parent.parent / asset[1])
        return super().translate_path(path)

    def terrain_tile(self, z, x, y):
        if self.terrain_dir is None or z > 16 or max(x, y) >= 2**z:
            return self.send_error(404)
        name = f"6-{x >> (z-6)}-{y >> (z-6)}.pmtiles" if z >= 13 else "planet-japan.pmtiles"
        path = self.terrain_dir / name
        if not path.is_file():
            return self.send_error(404)
        with path.open("rb") as f:
            def read(offset, length):
                f.seek(offset)
                return f.read(length)
            tile = Reader(read).get(z, x, y)
        if not tile:
            self.send_response(204)
            self.end_headers()
            return None
        self.send_response(200)
        self.send_header("Content-Type", "image/webp")
        self.send_header("Content-Length", str(len(tile)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(tile)
        return None

    def send_head(self):
        self.remaining = None
        match = re.fullmatch(r"/local/terrain/(\d{1,2})/(\d{1,5})/(\d{1,5})\.webp", urlsplit(self.path).path)
        if match:
            return self.terrain_tile(*map(int, match.groups()))
        path = Path(self.translate_path(self.path))
        header = self.headers.get("Range")
        if not header or path.suffix != ".pmtiles" or not path.is_file():
            return super().send_head()
        size = path.stat().st_size
        match = re.fullmatch(r"bytes=(\d+)-(\d*)", header)
        if match:
            start = int(match[1])
            end = min(int(match[2]) if match[2] else size-1, size-1)
        if not match or start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return None
        stream = path.open("rb")
        stream.seek(start)
        self.remaining = end-start+1
        self.send_response(206)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Type", "application/vnd.pmtiles")
        self.send_header("Content-Length", str(self.remaining))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        return stream

    def copyfile(self, source, outputfile):
        if self.remaining is None:
            return shutil.copyfileobj(source, outputfile)
        while self.remaining:
            block = source.read(min(65536, self.remaining))
            if not block:
                break
            self.remaining -= len(block)
            outputfile.write(block)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mapterhorn", type=Path, help="Directory of Z6 Mapterhorn Japan PMTiles bundles")
    parser.add_argument("--names", type=Path, default=Path("../raspberry-pi-offline-map/html/public/optimal_bvmap-v1.pmtiles"),
                        help="Local GSI optimal vector PMTiles for place names")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    bundles = args.mapterhorn or Path("../mapterhorn-municipal-dem-validation/japan")
    if args.names.is_file():
        Handler.names = args.names.resolve()
    if bundles.is_dir():
        Handler.terrain_dir = bundles.resolve()
    with ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, directory="web")) as server:
        print(f"http://127.0.0.1:{args.port}/", flush=True)
        server.serve_forever()
