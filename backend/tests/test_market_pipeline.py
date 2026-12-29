"""Offline contracts for PX-Web, licensed exports and news feeds."""

import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import market_api as api
from backend import market_benchmarks as benchmarks
from backend import market_sources as sources


def article(title="Pineapple prices rise", age=0, link="https://example.org/a"):
    return {
        "title": title,
        "source": "Market report",
        "pubDate": (datetime.now(UTC) - timedelta(days=age)).isoformat(),
        "link": link,
    }


class News(TestCase):
    def test_classification_sorts_and_excludes_old_or_irrelevant_stories(self):
        stories = [
            article("Pineapple imports rise", 2),
            article("Pineapple prices fall", 1, "https://example.org/b"),
            article("Pineapple harvest", 35, "https://example.org/old"),
            article("Drought hits pineapple farms", 0, "https://example.org/c"),
        ]
        selected = sources.market_news(
            stories + [article("PINEAPPLE IMPORTS RISE!", 3)]
        )
        self.assertEqual([s["topic"] for s in selected], ["Weather", "Prices", "Trade"])
        for title in (
            "Pineapple pizza is an important step",
            "Pineapple recipe from Costa Rica",
            "Pineapple cake, an urban favorite",
            "Rice prices fall",
        ):
            self.assertEqual(sources.market_news([article(title)]), [])

    @patch.object(sources.httpx, "get")
    def test_optional_providers_use_header_and_drop_unsafe_links(self, get):
        row = {
            "title": "Pineapple supply grows",
            "publishedAt": article()["pubDate"],
            "source": {"name": "Farm News"},
            "url": "https://example.org/story",
        }
        get.return_value.json.return_value = {
            "articles": [row, {**row, "url": "javascript:alert(1)"}, None]
        }
        for provider in ("gnews", "newsapi"):
            with patch.dict(os.environ, {provider.upper() + "_KEY": "test-token"}):
                result = sources.fetch_api_news(provider)
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0]["topic"], "Supply")
            self.assertEqual(get.call_args.kwargs["headers"]["X-Api-Key"], "test-token")
            self.assertNotIn("test-token", str(get.call_args.kwargs["params"]))


class Benchmarks(TestCase):
    @patch.object(benchmarks.httpx, "Client")
    def test_psa_resolves_labels_and_decodes_keys_in_response_order(self, client):
        variables = {
            "Geolocation": {"00": "PHILIPPINES", "10": "....Bukidnon"},
            "Commodity": {
                "a": "Grapes",
                "b": "Pineapple native",
                "c": "Pineapple per piece",
            },
            "Year": {"7": "2025"},
            "Period": {"x": "May", "y": "March", "z": "Annual"},
        }
        http = client.return_value.__enter__.return_value
        http.get.return_value.json.return_value = {
            "variables": [
                {
                    "code": key,
                    "values": list(labels),
                    "valueTexts": list(labels.values()),
                }
                for key, labels in variables.items()
            ]
        }
        http.post.return_value.json.return_value = {
            "columns": [{"code": key, "type": "d"} for key in reversed(variables)],
            "data": [
                {"key": [month, "7", crop, geo], "values": [value]}
                for month, crop, geo, value in [
                    ("x", "b", "00", "23.40"),
                    ("y", "b", "00", "21"),
                    ("x", "b", "10", ".."),
                    ("y", "b", "10", "NaN"),
                    ("x", "a", "10", "75"),
                    ("z", "b", "10", "28"),
                ]
            ],
        }
        result = benchmarks.fetch_psa()
        query = http.post.call_args.kwargs["json"]["query"]
        self.assertEqual(query[1]["selection"]["values"], ["b"])
        self.assertEqual(query[3]["selection"]["values"], ["x", "y"])
        self.assertEqual(
            result["series"],
            [
                {
                    "region": "Philippines",
                    "variety": "Native",
                    "points": [
                        {"date": "2025-03-01", "price": 21},
                        {"date": "2025-05-01", "price": 23.4},
                    ],
                }
            ],
        )

    def test_licensed_contract_rejects_wrong_units_and_filters_invalid_points(self):
        valid = {"date": "2025-02-01", "price": 1.75}
        data = {
            "commodity": "Pineapple",
            "unit": "kg",
            "currency": "USD",
            "series": [
                {
                    "region": "Export",
                    "points": [
                        valid,
                        {**valid, "price": True},
                        {**valid, "currency": "EUR"},
                        {**valid, "unit": "lb"},
                        {**valid, "date": "2999-01-01"},
                    ],
                }
            ],
        }
        for name in benchmarks.LICENSED:
            self.assertEqual(
                benchmarks._parse_licensed(name, data)["series"][0]["points"], [valid]
            )
            for invalid in (
                {"commodity": "Banana"},
                {"currency": "euro"},
                {"unit": "box"},
            ):
                with self.assertRaises(ValueError):
                    benchmarks._parse_licensed(name, {**data, **invalid})


class Pipeline(TestCase):
    def setUp(self):
        self.cache = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(api, "CACHE", self.cache))
        self.enterContext(
            patch.dict(
                os.environ,
                GNEWS_KEY="",
                NEWSAPI_KEY="",
                PINETWIN_GOOGLE_NEWS="1",
                TRIDGE_API_KEY="",
                EXPANA_API_KEY="",
            )
        )
        app = FastAPI()
        app.include_router(api.router)
        self.client = self.enterContext(TestClient(app))

    @patch.object(api, "fetch_api_news")
    @patch.object(api, "fetch_news")
    def test_independent_cache_cadences_and_rss_opt_out(self, rss, keyed):
        rss.return_value = [article()]
        keyed.return_value = [
            article("Pineapple export boom", 1, "https://example.org/b")
        ]
        path = "/api/pineapple-news"
        with patch.dict(os.environ, GNEWS_KEY="secret"):
            initial = self.client.get(path)
            self.assertEqual(len(initial.json()), 2)
            self.assertIn(int(initial.headers["X-Refresh-After"]), range(295, 301))
            with patch.dict(os.environ, PINETWIN_GOOGLE_NEWS="0"):
                selected = self.client.get(path)
                self.assertEqual(len(selected.json()), 1)
                self.assertIn(int(selected.headers["X-Refresh-After"]), range(895, 901))
            rss.assert_called_once()
            keyed.assert_called_once()
            self.assertNotIn("secret", self.client.get("/api/market/sources").text)

    @patch.object(api, "fetch_benchmark")
    def test_paid_disabled_even_if_cache_exists_and_price_windows_are_independent(
        self, fetch
    ):
        fetch.return_value = {
            "series": [
                {
                    "region": "PH",
                    "variety": None,
                    "points": [
                        {"date": "2024-11-01", "price": 1},
                        {"date": "2025-01-01", "price": 2},
                    ],
                }
            ]
        }
        path = "/api/market/history/"
        self.assertEqual(self.client.get(path + "other").status_code, 404)
        self.assertEqual(self.client.get(path + "psa?days=-1").status_code, 422)
        self.assertEqual(
            len(self.client.get(path + "psa?days=7").json()["series"][0]["points"]), 1
        )
        self.assertEqual(
            len(self.client.get(path + "psa").json()["series"][0]["points"]), 2
        )
        with patch.dict(
            os.environ,
            TRIDGE_PINEAPPLE_URL="https://example.org/export",
            TRIDGE_API_KEY="secret",
        ):
            self.assertEqual(self.client.get(path + "tridge").status_code, 200)
            self.assertNotIn("example.org", self.client.get("/api/market/sources").text)
        self.assertEqual(self.client.get(path + "tridge").status_code, 503)
        self.assertEqual(fetch.call_count, 2)

    @patch.object(api, "bundled_history", return_value=[])
    @patch.object(api, "fetch_history")
    @patch.object(api, "fetch_prices")
    def test_cold_history_triggers_latest_then_backfill_and_revisions(
        self, price, archive, _seed
    ):
        quote = {"region": "NCR", "variety": None, "price": 80}
        price.return_value = {"lastUpdated": "2025-11-15", "prices": [quote]}
        archive.return_value = [{"lastUpdated": "2025-11-14", "prices": [quote]}]
        path = "/api/pineapple-history"
        first = self.client.get(path)
        self.assertEqual(first.headers["X-History-Loading"], "true")
        self.assertEqual(first.headers["X-Data-Stale"], "false")
        self.assertIn("2025-11-15", archive.call_args.args[0])
        api._record_history(
            {"lastUpdated": "2025-11-14", "prices": [{**quote, "price": 75}]}
        )
        ready = self.client.get(path)
        self.assertEqual(ready.headers["X-History-Loading"], "false")
        self.assertEqual(
            [p["price"] for p in ready.json()["series"][0]["points"]], [75, 80]
        )
        self.assertEqual(
            self.client.get("/api/pineapple-price").json()["prices"][0]["previous"][
                "price"
            ],
            75,
        )
        price.assert_called_once()
        archive.assert_called_once()
