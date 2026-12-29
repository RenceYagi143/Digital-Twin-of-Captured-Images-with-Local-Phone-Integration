from unittest import TestCase
from unittest.mock import Mock, patch

from backend import market_da, market_sources


def link(name):
    return f'<a href="/wp-content/uploads/2025/12/{name}.pdf">Report</a>'


def index(*days):
    return "".join(link(f"Daily-Price-Index-December-{day}-2025") for day in days)


class DailyReports(TestCase):
    def test_prefers_revisions_and_restricts_hosts_and_dates(self):
        revised = "Revised-Daily-Price-Index-December-17-2025"
        html = (
            index(3, 17, 28)
            + link(revised)
            + index(17)
            + link("Daily-Price-Index-December-30-2025-1")
            + link("Weekly-Price-Index-December-31-2025")
            + link("Daily-Price-Index-February-30-2025")
            + link("Daily-Price-Index-December-31-2999")
            + index(31).replace("/wp-content", "https://www.da.gov.ph.fake/wp-content")
            + index(31).replace("/wp-content", "https://[broken/wp-content")
        )
        links = market_sources.report_links(html)
        self.assertEqual(
            sorted(links), ["2025-12-03", "2025-12-17", "2025-12-28", "2025-12-30"]
        )
        self.assertTrue(links["2025-12-17"].endswith(revised + ".pdf"))

    @patch.object(market_sources, "PdfReader")
    @patch.object(market_sources, "download")
    def test_latest_price_links_to_pdf_and_rejects_mismatched_date(self, get, reader):
        page = Mock()
        page.extract_text.return_value = (
            "Daily Price Index\nNCR\nDecember 22, 2025\n"
            "Prevailing Retail Price\nPineapple Ripe 143.14 /kg"
        )
        reader.return_value.pages = [page]
        get.side_effect = [
            index(21, 22).encode(),
            b"%PDF-",
            index(23).encode(),
            b"%PDF-",
        ]
        latest = market_sources.fetch_prices()
        self.assertEqual(latest["lastUpdated"], "2025-12-22")
        self.assertEqual(
            latest["sourceUrl"], market_sources.report_links(index(22))["2025-12-22"]
        )
        with self.assertRaisesRegex(ValueError, "differs from index"):
            market_sources.fetch_prices()

    def test_archive_rows_have_unique_dates_and_matching_daily_pdf_links(self):
        rows = market_da.bundled_history()
        self.assertGreaterEqual(len(rows), 14)
        seen = set()
        for row in rows:
            key = row["date"], row["region"], row["variety"]
            self.assertNotIn(key, seen)
            seen.add(key)
            self.assertGreater(row["price"], 0)
            url = row["sourceUrl"]
            self.assertEqual(
                market_sources.report_links(f'<a href="{url}">'), {row["date"]: url}
            )


class Backfill(TestCase):
    def setUp(self):
        self.get = self.enterContext(patch.object(market_da, "download"))
        self.fetch = self.enterContext(patch.object(market_da, "fetch_report"))
        self.enterContext(patch.object(market_da.log, "warning"))

    def test_skips_known_out_of_range_and_unusable_reports(self):
        self.get.return_value = (
            index(17, 20, 19, 18) + link("Daily-Price-Index-September-1-2025")
        ).encode()
        self.fetch.side_effect = [
            {"lastUpdated": "2025-12-20"},
            ValueError("Missing pineapple"),
            {"lastUpdated": "2025-12-17"},
        ]
        retries = []
        history = market_da.fetch_history({"2025-12-19": None}, retries)
        self.assertEqual(next(history), {"lastUpdated": "2025-12-20"})
        self.fetch.assert_called_once()
        self.assertEqual(list(history), [{"lastUpdated": "2025-12-17"}])
        self.assertEqual(retries, ["2025-12-18"])
        self.assertEqual(
            [call.args[1] for call in self.fetch.call_args_list],
            ["2025-12-20", "2025-12-18", "2025-12-17"],
        )

    def test_bounds_pdf_requests_and_download_window(self):
        self.get.return_value = index(*range(1, 30)).encode()
        self.assertEqual(len(list(market_da.fetch_history({}, []))), 12)
        with patch.object(market_da, "time") as clock:
            clock.monotonic.side_effect = [0, 1, 26]
            self.assertEqual(len(list(market_da.fetch_history({}, []))), 1)

    def test_revision_is_reloaded_and_failed_dates_wait_behind_untried_ones(self):
        self.get.return_value = (
            index(16, 17, 18) + link("Revised-Daily-Price-Index-December-17-2025")
        ).encode()
        retries = ["2025-12-18"]
        list(market_da.fetch_history({"2025-12-17": "old.pdf"}, retries))
        self.assertEqual(
            [c.args[1] for c in self.fetch.call_args_list],
            ["2025-12-17", "2025-12-16", "2025-12-18"],
        )
        self.assertEqual(retries, [])
