import { expect, test } from "@playwright/test";

const field = {
  id: "23f78a3f",
  name: "Eborda Pineapple Plantation",
  lat: 8.347114889825644,
  lon: 124.85064905170177,
  radius: 400,
};

test.beforeEach(async ({ page }) => {
  await page.route("**/api/fields", (route) => route.fulfill({ json: [field] }));
  await page.route("**/api/weather?*", (route) =>
    route.fulfill({
      json: {
        days: Array.from({ length: 721 }, (_, i) => ({
          date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
          t: 26,
          rain: 5,
          src: "obs",
        })),
      },
    }),
  );
  await page.route("**/api/ndvi/*", (route) =>
    route.fulfill({ json: { grid: null, error: "No clear scene" } }),
  );
  await page.route("**/api/market/places?*", (route) =>
    route.fulfill({ json: { places: [] } }),
  );
  await page.route("https://api.open-meteo.com/**", (route) => route.abort());
});

test("3D reference loop renders stable review artifacts for canonical views", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto("/#twin");

  const canvas = page.locator("#slotTwin #view canvas");
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#snap")).toBeEnabled({ timeout: 30_000 });

  const render = await canvas.evaluate((element) => {
    const image = element as HTMLCanvasElement;
    return { width: image.width, height: image.height, pngBytes: image.toDataURL("image/png").length };
  });
  expect(render.width).toBeGreaterThan(0);
  expect(render.height).toBeGreaterThan(0);
  expect(render.pngBytes).toBeGreaterThan(10_000);

  for (const view of ["overview", "top", "close"]) {
    await page.locator(`[data-view="${view}"]`).click();
    const png = await canvas.screenshot({ path: testInfo.outputPath(`eborda-${view}.png`) });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.length).toBeGreaterThan(5_000);
  }
});
