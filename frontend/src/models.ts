import { clamp, healthAt, rnd, refresh, type PlantData } from "./viewer";

export interface Field {
  id: string;
  name: string;
  lat: number;
  lon: number;
  radius: number;
  buildings: number;
  trees: number;
}
export interface Job {
  status: "running" | "done" | "error";
  progress: number;
  message: string;
  field?: Field;
}
export interface WeatherDay {
  date: string;
  t: number;
  rain: number;
  src: string;
}
interface Daily {
  time: string[];
  temperature_2m_max: number[];
  precipitation_sum: number[];
  uv_index_max: number[];
}
export interface Forecast {
  daily: Daily;
  current: {
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    precipitation: number;
    wind_speed_10m: number;
    cloud_cover: number;
    time: string;
  };
  hourly: { time: string[]; soil_moisture_1_to_3cm: number[]; soil_temperature_0cm: number[] };
}
interface Live {
  t: number;
  feels: number;
  rh: number;
  p: number;
  wind: number;
  cloud: number;
  soil: number | null;
  soilT: number | null;
  uv: number | null;
  rain3: number;
  at: string;
  daily: Daily;
}
export interface Place {
  name: string;
  kind: string;
  km: number;
}
export interface Satellite {
  n: number;
  grid: (number | null)[][];
  scenes: { date: string; mean: number }[];
  date: string;
  error?: string;
}
interface Registry {
  cls: Uint8Array;
  w: Float32Array;
  vol: Float32Array;
}
interface Stats {
  avg: number;
  c: number[];
  kg: number[];
  n: number;
  zones: { h: number; a: number; kg: number }[];
}
interface State {
  fields: Field[];
  cur: Field | null;
  data: PlantData | null;
  stats: Stats | null;
  reg: Registry | null;
  ndvi: Satellite | null;
  ndviErr?: string;
  places: Place[];
  wx: WeatherDay[];
  wxSrc: string;
  model: ReturnType<typeof calc> | null;
  scen: keyof typeof SCEN;
  dap: number;
  todayIdx: number;
  max: number;
  live: Live | null;
  job: string | null;
  play: number | null;
  opening: string | null;
  hSrc: string;
  rf: number;
  early: number;
  late: number;
}
const DAY = 864e5,
  ZN = ["North-west", "North-east", "South-west", "South-east"],
  iso = (d: number) => new Date(d).toISOString().slice(0, 10),
  fmt = (n: number, d = 0) => Number(n).toLocaleString("en-US", { maximumFractionDigits: d }),
  peso = (n: number) => "₱" + fmt(n);
const STAGES = ["Planting", "Vegetative", "Flower induction", "Fruit development", "Harvest"] as const;
const SCEN = {
  normal: { shift: 0, y: 1 },
  cool: { shift: -2, y: 0.95 },
  warm: { shift: 2, y: 0.97 },
  dry: { shift: 0, y: 0.88 },
  fert: { shift: 0, y: 1.06 },
};
const TIPS = {
  Planting: "Keep soil moist and weed-free while plants establish.",
  Vegetative: "Apply nitrogen and control weeds; scout for mealybug wilt.",
  "Flower induction": "Schedule forcing (e.g. ethephon) at target plant size; avoid water stress.",
  "Fruit development": "Apply potassium, keep moisture steady and protect fruit from sunburn.",
  Harvest: "Check fruit colour and Brix; harvest Class A zones first.",
};
// Defaults anchored to: PSA 2019 (farmgate ₱10.89/kg, yield 41.6 t/ha, cost ₱94.9k/ha), UPLB study of the DMPI plantation (74,100 plants/ha, ₱191.8k/ha, 2013), ₱1/sucker (NVSU). All editable.
const DEF = {
  plant: iso(Date.now() - 200 * DAY),
  v: 2,
  force: "",
  base: 15,
  gddForce: 3000,
  gddHarv: 1900,
  target: 1.1,
  calib: 0,
  mk: {
    area: 0,
    density: 74100,
    bearing: 90,
    loss: 8,
    price: [23, 19, 15, 6],
    rate: 10,
    outlet: "farm",
    matUnit: 1,
    harvestKg: 0.8,
    costs: {
      "Land preparation": 12000,
      Fertilizer: 38000,
      "Forcing & growth regulators": 6000,
      "Pest & weed control": 14000,
      "Labor (cultural)": 24000,
      "Irrigation / water": 5000,
      "Overhead & financing": 10000,
    },
  },
};
const PRESETS = [
  [18.8, 18.8, 15, 6],
  [23, 19, 15, 6],
  [40, 30, 19, 8],
];

type Settings = typeof DEF;
export const CFG: Settings = structuredClone(DEF);

export function validSetting(key: keyof Settings, value: number | string) {
  if (key === "plant" || key === "force")
    return (
      (key === "force" && value === "") ||
      (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value)
    );
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (key === "base" || (key === "calib" ? value >= 0 : key === "gddHarv" ? value > 250 : value > 0))
  );
}

export function validMarket(key: string, value: number) {
  return Number.isFinite(value) && value >= 0 && (!(key === "bearing" || key === "loss") || value <= 100);
}

// Accept only known keys with the expected value types from saved settings.
function restoreSettings() {
  try {
    const sv = JSON.parse(localStorage.getItem("pt_cfg") || "{}");
    for (const key of Object.keys(DEF) as (keyof Settings)[]) {
      if (key === "v" || key === "mk") continue;
      if ((sv.v === DEF.v || key === "plant" || key === "force") && validSetting(key, sv[key])) {
        Object.assign(CFG, { [key]: sv[key] });
      }
    }
    if (sv.v !== DEF.v || !sv.mk) return;
    const m = CFG.mk;
    for (const key of Object.keys(m) as (keyof typeof m)[]) {
      const v = sv.mk[key];
      if (key === "outlet") {
        if (v === "farm" || /^\d+$/.test(String(v))) m.outlet = String(v);
      } else if (key === "price") {
        if (Array.isArray(v) && v.length === 4 && v.every((n) => validMarket(key, n))) m.price = v;
      } else if (key === "costs") {
        for (const k of Object.keys(m.costs) as (keyof typeof m.costs)[]) {
          if (validMarket(k, v?.[k])) m.costs[k] = v[k];
        }
      } else if (validMarket(key, v)) m[key] = v;
    }
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
}
restoreSettings();

export function saveCfg() {
  try {
    localStorage.setItem("pt_cfg", JSON.stringify(CFG));
  } catch {
    /* Keep the session usable without persistent storage. */
  }
}
const S: State = {
  fields: [],
  cur: null,
  data: null,
  stats: null,
  reg: null,
  ndvi: null,
  places: [],
  wx: [],
  wxSrc: "",
  model: null,
  scen: "normal",
  dap: 0,
  todayIdx: 0,
  max: 500,
  live: null,
  job: null,
  play: null,
  opening: null,
  rf: 1,
  early: -1,
  late: -1,
  hSrc: "simulated",
};
// ---- growth model: heat units (growing degree days) from real weather ----
function calc(shift: number) {
  let g = 0;
  const gdd = S.wx.map((w) => (g += Math.max(0, w.t + (w.src === "obs" ? 0 : shift) - CFG.base)));
  let gF = CFG.gddForce;
  if (CFG.force) {
    const i = S.wx.findIndex((w) => w.date >= CFG.force);
    if (i >= 0) gF = gdd[i];
  }
  const f = (v: number) => gdd.findIndex((x) => x >= v);
  return { gdd, gF, gH: gF + CFG.gddHarv, force: f(gF), fruit: f(gF + 250), harv: f(gF + CFG.gddHarv) };
}
const wxFallback = () =>
  Array.from({ length: 720 }, (_, i) => ({
    date: iso(new Date(CFG.plant).getTime() + i * DAY),
    t: 26,
    rain: 6,
    src: "fallback",
  }));
function stageOf(d: number) {
  const m = S.model!,
    g = m.gdd[Math.min(d, m.gdd.length - 1)];
  return g < 300
    ? STAGES[0]
    : g < m.gF
      ? STAGES[1]
      : g < m.gF + 250
        ? STAGES[2]
        : g < m.gH
          ? STAGES[3]
          : STAGES[4];
}
function growth(d: number) {
  const m = S.model!,
    g = m.gdd[Math.min(d, m.gdd.length - 1)];
  return {
    plant: clamp(0.25 + (0.75 * g) / Math.max(m.gF, Number.EPSILON)),
    fruit: clamp((g - m.gF - 250) / (m.gH - m.gF - 250)),
    ripe: clamp((g - m.gH + 300) / 300),
  };
}
const dateAt = (i: number) =>
  i >= 0 && S.wx[i] ? new Date(S.wx[i].date).toDateString().slice(4) : "beyond horizon";

// ---- health (satellite NDVI when available), per-pineapple registry, stats ----
function ndAt(u: number, v: number) {
  const g = S.ndvi!.grid,
    n = S.ndvi!.n;
  u = clamp(u, 0, n - 1);
  v = clamp(v, 0, n - 1);
  const i0 = Math.min(Math.floor(v), n - 2),
    j0 = Math.min(Math.floor(u), n - 2),
    fy = v - i0,
    fx = u - j0,
    c = [g[i0][j0], g[i0][j0 + 1], g[i0 + 1][j0], g[i0 + 1][j0 + 1]];
  if (c.some((x) => x == null)) {
    const a = c.filter((x) => x != null);
    return a.length ? a.reduce((p, q) => p + q) / a.length : null;
  }
  return c[0]! * (1 - fx) * (1 - fy) + c[1]! * fx * (1 - fy) + c[2]! * (1 - fx) * fy + c[3]! * fx * fy;
}
function applyHealth() {
  const d = S.data!,
    r = S.cur!.radius,
    ok = !!S.ndvi?.grid,
    n = S.ndvi?.n ?? 0;
  for (let i = 0; i < d.x.length; i++) {
    let h = healthAt(d.x[i], d.y[i], r);
    if (ok) {
      const nd = ndAt(((d.x[i] + r) / (2 * r)) * (n - 1), ((r - d.y[i]) / (2 * r)) * (n - 1));
      if (nd != null) h = clamp((nd - 0.3) / 0.55 + (rnd(i, 7) - 0.5) * 0.12);
    }
    d.h[i] = h;
  }
  S.hSrc = ok ? `satellite NDVI ${S.ndvi!.date}` : "simulated";
}
const tgtW = () => (CFG.calib > 0 ? CFG.calib : CFG.target);
function buildRegistry() {
  const d = S.data;
  if (!d) return;
  const n = d.x.length,
    tgt = tgtW(),
    cls = new Uint8Array(n),
    w = new Float32Array(n),
    vol = new Float32Array(n),
    c = [0, 0, 0, 0],
    kg = [0, 0, 0, 0],
    z = [0, 1, 2, 3].map(() => ({ h: 0, n: 0, a: 0, kg: 0 }));
  let s = 0;
  for (let i = 0; i < n; i++) {
    const h = d.h[i],
      wt = tgt * (0.45 + 0.55 * Math.pow(h, 1.2)) * (0.9 + 0.2 * rnd(i, 6)),
      k = wt >= 0.85 * tgt && h >= 0.7 ? 0 : wt >= 0.7 * tgt ? 1 : wt >= 0.5 * tgt ? 2 : 3,
      q = (d.x[i] > 0 ? 1 : 0) + (d.y[i] < 0 ? 2 : 0);
    w[i] = wt;
    vol[i] = wt / 0.85;
    cls[i] = k;
    c[k]++;
    kg[k] += w[i];
    s += h;
    z[q].h += h;
    z[q].n++;
    z[q].kg += w[i];
    if (!k) z[q].a++;
  }
  S.reg = { cls, w, vol };
  d.cls = cls;
  S.stats = {
    avg: s / n,
    c,
    kg,
    n,
    zones: z.map((o) => ({ h: o.n ? o.h / o.n : 0, a: o.n ? (o.a / o.n) * 100 : 0, kg: o.kg })),
  };
  refresh();
}
// ---- market & ROI ----
function econBase() {
  const m = CFG.mk,
    st = S.stats!,
    area = m.area > 0 ? m.area : (Math.PI * S.cur!.radius ** 2) / 1e4,
    plants = (area * m.density * m.bearing) / 100,
    scale = plants / st.n,
    k = scale * (1 - m.loss / 100);
  const kg = st.kg.map((v) => v * k * SCEN[S.scen].y),
    totalKg = kg.reduce((a, b) => a + b, 0),
    out = m.outlet === "farm" ? null : S.places[+m.outlet],
    dist = out ? out.km * 1.3 : 0;
  const lines: Record<string, number> = { "Planting material (suckers)": area * m.density * m.matUnit };
  for (const [key, v] of Object.entries(m.costs)) lines[key] = v * area;
  const fixed = Object.values(lines).reduce((a, b) => a + b, 0),
    varKg = m.harvestKg + (dist * m.rate) / 1000,
    cycle = Math.max(6, S.model && S.model.harv > 0 ? S.model.harv / 30.4 : 14);
  return { area, plants, kg, totalKg, lines, fixed, varKg, out, cycle, price: m.price };
}
const econ = (b: ReturnType<typeof econBase>, pm = 1, ym = 1) => {
  const rev = b.kg.reduce((a, v, i) => a + v * ym * b.price[i] * pm, 0),
    cost = b.fixed + b.varKg * b.totalKg * ym;
  return { rev, cost, profit: rev - cost, roi: cost ? ((rev - cost) / cost) * 100 : 0 };
};
export {
  S,
  DEF,
  ZN,
  iso,
  fmt,
  peso,
  STAGES,
  SCEN,
  TIPS,
  PRESETS,
  calc,
  wxFallback,
  stageOf,
  growth,
  dateAt,
  ndAt,
  applyHealth,
  tgtW,
  buildRegistry,
  econBase,
  econ,
};
