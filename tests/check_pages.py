"""Check the live Pages deployment against the build and probe the viewer's PMTiles."""
import hashlib
import os
import re
import time
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def check_site(page_url, checksums):
    base = page_url.rstrip("/") + "/"
    origin = urlsplit(base)
    files = {path.removeprefix("*"): digest for digest, path in
             (line.split(maxsplit=1) for line in checksums.splitlines() if line.strip())}
    required = {"index.html", "manifest.webmanifest", "sw.js", "pale.json", "licenses.md",
                "icon-192.png", "icon-512.png", "apple-touch-icon.png", "docs/coverage.html",
                "docs/lakes.csv", "licenses/pmtiles.txt", "licenses/maplibre-multiply-blend-demo.txt"}
    if not required <= files.keys():
        raise ValueError("Missing viewer files in build manifest")
    if any(path.endswith(".pmtiles") for path in files):
        raise ValueError("The site must not include the nationwide archive")
    bundles = {}
    for path, digest in files.items():
        url = base if path == "index.html" else base + path
        with urlopen(url, timeout=15) as response:
            data = response.read()
            if response.status != 200 or hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"Published file differs from build: {url}")
            if path == "index.html" or path.startswith("assets/"):
                bundles[path] = data
    # Vite hashes the entry filenames. Check the JS and CSS that this HTML actually uses.
    html = bundles["index.html"].decode()
    assets = re.findall(r'(?:src|href)="\./(assets/[^"]+\.(?:js|css))"', html)
    if {path.rsplit(".", 1)[-1] for path in assets} != {"css", "js"} or not set(assets) <= bundles.keys():
        raise ValueError("Published HTML references missing JS or CSS")
    scripts = b"\n".join(bundles[path] for path in assets if path.endswith(".js"))
    archive = re.search(rb'https://catalog\.shi-works\.com/[\w./-]+\.pmtiles', scripts)
    if not archive:
        raise ValueError("Missing catalog PMTiles URL in viewer bundle")
    print(f"OK: {len(files)} deployed files at {base}", flush=True)
    check_archive(archive[0].decode(), f"{origin.scheme}://{origin.netloc}")


def check_archive(url, origin):
    request = Request(url, headers={"Origin": origin, "Range": "bytes=0-126",
                                    "User-Agent": "japan-lakebed-tiles/1.0 (Pages verification)"})
    with urlopen(request, timeout=20) as response:
        header = response.read(128)
        if (response.status != 206 or len(header) != 127 or header[:8] != b"PMTiles\x03"
                or not response.headers.get("Content-Range", "").startswith("bytes 0-126/")):
            raise ValueError("Expected a PMTiles v3 header via HTTP Range")
        if response.headers.get("Access-Control-Allow-Origin") not in ("*", origin):
            raise ValueError(f"R2 does not allow requests from {origin}")
        exposed = {v.strip().lower() for v in
                   response.headers.get("Access-Control-Expose-Headers", "").split(",")}
        if "*" not in exposed and not {"etag", "content-range"} <= exposed:
            raise ValueError("R2 does not expose ETag and Content-Range")
    print(f"OK: PMTiles v3, HTTP 206, CORS for {origin}")


if __name__ == "__main__":
    for attempt in range(6):
        try:
            check_site(os.environ["PAGE_URL"], os.environ["CHECKSUMS"])
            break
        except (OSError, ValueError) as error:
            if attempt == 5:
                raise
            print(f"Retrying in 15 seconds: {error}", flush=True)
            time.sleep(15)
