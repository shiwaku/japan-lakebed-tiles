"""Public documentation must work without adjacent development repositories."""
import csv
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]


class Documentation(unittest.TestCase):
    def test_relative_links(self):
        pages = [ROOT / "README.md", ROOT / "legacy/README.md", *(ROOT / "docs").glob("*.md")]
        for page in pages:
            for link in re.findall(r"\]\(([^)]+)\)", page.read_text(encoding="utf-8")):
                if "://" in link or link.startswith("#"):
                    continue
                target = (page.parent / link.split("#")[0]).resolve()
                with self.subTest(page=page.name, link=link):
                    self.assertTrue(target.is_relative_to(ROOT) and target.is_file())

    def test_coverage_table(self):
        with (ROOT / "docs/lakes.csv").open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))[1:]
        html = (ROOT / "docs/coverage.html").read_text(encoding="utf-8")
        embedded, _ = json.JSONDecoder().raw_decode(html.split("const lakes=", 1)[1])
        self.assertEqual(embedded, rows)
