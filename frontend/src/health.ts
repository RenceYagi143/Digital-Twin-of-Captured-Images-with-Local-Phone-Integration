import { S, ZN, TIPS, econBase, fmt, stageOf, growth, tgtW, ndAt } from "./models";
import { $, $$, escapeHtml } from "./dom";
import { rollAll } from "./countUp";
import { clamp, CLS, CCOL } from "./viewer";
// ---- per-pineapple pinpoint map (2D) ----
const PM = {
  scale: 3,
  ox: 0,
  oy: 0,
  layer: "class",
  show: [1, 1, 1, 1],
  sel: -1,
  idx: new Map<string, number[]>(),
  fit: false,
};
const pmReset = () => {
  PM.sel = -1;
  PM.fit = false;
  PM.ox = PM.oy = 0;
  PM.idx.clear();
  $("pmInfo").textContent = "Select a dot on the map.";
  $("inspect").textContent = "Select a plant in the 3D view.";
};
function pmIndex() {
  PM.idx.clear();
  const d = S.data!;
  for (let i = 0; i < d.x.length; i++) {
    const k = Math.floor(d.x[i] / 4) + "," + Math.floor(d.y[i] / 4);
    (PM.idx.get(k) || PM.idx.set(k, []).get(k))!.push(i);
  }
}
const hcol = (h: number) => `hsl(${Math.round(clamp(h) * 120)}, 75%, 48%)`;
const ndcol = (v: number) => `hsl(${Math.round(clamp((v - 0.2) / 0.65) * 110)},70%,42%)`;
function pmFit() {
  const cv = $("cvHealth");
  PM.scale = Math.min(cv.width, cv.height) / (2 * S.rf * 1.08);
  PM.ox = PM.oy = 0;
  PM.fit = true;
}
function pmDraw() {
  const cv = $("cvHealth");
  if (!S.data || !S.reg || !cv.clientWidth) return;
  if (cv.width !== cv.clientWidth || cv.height !== cv.clientHeight) {
    cv.width = cv.clientWidth;
    cv.height = cv.clientHeight;
    PM.fit = false;
  }
  if (!PM.fit) pmFit();
  const c = cv.getContext("2d")!,
    W = cv.width,
    H = cv.height,
    s = PM.scale,
    d = S.data!,
    reg = S.reg,
    tgt = tgtW(),
    r = S.cur!.radius;
  c.fillStyle = "#1a1a18";
  c.fillRect(0, 0, W, H);
  if (PM.layer === "ndvi" && S.ndvi?.grid) {
    const n = S.ndvi.n,
      cs = ((2 * r) / n) * s;
    S.ndvi.grid.forEach((row, i) =>
      row.forEach((v, j) => {
        if (v == null) return;
        c.fillStyle = ndcol(v);
        c.fillRect(
          W / 2 + PM.ox + (-r + (j * 2 * r) / n) * s,
          H / 2 + PM.oy - (r - (i * 2 * r) / n) * s,
          cs + 0.6,
          cs + 0.6,
        );
      }),
    );
  }
  const sz = Math.max(1.5, Math.min(10, s * 0.35));
  let last = "";
  for (let i = 0; i < d.x.length; i++) {
    const cl = reg.cls[i];
    if (!PM.show[cl]) continue;
    const sx = W / 2 + PM.ox + d.x[i] * s,
      sy = H / 2 + PM.oy - d.y[i] * s;
    if (sx < -10 || sy < -10 || sx > W + 10 || sy > H + 10) continue;
    const f =
      PM.layer === "class"
        ? CCOL[cl]
        : PM.layer === "health"
          ? hcol(d.h[i])
          : PM.layer === "weight"
            ? `hsl(${Math.round(clamp((reg.w[i] / tgt - 0.4) / 0.8) * 120)},75%,48%)`
            : "rgba(255,255,255,.55)";
    if (f !== last) {
      c.fillStyle = f;
      last = f;
    }
    if (sz > 3.5) {
      c.beginPath();
      c.arc(sx, sy, sz / 2, 0, 6.283);
      c.fill();
    } else c.fillRect(sx - sz / 2, sy - sz / 2, sz, sz);
  }
  if (PM.sel >= 0) {
    const sx = W / 2 + PM.ox + d.x[PM.sel] * s,
      sy = H / 2 + PM.oy - d.y[PM.sel] * s;
    c.strokeStyle = "#fff";
    c.lineWidth = 2;
    c.beginPath();
    c.arc(sx, sy, Math.max(8, sz), 0, 6.283);
    c.stroke();
  }
}
let pmRaf: number;
const pmQueue = () => {
  cancelAnimationFrame(pmRaf);
  pmRaf = requestAnimationFrame(pmDraw);
};
function pmPick(mx: number, my: number) {
  const cv = $("cvHealth"),
    s = PM.scale,
    d = S.data!,
    wx = (mx - cv.width / 2 - PM.ox) / s,
    wy = -(my - cv.height / 2 - PM.oy) / s,
    rr = Math.max(0.4, 14 / s),
    cx = Math.floor(wx / 4),
    cy = Math.floor(wy / 4),
    reach = Math.ceil(rr / 4);
  let best = -1,
    bd = rr * rr;
  for (let a = -reach; a <= reach; a++)
    for (let b = -reach; b <= reach; b++)
      for (const i of PM.idx.get(cx + a + "," + (cy + b)) || []) {
        if (!PM.show[S.reg!.cls[i]]) continue;
        const q = (d.x[i] - wx) ** 2 + (d.y[i] - wy) ** 2;
        if (q < bd) {
          bd = q;
          best = i;
        }
      }
  return best;
}
function showPineapple(i: number) {
  if (!S.data || !S.reg || i < 0 || i >= S.data.x.length) return;
  PM.sel = i;
  const d = S.data!,
    r = S.reg,
    k = r.cls[i],
    lat = S.cur!.lat + d.y[i] / 111320,
    lon = S.cur!.lon + d.x[i] / (111320 * Math.cos((S.cur!.lat * Math.PI) / 180)),
    g = S.model ? growth(S.dap).fruit : 0,
    nd = S.ndvi?.grid
      ? ndAt(
          ((d.x[i] + S.cur!.radius) / (2 * S.cur!.radius)) * (S.ndvi.n - 1),
          ((S.cur!.radius - d.y[i]) / (2 * S.cur!.radius)) * (S.ndvi.n - 1),
        )
      : null;
  $("pmInfo").innerHTML =
    `<div style="border-left:6px solid ${CCOL[k]}"><b>Pineapple #${i} · Class ${CLS[k]}</b><small>${lat.toFixed(6)}, ${lon.toFixed(6)} · ${ZN[(d.x[i] > 0 ? 1 : 0) + (d.y[i] < 0 ? 2 : 0)]} zone</small></div>
    <div><small>Estimated weight at harvest</small><b>${r.w[i].toFixed(2)} kg</b> <small>now ≈ ${(r.w[i] * g).toFixed(2)} kg · volume ≈ ${r.vol[i].toFixed(2)} L</small></div><div><small>Plant health (${escapeHtml(S.hSrc)})</small><b>${Math.round(d.h[i] * 100)}%</b>${nd != null ? `<small>satellite NDVI here: ${nd.toFixed(2)}</small>` : ""}</div>
    <div><small>Suggested action</small>${d.h[i] < 0.55 ? "Inspect this spot: check moisture, roots and nutrition." : TIPS[S.model ? stageOf(S.dap) : "Vegetative"]}</div><div class="note2">Position and class are modelled estimates until measured by camera or drone.</div>`;
  pmQueue();
}
function bindMap() {
  const cv = $("cvHealth");
  const points = new Map<number, PointerEvent>();
  let start: PointerEvent | null = null;
  function transform(k: number, mx = 0, my = 0, dx = 0, dy = 0) {
    if (!S.data) return;
    const min = Math.min(cv.width, cv.height) / (2 * S.rf * 1.08);
    const ns = clamp(PM.scale * k, min, 90),
      kk = ns / PM.scale;
    const rx = cv.width / 2 + S.rf * ns * 0.8,
      ry = cv.height / 2 + S.rf * ns * 0.8;
    PM.ox = clamp(mx - (mx - PM.ox) * kk + dx, -rx, rx);
    PM.oy = clamp(my - (my - PM.oy) * kk + dy, -ry, ry);
    PM.scale = ns;
    pmQueue();
  }
  cv.onkeydown = (e) => {
    switch (e.key) {
      case "ArrowLeft":
        transform(1, 0, 0, 32);
        break;
      case "ArrowRight":
        transform(1, 0, 0, -32);
        break;
      case "ArrowUp":
        transform(1, 0, 0, 0, 32);
        break;
      case "ArrowDown":
        transform(1, 0, 0, 0, -32);
        break;
      case "Enter":
        if (S.data) showPineapple(pmPick(cv.width / 2, cv.height / 2));
        break;
      case "Home":
        $("zFit").click();
        break;
      case "+":
      case "=":
        $("zIn").click();
        break;
      case "-":
        $("zOut").click();
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  cv.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      transform(
        e.deltaY < 0 ? 1.25 : 0.8,
        e.clientX - r.left - cv.width / 2,
        e.clientY - r.top - cv.height / 2,
      );
    },
    { passive: false },
  );
  cv.onpointerdown = (e) => {
    if (e.button !== 0 || points.size >= 2) return;
    start = points.size === 0 ? e : null;
    points.set(e.pointerId, e);
    cv.setPointerCapture(e.pointerId);
  };
  cv.onpointermove = (e) => {
    const prev = points.get(e.pointerId);
    if (!prev) return;
    const other = [...points.values()].find((p) => p.pointerId !== e.pointerId);
    const dx = e.clientX - prev.clientX,
      dy = e.clientY - prev.clientY;
    if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) <= 4) return;
    start = null;
    points.set(e.pointerId, e);
    if (!other) return transform(1, 0, 0, dx, dy);
    const r = cv.getBoundingClientRect();
    const dist = (p: PointerEvent) =>
      Math.max(1, Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY));
    transform(
      dist(e) / dist(prev),
      (prev.clientX + other.clientX) / 2 - r.left - cv.width / 2,
      (prev.clientY + other.clientY) / 2 - r.top - cv.height / 2,
      dx / 2,
      dy / 2,
    );
  };
  cv.onpointerup = (e) => {
    if (start?.pointerId === e.pointerId && S.data) {
      const r = cv.getBoundingClientRect();
      showPineapple(pmPick(e.clientX - r.left, e.clientY - r.top));
    }
    start = null;
    points.delete(e.pointerId);
  };
  cv.onlostpointercapture = cv.onpointercancel = (e) => {
    points.delete(e.pointerId);
    start = null;
  };
  $("zIn").onclick = () => transform(1.4);
  $("zOut").onclick = () => transform(0.7);
  $("zFit").onclick = () => {
    PM.fit = false;
    pmQueue();
  };
  new ResizeObserver(pmQueue).observe(cv);
}
bindMap();
$$<HTMLInputElement>("input[name=lay]").forEach(
  (r) =>
    (r.onchange = () => {
      PM.layer = r.value;
      pmQueue();
    }),
);
function renderHealthSide() {
  if (!S.stats) return;
  const st = S.stats;
  $("legend").innerHTML = CLS.map(
    (c, i) =>
      `<label><input type="checkbox" data-c="${i}" ${PM.show[i] ? "checked" : ""}><span class="cl" style="background:${CCOL[i]}"></span>Class ${c} · ${fmt((st.c[i] / st.n) * 100)}%</label>`,
  ).join("");
  $$<HTMLInputElement>("#legend input").forEach(
    (el) =>
      (el.onchange = () => {
        PM.show[Number(el.dataset.c)] = el.checked ? 1 : 0;
        pmQueue();
      }),
  );
  const b = econBase();
  $("quality").innerHTML =
    CLS.map(
      (c, i) =>
        `<div>Class ${c}: <b data-roll="class-${c}">${fmt((st.c[i] / st.n) * 100)}%</b> · <span data-roll="class-${c}-t">${fmt(b.kg[i] / 1000, 1)} t</span></div><div class="bar"><i style="width:${(st.c[i] / st.n) * 100}%;background:${CCOL[i]}"></i></div>`,
    ).join("") +
    `<p class="note2">Whole-field estimate: ${fmt(b.plants)} bearing plants · ${fmt(b.totalKg / 1000, 1)} t. Class rules: A ≥ 85% of target weight and health ≥ 70%; B ≥ 70%; C ≥ 50%; D below.</p>`;
  rollAll($("quality"));
}
function renderNdviInfo(state?: string) {
  const sc = S.ndvi?.scenes || [];
  $("ndviInfo").innerHTML =
    state === "loading"
      ? '<div class="sev-info">Fetching Sentinel-2 scenes…</div>'
      : S.ndvi
        ? `<div class="sev-ok"><b>Measured: ${escapeHtml(S.ndvi.date)}</b><small>Mean NDVI ${sc[0]?.mean ?? "–"} · 10 m resolution</small></div>${sc
            .slice(1)
            .map((x) => `<div><small>${escapeHtml(x.date)}</small><b>NDVI ${escapeHtml(x.mean)}</b></div>`)
            .join("")}`
        : `<div class="sev-med"><b>Using simulated health</b><small>${escapeHtml(S.ndviErr || "No satellite data yet")}</small></div>`;
}
export { pmReset, pmIndex, pmQueue, showPineapple, renderHealthSide, renderNdviInfo, PM };
