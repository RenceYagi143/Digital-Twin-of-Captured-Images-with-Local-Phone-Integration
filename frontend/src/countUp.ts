// Rolling number animation for stat readouts.
// Each number in a string rolls from the value it last showed (or zero) to the
// new one; surrounding text (units, currency signs, labels) stays put.

// Keep the target of each active roll so navigation can settle it and cancel its frame.
const rolls = new Map<HTMLElement, { frame: number; text: string }>();
const shown = new Map<string, number>();
const NUM = /-?\d[\d,]*(?:\.\d+)?/g;

type Part = { text: string } | { value: number; decimals: number; grouped: boolean };
const isNumber = (p: Part): p is { value: number; decimals: number; grouped: boolean } => "value" in p;

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function split(text: string): Part[] {
  const out: Part[] = [];
  let at = 0;
  for (const match of text.matchAll(NUM)) {
    const index = match.index ?? 0;
    if (index > at) out.push({ text: text.slice(at, index) });
    const raw = match[0];
    out.push({
      value: Number(raw.replaceAll(",", "")),
      decimals: raw.includes(".") ? raw.split(".")[1].length : 0,
      grouped: raw.includes(","),
    });
    at = index + raw.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

function format(value: number, p: { decimals: number; grouped: boolean }) {
  if (p.decimals)
    return value.toLocaleString("en-US", {
      minimumFractionDigits: p.decimals,
      maximumFractionDigits: p.decimals,
    });
  return p.grouped ? Math.round(value).toLocaleString("en-US") : String(Math.round(value));
}

/**
 * Animate every number inside `text` towards its target.
 * `key` keeps continuity between re-renders: the next call starts where the
 * previous one stopped instead of jumping back to zero.
 */
export function rollNumber(el: HTMLElement, text: string, key: string) {
  const previous = rolls.get(el);
  if (previous) cancelAnimationFrame(previous.frame);
  rolls.delete(el);
  if (reducedMotion() || !el.isConnected || el.closest("[hidden]")) {
    el.textContent = text;
    return;
  }
  const parts = split(text);
  const numbers = parts.filter(isNumber);
  if (!numbers.length) {
    el.textContent = text;
    return;
  }
  const keys = numbers.map((_, i) => `${key}#${i}`);
  const from = keys.map((key) => shown.get(key) ?? 0);
  const fresh = keys.some((k) => !shown.has(k));
  if (numbers.every((p, i) => from[i] === p.value)) {
    el.textContent = text;
    return;
  }
  const duration = fresh ? 2000 : 280;
  const start = performance.now();
  const draw = (values: number[]) => {
    let n = 0;
    el.textContent = parts.map((p) => (isNumber(p) ? format(values[n++], p) : p.text)).join("");
  };
  const settle = () => {
    el.textContent = text;
    numbers.forEach((p, i) => shown.set(keys[i], p.value));
    rolls.delete(el);
  };
  const tick = (now: number) => {
    if (!el.isConnected) {
      rolls.delete(el);
      return;
    }
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const values = numbers.map((p, i) => from[i] + (p.value - from[i]) * eased);
    values.forEach((v, i) => shown.set(keys[i], v));
    if (t < 1) {
      draw(values);
      rolls.set(el, { frame: requestAnimationFrame(tick), text });
    } else {
      settle();
    }
  };
  draw(from);
  rolls.set(el, { frame: requestAnimationFrame(tick), text });
}

/** Forget the last shown values so the next roll animates from zero again. */
export function resetRoll() {
  for (const [el, { frame, text }] of rolls) {
    cancelAnimationFrame(frame);
    el.textContent = text;
  }
  rolls.clear();
  shown.clear();
}

/** Roll every element marked with `data-roll` under `root`. */
export function rollAll(root: ParentNode) {
  root.querySelectorAll<HTMLElement>("[data-roll]").forEach((el) => {
    const text = rolls.get(el)?.text ?? el.textContent ?? "";
    rollNumber(el, text, el.dataset.roll || el.id);
  });
}
