import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const eborda = "23f78a3f";
const terence = "2ffcc144";

// Keep the real terrain, plant coordinates and field metadata. Stub providers
// and intercept writes so the suite cannot change a user's saved fields.
test.beforeEach(async ({ page }) => {
  const fields = await Promise.all(
    [eborda, terence].map(async (id) => {
      const response = await page.request.get(`/storage/fields/${id}/meta.json`);
      expect(response.ok()).toBe(true);
      return response.json();
    }),
  );
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET") return route.abort();
    if (url.pathname === "/api/fields") return route.fulfill({ json: fields });
    if (url.pathname === "/api/weather") {
      const start = Date.parse(url.searchParams.get("plant")!);
      const days = Array.from({ length: 721 }, (_, i) => ({
        date: new Date(start + 86400000 * i).toISOString().slice(0, 10),
        t: 26,
        rain: 5,
        src: i <= 200 ? "obs" : "forecast",
      }));
      return route.fulfill({ json: { days } });
    }
    if (url.pathname.startsWith("/api/ndvi/")) {
      return route.fulfill({ json: { grid: null, error: "No clear scene" } });
    }
    if (url.pathname === "/api/market/places") {
      return route.fulfill({ json: { places: [{ name: "Local market", km: 10, kind: "Public market" }] } });
    }
    return route.abort();
  });
  await page.route("https://api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        current: {
          time: "2026-11-10T09:00",
          temperature_2m: 27,
          apparent_temperature: 29,
          relative_humidity_2m: 60,
          precipitation: 2,
          wind_speed_10m: 5,
          cloud_cover: 80,
        },
        hourly: { time: ["2026-11-10T09:00"], soil_moisture_1_to_3cm: [0.32], soil_temperature_0cm: [23] },
        daily: {
          time: Array.from({ length: 7 }, (_, i) => "2026-11-" + (10 + i)),
          precipitation_sum: Array(7).fill(4),
          temperature_2m_max: Array(7).fill(28),
          uv_index_max: Array(7).fill(3),
        },
      },
    }),
  );
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>',
    }),
  );
  await page.route("https://nominatim.openstreetmap.org/**", (route) =>
    route.fulfill({
      json: [{ lat: "8.37", lon: "124.86" }],
    }),
  );
});

test.afterEach(async ({ page }) => {
  expect((await page.pageErrors()).map((error) => error.message)).toEqual([]);
});

async function download(page: Page, selector: string, filename: string) {
  const result = page.waitForEvent("download");
  await page.locator(selector).click();
  const file = await result;
  expect(file.suggestedFilename()).toBe(filename);
  return readFile(await file.path());
}

test.describe("mobile navigation", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  test("touch shortcuts, dark appearance, alerts and map search", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#dashTitle")).toContainText("Eborda");
    const hero = page.locator(".hero");
    await expect(hero.getByRole("link", { name: /Build my field twin/i })).toHaveCount(0);
    await expect(hero.getByRole("link", { name: /How it works/i })).toHaveCount(0);
    await expect(hero.locator('[data-jump="how"]')).toHaveCount(0);
    await page.locator("#how").scrollIntoViewIfNeeded();
    await expect(page.locator("#how")).toBeInViewport();
    await expect(page.locator("#how h2")).toHaveText("How it works");
    await page.locator("#menu").tap();
    await page.locator('#links [href="#market"]').tap();
    await expect(page.locator("#market")).toBeVisible();
    await expect(page.locator("#menu")).toHaveAttribute("aria-expanded", "false");
    await page.locator("[data-jump=mkOut]").tap();
    await expect(page.locator("#mkOut .mkk")).toBeInViewport();
    await page.locator(".bell").tap();
    await expect(page.locator("#alertList")).toBeInViewport();
    await page.locator("#new").tap();
    await expect(page.locator("#map")).toBeVisible();
    const size = await page.locator("#search").boundingBox();
    expect(size!.height).toBeLessThanOrEqual(48);
    await page.locator("#q").fill("8.347, 124.851");
    await page.locator("#search").tap();
    await expect(page.locator("#hint")).toContainText("8.34700, 124.85100");
    await expect(page.locator("#go")).toBeEnabled();
    await page.locator("#menu").tap();
    await page.keyboard.press("Escape");
    await expect(page.locator("#menu")).toBeFocused();
  });
});

test("dashboard keeps the original crop model, report, and active field", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto("/");
  await page.locator('#nav .links a[href="#dashboard"]').click();
  await expect(page.locator("#dashTitle")).toContainText("Eborda Pineapple Plantation");
  await expect(page.locator("#weather")).toContainText("28°");
  await expect(page.locator("#kDays")).toHaveText("245");
  await expect(page.locator("#plan")).toContainText("South-east");
  // Reference outputs from the original PineTwin model on the Eborda fixture.
  const report = (await download(page, "#csv", "pinetwin_report.csv")).toString();
  for (const row of [
    "health_source,simulated",
    "avg_health_pct,77.5",
    "class_A_pct,50.8",
    "bearing_plants,3352205",
    "est_tons,2902.4",
    "profit_php,49824661",
    "roi_pct,432.3",
  ])
    expect(report).toContain(row);
  await page.locator("#fieldSel").selectOption(terence);
  await expect(page.locator("#dashTitle")).toContainText("Terence Pineapple Plantation");
  await page.reload();
  await expect(page.locator("#dashTitle")).toContainText("Terence Pineapple Plantation");
});

test("rolling numbers replay every time a page is entered again", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto("/");
  // Static hero readings must replay too, not just the rendered dashboard stats.
  const soil = page.locator('[data-roll="hero-soil"]');
  await expect(soil).toHaveText("38%", { timeout: 10_000 });
  await page.locator('#nav .links a[href="#dashboard"]').click();
  await expect(page.locator("#dashboard")).toBeVisible();
  await page.locator('#nav .links a[href="#home"]').click();
  await expect(page.locator("#home")).toBeVisible();
  expect(await soil.textContent()).not.toBe("38%");
  await expect(soil).toHaveText("38%", { timeout: 10_000 });

  const days = page.locator("#kDays");
  await page.locator('#nav .links a[href="#dashboard"]').click();
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect(days).toHaveText("245", { timeout: 10_000 });
  await page.locator('#nav .links a[href="#health"]').click();
  await expect(page.locator("#health")).toBeVisible();
  await page.locator('#nav .links a[href="#dashboard"]').click();
  await expect(page.locator("#dashboard")).toBeVisible();
  // Re-entering the page restarts the roll from zero, so the final value
  // cannot already be on screen.
  expect(await days.textContent()).not.toBe("245");
  await expect(days).toHaveText("245", { timeout: 10_000 });
});

test("nav thumb lands on the active tab, including after rapid clicks", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto("/");
  const thumb = page.locator("#links .thumb");
  const link = (href: string) => page.locator(`#nav .links a[href="${href}"]`);
  // The thumb is padded 8px either side of the tab it marks.
  const settled = (href: string) =>
    expect
      .poll(
        async () => {
          const t = await thumb.boundingBox();
          const a = await link(href).boundingBox();
          return t && a ? Math.round(t.x - (a.x - 8)) : null;
        },
        { timeout: 15_000 },
      )
      .toBe(0);
  // Phenology and the twin attach the 3D viewer synchronously, which used to
  // stall the thumb's main-thread transition halfway across the tabs.
  for (const href of ["#dashboard", "#twin", "#phenology", "#health", "#market", "#home"]) {
    await link(href).click();
    await settled(href);
  }
  // Interrupted moves must start from where the thumb really is: clicking
  // through several tabs quickly still ends on the last one.
  await link("#dashboard").click();
  await link("#market").click();
  await link("#health").click();
  await settled("#health");
});

test("market presets, costs, buyer and edited assumptions persist and reset", async ({ page }) => {
  await page.goto("/#market");
  const price = page.locator('[data-k="price.0"]');
  await expect(price).toHaveValue("23");
  await expect(page.locator("#mkOut")).toContainText("49,824,661");
  await page.getByText("Farm-gate price", { exact: true }).click();
  await page.locator('[data-pre="0"]').click();
  await expect(page.locator('[data-pre="0"]')).toBeFocused();
  await expect(price).toHaveValue("18.8");
  await expect(page.locator("#mkOut")).not.toContainText("49,824,661");
  await page.locator('[data-pre="2"]').click();
  await expect(price).toHaveValue("40");
  await page.locator('[data-k="area"]').fill("10");
  await page.locator('[name="outlet"][value="0"]').click();
  await page.reload();
  await expect(page.locator('[name="outlet"][value="0"]')).toBeChecked();
  await expect(page.locator('[data-k="area"]')).toHaveValue("10");
  await expect(price).toHaveValue("40");
  await page.getByText("Transport", { exact: true }).click();
  await page.locator("#mkReset").click();
  await expect(page.locator("#mkReset")).toBeFocused();
  await expect(price).toHaveValue("23");
  await expect(page.locator("#mkOut")).toContainText("49,824,661");
  await page.locator('[data-k="bearing"]').fill("0");
  await expect(page.locator("#mkOut")).toContainText("No sellable yield");
  await page.locator('[data-k="bearing"]').fill("90");
});

test("satellite health map supports inspection, filters, zoom and both spatial exports", async ({ page }) => {
  await page.route("**/api/ndvi/*", (route) =>
    route.fulfill({
      json: {
        n: 2,
        date: "2026-11-10",
        grid: [
          [0.8, 0.7],
          [0.6, 0.5],
        ],
        scenes: [{ mean: 0.65 }],
      },
    }),
  );
  await page.goto("/#health");
  await expect(page.locator("#ndviInfo")).toContainText("2026-11-10");
  await expect(page.locator("#legend input")).toHaveCount(4);
  for (const layer of ["weight", "health", "ndvi", "class"]) {
    await page.locator(`input[name="lay"][value="${layer}"]`).check();
  }
  const classA = page.locator("#legend input").first();
  await classA.uncheck();
  await classA.check();
  for (const id of ["zIn", "zOut", "zFit"]) await page.locator("#" + id).click();
  await page.locator("#cvHealth").click();
  await expect(page.locator("#pmInfo")).toContainText(/Pineapple #\d+/);
  const csv = (await download(page, "#expCsv", "pineapples.csv")).toString().trim().split(/\r?\n/);
  expect(csv[0]).toBe("id,lat,lon,class,weight_kg,volume_l,health");
  expect(csv.length).toBe(49817);
  const geo = JSON.parse((await download(page, "#expGeo", "pineapples.geojson")).toString());
  expect(geo.type).toBe("FeatureCollection");
  expect(geo.features.length).toBe(49816);
  const [, lat, lon] = csv[1].split(",");
  expect(geo.features[0].geometry.coordinates).toEqual([Number(lon), Number(lat)]);
});

test("field pin, search, radius, job cancellation and deletion use the existing API", async ({ page }) => {
  let payload: unknown;
  let deleted = false;
  await page.route("**/api/twin", (route) => {
    payload = route.request().postDataJSON();
    return route.fulfill({ json: { job: "12345678" } });
  });
  await page.route("**/api/twin/12345678", (route) =>
    route.fulfill({
      json: { status: "running", progress: 0.4, message: "Building terrain" },
    }),
  );
  await page.route(`**/api/fields/${terence}`, (route) => {
    deleted = route.request().method() === "DELETE";
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/#fields");
  await expect(page.locator("#go")).toBeDisabled();
  await page.locator("#map").click();
  await expect(page.locator("#go")).toBeEnabled();
  await page.locator("#q").fill("Bukidnon");
  await page.locator("#q").press("Enter");
  await expect(page.locator("#hint")).toContainText("8.37000");
  await page.locator("#radius").selectOption("800");
  await page.locator("#fname").fill("Block A");
  await page.locator("#go").click();
  await expect(page.locator("#progMsg")).toContainText("Building terrain");
  expect(payload).toEqual({ name: "Block A", lat: 8.37, lon: expect.closeTo(124.86, 7), radius: 800 });
  await page.locator("#cancel").click();
  await expect(page.locator("#prog")).toBeHidden();
  await expect(page.locator("#go")).toBeEnabled();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator(`[data-del="${terence}"]`).click();
  await expect.poll(() => deleted).toBe(true);
});

test("empty dashboard offers field creation", async ({ page }) => {
  await page.route("**/api/fields", (route) => route.fulfill({ json: [] }));
  await page.goto("/#dashboard");
  await expect(page.locator("#dashEmpty")).toBeVisible();
  await page.locator('#dashEmpty a[href="#fields"]').click();
  await expect(page.locator("#map")).toBeVisible();
  await expect(page.locator("#go")).toBeDisabled();
});

test("provider failure labels modelled data and keeps forecasts available", async ({ page }) => {
  await page.route("**/api/weather?*", (route) =>
    route.fulfill({ status: 502, json: { detail: "Offline" } }),
  );
  await page.route("https://api.open-meteo.com/**", (route) => route.abort());
  await page.goto("/#dashboard");
  await expect(page.locator("#conf")).toContainText(/fallback 26\s?°C/i);
  await expect(page.locator("#kDays")).toHaveText("245");
  await expect(page.locator("#weather")).toContainText(/unavailable/i);
});

test("invalid satellite observations retain simulated health", async ({ page }) => {
  await page.route("**/api/ndvi/*", (route) => route.fulfill({ json: {
    n: 2, date: "2026-11-10", grid: [[0.8], [0.6, 0.5]], scenes: [],
  } }));
  await page.goto("/#health");
  await expect(page.locator("#ndviInfo")).toContainText("Invalid satellite grid");
  await expect(page.locator("#ndviInfo")).toContainText("Using simulated health");
});

test("3D cameras, layers, snapshot and shared growth timeline work together", async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto("/#twin");
  await expect(page.locator("#slotTwin #view canvas")).toBeVisible({ timeout: 30000 });
  await expect(page.locator("#snap")).toBeEnabled({ timeout: 30000 });
  await page.locator("#detail").selectOption("4");
  await page.locator("#colorMode").selectOption("health");
  for (const id of ["tPlants", "tFruit", "tObjects"]) {
    await page.locator("#" + id).uncheck();
    await page.locator("#" + id).check();
  }
  for (const view of ["top", "overview", "close"]) {
    await page.locator(`[data-view="${view}"]`).click();
  }
  const png = await download(page, "#snap", "Eborda Pineapple Plantation.png");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect(png.length).toBeGreaterThan(5000);

  await page.goto("/#phenology");
  await expect(page.locator("#slotPheno #view canvas")).toBeVisible();
  await expect(page.locator("#wxTiles")).toContainText("32%");
  await expect(page.locator("#dap")).toHaveValue("200");
  await page.locator("#dap").press("Home");
  await expect(page.locator("#dapLbl")).toContainText("Planting");
  await page.locator("#play").click();
  await expect(page.locator("#dap")).not.toHaveValue("0");
  await page.locator("#play").click();
  await page.locator("#today").click();
  await expect(page.locator("#dap")).toHaveValue("200");
  await expect(page.locator("#fc")).toContainText("245");
  await page.locator("#scen").selectOption("warm");
  await expect(page.locator("#fc")).not.toContainText("245");
  await page.locator("#cfgBtn").click();
  await expect(page.locator("#cfgDlg")).toBeVisible();
  const target = page.locator('#cfg [data-c="target"]');
  await expect(target).toHaveValue("1.1");
  await target.fill("1.2");
  await target.blur();
  await page.locator("#cfgClose").click();
  await expect(page.locator("#cfgDlg")).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pt_cfg")!).target)).toBe(1.2);
});

test("all seven routes adapt to narrow, landscape, tablet and desktop widths", async ({ page }) => {
  test.setTimeout(180000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator("#dashTitle")).toContainText("Eborda");
  const sizes = [
    [320, 568],
    [390, 844],
    [768, 1024],
    [844, 390],
    [1024, 768],
    [1440, 900],
    [1920, 1080],
  ];
  for (const route of ["home", "dashboard", "fields", "health", "market", "twin", "phenology"]) {
    await page.goto("/#" + route);
    await expect(page.locator("#" + route)).toBeVisible();
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return document.documentElement.scrollWidth - document.documentElement.clientWidth;
      });
      expect.soft(overflow, `#${route} at ${width}×${height} overflows horizontally`).toBeLessThanOrEqual(1);
    }
    await expect(page.locator("#" + route)).not.toContainText(/NaN|undefined|Infinity/);
  }
});

type Rect = { x: number; y: number; width: number; height: number };

function intersects(a: Rect, b: Rect) {
  return (
    a.x < b.x + b.width - 1 &&
    a.x + a.width > b.x + 1 &&
    a.y < b.y + b.height - 1 &&
    a.y + a.height > b.y + 1
  );
}

const rgb = (c: string) =>
  (/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(c) ?? []).slice(1).map(Number);

function isLeafGreen(color: string) {
  const [r, g, b] = rgb(color);
  return g > 90 && g > r + 30 && g > b + 20;
}

function isGold(color: string) {
  const [r, g, b] = rgb(color);
  return r > 180 && g > 120 && b < 110 && r > b + 100;
}

function isRed(color: string) {
  const [r, g, b] = rgb(color);
  return r > 120 && r > g + 50 && r > b + 50;
}

test("farm intro transitions the live model into the homepage and plays once per tab", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator(".farm-intro")).toBeVisible();
  await expect(page.locator("#heroFarm.model-ready canvas")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".farm-intro")).toHaveCount(0);
  await expect(page.locator(".hero .farm img")).toHaveCount(0);
  await expect(page.locator("figure.readings-live .reading")).toHaveCount(3);
  await page.reload();
  await expect(page.locator("#heroFarm.model-ready canvas")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".farm-intro")).toHaveCount(0);
});

test("the farm rotates left and right without hover and pauses off-screen or off-route", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => sessionStorage.setItem("pinetwin-intro", "1"));
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto("/");
  const farm = page.locator("#heroFarm.model-ready canvas");
  await expect(farm).toBeVisible({ timeout: 20_000 });

  // Sample the crop rows, clear of the moving labels.
  const { x, y, width, height } = (await farm.boundingBox())!;
  const rows = () => page.screenshot({ clip: { x: x + width * 0.4, y: y + height * 0.4, width: 100, height: 100 } });
  await page.clock.fastForward(2500);
  const left = await rows();
  // Half a period (30s) later the farm faces the other way; another half period completes the cycle.
  await page.clock.fastForward(15000);
  expect((await rows()).equals(left)).toBe(false);
  await page.clock.fastForward(15000);
  expect((await rows()).equals(left)).toBe(true);
  await page.clock.resume();

  const tagTranslation = () =>
    page.locator("figure.readings-live .reading").first().evaluate((element) => (element as HTMLElement).style.translate);

  await page.locator('#nav .links a[href="#dashboard"]').click();
  await expect(page.locator("#dashboard")).toBeVisible();
  const routePaused = await tagTranslation();
  await page.waitForTimeout(350);
  expect(await tagTranslation()).toBe(routePaused);

  await page.locator('#nav .links a[href="#home"]').click();
  await expect(page.locator("#home")).toBeVisible();
  await expect.poll(tagTranslation, { timeout: 2_000 }).not.toBe(routePaused);

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => document.querySelector(".hero")!.getBoundingClientRect().bottom <= 0)).toBe(true);
  const offscreenPaused = await tagTranslation();
  await page.waitForTimeout(350);
  expect(await tagTranslation()).toBe(offscreenPaused);
});

test("hero model fills 50% of desktop content width and example readings stay clear across viewport sizes and system appearances", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const heroBackgrounds: Record<string, string> = {};
  for (const [width, height, colorScheme] of [
    [1440, 900, "light"],
    [1440, 900, "dark"],
    [390, 844, "light"],
    [320, 568, "dark"],
    [415, 415, "dark"],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    await expect(page.locator(".hero .farm")).toBeVisible();
    const metrics = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const rect = (el: Element) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      };
      const layout = document.querySelector(".hero-layout")!;
      const style = getComputedStyle(layout);
      return {
        contentWidth:
          layout.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        farm: rect(document.querySelector(".hero .farm")!),
        intro: rect(document.querySelector(".hero .intro")!),
        readings: [...document.querySelectorAll(".hero .reading")].map(rect),
        heroBg: getComputedStyle(document.querySelector(".hero")!).backgroundColor,
        btnBg: getComputedStyle(document.querySelector("header .btn")!).backgroundColor,
        navColor: getComputedStyle(
          document.querySelector(getComputedStyle(document.querySelector("#bottomNav")!).display === "none"
            ? "#nav .links a.on" : "#bottomNav a.on")!,
        ).color,
        pinColor: getComputedStyle(document.querySelector(".workspace label svg")!).color,
      };
    });

    heroBackgrounds[colorScheme] = metrics.heroBg;
    expect(isGold(metrics.btnBg), `gold New field button at ${width} ${colorScheme}`).toBe(true);
    expect(isLeafGreen(metrics.navColor), `green active navigation at ${width} ${colorScheme}`).toBe(
      true,
    );
    expect(isRed(metrics.pinColor), `red map pin at ${width} ${colorScheme}`).toBe(true);
    expect(metrics.readings.length).toBe(3);
    if (width === 1440) {
      const ratio = metrics.farm.width / metrics.contentWidth;
      expect(ratio, `.farm / .hero-layout content width at ${width} ${colorScheme}`).toBeGreaterThan(
        0.47,
      );
      expect(ratio, `.farm / .hero-layout content width at ${width} ${colorScheme}`).toBeLessThan(
        0.53,
      );
    }
    for (const reading of metrics.readings) {
      expect(reading.x, `reading left edge at ${width} ${colorScheme}`).toBeGreaterThanOrEqual(-1);
      expect(
        reading.x + reading.width,
        `reading right edge at ${width} ${colorScheme}`,
      ).toBeLessThanOrEqual(width + 1);
      expect(
        intersects(reading, metrics.intro),
        `reading overlaps hero copy at ${width} ${colorScheme}`,
      ).toBe(false);
    }
    expect(
      intersects(metrics.farm, metrics.intro),
      `illustration overlaps hero copy at ${width} ${colorScheme}`,
    ).toBe(false);
  }
  expect(heroBackgrounds.light).toBe(heroBackgrounds.dark);
});

test.describe("bottom navigation", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  test("the phone tab bar routes primary pages and More reaches the rest", async ({ page }) => {
    await page.goto("/");
    const bar = page.locator("#bottomNav");
    await expect(bar).toBeVisible();
    await bar.locator('a[href="#market"]').tap();
    await expect(page.locator("#market")).toBeVisible();
    await expect(bar.locator('a[href="#market"]')).toHaveAttribute("aria-current", "page");
    await page.locator("#moreBtn").tap();
    await expect(page.locator("#moreSheet")).toBeVisible();
    await page.locator('#moreSheet a[href="#fields"]').tap();
    await expect(page.locator("#fields")).toBeVisible();
    await expect(page.locator("#moreSheet")).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(bar).toBeHidden();
  });
});

test("how it works is an exclusive accordion on phone and desktop", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/");
  await expect(page.locator("#dashTitle")).toContainText("Eborda");
  const steps = page.locator("#how details");
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).not.toHaveAttribute("open", "");
  await steps.nth(1).locator("summary").click();
  await expect(steps.nth(0)).not.toHaveAttribute("open", "");
  await expect(steps.nth(1)).toHaveAttribute("open", "");
  await expect(steps.nth(1).locator("p")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(steps.nth(1)).toHaveAttribute("open", "");
  await steps.nth(2).locator("summary").click();
  await expect(steps.nth(1)).not.toHaveAttribute("open", "");
  await expect(steps.nth(2)).toHaveAttribute("open", "");
});

test("dashboard retail chart keeps its own zoom and market selection", async ({ page }) => {
  const history = {
    currency: "PHP",
    unit: "kg",
    series: ["Hawaiian", "Formosa"].map((variety, index) => ({
      region: "NCR",
      variety,
      points: Array.from({ length: 14 }, (_, i) => ({
        date: new Date(Date.UTC(2025, 11, i + 1)).toISOString().slice(0, 10),
        price: 50 + index * 8 + (i % 4) * 2,
      })),
    })),
  };
  await page.route("**/api/pineapple-history?days=0", (route) => route.fulfill({ json: history }));
  await page.goto("/#dashboard");
  const chart = page.locator("#dashPrice");
  await expect(chart.locator(".desk-candle")).toHaveCount(13);
  await expect(chart.locator(".desk-last")).toBeVisible();
  await chart.getByRole("button", { name: /Formosa/i }).click();
  await chart.getByRole("button", { name: "Zoom in" }).click();
  await expect(chart.getByRole("button", { name: "Reset zoom" })).toBeEnabled();
  const zoomed = await chart.locator(".desk-candle").count();
  expect(zoomed).toBeLessThan(13);
  await page.locator('#nav .links a[href="#market"]').click();
  const market = page.locator("#deskChart");
  await expect(market.locator(".desk-candle")).toHaveCount(13);
  await expect(market.getByRole("button", { name: /Hawaiian/i })).toHaveAttribute("aria-pressed", "true");
  await page.locator('#nav .links a[href="#dashboard"]').click();
  await expect(chart.getByRole("button", { name: /Formosa/i })).toHaveAttribute("aria-pressed", "true");
  await expect(chart.locator(".desk-candle")).toHaveCount(zoomed);
  await chart.getByRole("button", { name: "Reset zoom" }).click();
  await expect(chart.locator(".desk-candle")).toHaveCount(13);
});
