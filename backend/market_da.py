"""Recent DA reports for the retail price chart."""

import json
import logging
import time
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import httpx
from pypdf.errors import PyPdfError

from backend.market_sources import HEADERS, INDEX, download, fetch_report, report_links

log = logging.getLogger(__name__)
ARCHIVE = Path(__file__).with_name("da_history.json")


def bundled_history() -> list[dict]:
    """Verified daily observations for a new installation, each with its PDF URL."""
    try:
        return json.loads(ARCHIVE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        log.warning("Cannot read bundled DA history", exc_info=True)
        return []


def fetch_history(known: dict, retries: list[str]) -> Iterator[dict]:
    """Fill gaps in the last 90 report days in small, rate-limited batches.

    Yield each completed report so slow or missing PDFs don't hold up the chart.
    The caller owns the refresh schedule and cross-worker lock.
    """
    deadline = time.monotonic() + 25
    with httpx.Client(headers=HEADERS) as client:
        index = download(client, INDEX, 4_000_000, deadline)
        links = report_links(index.decode("utf-8", errors="replace"))
        cutoff = (date.fromisoformat(max(links)) - timedelta(days=89)).isoformat()
        missing = {
            day
            for day, url in links.items()
            if day >= cutoff
            and (day not in known or ("/revised-" in url.lower() and known[day] != url))
        }
        # Put skipped PDFs behind untried dates, so a run of unusable PDFs
        # can't starve older observations on the next scheduled pass.
        retries[:] = [day for day in retries if day in missing]
        queue = sorted(missing.difference(retries), reverse=True) + retries
        for day in queue[:12]:
            if time.monotonic() >= deadline:
                break
            if day in retries:
                retries.remove(day)
            try:
                report = fetch_report(client, day, links[day], deadline)
            except (PyPdfError, httpx.HTTPError, ValueError, TimeoutError) as exc:
                # A DA daily index can omit pineapple entirely.
                retries.append(day)
                log.warning("Skipping DA report %s (%s)", day, type(exc).__name__)
                continue
            yield report
