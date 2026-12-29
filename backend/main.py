from datetime import date, timedelta
import json, math, os, re, shutil, sys, tempfile, threading, time, uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Vercel loads main:app from the backend service directory.
if not __package__:
    sys.path.insert(0, str(ROOT))

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from backend.terrain_engine import build_twin
from backend import field_services as fs
from backend.market_api import router as market_router

# Vercel functions are read-only except /tmp, so keep writable data there.
STORAGE = Path(
    os.getenv("PINETWIN_STORAGE")
    or (
        Path(tempfile.gettempdir()) / "pinetwin"
        if os.getenv("VERCEL")
        else ROOT / "storage"
    )
)
FIELDS = STORAGE / "fields"
FIELDS.mkdir(parents=True, exist_ok=True)
# Writable storage may be ephemeral (/tmp on Vercel): seed it with the fields
# shipped in the repo so the viewer can still list and open them.
_SEEDED = ROOT / "storage" / "fields"
if STORAGE.resolve() != (ROOT / "storage").resolve() and _SEEDED.is_dir():
    for _src in _SEEDED.glob("*"):
        _dst = FIELDS / _src.name
        if _src.is_dir() and not _dst.exists():
            try:
                shutil.copytree(_src, _dst)
            except OSError:
                pass
JOBS: dict = {}
JOBS_LOCK = threading.Lock()
MAX_JOBS = max(1, int(os.getenv("PINETWIN_MAX_JOBS", "2")))
ADMIN_TOKEN = os.getenv("PINETWIN_ADMIN_TOKEN", "")
JOB_TTL = 3600
app = FastAPI(title="PineTwin")
app.include_router(market_router)


class Req(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius: float = Field(default=400, ge=100, le=1500)
    name: str = Field(default="", max_length=80)


def _atomic_write(path: Path, text: str):
    tmp = path.with_name(path.name + f".{uuid.uuid4().hex[:6]}.tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def _require_admin(request: Request):
    """Mutating admin actions: token when configured, otherwise loopback only."""
    if ADMIN_TOKEN:
        if request.headers.get("x-admin-token") == ADMIN_TOKEN:
            return
        raise HTTPException(403, "Admin token required")
    host = request.client.host if request.client else ""
    if host in {"127.0.0.1", "::1", "localhost", "testclient"}:
        return
    raise HTTPException(403, "Set PINETWIN_ADMIN_TOKEN to allow remote admin actions")


def _prune_jobs():
    now = time.time()
    for jid, job in list(JOBS.items()):
        if (
            job.get("status") in {"done", "error"}
            and now - job.get("finished", now) > JOB_TTL
        ):
            JOBS.pop(jid, None)


def run_job(jid: str, r: Req):
    job = JOBS[jid]
    d = FIELDS / jid
    created = False
    try:
        d.mkdir()
        created = True
        stats = build_twin(
            r.lat,
            r.lon,
            r.radius,
            str(d / "twin.glb"),
            plants_path=str(d / "plants.json"),
            progress=lambda p, m: job.update(progress=p, message=m),
        )
        meta = {
            "id": jid,
            "name": r.name.strip() or time.strftime("Field %d %b %H:%M"),
            "lat": r.lat,
            "lon": r.lon,
            "radius": r.radius,
            "created": time.time(),
            **stats,
        }
        _atomic_write(d / "meta.json", json.dumps(meta))
        job.update(status="done", progress=1, message="Done", field=meta)
    except Exception as ex:
        if created:
            shutil.rmtree(d, ignore_errors=True)
        job.update(status="error", message=f"{type(ex).__name__}: {ex}")
    finally:
        job["finished"] = time.time()


@app.post("/api/twin")
def start(r: Req):
    with JOBS_LOCK:
        _prune_jobs()
        if sum(1 for j in JOBS.values() if j.get("status") == "running") >= MAX_JOBS:
            raise HTTPException(429, "Too many builds in progress; try again shortly")
        jid = uuid.uuid4().hex[:8]
        while jid in JOBS or (FIELDS / jid).exists():
            jid = uuid.uuid4().hex[:8]
        JOBS[jid] = {"status": "running", "progress": 0.0, "message": "Starting"}
        try:
            threading.Thread(target=run_job, args=(jid, r), daemon=True).start()
        except RuntimeError:
            JOBS.pop(jid)
            raise
    return {"job": jid}


@app.get("/api/twin/{jid}")
def status(jid: str):
    job = JOBS.get(jid)
    if job is None:
        raise HTTPException(404, "Unknown job")
    return job.copy()


@app.get("/api/fields")
def fields():
    out = []
    for f in FIELDS.glob("*/meta.json"):
        try:
            meta = json.loads(f.read_text(encoding="utf-8"))
            if isinstance(meta, dict):
                created = meta.get("created", 0)
                if isinstance(created, (int, float)) and math.isfinite(created):
                    out.append(meta)
        except (OSError, ValueError, OverflowError):
            pass
    return sorted(out, key=lambda m: m.get("created", 0), reverse=True)


@app.delete("/api/fields/{fid}")
def delete(fid: str, request: Request):
    _require_admin(request)
    if not re.fullmatch(r"[a-f0-9]{8}", fid):
        raise HTTPException(400, "Bad id")
    d = FIELDS / fid
    with JOBS_LOCK:
        if JOBS.get(fid, {}).get("status") == "running":
            raise HTTPException(409, "Field build in progress")
        if not d.is_dir():
            raise HTTPException(404, "Unknown field")
        try:
            shutil.rmtree(d)
        except OSError as ex:
            raise HTTPException(500, f"Could not delete field: {ex}")
        JOBS.pop(fid, None)
    return {"ok": True}


def _bad(ex):
    return HTTPException(502, f"{type(ex).__name__}: {ex}")


@app.get("/api/weather")
def weather(
    plant: str,
    lat: float = Query(ge=-90, le=90),
    lon: float = Query(ge=-180, le=180),
    horizon: int = 720,
):
    horizon = min(max(horizon, 60), 900)
    try:
        start = date.fromisoformat(plant)
        if start.isoformat() != plant:
            raise ValueError("Noncanonical date")
        start + timedelta(days=horizon)
    except (ValueError, OverflowError):
        raise HTTPException(422, "plant must be an ISO date (YYYY-MM-DD) with a valid weather horizon")
    try:
        return {"days": fs.weather_series(lat, lon, plant, horizon)}
    except Exception as ex:
        raise _bad(ex)


@app.get("/api/market/places")
def places(lat: float = Query(ge=-90, le=90), lon: float = Query(ge=-180, le=180)):
    try:
        return {"places": fs.nearby_places(lat, lon)}
    except Exception as ex:
        raise _bad(ex)


@app.get("/api/ndvi/{fid}")
def ndvi(fid: str):
    if not re.fullmatch(r"[a-f0-9]{8}", fid):
        raise HTTPException(400, "Bad id")
    d = FIELDS / fid
    mp = d / "meta.json"
    if not mp.exists():
        raise HTTPException(404, "Unknown field")
    cp = d / "ndvi.json"
    try:
        if time.time() - cp.stat().st_mtime < 86400:
            cached = json.loads(cp.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and cached.get("grid"):
                return cached
    except (OSError, ValueError):
        pass
    try:
        m = json.loads(mp.read_text(encoding="utf-8"))
        out = fs.ndvi(m["lat"], m["lon"], m["radius"])
    except Exception as ex:
        raise _bad(ex)
    if out.get("grid"):
        try:
            _atomic_write(cp, json.dumps(out))
        except OSError:
            pass
    return out


app.mount("/storage", StaticFiles(directory=STORAGE, check_dir=False), name="storage")
_dist = ROOT / "frontend" / "dist"
if _dist.is_dir():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="frontend")
