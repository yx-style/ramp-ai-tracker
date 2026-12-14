"""Ramp homepage checks using local files in Chrome without a listening server."""
import json
import unittest
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlsplit

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

DOCS = Path(__file__).resolve().parents[1] / "docs"


@unittest.skipUnless(sync_playwright, "requires playwright and Chrome")
class RampHomepage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        driver = sync_playwright().start()
        cls.addClassCleanup(driver.stop)
        cls.browser = driver.chromium.launch(channel="chrome")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = self.browser.new_page()
        self.addCleanup(self.page.context.close)
        self.page.set_default_timeout(5000)
        self.page.clock.install()
        self.data = json.loads((DOCS / "data/tracker.json").read_bytes())
        self.end = date.fromisoformat(self.data["weeks"][-1])
        self.status = dict(status="ok", checked_at=f"{self.end + timedelta(days=7)}T15:01:02Z",
                           source_sha256=self.data["source_sha256"], week_end=str(self.end))

        def serve(route):
            url = urlsplit(route.request.url)
            if url.hostname != "tracker.test":
                return route.abort()
            if url.path == "/data/ramp-status.json":
                return route.fulfill(json=self.status) if self.status else route.fulfill(status=404)
            if url.path == "/data/tracker.json":
                return route.fulfill(json=self.data)
            route.fulfill(path=DOCS / url.path.lstrip("/"))

        self.page.route("**/*", serve)

    def open_page(self, query=""):
        self.page.goto("https://tracker.test/index.html" + query)
        self.page.wait_for_selector("#ramp-check:not(:empty)")
        self.page.wait_for_selector("#kpis .kpi")

    def test_delayed_then_new_week_refreshes_open_tab(self):
        self.open_page()
        self.assertIn("15:01:02 UTC", self.page.inner_text("#meta"))
        self.assertIn("已过 7 天", self.page.inner_text("#ramp-check"))
        week = str(self.end + timedelta(days=7))
        self.data["weeks"][-1] = week
        self.data["week_start"][-1] = str(self.end + timedelta(days=1))
        self.data["source_sha256"] = "new"
        self.status.update(week_end=week, source_sha256="new")
        self.page.clock.fast_forward(15 * 60 * 1000)
        self.page.wait_for_selector('#ramp-check:has-text("最新周一致")')
        self.assertIn("数据截至 " + week, self.page.inner_text("#meta"))

    def test_failure_and_missing_status_do_not_claim_upstream_delay(self):
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.status.update(status="error", attempted_at=f"{self.end + timedelta(days=8)}T16:00:00Z")
        self.open_page("?caliber=latest")
        self.assertIn("16:00:00 UTC", self.page.inner_text("#meta"))
        message = self.page.inner_text("#ramp-check")
        self.assertIn("检查失败", message)
        self.assertIn("15:01:02 UTC", message)
        self.assertNotIn("尚未发布", message)
        self.assertLessEqual(self.page.locator("#ramp-freshness").bounding_box()["width"], 390)
        self.status = None
        self.open_page()
        self.assertIn("无法核实", self.page.inner_text("#ramp-check"))
        self.assertIn(str(self.end), self.page.inner_text("#meta"))
