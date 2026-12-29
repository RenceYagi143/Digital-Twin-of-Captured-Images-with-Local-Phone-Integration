import type * as T from "three";

export interface PlantData {
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  h: Float32Array;
  cls?: Uint8Array;
}

interface Field {
  data: PlantData;
  terrain: string;
  center_z: number;
}

type Growth = (day: number) => { plant: number; fruit: number; ripe: number };
type PickHandler = (index: number) => void;

export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export function healthAt(x: number, y: number, r: number) {
  const k = r / 400;
  let h =
    0.82 +
    0.1 * Math.sin((x * 0.04) / k) * Math.cos((y * 0.033) / k) +
    0.05 * Math.sin(((x + y) * 0.09) / k);
  h -= 0.5 * Math.exp(-((x - 0.45 * r) ** 2 + (y + 0.25 * r) ** 2) / (2 * (0.22 * r) ** 2));
  h -= 0.25 * Math.exp(-((x + 0.5 * r) ** 2 + (y - 0.4 * r) ** 2) / (2 * (0.18 * r) ** 2));
  return clamp(h);
}
export const CLS = ["A", "B", "C", "D"],
  CCOL = ["#7cc242", "#ffc531", "#ff8a3d", "#e0453a"];

export const rnd = (i: number, k: number) => {
  const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

// One movable viewer is shared between the real-time and phenology screens.
// Data and controls stay usable before Three.js has downloaded, or without WebGL.
const vbox = document.getElementById("viewbox")!;
const vel = document.getElementById("view")!;
const status = document.createElement("p");
status.className = "viewer-status";
status.role = "status";
status.hidden = true;
vel.append(status);
function showStatus(message: string) {
  status.textContent = message;
  status.hidden = !message;
  vbox.querySelectorAll<HTMLButtonElement>("[data-view], #snap").forEach((button) => {
    button.disabled = !!message;
  });
  const hint = document.getElementById("hintbar");
  if (hint) hint.hidden = !!message;
}

let field: Field | null = null;
let viewer: Awaited<ReturnType<typeof createViewer>> | undefined;
let loading = false;
let stride = 2;
let vdap = 0;
let colorMode = "natural";
let growthFn: Growth = () => ({ plant: 1, fruit: 0, ripe: 0 });
let sunAt: [number, Date] | undefined;
let pickCb: PickHandler | undefined;
const vis = { plants: true, fruit: true, objects: true };

export const setPickHandler = (f: PickHandler) => {
  pickCb = f;
};
export const setGrowth = (f: Growth, day: number) => {
  growthFn = f;
  vdap = day;
};
export function setStage(d: number) {
  vdap = d;
  viewer?.setStage(d);
}
export function refresh() {
  viewer?.refresh();
}
export function setSun(lat: number, date: Date) {
  sunAt = [lat, date];
  viewer?.setSun(lat, date);
}
export function setColorMode(mode: string) {
  colorMode = mode;
  refresh();
}
export function setDetail(n: number) {
  if (![1, 2, 4].includes(n) || n === stride) return;
  stride = n;
  viewer?.build();
}
export function setVisible(kind: keyof typeof vis, on: boolean) {
  vis[kind] = on;
  viewer?.applyVis();
}
export function setView(mode?: string) {
  viewer?.setView(mode);
}
export function snapshot(): string {
  return viewer?.snapshot() ?? "";
}

export function clearTwin() {
  field = null;
  growthFn = () => ({ plant: 1, fruit: 0, ripe: 0 });
  sunAt = undefined;
  viewer?.clear();
  showStatus("Loading field…");
}

export async function loadTwin(url: string, plantsUrl: string, radius: number): Promise<PlantData> {
  const response = await fetch(plantsUrl + "?t=" + Date.now(), { cache: "no-store" });
  if (!response.ok) throw new Error(`Plant data unavailable (HTTP ${response.status})`);
  const d: { x: number[]; y: number[]; z: number[]; center_z: number } = await response.json();
  if (
    !d?.x?.length ||
    ![d.x, d.y, d.z].every((axis) => Array.isArray(axis) &&
      axis.length === d.x.length && axis.every((value) => Number.isFinite(value) && Number.isFinite(Math.fround(value)))) ||
    !Number.isFinite(d.center_z)
  ) {
    throw new Error("The field has missing or incomplete plant positions.");
  }
  const data: PlantData = {
    x: Float32Array.from(d.x),
    y: Float32Array.from(d.y),
    z: Float32Array.from(d.z),
    h: new Float32Array(d.x.length),
  };
  for (let i = 0; i < data.h.length; i++) data.h[i] = healthAt(data.x[i], data.y[i], radius);
  field = { data, terrain: url, center_z: d.center_z };
  void showField();
  return data;
}

export function attach(slot: HTMLElement) {
  if (vbox.parentElement !== slot) slot.append(vbox);
  viewer?.vresize();
  void showField();
}

// A field switch can finish while imports or terrain textures are in flight.
// Keep only the most recent field and release any stale scene immediately.
async function showField() {
  if (loading || !field || viewer?.active() || !vel.clientWidth || !vel.clientHeight) return;
  loading = true;
  const requested = field;
  showStatus("Loading 3D terrain…");
  try {
    viewer ??= await createViewer();
    if (requested !== field) return;
    await viewer.loadScene(requested);
    if (requested === field) showStatus("");
  } catch {
    if (requested !== field) return;
    viewer?.clear();
    showStatus(
      viewer
        ? "The terrain could not load. Reopen this view to retry."
        : "The 3D view requires WebGL. Enable hardware acceleration or try another browser.",
    );
  } finally {
    loading = false;
    if (requested !== field) void showField();
  }
}
new ResizeObserver(() => {
  viewer?.vresize();
  void showField();
}).observe(vel);

async function createViewer() {
  const [THREE, { OrbitControls }, { GLTFLoader }, { mergeGeometries }] = await Promise.all([
    import("three"),
    import("three/addons/controls/OrbitControls.js"),
    import("three/addons/loaders/GLTFLoader.js"),
    import("three/addons/utils/BufferGeometryUtils.js"),
  ]);

  const glcv = document.createElement("canvas");
  glcv.setAttribute(
    "aria-label",
    "3D pineapple field. Drag to orbit, pinch or scroll to zoom, and tap a plant to inspect it.",
  );
  const context =
    glcv.getContext("webgl2", { antialias: true }) ?? glcv.getContext("webgl", { antialias: true });
  if (!context) throw new Error("WebGL unavailable");

  const renderer = new THREE.WebGLRenderer({ canvas: glcv, context, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  vel.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xcfe8f0, 180, 1500);
  {
    const c = document.createElement("canvas");
    c.width = 2;
    c.height = 256;
    const g = c.getContext("2d")!,
      gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, "#5ea9d6");
    gr.addColorStop(0.7, "#cfe8f0");
    gr.addColorStop(1, "#e9f3ea");
    g.fillStyle = gr;
    g.fillRect(0, 0, 2, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    scene.background = t;
  }
  const camera = new THREE.PerspectiveCamera(50, 1, 0.2, 20000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI * 0.49;
  scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x6b6a4a, 1.1));
  const sun = new THREE.DirectionalLight(0xfff0d0, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  {
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -45;
    sc.right = sc.top = 45;
    sc.near = 1;
    sc.far = 900;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
  }
  scene.add(sun, sun.target);
  const sunDir = new THREE.Vector3(0.4, 0.8, 0.3).normalize();
  function setSun(lat: number, date: Date) {
    if (isNaN(date.getTime())) return;
    const rad = Math.PI / 180,
      n = Math.floor((date.getTime() - new Date(date.getFullYear(), 0, 0).getTime()) / 864e5),
      dec = 23.44 * Math.sin((2 * Math.PI * (284 + n)) / 365) * rad,
      ph = lat * rad,
      H = -35 * rad;
    const se = Math.sin(ph) * Math.sin(dec) + Math.cos(ph) * Math.cos(dec) * Math.cos(H),
      el = Math.asin(se),
      az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(ph) - Math.tan(dec) * Math.cos(ph)) + Math.PI;
    sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();
    sun.intensity = 2 + 2 * se;
    invalidate();
  }

  // OrbitControls has no damping here. Render on changes instead of continuously
  // redrawing thousands of plants while reading reports or viewing a still field.
  let frame = 0;
  function invalidate() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (vel.clientWidth && vel.clientHeight) draw();
    });
  }
  function draw() {
    sun.target.position.copy(controls.target);
    sun.position.copy(controls.target).addScaledVector(sunDir, 400);
    sun.target.updateMatrixWorld();
    renderer.render(scene, camera);
  }
  function vresize() {
    const w = vel.clientWidth,
      h = vel.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    invalidate();
  }
  const presets = vbox.querySelectorAll<HTMLButtonElement>("[data-view]");
  let activePreset: string | undefined;
  function showPreset(mode?: string) {
    if (activePreset === mode) return;
    activePreset = mode;
    presets.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.view === mode)));
  }
  controls.addEventListener("change", () => {
    showPreset();
    invalidate();
  });
  glcv.addEventListener("webglcontextlost", () =>
    showStatus("3D graphics interrupted. Waiting to reconnect…"),
  );
  glcv.addEventListener("webglcontextrestored", () => {
    if (current) showStatus("");
    invalidate();
  });
  vresize();

  // ---- procedural textures ----
  const cnv = (w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return [c, c.getContext("2d")!] as const;
  };
  const tex = (c: HTMLCanvasElement, rep?: [number, number]) => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    if (rep) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(...rep);
    }
    return t;
  };
  const LEAFTEX = (() => {
    const [c, g] = cnv(128, 256),
      gr = g.createLinearGradient(0, 256, 0, 0);
    gr.addColorStop(0, "#2c5a26");
    gr.addColorStop(0.55, "#5f9238");
    gr.addColorStop(0.92, "#7aa545");
    gr.addColorStop(1, "#8a5a34");
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 256);
    g.strokeStyle = "rgba(20,50,15,.22)";
    g.lineWidth = 1;
    for (let i = 1; i < 14; i++) {
      g.beginPath();
      g.moveTo((i * 128) / 14, 256);
      g.lineTo((i * 128) / 14, 0);
      g.stroke();
    }
    g.strokeStyle = "rgba(205,232,150,.5)";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(64, 256);
    g.lineTo(64, 0);
    g.stroke();
    const bg = g.createLinearGradient(0, 256, 0, 200);
    bg.addColorStop(0, "rgba(210,230,170,.55)");
    bg.addColorStop(1, "rgba(210,230,170,0)");
    g.fillStyle = bg;
    g.fillRect(0, 200, 128, 56);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(${Math.random() < 0.5 ? "20,40,10" : "170,200,110"},${Math.random() * 0.08})`;
      g.fillRect(Math.random() * 128, Math.random() * 256, 2, 3);
    }
    return tex(c);
  })();
  const FRUITTEX = (() => {
    const [c, g] = cnv(256, 256);
    g.fillStyle = "#7d7d7d";
    g.fillRect(0, 0, 256, 256);
    for (let r = 0; r < 16; r++)
      for (let q = 0; q < 16; q++) {
        const x = (q + (r % 2 ? 0.5 : 0)) * 16 + 8,
          y = r * 16 + 8,
          gr = g.createRadialGradient(x, y, 0, x, y, 9);
        gr.addColorStop(0, "#fff");
        gr.addColorStop(1, "#b4b4b4");
        g.fillStyle = gr;
        g.beginPath();
        g.ellipse(x, y, 7.5, 6.5, 0, 0, 6.283);
        g.fill();
      }
    return tex(c, [3, 2]);
  })();
  // ---- geometry: folded, tapered, UV-mapped leaves; barrel-shaped fruit; spiral crown ----
  function leafGeo(s: number, tilt: number) {
    const seg = 3,
      L = 0.85 * s,
      pos = [],
      uv = [],
      idx = [];
    let x = 0,
      y = 0,
      a = tilt;
    for (let i = 0; i <= seg; i++) {
      const t = i / seg,
        w = 0.085 * Math.pow(1 - t, 0.6) + 0.004,
        nx = Math.cos(a) * 0.016,
        ny = -Math.sin(a) * 0.016;
      pos.push(x, y, -w, x + nx, y + ny, 0, x, y, w);
      uv.push(0, t, 0.5, t, 1, t);
      a += 0.33;
      x += (Math.sin(a) * L) / seg;
      y += (Math.cos(a) * L) / seg;
    }
    for (let i = 0; i < seg; i++) {
      const k = i * 3;
      idx.push(k, k + 3, k + 1, k + 1, k + 3, k + 4, k + 1, k + 4, k + 2, k + 2, k + 4, k + 5);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }
  const PG = mergeGeometries(
    Array.from({ length: 8 }, (_, i) => {
      const g = leafGeo(0.8 + (0.2 * ((i * 5) % 7)) / 6, 0.1 + 0.13 * (i % 4));
      g.rotateY(i * 2.399);
      return g;
    }),
  );
  const FG = new THREE.SphereGeometry(0.1, 10, 7);
  {
    const p = FG.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i),
        t = y / 0.1,
        k = 1 - 0.14 * t * t;
      p.setXYZ(i, p.getX(i) * k, y * 1.55 + 0.2, p.getZ(i) * k);
    }
    FG.computeVertexNormals();
  }
  const CG = mergeGeometries(
    Array.from({ length: 9 }, (_, i) => {
      const g = new THREE.ConeGeometry(0.022, 0.24, 3, 1, true);
      g.translate(0, 0.12, 0);
      g.rotateZ(0.12 + (0.28 * (i % 3)) / 2);
      g.rotateY(i * 2.399);
      g.translate(0, 0.345, 0);
      return g;
    }),
  );

  type Plants = T.InstancedMesh<T.BufferGeometry, T.MeshStandardMaterial>;
  let current: T.Group | null = null;
  let batches: { leaves: Plants; fruit: Plants; crown: Plants } | null = null;
  let vinfo: { c: T.Vector3; d: number; top: number; cz: number } | null = null;
  const tmp = new THREE.Object3D(),
    col = new THREE.Color();
  const GREEN = new THREE.Color(0x7a9a35),
    GOLD = new THREE.Color(0xe0a020);

  function clearInstances() {
    if (!batches) return;
    for (const mesh of Object.values(batches)) {
      scene.remove(mesh);
      mesh.material.dispose();
      mesh.dispose();
    }
    batches = null;
  }
  function disposeTerrain(terrain: T.Group) {
    scene.remove(terrain);
    terrain.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const materials: T.MeshStandardMaterial[] = Array.isArray(o.material) ? o.material : [o.material];
      for (const material of materials) {
        material.map?.dispose();
        material.dispose();
      }
    });
  }
  function clear() {
    if (current) disposeTerrain(current);
    current = null;
    vinfo = null;
    showPreset();
    clearInstances();
    invalidate();
  }

  function build() {
    clearInstances();
    if (!current || !field) return;
    const vdata = field.data;
    sun.castShadow = stride <= 2;
    const n = Math.ceil(vdata.x.length / stride);
    const leaves = new THREE.InstancedMesh(
      PG,
      new THREE.MeshStandardMaterial({ map: LEAFTEX, side: THREE.DoubleSide, roughness: 0.62, metalness: 0 }),
      n,
    );
    const fruit = new THREE.InstancedMesh(
      FG,
      new THREE.MeshStandardMaterial({
        map: FRUITTEX,
        bumpMap: FRUITTEX,
        bumpScale: 1.2,
        roughness: 0.55,
        metalness: 0,
      }),
      n,
    );
    const crown = new THREE.InstancedMesh(
      CG,
      new THREE.MeshStandardMaterial({ color: 0x4f7f2c, side: THREE.DoubleSide, roughness: 0.7 }),
      n,
    );
    leaves.castShadow = leaves.receiveShadow = true;
    fruit.receiveShadow = true;
    for (const m of [leaves, fruit, crown]) {
      m.frustumCulled = false;
      scene.add(m);
    }
    batches = { leaves, fruit, crown };
    refresh();
    applyVis();
  }
  function recolor() {
    if (!batches || !field) return;
    const { leaves } = batches,
      vdata = field.data;
    for (let j = 0; j < leaves.count; j++) {
      const i = j * stride;
      const h = vdata.h[i];
      colorMode === "health"
        ? col.setHSL(h * 0.33, 0.85, 0.62)
        : col.setHSL(h < 0.55 ? 0.14 : 0.25, 0.2 + 0.2 * h, 0.86 + 0.14 * rnd(i, 3));
      leaves.setColorAt(j, col);
    }
    leaves.instanceColor!.needsUpdate = true;
  }

  function setStage(d: number) {
    if (!batches || !field) return;
    const { leaves, fruit, crown } = batches,
      vdata = field.data;
    const g = growthFn(d),
      comp = 1 + 0.15 * (stride - 1),
      cm = colorMode === "class";
    for (let j = 0; j < leaves.count; j++) {
      const i = j * stride;
      const h = vdata.h[i];
      tmp.position.set(vdata.x[i], vdata.z[i], -vdata.y[i]);
      tmp.rotation.set((rnd(i, 8) - 0.5) * 0.2, rnd(i, 1) * 6.283, (rnd(i, 9) - 0.5) * 0.2);
      tmp.scale.setScalar(g.plant * comp * (0.9 + 0.2 * rnd(i, 2)) * (0.75 + 0.25 * h));
      tmp.updateMatrix();
      leaves.setMatrixAt(j, tmp.matrix);
      let fs = g.fruit > 0 ? g.fruit * (0.55 + 0.45 * h) * (0.9 + 0.2 * rnd(i, 4)) * Math.sqrt(comp) : 0.0001;
      if (cm) fs = Math.max(fs, 0.6);
      tmp.scale.setScalar(fs);
      tmp.updateMatrix();
      fruit.setMatrixAt(j, tmp.matrix);
      crown.setMatrixAt(j, tmp.matrix);
      cm
        ? col.set(CCOL[vdata.cls ? vdata.cls[i] : 0])
        : col.copy(GREEN).lerp(GOLD, Math.min(1, g.ripe * (0.8 + 0.4 * rnd(i, 5))));
      fruit.setColorAt(j, col);
    }
    for (const m of [leaves, fruit, crown]) m.instanceMatrix.needsUpdate = true;
    fruit.instanceColor!.needsUpdate = true;
    leaves.boundingSphere = fruit.boundingSphere = null;
    // Before fruit set the original model uses a nearly-zero fruit scale.
    // Skip these draw calls unless class mode deliberately magnifies the fruit.
    fruit.visible = crown.visible = vis.fruit && (cm || g.fruit > 0);
    invalidate();
  }
  function refresh() {
    recolor();
    setStage(vdap);
  }
  function applyVis() {
    if (batches) {
      const { leaves, fruit, crown } = batches;
      leaves.visible = vis.plants;
      fruit.visible = crown.visible = vis.fruit && (colorMode === "class" || growthFn(vdap).fruit > 0);
    }
    for (const name of ["buildings", "trees"]) {
      const obj = current?.getObjectByName(name);
      if (obj) obj.visible = vis.objects;
    }
    invalidate();
  }

  async function loadScene(requested: Field) {
    const { scene: terrain } = await new GLTFLoader().loadAsync(requested.terrain + "?t=" + Date.now());
    if (requested !== field) {
      disposeTerrain(terrain);
      return;
    }
    current = terrain;
    scene.add(terrain);
    terrain.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const material: T.MeshStandardMaterial = o.material;
      if (material.map) {
        o.geometry.computeVertexNormals();
        o.material = new THREE.MeshStandardMaterial({
          map: material.map,
          roughness: 1,
          metalness: 0,
        });
        material.dispose();
        o.receiveShadow = true;
      } else {
        material.metalness = 0;
        material.roughness = 1;
        o.castShadow = o.receiveShadow = true;
      }
    });
    const b = new THREE.Box3().setFromObject(terrain),
      c = b.getCenter(new THREE.Vector3()),
      s = b.getSize(new THREE.Vector3());
    vinfo = { c, d: Math.max(s.x, s.z), top: b.max.y, cz: requested.center_z };
    if (sunAt) setSun(...sunAt);
    build();
    setView("close");
  }

  function setView(mode?: string) {
    if (!vinfo) return;
    const { c, d, top, cz } = vinfo;
    if (mode === "close") {
      controls.target.set(0, cz, 0);
      camera.position.set(10, cz + 5, 13);
    } else if (mode === "top") {
      controls.target.copy(c);
      camera.position.set(c.x, top + d * 1.1, c.z + 0.01);
    } else {
      controls.target.copy(c);
      camera.position.set(c.x + d * 0.6, top + d * 0.5, c.z + d * 0.8);
    }
    controls.update();
    showPreset(mode);
    invalidate();
  }

  function snapshot() {
    draw();
    return glcv.toDataURL("image/png");
  }
  let downAt: [number, number] | null = null;
  const ray = new THREE.Raycaster(),
    ptr = new THREE.Vector2();
  glcv.addEventListener("pointerdown", (e) => {
    downAt = e.isPrimary ? [e.clientX, e.clientY] : null;
  });
  glcv.addEventListener("pointercancel", () => {
    downAt = null;
  });
  glcv.addEventListener("pointerup", (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || !batches || !pickCb)
      return;
    const r = glcv.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const meshes = [batches.leaves, batches.fruit].filter((mesh) => mesh.visible);
    const hit = ray.intersectObjects(meshes)[0];
    if (hit?.instanceId != null) pickCb(hit.instanceId * stride);
  });
  return {
    active: () => !!current,
    vresize,
    clear,
    loadScene,
    build,
    setStage,
    setSun,
    refresh,
    applyVis,
    setView,
    snapshot,
  };
}
