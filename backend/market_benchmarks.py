"""PSA OpenSTAT PX-Web and licensed pineapple benchmark feeds."""

import json
import math
import os
import re
import time
from datetime import date, datetime
from urllib.parse import urlsplit

import httpx

from backend.market_sources import HEADERS, MANILA, MONTHS, download

PSA_API = "https://openstat.psa.gov.ph/PXWeb/api/v1/en/DB/2M/NFG/0032M4AFN07.px"
PSA_PAGE = "https://openstat.psa.gov.ph/PXWeb/pxweb/en/DB/DB__2M__NFG/0032M4AFN07.px/"
LICENSED = {
    "tridge": ("Tridge", "https://www.tridge.com/about/data-analytics/price"),
    "expana": ("Expana", "https://www.expanamarkets.com/product/data-direct/"),
}


def _credentials(provider):
    prefix = provider.upper()
    url = os.getenv(prefix + "_PINEAPPLE_URL", "").strip()
    key = os.getenv(prefix + "_API_KEY", "").strip()
    try:
        parts = urlsplit(url)
        if (
            parts.scheme == "https"
            and parts.hostname
            and parts.username is None
            and key
        ):
            return url, key
    except ValueError:
        pass
    return None


def benchmark_providers():
    return [
        {
            "id": "psa",
            "label": "PSA OpenSTAT",
            "access": "PX-Web JSON API",
            "role": "Farm-gate prices",
            "configured": True,
            "free": True,
            "url": PSA_PAGE,
            "cadence": "Monthly observations, released quarterly",
        },
        *[
            {
                "id": k,
                "label": name,
                "access": "Licensed data feed",
                "role": "Global benchmark",
                "configured": bool(_credentials(k)),
                "free": False,
                "url": url,
                "cadence": "By contract",
            }
            for k, (name, url) in LICENSED.items()
        ],
    ]


def _history(source, currency, grouped):
    series = [
        {
            "region": region,
            "variety": variety,
            "points": [
                {"date": day, "price": value} for day, value in sorted(points.items())
            ],
        }
        for (region, variety), points in grouped.items()
        if points
    ]
    if not series:
        raise ValueError("No published pineapple observations")
    return {
        "commodity": "Pineapple",
        "source": source,
        "currency": currency,
        "unit": "kg",
        "series": series,
    }


def _dimensions(metadata):
    # PX-Web codes can change when the table is republished. Match the labels,
    # excluding annual summaries and any product with a different unit.
    dims = {}
    for var in metadata["variables"]:
        code = var["code"]
        labels = {}
        for key, text in zip(var["values"], var["valueTexts"], strict=True):
            text = text.strip()
            if code == "Commodity":
                match = re.fullmatch(
                    r"Pineapple (Formosa|Hawaiian|Native)", text, re.IGNORECASE
                )
                if match:
                    labels[key] = match[1].title()
            elif code == "Period" and text.lower() in MONTHS:
                labels[key] = MONTHS.index(text.lower()) + 1
            elif code == "Geolocation" and text:
                labels[key] = (
                    "Philippines" if text == "PHILIPPINES" else text.lstrip(". ")
                )
            elif code == "Year" and re.fullmatch(r"\d{4}", text):
                labels[key] = int(text)
        if not labels:
            raise ValueError("Missing PSA pineapple dimension")
        dims[code] = labels
    if set(dims) != {"Geolocation", "Commodity", "Year", "Period"}:
        raise ValueError("Unexpected PSA table")
    return dims


def _parse_psa(payload, dims):
    keys = [c["code"] for c in payload["columns"] if c["type"] != "c"]
    if set(keys) != set(dims):
        raise ValueError("Unexpected PSA columns")
    today = datetime.now(MANILA).date()
    grouped = {}
    for row in payload["data"]:
        try:
            price = float(row["values"][0])
            if not 0 < price < math.inf:
                continue
            labels = {
                code: dims[code][key]
                for code, key in zip(keys, row["key"], strict=True)
            }
            month = date(labels["Year"], labels["Period"], 1)
            if month <= today:
                name = (labels["Geolocation"], labels["Commodity"])
                grouped.setdefault(name, {})[month.isoformat()] = price
        except (ValueError, KeyError, IndexError, TypeError):
            # '..', missing periods and suppressed prices are not zero.
            continue
    return _history("PSA OpenSTAT", "PHP", grouped)


def fetch_psa():
    with httpx.Client(headers=HEADERS, timeout=12) as client:
        metadata = client.get(PSA_API)
        metadata.raise_for_status()
        dims = _dimensions(metadata.json())
        query = [
            {"code": key, "selection": {"filter": "item", "values": list(values)}}
            for key, values in dims.items()
        ]
        result = client.post(
            PSA_API, json={"query": query, "response": {"format": "json"}}
        )
        result.raise_for_status()
        return _parse_psa(result.json(), dims)


def _parse_licensed(provider, data):
    # A contract-specific export must use one currency and a per-kg basis.
    if (
        data.get("commodity") != "Pineapple"
        or data.get("unit") != "kg"
        or not re.fullmatch("[A-Z]{3}", data.get("currency", ""))
    ):
        raise ValueError("Expected pineapple prices per kilogram with currency")
    grouped = {}
    today = datetime.now(MANILA).date()
    for item in data["series"]:
        region = item["region"].strip()
        variety = item.get("variety")
        if (
            not region
            or not isinstance(variety, (str, type(None)))
            or item.get("currency", data["currency"]) != data["currency"]
            or item.get("unit", "kg") != "kg"
        ):
            raise ValueError("Inconsistent market series")
        for point in item["points"]:
            stamp = date.fromisoformat(point["date"])
            amount = point["price"]
            if (
                stamp <= today
                and type(amount) in (int, float)
                and 0 < amount < math.inf
                and point.get("unit", "kg") == "kg"
                and point.get("currency", data["currency"]) == data["currency"]
            ):
                grouped.setdefault((region, variety), {})[stamp.isoformat()] = amount
    return _history(LICENSED[provider][0], data["currency"], grouped)


def fetch_benchmark(provider):
    if provider == "psa":
        return fetch_psa()
    url, token = _credentials(provider) or (None, None)
    if not url:
        raise ValueError("No licensed export configured")
    with httpx.Client(
        headers={**HEADERS, "Authorization": f"Bearer {token}"}
    ) as client:
        raw = download(client, url, 6_000_000, time.monotonic() + 12)
    return _parse_licensed(provider, json.loads(raw))
