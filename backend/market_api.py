"""Per-source cache shared by FastAPI workers on the same filesystem."""

import json
import logging
import math
import os
import tempfile
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Response
from filelock import FileLock, Timeout

from backend.market_benchmarks import benchmark_providers, fetch_benchmark
from backend.market_da import bundled_history, fetch_history
from backend.market_sources import (
    MANILA,
    NEWS_APIS,
    fetch_api_news,
    fetch_news,
    fetch_prices,
    market_news,
    provider_status,
    rss_enabled,
)

router = APIRouter(prefix="/api", tags=["market"])
log = logging.getLogger(__name__)
CACHE = Path(
    os.getenv("PINETWIN_MARKET_CACHE")
    or (
        # Vercel functions are read-only except /tmp; the repo dir cannot be written.
        Path(tempfile.gettempdir()) / "pinetwin-market"
        if os.getenv("VERCEL")
        else Path(__file__).resolve().parents[1] / ".market-cache"
    )
)
TTLS = {
    "price": 3600,
    "news": 300,
    "gnews": 900,
    "newsapi": 900,
    "psa": 86400,
    "tridge": 21600,
    "expana": 21600,
}
ARCHIVE_INTERVAL = 6 * 3600
Days = Annotated[int, Query(ge=0, le=36500)]


def _read(path):
    try:
        entry = json.loads(path.read_text(encoding="utf-8"))
        if (
            isinstance(entry, dict)
            and type(entry.get("checked")) in (int, float)
            and 0 <= entry["checked"] <= time.time()
            and isinstance(entry.get("stale"), bool)
            and "data" in entry
        ):
            return entry
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        log.warning("Cannot read %s", path, exc_info=True)
    return {}


def _compare_prices(current, previous):
    """Compare like-for-like reports, retaining the baseline across same-day polls."""
    stamp = current["lastUpdated"]
    if (
        not isinstance(previous, dict)
        or not isinstance(previous.get("prices"), list)
        or not isinstance(previous.get("lastUpdated"), str)
    ):
        return
    if stamp < previous["lastUpdated"]:
        raise ValueError("DA report predates cached report")
    for price in current["prices"]:
        for old in previous["prices"]:
            if not isinstance(old, dict):
                continue
            if (old.get("region"), old.get("variety")) != (
                price["region"],
                price["variety"],
            ):
                continue
            if stamp > previous["lastUpdated"]:
                price["previous"] = {
                    "price": old["price"],
                    "date": previous["lastUpdated"],
                }
            elif "previous" in old:
                price["previous"] = old["previous"]
            break


def _history_path() -> Path:
    return CACHE / "price-history.jsonl"


def _report_rows(data):
    if isinstance(data, dict) and isinstance(data.get("prices"), list):
        for p in data["prices"]:
            if isinstance(p, dict):
                yield {
                    "date": data.get("lastUpdated"),
                    "region": p.get("region"),
                    "variety": p.get("variety"),
                    "price": p.get("price"),
                    "sourceUrl": data.get("sourceUrl"),
                }


def _rows(current=None, *, include_archive=True):
    """Merge the verified archive, local log and latest (possibly corrected) report."""
    rows = {}
    today = datetime.now(MANILA).date()

    def add(row):
        try:
            day = date.fromisoformat(row["date"])
            if (
                day <= today
                and day.isoformat() == row["date"]
                and isinstance(row["region"], str)
                and row["region"]
                and isinstance(row["variety"], (str, type(None)))
                and type(row["price"]) in (int, float)
                and 0 < row["price"] < math.inf
            ):
                rows[(row["date"], row["region"], row["variety"])] = row
        except (KeyError, ValueError, TypeError):
            pass

    if include_archive:
        for row in bundled_history():
            add(row)
    try:
        with _history_path().open(encoding="utf-8") as handle:
            for line in handle:
                try:
                    add(json.loads(line))
                except ValueError:
                    continue
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        log.warning("Cannot read price history", exc_info=True)
    for row in _report_rows(current):
        add(row)
    return rows


def _record_history(data):
    # Append corrections too. Readers keep the last value for each key.
    try:
        with FileLock(str(_history_path()) + ".lock", timeout=2):
            rows = _rows(include_archive=False)
            with _history_path().open("a", encoding="utf-8") as handle:
                for row in _report_rows(data):
                    key = (row["date"], row["region"], row["variety"])
                    if rows.get(key) != row:
                        handle.write(json.dumps(row, allow_nan=False) + "\n")
    except (OSError, ValueError, TypeError, Timeout):
        log.warning("Cannot record price history", exc_info=True)


def _refresh(name, path, fetch):
    entry = _read(path)
    if _remaining(name, entry) > 0:
        return entry
    old = entry.get("data")
    try:
        data = fetch()
        if name == "price":
            if old:
                _compare_prices(data, old)
            _record_history(data)
        entry = {"data": data, "stale": False}
    except Exception as error:  # noqa: BLE001 - isolate failures from external feed parsers
        # Never include provider URLs, headers or credentials in logs.
        log.warning("Pineapple %s refresh failed (%s)", name, type(error).__name__)
        entry = {"data": old, "stale": True}
    entry["checked"] = time.time()
    temp = path.with_suffix(".tmp")
    try:
        temp.write_text(json.dumps(entry, allow_nan=False), encoding="utf-8")
        temp.replace(path)
    except OSError:
        log.exception("Cannot persist %s", path)
    return entry


def _remaining(name, entry):
    ttl = TTLS[name]
    if entry.get("stale"):
        ttl = min(ttl, 900)
    return math.ceil(entry.get("checked", 0) + ttl - time.time())


def _serve(name, fetch, response):
    path = CACHE / (name + ".json" if name != "news" else "news-market.json")
    entry = _read(path)
    if _remaining(name, entry) <= 0:
        try:
            CACHE.mkdir(parents=True, exist_ok=True)
            with FileLock(str(path) + ".lock", timeout=0 if entry.get("data") else 20):
                entry = _refresh(name, path, fetch)
        except (Timeout, OSError):
            entry["stale"] = True
            if not entry.get("data"):
                log.warning("Market cache unavailable", exc_info=True)
    retry = max(1, _remaining(name, entry)) if entry.get("checked") else 30
    if not entry.get("data"):
        raise HTTPException(
            503,
            f"Pineapple {name} temporarily unavailable.",
            headers={"Retry-After": str(retry), "Cache-Control": "no-store"},
        )
    response.headers["X-Data-Stale"] = str(entry["stale"]).lower()
    response.headers["X-Refresh-After"] = str(retry)
    response.headers["Cache-Control"] = "no-store"
    return entry["data"]


@router.get("/pineapple-price")
def pineapple_price(response: Response) -> dict:
    try:
        data = _serve("price", fetch_prices, response)
    except HTTPException as error:
        rows = _rows()
        if not rows:
            raise
        # The local archive remains usable during a first-run DA outage.
        latest = max(day for day, _, _ in rows)
        data = {
            "commodity": "Pineapple",
            "currency": "PHP",
            "unit": "kg",
            "lastUpdated": latest,
            "prices": [
                {"price": row["price"], "region": region, "variety": variety}
                for (day, region, variety), row in rows.items()
                if day == latest
            ],
        }
        response.headers["X-Data-Stale"] = "true"
        response.headers["X-Refresh-After"] = error.headers["Retry-After"]
        response.headers["Cache-Control"] = "no-store"
    else:
        rows = _rows()
    # Use the nearest prior observation, even when the server was offline for days.
    ordered = sorted(rows.values(), key=lambda r: r["date"], reverse=True)
    for quote in data["prices"]:
        previous = quote.get("previous")
        previous_date = previous.get("date") if isinstance(previous, dict) else None
        for row in ordered:
            if (
                row["date"] < data["lastUpdated"]
                and (not isinstance(previous_date, str) or row["date"] >= previous_date)
                and row["region"] == quote["region"]
                and row["variety"] == quote.get("variety")
            ):
                quote["previous"] = {"price": row["price"], "date": row["date"]}
                break
    return data


@router.get("/pineapple-news")
def pineapple_news(response: Response) -> list[dict]:
    feeds = {"news": fetch_news} if rss_enabled() else {}
    for name in NEWS_APIS:
        if os.getenv(name.upper() + "_KEY"):
            feeds[name] = lambda name=name: fetch_api_news(name)
    results, delays = [], []
    saved = set()
    for name, fetch in feeds.items():
        source = Response()
        try:
            items = _serve(name, fetch, source)
            results.extend(items)
            delays.append(int(source.headers["X-Refresh-After"]))
            if source.headers["X-Data-Stale"] == "true":
                saved.update(a["link"] for a in items)
        except HTTPException as exc:
            delays.append(int(exc.headers["Retry-After"]))
    delay = str(min(delays, default=300))
    articles = market_news(results)
    if not articles:
        raise HTTPException(
            503,
            "Pineapple news temporarily unavailable.",
            headers={"Retry-After": delay, "Cache-Control": "no-store"},
        )
    response.headers["X-Data-Stale"] = str(
        any(a["link"] in saved for a in articles)
    ).lower()
    response.headers["X-Refresh-After"] = delay
    response.headers["Cache-Control"] = "no-store"
    return articles


def _archive_due(state):
    delay = 900 if state.get("stale") else ARCHIVE_INTERVAL
    return time.time() - state.get("checked", 0) >= delay


def _backfill():
    try:
        CACHE.mkdir(parents=True, exist_ok=True)
        with FileLock(str(CACHE / "archive.lock"), timeout=0):
            path = CACHE / "archive.json"
            state = _read(path)
            if not _archive_due(state):
                return
            known = {
                r["date"]: r.get("sourceUrl")
                for r in _rows(_read(CACHE / "price.json").get("data")).values()
            }
            retries = state.get("data", [])
            stale = False
            try:
                for report in fetch_history(known, retries):
                    _record_history(report)
            except Exception:
                stale = True
                log.warning("Cannot load DA archive", exc_info=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(
                json.dumps({"checked": time.time(), "stale": stale, "data": retries}),
                encoding="utf-8",
            )
            tmp.replace(path)
    except Timeout:
        pass
    except Exception:
        log.warning("DA history refresh failed", exc_info=True)


def _update_latest():
    try:
        _serve("price", fetch_prices, Response())
    except HTTPException:
        pass  # A later history request can still serve the archive.


def _window(data, days):
    if not days or not data["series"]:
        return data
    end = max(s["points"][-1]["date"] for s in data["series"])
    cutoff = (date.fromisoformat(end) - timedelta(days=days - 1)).isoformat()
    series = []
    for s in data["series"]:
        points = [p for p in s["points"] if p["date"] >= cutoff]
        if points:
            series.append({**s, "points": points})
    return {**data, "series": series}


@router.get("/pineapple-history")
def pineapple_history(
    response: Response, background: BackgroundTasks, days: Days = 90
) -> dict:
    entry = _read(CACHE / "price.json")
    rows = _rows(entry.get("data"))
    archive = _read(CACHE / "archive.json")
    loading = _archive_due(archive)
    delay = _remaining("price", entry)
    if delay <= 0:
        background.add_task(_update_latest)
    if loading:
        background.add_task(_backfill)
    response.headers["X-History-Loading"] = str(loading).lower()
    response.headers["X-Refresh-After"] = str(
        12 if loading or delay <= 0 else min(delay, 900)
    )
    response.headers["X-Data-Stale"] = str(
        bool(entry.get("stale") or archive.get("stale"))
    ).lower()
    response.headers["Cache-Control"] = "no-store"
    series = {}
    for row in sorted(rows.values(), key=lambda r: (r["date"], r["region"])):
        series.setdefault((row["region"], row["variety"]), []).append(
            {"date": row["date"], "price": row["price"]}
        )
    return _window(
        {
            "commodity": "Pineapple",
            "currency": "PHP",
            "unit": "kg",
            "source": "Department of Agriculture daily price index",
            "series": [
                {"region": region, "variety": variety, "points": points}
                for (region, variety), points in series.items()
            ],
        },
        days,
    )


@router.get("/market/history/{provider}")
def benchmark_history(provider: str, response: Response, days: Days = 0) -> dict:
    providers = {p["id"]: p for p in benchmark_providers()}
    if provider not in providers:
        raise HTTPException(404, "Unknown price provider")
    if not providers[provider]["configured"]:
        raise HTTPException(
            503,
            "Licensed feed is not configured.",
            headers={"Cache-Control": "no-store", "Retry-After": "3600"},
        )
    return _window(_serve(provider, lambda: fetch_benchmark(provider), response), days)


@router.get("/market/sources")
def market_source_status() -> dict:
    return {"providers": provider_status() + benchmark_providers()}
