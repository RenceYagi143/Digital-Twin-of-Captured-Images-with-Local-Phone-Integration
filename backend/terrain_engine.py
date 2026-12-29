"""Builds a textured 3D twin (terrain + buildings + trees) of a lat/lon area -> GLB."""

import io, json, math, random
from concurrent.futures import ThreadPoolExecutor
import numpy as np, requests, trimesh
from PIL import Image
from shapely.geometry import Polygon, Point

UA = {"User-Agent": "3D-Digital-Twinning-Practice/1.0"}
TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
M_LAT = 111320.0
GRID = 220
PLANT_MAX_N, PLANT_DX, PLANT_DY = 100000, 0.45, 0.55


def _interp(xs, ys, z):
    """Fast bilinear sampler over a regular grid (z[j, i] at xs[i], ys[j])."""
    xs, ys, z = np.asarray(xs, float), np.asarray(ys, float), np.asarray(z, float)
    x0, y0 = xs[0], ys[0]
    sx = (xs[-1] - x0) / max(len(xs) - 1, 1)
    sy = (ys[-1] - y0) / max(len(ys) - 1, 1)

    def sample(x, y):
        fx = np.clip((np.asarray(x, float) - x0) / sx, 0, len(xs) - 1)
        fy = np.clip((np.asarray(y, float) - y0) / sy, 0, len(ys) - 1)
        i = np.minimum(np.floor(fx).astype(int), len(xs) - 2)
        j = np.minimum(np.floor(fy).astype(int), len(ys) - 2)
        tx, ty = fx - i, fy - j
        return (
            z[j, i] * (1 - tx) * (1 - ty)
            + z[j, i + 1] * tx * (1 - ty)
            + z[j + 1, i] * (1 - tx) * ty
            + z[j + 1, i + 1] * tx * ty
        )

    return sample


def _tile(lat, lon, z):
    n = 2**z
    return (
        (lon + 180) / 360 * n,
        (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n,
    )


def _mosaic(s, w, n, e, z, url):
    while True:
        fx0, fy0 = _tile(n, w, z)
        fx1, fy1 = _tile(s, e, z)
        x0, y0 = max(0, int(fx0)), max(0, int(fy0))
        x1 = min(2**z - 1, math.ceil(fx1) - 1)
        y1 = min(2**z - 1, math.ceil(fy1) - 1)
        # Limit memory and tile requests for fields near the Mercator poles.
        if (x1 - x0 + 1) * (y1 - y0 + 1) <= 256:
            break
        z -= 1
    sess = requests.Session()
    sess.headers.update(UA)

    def get(xy):
        x, y = xy
        r = sess.get(url.format(z=z, x=x, y=y), timeout=30)
        r.raise_for_status()
        return xy, Image.open(io.BytesIO(r.content)).convert("RGB")

    coords = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
    canvas = Image.new("RGB", ((x1 - x0 + 1) * 256, (y1 - y0 + 1) * 256))
    with sess, ThreadPoolExecutor(8) as ex:
        for (x, y), im in ex.map(get, coords):
            canvas.paste(im, ((x - x0) * 256, (y - y0) * 256))
    box = (
        round((fx0 - x0) * 256),
        round((fy0 - y0) * 256),
        round((fx1 - x0) * 256),
        round((fy1 - y0) * 256),
    )
    return canvas.crop(box)


def _dem(s, w, n, e, size):
    img = np.asarray(_mosaic(s, w, n, e, 14, TERRARIUM), dtype=np.float64)
    elev = img[..., 0] * 256 + img[..., 1] + img[..., 2] / 256 - 32768
    return np.asarray(
        Image.fromarray(elev.astype("float32")).resize((size, size), Image.BILINEAR)
    )


def _overpass(query):
    last = None
    for url in OVERPASS:
        try:
            r = requests.post(url, data={"data": query}, headers=UA, timeout=90)
            r.raise_for_status()
            return r.json()["elements"]
        except Exception as ex:
            last = ex
    print("Overpass failed:", last)
    return []


def _height(tags):
    try:
        if "height" in tags:
            height = float(str(tags["height"]).split()[0])
        elif "building:levels" in tags:
            height = float(tags["building:levels"]) * 3.2 + 1
        else:
            return 6.0
        if math.isfinite(height) and height > 0:
            return height
    except (ValueError, TypeError, IndexError):
        pass
    return 6.0


def make_plants(tex, radius_m, height_at_xy):
    """Place individual plants (spacing dx x dy m) on vegetated pixels, aligned to the bed direction."""
    img = np.asarray(tex, dtype=np.float32)
    H, W, _ = img.shape
    R, G, B = img[..., 0], img[..., 1], img[..., 2]
    veg = ((2 * G - R - B) > 0) & (G >= R)
    gray = img.mean(2)
    c, hw = W // 2, max(8, int(60 * W / (2 * radius_m)))
    gy, gx = np.gradient(gray[c - hw : c + hw, c - hw : c + hw])
    theta = (
        0.5 * math.atan2(2 * (gx * gy).sum(), (gx * gx - gy * gy).sum()) + math.pi / 2
    )
    ux, uy = (
        math.cos(theta),
        -math.sin(theta),
    )  # bed direction in world (x east, y north)
    rf = min(radius_m, math.sqrt(PLANT_MAX_N * PLANT_DX * PLANT_DY / math.pi))
    A, Bv = np.meshgrid(np.arange(-rf, rf, PLANT_DX), np.arange(-rf, rf, PLANT_DY))
    rng = np.random.default_rng(1)
    A = A + rng.uniform(-0.06, 0.06, A.shape)
    Bv = Bv + rng.uniform(-0.06, 0.06, Bv.shape)
    X, Y = A * ux - Bv * uy, A * uy + Bv * ux
    ok = (X**2 + Y**2 < rf**2) & (
        (np.arange(Bv.shape[0])[:, None] % 8) < 6
    )  # 2-row walking aisle every 8 rows
    X, Y = X[ok], Y[ok]
    col = np.clip(((X + radius_m) / (2 * radius_m) * W).astype(int), 0, W - 1)
    row = np.clip(((radius_m - Y) / (2 * radius_m) * H).astype(int), 0, H - 1)
    keep = veg[row, col]
    X, Y = X[keep][:PLANT_MAX_N], Y[keep][:PLANT_MAX_N]
    Z = height_at_xy(X, Y)
    return X, Y, Z


def build_twin(lat, lon, radius_m, out_path, plants_path=None, progress=None):
    radius_m = min(max(radius_m, 100), 1500)
    P = lambda p, m: progress(p, m) if progress else None
    P(0.05, "Downloading elevation tiles")
    dlat = radius_m / M_LAT
    kx = M_LAT * math.cos(math.radians(lat))
    dlon = radius_m / kx
    s, n, w, e = lat - dlat, lat + dlat, lon - dlon, lon + dlon
    if not (-85.05112878 <= s <= n <= 85.05112878 and -180 <= w <= e <= 180):
        raise ValueError("Field extends beyond supported map tile bounds")
    loc = lambda la, lo: (
        (lo - lon) * kx,
        (la - lat) * M_LAT,
    )  # local metres (x east, y north)

    # ---- terrain ----
    dem = _dem(s, w, n, e, GRID)  # row 0 = north
    xs = np.linspace(-radius_m, radius_m, GRID)
    ys = np.linspace(radius_m, -radius_m, GRID)
    X, Y = np.meshgrid(xs, ys)
    verts = np.column_stack([X.ravel(), Y.ravel(), dem.ravel()])
    uv = np.column_stack(
        [
            ((X.ravel() + radius_m) / (2 * radius_m)),
            ((Y.ravel() + radius_m) / (2 * radius_m)),
        ]
    )
    idx = np.arange(GRID * GRID).reshape(GRID, GRID)
    a, b, c, d = (
        idx[:-1, :-1].ravel(),
        idx[:-1, 1:].ravel(),
        idx[1:, :-1].ravel(),
        idx[1:, 1:].ravel(),
    )
    faces = np.concatenate([np.column_stack([a, c, b]), np.column_stack([b, c, d])])
    P(0.30, "Downloading satellite imagery")
    tex = _mosaic(s, w, n, e, 17 if radius_m <= 500 else 16, ESRI)
    terrain = trimesh.Trimesh(
        verts,
        faces,
        process=False,
        visual=trimesh.visual.TextureVisuals(uv=uv, image=tex),
    )
    ground = _interp(xs, ys[::-1], dem[::-1])

    rot = trimesh.transformations.rotation_matrix(-math.pi / 2, [1, 0, 0])
    scene = trimesh.Scene()
    scene.add_geometry(terrain, node_name="terrain", geom_name="terrain", transform=rot)
    P(0.55, "Reading buildings and trees from OpenStreetMap")
    bbox = f"({s},{w},{n},{e})"
    els = _overpass(
        f'[out:json][timeout:60];(way["building"]{bbox};way["natural"="wood"]{bbox};'
        f'way["landuse"="forest"]{bbox};node["natural"="tree"]{bbox};);out geom;'
    )

    P(0.72, "Building 3D objects")
    # ---- buildings ----
    b_meshes, tree_pts, areas = [], [], []
    for el in els:
        tags = el.get("tags", {})
        if el["type"] == "node":
            tree_pts.append(loc(el["lat"], el["lon"]))
            continue
        pts = [loc(p["lat"], p["lon"]) for p in el.get("geometry", [])]
        if len(pts) < 4:
            continue
        poly = Polygon(pts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty or poly.geom_type != "Polygon":
            continue
        if "building" in tags:
            h = _height(tags)
            zs = [ground(x, y) for x, y in poly.exterior.coords]
            m = trimesh.creation.extrude_polygon(poly, h + (max(zs) - min(zs)))
            m.apply_translation([0, 0, min(zs) - 0.2])
            m.visual.face_colors = [205, 195, 180, 255]
            b_meshes.append(m)
        else:
            areas.append(poly)
    if b_meshes:
        scene.add_geometry(
            trimesh.util.concatenate(b_meshes),
            node_name="buildings",
            geom_name="buildings",
            transform=rot,
        )

    # ---- trees (mapped trees + scattered inside forest polygons) ----
    rng = random.Random(1)
    for poly in areas:
        minx, miny, maxx, maxy = poly.bounds
        for _ in range(min(int(poly.area / 60), 800)):
            p = Point(rng.uniform(minx, maxx), rng.uniform(miny, maxy))
            if poly.contains(p):
                tree_pts.append((p.x, p.y))
    tree_pts = [p for p in tree_pts if abs(p[0]) < radius_m and abs(p[1]) < radius_m][
        :3000
    ]
    t_meshes = []
    for x, y in tree_pts:
        h = rng.uniform(6, 14)
        z = ground(x, y)
        trunk = trimesh.creation.cylinder(radius=0.25, height=h * 0.4, sections=6)
        trunk.apply_translation([x, y, z + h * 0.2])
        trunk.visual.face_colors = [90, 60, 35, 255]
        crown = trimesh.creation.icosphere(subdivisions=1, radius=h * 0.3)
        crown.apply_translation([x, y, z + h * 0.65])
        crown.visual.face_colors = [40, 110, 45, 255]
        t_meshes += [trunk, crown]
    if t_meshes:
        scene.add_geometry(
            trimesh.util.concatenate(t_meshes),
            node_name="trees",
            geom_name="trees",
            transform=rot,
        )

    P(0.85, "Planting the crop")
    # ---- plantation (individual plants, rendered as instances in the viewer) ----
    n_plants, cz = 0, float(ground(0, 0))
    if plants_path:
        X, Y, Z = make_plants(tex, radius_m, ground)
        with open(plants_path, "w") as f:
            json.dump(
                {
                    "x": np.round(X, 2).tolist(),
                    "y": np.round(Y, 2).tolist(),
                    "z": np.round(Z, 2).tolist(),
                    "center_z": cz,
                },
                f,
            )
        n_plants = len(X)

    P(0.93, "Exporting 3D model")
    # ---- export (Z-up -> glTF Y-up) ----
    scene.export(out_path)
    return {
        "plants": n_plants,
        "buildings": len(b_meshes),
        "trees": len(tree_pts),
        "min_elev": float(dem.min()),
        "max_elev": float(dem.max()),
        "size_m": radius_m * 2,
    }
