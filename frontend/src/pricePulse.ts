import { $ } from "./dom";
import { marketFeed, currencyFormat, cleanHistory, type History } from "./marketFeed";
import { renderChart } from "./marketChart";

const target = $("dashPrice");
let snapshot: History | undefined;
let lastWidth = 0;

function render() {
  if (!snapshot || !target.clientWidth) return;
  const { series, currency, unit } = snapshot;
  const money = currencyFormat(currency);
  lastWidth = target.clientWidth;
  renderChart(
    series.map((s, styleIndex) => ({ ...s, styleIndex })),
    money,
    false,
    `Pineapple retail price in ${currency} per ${unit}`,
    target,
  );
}

const history = marketFeed(
  "/api/pineapple-history?days=0",
  (raw) => {
    const data = cleanHistory(raw);
    if (!data.series.length) throw new Error("No published prices");
    snapshot = data;
    $("dashPriceSource").textContent = `retail · DA · ${data.currency}/${data.unit}`;
    render();
  },
  () => {
    if (!snapshot)
      target.innerHTML =
        '<p class="desk-empty">Price history is temporarily unavailable. <a href="#market">Open Market &amp; ROI</a>.</p>';
  },
);

export function showPricePulse() {
  if (target.clientWidth && target.clientWidth !== lastWidth) render();
  void history();
}

// Keep chart geometry in actual CSS pixels when the dashboard is resized or
// becomes visible after the feed has already returned.
new ResizeObserver(() => {
  const width = target.clientWidth;
  if (width > 0 && Math.abs(width - lastWidth) > 2) render();
}).observe(target);
