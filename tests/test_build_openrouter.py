"""Offline verification of official figures, week boundaries and scheduled rebuilds."""
import csv
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import build_openrouter as builder


class OpenRouterTests(unittest.TestCase):
    monday = datetime(2026, 12, 14, 15, 37, tzinfo=timezone.utc)

    def setUp(self):
        printing = patch("builtins.print")
        printing.start()
        self.addCleanup(printing.stop)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root / builder.ARCHIVE

    def chart(self, now, count=2):
        monday = now.date() - timedelta(days=now.weekday())
        data = []
        for i in range(count, -1, -1):
            start = monday - i * builder.WEEK
            ys = {f"org/model-{k}": 100 - k for k in range(9)}
            ys["Others"] = 30 if i else 1
            data.append(dict(x=start.isoformat(), ys=ys))
        return dict(data=data, cachedAt=int(now.timestamp() * 1000))

    def board(self, now):
        values = self.chart(now)["data"][-2]["ys"]
        del values["Others"]
        values.update({"org/model-0:free": 10, "other/model": 20, "other/zero": 0})
        return [dict(date=(now.date() - timedelta(days=1)).isoformat(), variant_permaslug=k,
                     rankingMetricValue=v, total_prompt_tokens=v, total_completion_tokens=0)
                for k, v in values.items()]

    def update(self, now, *sources):
        with patch.object(builder, "fetch", side_effect=sources) as fetch:
            builder.build(self.root, now=now)
            return [call.args[0] for call in fetch.call_args_list]

    def snapshot(self):
        return {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def test_week_boundary_idempotence_and_rollover(self):
        now = self.monday
        chart = self.chart(now)
        rows = self.board(now)
        self.assertEqual(self.update(now, chart, rows), [builder.CHART, builder.BOARD])
        saved = self.snapshot()
        weeks = json.loads(self.archive.read_bytes())
        self.assertEqual(list(weeks), ["2026-11-30", "2026-12-07"])
        self.assertNotIn("full", weeks["2026-11-30"])
        self.assertEqual(weeks["2026-12-07"]["full"]["other/zero"], 0)
        later = now + timedelta(hours=1)
        self.update(later, self.chart(later), rows[::-1])
        self.assertEqual(saved, self.snapshot())
        next_week = now + builder.WEEK
        self.update(next_week, self.chart(next_week), self.board(next_week))
        new = json.loads(self.archive.read_bytes())
        self.assertEqual(new.pop("2026-12-14")["full"], weeks["2026-12-07"]["full"])
        self.assertEqual(new, weeks)

    def test_midweek_only_uses_weekly_chart(self):
        now = self.monday + timedelta(days=2)
        self.assertEqual(self.update(now, self.chart(now)), [builder.CHART])
        weeks = json.loads(self.archive.read_bytes())
        self.assertNotIn("full", weeks["2026-12-07"])
        self.assertNotIn("2026-12-14", weeks)

    def test_failures_leave_all_files_unchanged(self):
        now = self.monday
        self.update(now, self.chart(now), self.board(now))
        saved = self.snapshot()
        now += builder.WEEK
        chart = self.chart(now)
        rows = self.board(now)
        duplicate = self.chart(now)
        duplicate["data"].append(duplicate["data"][0])
        wrong = [dict(row) for row in rows]
        wrong[0]["variant_permaslug"] = "org/changed"
        for sources in [(OSError("timeout"),), (chart, OSError("timeout")), (duplicate,),
                        (self.chart(self.monday),), (chart, rows[:-2]), (chart, wrong),
                        (chart, rows + rows[:1]), (chart, self.board(self.monday))]:
            with self.assertRaises((OSError, ValueError)):
                self.update(now, *sources)
            self.assertEqual(saved, self.snapshot())

    def test_published_exports_and_denominators(self):
        root = builder.ROOT
        archive = json.loads((root / builder.ARCHIVE).read_bytes(), object_pairs_hook=builder.unique)
        for path, content in builder.exports(archive).items():
            self.assertEqual(content.encode(), (root / path).read_bytes(), path)
        weeks = json.loads((root / builder.PUBLIC / "openrouter.json").read_bytes())["weeks"]
        self.assertGreaterEqual(len(weeks), 52)
        for w in weeks:
            for scope in ("top9", "full"):
                if scope not in w:
                    continue
                models = w[scope]["model"]
                tail = w["others"] if scope == "top9" else 0
                self.assertEqual(sum(r["tokens"] for r in models) + tail, w["total"])
                self.assertEqual(len(models), len({r["name"] for r in models}))
                for i, r in enumerate(w[scope]["author"], 1):
                    self.assertEqual(i, r["rank"])
                    self.assertEqual(r["tokens"], sum(m["tokens"] for m in models
                                     if m["name"].split("/")[0] == r["name"]))
                    self.assertAlmostEqual(r["share"], r["tokens"] / w["total"], places=11)
        with (root / builder.PUBLIC / "openrouter.csv").open(newline="") as f:
            rows = list(csv.DictReader(f))
        self.assertEqual(len(rows), sum(1 + sum(len(w[s][k]) for s in ("full", "top9")
                                                  if s in w for k in ("model", "author")) for w in weeks))
        self.assertEqual(len(rows), len({(r["week_start_utc"], r["scope"], r["kind"], r["name"])
                                         for r in rows}))

    def test_initial_week_official_leaderboard(self):
        # This Week, observed on 2026-12-14 UTC. Units and rounding match the rendered table.
        path = builder.ROOT / builder.PUBLIC / "openrouter.json"
        w = next(item for item in json.loads(path.read_bytes())["weeks"] if item["start"] == "2026-12-07")
        snapshot = json.loads((builder.ROOT / builder.ARCHIVE).read_bytes())[w["start"]]
        early = [snapshot["full"][key] for key, day in snapshot["full_dates"].items() if day < w["end"]]
        self.assertEqual((len(early), sum(v > 0 for v in early), sum(early)), (39, 34, 841801141467))
        self.assertEqual(w["full"]["snapshot_count"], 731)
        self.assertEqual(w["total"], 250018651245405)
        self.assertEqual(w["others"], 84708771825456)
        self.assertEqual(len(w["full"]["model"]), 662)
        self.assertEqual(len(w["full"]["author"]), 81)
        self.assertEqual(w["full"]["author"][0]["tokens"], 101727728753907)
        expected = [("deepseek", 83.8), ("z-ai", 14.7), ("meta", 14.5), ("deepseek", 12.5),
                    ("anthropic", 11.6), ("moonshotai", 8.42), ("openai", 8.4), ("tencent", 7.2),
                    ("minimax", 4.23), ("amazon", 3.85)]
        self.assertEqual([(m["name"].split("/")[0], float(format(m["tokens"] / 1e12, ".3g")))
                          for m in w["full"]["model"][:10]], expected)
        self.assertEqual(w["top9"]["model"], w["full"]["model"][:9])

    def test_navigation(self):
        for page in (builder.ROOT / "docs").glob("*.html"):
            if "tracker-switch" in page.read_text():
                self.assertIn('href="openrouter.html"', page.read_text(), page)


if __name__ == "__main__":
    unittest.main()
