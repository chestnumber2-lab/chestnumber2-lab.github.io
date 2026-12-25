#!/usr/bin/env python3
"""Turn ECMWF open forecast data into small files the Hawa map can read.

Usage:  python build_data.py OUTPUT_FOLDER [--force]

1. Finds the newest complete 00Z or 12Z run on ECMWF's public mirrors.
2. Downloads only the fields needed (the .index file gives their positions).
3. Cuts out South Asia and writes map frames, point-forecast blocks and
   manifest.json. The old data is replaced only after everything succeeded.

Data: ECMWF open data, CC BY 4.0. Credit is shown on the map; keep it there.
"""
import argparse, datetime as dt, gzip, json, os, shutil, struct, sys, time
from concurrent.futures import ThreadPoolExecutor

import eccodes
import numpy as np
import requests

MIRRORS = [
    "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com",
    "https://storage.googleapis.com/ecmwf-open-data",
    "https://data.ecmwf.int/forecasts",
]
if os.environ.get("HAWA_MIRRORS"):                      # used by the test
    MIRRORS = os.environ["HAWA_MIRRORS"].split(",")

STEPS = list(range(0, 121, 3))
if os.environ.get("HAWA_STEPS"):
    STEPS = [int(s) for s in os.environ["HAWA_STEPS"].split(",")]
SOUTH, NORTH, WEST, EAST = 0.0, 42.0, 58.0, 104.0
LEVELS = [850, 700, 500, 300, 200]
SFC = ["10u", "10v", "2t", "2d", "tp", "tcc", "msl"]    # must exist
SFC_OPTIONAL = ["10fg", "10fg3"]                        # gusts: 10fg to 90 h, 10fg3 from 93 h; hidden if absent
BLOCK = 16                                              # point block, grid cells
FORMAT = 2

# Point forecast variables: name -> multiplier used to store them as integers
POINT = {"t": 10, "rh": 1, "u": 10, "v": 10, "gust": 10, "rain": 10, "cloud": 1, "msl": 10}
NODATA = -32768

# If a field falls outside these limits something is wrong: stop, keep old data
LIMITS = {"t": (-75, 60), "tl": (-100, 60), "rh": (0, 100), "wind": (-120, 120), "gust": (0, 120),
          "rain": (0, 800), "cloud": (0, 100), "msl": (880, 1090)}

http = requests.Session()
http.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=16))


class NotReady(Exception):
    pass


def get(path, headers=None, tries=3):
    """Fetch a path, moving on to the next mirror if one fails."""
    last = None
    for attempt in range(tries):
        for base in MIRRORS:
            try:
                r = http.get(f"{base}/{path}", headers=headers, timeout=90)
                if r.status_code in (200, 206):
                    if headers and r.status_code != 206:
                        raise IOError("mirror ignored the byte range")
                    return r.content
                last = f"{r.status_code} from {base}"
            except (requests.RequestException, IOError) as e:
                last = f"{type(e).__name__} from {base}"
        time.sleep(3 * (attempt + 1))
    raise IOError(f"could not download {path}: {last}")


def exists(path):
    for base in MIRRORS:
        try:
            r = http.get(f"{base}/{path}", timeout=30)
            if r.status_code == 200 and r.content.strip().startswith(b"{"):
                return True
        except requests.RequestException:
            pass
    return False


def stem(run, step, res, kind=""):
    return f"{run:%Y%m%d}/{run:%H}z/ifs/{res}/oper/{run:%Y%m%d%H}0000-{step}h-oper-fc{kind}"


def find_run(now):
    t = now.replace(minute=0, second=0, microsecond=0)
    t = t.replace(hour=12 if t.hour >= 12 else 0)
    runs = [t - dt.timedelta(hours=12 * i) for i in range(4)]
    last = STEPS[-1]
    for sfc_res, kind in (("0p1", "-sfc"), ("0p25", "")):
        for run in runs:
            if exists(stem(run, last, sfc_res, kind) + ".index") and exists(stem(run, last, "0p25") + ".index"):
                return run, sfc_res, kind
    raise NotReady("no complete ECMWF run found on any mirror")


def read_index(path):
    out = {}
    for line in get(path + ".index").decode().splitlines():
        if line.strip():
            r = json.loads(line)
            out[(r["param"], int(r.get("levelist") or 0))] = (r["_offset"], r["_length"])
    return out


def decode(blob):
    """GRIB message -> (array north to south / west to east over our area, step)."""
    h = eccodes.codes_new_from_message(blob)
    try:
        g = lambda k: eccodes.codes_get(h, k)
        if g("gridType") != "regular_ll" or g("jScansPositively") or g("iScansNegatively"):
            raise ValueError("unexpected grid layout")
        ni, nj = g("Ni"), g("Nj")
        d = 360.0 / ni
        lat0, lon0 = g("latitudeOfFirstGridPointInDegrees"), g("longitudeOfFirstGridPointInDegrees")
        v = eccodes.codes_get_values(h).reshape(nj, ni)
        if g("bitmapPresent"):
            v = np.where(v == g("missingValue"), np.nan, v)
        j0, j1 = round((lat0 - NORTH) / d), round((lat0 - SOUTH) / d)
        i = (round((WEST - lon0) / d) + np.arange(round((EAST - WEST) / d) + 1)) % ni
        return v[j0:j1 + 1][:, i].astype(np.float32), d, int(g("endStep"))
    finally:
        eccodes.codes_release(h)


def fetch_fields(path, step, wanted, optional=()):
    idx = read_index(path)
    out = {}
    for key in list(wanted) + list(optional):
        if key not in idx:
            if key in optional:
                continue
            raise KeyError(f"{key} missing from {path}")
        off, length = idx[key]
        blob = get(path + ".grib2", {"Range": f"bytes={off}-{off + length - 1}"})
        if len(blob) != length or blob[:4] != b"GRIB" or blob[-4:] != b"7777":
            raise IOError(f"damaged field {key} in {path}")
        out[key], res, got = decode(blob)
        if got != step:
            raise ValueError(f"wrong forecast hour for {key}: {got} instead of {step}")
    return out


def check(name, a):
    lo, hi = LIMITS[name]
    if np.nanmin(a) < lo or np.nanmax(a) > hi:
        raise ValueError(f"{name} out of range: {np.nanmin(a):.1f} to {np.nanmax(a):.1f}")


def write_frame(path, *bands):
    """gzip( [min, max] float32 per band, then bytes 0-254 (255 = no data),
    each byte stored as the difference from its left neighbour )."""
    head, body = b"", b""
    for a in bands:
        lo, hi = float(np.nanmin(a)), float(np.nanmax(a))
        hi = max(hi, lo + 1e-3)
        q = np.where(np.isnan(a), 255, np.rint((np.nan_to_num(a) - lo) / (hi - lo) * 254)).astype(np.uint8)
        q[:, 1:] = q[:, 1:] - q[:, :-1].copy()          # wraps around, by design
        head += struct.pack("<2f", lo, hi)
        body += q.tobytes()
    with open(path, "wb") as f:
        f.write(gzip.compress(head + body, 7, mtime=0))


def rel_humidity(t, td):
    e = lambda x: np.exp(17.625 * x / (243.04 + x))
    return np.clip(100 * e(td) / e(t), 0, 100)


def build(out, force=False, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    run, sfc_res, kind = find_run(now)
    run_id = f"{run:%Y%m%d%H}"
    mf = os.path.join(out, "manifest.json")
    if not force and os.path.exists(mf):
        old = json.load(open(mf))
        if old.get("run_id", "") >= run_id and old.get("format") == FORMAT and old.get("surface") == sfc_res:
            print(f"Already have run {old['run_id']}; nothing to do")
            return
    print(f"Building run {run_id} (surface {sfc_res}, upper air 0p25)")
    tmp = out.rstrip("/") + ".new"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(f"{tmp}/{run_id}/pt")
    fdir = f"{tmp}/{run_id}"

    # Step 0 extras: surface pressure hides upper levels that lie below ground
    p0 = stem(run, 0, sfc_res, kind)
    first = fetch_fields(p0, 0, [("sp", 0)], [("z", 0)])
    sp = first[("sp", 0)] / 100
    ny, nx = sp.shape
    elev = first.get(("z", 0))
    if elev is not None:
        write_frame(f"{fdir}/elev.wx", elev / 9.80665)

    def one_step(step):
        s = fetch_fields(stem(run, step, sfc_res, kind), step, [(p, 0) for p in SFC], [(p, 0) for p in SFC_OPTIONAL])
        u = fetch_fields(stem(run, step, "0p25"), step, [(p, l) for l in LEVELS for p in ("u", "v", "t")])
        r = {"u": s[("10u", 0)], "v": s[("10v", 0)], "t": s[("2t", 0)] - 273.15,
             "tp": s[("tp", 0)] * 1000, "msl": s[("msl", 0)] / 100,
             "cloud": np.clip(s[("tcc", 0)] * (100 if np.nanmax(s[("tcc", 0)]) <= 1.01 else 1), 0, 100)}
        r["rh"] = rel_humidity(r["t"], s[("2d", 0)] - 273.15)
        gust = s.get(("10fg3", 0), s.get(("10fg", 0)))
        if gust is not None:
            r["gust"] = gust
        for n in ("t", "rh", "cloud", "msl"):
            check(n, r[n])
        check("wind", r["u"]); check("wind", r["v"])
        if "gust" in r:
            check("gust", r["gust"])
        write_frame(f"{fdir}/wind_sfc_{step}.wx", r["u"], r["v"])
        write_frame(f"{fdir}/temp_sfc_{step}.wx", r["t"])
        for n in ("rh", "cloud", "msl"):
            write_frame(f"{fdir}/{n}_sfc_{step}.wx", r[n])
        for l in LEVELS:
            uu, vv, tt = u[("u", l)], u[("v", l)], u[("t", l)] - 273.15
            check("wind", uu); check("wind", vv); check("tl", tt)
            yi = np.linspace(0, ny - 1, uu.shape[0]).round().astype(int)
            xi = np.linspace(0, nx - 1, uu.shape[1]).round().astype(int)
            under = sp[yi][:, xi] < l
            uu, vv, tt = (np.where(under, np.nan, a) for a in (uu, vv, tt))
            write_frame(f"{fdir}/wind_{l}_{step}.wx", uu, vv)
            write_frame(f"{fdir}/temp_{l}_{step}.wx", tt)
        print(f"  +{step} h", flush=True)
        return step, r, uu.shape

    with ThreadPoolExecutor(int(os.environ.get("HAWA_THREADS", 6))) as pool:
        done = {}
        for step, r, pl_shape in pool.map(one_step, STEPS):
            done[step] = r

    # Rain comes as a running total; turn it into rain per time step
    prev = np.zeros((ny, nx), np.float32)
    for k, step in enumerate(STEPS):
        tp = done[step].pop("tp")
        rain = np.clip(tp - prev, 0, None) if step else np.zeros_like(prev)
        prev = np.maximum(prev, tp)
        check("rain", rain)
        done[step]["rain"] = rain
        write_frame(f"{fdir}/rain_sfc_{step}.wx", np.sqrt(rain))

    have_gust = all("gust" in done[s] for s in STEPS[1:])
    if have_gust:                                       # gusts are "max since last step"
        for step in STEPS:
            src = done[step].get("gust") if step else done[STEPS[1]]["gust"]
            write_frame(f"{fdir}/gust_sfc_{step}.wx", src)

    # Point forecasts: all variables and hours for a small block of grid cells
    cube = np.full((len(POINT), len(STEPS), ny, nx), NODATA, np.int16)
    for a, (name, mul) in enumerate(POINT.items()):
        for k, step in enumerate(STEPS):
            f = done[step].get(name)
            if f is not None and not (name == "gust" and (step == 0 or not have_gust)):
                cube[a, k] = np.where(np.isnan(f), NODATA, np.rint(np.nan_to_num(f) * mul))
    for j in range(0, ny, BLOCK):
        for i in range(0, nx, BLOCK):
            b = cube[:, :, j:j + BLOCK, i:i + BLOCK]
            b = b.transpose(0, 2, 3, 1).astype("<i2").tobytes()   # var, row, col, step
            with open(f"{fdir}/pt/{j // BLOCK}_{i // BLOCK}.wx", "wb") as f:
                f.write(gzip.compress(b, 7, mtime=0))

    grid = lambda shape: {"ny": shape[0], "nx": shape[1], "south": SOUTH, "north": NORTH, "west": WEST, "east": EAST}
    manifest = {
        "format": FORMAT, "run_id": run_id, "run": f"{run:%Y-%m-%dT%H:00:00Z}",
        "built": f"{now:%Y-%m-%dT%H:%M:%SZ}", "surface": sfc_res, "steps": STEPS, "levels": LEVELS,
        "grids": {"sfc": grid((ny, nx)), "pl": grid(pl_shape)},
        "layers": ["wind", "rain", "temp", "cloud", "rh", "msl"] + (["gust"] if have_gust else []),
        "elev": elev is not None, "block": BLOCK, "point": POINT,
        "sample": bool(os.environ.get("HAWA_SAMPLE")),
        "credit": "Contains modified ECMWF open data, CC BY 4.0",
    }
    with open(f"{tmp}/manifest.json", "w") as f:
        json.dump(manifest, f)
    old = out.rstrip("/") + ".old"
    shutil.rmtree(old, ignore_errors=True)
    if os.path.exists(out):
        os.rename(out, old)
    os.rename(tmp, out)
    shutil.rmtree(old, ignore_errors=True)
    size = sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(out) for f in fs)
    if not have_gust:
        print("::warning::Gusts missing for some hours; the Gusts layer is hidden")
    d = [round(done[s]["t"][round((NORTH - 28.6) * (ny - 1) / (NORTH - SOUTH)), round((77.2 - WEST) * (nx - 1) / (EAST - WEST))].item(), 1) for s in STEPS[:9]]
    print(f"Check, New Delhi temperature every {STEPS[1] - STEPS[0]} h: {d}")
    print(f"Done: run {run_id}, {size / 1e6:.0f} MB, layers {manifest['layers']}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    try:
        build(a.out, a.force)
    except Exception as e:                              # keep the old data, but say so
        print(f"::error::Weather data not updated: {e}")
        sys.exit(1)
