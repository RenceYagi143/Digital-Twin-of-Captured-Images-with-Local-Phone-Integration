"""Read the DA Daily Price Index and Google News RSS without browser requests."""

import calendar
import logging
import os
import re
import time
from datetime import UTC, date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from io import BytesIO
from urllib.parse import quote_plus, urljoin, urlsplit

import httpx
from defusedxml import ElementTree
from pypdf import PdfReader

log = logging.getLogger(__name__)

INDEX = "https://www.da.gov.ph/price-monitoring/"
QUERY = "pineapple Philippines (agriculture OR farming OR prices OR exports) when:30d"
NEWS = f"https://news.google.com/rss/search?q={quote_plus(QUERY)}&hl=en-PH&gl=PH&ceid=PH:en"
HEADERS = {"User-Agent": "PineTwin/1.0 (agricultural price monitoring)"}
MANILA = timezone(timedelta(hours=8))
MONTHS = [m.lower() for m in calendar.month_name[1:]]
REPORT_DATE = re.compile(
    r"\b(" + "|".join(MONTHS) + r")\s+(\d{1,2}),?\s+(\d{4})\b", re.IGNORECASE
)
REGION = re.compile(
    r"^(?:National Capital Region(?:\s*\(NCR\))?|NCR|Region\s+(?:[IVX]+|\d+)(?:-[AB])?"
    r"(?:\s*(?:[-–:]|\().+)?|[A-Za-z -]+ Region(?:\s*\([A-Za-z -]+\))?)$",
    re.IGNORECASE,
)


def download(client: httpx.Client, url: str, limit: int, deadline: float) -> bytes:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Feed deadline exceeded")
    with client.stream("GET", url, timeout=min(remaining, 6)) as response:
        response.raise_for_status()
        data = bytearray()
        for block in response.iter_bytes():
            if time.monotonic() > deadline:
                raise TimeoutError("Feed deadline exceeded")
            if len(data) + len(block) > limit:
                raise ValueError("Feed exceeded size limit")
            data.extend(block)
        return bytes(data)


DA_LINK = re.compile(
    r"https://(?:www\.)?da\.gov\.ph/wp-content/uploads/\d{4}/\d{2}/"
    r"(?:Revised-)?Daily-Price-Index-([a-z]+)-(\d{1,2})-(\d{4})(?:-\d+)?\.pdf",
    re.IGNORECASE,
)


def report_links(html: str) -> dict[str, str]:
    """Map report dates to official daily PDFs, excluding weekly and holiday guides."""
    links = {}
    today = datetime.now(MANILA).date()
    for href in re.findall(
        r"""\bhref\s*=\s*["']([^"']+\.pdf)["']""", html, re.IGNORECASE
    ):
        if "daily-price-index-" not in href.lower():
            continue
        try:
            url = urljoin(INDEX, href)
        except ValueError:
            continue
        match = DA_LINK.fullmatch(url)
        if not match:
            continue
        month, day, year = match.groups()
        try:
            stamp = date(int(year), MONTHS.index(month.lower()) + 1, int(day))
        except ValueError:
            continue
        if stamp <= today and (
            stamp.isoformat() not in links or "/revised-" in url.lower()
        ):
            links[stamp.isoformat()] = url
    if not links:
        raise ValueError("Missing daily DA report link")
    return links


def parse_prices(text: str) -> dict:
    """Extract only published retail averages with a confirmed kilogram unit."""
    header = " ".join(text[:1200].split())
    stamp = REPORT_DATE.search(header)
    if (
        not stamp
        or not re.search(r"daily price index", header, re.IGNORECASE)
        or not re.search(
            r"(?:prevailing|average)\s+retail\s+price", header, re.IGNORECASE
        )
    ):
        raise ValueError("Unrecognized DA report")
    month, day, year = stamp.groups()
    as_of = date(int(year), MONTHS.index(month.lower()) + 1, int(day))
    if as_of > datetime.now(MANILA).date():
        raise ValueError("Future DA report")
    kg_default = bool(
        re.search(
            r"agri-fishery commodities except eggs?\s*:\s*pesos?\s+per\s+kilogram",
            text,
            re.IGNORECASE,
        )
    )
    region = None
    prices = []
    for raw in text.splitlines():
        line = " ".join(raw.split())
        if REGION.fullmatch(line):
            region = (
                "NCR" if line.lower().startswith(("national capital", "ncr")) else line
            )
            continue
        row = re.fullmatch(
            r"Pineapple\b(.*?)\s+(?:₱|PHP)?\s*(\d{1,4}(?:\.\d{1,2})?)"
            r"(?:\s*/\s*kg)?",
            line,
            re.IGNORECASE,
        )
        if not region or not row:
            continue
        spec, amount = row.groups()
        if not kg_default and not re.search(
            r"\b(?:kg|kilogram)\b", line, re.IGNORECASE
        ):
            continue
        if re.search(
            r"\b(?:pieces?|pcs?|cans?|juice|slices?|dried|bottles?|pack|each|g|grams?|lbs?)\b",
            spec,
            re.IGNORECASE,
        ):
            continue
        spec = re.sub(r"\b1\s*(?:kg|kilogram)\b", "", spec, flags=re.IGNORECASE)
        if re.search(r"\d", re.sub(r"\bMD-?2\b", "", spec, flags=re.IGNORECASE)):
            continue
        variety = re.sub(
            r"\b(?:ripe|variety|kg|kilogram|per|average)\b",
            "",
            spec,
            flags=re.IGNORECASE,
        )
        variety = (
            " ".join(re.sub(r"[(),:/]", " ", variety).strip(" -–").split()) or None
        )
        price = {"region": region, "variety": variety, "price": float(amount)}
        if price["price"] > 0 and price not in prices:
            prices.append(price)
    if not prices:
        raise ValueError("No pineapple retail price per kg in report")
    return {
        "commodity": "Pineapple",
        "prices": prices,
        "currency": "PHP",
        "unit": "kg",
        "lastUpdated": as_of.isoformat(),
    }


def fetch_report(client: httpx.Client, day: str, url: str, deadline: float) -> dict:
    pdf = download(client, url, 6_000_000, deadline)
    if not pdf.startswith(b"%PDF-"):
        raise ValueError("DA did not return a PDF")
    reader = PdfReader(BytesIO(pdf))
    if len(reader.pages) > 50:
        raise ValueError("Unexpected DA report length")
    report = parse_prices("\n".join(page.extract_text() for page in reader.pages))
    if report["lastUpdated"] != day:
        raise ValueError("DA report date differs from index")
    report["sourceUrl"] = url
    return report


def fetch_prices() -> dict:
    deadline = time.monotonic() + 15
    with httpx.Client(headers=HEADERS) as client:
        index = download(client, INDEX, 4_000_000, deadline)
        links = report_links(index.decode("utf-8", errors="replace"))
        latest = max(links)
        return fetch_report(client, latest, links[latest], deadline)


def _article(title: str, link: str, source: str, dt: datetime) -> dict | None:
    """Validate a feed item and normalize it to the shared article shape."""
    try:
        url = urlsplit(link)
    except (ValueError, TypeError):
        return None
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or dt.tzinfo is None
        or not title
        or not source
    ):
        return None
    return {
        "title": title,
        "link": link,
        "source": source,
        "pubDate": dt.astimezone(UTC).isoformat(),
    }


def parse_news(xml: bytes, limit: int = 6) -> list[dict]:
    items = []
    root = ElementTree.fromstring(xml, forbid_dtd=True)
    for item in root.findall("./channel/item"):
        title, link, published, source = (
            (item.findtext(field) or "").strip()
            for field in ("title", "link", "pubDate", "source")
        )
        try:
            dt = parsedate_to_datetime(published)
        except (ValueError, OverflowError, TypeError):
            continue
        article = _article(title.removesuffix(" - " + source).strip(), link, source, dt)
        if article:
            items.append(article)
    recent = {}
    for article in sorted(items, key=lambda a: a["pubDate"], reverse=True):
        recent.setdefault(article["link"], article)
        if len(recent) == limit:
            break
    if not recent:
        raise ValueError("No usable Google News articles")
    return list(recent.values())


def _clean_article(title: str, link: str, source: str, published: str) -> dict | None:
    if not all(
        isinstance(s, str) and s.strip() for s in (title, source, link, published)
    ):
        return None
    try:
        dt = datetime.fromisoformat(published)
    except (ValueError, TypeError, AttributeError):
        return None
    return _article(title.strip(), link, source.strip(), dt)


NEWS_APIS = {
    "gnews": ("GNews", "https://gnews.io/api/v4/search", {"lang": "en", "max": 10}),
    "newsapi": (
        "NewsAPI",
        "https://newsapi.org/v2/everything",
        {"language": "en", "sortBy": "publishedAt", "pageSize": 10},
    ),
}
TOPICS = {
    "Weather": r"typhoon|flood|rainfall|drought|heatwave|el ni[n\u00f1]o|weather|storm|climate",
    "Trade": r"\b(?:(?:ex|im)port(?:s|ed|ing|ers?)?|tariffs?|trade|shipments?|freight|logistics|shipping|port closure|ban)\b",
    "Supply": r"harvest|crop|grower|farm|supply|yield|plantation|output|production|pest|disease|shortage",
    "Prices": r"\b(?:prices?|pricing|costs?|expensive|cheaper|inflation)\b|\u20b1|/kg",
    "Demand": r"demand|sales|consumption|market|buyer|retail",
}


def fetch_api_news(provider):
    label, url, params = NEWS_APIS[provider]
    response = httpx.get(
        url,
        timeout=6,
        headers={"X-Api-Key": os.environ[provider.upper() + "_KEY"]},
        params={
            **params,
            "q": "pineapple AND (Philippines OR price OR exports OR harvest OR supply)",
        },
    )
    response.raise_for_status()
    articles = []
    for item in response.json()["articles"]:
        if not isinstance(item, dict) or not isinstance(item.get("source"), dict):
            continue
        article = _clean_article(
            item.get("title"),
            item.get("url"),
            item["source"].get("name", label),
            item.get("publishedAt"),
        )
        if article:
            articles.append(article)
    articles = market_news(articles)
    if not articles:
        raise ValueError("No usable news articles")
    return articles


def market_news(articles):
    """Classify the subject of a headline without inferring a price direction."""
    now = datetime.now(UTC)
    unique, seen_links = {}, set()
    for article in sorted(articles, key=lambda a: a["pubDate"], reverse=True):
        title = article["title"].casefold()
        published = datetime.fromisoformat(article["pubDate"])
        if not now - timedelta(days=30) <= published <= now + timedelta(minutes=5):
            continue
        if not re.search(r"\bpineapples?\b", title) or article["link"] in seen_links:
            continue
        topic = next(
            (t for t, pattern in TOPICS.items() if re.search(pattern, title)), None
        )
        if topic:
            seen_links.add(article["link"])
            unique.setdefault(
                re.sub(r"\W+", " ", title).strip(), {**article, "topic": topic}
            )
    return list(unique.values())[:6]


def fetch_news():
    with httpx.Client(headers=HEADERS) as client:
        articles = parse_news(
            download(client, NEWS, 2_000_000, time.monotonic() + 8), limit=100
        )
    relevant = market_news(articles)
    if not relevant:
        raise ValueError("No recent pineapple market headlines")
    return relevant


def rss_enabled():
    return os.getenv("PINETWIN_GOOGLE_NEWS", "1") != "0"


def provider_status():
    return [
        {
            "id": "da",
            "label": "DA Bantay Presyo",
            "access": "Daily price index PDF",
            "role": "Retail prices",
            "configured": True,
            "free": True,
            "url": INDEX,
            "cadence": "Daily",
        },
        {
            "id": "rss",
            "label": "Google News",
            "access": "RSS",
            "role": "Market news",
            "configured": rss_enabled(),
            "free": True,
            "url": NEWS,
            "cadence": "Every 5 minutes",
        },
        *[
            {
                "id": k,
                "label": name,
                "access": "REST API",
                "role": "Market news",
                "configured": bool(os.getenv(k.upper() + "_KEY")),
                "free": "tier",
                "url": "https://gnews.io/" if k == "gnews" else "https://newsapi.org/",
                "cadence": "Every 15 minutes",
            }
            for k, (name, _, _) in NEWS_APIS.items()
        ],
    ]
