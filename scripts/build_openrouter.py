"""Archive complete UTC weeks from the public OpenRouter Rankings charts."""
import argparse
import csv
import io
import json
import os
import re
import tempfile
import time
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = Path("data/openrouter/weeks.json")
PUBLIC = Path("docs/data")
BASE = "https://openrouter.ai/api/frontend/v1/public/stats/rankings/"
CHART = BASE + "model-rankings-chart"
BOARD = BASE + "models?view=week"
WEEK = timedelta(days=7)
LICENSE = "Licensed under CC BY 4.0."


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate key in JSON")
    return obj


def fetch(url):
    for attempt in range(3):
        try:
            request = Request(url, headers={"Accept": "application/json"})
            with urlopen(request, timeout=45) as response:
                return json.load(response, object_pairs_hook=unique)["data"]
        except (OSError, json.JSONDecodeError):
            if attempt == 2:
                raise
            time.sleep(3 * (attempt + 1))


def ordered(values):
    return sorted(values.items(), key=lambda item: (-item[1], item[0]))


def check_model(model, tokens, minimum=1):
    require(re.fullmatch(r"[a-zA-Z0-9][\w.-]*/[\w.:-]+", model), f"bad model {model}")
    require(type(tokens) is int and tokens >= minimum, f"bad tokens for {model}")


def check_week(start, week):
    require(date.fromisoformat(start).weekday() == 0, f"bad Monday {start}")
    chart = week["chart"]
    require(len(chart) == 10 and type(chart.get("Others")) is int and chart["Others"] > 0,
            f"expected nine models and Others on {start}")
    for model, tokens in chart.items():
        if model != "Others":
            check_model(model, tokens)
    if "full" in week:
        full = week["full"]
        dates = week["full_dates"]
        require(full.keys() == dates.keys(), "incomplete snapshot dates")
        sunday = (date.fromisoformat(start) + timedelta(days=6)).isoformat()
        require(min(dates.values()) >= start and max(dates.values()) == sunday,
                "snapshot dates outside week")
        for model, tokens in full.items():
            check_model(model, tokens, minimum=0)
        require(sum(full.values()) == sum(chart.values()), f"weekly total mismatch on {start}")
        require(dict(ordered(full)[:9]) == {k: v for k, v in chart.items() if k != "Others"},
                f"weekly leaders mismatch on {start}")


def leaderboard(rows, monday):
    # These are window totals even when individual rows carry earlier dates.
    dates = {}
    models = {}
    for row in rows:
        day = datetime.fromisoformat(row["date"]).date()
        require(monday - WEEK <= day < monday, "leaderboard outside target week")
        name = row["variant_permaslug"]
        require(name not in models, f"duplicate model {name}")
        value = row["rankingMetricValue"]
        require(type(value) is int and value >= 0 and
                value == row["total_prompt_tokens"] + row["total_completion_tokens"],
                f"unexpected metric for {name}")
        dates[name] = day.isoformat()
        models[name] = value
    require((monday - timedelta(days=1)).isoformat() in dates.values(), "weekly leaderboard not ready")
    return models, dates


def refresh(weeks, now):
    monday = now.date() - timedelta(days=now.weekday())
    target = (monday - WEEK).isoformat()
    chart = fetch(CHART)
    stamp = datetime.fromtimestamp(chart["cachedAt"] / 1000, timezone.utc)
    require(monday <= stamp.date() <= now.date(), "chart has not rolled over")
    incoming = {}
    for point in chart["data"]:
        start = point["x"]
        day = date.fromisoformat(start)
        require(day <= monday and day.weekday() == 0, "unexpected weekly date")
        if day == monday:
            continue
        require(start not in incoming, f"duplicate week {start}")
        incoming[start] = {"chart": point["ys"], "as_of": stamp.isoformat()}
        check_week(start, incoming[start])
    require(target in incoming, "missing latest complete week")
    # The public board rolls daily. Only Monday's trailing week spans Mon–Sun.
    if now.weekday() == 0:
        incoming[target]["full"], incoming[target]["full_dates"] = leaderboard(fetch(BOARD), monday)
        incoming[target]["full_as_of"] = now.isoformat(timespec="seconds")
        check_week(target, incoming[target])
    for start, record in incoming.items():
        if start not in weeks or ("full" in record and "full" not in weeks[start]):
            weeks[start] = record
    return weeks


def ranked(values, total):
    return [dict(name=name, tokens=tokens, rank=i, share=round(tokens / total, 12))
            for i, (name, tokens) in enumerate(ordered(values), 1)]


def exports(weeks):
    require(weeks, "empty archive")
    result = []
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(["week_start_utc", "week_end_utc", "scope", "kind", "name", "author",
                     "tokens", "total_tokens", "share", "rank", "source"])
    previous = None
    for start, week in sorted(weeks.items()):
        check_week(start, week)
        day = date.fromisoformat(start)
        require(previous is None or day == previous + WEEK, f"gap before {start}")
        previous = day
        end = (day + timedelta(days=6)).isoformat()
        total = sum(week["chart"].values())
        entry = dict(start=start, end=end, total=total, others=week["chart"]["Others"])
        for scope in ("top9", "full"):
            if scope == "top9":
                models = {k: v for k, v in week["chart"].items() if k != "Others"}
                stamp = week["as_of"]
            elif "full" in week:
                models = {k: v for k, v in week["full"].items() if v}
                stamp = week["full_as_of"]
            else:
                continue
            authors = Counter()
            for name, tokens in models.items():
                authors[name.split("/")[0]] += tokens
            source = f"Source: OpenRouter (openrouter.ai/rankings), as of {stamp}. {LICENSE}"
            entry[scope] = {"source": source}
            if scope == "full":
                entry[scope]["snapshot_count"] = len(week["full"])
            for kind, values in (("model", models), ("author", authors)):
                rows = ranked(values, total)
                entry[scope][kind] = rows
                for row in rows:
                    name = row["name"]
                    writer.writerow([start, end, scope, kind, name, name.split("/")[0],
                                     row["tokens"], total, row["share"], row["rank"], source])
            if scope == "top9":
                writer.writerow([start, end, scope, "other", "Others", "", entry["others"],
                                 total, round(entry["others"] / total, 12), "", source])
        result.append(entry)
    payload = dict(chart_url=CHART, board_url=BOARD, weeks=result)
    return {PUBLIC / "openrouter.json": json.dumps(payload, separators=(",", ":")) + "\n",
            PUBLIC / "openrouter.csv": stream.getvalue()}


def build(root=ROOT, export_only=False, now=None):
    path = root / ARCHIVE
    weeks = json.loads(path.read_bytes(), object_pairs_hook=unique) if path.exists() else {}
    if not export_only:
        refresh(weeks, now or datetime.now(timezone.utc))
    files = exports(weeks)
    if not export_only:
        files[ARCHIVE] = json.dumps(weeks, indent=2, sort_keys=True) + "\n"
    # Finish all downloads, validation and temporary writes before replacing files.
    with tempfile.TemporaryDirectory(dir=root) as temp:
        changes = {}
        for relative, content in files.items():
            out = root / relative
            if out.exists() and out.read_bytes() == content.encode():
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            changes[out] = Path(temp) / out.name
            changes[out].write_text(content, encoding="utf-8")
        for dest, staged in changes.items():
            os.replace(staged, dest)
    print(f"{len(weeks)} weeks through {max(weeks)}, {len(changes)} files changed")
    if "full" not in weeks[max(weeks)]:
        print("::warning::Only Top 9 available for latest week. Full weekly board requires Monday UTC.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export-only", action="store_true")
    build(export_only=parser.parse_args().export_only)
