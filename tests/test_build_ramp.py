"""Exercise the Ramp pipeline offline, with all writes isolated from the checkout."""
import gzip
import json
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import build
import calibers


class RampCheck(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.raw = gzip.decompress(max(build.SNAPSHOTS.glob("*.json.gz")).read_bytes())
        self.docs = root / "docs"
        self.status = self.docs / "ramp-status.json"
        self.tracker = self.docs / "tracker.json"
        for context in (
            patch.multiple(build, DOCS_DATA=self.docs, SNAPSHOTS=root / "snapshots",
                           DASH_HISTORY=root / "history.json", ARCHIVE=root),
            patch.object(calibers, "ARCHIVE", root),
            patch.object(build, "scrape_dashboard", return_value=None),
            patch.object(sys, "argv", ["build.py"]),
        ):
            context.start()
            self.addCleanup(context.stop)

    def run_check(self, raw, day=1):
        with patch.object(build, "fetch", return_value=raw) as fetch, patch.object(build, "datetime") as clock:
            clock.now.return_value = datetime(2030, 1, day, tzinfo=timezone.utc)
            build.main()
            fetch.assert_called_once_with(build.TOKEN_URL)
        return json.loads(self.status.read_text())

    def test_unchanged_records_check_only(self):
        first = self.run_check(self.raw)
        before = self.tracker.read_bytes()
        second = self.run_check(self.raw, 2)
        self.assertEqual(second["status"], "ok")
        self.assertNotEqual(first["checked_at"], second["checked_at"])
        self.assertEqual(second["checked_at"], "2030-01-02T00:00:00+00:00")
        self.assertEqual(second["source_sha256"], json.loads(before)["source_sha256"])
        self.assertEqual(before, self.tracker.read_bytes())
        self.assertEqual(len(list(build.SNAPSHOTS.iterdir())), 1)

    def test_failure_retains_last_success_and_recovery_advances_both_views(self):
        first = self.run_check(self.raw)
        before = self.tracker.read_bytes()
        end = first["week_end"]
        rows = json.loads(self.raw)
        partial = [r for r in rows if r["period_end"] != end or r["metric_key"] != "token_volume"]
        for raw in (b"invalid", json.dumps(partial).encode()):
            with self.assertRaises(ValueError):
                self.run_check(raw, 2)
            error = json.loads(self.status.read_text())
            self.assertEqual(error["status"], "error")
            self.assertEqual(error["checked_at"], first["checked_at"])
            self.assertEqual(error["attempted_at"], "2030-01-02T00:00:00+00:00")
            self.assertEqual(before, self.tracker.read_bytes())

        def next_week(day):
            return (date.fromisoformat(day) + timedelta(days=7)).isoformat()

        new = [dict(r, period_start=next_week(r["period_start"]), period_end=next_week(end))
               for r in rows if r["period_grain"] == "weekly" and r["period_end"] == end]
        result = self.run_check(json.dumps(rows + new).encode(), 3)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["week_end"], next_week(end))
        self.assertNotEqual(result["source_sha256"], first["source_sha256"])
        for path in self.docs.glob("tracker*.json"):
            view = json.loads(path.read_bytes())
            self.assertEqual(view["weeks"][-1], result["week_end"])
            self.assertEqual(view["source_sha256"], result["source_sha256"])

    def test_timeout_without_prior_check(self):
        with patch.object(build, "fetch", side_effect=TimeoutError), self.assertRaises(TimeoutError):
            build.main()
        status = json.loads(self.status.read_text())
        self.assertEqual(status["status"], "error")
        self.assertNotIn("checked_at", status)
        self.assertFalse(self.tracker.exists())

    def test_export_failure_does_not_advance_check(self):
        first = self.run_check(self.raw)
        with patch.object(build, "write_csvs", side_effect=OSError), self.assertRaises(OSError):
            self.run_check(self.raw, 2)
        error = json.loads(self.status.read_text())
        self.assertEqual(error["status"], "error")
        self.assertEqual(error["checked_at"], first["checked_at"])

    def test_rebuild_friday_history_without_splicing_sundays(self):
        rows = json.loads(self.raw)
        weeks = sorted({r["period_end"] for r in rows if r["period_grain"] == "weekly"})
        sundays = [(date.fromisoformat(w) + timedelta(days=2)).isoformat() for w in weeks[:-1]]
        self.docs.mkdir()
        self.tracker.write_text(json.dumps({"weeks": sundays, "maker_source": "model_sum"}))
        (build.ARCHIVE / "2025-01-06_official.json").write_text("{}")
        with self.assertRaises(ValueError):
            self.run_check(json.dumps([r for r in rows if r["period_end"] != weeks[0]]).encode())
        self.assertEqual(json.loads(self.tracker.read_text())["weeks"], sundays)
        self.run_check(self.raw)
        for path in self.docs.glob("tracker*.json"):
            view = json.loads(path.read_text())
            self.assertEqual(view["weeks"], weeks)
            self.assertTrue(all(date.fromisoformat(w).weekday() == 4 for w in weeks))
            self.assertEqual(len(view["calibers"]), 1)
