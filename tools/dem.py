"""Height data for the Niseko area, from GSI Japan's 10 m elevation tiles (text format).

Tiles are cached in ../../files/dem so the build can run again without the network.
"""
import math
import os
import time
import urllib.request

Z = 14
N = 2 ** Z
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.normpath(os.path.join(HERE, "..", "..", "files", "dem"))
URL = "https://cyberjapandata.gsi.go.jp/xyz/dem/{z}/{x}/{y}.txt"

_tiles = {}


def tile_xy(lat, lon):
    """Fractional tile coordinates (Web Mercator) for a point."""
    x = (lon + 180.0) / 360.0 * N
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * N
    return x, y


def tile_to_latlon(x, y):
    lon = x / N * 360.0 - 180.0
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / N))))
    return lat, lon


def _load(tx, ty):
    key = (tx, ty)
    if key in _tiles:
        return _tiles[key]
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{Z}_{tx}_{ty}.txt")
    if not os.path.exists(path):
        req = urllib.request.Request(
            URL.format(z=Z, x=tx, y=ty), headers={"User-Agent": "ski-map-build/0.1"}
        )
        try:
            data = urllib.request.urlopen(req, timeout=40).read()
        except Exception as exc:  # a missing tile means sea or no data
            print("  dem tile failed", tx, ty, exc)
            data = b""
        with open(path, "wb") as fh:
            fh.write(data)
        time.sleep(0.15)
    grid = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            row = []
            for v in line.split(","):
                try:
                    row.append(float(v))
                except ValueError:
                    row.append(float("nan"))
            grid.append(row)
    if len(grid) != 256:
        grid = None
    _tiles[key] = grid
    return grid


def _px(gx, gy):
    """Height at a global pixel (integer) position."""
    grid = _load(gx // 256, gy // 256)
    if grid is None:
        return float("nan")
    return grid[gy % 256][gx % 256]


def height(lat, lon):
    """Height in metres at a point, bilinear between the four nearest cells."""
    x, y = tile_xy(lat, lon)
    fx = x * 256 - 0.5
    fy = y * 256 - 0.5
    x0 = math.floor(fx)
    y0 = math.floor(fy)
    dx = fx - x0
    dy = fy - y0
    h00 = _px(x0, y0)
    h10 = _px(x0 + 1, y0)
    h01 = _px(x0, y0 + 1)
    h11 = _px(x0 + 1, y0 + 1)
    vals = [h00, h10, h01, h11]
    good = [v for v in vals if v == v]
    if not good:
        return float("nan")
    if len(good) < 4:
        return sum(good) / len(good)
    return (
        h00 * (1 - dx) * (1 - dy)
        + h10 * dx * (1 - dy)
        + h01 * (1 - dx) * dy
        + h11 * dx * dy
    )


def tile_range(south, west, north, east):
    x0, y0 = tile_xy(north, west)
    x1, y1 = tile_xy(south, east)
    return int(x0), int(y0), int(x1), int(y1)


def mosaic(south, west, north, east):
    """All whole tiles covering the box, as one big grid, with its exact bounds."""
    tx0, ty0, tx1, ty1 = tile_range(south, west, north, east)
    rows = []
    for ty in range(ty0, ty1 + 1):
        grids = [_load(tx, ty) for tx in range(tx0, tx1 + 1)]
        for r in range(256):
            row = []
            for g in grids:
                row.extend(g[r] if g else [float("nan")] * 256)
            rows.append(row)
    n_lat, w_lon = tile_to_latlon(tx0, ty0)
    s_lat, e_lon = tile_to_latlon(tx1 + 1, ty1 + 1)
    return rows, (s_lat, w_lon, n_lat, e_lon)
