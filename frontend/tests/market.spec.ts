import { expect, test } from "@playwright/test";

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
}

const report = {
  commodity: "Pineapple",
  currency: "PHP",
  unit: "kg",
  lastUpdated: "2025-12-22",
  prices: [
    {
      region: "NCR",
      variety: "Hawaiian",
      price: 70.5,
      previous: { price: 69, date: "2025-12-21" },
    },
    { region: "Region XII", variety: "Formosa", price: 55 },
  ],
};
const stories = Array.from({ length: 6 }, (_, n) => ({
  title: "Pineapple crop <report> " + n,
  source: "Agriculture & trade",
  pubDate: "2025-12-22T17:00:00Z",
  link: "https://example.org/news/" + n,
  topic: "Exports",
}));

const history = {
  commodity: "Pineapple",
  currency: "PHP",
  unit: "kg",
  source: "Department of Agriculture daily price index",
  series: [
    {
      region: "NCR",
      variety: "Hawaiian",
      points: [
        { date: "2025-09-01", price: 63 },
        { date: "2025-11-30", price: 67 },
        { date: "2025-12-15", price: 66 },
        { date: "2025-12-16", price: 68 },
        { date: "2025-12-21", price: 69 },
        { date: "2025-12-22", price: 70.5 },
      ],
    },
    {
      region: "Region XII",
      variety: "Formosa",
      points: [
        { date: "2025-12-16", price: 60 },
        { date: "2025-12-22", price: 55 },
      ],
    },
  ],
};
const providers = [
  {
    id: "da",
    label: "DA Bantay Presyo",
    role: "Retail prices",
    configured: true,
    free: true,
    access: "PDF",
    cadence: "Daily",
  },
  {
    id: "psa",
    label: "PSA OpenSTAT",
    role: "Farm-gate prices",
    configured: true,
    free: true,
    access: "PX-Web",
    cadence: "Monthly observations, released quarterly",
  },
  {
    id: "tridge",
    label: "Tridge",
    role: "Global benchmarks",
    configured: true,
    free: false,
    access: "REST API",
    cadence: "Weekly",
  },
  {
    id: "expana",
    label: "Expana",
    role: "Global benchmarks",
    configured: false,
    free: false,
    access: "REST API",
    cadence: "Monthly",
  },
];

test.beforeEach(async ({ page }) => {
  // Keep all requests local to the fixture. A test can override one feed independently.
  const responses: Record<string, unknown> = {
    "/api/fields": [],
    "/api/pineapple-price": report,
    "/api/pineapple-news": stories,
    "/api/pineapple-history": history,
    "/api/market/sources": { providers },
  };
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return path in responses
      ? route.fulfill({
          json: responses[path],
          headers: { "X-Refresh-After": "3600" },
        })
      : route.abort();
  });
});

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

test("retail and news work without a field, with safe links and independent loading", async ({ page }) => {
  const { promise, release } = deferred();
  await page.route("**/api/pineapple-price", async (route) => {
    await promise;
    await route.fulfill({ json: report, headers: { "X-Data-Stale": "true" } });
  });
  await page.route("**/api/pineapple-news", (route) =>
    route.fulfill({
      json: [...stories.slice(0, 5), { ...stories[5], link: "javascript:alert(1)" }],
    }),
  );
  await page.goto("/#market");
  await expect(page.locator("#marketModel")).toBeHidden();
  await expect(page.locator("#marketPrompt")).toBeVisible();
  await expect(page.locator("#retailPrice .placeholders")).toBeVisible();
  const links = page.locator("#marketNews a");
  await expect(links).toHaveCount(5);
  await expect(links.first()).toHaveAttribute("target", "_blank");
  await expect(links.first()).toHaveAttribute("rel", "noopener noreferrer");
  await expect(links.first()).toContainText(stories[0].title);
  await expect(links.first()).toContainText(stories[0].source);
  await expect(links.first()).toContainText(stories[0].topic);
  await expect(links.first().locator("report")).toHaveCount(0);
  await expect(links.first()).toContainText("23");
  release();
  const price = page.locator("#retailPrice");
  for (const text of ["NCR, Hawaiian", "₱70.50/kg", "Up ₱1.50", "Formosa", "Last updated", "saved data"])
    await expect(price).toContainText(text);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("unavailable prices and empty headlines show inline fallbacks", async ({ page }) => {
  await page.route("**/api/pineapple-price", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/pineapple-history?*", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/pineapple-news", (route) => route.fulfill({ json: [] }));
  await page.goto("/#market");
  await expect(page.locator("#retailPrice")).toContainText("temporarily unavailable");
  await expect(page.locator("#marketNews")).toContainText("temporarily unavailable");
  await expect(page.locator("#deskChart")).toContainText(/unavailable|couldn.t load/i);
  await expect(page.locator(".placeholders")).toHaveCount(0);
});

test("price lines use elapsed calendar days, range boundaries and keyboard readouts", async ({ page }) => {
  await page.goto("/#market");
  const chart = page.locator("#deskChart");
  const line = chart.locator("polyline.desk-line").first();
  const xs = () => line.evaluate((el: SVGPolylineElement) => Array.from(el.points, (p) => p.x));
  await expect(chart.locator(".desk-line")).toHaveCount(2);
  for (const [days, points] of [
    [0, 6],
    [90, 5],
    [30, 5],
    [7, 3],
  ]) {
    const button = page.locator(`#deskRange [data-days="${days}"]`);
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    expect(await xs()).toHaveLength(points);
  }
  // Dec 16 to 21 spans five times as long as Dec 21 to 22.
  const [first, middle, last] = await xs();
  expect((middle - first) / (last - middle)).toBeCloseTo(5, 1);
  const plot = chart.locator("svg[tabindex='0']");
  await expect(plot).toHaveAccessibleName(/pineapple|price/i);
  const tip = chart.locator(".desk-tip");
  await plot.press("Home");
  await expect(tip).toContainText("₱68.00");
  await expect(tip).toContainText("₱60.00");
  await plot.press("ArrowRight");
  await expect(tip).toContainText("₱69.00");
  await expect(tip).not.toContainText("Formosa");
  await expect(chart.locator('[aria-live="polite"]')).toContainText("₱69.00");
  await plot.press("End");
  await expect(tip).toContainText("₱70.50");
  await expect(tip).toContainText("₱55.00");
  await plot.press("Escape");
  await expect(tip).toBeHidden();
});

test("farmgate and paid benchmarks stay separate from retail, unavailable vendors stay listed", async ({
  page,
}) => {
  const series = [
    {
      region: "Philippines",
      variety: null,
      points: [
        { date: "2025-02-01", price: 18 },
        { date: "2025-03-01", price: 18.5 },
        { date: "2025-09-01", price: 21 },
        { date: "2025-10-01", price: 19.5 },
      ],
    },
  ];
  await page.route("**/api/market/history/psa?days=0", (route) =>
    route.fulfill({ json: { ...history, source: "PSA OpenSTAT", series } }),
  );
  await page.route("**/api/market/history/tridge?days=0", (route) =>
    route.fulfill({
      json: {
        ...history,
        source: "Tridge",
        currency: "USD",
        unit: "kg",
        series,
      },
    }),
  );
  await page.goto("/#market");
  const source = page.locator("#deskSource");
  const board = page.locator("#deskBoard");
  await expect(board).toContainText("Hawaiian");
  await source.selectOption("psa");
  await expect(board).toContainText("₱19.50");
  await expect(board).not.toContainText("Hawaiian");
  await expect(page.locator("#deskRange [data-days='365']")).toBeVisible();
  // The gap from April through August should not imply a continuous price.
  await expect(page.locator("#deskChart .desk-line")).toHaveCount(2);
  await page.locator("#deskRange [data-days='90']").click();
  await expect(page.locator("#deskChart .desk-line")).toHaveCount(1);
  await expect(page.locator("#deskHint")).toContainText("2 reports");
  await source.selectOption("tridge");
  await expect(board).toContainText(/USD|\$/);
  await expect(board).toContainText("kg");
  await expect(board).not.toContainText("₱");
  await source.selectOption("da");
  await expect(board).toContainText("Hawaiian");
  await expect(source.locator('option[value="expana"]')).toHaveCount(0);
  await page.locator("#deskSources summary").click();
  await expect(page.locator("#deskSources")).toContainText("Expana");
});

test("single report grows into a line and failed news refresh preserves the last headlines", async ({
  page,
}) => {
  await page.clock.install();
  let archiveRequests = 0;
  let newsRequests = 0;
  const single = {
    ...history,
    series: [{ ...history.series[0], points: history.series[0].points.slice(-1) }],
  };
  await page.route("**/api/pineapple-history?days=0", (route) => {
    if (++archiveRequests === 1)
      return route.fulfill({
        json: single,
        headers: { "X-Refresh-After": "12", "X-History-Loading": "true" },
      });
    return route.fulfill({
      json: history,
      headers: { "X-Refresh-After": "3600" },
    });
  });
  await page.route("**/api/pineapple-news", (route) => {
    if (++newsRequests === 1)
      return route.fulfill({
        json: stories,
        headers: { "X-Refresh-After": "300" },
      });
    return route.fulfill({ status: 503, headers: { "Retry-After": "90" } });
  });
  await page.goto("/#market");
  await expect(page.locator("#deskChart svg[tabindex='0'] .desk-tick")).toHaveCount(1);
  await expect(page.locator("#deskChart .desk-line")).toHaveCount(0);
  await expect(page.locator("#marketNews a")).toHaveCount(6);
  await page.clock.fastForward(20000);
  await expect(page.locator("#deskChart .desk-line")).toHaveCount(2);
  expect(newsRequests).toBe(1);
  const firstStory = page.locator("#marketNews a").first();
  await firstStory.focus();
  await page.clock.fastForward(300000);
  await expect(page.locator("#marketNews .feed-notice")).toBeVisible();
  await expect(page.locator("#marketNews a")).toHaveCount(6);
  await expect(firstStory).toBeFocused();
  await page.clock.fastForward(75000);
  expect(newsRequests).toBe(2);
  expect(archiveRequests).toBe(2);
});

test("a delayed farmgate response cannot overwrite the selected retail chart", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { promise, release } = deferred();
  const path = "**/api/market/history/psa?days=0";
  const region = "CORDILLERA ADMINISTRATIVE REGION (CAR)";
  const series = Array.from({ length: 6 }, (_, i) => ({
    ...history.series[0],
    region: i === 4 ? region : "Province " + i,
    variety: null,
  }));
  await page.route(path, async (route) => {
    await promise;
    await route.fulfill({ json: { ...history, source: "PSA OpenSTAT", series } });
  });
  await page.goto("/#market");
  const source = page.locator("#deskSource");
  const market = page.locator("#deskMarket");
  const legend = page.locator("#deskChart .desk-legend");
  await expect(legend).toContainText("Hawaiian");
  const started = page.waitForRequest(path);
  await source.selectOption("psa");
  await started;
  await source.selectOption("da");
  const finished = page.waitForResponse(path);
  release();
  await finished;
  await expect(source).toHaveValue("da");
  await expect(legend).toContainText("Hawaiian");
  await source.selectOption("psa");
  await expect(market).toBeVisible();
  await expect(legend).toContainText("Province 0");
  await expect(legend).not.toContainText(region);
  await market.selectOption({ label: region });
  await expect(legend).toContainText(region);
  await expect(legend).not.toContainText("Province 0");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test.describe("mobile chart", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 320, height: 568 },
    reducedMotion: "reduce",
  });
  test("a tap near the right edge reveals the latest prices within the viewport", async ({ page }) => {
    await page.goto("/#market");
    await page.locator('#deskRange [data-days="7"]').tap();
    const plot = page.locator("#deskChart svg[tabindex='0']");
    await expect(plot).toBeVisible();
    const width = await plot.evaluate((el) => el.getBoundingClientRect().width);
    await plot.tap({ position: { x: width - 5, y: 45 } });
    const tip = page.locator("#deskChart .desk-tip");
    await expect(tip).toBeVisible();
    await expect(tip).toContainText("₱70.50");
    const bounds = await tip.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  });
});

test("the legend filters the candle series without removing the comparison lines", async ({ page }) => {
  await page.goto("/#market");
  const chart = page.locator("#deskChart");
  const filters = chart.locator(".desk-filter");
  const lines = chart.locator(".desk-line");
  const ohlcName = chart.locator(".desk-ohlc b");
  await expect(filters).toHaveCount(2);
  await expect(filters.first()).toHaveAttribute("aria-pressed", "true");
  await expect(filters.nth(1)).toHaveAttribute("aria-pressed", "false");
  await expect(lines).toHaveCount(2);
  expect(await chart.locator(".desk-candle").count()).toBeGreaterThan(0);
  await filters.nth(1).click();
  await expect(filters.first()).toHaveAttribute("aria-pressed", "false");
  await expect(filters.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(ohlcName).toContainText("Region XII");
  expect(await chart.locator(".desk-candle").count()).toBeGreaterThan(0);
  await expect(lines).toHaveCount(2);
  await filters.first().click();
  await expect(ohlcName).toContainText("NCR");
  await expect(lines).toHaveCount(2);
});

test("the retail chart starts at All and supports local zoom and reset", async ({ page }) => {
  await page.goto("/#market");
  const chart = page.locator("#deskChart");
  const plot = chart.locator("svg[tabindex='0']");
  const candles = chart.locator(".desk-candle");
  await expect(page.locator('#deskRange [data-days="0"]')).toHaveAttribute("aria-pressed", "true");
  await expect(plot).toBeVisible();
  const initial = await candles.count();
  expect(initial).toBeGreaterThan(2);
  await chart.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect.poll(() => candles.count()).toBeLessThan(initial);
  await chart.getByRole("button", { name: "Reset zoom", exact: true }).click();
  await expect(candles).toHaveCount(initial);
  await plot.hover();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => candles.count()).toBeLessThan(initial);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
});
