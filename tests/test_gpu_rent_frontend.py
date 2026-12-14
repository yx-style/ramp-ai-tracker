"""GPU summary browser tests. Run with Playwright and Chrome, no HTTP server."""
import csv
import json
import unittest
from pathlib import Path
from urllib.parse import urlsplit

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

DOCS = Path(__file__).resolve().parents[1] / "docs"


@unittest.skipUnless(sync_playwright, "requires playwright and Chrome")
class GpuRentFrontend(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        driver = sync_playwright().start()
        cls.addClassCleanup(driver.stop)
        cls.browser = driver.chromium.launch(channel="chrome")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = self.browser.new_page()
        self.addCleanup(self.page.context.close)
        self.page.set_default_timeout(10000)
        self.daily = json.loads((DOCS / "data/gpu-rent.json").read_bytes())
        self.responses = {"/data/gpu-rent.json": self.daily}

        def serve(route):
            path = urlsplit(route.request.url).path
            if path in self.responses:
                data = self.responses[path]
                if data is None:
                    return route.fulfill(status=404)
                return route.fulfill(json=data)
            route.fulfill(path=DOCS / path.lstrip("/"))

        self.page.route("**/*", serve)

    def open_page(self):
        self.page.goto("https://tracker.test/gpu-rent.html")
        self.page.wait_for_selector('body[data-ready="yes"]')

    def export(self, selector="#csv"):
        with self.page.expect_download() as download:
            self.page.click(selector)
        with download.value.path().open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))

    def test_charts_and_csv_match_daily_archive(self):
        self.open_page()
        page = self.page
        self.assertEqual(page.eval_on_selector_all(".model", "els => els.map(e => e.value)"), ["B300", "H100"])
        page.locator(".model").nth(1).select_option("B200")
        page.wait_for_selector("#csv:enabled")
        for panel, model in zip(page.locator(".panel").all(), ("B300", "B200")):
            latest = max(s["last"] for s in self.daily["series"] if s["model"] == model and s["count"] >= 3)
            self.assertIn(latest, panel.locator(".read").inner_text())
            self.assertIn(latest, panel.locator("svg").text_content())
            self.assertGreater(panel.locator("svg path").count(), 0)
        # Exercise every long Ramp series, including shared files, old unregional
        # CoreWeave quotes, North America/Europe and new AWS regions.
        page.evaluate("""() => Promise.all(panels.map(p => {
          p.selected = new Map(p.list.filter(s => s.source.startsWith('Ramp · ')).map(s => [s.id, s]));
          return render(p);
        }))""")
        rows = self.export()
        for model in ("B300", "B200"):
            page.get_by_label("报价表型号").select_option(model)
            rows.extend(r for r in self.export("#shortFilters button") if r["来源"].startswith("Ramp · "))
        actual = {(r["型号"], r["来源"], r["产品或指数"], r["地区"], r["日期"]):
                  (float(r["价格"]), r["观察说明"], r["出处"], r["归档路径"]) for r in rows}
        self.assertEqual(len(rows), len(actual))
        with (DOCS / "data/gpu-rent.csv").open(newline="") as stream:
            archive = [r for r in csv.DictReader(stream) if r["model"] in ("B200", "B300")]
        for row in archive:
            name = " · ".join(row[k] for k in ("product", "kind", "term"))
            key = row["model"], "Ramp · " + row["source"], name, row["region"], row["date"]
            self.assertEqual(actual.pop(key), (float(row["usd_per_gpu_hour"]), row["basis"],
                                               row["url"], row["raw_path"]))
        self.assertEqual(len(actual), 0)

    def test_frozen_dates_survive_partial_daily_data_and_duplicate_panels(self):
        entry = next(s for s in self.daily["series"] if s["model"] == "B300" and
                     s["source"] == "CoreWeave" and s["region"] == "北美" and s["kind"] == "可中断挂牌")
        day = "2026-11-28"
        entry.update(first=day, last=day, count=1, price=9, file="gpu-rent-series/test.json")
        self.responses["/data/" + entry["file"]] = [[day, 9, "更正", entry["url"], "", {}]]
        self.daily["status"]["coreweave"] = dict(checked="2026-12-15", verified=day, error="本次抓取失败")
        self.open_page()
        page = self.page
        self.assertIn("CoreWeave · 抓取失败 · 核实日 " + day, page.inner_text("#feed-warnings"))
        page.locator(".model").nth(1).select_option("B300")
        page.wait_for_selector("#csv:enabled")
        for panel in page.locator(".panel").all():
            panel.get_by_text("清空勾选").click()
            panel.locator("input[type=search]").fill("CoreWeave")
            panel.locator(".choice").filter(has_text="北美").filter(has_text="可中断挂牌").click()
        rows = self.export()
        dates = [r["日期"] for r in rows]
        self.assertEqual(dates, sorted(set(dates)))
        self.assertLess(dates[0], day)
        self.assertEqual(dates[-1], day)
        self.assertEqual(rows[-1]["价格"], "9")
        self.assertEqual(rows[-1]["来源最近核实日"], day)

    def test_missing_daily_directory_keeps_historical_charts(self):
        self.responses["/data/gpu-rent.json"] = None
        self.open_page()
        self.assertIn("仅展示历史归档", self.page.inner_text("#feed-warnings"))
        self.assertTrue(self.export())
