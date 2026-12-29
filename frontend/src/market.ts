import { CFG, DEF, PRESETS, S, econBase, econ, fmt, peso, saveCfg, validMarket } from "./models";
import { $, $$, escapeHtml, cssVar } from "./dom";
import { rollAll } from "./countUp";
import { CCOL, CLS } from "./viewer";

function renderMarketInputs() {
  const m = CFG.mk,
    ip = (k: string, v: number, st: number | string = "any") =>
      `<input class="num2" data-k="${k}" type="number" min="0" ${k === "bearing" || k === "loss" ? 'max="100"' : ""} step="${st}" value="${v}">`;
  const section = (title: string, note: string, body: string, open = false) =>
    `<details class="mk-acc"${open ? " open" : ""}><summary><span class="mk-acc-title"><span class="mk-acc-name">${title}</span><span class="mk-acc-note">${note}</span></span></summary><div class="mk-acc-body">${body}</div></details>`;
  $("mkIn").innerHTML =
    `<div class="mk-acc-head"><h3>Adjust assumptions</h3><p class="note2">Change any value to update the projections instantly.</p></div>` +
    section(
      "Field & crop",
      "Area, density, and losses",
      `<label>Area (ha) <span class="note2">0 = from field</span>${ip("area", m.area, "0.1")}</label><label>Plants per ha ${ip("density", m.density, 100)}</label><label>Fruit-bearing %${ip("bearing", m.bearing)}</label><label>Post-harvest loss %${ip("loss", m.loss)}</label>`,
      true,
    ) +
    section(
      "Farm-gate price",
      "₱ per kilogram by class",
      `<div class="btnrow mk-presets"><button class="btn line" data-pre="0">Conservative</button><button class="btn line" data-pre="1">Base</button><button class="btn line" data-pre="2">Export premium</button></div>${CLS.map((c, i) => `<label>Class ${c}${ip("price." + i, m.price[i], "0.1")}</label>`).join("")}`,
    ) +
    section(
      "Costs per hectare",
      "Production and handling costs",
      `${Object.entries(m.costs)
        .map(([k, v]) => `<label>${k}${ip("costs." + k, v, 500)}</label>`)
        .join("")}<label>Sucker price (₱ each)${ip("matUnit", m.matUnit, "0.1")}</label><label>Harvest &amp; packing (₱/kg)${ip("harvestKg", m.harvestKg, "0.1")}</label>`,
    ) +
    section(
      "Transport",
      "Hauling rate and reset",
      `<label>Haul rate (₱ per ton-km)${ip("rate", m.rate)}</label><p class="note2">Starting values come from published statistics (see the sources at the bottom of the page). Replace them with your own contract prices and costs.</p><div class="btnrow"><button class="btn line" id="mkReset">Reset to defaults</button></div>`,
    );
  $$("#mkIn [data-pre]").forEach(
    (bt) =>
      (bt.onclick = () => {
        CFG.mk.price = [...PRESETS[Number(bt.dataset.pre)]];
        saveCfg();
        $$<HTMLInputElement>('#mkIn [data-k^="price."]').forEach((input, i) => {
          input.defaultValue = input.value = String(CFG.mk.price[i]);
          input.removeAttribute("aria-invalid");
        });
        renderMarketOut();
      }),
  );
  $("mkReset").onclick = () => {
    const expanded = $$<HTMLDetailsElement>("#mkIn details").map((details) => details.open);
    CFG.mk = structuredClone(DEF.mk);
    saveCfg();
    renderMarketInputs();
    $$<HTMLDetailsElement>("#mkIn details").forEach((details, i) => (details.open = expanded[i]));
    renderMarketOut();
    $("mkReset").focus({ preventScroll: true });
  };
  $$<HTMLInputElement>("#mkIn input").forEach((el) => {
    const [key, sub] = el.dataset.k!.split(".");
    el.oninput = () => {
      const v = el.valueAsNumber;
      const ok = validMarket(key, v);
      el.setAttribute("aria-invalid", String(!ok));
      if (!ok) return;
      if (key === "price") m.price[+sub] = v;
      else if (key === "costs") m.costs[sub as keyof typeof m.costs] = v;
      else Object.assign(m, { [key]: v });
      el.defaultValue = el.value;
      saveCfg();
      renderMarketOut();
    };
    el.onblur = () => {
      if (el.getAttribute("aria-invalid") === "true") {
        el.value = el.defaultValue;
        el.removeAttribute("aria-invalid");
      }
    };
  });
}
function renderMarketOut() {
  if (!S.stats || !S.cur) return;
  const b = econBase(),
    e = econ(b),
    m = CFG.mk,
    cyc = Math.round(b.cycle),
    ann = (e.roi * 12) / b.cycle,
    bePrice = b.totalKg ? `${peso(b.fixed / b.totalKg + b.varKg)}/kg` : "No sellable yield",
    avgP = b.totalKg ? e.rev / b.totalKg : 0;
  const tc = (s: boolean) =>
      `background:color-mix(in srgb, var(--${s ? "accent" : "danger"}) ${s ? 16 : 14}%, var(--surface))`,
    ranks = S.places
      .map((p, i) => ({ p, i, net: avgP - (p.km * 1.3 * m.rate) / 1000 }))
      .sort((a, c) => c.net - a.net);
  const costRows = Object.entries(b.lines).concat([["Harvest, packing & haul", b.varKg * b.totalKg]]),
    COL = ["#0b4a43", "#3f9a4a", "#a8d94f", "#ffc531", "#ff8a3d", "#ff6b4a", "#5fa8c4", "#8c6bb1", "#999"];
  const grid = [-20, -10, 0, 10, 20]
    .map(
      (pm) =>
        `<tr><th>${pm > 0 ? "+" : ""}${pm}% price</th>${[-20, -10, 0, 10, 20]
          .map((ym) => {
            const r = econ(b, 1 + pm / 100, 1 + ym / 100);
            return `<td style="${tc(r.profit > 0)}">${fmt(r.roi)}%</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");
  const M = Math.ceil(b.cycle),
    fm = Math.min(
      M,
      Math.max(1, S.model && S.model.force > 0 ? Math.round(S.model.force / 30.4) : Math.round(M * 0.65)),
    ),
    flow = Array.from({ length: M + 1 }, () => 0),
    L = b.lines;
  flow[0] -= (L["Land preparation"] || 0) + (L["Planting material (suckers)"] || 0);
  for (let i = 1; i <= fm; i++) flow[i] -= (L["Fertilizer"] || 0) / fm;
  flow[fm] -= L["Forcing & growth regulators"] || 0;
  const monthlyCost =
    (L["Pest & weed control"] + L["Labor (cultural)"] + L["Irrigation / water"] + L["Overhead & financing"]) /
    (M + 1);
  for (let i = 0; i <= M; i++) flow[i] -= monthlyCost;
  flow[M] += e.rev - b.varKg * b.totalKg;
  let cum = 0;
  const cumul = flow.map((v) => (cum += v)),
    mn = Math.min(...cumul, 0),
    mx = Math.max(...cumul, 1),
    X = (i: number) => 10 + (i * 280) / M,
    Y = (v: number) => 100 - ((v - mn) / (mx - mn)) * 90,
    be = cumul.findIndex((v, i) => i > 0 && v >= 0);
  const stackRow = (arr: number[], cols: readonly string[]) => {
    const t = arr.reduce((a, v) => a + v, 0) || 1;
    return `<div class="stack">${arr.map((v, i) => `<i style="width:${(v / t) * 100}%;background:${cols[i]}" title="${fmt((v / t) * 100)}%"></i>`).join("")}</div>`;
  };
  const bm = { cost: 94927, net: 358143 },
    ypha = b.totalKg / 1000 / b.area;
  const chk = [
    [
      ypha <= 66 ? "ok" : "med",
      `Yield ${fmt(ypha, 1)} t/ha`,
      `DA projects about 44 t/ha nationally (PSA 2019: 41.6). ${ypha <= 66 ? "Plausible for a well-run plantation." : "Well above average: check fruit weight, density and losses."}`,
    ],
    [
      avgP <= 28 ? "ok" : "med",
      `Average price ₱${fmt(avgP, 1)}/kg`,
      "PSA-implied Northern Mindanao farmgate is about ₱18.8/kg (Q1 2025). Processing grade ₱15–25, export grade ₱30–50 at packhouse.",
    ],
    [
      e.roi <= 450 ? "ok" : "med",
      `ROI ${fmt(e.roi)}% per crop cycle`,
      e.roi <= 450
        ? "Close to PSA's national figure (about 377% for 2019)."
        : "Unusually high. Re-check prices and costs.",
    ],
    [
      "info",
      "Plantation costs are 2013 figures",
      "The Del Monte-scale cost study is from 2013 (₱191,763/ha). Today's costs are probably higher, so edit the cost lines.",
    ],
  ];
  const reality = `<div class="card"><h3>Reality check <small>benchmarks checked 14 Nov 2026</small></h3><div class="list">${chk.map(([sv, t, d]) => `<div class="sev-${sv}"><b>${t}</b><small>${d}</small></div>`).join("")}</div></div>`;
  $("mkOut").innerHTML =
    `<div class="mkk"><div class="card kpi t-sun"><span>Total plantation cost</span><b class="num" data-roll="mk-cost">${peso(e.cost)}</b><small>${peso(e.cost / b.area)} per ha</small></div><div class="card kpi t-lime"><span>Projected revenue</span><b class="num" data-roll="mk-rev">${peso(e.rev)}</b><small>${fmt(b.totalKg / 1000, 1)} t sellable · ${fmt(b.totalKg / 1000 / b.area, 1)} t/ha</small></div>
    <div class="card kpi t-sky"><span>Net profit</span><b class="num" data-roll="mk-profit">${peso(e.profit)}</b><small>${peso(e.profit / b.area)} per ha</small></div><div class="card kpi t-coral"><span>ROI per crop cycle</span><b class="num" data-roll="mk-roi">${fmt(e.roi)}%</b><small>${cyc}-month cycle · ${fmt(ann)}% per year</small></div></div>
    ${reality}<div class="card"><h3>Revenue by quality class <small>${fmt(b.area, 2)} ha · ${fmt(b.plants)} bearing plants (${escapeHtml(S.hSrc)})</small></h3>${stackRow(
      b.kg.map((v, i) => v * b.price[i]),
      CCOL,
    )}
      <table><tr><th>Class</th><th class="n">Tons</th><th class="n">₱/kg</th><th class="n">Revenue</th></tr>${CLS.map((c, i) => `<tr><td><span class="cl" style="background:${CCOL[i]}"></span>${c}</td><td class="n">${fmt(b.kg[i] / 1000, 1)}</td><td class="n">${b.price[i]}</td><td class="n">${peso(b.kg[i] * b.price[i])}</td></tr>`).join("")}</table></div>
    <div class="card"><h3>Where the money goes</h3>${stackRow(
      costRows.map(([, v]) => v),
      COL,
    )}<table>${costRows.map(([k, v], i) => `<tr><td><span class="cl" style="background:${COL[i % 9]}"></span>${k}</td><td class="n">${peso(v)}</td><td class="n">${fmt((v / (e.cost || 1)) * 100)}%</td></tr>`).join("")}</table><p class="note2">Break-even farm-gate price: <b>${bePrice}</b> · current average realised price: <b>${peso(avgP)}/kg</b></p></div>
    <div class="card"><h3>Cash flow over the crop cycle <small>${be > 0 ? "break-even in month " + be : "no break-even inside the cycle"}</small></h3><svg viewBox="0 0 300 115" style="width:100%"><line x1="10" x2="290" y1="${Y(0)}" y2="${Y(0)}" stroke="${cssVar("--line", "#e4e4df")}" stroke-dasharray="3"/><polyline fill="none" stroke="${cssVar("--accent", "#1f6b3a")}" stroke-width="2.5" points="${cumul.map((v, i) => `${X(i)},${Y(v)}`).join(" ")}"/><text x="10" y="112" font-size="8" fill="${cssVar("--muted", "#5f5f5a")}">month 0</text><text x="250" y="112" font-size="8" fill="${cssVar("--muted", "#5f5f5a")}">month ${M}</text></svg></div>
    <div class="card"><h3>ROI sensitivity <small>price change (rows) × yield change (columns)</small></h3><table class="sens"><tr><th></th>${[-20, -10, 0, 10, 20].map((y) => `<th>${y > 0 ? "+" : ""}${y}% yield</th>`).join("")}</tr>${grid}</table></div>
    <div class="card"><h3>Where to sell <small>nearby buyers from OpenStreetMap · road distance ≈ 1.3 × straight line</small></h3>
      <table><tr><th></th><th>Outlet</th><th>Type</th><th class="n">km</th><th class="n">Haul ₱/ton</th></tr><tr><td><input type="radio" name="outlet" aria-label="Farm-gate" value="farm" ${!b.out ? "checked" : ""}></td><td>Farm-gate (buyer collects)</td><td>Contract / trader</td><td class="n">0</td><td class="n">0</td></tr>
      ${ranks.map(({ p, i }) => `<tr><td><input type="radio" name="outlet" aria-label="${escapeHtml(p.name)}" value="${i}" ${String(m.outlet) === String(i) ? "checked" : ""}></td><td>${escapeHtml(p.name)}</td><td>${escapeHtml(p.kind)}</td><td class="n">${p.km}</td><td class="n">${fmt(p.km * 1.3 * m.rate)}</td></tr>`).join("") || '<tr><td colspan="5" class="mute">No mapped buyers found near this field in OpenStreetMap. Use farm-gate prices.</td></tr>'}</table>
      <p class="note2">Listed nearest first by net price after hauling. Prices per class are the same for every outlet; set them to what each buyer actually offers. For official prices see PSA farmgate price reports and DA price monitoring.</p></div>
    <div class="card"><h3>Benchmark vs national average <small>PSA 2019</small></h3><table><tr><th></th><th class="n">Your projection</th><th class="n">PSA national avg</th></tr><tr><td>Yield (t/ha)</td><td class="n">${fmt(b.totalKg / 1000 / b.area, 1)}</td><td class="n">44 (DA) · 41.6 (PSA 2019)</td></tr><tr><td>Farm-gate price (₱/kg)</td><td class="n">${fmt(avgP, 2)}</td><td class="n">18.8 (Region 10, 2025) · 10.89 (2019)</td></tr><tr><td>Cost (₱/ha)</td><td class="n">${fmt(e.cost / b.area)}</td><td class="n">${fmt(bm.cost)}</td></tr><tr><td>Net return (₱/ha)</td><td class="n">${fmt(e.profit / b.area)}</td><td class="n">${fmt(bm.net)}</td></tr></table>
      <p class="note2">Sources: PSA Region 10 Q1 2025 pineapple value (₱7.13 billion) divided by volume (378,682 MT) gives about ₱18.8/kg (my calculation); IndexBox 2026 market report for grade price ranges; Department of Agriculture 2025 yield projection (about 44 t/ha); PSA cost-and-returns 2019 (via Manila Bulletin); UPLB study of the Del Monte plantation (2013). The largest regional processing buyer is the Del Monte complex in Bugo, Cagayan de Oro. Projections are model estimates, not guarantees.</p></div>`;
  rollAll($("mkOut"));
  $$<HTMLInputElement>("input[name=outlet]").forEach(
    (r) =>
      (r.onchange = () => {
        CFG.mk.outlet = r.value;
        saveCfg();
        renderMarketOut();
        document
          .querySelector<HTMLInputElement>('input[name=outlet][value="' + r.value + '"]')
          ?.focus({ preventScroll: true });
      }),
  );
}
let mkBuilt: string | undefined;
export function renderMarket() {
  if (mkBuilt !== S.cur?.id) {
    renderMarketInputs();
    mkBuilt = S.cur?.id;
  }
  renderMarketOut();
}
