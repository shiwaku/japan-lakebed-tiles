"""Regression tests for HTTPS transport selection on Windows."""
from pathlib import Path
import ssl
from subprocess import CompletedProcess
import unittest
from unittest.mock import patch
from urllib.error import URLError

import lakebed as lb


class Transport(unittest.TestCase):
    def setUp(self):
        for item in (patch.object(lb, "_native_hosts", set()),
                     patch.object(lb, "WINDOWS_CURL", Path(__file__)),
                     patch.object(lb.time, "sleep")):
            item.start()
            self.addCleanup(item.stop)

    @patch.object(lb.subprocess, "run")
    @patch.object(lb, "urlopen")
    def test_switches_only_the_affected_host(self, request, run):
        error = ssl.SSLError(1, "unsafe legacy renegotiation disabled")
        error.reason = "UNSAFE_LEGACY_RENEGOTIATION_DISABLED"
        request.side_effect = [URLError(error), URLError("other host")]
        payload = b"\x89PNG\r\n\x1a\n\x00\xff\n404"
        run.return_value = CompletedProcess([], 0, payload + b"200", b"")
        url = lb.ROOT + "/lakedepth/14/14000/6100.png"
        self.assertEqual(lb.fetch(url), payload)
        self.assertEqual(lb.fetch(url), payload)
        self.assertEqual(request.call_count, 1)
        self.assertEqual(run.call_count, 2)
        args = run.call_args.args[0]
        self.assertIn("--disable", args)
        self.assertNotIn("--insecure", args)
        self.assertNotIn("-k", args)
        self.assertEqual(args[-1], url)
        with self.assertRaises(URLError):
            lb.get(lb.CATALOG)
        self.assertEqual(request.call_count, 2)

    @patch.object(lb.subprocess, "run")
    @patch.object(lb, "urlopen")
    def test_certificate_failure_stops(self, request, run):
        request.side_effect = URLError(ssl.SSLCertVerificationError("untrusted"))
        with self.assertRaises(URLError):
            lb.fetch(lb.ROOT)
        run.assert_not_called()
        self.assertEqual(request.call_count, 1)

    @patch.object(lb.subprocess, "run")
    def test_missing_and_transient_error(self, run):
        lb._native_hosts.add("cyberjapandata.gsi.go.jp")
        run.side_effect = [CompletedProcess([], 0, b"bad gateway503", b""),
                           CompletedProcess([], 0, b"not found404", b""),
                           CompletedProcess([], 0, b"204", b"")]
        self.assertIsNone(lb.fetch(lb.ROOT))
        self.assertIsNone(lb.fetch(lb.ROOT))
        self.assertEqual(run.call_count, 3)

    def test_mirror(self):
        html = '<a href="https://maps.gsi.go.jp/#12/39.72/140.66/">田沢湖</a>'
        with patch.object(lb, "fetch", side_effect=[URLError("failed"),html.encode()]) as fetch, \
             patch.object(lb, "cached", return_value=None):
            self.assertEqual(lb.discover(Path("unused")), (set(), ["田沢湖"]))
            self.assertEqual(fetch.call_args.args[0], lb.CATALOG_MIRROR)
