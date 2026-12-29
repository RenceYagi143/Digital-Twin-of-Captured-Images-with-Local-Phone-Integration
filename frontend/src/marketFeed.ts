import type { Point, Series } from "./marketChart";

export type History = { currency: string; unit: string; series: Series[] };

export function currencyFormat(currency: string) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

export function validDate(value: string) {
  return (
    typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function validAmount(value: number) {
  return Number.isFinite(value) && value > 0;
}
export function validPoint(point: Point) {
  return !!point && validDate(point.date) && validAmount(point.price);
}

export function cleanHistory(raw: unknown): History {
  const { series, unit, currency } = raw as History;
  if (typeof unit !== "string" || !unit || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) || !Array.isArray(series))
    throw new Error("Invalid price history");
  return {
    unit, currency,
    series: series
      .filter((s) => s && typeof s.region === "string" && s.region && (s.variety === null || typeof s.variety === "string") && Array.isArray(s.points))
      .map((s) => ({
        ...s,
        points: s.points.filter(validPoint).sort((a, b) => a.date.localeCompare(b.date)),
      }))
      .filter((s) => s.points.length),
  };
}

// Each feed follows its own server cache lifetime, including during a DA backfill.
export function marketFeed(
  path: string,
  receive: (data: unknown, headers: Headers) => void,
  unavailable: () => void,
  interval = 3600,
) {
  let pending = false;
  let nextCheck = 0;
  return async function refresh(force = false) {
    if (pending || (!force && Date.now() < nextCheck)) return;
    pending = true;
    let retry = 60;
    try {
      const response = await fetch(path, {
        signal: AbortSignal.timeout(30000),
        cache: "no-store",
      });
      const retryAfter = Number(response.headers.get("Retry-After"));
      if (validAmount(retryAfter)) retry = retryAfter;
      if (!response.ok) throw new Error("Market feed unavailable");
      receive(await response.json(), response.headers);
      const refreshAfter = Number(response.headers.get("X-Refresh-After"));
      nextCheck = Date.now() + (validAmount(refreshAfter) ? refreshAfter : interval) * 1000;
    } catch {
      unavailable();
      nextCheck = Date.now() + retry * 1000;
    } finally {
      pending = false;
    }
  };
}
