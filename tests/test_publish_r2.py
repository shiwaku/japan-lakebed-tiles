from contextlib import redirect_stdout
from email.message import Message
from io import BytesIO, StringIO
import subprocess
import unittest
from urllib.error import HTTPError
from unittest.mock import patch

import publish_r2 as release


def response(data, partial=True):
    r = BytesIO(data[:127] if partial else data)
    r.status = 206 if partial else 200
    r.headers = Message()
    r.headers["Content-Type"] = release.MIME
    r.headers["Access-Control-Allow-Origin"] = "*"
    r.headers["Access-Control-Expose-Headers"] = "Content-Range, ETag"
    if partial:
        r.headers["Content-Range"] = f"bytes 0-126/{len(data)}"
    return r


class Publish(unittest.TestCase):
    @patch("publish_r2.subprocess.run")
    def test_single_create_only(self, run):
        run.return_value = subprocess.CompletedProcess([], 0)
        with redirect_stdout(StringIO()):
            release.put()
        args = run.call_args.args[0]
        for flag, expected in (("--profile", "r2-shiworks-catalog"),
                               ("--bucket", "shi-works-catalog"),
                               ("--key", "jp-gsi/lakebed/jp-gsi-lakebed.pmtiles"),
                               ("--if-none-match", "*"), ("--content-type", "application/vnd.pmtiles")):
            self.assertEqual(args[args.index(flag)+1], expected)
        self.assertEqual(run.call_count, 1)
        run.return_value = subprocess.CompletedProcess([], 1, stderr=b"(PreconditionFailed)")
        with redirect_stdout(StringIO()):
            release.put()
        self.assertEqual(run.call_count, 2)
        run.return_value = subprocess.CompletedProcess([], 1, stderr=b"AccessDenied")
        with self.assertRaisesRegex(RuntimeError, "AccessDenied"):
            release.put()
        self.assertEqual(run.call_count, 3)

    @patch("publish_r2.urlopen")
    def test_check_public(self, open_url):
        data = bytes(range(256))
        open_url.side_effect = [response(data), response(data, False)]
        release.check_public(data)
        self.assertEqual(open_url.call_args_list[0].args[0].get_header("Range"), "bytes=0-126")
        for call in open_url.call_args_list:
            self.assertIn("japan-lakebed-tiles", call.args[0].get_header("User-agent"))
        open_url.side_effect = [response(data), response(data[:-1], False)]
        with self.assertRaisesRegex(ValueError, "内容が異なります"):
            release.check_public(data)
        open_url.side_effect = [response(data, False)]
        with self.assertRaisesRegex(ValueError, "Range"):
            release.check_public(data)
        bad = response(data)
        del bad.headers["Access-Control-Expose-Headers"]
        open_url.side_effect = [bad]
        with self.assertRaisesRegex(ValueError, "CORS"):
            release.check_public(data)

    @patch("publish_r2.urlopen")
    def test_public_forbidden(self, open_url):
        data = bytes(range(256))
        error = HTTPError(release.URL, 403, "Forbidden", {"CF-Ray": "abc", "Set-Cookie": "secret"},
                          BytesIO(b"<Code>AccessDenied</Code>private"))
        open_url.side_effect = [error, response(data), response(data, False), response(data, False)]
        log = StringIO()
        with redirect_stdout(log), self.assertRaisesRegex(RuntimeError, "再アップロードは不要"):
            release.check_public(data)
        self.assertIn("Range + Origin HTTP 403 CF-Ray=abc code=AccessDenied", log.getvalue())
        self.assertIn("カタログ直下 HTTP 200", log.getvalue())
        self.assertNotIn("secret", log.getvalue())
        self.assertNotIn("private", log.getvalue())
        self.assertEqual(open_url.call_count, 4)
        for call in open_url.call_args_list:
            self.assertEqual(call.args[0].get_method(), "GET")
