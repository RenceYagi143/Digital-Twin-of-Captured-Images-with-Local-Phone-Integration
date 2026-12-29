import { $, $$, escapeHtml } from "./dom";
import { rollAll } from "./countUp";
import { dateLabel, seriesName, renderChart, resetChartZoom, type Point, type Series } from "./marketChart";
import { marketFeed, currencyFormat, validDate, validAmount, validPoint, cleanHistory, type History } from "./marketFeed";
import "./marketDesk.css";

type Quote = { region: string; variety: string | null; price: number; previous?: Point };
type PriceReport = { prices: Quote[]; lastUpdated: string };
type Provider = {
  id: string;
  label: string;
  role: string;
  access: string;
  configured: boolean;
  cadence?: string;
  url?: string;
  free?: boolean | "tier";
};
type Snapshot = { data?: History; stale: boolean; loading: boolean };

const sources = new Map<string, Provider>([
  [
    "da",
    {
      id: "da",
      label: "DA Bantay Presyo",
      role: "Retail",
      access: "Daily price index PDF",
      configured: true,
      url: "https://www.da.gov.ph/price-monitoring/",
      cadence: "Daily",
    },
  ],
]);
const priceLabels = new Map([
  ["da", "Retail · DA"],
  ["psa", "Farm-gate · PSA"],
  ["tridge", "Global · Tridge"],
  ["expana", "Global · Expana"],
]);
const dailyRanges = [
  ["1W", 7],
  ["1M", 30],
  ["3M", 90],
  ["All", 0],
] as const;
const monthlyRanges = [
  ["3M", 90],
  ["6M", 180],
  ["1Y", 365],
  ["All", 0],
] as const;
const source = $("deskSource") as HTMLSelectElement;
const market = $("deskMarket") as HTMLSelectElement;
const snapshots = new Map<string, Snapshot>();
const historyFeeds = new Map<string, ReturnType<typeof marketFeed>>();
const peso = currencyFormat("PHP");
let retail: PriceReport | undefined;
let retailStale = false;
let range = 0;
let lastWidth = 0;
let monthly = false;

function providerLink(provider: Provider) {
  const name = escapeHtml(provider.label);
  return provider.url && /^https:\/\//i.test(provider.url)
    ? `<a href="${escapeHtml(provider.url)}" target="_blank" rel="noopener noreferrer">${name}</a>`
    : name;
}

function showSource() {
  const provider = sources.get(source.value)!;
  const link = providerLink(provider);
  const cadence = provider.cadence;
  $("deskLive").innerHTML = cadence ? `${link} · ${escapeHtml(cadence)}` : link;
  $("retailPrice").hidden = source.value !== "da";
  $("benchmarkPrice").hidden = source.value === "da";
}

const providers = marketFeed(
  "/api/market/sources",
  (data) => {
    const { providers } = data as { providers: Provider[] };
    for (const provider of providers)
      sources.set(provider.id, { ...sources.get(provider.id), ...provider });
    const selected = source.value;
    source.replaceChildren();
    for (const [id, label] of priceLabels) {
      if (sources.get(id)?.configured) source.add(new Option(label, id));
    }
    source.value = [...source.options].some((o) => o.value === selected) ? selected : "da";
    if (providers.length) {
      $("deskProviders").innerHTML = providers
        .map((p) => {
          const details = [
            p.role,
            p.access,
            p.cadence,
            p.free === false ? "Paid" : p.free === "tier" ? "Free tier" : "Free",
            p.configured ? "Configured" : "Not configured",
          ];
          return `<li>${providerLink(p)}<span>${details
            .filter((d) => d != null)
            .map(escapeHtml)
            .join(" · ")}</span></li>`;
        })
        .join("");
    }
    $("deskSources").hidden = false;
    if (selected !== source.value) switchSource();
    else showSource();
  },
  () => {},
); // The DA endpoints remain available if provider metadata fails.

const price = marketFeed(
  "/api/pineapple-price",
  (data, headers) => {
    const report = data as PriceReport;
    if (
      !validDate(report.lastUpdated) ||
      !report.prices.length ||
      report.prices.some((q) => !q || typeof q.region !== "string" || !q.region || !validAmount(q.price) || (q.variety !== null && typeof q.variety !== "string"))
    )
      throw new Error("Missing retail price");
    retail = {
      ...report,
      prices: report.prices.map((q) => ({
        ...q,
        previous: q.previous && validPoint(q.previous) && q.previous.date < report.lastUpdated ? q.previous : undefined,
      })),
    };
    retailStale = headers.get("X-Data-Stale") === "true";
    // Without an archive, the latest report still deserves a plot.
    if (source.value === "da" && !snapshots.get("da")?.data?.series.length) renderDesk();
    else renderRetail();
  },
  () => {
    retailStale = true;
    renderRetail();
  },
);

function loadHistory() {
  const id = source.value;
  if (!historyFeeds.has(id)) {
    const path = id === "da" ? "/api/pineapple-history?days=0" : `/api/market/history/${id}?days=0`;
    const receive = (snapshot: Snapshot) => {
      snapshots.set(id, snapshot);
      if (source.value === id) renderDesk();
    };
    historyFeeds.set(
      id,
      marketFeed(
        path,
        (data, headers) => {
          receive({
            data: cleanHistory(data),
            stale: headers.get("X-Data-Stale") === "true",
            loading: headers.get("X-History-Loading") === "true",
          });
        },
        () => receive({ data: snapshots.get(id)?.data, stale: true, loading: false }),
      ),
    );
  }
  void historyFeeds.get(id)!();
}

function time(iso: string, monthly = false) {
  return `<time datetime="${escapeHtml(iso)}">${dateLabel(iso, monthly)}</time>`;
}

function change(price: number, previous: Point | undefined, money: Intl.NumberFormat, monthly: boolean) {
  if (!previous || !validPoint(previous)) return "";
  const delta = Number((price - previous.price).toFixed(4));
  const direction = delta > 0 ? "Up" : "Down";
  const text =
    delta === 0
      ? "Unchanged"
      : `${direction} ${money.format(Math.abs(delta))} (${Math.abs((delta / previous.price) * 100).toFixed(1)}%)`;
  return `<small><span class="${delta > 0 ? "desk-up" : delta < 0 ? "desk-down" : "desk-flat"}">${text}</span> since ${time(previous.date, monthly)}</small>`;
}

function quote(label: string, price: number, money: Intl.NumberFormat, unit: string, trend: string) {
  return `<div class="quote"><span>${escapeHtml(label)}</span><strong><span class="amt" data-roll="quote-${escapeHtml(label)}">${money.format(price)}</span><span>/${escapeHtml(unit)}</span></strong>${trend}</div>`;
}

function renderRetail() {
  const target = $("retailPrice");
  if (!retail) {
    target.innerHTML = retailStale
      ? '<p class="mute">Retail prices are temporarily unavailable. We’ll try again automatically.</p>'
      : '<div class="placeholders" aria-hidden="true"><span></span></div>';
    return;
  }
  const daily = snapshots.get("da")?.data?.series;
  const rows = retail.prices.map((q) => {
    const match = daily?.find((s) => s.region === q.region && s.variety === q.variety);
    const prior = match?.points.filter((p) => p.date < retail!.lastUpdated).at(-1);
    const previous = prior && (!q.previous || prior.date > q.previous.date) ? prior : q.previous;
    return quote(
      q.variety ? seriesName(q) : q.region + " average",
      q.price,
      peso,
      "kg",
      change(q.price, previous, peso, false),
    );
  });
  target.innerHTML =
    `<div class="quotes">${rows.join("")}</div><p class="report-date">Last updated ${time(retail.lastUpdated)}</p>` +
    (retailStale ? '<p class="feed-notice">Update failed. Showing saved data.</p>' : "");
  rollAll(target);
}

function renderRanges() {
  const ranges = monthly ? monthlyRanges : dailyRanges;
  $("deskRange").innerHTML = ranges
    .map(
      ([label, days]) =>
        `<button type="button" data-days="${days}" aria-pressed="${days === range}">${label}</button>`,
    )
    .join("");
  const buttons = $$<HTMLButtonElement>("#deskRange button");
  for (const button of buttons)
    button.onclick = () => {
      range = Number(button.dataset.days);
      resetChartZoom();
      for (const b of buttons) b.setAttribute("aria-pressed", String(b === button));
      renderPlot();
    };
}

function selectedSeries(data: History) {
  return market.value ? data.series.filter((s) => s.region === market.value) : data.series;
}

function renderBoard(series: Series[], data: History, money: Intl.NumberFormat) {
  const rows = series.map((s) => {
    const last = s.points.at(-1)!;
    const previous = s.points.at(-2);
    const delta = change(last.price, previous, money, monthly);
    return `<tr><td>${escapeHtml(seriesName(s))}<small>${time(last.date, monthly)}</small></td><td class="n">${money.format(last.price)}</td><td class="n">${delta || "<small>No previous report</small>"}</td></tr>`;
  });
  $("deskBoard").innerHTML =
    `<table><caption class="desk-sr">Latest price per market</caption><thead><tr><th>Market</th><th class="n">${escapeHtml(data.currency)}/${escapeHtml(data.unit)}</th><th class="n">Change</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function renderPlot(data = snapshots.get(source.value)?.data) {
  if (!data?.series.length && source.value === "da") data = retailHistory();
  if (!data?.series.length) return;
  const series = selectedSeries(data);
  if (!series.length) return;
  const latest = series
    .map((s) => s.points.at(-1)!.date)
    .sort()
    .at(-1)!;
  const start = new Date(latest);
  if (monthly) start.setUTCMonth(start.getUTCMonth() - (range === 365 ? 12 : range / 30) + 1);
  else start.setUTCDate(start.getUTCDate() - range + 1);
  const cutoff = range ? start.toISOString().slice(0, 10) : "";
  const visible = series
    .map((s, styleIndex) => ({ ...s, styleIndex, points: s.points.filter((p) => p.date >= cutoff) }))
    .filter((s) => s.points.length);
  const reports = new Set(visible.flatMap((s) => s.points.map((p) => p.date))).size;
  const money = currencyFormat(data.currency);
  const label = `Pineapple ${priceLabels.get(source.value)} in ${data.currency} per ${data.unit}, through ${dateLabel(latest, monthly)}`;
  $("deskHint").textContent =
    `${reports} report${reports === 1 ? "" : "s"} · ${data.currency}/${data.unit}`;
  lastWidth = $("deskChart").clientWidth;
  renderChart(visible, money, monthly, label);
}

// The retail report carries today's print and often yesterday's, so the chart
// can still show a trend while the history archive is unreachable.
function retailHistory(): History | undefined {
  if (!retail) return undefined;
  const { lastUpdated, prices } = retail;
  const series = prices.map(({ region, variety, previous, price }) => ({
    region, variety,
    points: [
      ...(previous && validPoint(previous) ? [previous] : []),
      { date: lastUpdated, price },
    ],
  }));
  return { currency: "PHP", unit: "kg", series };
}

function renderDesk() {
  const snapshot = snapshots.get(source.value);
  let data = snapshot?.data;
  const fallback = !data?.series.length && source.value === "da" ? retailHistory() : undefined;
  if (fallback) data = fallback;
  const status = $("deskStatus");
  const warnings = [];
  if (snapshot?.stale && data) warnings.push("History update failed. Showing saved data.");
  if (snapshot?.loading) warnings.push("Loading earlier reports…");
  if (fallback) warnings.push("Showing the latest report only. Earlier history is unavailable.");
  status.textContent = warnings.join(" ");
  status.hidden = !warnings.length;
  status.classList.toggle("feed-notice", !!snapshot?.stale);
  if (source.value === "da") renderRetail();
  if (!data?.series.length) {
    const message = !snapshot
      ? "Loading price history…"
      : !data
        ? "Price history is temporarily unavailable. We’ll try again automatically."
        : snapshot.loading
          ? "Waiting for price history…"
          : "No published prices are available for this source.";
    $("deskChart").innerHTML = `<p class="desk-empty">${message}</p>`;
    $("deskHint").textContent = "";
    $("deskBoard").replaceChildren();
    $("benchmarkPrice").replaceChildren();
    market.hidden = true;
    return;
  }
  const regions = [...new Set(data.series.map((s) => s.region))];
  const current = market.value;
  const options = regions.map((region) => new Option(region, region));
  if (data.series.length <= 4) options.unshift(new Option("All markets", ""));
  market.replaceChildren(...options);
  if (options.some((o) => o.value === current)) market.value = current;
  market.hidden = regions.length < 2;
  const series = selectedSeries(data);
  const money = currencyFormat(data.currency);
  if (source.value !== "da") {
    const rows = series.map((s) => {
      const last = s.points.at(-1)!;
      const trend = change(last.price, s.points.at(-2), money, monthly);
      return quote(
        market.value && s.variety ? s.variety : seriesName(s),
        last.price,
        money,
        data.unit,
        `<small>${time(last.date, monthly)}</small>${trend}`,
      );
    });
    $("benchmarkPrice").innerHTML = `<div class="quotes">${rows.join("")}</div>`;
    rollAll($("benchmarkPrice"));
  }
  renderPlot(data);
  renderBoard(series, data, money);
}

function switchSource() {
  monthly = source.value === "psa";
  range = 0;
  resetChartZoom();
  market.replaceChildren();
  showSource();
  renderRanges();
  renderDesk();
  loadHistory();
}

export function showMarketDesk() {
  void price();
  void providers();
  loadHistory();
}

source.onchange = switchSource;
market.onchange = () => { resetChartZoom(); renderDesk(); };
// Force the feeds past their cache window so "Refresh" always asks the server
// for the newest report and history it holds.
$("deskRefresh").onclick = () => {
  void price(true);
  void providers(true);
  const feed = historyFeeds.get(source.value);
  if (feed) void feed(true);
  else loadHistory();
};
showSource();
renderRanges();
renderRetail();
new ResizeObserver(() => {
  requestAnimationFrame(() => {
    const width = $("deskChart").clientWidth;
    if (width > 0 && Math.abs(width - lastWidth) > 4) renderPlot();
  });
}).observe($("deskChart"));
