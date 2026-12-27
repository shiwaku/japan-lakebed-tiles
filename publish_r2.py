"""Publish just the verified lakebed overlay, without modifying the STAC tree."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from verify import verify

BASE = Path(__file__).resolve().parent
PROFILE = "r2-shiworks-catalog"
BUCKET = "shi-works-catalog"
KEY = "jp-gsi/lakebed/jp-gsi-lakebed.pmtiles"
URL = "https://catalog.shi-works.com/" + KEY
ARCHIVE = BASE / "output" / KEY
MIME = "application/vnd.pmtiles"
ORIGIN = "http://127.0.0.1:8765"
PUBLIC_HEADERS = {"User-Agent": "japan-lakebed-tiles/1.0 (PMTiles verification)",
                  "Accept": "*/*", "Accept-Encoding": "identity"}


def put():
    # Use the catalog profile's configured S3 endpoint. Never fall back to
    # another profile or accept a bucket or path from the command line.
    cmd = ["aws", "--profile", PROFILE, "--region", "auto", "--no-cli-pager",
           "s3api", "put-object", "--bucket", BUCKET, "--key", KEY,
           "--body", str(ARCHIVE), "--content-type", MIME, "--if-none-match", "*"]
    env = {**os.environ, "AWS_EC2_METADATA_DISABLED": "true",
           "AWS_REQUEST_CHECKSUM_CALCULATION": "when_required"}
    for k in ("AWS_ENDPOINT_URL", "AWS_ENDPOINT_URL_S3", "AWS_IGNORE_CONFIGURED_ENDPOINT_URLS",
              "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"):
        env.pop(k, None)
    result = subprocess.run(cmd, capture_output=True, env=env, timeout=180)
    if not result.returncode:
        print("R2 への新規配置に成功しました。公開 URL を検査します。", flush=True)
    elif b"PreconditionFailed" in result.stderr or b"(412)" in result.stderr:
        print("同名のファイルがあるため上書きせず、公開内容を検査します。", flush=True)
    else:
        reason = result.stderr.decode(errors="replace").strip()
        raise RuntimeError(re.sub(r"[a-fA-F0-9]{32}", "[redacted]", reason))


def forbidden_details(error):
    """Only print diagnostic identifiers, never a full HTML page, cookies or tokens."""
    headers = error.headers or {}
    with error:
        body = error.read(8192).decode("utf-8", errors="replace")
    info = [f"{k}={headers[k]}" for k in ("Server", "CF-Ray", "cf-mitigated", "Content-Type")
            if headers.get(k)]
    code = re.search(r"(?i)<Code>([\w.-]+)</Code>|(?:error(?: code)?\s*:?\s*)(1\d{3})\b", body)
    if code:
        info.append("code=" + (code[1] or code[2]))
    return " ".join(info)


def probe(label, url, **headers):
    req = Request(url, headers={**PUBLIC_HEADERS, **headers})
    try:
        with urlopen(req, timeout=15) as r:
            print(f"{label} HTTP {r.status}", flush=True)
    except HTTPError as exc:
        print(f"{label} HTTP {exc.code} {forbidden_details(exc)}", flush=True)
    except OSError as exc:
        print(f"{label} {exc}", flush=True)


def public_get(headers, timeout):
    req = Request(URL, headers={**PUBLIC_HEADERS, **headers})
    try:
        return urlopen(req, timeout=timeout)
    except HTTPError as exc:
        if exc.code != 403:
            raise
        stage = "Range + Origin" if "Range" in headers else "全体取得（Origin なし）"
        print(f"{stage} HTTP 403 {forbidden_details(exc)}", flush=True)
        if "Range" in headers:
            probe("Range（Origin なし）", URL, Range=headers["Range"])
            probe("通常 GET（Origin なし）", URL)
        probe("カタログ直下", "https://catalog.shi-works.com/catalog.json")
        raise RuntimeError("公開 URL の確認が拒否されました。再アップロードは不要です。") from None


def check_public(data):
    with public_get({"Origin": ORIGIN, "Range": "bytes=0-126"}, timeout=25) as r:
        if (r.status != 206 or r.headers.get("Content-Range") != f"bytes 0-126/{len(data)}"
                or r.read(128) != data[:127]):
            raise ValueError("HTTP Range または PMTiles ヘッダーが一致しません")
        if r.headers.get_content_type() != MIME:
            raise ValueError("Content-Type を確認してください")
        if r.headers.get("Access-Control-Allow-Origin") not in ("*", ORIGIN):
            raise ValueError("ローカル地図からの CORS を確認してください")
        exposed = {s.strip().lower() for s in r.headers.get("Access-Control-Expose-Headers", "").split(",")}
        if "*" not in exposed and not {"etag", "content-range"} <= exposed:
            raise ValueError("CORS の ETag / Content-Range 公開設定を確認してください")
    print("OK  HTTP 206 / 先頭 127 バイト / CORS", flush=True)
    with public_get({}, timeout=60) as r:
        if r.status != 200 or r.read(len(data)+1) != data:
            raise ValueError("公開版とローカル版の内容が異なります。上書きは行いません。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--publish", action="store_true", help="R2 に新規配置し、公開内容を照合")
    mode.add_argument("--check", action="store_true", help="公開 URL の検査のみ")
    mode.add_argument("--dry-run", action="store_true", help="ローカル検査のみ")
    args = parser.parse_args()
    data = ARCHIVE.read_bytes()
    stats = verify(ARCHIVE, BASE / "data/gsi", lakes=BASE / "docs/lakes.csv")
    if stats["unlocated"] or stats["checked_lakes"] != 67 or data != ARCHIVE.read_bytes():
        raise ValueError("対象湖沼またはファイルの状態を確認してください")
    print(f"s3://{BUCKET}/{KEY}", flush=True)
    print(f"{len(data):,} bytes / SHA-256 {hashlib.sha256(data).hexdigest()}", flush=True)
    if args.dry_run:
        return
    if args.publish:
        put()
    for attempt in range(3):
        try:
            check_public(data)
            print("OK  HTTP 206 / CORS / 全バイト一致", URL, flush=True)
            return
        except (ValueError, OSError):
            if attempt == 2:
                print("公開確認に失敗しました。再確認は python publish_r2.py --check", flush=True)
                raise
            time.sleep(2 ** (attempt+1))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError, subprocess.TimeoutExpired) as e:
        raise SystemExit(str(e)) from e
