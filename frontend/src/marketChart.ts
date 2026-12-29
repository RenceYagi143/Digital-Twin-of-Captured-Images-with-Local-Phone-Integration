import { $, escapeHtml } from "./dom";

// Each chart owns its legend choice and date viewport independently.
type ChartState = {
  activeSeries: number;
  seriesKey: string;
  viewport?: { start: number; count: number };
  drag?: { pointerId: number; clientX: number; start: number };
};
const states = new WeakMap<HTMLElement, ChartState>();

function chartState(target: HTMLElement) {
  let state = states.get(target);
  if (!state) {
    state = { activeSeries: 0, seriesKey: "" };
    states.set(target, state);
  }
  return state;
}

export function resetChartZoom(target = $("deskChart")) {
  chartState(target).viewport = undefined;
}

export type Point = { date: string; price: number };
export type Series = { region: string; variety: string | null; points: Point[] };
export const seriesName = (s: Pick<Series, "region" | "variety">) =>
  s.variety ? `${s.region}, ${s.variety}` : s.region;

const dayMonth = new Intl.DateTimeFormat("en-PH", {
  month: "short",
  day: "numeric",
  timeZone: "Asia/Manila",
});
const monthYear = new Intl.DateTimeFormat("en-PH", {
  month: "short",
  year: "numeric",
  timeZone: "Asia/Manila",
});
const fullDate = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" });
export function dateLabel(iso: string, monthly: boolean) {
  return (monthly ? monthYear : fullDate).format(Date.parse(iso));
}

const patterns = ["", "7 4", "2 4", "10 4 2 4"];
function lineStyle(i: number) {
  const dash = patterns[i % patterns.length];
  return `stroke:var(--s${(i % 4) + 1})${dash ? ";stroke-dasharray:" + dash : ""}`;
}

// A missing month in OpenSTAT may mean many years without a quote.
// Keep each contiguous run separate, even if a run has just one dot.
function sequences(points: Point[], monthly: boolean) {
  if (!monthly) return [points];
  const groups: Point[][] = [];
  for (const point of points) {
    const previous = groups.at(-1)?.at(-1);
    if (!previous || Date.parse(point.date) - Date.parse(previous.date) > 31 * 86400000) groups.push([]);
    groups.at(-1)!.push(point);
  }
  return groups;
}

export function renderChart(
  series: (Series & { styleIndex: number })[],
  money: Intl.NumberFormat,
  monthly: boolean,
  label: string,
  target = $("deskChart"),
) {
  const state = chartState(target);
  const fullSeries = series;
  const render = () => renderChart(fullSeries, money, monthly, label, target);
  const allDates = [...new Set(series.flatMap((s) => s.points.map((p) => p.date)))].sort();
  if (!allDates.length) return;
  const seriesKey = series.map(seriesName).join("|");
  if (seriesKey !== state.seriesKey) {
    state.seriesKey = seriesKey;
    state.activeSeries = 0;
    resetChartZoom(target);
  }
  const activeSeries = state.activeSeries = Math.min(Math.max(0, state.activeSeries), series.length - 1);
  let active = series[activeSeries];
  if (!active.points.length) return;
  // PSA plots one series, so its axis, snapping and tooltip use only that
  // series' dates. Daily views keep the union so the series align.
  const fullDates = monthly ? active.points.map((p) => p.date).sort() : allDates;
  const count = Math.min(state.viewport?.count ?? fullDates.length, fullDates.length);
  const start = Math.min(state.viewport?.start ?? 0, fullDates.length - count);
  const dates = fullDates.slice(start, start + count);
  const from = dates[0];
  const to = dates.at(-1)!;
  series = fullSeries.map((s) => ({
    ...s, points: s.points.filter((p) => p.date >= from && p.date <= to),
  }));
  active = series[activeSeries];
  // Daily comparisons may have missing observations in the zoomed window.
  const latestActive = active.points.at(-1);
  const fullActive = fullSeries[activeSeries];
  const candleData = sequences(fullActive.points, monthly).flatMap((run) =>
    run.slice(1).map((point, i) => ({ date: point.date, open: run[i].price, close: point.price })),
  ).filter((c) => c.date >= from && c.date <= to);
  function zoom(factor: number, anchor: number) {
    const proposedCount = factor < 1 ? Math.floor(count * factor) : Math.ceil(count * factor);
    const nextCount = Math.min(fullDates.length, Math.max(Math.min(2, fullDates.length), proposedCount));
    if (nextCount === count) return;
    const nextStart = Math.max(0, Math.min(fullDates.length - nextCount,
      Math.round(start + (count - nextCount) * anchor)));
    state.viewport = nextCount === fullDates.length ? undefined : { start: nextStart, count: nextCount };
    render();
  }

  function pan(nextStart: number) {
    const clamped = Math.max(0, Math.min(fullDates.length - count, nextStart));
    if (clamped === start) return;
    state.viewport = { start: clamped, count };
    render();
  }

  const zoomed = count < fullDates.length;
  target.classList.toggle("is-zoomed", zoomed);
  const cs = getComputedStyle(target);
  const W = Math.max(200, target.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) || 760);
  const H = Math.round(Math.min(target.id === "deskChart" ? 340 : 250, Math.max(210, W * 0.29)));
  // PSA (monthly) draws one series at a time, so scale to the selection and fill
  // the plot. Daily views compare every series, so they share one scale.
  const prices = (active.points.length && (monthly || candleData.length) ? [active] : series)
    .flatMap((s) => s.points.map((p) => p.price));
  prices.push(...candleData.map((c) => c.open));
  const [min, max] = [Math.min(...prices), Math.max(...prices)];
  // Round ticks to familiar steps without rounding the underlying observations.
  const span = max - min || Math.max(0.04, min * 0.1);
  const scale = 10 ** Math.floor(Math.log10(span / 4));
  const step = Math.max(0.0001, [1, 2, 2.5, 5, 10].find((n) => n * scale >= span / 4)! * scale);
  const lo = Math.max(0, Math.floor((min - span * 0.08) / step) * step);
  const hi = Math.ceil((max + span * 0.08) / step) * step;
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  const tickLabels = ticks.map((v) => money.format(v));
  // Price scale sits on the right, like a trading terminal, so the plot keeps
  // its full width on phones.
  const L = 12;
  const tagLabel = latestActive ? money.format(latestActive.price) : "";
  const R = Math.max(48, tagLabel.length * 7.2 + 18, ...tickLabels.map((v) => v.length * 7.2 + 18));
  const T = 16;
  const B = 34;
  const first = Date.parse(dates[0]);
  const duration = Date.parse(dates.at(-1)!) - first;
  const plotWidth = Math.max(1, W - L - R);
  const closestGap = dates.length > 1 ? Math.min(...dates.slice(1).map((date, i) => Date.parse(date) - Date.parse(dates[i]))) : 0;
  const padding = duration ? Math.min(11, plotWidth * closestGap / duration * 0.325) : 0;
  const x = (date: string) => L + padding + (duration ? (Date.parse(date) - first) / duration : 0.5) * (plotWidth - padding * 2);
  const y = (price: number) => T + ((hi - price) / (hi - lo)) * (H - T - B);
  const showYear = dates[0].slice(0, 4) !== dates.at(-1)!.slice(0, 4);
  const formatTick = monthly || duration > 365 * 86400000 ? monthYear : showYear ? fullDate : dayMonth;
  // Use observed dates, reserving room for both endpoints on sparse or narrow charts.
  const spacing = showYear || monthly ? 96 : 68;
  let prior = L + spacing / 2;
  const axisXs: number[] = [];
  const axisDates = dates
    .map((date, i) => {
      const px = x(date);
      const anchor =
        dates.length === 1 ? "middle" : i === 0 ? "start" : i === dates.length - 1 ? "end" : "middle";
      if (anchor === "middle" && dates.length > 1) {
        if (px - prior < spacing || W - R - px < spacing * 1.5) return "";
        prior = px;
      }
      axisXs.push(px);
      return `<text x="${px}" y="${H - 8}" text-anchor="${anchor}">${formatTick.format(Date.parse(date))}</text>`;
    })
    .join("");
  // Vertical gridlines share the labelled dates, like the reference chart's
  // Grid, so a hovered column reads against the axis below it.
  const gridV = axisXs.map((px) => `<line x1="${px}" x2="${px}" y1="${T}" y2="${H - B}"/>`).join("");
  // The pinned price tag owns the right scale at its own height, so the tick
  // label it would cover is dropped rather than printed underneath it.
  const lastPrev = latestActive && fullActive.points[fullActive.points.indexOf(latestActive) - 1];
  const lastDir = !lastPrev || latestActive!.price >= lastPrev.price ? "up" : "down";
  const lastY = latestActive ? y(latestActive.price) : 0;
  const tagY = Math.min(H - B - 9, Math.max(T + 9, lastY));
  const grid = ticks
    .map((v, i) => {
      const gy = y(v);
      const label =
        latestActive && Math.abs(gy - tagY) < 11
          ? ""
          : `<text x="${W - R + 8}" y="${gy}" text-anchor="start" dominant-baseline="middle">${tickLabels[i]}</text>`;
      return `<line x1="${L}" x2="${W - R}" y1="${gy}" y2="${gy}"/>${label}`;
    })
    .join("");

  const area =
    !monthly && series.length === 1 && active.points.length > 1
      ? `<path class="desk-area" d="M${x(active.points[0].date)},${H - B} ${active.points
          .map((p) => `L${x(p.date)},${y(p.price)}`)
          .join(" ")} L${x(active.points[active.points.length - 1].date)},${H - B} Z"/>`
      : "";
  // PSA plots only the selected series, with no dots. Daily views keep every
  // comparison line (and its dots) so the regions can be read together.
  const plotted = monthly ? [active] : series;
  const lines = plotted
    .flatMap((s) => sequences(s.points, monthly).map((points) => ({ points, styleIndex: s.styleIndex })))
    .filter((s) => s.points.length)
    .map((s) => {
      const i = s.styleIndex;
      const color = `var(--s${(i % 4) + 1})`;
      if (s.points.length === 1) {
        const p = s.points[0];
        const px = x(p.date);
        return `<line class="desk-tick" x1="${px - 4}" x2="${px + 4}" y1="${y(p.price)}" y2="${y(p.price)}" style="stroke:${color}"/>`;
      }
      const dots = monthly
        ? ""
        : s.points.length <= 12
          ? s.points
              .map(
                (p) =>
                  `<circle class="desk-dot" cx="${x(p.date)}" cy="${y(p.price)}" r="2.4" style="fill:${color}"/>`,
              )
              .join("")
          : `<circle class="desk-dot" cx="${x(s.points.at(-1)!.date)}" cy="${y(s.points.at(-1)!.price)}" r="3" style="fill:${color}"/>`;
      return (
        `<polyline class="desk-line" points="${s.points.map((p) => `${x(p.date)},${y(p.price)}`).join(" ")}" style="${lineStyle(i)}"/>` +
        dots
      );
    })
    .join("");
  const legend = fullSeries
    .map((s, i) => {
      const swatch = `<svg width="18" height="8" aria-hidden="true"><line class="desk-swatch" x1="0" y1="4" x2="18" y2="4" style="${lineStyle(s.styleIndex)}"/></svg>`;
      return fullSeries.length > 1
        ? `<li><button type="button" class="desk-filter" data-series="${i}" aria-pressed="${i === activeSeries}">${swatch}${escapeHtml(seriesName(s))}</button></li>`
        : `<li>${swatch}${escapeHtml(seriesName(s))}</li>`;
    })
    .join("");

  // Each report is one candle whose open is the previous print and whose close
  // is this one. Exactly one series is drawn as candles at a time, picked from
  // the legend. The comparison lines stay in the DOM for keyboard and
  // screen-reader users even when candle mode hides them visually.
  // Build candles inside each contiguous run, like the lines: a multi-year gap
  // must not become one giant body whose open is a stale print.
  const slot = dates.length > 1
    ? Math.min(...dates.slice(1).map((date, i) => x(date) - x(dates[i])))
    : 24;
  const body = Math.min(22, slot * 0.65);
  const candles = `<g class="desk-candles">${candleData
    .map((c) => {
      // Keep a doji visible without pushing it below its real price.
      const raw = Math.abs(y(c.close) - y(c.open));
      const height = Math.max(2, raw);
      const top = Math.min(y(c.open), y(c.close)) - (height - raw) / 2;
      return `<g class="desk-candle ${c.close >= c.open ? "up" : "down"}" data-date="${c.date}"><rect x="${x(c.date) - body / 2}" y="${top}" width="${body}" height="${height}"/></g>`;
    })
    .join("")}</g>`;
  const candleDates = new Set(candleData.map((candle) => candle.date));
  const initialPrints = active.points
    .filter((point) => !candleDates.has(point.date))
    .map((point) => `<line class="desk-print" x1="${x(point.date) - body / 2}" x2="${x(point.date) + body / 2}" y1="${y(point.price)}" y2="${y(point.price)}" stroke="var(--chart-axis)" stroke-width="2"/>`)
    .join("");
  target.classList.toggle("is-candles", candleData.length > 0);

  // The latest candle's figures, printed above the plot like a terminal header.
  const latest = candleData.find((c) => c.date === latestActive?.date);
  const high = latest ? Math.max(latest.open, latest.close) : 0;
  const low = latest ? Math.min(latest.open, latest.close) : 0;
  const changePct = latest && latest.open ? ((latest.close - latest.open) / latest.open) * 100 : 0;
  const ohlc = latest
    ? `<div class="desk-ohlc"><b>${escapeHtml(seriesName(active))}</b><span>${escapeHtml(dateLabel(latest.date, monthly))}</span><dl title="Open is the previous published price; high and low are the bounds of the report-to-report change."><dt>O</dt><dd>${escapeHtml(money.format(latest.open))}</dd><dt>H</dt><dd>${escapeHtml(money.format(high))}</dd><dt>L</dt><dd>${escapeHtml(money.format(low))}</dd><dt>C</dt><dd>${escapeHtml(money.format(latest.close))}</dd></dl><strong class="${latest.close >= latest.open ? "up" : "down"}">${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%</strong></div>`
    : `<div class="desk-ohlc"><b>${escapeHtml(seriesName(active))}</b>${latestActive ? `<span>${escapeHtml(dateLabel(latestActive.date, monthly))}</span><dl><dt>C</dt><dd>${escapeHtml(money.format(latestActive.price))}</dd></dl>` : "<span>No report in this view</span>"}</div>`;

  // A price tag pinned to the current print on the right scale, kept inside
  // the plot and away from the tick label at its own height.
  const lastLine = latestActive ? `<line class="desk-lastline" x1="${L}" x2="${W - R}" y1="${lastY}" y2="${lastY}"/>` : "";
  const lastTag = latestActive ? `<g class="desk-last ${lastDir}"><rect x="${W - R + 4}" y="${tagY - 9}" width="${R - 8}" height="18" rx="9"/><text x="${W - R + 8}" y="${tagY}" dominant-baseline="middle">${escapeHtml(tagLabel)}</text></g>` : "";

  const previousPlot = target.querySelector<SVGSVGElement>(".desk-plot");
  const hadFocus = document.activeElement === previousPlot;
  const previousDate = previousPlot?.dataset.date;
  const readoutId = target.id === "deskChart" ? "deskReadout" : `${target.id}-readout`;
  const clipId = `${target.id}-plot-clip`;
  target.innerHTML = `${ohlc}<div class="desk-zoom" role="group" aria-label="Chart zoom"><button type="button" data-zoom="out" aria-label="Zoom out" ${count === fullDates.length ? "disabled" : ""}>&minus;</button><button type="button" data-zoom="in" aria-label="Zoom in" ${count <= 2 ? "disabled" : ""}>+</button><button type="button" data-zoom="reset" ${count === fullDates.length ? "disabled" : ""}>Reset zoom</button></div><svg class="desk-plot" viewBox="0 0 ${W} ${H}" role="group" aria-label="${escapeHtml(label)}. Use arrow keys to read each report. Scroll to zoom. Drag to pan when zoomed. Use Shift with arrow keys to pan." tabindex="0">
      <defs><clipPath id="${clipId}"><rect x="${L}" y="${T}" width="${plotWidth}" height="${H - T - B}"/></clipPath></defs>
      <g aria-hidden="true"><g class="desk-grid">${grid}${gridV}</g>${axisDates}<line class="desk-axis" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/><g clip-path="url(#${clipId})">${area}${lines}${candleData.length ? initialPrints : ""}${candles}${lastLine}</g>${lastTag}</g>
      <g class="desk-cursor" hidden><line y1="${T}" y2="${H - B}"/><g class="desk-dots" clip-path="url(#${clipId})"></g></g>
    </svg><div class="desk-tip" hidden aria-hidden="true"></div><p id="${readoutId}" class="desk-sr" aria-live="polite"></p><ul class="desk-legend">${legend}</ul>`;
  const svg = target.querySelector("svg")!;
  const tip = target.querySelector<HTMLElement>(".desk-tip")!;
  const readout = target.querySelector<HTMLElement>(".desk-sr")!;
  const cursor = svg.querySelector<SVGGElement>(".desk-cursor")!;
  // The legend is the series filter: re-render, then keep focus on the same item.
  target.querySelectorAll<HTMLButtonElement>(".desk-filter").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeSeries = Number(button.dataset.series);
      resetChartZoom(target);
      render();
      target
        .querySelector<HTMLButtonElement>(`.desk-filter[data-series="${state.activeSeries}"]`)
        ?.focus({ preventScroll: true });
    });
  });
  let index = dates.length - 1;
  function show(next: number | null) {
    if (next === null) {
      cursor.setAttribute("hidden", "");
      tip.hidden = true;
      readout.textContent = "";
      svg.querySelectorAll(".desk-candle.is-hovered").forEach((el) => el.classList.remove("is-hovered"));
      delete svg.dataset.date;
      return;
    }
    if (index === next && !tip.hidden) return;
    index = next;
    const date = dates[index];
    svg.dataset.date = date;
    const px = x(date);
    cursor.removeAttribute("hidden");
    const line = cursor.querySelector("line")!;
    line.setAttribute("x1", String(px));
    line.setAttribute("x2", String(px));
    const rows = (monthly ? [{ s: active, idx: activeSeries }] : series.map((s, idx) => ({ s, idx })))
      .map(({ s, idx }) => ({ s, i: s.styleIndex, idx, point: s.points.find((p) => p.date === date) }))
      .filter((row) => row.point);
    cursor.querySelector(".desk-dots")!.innerHTML = rows
      .filter(({ idx, point }) => (!candleData.length || idx === activeSeries) && point!.price >= lo && point!.price <= hi)
      .map(
        ({ i, point }) =>
          `<circle cx="${px}" cy="${y(point!.price)}" r="4" style="fill:var(--s${(i % 4) + 1})"/>`,
      )
      .join("");
    const candle = candleData.find((c) => c.date === date);
    svg.querySelectorAll(".desk-candle.is-hovered").forEach((el) => el.classList.remove("is-hovered"));
    if (candle) {
      svg.querySelector(`.desk-candle[data-date="${date}"]`)?.classList.add("is-hovered");
    }
    const ohlcRow = candle
      ? `<div class="desk-tip-ohlc"><span class="desk-tip-ohlc-label">O–H–L–C</span><span>O<b>${escapeHtml(money.format(candle.open))}</b></span><span>H<b>${escapeHtml(money.format(Math.max(candle.open, candle.close)))}</b></span><span>L<b>${escapeHtml(money.format(Math.min(candle.open, candle.close)))}</b></span><span>C<b>${escapeHtml(money.format(candle.close))}</b></span></div>`
      : "";
    tip.innerHTML =
      `<b>${escapeHtml(dateLabel(date, monthly))}</b>` +
      rows
        .map(
          ({ s, i, idx, point }) =>
            `<span class="${idx === activeSeries ? "is-active" : ""}"><svg width="18" height="8" aria-hidden="true"><line class="desk-swatch" x1="0" y1="4" x2="18" y2="4" style="${lineStyle(i)}"/></svg><span class="name">${escapeHtml(monthly && s.variety ? s.variety : seriesName(s))}</span><b>${money.format(point!.price)}</b></span>`,
        )
        .join("") +
      ohlcRow;
    tip.hidden = false;
    readout.textContent =
      `${dateLabel(date, monthly)}: ${rows
        .map(({ s, point }) => `${seriesName(s)} ${money.format(point!.price)}`)
        .join(", ")}` +
      (candle
        ? ` O ${money.format(candle.open)} H ${money.format(Math.max(candle.open, candle.close))} L ${money.format(Math.min(candle.open, candle.close))} C ${money.format(candle.close)}`
        : "");
    const box = tip.parentElement!.clientWidth;
    const half = tip.offsetWidth / 2 + 6;
    // px is in SVG coordinates: shift by the chart's padding before scaling.
    const plot = svg.getBoundingClientRect();
    const inset = plot.left - target.getBoundingClientRect().left;
    const at =
      box <= half * 2
        ? box / 2
        : Math.min(Math.max(inset + (px / W) * plot.width, half), box - half);
    tip.style.left = `${at}px`;
    // Anchor the tooltip to the plot, not the pane.
    tip.style.top = `${svg.getBoundingClientRect().top - target.getBoundingClientRect().top + 8}px`;
  }
  if (hadFocus) {
    svg.focus({ preventScroll: true });
    if (previousDate && dates.includes(previousDate)) show(dates.indexOf(previousDate));
  }
  const nearest = (vx: number) => {
    let a = 0;
    let b = dates.length - 1;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (x(dates[mid]) < vx) a = mid + 1;
      else b = mid;
    }
    const prev = Math.max(0, a - 1);
    return Math.abs(x(dates[a]) - vx) < Math.abs(x(dates[prev]) - vx) ? a : prev;
  };
  const move = (clientX: number) => {
    const rect = svg.getBoundingClientRect();
    const vx = ((clientX - rect.left) / rect.width) * W;
    show(nearest(vx));
  };

  target.querySelectorAll<HTMLButtonElement>("[data-zoom]").forEach((button) => {
    button.onclick = () => {
      if (button.dataset.zoom === "reset") {
        resetChartZoom(target);
        render();
      } else zoom(button.dataset.zoom === "in" ? 0.7 : 1.45, 0.5);
      const nextButton = target.querySelector<HTMLButtonElement>(`[data-zoom="${button.dataset.zoom}"]:not(:disabled)`);
      (nextButton ?? target.querySelector<SVGSVGElement>(".desk-plot"))?.focus({ preventScroll: true });
    };
  });
  svg.addEventListener("wheel", (event) => {
    if (!event.deltaY && !event.deltaX) return;
    event.preventDefault();
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      if (zoomed) pan(start + Math.sign(event.deltaX || event.deltaY) * Math.max(1, Math.floor(count / 8)));
      return;
    }
    const rect = svg.getBoundingClientRect();
    const vx = (event.clientX - rect.left) / rect.width * W;
    const anchor = count > 1 ? nearest(vx) / (count - 1) : 0.5;
    zoom(event.deltaY < 0 ? 0.8 : 1.3, anchor);
  }, { passive: false });
  let hideTimer = 0;
  svg.addEventListener("pointermove", (event) => { if (!state.drag) move(event.clientX); });
  target.onpointermove = (event) => {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const shift = Math.round((drag.clientX - event.clientX) / Math.max(1, svg.getBoundingClientRect().width * plotWidth / W) * (count - 1));
    if (shift) pan(drag.start + shift);
  };
  const finishDrag = (event: PointerEvent) => {
    if (state.drag?.pointerId !== event.pointerId) return;
    state.drag = undefined;
    target.classList.remove("is-panning");
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
  };
  target.onpointerup = finishDrag;
  target.onpointercancel = finishDrag;
  target.onlostpointercapture = finishDrag;
  svg.addEventListener("pointerdown", (event) => {
    clearTimeout(hideTimer);
    if (event.pointerType === "touch") svg.setPointerCapture(event.pointerId);
    move(event.clientX);
    if (zoomed && event.pointerType === "mouse" && event.button === 0) {
      state.drag = { pointerId: event.pointerId, clientX: event.clientX, start };
      target.classList.add("is-panning");
      target.setPointerCapture(event.pointerId);
    }
  });
  // A tap leaves no pointerleave behind, so the touch tooltip retires itself.
  svg.addEventListener("pointerup", (event) => {
    if (event.pointerType === "touch") hideTimer = window.setTimeout(() => show(null), 4000);
  });
  svg.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") show(null);
  });
  svg.addEventListener("pointercancel", () => show(null));
  svg.addEventListener("blur", () => show(null));
  svg.addEventListener("focus", () => show(index));
  svg.addEventListener("keydown", (event) => {
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };
    if (event.shiftKey && Object.hasOwn(keys, event.key) && zoomed) {
      pan(start + keys[event.key]);
    } else if (event.key === "+" || event.key === "=") zoom(0.7, 0.5);
    else if (event.key === "-") zoom(1.45, 0.5);
    else if (Object.hasOwn(keys, event.key)) {
      show(Math.min(dates.length - 1, Math.max(0, index + keys[event.key])));
    } else if (event.key === "Home") show(0);
    else if (event.key === "End") show(dates.length - 1);
    else if (event.key === "Escape") show(null);
    else return;
    event.preventDefault();
  });
}
