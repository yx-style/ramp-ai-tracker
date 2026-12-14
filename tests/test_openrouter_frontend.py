"""Local Chrome regression tests, with a temporary loopback server for downloads."""
import unittest
from pathlib import Path
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

DOCS = Path(__file__).resolve().parents[1] / "docs"


@unittest.skipUnless(sync_playwright, "requires Playwright and Chrome")
class OpenRouterFrontend(unittest.TestCase):
    def test_charts_table_download_and_mobile(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(DOCS)))
        self.addCleanup(server.server_close)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            page = browser.new_page()
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.goto(f"http://127.0.0.1:{server.server_port}/openrouter.html")
            page.wait_for_selector("#rows tr")
            self.assertEqual(page.input_value("#scope"), "full")
            self.assertIn("Licensed under CC BY 4.0.", page.inner_text("#source"))
            page.select_option("#scope", "top9")
            page.select_option("#week", "2026-12-07")
            self.assertIn("38.51%", page.locator("#rows tr").first.inner_text())
            page.click('#metric [value="tokens"]')
            self.assertIn("96.29T", page.inner_text("#legend"))
            page.click('#metric [value="rank"]')
            self.assertIn("#1", page.inner_text("#legend"))
            page.select_option("#week", "2025-12-15")
            self.assertEqual(page.input_value("#period"), "0")
            page.click('#kind [value="model"]')
            self.assertEqual(page.locator("#rows tr").count(), 10)
            self.assertIn("grok-code-fast-1", page.inner_text("#rows"))
            page.select_option("#scope", "full")
            page.select_option("#week", "2026-12-07")
            self.assertEqual(page.locator("#rows tr").count(), 662)
            page.fill("#search", "meta/muse-ember-1.1-20261208:free")
            page.click("#rows button")
            self.assertIn("#3", page.inner_text("#legend"))
            page.click('#kind [value="author"]')
            self.assertEqual(page.locator("#rows tr").count(), 81)
            self.assertIn("40.69%", page.locator("#rows tr").first.inner_text())
            page.set_viewport_size({"width": 375, "height": 812})
            page.click('#kind [value="model"]')
            page.click('#metric [value="share"]')
            self.assertTrue(page.evaluate("document.body.scrollWidth <= innerWidth"))
            self.assertGreater(page.locator("#plot circle").count(), 0)
            with page.expect_download() as download:
                page.click('a[download][href$=".csv"]')
            self.assertEqual(download.value.path().read_bytes(), (DOCS / "data/openrouter.csv").read_bytes())
            self.assertFalse(errors)
            browser.close()
