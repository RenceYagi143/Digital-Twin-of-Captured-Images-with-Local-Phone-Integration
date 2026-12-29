# PineTwin

PineTwin uses FastAPI, a strict TypeScript frontend built with Vite, Leaflet for field selection and Three.js for terrain and plant inspection.

## Run locally

Use Python 3.12 and Node.js 22.12 or newer. From the repository root in PowerShell, run

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r backend/requirements-web.txt
npm.cmd ci
npm.cmd run build
.venv\Scripts\python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open [PineTwin](http://127.0.0.1:8000/). FastAPI serves the compiled files in `frontend/dist`, the API under `/api` and field data under `/storage`. Rebuild after changing frontend source. Optional geometry and satellite dependencies are in `backend/requirements.txt`.

For hot reload, keep FastAPI running and run `npm.cmd run dev` in another terminal. Open the address Vite prints. Vite proxies the API and storage to port 8000. Set `PINETWIN_API` to an alternative backend URL if needed.

## Working with fields

- Select a saved field from any workspace page. The browser remembers the active field and model settings in `pt_cur` and `pt_cfg` for the current origin.
- In Fields, search for a place, enter latitude and longitude separated by a comma, or select a point on the map. Keyboard users can pan and press Enter to pin the centre. Choose the radius in metres and generate a twin.
- Real-Time Twin and AI Phenology share one 3D viewer. WebGL is required for terrain and PNG snapshots. Dashboard, plant maps and reports can still use the saved plant positions when 3D is unavailable.
- External services supply map tiles, place search, elevation, imagery, weather, OSM features and satellite health. New terrain requires network access. If a clear satellite scene is unavailable, health is simulated. If weather history fails, the growth calculation uses the original 26 °C fallback. Check the Dashboard source panel before interpreting projections.
- Use the Crop Health Map to inspect a plant, pan, zoom and export CSV or GeoJSON. On a keyboard, use arrows, plus or minus, Home to fit, and Enter to select a plant near the centre.
- Market & ROI uses editable assumptions in Philippine pesos. Resetting the market inputs preserves the growth model settings.

## Pineapple prices and news

1. Follow **Run locally** above, updating the virtual environment there for an existing checkout. The feeds use `httpx`, `pypdf`, `defusedxml` and `filelock`. There are no extra npm packages or scheduled jobs, and API keys are optional (see below).
2. Allow outbound HTTPS to `www.da.gov.ph` and `news.google.com`. Give the server write access to `.market-cache` in the repository root, or set `PINETWIN_MARKET_CACHE` to a private persistent directory before starting FastAPI. Workers should share one directory with file locking and atomic rename support. Independent replicas with separate disks each refresh separately.
3. Rebuild the frontend and restart FastAPI as described in **Run locally**, then visit [Market & ROI](http://127.0.0.1:8000/#market). You can read the price and headlines without a field. Only the calculator uses your selected field and farm-gate assumptions.
4. To check responses directly, open [pineapple-price](http://127.0.0.1:8000/api/pineapple-price), [pineapple-news](http://127.0.0.1:8000/api/pineapple-news), [pineapple-history](http://127.0.0.1:8000/api/pineapple-history) and [market sources](http://127.0.0.1:8000/api/market/sources). To warm the cache after installation, request the first two URLs once.

The price endpoint discovers the latest Daily Price Index PDF on the [DA price monitoring page](https://www.da.gov.ph/price-monitoring/). It returns `commodity`, `currency`, `unit`, `lastUpdated` and `prices`. The ISO date is the DA report date in the Philippines. Each entry has a region, a numeric retail price per kilogram and a variety, which is null when unspecified. Coverage follows the report, typically NCR. PineTwin does not estimate missing regions or convert per-piece prices. When an earlier report for the same region and variety is available, `previous` contains its price and date.

The news endpoint returns up to six distinct [Google News RSS](https://news.google.com/rss/search?q=pineapple+Philippines+%28agriculture+OR+farming+OR+prices+OR+exports%29+when%3A30d&hl=en-PH&gl=PH&ceid=PH:en) results from a 30-day search in descending publication order. Each item has a title, HTTPS link, source and UTC ISO `pubDate`. The UI displays dates in Manila time. The feed's copyright notice limits use to personal, non-commercial feed reading. For public or commercial deployment, secure permission or use a licensed provider in `backend/market_sources.py`.

The history endpoint powers the price line on Market & ROI. Every successful DA refresh appends its prints to `price-history.jsonl` in the market cache, one row per report date, region and variety, and the current report is always merged in. The response groups them into one series per region and variety with `date` and `price` points, including the bundled DA archive and newly fetched reports. Pass `days=7`, `days=30`, `days=90` (the default) or `days=0` for all history. `/api/market/sources` lists which sources the running server is configured to read.

Optional news keys widen coverage without changing the default: set `GNEWS_KEY` or `NEWSAPI_KEY` before starting FastAPI and the news endpoint merges those articles with the Google News RSS results. For a monthly farm-gate benchmark, [PSA OpenSTAT](https://openstat.psa.gov.ph) is free and exposes a PX-Web JSON API: find the pineapple farm-gate table in its database tree, then `GET` the table URL for metadata and `POST` `{"query": [{"code": "<variable>", "selection": {"filter": "item", "values": ["*"]}}], "response": {"format": "json"}}` for data. [Tridge](https://www.tridge.com) and Expana sell enterprise price APIs on request. The DA retail index itself has no public REST API, which is why PineTwin parses its daily PDF.

FastAPI refreshes each source independently on request: DA retail prices hourly, RSS news every five minutes, keyed news every 15 minutes, PSA daily, and licensed benchmarks and DA archive backfill every six hours. A price refresh reads the index and its linked PDF. A failed refresh keeps the previous payload and dates, with `X-Data-Stale: true`. If no saved data is available, a failed refresh returns HTTP 503 with `Retry-After`. See the server log for upstream errors. The two feeds load independently.

## Checks

Run `.venv\Scripts\python -m unittest discover -s backend/tests -v` from the repository root to check parsing and cache behavior without contacting upstream sites.

With FastAPI serving the built frontend, run

```powershell
Set-Location frontend
npm.cmd run check
npx.cmd playwright install chromium
npm.cmd test
```

Tests use the two original field folders, including real plant data and GLBs. They intercept provider calls and storage mutations. The fixture report checks health, yield, profit and ROI against the original model. To check touch navigation and layout in WebKit, install it with `npx.cmd playwright install webkit` and run `npx.cmd playwright test --browser=webkit -g "touch shortcuts|all seven routes"`.

The [design notes](DESIGN.md) describe the interface and color checks.
