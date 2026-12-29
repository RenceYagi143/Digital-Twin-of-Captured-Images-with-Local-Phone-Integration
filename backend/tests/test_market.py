import json
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from defusedxml.common import DTDForbidden
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import market_api
from backend.market_sources import parse_news, parse_prices, report_links

HEADER = """Department of Agriculture
DAILY PRICE INDEX
National Capital Region (NCR)
(Monday, December 22, 2025)
Prevailing Retail Price of Agri-fishery Commodities in Selected Wet Markets
FRUITS
"""
NOTES = "\n - Agri-fishery commodities except egg: Peso per Kilogram"
REPORT = HEADER + "Pineapple Ripe 143.14" + NOTES


class Sources(TestCase):
    def test_index_restricts_links_to_da_daily_reports(self):
        path = "/wp-content/uploads/2025/12/Daily-Price-Index-December-22-2025.pdf"
        html = f'<a href="https://example.com{path}">A</a><a href="{path}">B</a>'
        self.assertEqual(
            report_links(html), {"2025-12-22": "https://www.da.gov.ph" + path}
        )
        with self.assertRaises(ValueError):
            report_links("<html>Access denied</html>")

    def test_published_price_and_date(self):
        self.assertEqual(
            parse_prices(REPORT),
            {
                "commodity": "Pineapple",
                "currency": "PHP",
                "unit": "kg",
                "prices": [{"region": "NCR", "variety": None, "price": 143.14}],
                "lastUpdated": "2025-12-22",
            },
        )

    def test_multiple_varieties_and_units(self):
        data = parse_prices(
            HEADER
            + """Pineapple (Hawaiian) Ripe 81.20
Region XII
Pineapple Formosa Variety, Ripe 65.50
Pineapple per piece 80.00
Pineapple Juice 32.00
"""
            + NOTES
        )
        self.assertEqual(
            data["prices"],
            [
                {"region": "NCR", "variety": "Hawaiian", "price": 81.2},
                {"region": "Region XII", "variety": "Formosa", "price": 65.5},
            ],
        )

    def test_unknown_units_missing_and_non_price_values(self):
        for body in [
            "Pineapple Ripe 52",
            "Pineapple n/a\nPapaya 45.90" + NOTES,
            "Pineapple 0.00" + NOTES,
            "Pineapple 25.00 40.00" + NOTES,
        ]:
            with self.subTest(body=body), self.assertRaises(ValueError):
                parse_prices(HEADER + body)

    def test_rss_sorts_limits_and_escapes(self):
        def item(day, url):
            return (
                f"<item><title>Farm &amp; crop - Example</title><link>{url}</link>"
                f"<pubDate>{day} Jan 2025 10:00:00 +0800</pubDate><source>Example</source></item>"
            )

        xml = "".join(item(n, f"https://example.org/{n}") for n in range(1, 9))
        xml += (
            item(9, "javascript:alert(1)")
            + item(8, "https://example.org/8")
            + item("bad", "https://example.org")
        )
        data = parse_news(f"<rss><channel>{xml}</channel></rss>".encode())
        self.assertEqual([a["link"][-1] for a in data], list("876543"))
        self.assertEqual(data[0]["title"], "Farm & crop")
        self.assertEqual(data[0]["pubDate"], "2025-01-08T02:00:00+00:00")
        with self.assertRaises(DTDForbidden):
            parse_news(b"<!DOCTYPE rss><rss/>")
        with self.assertRaises(ValueError):
            parse_news(b"<rss/>")


class Routes(TestCase):
    def setUp(self):
        self.cache = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(market_api, "CACHE", self.cache))
        self.enterContext(patch.object(market_api, "bundled_history", return_value=[]))
        self.enterContext(patch.object(market_api, "fetch_history", return_value=[]))
        self.enterContext(
            patch.dict(
                os.environ, GNEWS_KEY="", NEWSAPI_KEY="", PINETWIN_GOOGLE_NEWS="1"
            )
        )
        self.enterContext(patch.object(market_api.log, "warning"))
        app = FastAPI()
        app.include_router(market_api.router)
        self.client = self.enterContext(TestClient(app))
        self.price = self.enterContext(patch.object(market_api, "fetch_prices"))
        self.price.return_value = parse_prices(REPORT)
        self.url = "/api/pineapple-price"

    def expire(self):
        path = self.cache / "price.json"
        entry = json.loads(path.read_text())
        entry["checked"] -= 21601
        path.write_text(json.dumps(entry))

    def test_cache_and_stale_on_timeout_or_block(self):
        original = self.client.get(self.url)
        self.assertEqual(original.status_code, 200)
        self.assertEqual(self.client.get(self.url).json(), original.json())
        self.price.assert_called_once()
        for error in [TimeoutError(), ValueError("blocked")]:
            self.expire()
            self.price.side_effect = error
            cached = self.client.get(self.url)
            self.assertEqual(cached.json(), original.json())
            self.assertEqual(cached.headers["X-Data-Stale"], "true")
            self.assertEqual(self.client.get(self.url).json(), original.json())
        self.assertEqual(self.price.call_count, 3)

    def test_invalid_cache_timestamp_refreshes(self):
        for checked in (10**400, 1e100, -1, True):
            with self.subTest(checked=checked):
                (self.cache / "price.json").write_text(
                    json.dumps({"data": {}, "stale": False, "checked": checked}),
                    encoding="utf-8",
                )
                self.assertEqual(self.client.get(self.url).status_code, 200)
        self.assertEqual(self.price.call_count, 4)

    def test_cold_outage_uses_dated_archive_with_notice(self):
        self.price.side_effect = TimeoutError()
        market_api.bundled_history.return_value = [
            {"date": "2025-12-20", "price": 110, "region": "NCR", "variety": None},
            {"date": "2025-12-21", "price": 105, "region": "NCR", "variety": None},
        ]
        result = self.client.get(self.url)
        self.assertEqual(result.headers["X-Data-Stale"], "true")
        self.assertEqual(result.json()["lastUpdated"], "2025-12-21")
        self.assertEqual(result.json()["prices"][0]["previous"]["price"], 110)

    def test_trend_survives_same_day_and_older_reports(self):
        self.client.get(self.url)
        for _ in range(2):
            self.expire()
            self.price.return_value = parse_prices(
                REPORT.replace("22,", "23,").replace("143.14", "141.89")
            )
            new = self.client.get(self.url).json()
            self.assertEqual(
                new["prices"][0]["previous"], {"date": "2025-12-22", "price": 143.14}
            )
        self.expire()
        self.price.return_value = parse_prices(REPORT)
        self.assertEqual(self.client.get(self.url).json(), new)

    def test_trend_preserves_newer_baseline_when_history_write_fails(self):
        self.client.get(self.url)
        self.expire()
        self.price.return_value = parse_prices(
            REPORT.replace("22,", "23,").replace("143.14", "141.89")
        )
        with patch.object(market_api, "_record_history"):
            self.client.get(self.url)
        self.expire()
        self.price.return_value = parse_prices(REPORT.replace("22,", "24,"))
        self.assertEqual(
            self.client.get(self.url).json()["prices"][0]["previous"],
            {"date": "2025-12-23", "price": 141.89},
        )

    def test_cold_failure_and_independent_news(self):
        self.price.side_effect = TimeoutError()
        with patch.object(
            market_api,
            "fetch_news",
            return_value=[
                {
                    "title": "Pineapple farm report",
                    "topic": "Supply",
                    "pubDate": datetime.now(UTC).isoformat(),
                    "link": "https://example.org/news",
                    "source": "Farm",
                }
            ],
        ) as news:
            for _ in range(2):
                error = self.client.get(self.url)
                self.assertEqual(error.status_code, 503)
                self.assertIn(int(error.headers["Retry-After"]), range(890, 901))
                self.assertEqual(
                    self.client.get("/api/pineapple-news").json(), news.return_value
                )
            news.assert_called_once()
        self.price.assert_called_once()

    def test_simultaneous_misses_refresh_once(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(self.client.get, [self.url] * 4))
        self.assertTrue(all(r.status_code == 200 for r in results))
        self.price.assert_called_once()

    def test_history_accumulates_one_point_per_day(self):
        empty = self.client.get("/api/pineapple-history").json()
        self.assertEqual(empty["series"], [])
        self.client.get(self.url)
        self.client.get(self.url)  # same day, nothing new
        self.expire()
        self.price.return_value = parse_prices(
            REPORT.replace("22,", "23,").replace("143.14", "141.89")
        )
        self.client.get(self.url)
        history = self.client.get("/api/pineapple-history").json()
        self.assertEqual(history["unit"], "kg")
        self.assertEqual(
            history["series"],
            [
                {
                    "region": "NCR",
                    "variety": None,
                    "points": [
                        {"date": "2025-12-22", "price": 143.14},
                        {"date": "2025-12-23", "price": 141.89},
                    ],
                }
            ],
        )
        windowed = self.client.get("/api/pineapple-history?days=1").json()
        self.assertEqual(len(windowed["series"][0]["points"]), 1)
        self.assertEqual(windowed["series"][0]["points"][0]["date"], "2025-12-23")

    def test_failed_refresh_adds_no_history(self):
        self.client.get(self.url)
        self.expire()
        self.price.side_effect = TimeoutError()
        self.client.get(self.url)
        points = self.client.get("/api/pineapple-history").json()["series"][0]["points"]
        self.assertEqual(len(points), 1)

    def test_history_skips_corrupt_lines(self):
        (self.cache / "price-history.jsonl").write_text(
            '{"date": 5, "region": "NCR", "variety": null, "price": 100}\n'
            "not json\n"
            '{"date": "2025-12-01", "region": null, "variety": null, "price": 90}\n',
            encoding="utf-8",
        )
        self.assertEqual(self.client.get("/api/pineapple-history").json()["series"], [])
        self.client.get(self.url)
        points = self.client.get("/api/pineapple-history").json()["series"][0]["points"]
        self.assertEqual(points, [{"date": "2025-12-22", "price": 143.14}])

    def test_history_ignores_invalid_dates_and_null_prices(self):
        (self.cache / "price-history.jsonl").write_text(
            '{"date": "not-a-date", "region": "NCR", "variety": null, "price": 10}\n',
            encoding="utf-8",
        )
        (self.cache / "price.json").write_text(
            json.dumps(
                {
                    "data": {"lastUpdated": "2025-12-22", "prices": None},
                    "stale": False,
                    "checked": 0,
                }
            ),
            encoding="utf-8",
        )
        self.assertEqual(self.client.get("/api/pineapple-history").json()["series"], [])

    def test_history_write_failure_keeps_fresh_price(self):
        self.enterContext(
            patch.object(
                market_api,
                "_history_path",
                return_value=self.cache / "missing" / "h.jsonl",
            )
        )
        self.assertEqual(self.client.get(self.url).status_code, 200)
        self.assertTrue((self.cache / "price.json").exists())

    def test_sources_report_configured_providers(self):
        providers = {
            p["id"]: p
            for p in self.client.get("/api/market/sources").json()["providers"]
        }
        self.assertTrue(providers["da"]["configured"])
        self.assertFalse(providers["gnews"]["configured"])
