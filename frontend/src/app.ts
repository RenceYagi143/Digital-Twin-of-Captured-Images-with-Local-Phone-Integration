import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import iconUrl from "leaflet/dist/images/marker-icon.png";
import iconRetinaUrl from "leaflet/dist/images/marker-icon-2x.png";
import shadowUrl from "leaflet/dist/images/marker-shadow.png";
import {
  CLS,
  CCOL,
  attach,
  setGrowth,
  setStage,
  setSun,
  setPickHandler,
  setDetail,
  setColorMode,
  setVisible,
  setView,
  snapshot,
  clearTwin,
  loadTwin,
} from "./viewer";
import {
  S,
  CFG,
  ZN,
  TIPS,
  STAGES,
  SCEN,
  iso,
  fmt,
  peso,
  saveCfg,
  validSetting,
  applyHealth,
  buildRegistry,
  calc,
  dateAt,
  econ,
  econBase,
  growth,
  stageOf,
  wxFallback,
  type WeatherDay,
  type Field,
  type Job,
  type Place,
  type Satellite,
  type Forecast,
} from "./models";
import { $, $$, api, toast, message, escapeHtml, cssVar } from "./dom";
import { resetRoll, rollAll, rollNumber } from "./countUp";
import { renderMarket } from "./market";
import { showMarketBrief } from "./marketBrief";
import { showPricePulse } from "./pricePulse";
import { PM, pmIndex, pmQueue, pmReset, renderHealthSide, renderNdviInfo, showPineapple } from "./health";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = () => $("topbar").classList.toggle("on", !!(S.job || S.opening || booting));
const countTo = (el: HTMLElement, to: number, suffix = "") =>
  rollNumber(el, fmt(to) + suffix, el.id);
let booting = true;

// ---- routing ----
const pages = ["home", "dashboard", "twin", "phenology", "health", "market", "fields"];
let lastPage = "";

// Segmented-control thumb: it spans the old and new tab, then contracts into
// place so it reads as a rubber band stretching across the gap.
const navThumb = document.querySelector<HTMLElement>("#links .thumb");
let thumbFrame = 0;
// The transition runs on the main thread, so starting it while a navigation is
// still doing synchronous page setup (attaching the 3D viewer, drawing charts)
// strands it halfway across the tabs. Coalesce moves into the next frame so the
// animation only starts once that work is done.
function scheduleThumb(animate = true) {
  cancelAnimationFrame(thumbFrame);
  thumbFrame = requestAnimationFrame(() => {
    thumbFrame = 0;
    moveThumb(animate);
  });
}
// The rendered position, not the last target: a move can start while the
// previous transition is still in flight (or was frozen by a long task), and
// the rubber band must stretch from where the thumb actually is.
function thumbGeometry(): { left: number; width: number } | null {
  if (!navThumb) return null;
  const cs = getComputedStyle(navThumb);
  const left = parseFloat(cs.left);
  const width = parseFloat(cs.width);
  return Number.isFinite(left) && Number.isFinite(width) ? { left, width } : null;
}
function moveThumb(animate = true) {
  const active = document.querySelector<HTMLAnchorElement>("#nav .links a.on");
  if (!navThumb || !active) return;
  const box = active.parentElement!.getBoundingClientRect();
  const r = active.getBoundingClientRect();
  if (!r.width) return; // collapsed into the mobile menu
  const pad = 8;
  const left = r.left - box.left - pad;
  const width = r.width + pad * 2;
  const settle = () => {
    navThumb.style.left = `${left}px`;
    navThumb.style.width = `${width}px`;
  };
  const from = thumbGeometry();
  if (!animate || !from) {
    navThumb.style.transition = "none";
    settle();
    void navThumb.offsetWidth;
    navThumb.style.transition = "";
    return;
  }
  const lo = Math.min(from.left, left);
  const hi = Math.max(from.left + from.width, left + width);
  navThumb.style.transition = "none";
  navThumb.style.left = `${lo}px`;
  navThumb.style.width = `${hi - lo}px`;
  void navThumb.offsetWidth;
  navThumb.style.transition = "";
  settle();
}
addEventListener("resize", () => scheduleThumb(false));
if (document.fonts) document.fonts.ready.then(() => scheduleThumb(false));

function route(fromNav = false) {
  const key = location.hash.slice(1);
  let p = pages.includes(key) ? key : "home";
  const loadingField = !S.cur && (booting || S.opening !== null);
  const loading = loadingField && !["home", "fields", "market"].includes(p);
  if (!loading && !S.cur && ["twin", "phenology", "health"].includes(p)) {
    p = "fields";
    if (fromNav) toast("Create or open a field first.");
  }
  if (p !== "phenology") pause();
  if (p !== "phenology" && $("cfgDlg").open) $("cfgDlg").close();
  $("fieldLoading").hidden = !loading;
  $$(".page").forEach((s) => (s.hidden = loading || s.id !== p));
  // The phone tab bar mirrors the primary navigation; the two routes in the
  // More sheet light up the More tab instead.
  $$<HTMLAnchorElement>("#nav .links a, #bottomNav a").forEach((a) => {
    const active = a.hash === "#" + p;
    a.classList.toggle("on", active);
    if (active) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  document
    .getElementById("moreBtn")
    ?.classList.toggle("on", p === "phenology" || p === "fields");
  scheduleThumb(lastPage !== "");
  document.body.dataset.page = p;
  // Entering a different page starts its readouts from zero so the rolling
  // number animation replays instead of showing the last session's values.
  const pageChanged = p !== lastPage;
  if (pageChanged) {
    lastPage = p;
    resetRoll();
    lastKey = "";
  }
  if (p === "market") {
    $("marketModel").hidden = !S.cur;
    $("marketPrompt").hidden = !!S.cur || loadingField;
    showMarketBrief();
  }
  if (p === "dashboard") showPricePulse();
  if (!loading) {
    if (p === "twin") attach($("slotTwin"));
    if (p === "phenology") attach($("slotPheno"));
    if (p === "fields") initMap();
    redraw();
    // The example readings in the hero are static markup, so nothing in
    // redraw() re-rolls them; do it on each entry to Home.
    if (pageChanged && p === "home") rollAll($("home"));
  }
  if (fromNav) window.scrollTo(0, 0);
  window.dispatchEvent(new Event("pagechange"));
}
addEventListener("hashchange", () => route(true));
new ResizeObserver(drawDash).observe($("cvDash"));

// ---- map & generation ----
let map: L.Map, marker: L.Marker, circle: L.Circle, pin: L.LatLng;
const icon = L.icon({
  iconUrl,
  iconRetinaUrl,
  shadowUrl,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  shadowSize: [41, 41],
});
function place(coords: L.LatLng) {
  const ll = coords.wrap();
  pin = ll;
  marker ? marker.setLatLng(ll) : (marker = L.marker(ll, { icon }).addTo(map));
  const r = +$("radius").value;
  circle
    ? circle.setLatLng(ll).setRadius(r)
    : (circle = L.circle(ll, { radius: r, color: cssVar("--accent", "#1f6b3a"), fillColor: "#ffc531", fillOpacity: 0.25 }).addTo(
        map,
      ));
  $("go").disabled = !!S.job;
  $("hint").textContent = `Pinned ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
}
function initMap() {
  if (!map) {
    map = L.map("map").setView(S.cur ? [S.cur.lat, S.cur.lon] : [8.37, 124.86], S.cur ? 15 : 12);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap contributors",
    }).addTo(map);
    map.on("click", (e) => place(e.latlng));
    $("map").setAttribute("aria-label", "Field map. Pan with arrow keys and press Enter to pin the centre.");
    map.on("keydown", (e) => {
      if (e.originalEvent.key === "Enter" && e.originalEvent.target === $("map")) place(map.getCenter());
    });
  }
  setTimeout(() => map.invalidateSize(), 60);
}
$("radius").onchange = () => {
  if (pin) place(pin);
};
async function search() {
  const q = $("q").value.trim();
  if (!q || $("search").disabled) return;
  $("search").disabled = true;
  try {
    const coords = q.match(/^([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)$/);
    const r = coords
      ? [{ lat: coords[1], lon: coords[2] }]
      : await api<{ lat: string; lon: string }[]>(
          "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + encodeURIComponent(q),
        );
    if (!r.length || Math.abs(+r[0].lat) > 90 || Math.abs(+r[0].lon) > 180)
      return toast("No place found for “" + q + "”", "error");
    const ll = L.latLng(+r[0].lat, +r[0].lon);
    map.setView(ll, 16);
    place(ll);
  } catch {
    toast("Place search failed. Check your connection, or enter latitude, longitude.", "error");
  } finally {
    $("search").disabled = false;
  }
}
$("search").onclick = search;
$("q").onkeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    search();
  }
};
function showProg(st: Job, ms: number) {
  $("prog").hidden = false;
  $("cancel").hidden = st.status !== "running";
  $("prog").classList.toggle("err", st.status === "error");
  $("progBar").style.width = Math.round((st.progress || 0) * 100) + "%";
  $("progMsg").textContent = st.message || "";
  $("progTime").textContent =
    st.status === "running" ? `${Math.round(ms / 1000)} s elapsed. Usually 30–90 s` : "";
}
let jobSequence = 0;
async function generate() {
  if (!pin || S.job) return;
  const request = ++jobSequence;
  const radius = +$("radius").value,
    t0 = Date.now();
  S.job = "starting";
  $("go").disabled = true;
  busy();
  showProg({ status: "running", progress: 0.02, message: "Contacting the server…" }, 0);
  try {
    const { job } = await api<{ job: string }>("/api/twin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat: pin.lat, lon: pin.lng, radius, name: $("fname").value }),
    });
    if (request !== jobSequence) return;
    S.job = job;
    while (request === jobSequence) {
      await sleep(1000);
      if (request !== jobSequence) return;
      const st = await api<Job>("/api/twin/" + job);
      if (request !== jobSequence) return;
      showProg(st, Date.now() - t0);
      if (st.status === "running") continue;
      if (st.status === "error" || !st.field) throw new Error(st.message);
      $("prog").hidden = true;
      await loadFields();
      if (await openField(st.field.id)) {
        toast("Your 3D twin is ready", "ok");
        location.hash = "#twin";
      }
      break;
    }
  } catch (e) {
    if (request !== jobSequence) return;
    showProg({ status: "error", progress: 0, message: "Failed: " + message(e) }, 0);
    toast(message(e), "error");
  } finally {
    if (request === jobSequence) {
      S.job = null;
      busy();
      $("go").disabled = !pin;
    }
  }
}
$("go").onclick = generate;
$("cancel").onclick = () => {
  jobSequence++;
  S.job = null;
  $("prog").hidden = true;
  busy();
  $("go").disabled = !pin;
  toast("Stopped waiting. The server may still finish. Check Saved fields.");
};

// ---- fields ----
let listRequest = 0;
async function loadFields() {
  const request = ++listRequest;
  try {
    const fields = await api<Field[]>("/api/fields");
    if (request !== listRequest) return;
    S.fields = fields;
  } catch (e) {
    if (request !== listRequest) return;
    toast("Could not reach the server: " + message(e), "error");
  }
  renderFields();
}
function renderFields() {
  const sel = $("fieldSel");
  sel.hidden = !S.fields.length;
  sel.disabled = !!S.opening;
  sel.replaceChildren(
    ...S.fields.map((f) => new Option(f.name, f.id, false, (S.opening ?? S.cur?.id) === f.id)),
  );
  $("fieldList").innerHTML = S.fields.length
    ? S.fields
        .map(
          (
            f,
          ) => `<div class="fcard ${S.cur?.id === f.id ? "on" : ""}"><span><b>${escapeHtml(f.name)}</b><small>${escapeHtml(f.radius)} m · ${escapeHtml(f.buildings)} buildings · ${escapeHtml(f.trees)} trees</small></span>
    <span><button class="btn deep" data-open="${escapeHtml(f.id)}">Open</button> <button class="btn line" aria-label="Delete ${escapeHtml(f.name)}" data-del="${escapeHtml(f.id)}">✕</button></span></div>`,
        )
        .join("")
    : '<div class="mute">No saved fields yet.</div>';
  $$<HTMLButtonElement>("[data-open],[data-del]").forEach((b) => (b.disabled = !!S.opening));
  $$("[data-open]").forEach(
    (b) =>
      (b.onclick = async () => {
        if (await openField(b.dataset.open!)) location.hash = "#twin";
      }),
  );
  $$("[data-del]").forEach(
    (b) =>
      (b.onclick = async () => {
        if (!confirm("Delete this field and its 3D twin?")) return;
        const id = b.dataset.del!;
        try {
          await api("/api/fields/" + encodeURIComponent(id), { method: "DELETE" });
          if (S.cur?.id === id) {
            resetField();
            remember(null);
          }
          S.fields = S.fields.filter((f) => f.id !== id);
          await loadFields();
          if (!S.cur && S.fields[0]) await openField(S.fields[0].id);
          else route();
        } catch (e) {
          toast(message(e), "error");
        }
      }),
  );
}
function remember(id: string | null) {
  try {
    if (id) localStorage.setItem("pt_cur", id);
    else localStorage.removeItem("pt_cur");
  } catch {
    /* session only */
  }
}
$("fieldSel").onchange = () => openField($("fieldSel").value);
function resetField() {
  pause();
  cancelAnimationFrame(raf2);
  clearTwin();
  pmReset();
  S.cur = S.data = S.stats = S.reg = S.model = S.ndvi = S.live = null;
  S.places = [];
  S.wx = [];
  S.wxSrc = "";
  S.ndviErr = undefined;
  $("vtitle").textContent = "";
  $("empty").hidden = false;
}
async function openField(id: string): Promise<boolean> {
  const meta = S.fields.find((f) => f.id === id);
  if (!meta || S.opening) return false;
  S.opening = id;
  resetField();
  busy();
  renderFields();
  route();
  try {
    S.data = await loadTwin(
      `/storage/fields/${id}/twin.glb`,
      `/storage/fields/${id}/plants.json`,
      meta.radius,
    );
    S.cur = meta;
    remember(id);
    S.rf = 1;
    for (let i = 0; i < S.data.x.length; i++)
      S.rf = Math.max(S.rf, Math.abs(S.data.x[i]), Math.abs(S.data.y[i]));
    pmIndex();
    S.hSrc = "simulated";
    $("empty").hidden = true;
    $("vtitle").textContent = `${meta.name} · ${S.data.x.length.toLocaleString()} plants shown`;
    loadWeatherSeries();
    loadNdvi();
    loadPlaces();
    loadLive();
    return true;
  } catch (e) {
    resetField();
    $("empty").textContent = "Could not load this field's 3D twin: " + message(e);
    toast($("empty").textContent, "error");
    return false;
  } finally {
    S.opening = null;
    busy();
    renderFields();
    route();
  }
}

let weatherRequest = 0;
async function loadWeatherSeries() {
  if (!S.cur) return;
  const data = S.data,
    request = ++weatherRequest;
  S.wx = wxFallback();
  S.wxSrc = "Using 26 °C average while weather loads";
  S.dap = -1;
  recalc();
  try {
    const j = await api<{ days: WeatherDay[] }>(
      `/api/weather?lat=${S.cur.lat}&lon=${S.cur.lon}&plant=${CFG.plant}`,
    );
    if (S.data !== data || request !== weatherRequest) return;
    if (!j.days?.length) throw new Error("No weather data");
    S.wx = j.days;
    S.wxSrc = "observed → forecast → climate average";
  } catch {
    if (S.data !== data || request !== weatherRequest) return;
    S.wxSrc = "FALLBACK 26 °C average (weather service unreachable)";
  }
  recalc();
}
function recalc() {
  if (!S.wx.length) return;
  const sc = SCEN[S.scen];
  S.model = calc(sc.shift);
  S.early = calc(sc.shift + 1.5).harv;
  S.late = calc(sc.shift - 1.5).harv;
  const t = iso(Date.now());
  S.todayIdx = S.wx.findIndex((w) => w.date >= t);
  if (S.todayIdx < 0) S.todayIdx = S.wx.length - 1;
  S.max = Math.min(S.wx.length - 1, (S.model.harv > 0 ? S.model.harv : S.wx.length - 1) + 45);
  $("dap").max = String(S.max);
  if (S.dap < 0 || S.dap > S.max) S.dap = Math.min(S.todayIdx, S.max);
  $("dap").value = String(S.dap);
  setGrowth(growth, S.dap);
  setSun(S.cur?.lat ?? 8, new Date(S.wx[S.dap].date));
  buildRegistry();
  redraw();
}
async function loadNdvi() {
  if (!S.cur) return;
  const id = S.cur.id,
    data = S.data;
  renderNdviInfo("loading");
  try {
    const j = await api<Satellite>("/api/ndvi/" + id);
    if (S.data !== data) return;
    if (j.grid && (
      !Number.isInteger(j.n) || j.n < 2 || !Array.isArray(j.grid) ||
      j.grid.length !== j.n || !j.grid.every((row) =>
        Array.isArray(row) && row.length === j.n &&
        row.every((value) => value === null || Number.isFinite(value))) ||
      !Array.isArray(j.scenes) || !j.scenes.every((scene) => scene && Number.isFinite(scene.mean))
    )) {
      throw new Error("Invalid satellite grid");
    }
    S.ndvi = j.grid ? j : null;
    S.ndviErr = j.error;
    if (S.ndvi) {
      applyHealth();
      buildRegistry();
    }
  } catch (e) {
    if (S.data !== data) return;
    S.ndvi = null;
    S.ndviErr = message(e);
  }
  renderNdviInfo();
  redraw();
}
async function loadPlaces() {
  if (!S.cur) return;
  const data = S.data;
  try {
    const j = await api<{ places: Place[] }>(`/api/market/places?lat=${S.cur.lat}&lon=${S.cur.lon}`);
    if (S.data !== data) return;
    S.places = j.places;
  } catch {
    if (S.data !== data) return;
    S.places = [];
  }
  redraw();
}
async function loadLive() {
  if (!S.cur) return;
  const data = S.data;
  try {
    const j = await api<Forecast>(
      `https://api.open-meteo.com/v1/forecast?latitude=${S.cur.lat}&longitude=${S.cur.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,wind_speed_10m,cloud_cover&hourly=soil_moisture_1_to_3cm,soil_temperature_0cm&daily=precipitation_sum,temperature_2m_max,uv_index_max&forecast_days=7&timezone=auto`,
    );
    if (S.data !== data) return;
    const c = j.current,
      hi = Math.max(
        0,
        j.hourly.time.findIndex((t) => t >= c.time.slice(0, 13) + ":00"),
      );
    S.live = {
      t: c.temperature_2m,
      feels: c.apparent_temperature,
      rh: c.relative_humidity_2m,
      p: c.precipitation,
      wind: c.wind_speed_10m,
      cloud: c.cloud_cover,
      soil: j.hourly.soil_moisture_1_to_3cm?.[hi] ?? null,
      soilT: j.hourly.soil_temperature_0cm?.[hi] ?? null,
      uv: j.daily.uv_index_max?.[0] ?? null,
      rain3: j.daily.precipitation_sum.slice(0, 3).reduce((x, y) => x + y, 0),
      at: c.time.slice(11, 16),
      daily: j.daily,
    };
  } catch {
    if (S.data !== data) return;
    S.live = null;
  }
  redraw();
}
function renderWxBar() {
  const w = S.live,
    sm = w?.soil,
    sl = sm == null ? "" : sm < 0.2 ? "dry" : sm < 0.4 ? "moist" : "wet";
  $("wxUpd").textContent = w ? `Updated ${w.at} · refreshes every 10 min · Open-Meteo` : "";
  $("wxTiles").innerHTML = w
    ? [
        ["Temperature", w.t + "°C", "feels like " + w.feels + "°"],
        ["Humidity", w.rh + "%", ""],
        ["Rain now", w.p + " mm", "next 3 days " + fmt(w.rain3) + " mm"],
        ["Wind", w.wind + " km/h", ""],
        ["Cloud cover", w.cloud + "%", ""],
        ["UV index", w.uv ?? "–", "today's max"],
        ["Soil moisture", sm == null ? "n/a" : fmt(sm * 100) + "%", sl],
        ["Soil temp", w.soilT == null ? "n/a" : w.soilT + "°C", "surface"],
      ]
        .map(([k, v, x]) => `<div class="wt"><small>${escapeHtml(k)}</small><b data-roll="${escapeHtml(k)}">${escapeHtml(v)}</b><em>${escapeHtml(x)}</em></div>`)
        .join("")
    : '<div class="mute">Live weather unavailable. Check your connection.</div>';
  rollAll($("wxTiles"));
}

// ---- alerts, plan, confidence ----
function alerts() {
  const a: { sev: string; t: string; r: string }[] = [],
    z = S.stats!.zones,
    m = S.model;
  z.forEach((o, i) => {
    if (o.h < 0.65)
      a.push({
        sev: o.h < 0.5 ? "high" : "med",
        t: `Stress in ${ZN[i]} zone (${Math.round(o.h * 100)}% health)`,
        r: "Inspect on foot; check irrigation uniformity and apply foliar nutrients if leaves are yellowing.",
      });
  });
  if (m) {
    const t = S.todayIdx,
      rain14 = S.wx.slice(Math.max(0, t - 14), t + 1).reduce((x, w) => x + w.rain, 0),
      next3 = S.wx.slice(t + 1, t + 4).reduce((x, w) => x + w.rain, 0),
      t7 = S.wx.slice(Math.max(0, t - 6), t + 1),
      avgT = t7.reduce((x, w) => x + w.t, 0) / t7.length,
      stg = stageOf(S.dap);
    if (rain14 < 20)
      a.push({
        sev: "med",
        t: `Dry spell: ${fmt(rain14)} mm in 14 days`,
        r: "Irrigate 8–10 mm or mulch to keep plants from stalling.",
      });
    if (next3 > 100)
      a.push({
        sev: "high",
        t: `Heavy rain forecast: ${fmt(next3)} mm in 3 days`,
        r: "Check drainage, delay fertilizer, watch for root and heart rot.",
      });
    if (avgT < 19)
      a.push({
        sev: "med",
        t: `Cool week (${avgT.toFixed(1)} °C average)`,
        r: "Growth slows; the harvest date may move later.",
      });
    if (avgT > 30 && stg === STAGES[3])
      a.push({
        sev: "med",
        t: "Hot weather during fruit development",
        r: "Sunburn risk: protect exposed fruit.",
      });
  }
  if (!a.length) a.push({ sev: "ok", t: "No problems detected", r: "Keep the current schedule." });
  if (m) a.push({ sev: "info", t: `Stage: ${stageOf(S.dap)}`, r: TIPS[stageOf(S.dap)] });
  return a;
}
const arow = (a: ReturnType<typeof alerts>[number]) =>
  `<div class="sev-${a.sev}"><b>${a.t}</b><small>→ ${a.r}</small></div>`;

// ---- phenology page ----
function renderPheno() {
  if (!S.model) {
    $("fc").innerHTML = '<div class="sev-info">Loading real weather for this field…</div>';
    return;
  }
  const m = S.model,
    st = stageOf(S.dap),
    si = STAGES.indexOf(st),
    b = S.stats ? econBase() : null;
  $("timeline").innerHTML = STAGES.map(
    (n, i) => `<div class="${i === si ? "on" : i < si ? "past" : ""}">${n}</div>`,
  ).join("");
  $("wxSrc").textContent = S.wxSrc;
  $("dapLbl").textContent = `${new Date(S.wx[S.dap].date).toDateString().slice(4)} · ${st}`;
  const tk = (i: number, l: string, c?: string) =>
    i > 0 && i <= S.max ? `<i class="${c || ""}" data-l="${l}" style="left:${(i / S.max) * 100}%"></i>` : "";
  $("ticks").innerHTML =
    tk(m.force, "Flower") + tk(m.fruit, "Fruit") + tk(m.harv, "Harvest") + tk(S.todayIdx, "", "t");
  const dh = m.harv > 0 ? m.harv - S.todayIdx : null;
  $("fc").innerHTML = [
    [
      "Harvest date",
      dateAt(m.harv) +
        (S.early > 0 && S.late > 0 ? ` <small>(${dateAt(S.early)} – ${dateAt(S.late)})</small>` : ""),
    ],
    ["Days to harvest (from today)", dh == null ? "beyond horizon" : Math.max(0, dh)],
    ["Stage today", stageOf(S.todayIdx)],
    ["Heat units", `${fmt(m.gdd[S.dap])} of ${fmt(m.gH)} GDD`],
    ["Est. yield", b ? fmt(b.totalKg / 1000 / b.area, 1) + " t/ha" : "–"],
    [
      "Avg fruit weight",
      b && b.plants && CFG.mk.loss < 100
        ? (b.totalKg / (b.plants * (1 - CFG.mk.loss / 100))).toFixed(2) + " kg"
        : "–",
    ],
  ]
    .map(([k, v]) => {
      const text = String(v);
      const label = escapeHtml(k);
      return `<div><small>${label}</small>${/^\d/.test(text) ? `<b data-roll="${label}">${text}</b>` : `<b>${text}</b>`}</div>`;
    })
    .join("");
  rollAll($("fc"));
  const mx = Math.max(m.gH, ...m.gdd),
    pts = m.gdd
      .filter((_, i) => i % 6 === 0)
      .map((g, i) => `${((i * 6) / (m.gdd.length - 1)) * 290 + 5},${112 - (g / mx) * 100}`)
      .join(" "),
    X = (S.dap / (m.gdd.length - 1)) * 290 + 5;
  $("gddChart").innerHTML =
    `<polyline fill="none" stroke="#3f9a4a" stroke-width="2.5" points="${pts}"/><line x1="5" x2="295" y1="${112 - (m.gF / mx) * 100}" y2="${112 - (m.gF / mx) * 100}" stroke="#ffc531" stroke-dasharray="3"/><line x1="5" x2="295" y1="${112 - (m.gH / mx) * 100}" y2="${112 - (m.gH / mx) * 100}" stroke="#ff6b4a" stroke-dasharray="3"/><line x1="${X}" x2="${X}" y1="5" y2="115" stroke="${cssVar("--ink", "#1a1a18")}"/><text x="8" y="${108 - (m.gF / mx) * 100}" font-size="8" fill="#b9831a">forcing</text><text x="8" y="${108 - (m.gH / mx) * 100}" font-size="8" fill="#d6452a">harvest</text>`;
}
function renderCfg() {
  const f = [
    ["plant", "Planting date", "date"],
    ["force", "Forcing date (optional)", "date"],
    ["base", "Base temperature °C", "number"],
    ["gddForce", "Heat units to forcing", "number"],
    ["gddHarv", "Heat units forcing → harvest", "number"],
    ["target", "Target fruit weight kg", "number"],
    ["calib", "Measured avg weight kg (calibrate)", "number"],
  ] as const;
  $("cfg").innerHTML =
    f
      .map(
        ([k, l, t]) =>
          `<label>${l}<input data-c="${k}" type="${t}" step="any" value="${CFG[k] ?? ""}"></label>`,
      )
      .join("") +
    '<p class="note2">Defaults are starting values for pineapple. Calibrate them with your own planting and forcing records and measured fruit weights.</p>';
  $$<HTMLInputElement>("#cfg input").forEach(
    (el) =>
      (el.onchange = () => {
        const key = el.dataset.c as keyof typeof CFG;
        const value = el.type === "date" ? el.value : el.valueAsNumber;
        if (!validSetting(key, value)) {
          el.value = String(CFG[key]);
          el.setCustomValidity(
            key === "gddHarv" ? "Use more than 250 heat units." : "Enter a valid value for this setting.",
          );
          el.reportValidity();
          el.setCustomValidity("");
          return;
        }
        Object.assign(CFG, { [key]: value });
        saveCfg();
        if (key === "plant") loadWeatherSeries();
        else recalc();
      }),
  );
}
function setDap(d: number) {
  S.dap = d;
  $("dap").value = String(d);
  renderPheno();
  cancelAnimationFrame(raf2);
  raf2 = requestAnimationFrame(() => {
    setStage(S.dap);
    if (S.cur) setSun(S.cur.lat, new Date(S.wx[S.dap].date));
    renderAll();
  });
}
let raf2: number;
$("dap").oninput = () => {
  pause();
  setDap(+$("dap").value);
};
$("today").onclick = () => {
  pause();
  setDap(Math.min(S.todayIdx, S.max));
};
$("scen").onchange = () => {
  S.scen = $("scen").value as keyof typeof SCEN;
  recalc();
};
function pause() {
  if (S.play !== null) clearInterval(S.play);
  S.play = null;
  $("play").textContent = "▶";
  $("play").setAttribute("aria-label", "Play growth timeline");
}
$("play").onclick = () => {
  if (S.play !== null) return pause();
  if (!S.model) return;
  if (S.dap >= S.max) setDap(0);
  $("play").textContent = "⏸";
  $("play").setAttribute("aria-label", "Pause growth timeline");
  S.play = window.setInterval(() => {
    if (S.dap >= S.max) return pause();
    setDap(Math.min(S.max, S.dap + 3));
  }, 70);
};
// ---- dashboard & panels ----
const ring = (p: number) => {
  const c = 2 * Math.PI * 30,
    k = p > 75 ? "#3f9a4a" : p > 55 ? "#e6a912" : "#ff6b4a";
  return `<div class="ring"><svg viewBox="0 0 74 74"><circle cx="37" cy="37" r="30" fill="none" stroke="${cssVar("--line", "#e4e4df")}" stroke-width="8"/><circle cx="37" cy="37" r="30" fill="none" stroke="${k}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(c * p) / 100} ${c}" transform="rotate(-90 37 37)"/></svg><b class="num" data-roll="health">${p}%</b></div>`;
};
let lastKey = "";
function renderAll() {
  const has = !!(S.cur && S.stats);
  $("dashEmpty").hidden = has;
  $("dashFull").hidden = !has;
  if (!S.cur || !S.stats) {
    $("alertCount").textContent = "0";
    return;
  }
  const st = S.stats,
    al = alerts(),
    real = al.filter((a) => a.sev === "high" || a.sev === "med").length,
    b = econBase(),
    e = econ(b),
    m = S.model,
    dh = m && m.harv > 0 ? Math.max(0, m.harv - S.todayIdx) : null;
  $("dashTitle").textContent = S.cur.name;
  $("dashSub").textContent =
    `${S.cur.lat.toFixed(4)}, ${S.cur.lon.toFixed(4)} · ${S.cur.radius} m radius · ${m ? stageOf(S.dap) + " · " : ""}${fmt(b.plants)} bearing plants (${fmt(b.area, 1)} ha)`;
  $("kHealth").innerHTML = ring(Math.round(st.avg * 100));
  rollAll($("kHealth"));
  $("kHealthSrc").textContent = S.hSrc.startsWith("satellite") ? "measured" : "simulated";
  $("alertCount").textContent = String(real);
  $("kDaysSub").textContent =
    m && S.early > 0 && S.late > 0 ? `${dateAt(S.early)} – ${dateAt(S.late)}` : m ? "" : "loading weather…";
  $("kTonsSub").textContent = `${fmt(((st.c[0] + st.c[1]) / st.n) * 100)}% Class A–B · ${fmt(b.area, 1)} ha`;
  $("kRoiSub").textContent = `profit ${peso(e.profit)}`;
  const key = [S.cur.id, dh, Math.round(b.totalKg), Math.round(e.roi), real].join("|");
  if (key !== lastKey) {
    lastKey = key;
    dh == null ? ($("kDays").textContent = "–") : countTo($("kDays"), dh);
    countTo($("kTons"), b.totalKg / 1000, " t");
    countTo($("kRoi"), e.roi, "%");
  }
  $("alertList").innerHTML = $("probList").innerHTML = al.map(arow).join("");
  $("plan").innerHTML =
    `<table class="mkt"><tr><th>Zone</th><th class="n">Class A</th><th class="n">Est. tons</th><th class="n">Pick order</th></tr>${st.zones
      .map((z, i) => ({ z, i }))
      .sort((p, q) => q.z.a - p.z.a)
      .map(
        ({ z, i }, k) =>
          `<tr><td>${ZN[i]}</td><td class="n">${fmt(z.a)}%</td><td class="n">${fmt(((z.kg * b.plants) / st.n / 1000) * (1 - CFG.mk.loss / 100), 1)}</td><td class="n">${k + 1}</td></tr>`,
      )
      .join(
        "",
      )}</table><p class="note2">Harvest zones with the highest Class A share first. Harvest window: ${m ? dateAt(S.early) + " – " + dateAt(S.late) : "pending weather data"}.</p>`;
  $("conf").innerHTML = [
    ["Terrain & imagery", "Measured: AWS elevation tiles + Esri satellite", "ok"],
    ["Weather & forecast", S.wxSrc || "loading…", S.wxSrc.startsWith("FALLBACK") ? "med" : "ok"],
    [
      "Crop vigour",
      S.hSrc.startsWith("satellite") ? "Measured: " + S.hSrc : "Simulated (satellite data not available yet)",
      S.hSrc.startsWith("satellite") ? "ok" : "med",
    ],
    [
      "Growth stage & harvest date",
      "Modelled from heat units (thresholds are defaults to calibrate)",
      "info",
    ],
    [
      "Each pineapple's position, class and weight",
      "Modelled on the satellite-detected crop; not individually measured",
      "info",
    ],
    ["Prices & costs", "Editable assumptions anchored to PSA and Del Monte plantation data", "info"],
  ]
    .map(([a, b2, s]) => `<div class="sev-${s}"><b>${a}</b><small>${escapeHtml(b2)}</small></div>`)
    .join("");
  $("zones").innerHTML = st.zones
    .map(
      (z, i) =>
        `<div class="sev-${z.h < 0.5 ? "high" : z.h < 0.65 ? "med" : "ok"}"><b>${ZN[i]}</b><small>${Math.round(z.h * 100)}% health · ${fmt(z.a)}% Class A</small></div>`,
    )
    .join("");
  const w = S.live,
    soil = w?.soil != null ? (w.soil * 100).toFixed(0) + " %" : "n/a";
  $("live").innerHTML = w
    ? [
        ["Temperature", w.t + " °C"],
        ["Humidity", w.rh + " %"],
        ["Rain now", w.p + " mm"],
        ["Soil moisture (model)", soil],
        ["Crop vigour (NDVI mean)", S.ndvi ? (S.ndvi.scenes[0]?.mean ?? "–") : "simulated"],
      ]
        .map(([k, v]) => `<div><small>${escapeHtml(k)}</small><b data-roll="${escapeHtml(k)}">${escapeHtml(v)}</b></div>`)
        .join("")
    : '<div class="mute">Weather unavailable</div>';
  rollAll($("live"));
  $("weather").innerHTML = w
    ? w.daily.time
        .map(
          (t, i) =>
            `<div><small>${new Date(t).toDateString().slice(0, 10)}</small><br><b>${escapeHtml(w.daily.temperature_2m_max[i])}°</b><br><small>${escapeHtml(w.daily.precipitation_sum[i])} mm</small></div>`,
        )
        .join("")
    : '<span class="mute">Weather unavailable</span>';
}
function drawDash() {
  const cv = $("cvDash");
  if (!S.data || !S.reg || !cv.clientWidth) return;
  const W = (cv.width = cv.clientWidth),
    H = (cv.height = cv.clientHeight),
    s = Math.min(W, H) / (2 * S.rf * 1.05),
    c = cv.getContext("2d")!,
    d = S.data;
  c.fillStyle = "#1a1a18";
  c.fillRect(0, 0, W, H);
  const step = Math.max(1, Math.floor(d.x.length / 40000));
  for (let i = 0; i < d.x.length; i += step) {
    c.fillStyle = CCOL[S.reg.cls[i]];
    c.fillRect(W / 2 + d.x[i] * s - 1, H / 2 - d.y[i] * s - 1, 2.2, 2.2);
  }
}
function redraw() {
  if (!S.data || !S.stats) {
    renderAll();
    return;
  }
  const vis2 = (id: string) => !$(id).hidden;
  if (vis2("phenology")) {
    renderPheno();
    renderWxBar();
  }
  renderAll();
  if (vis2("dashboard")) drawDash();
  if (vis2("health")) {
    renderHealthSide();
    if (PM.sel >= 0) showPineapple(PM.sel);
    else pmQueue();
    renderNdviInfo();
  }
  if (vis2("market")) renderMarket();
}

// ---- viewer controls, inspector, exports ----
$$(".vbtn[data-view]").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
$("tPlants").onchange = () => setVisible("plants", $("tPlants").checked);
$("tObjects").onchange = () => setVisible("objects", $("tObjects").checked);
$("tFruit").onchange = () => setVisible("fruit", $("tFruit").checked);
$("colorMode").onchange = () => setColorMode($("colorMode").value);
$("detail").onchange = () => setDetail(+$("detail").value);
$("snap").onclick = () => {
  const a = document.createElement("a");
  a.href = snapshot();
  a.download = `${S.cur?.name || "twin"}.png`;
  a.click();
};
$("view3d").onclick = () => {
  $("colorMode").value = "class";
  setColorMode("class");
  location.hash = "#twin";
};
setPickHandler((i) => {
  if (!S.reg || !S.data) return;
  const d = S.data,
    k = S.reg!.cls[i];
  $("inspect").innerHTML =
    `<div style="border-left:6px solid ${CCOL[k]}"><b>Pineapple #${i} · Class ${CLS[k]}</b><small>${ZN[(d.x[i] > 0 ? 1 : 0) + (d.y[i] < 0 ? 2 : 0)]} zone</small></div><div><small>Est. weight at harvest</small><b>${S.reg!.w[i].toFixed(2)} kg · ${S.reg!.vol[i].toFixed(2)} L</b></div><div><small>Health (${escapeHtml(S.hSrc)})</small><b>${Math.round(d.h[i] * 100)}%</b></div>`;
  showPineapple(i);
});
const dl = (name: string, text: string, type: string) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
const ll = (i: number) => [
  S.cur!.lat + S.data!.y[i] / 111320,
  S.cur!.lon + S.data!.x[i] / (111320 * Math.cos((S.cur!.lat * Math.PI) / 180)),
];
$("expCsv").onclick = () => {
  const r = ["id,lat,lon,class,weight_kg,volume_l,health"];
  for (let i = 0; i < S.data!.x.length; i++) {
    const [la, lo] = ll(i);
    r.push(
      [
        i,
        la.toFixed(7),
        lo.toFixed(7),
        CLS[S.reg!.cls[i]],
        S.reg!.w[i].toFixed(3),
        S.reg!.vol[i].toFixed(3),
        S.data!.h[i].toFixed(3),
      ].join(","),
    );
  }
  dl("pineapples.csv", r.join("\n"), "text/csv");
};
$("expGeo").onclick = () =>
  dl(
    "pineapples.geojson",
    JSON.stringify({
      type: "FeatureCollection",
      features: Array.from(S.data!.x, (_, i) => {
        const [la, lo] = ll(i);
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [+lo.toFixed(7), +la.toFixed(7)] },
          properties: {
            id: i,
            class: CLS[S.reg!.cls[i]],
            weight_kg: +S.reg!.w[i].toFixed(2),
            health: +S.data!.h[i].toFixed(2),
          },
        };
      }),
    }),
    "application/geo+json",
  );
$("csv").onclick = () => {
  const st = S.stats!,
    b = econBase(),
    e = econ(b),
    r = [
      ["metric", "value"],
      ["field", S.cur!.name],
      ["health_source", S.hSrc],
      ["avg_health_pct", (st.avg * 100).toFixed(1)],
      ...CLS.map((c, i) => [`class_${c}_pct`, ((st.c[i] / st.n) * 100).toFixed(1)]),
      ["bearing_plants", Math.round(b.plants)],
      ["est_tons", (b.totalKg / 1000).toFixed(1)],
      ["total_cost_php", Math.round(e.cost)],
      ["revenue_php", Math.round(e.rev)],
      ["profit_php", Math.round(e.profit)],
      ["roi_pct", e.roi.toFixed(1)],
      ["note", "modelled estimates; prices and costs are editable assumptions"],
    ];
  dl("pinetwin_report.csv", r.map((x) => x.map(csvCell).join(",")).join("\n"), "text/csv");
};
function csvCell(value: string | number) {
  if (typeof value === "number") return value;
  const str = /^[=+@-]/.test(value) ? "'" + value : value;
  return /[",\n\r]/.test(str) ? '"' + str.replaceAll('"', '""') + '"' : str;
}
renderCfg();
$("cfgBtn").onclick = () => {
  pause();
  $("cfgDlg").showModal();
};
$("cfgClose").onclick = () => $("cfgDlg").close();
setInterval(loadLive, 600000);
async function start() {
  route();
  busy();
  await loadFields();
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("pt_cur");
  } catch {
    /* session only */
  }
  const field = S.fields.find((f) => f.id === saved) ?? S.fields[0];
  booting = false;
  if (field) await openField(field.id);
  else {
    busy();
    route();
  }
}
start();
