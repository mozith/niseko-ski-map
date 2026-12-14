"""Build the "how steep is it" overlay for the map, from GSI Japan's height tiles.

Writes docs/slope/{z}/{x}/{y}.png (256 px, see-through colour bands) and
docs/slope/legend.json (what each colour means, plus bounds and zooms).

How it works, in order:
  1. Join the zoom 14 height tiles into one big grid, so nothing stops at a tile edge.
  2. Smooth the heights a little (the source is a 10 m grid stretched to 7 m cells,
     which leaves small steps that would read as noise).
  3. Work out the slope angle of every cell with Horn's 3 by 3 method, using the
     real size of a cell on the ground at its latitude.
  4. Smooth the angles a little, sort them into bands, and cut the tiles.
  5. Zoom 13 and 12 are the zoom 14 angles averaged 2 by 2, then banded the same way.

Height tiles are cached in ../../files/dem, so a second run needs no network.
Safe to run again: it writes the same files over the old ones.
Python standard library only.
"""
import json
import math
import os
import struct
import sys
import time
import urllib.error
import urllib.request
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.normpath(os.path.join(HERE, "..", "..", "files", "dem"))
OUT = os.path.normpath(os.path.join(HERE, "..", "docs", "slope"))
URL = "https://cyberjapandata.gsi.go.jp/xyz/dem/{z}/{x}/{y}.txt"
AGENT = "ski-map-build/0.1"
PAUSE = 0.4                                  # seconds between downloads

BOX = (42.82, 140.60, 42.90, 140.72)         # south, west, north, east: all four Niseko United resorts
MINZOOM, MAXZOOM = 12, 14
EARTH = 40075016.686                         # metres round the equator

# Bands, in degrees. The first one is drawn fully see-through.
# Colour and strength are picked so each step up looks stronger than the one before.
BANDS = [
    {"from": 0, "to": 8, "color": "#ffffff", "alpha": 0.0,
     "label": "Flat or gentle", "who": "Easy ground, no tint on the map"},
    {"from": 8, "to": 15, "color": "#3fae5a", "alpha": 0.30,
     "label": "Gentle slope", "who": "Comfortable for beginners"},
    {"from": 15, "to": 22, "color": "#f2a31b", "alpha": 0.42,
     "label": "Getting steep", "who": "Like a red run. Confident turns needed"},
    {"from": 22, "to": 30, "color": "#e0392b", "alpha": 0.50,
     "label": "Steep", "who": "Like a black run. Not for learners"},
    {"from": 30, "to": 90, "color": "#7a2f9b", "alpha": 0.58,
     "label": "Very steep", "who": "Experts only"},
]
EDGES = [b["from"] for b in BANDS[1:]]       # 8, 15, 22, 30


def tile_xy(lat, lon, z):
    """Tile column and row (as fractions) for a point."""
    n = 2 ** z
    return ((lon + 180.0) / 360.0 * n,
            (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n)


def tile_lat(y, z):
    """Latitude of a tile row line (y may be a fraction)."""
    return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / 2 ** z))))


def tile_lon(x, z):
    return x / 2 ** z * 360.0 - 180.0


def tile_span(z):
    """First and last tile, each way, that touch the box at this zoom."""
    x0, y0 = tile_xy(BOX[2], BOX[1], z)
    x1, y1 = tile_xy(BOX[0], BOX[3], z)
    return int(x0), int(y0), int(x1), int(y1)


def fetch(z, x, y, stats):
    """One height tile as 256 rows of floats (nan where there is no data)."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{z}_{x}_{y}.txt")
    if not os.path.exists(path):
        req = urllib.request.Request(URL.format(z=z, x=x, y=y), headers={"User-Agent": AGENT})
        try:
            data = urllib.request.urlopen(req, timeout=40).read()
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise
            data = b""                       # no tile here means sea or no survey
        with open(path, "wb") as fh:
            fh.write(data)
        stats["fetched"] += 1
        time.sleep(PAUSE)
    nan = float("nan")
    rows = []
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
                    row.append(nan)
            rows.append(row)
    if len(rows) != 256 or any(len(r) != 256 for r in rows):
        stats["empty"] += 1
        return [[nan] * 256 for _ in range(256)]
    return rows


def fill_gaps(rows):
    """Give no-data cells the nearest height in their row, and remember where they were."""
    holes = []
    for r, row in enumerate(rows):
        if all(v == v for v in row):
            continue
        last = None
        for c, v in enumerate(row):
            if v == v:
                last = v
            else:
                holes.append((r, c))
                if last is not None:
                    row[c] = last
        nxt = None
        for c in range(len(row) - 1, -1, -1):
            if row[c] == row[c]:
                nxt = row[c]
            elif nxt is not None:
                row[c] = nxt
        if row[0] != row[0]:                 # a whole row with nothing in it
            rows[r] = [0.0] * len(row)
    return holes


def blur5(rows):
    """Soft blur with weights 1 4 6 4 1 each way. Edges repeat the last cell."""
    out = []
    for row in rows:
        p = [row[0], row[0]] + row + [row[-1], row[-1]]
        out.append([(a + 4 * b + 6 * c + 4 * d + e) / 16.0
                    for a, b, c, d, e in zip(p, p[1:], p[2:], p[3:], p[4:])])
    p = [out[0], out[0]] + out + [out[-1], out[-1]]
    return [[(a + 4 * b + 6 * c + 4 * d + e) / 16.0
             for a, b, c, d, e in zip(p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4])]
            for i in range(len(out))]


def blur3(rows):
    """Lighter blur, weights 1 2 1 each way."""
    out = []
    for row in rows:
        p = [row[0]] + row + [row[-1]]
        out.append([(a + 2 * b + c) / 4.0 for a, b, c in zip(p, p[1:], p[2:])])
    p = [out[0]] + out + [out[-1]]
    return [[(a + 2 * b + c) / 4.0 for a, b, c in zip(p[i], p[i + 1], p[i + 2])]
            for i in range(len(out))]


def slope_degrees(rows, top_row, z):
    """Slope angle of every cell, Horn's method. top_row is the global pixel row of rows[0]."""
    h = len(rows)
    # for each row: left+2*mid+right (used for the north-south change)
    across = []
    for row in rows:
        p = [row[0]] + row + [row[-1]]
        across.append([a + 2 * b + c for a, b, c in zip(p, p[1:], p[2:])])
    out = []
    deg = math.degrees
    atan = math.atan
    sqrt = math.sqrt
    for r in range(h):
        up = rows[r - 1] if r > 0 else rows[r]
        dn = rows[r + 1] if r < h - 1 else rows[r]
        # up+2*mid+down (used for the east-west change)
        down = [a + 2 * b + c for a, b, c in zip(up, rows[r], dn)]
        p = [down[0]] + down + [down[-1]]
        t_up = across[r - 1] if r > 0 else across[r]
        t_dn = across[r + 1] if r < h - 1 else across[r]
        # a map cell is the same size both ways on the ground; it shrinks with latitude
        lat = tile_lat((top_row + r + 0.5) / 256.0, z)
        k = 1.0 / (8.0 * EARTH * math.cos(math.radians(lat)) / (256 * 2 ** z))
        out.append([deg(atan(k * sqrt((e - w) * (e - w) + (s - n) * (s - n))))
                    for w, e, n, s in zip(p, p[2:], t_up, t_dn)])
    return out


def halve(rows):
    """Average 2 by 2 cells into one: the next zoom out."""
    out = []
    for i in range(0, len(rows), 2):
        a, b = rows[i], rows[i + 1]
        out.append([(a[j] + a[j + 1] + b[j] + b[j + 1]) / 4.0 for j in range(0, len(a), 2)])
    return out


def band_of(angle):
    n = 0
    for edge in EDGES:
        if angle >= edge:
            n += 1
    return n


def to_bands(rows):
    e1, e2, e3, e4 = EDGES
    return [bytes((v >= e1) + (v >= e2) + (v >= e3) + (v >= e4) for v in row) for row in rows]


def chunk(tag, body):
    return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)


def palette_chunks():
    plte = b"".join(bytes(int(b["color"][i:i + 2], 16) for i in (1, 3, 5)) for b in BANDS)
    trns = bytes(int(round(b["alpha"] * 255)) for b in BANDS)
    return chunk(b"PLTE", plte) + chunk(b"tRNS", trns)


def png(band_rows):
    """256 rows of 256 band numbers -> a small PNG with a colour table (one byte a cell)."""
    raw = b"".join(b"\x00" + row for row in band_rows)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 3, 0, 0, 0))
            + palette_chunks() + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    stats = {"fetched": 0, "empty": 0}
    # Use every zoom 14 height tile under the widest (zoom 12) output tiles, so each
    # output tile is full to its edges.
    x0, y0, x1, y1 = tile_span(MINZOOM)
    f = 2 ** (MAXZOOM - MINZOOM)
    tx0, ty0, tx1, ty1 = x0 * f, y0 * f, (x1 + 1) * f - 1, (y1 + 1) * f - 1
    print(f"height tiles: zoom {MAXZOOM}, x {tx0}-{tx1}, y {ty0}-{ty1}")
    rows = []
    for ty in range(ty0, ty1 + 1):
        grids = [fetch(MAXZOOM, tx, ty, stats) for tx in range(tx0, tx1 + 1)]
        for r in range(256):
            row = []
            for g in grids:
                row.extend(g[r])
            rows.append(row)
    print(f"  {(tx1 - tx0 + 1) * (ty1 - ty0 + 1)} tiles, {stats['fetched']} downloaded now, "
          f"{stats['empty']} with no data")
    holes = fill_gaps(rows)
    if holes:
        print(f"  {len(holes)} cells have no height (water or no survey): left see-through")

    angles = blur3(slope_degrees(blur5(rows), ty0 * 256, MAXZOOM))
    for r, c in holes:
        angles[r][c] = 0.0

    # share of the asked-for box in each band, counted at the finest zoom
    bx0, by0 = tile_xy(BOX[2], BOX[1], MAXZOOM)
    bx1, by1 = tile_xy(BOX[0], BOX[3], MAXZOOM)
    c0, c1 = int(bx0 * 256) - tx0 * 256, int(bx1 * 256) - tx0 * 256
    r0, r1 = int(by0 * 256) - ty0 * 256, int(by1 * 256) - ty0 * 256
    counts = [0] * len(BANDS)
    for row in to_bands(angles[r0:r1 + 1]):
        part = row[c0:c1 + 1]
        for n in range(len(BANDS)):
            counts[n] += part.count(n)

    total_bytes = 0
    total_tiles = 0
    tiles = {}
    grid = angles
    for z in range(MAXZOOM, MINZOOM - 1, -1):
        if z < MAXZOOM:
            grid = halve(grid)
        bands = to_bands(grid)
        shift = MAXZOOM - z
        gx0, gy0 = tx0 >> shift, ty0 >> shift          # tile at the grid's top left
        zx0, zy0, zx1, zy1 = tile_span(z)
        size = 0
        for x in range(zx0, zx1 + 1):
            folder = os.path.join(OUT, str(z), str(x))
            os.makedirs(folder, exist_ok=True)
            for y in range(zy0, zy1 + 1):
                top, left = (y - gy0) * 256, (x - gx0) * 256
                data = png([bands[top + r][left:left + 256] for r in range(256)])
                with open(os.path.join(folder, f"{y}.png"), "wb") as fh:
                    fh.write(data)
                size += len(data)
                total_tiles += 1
        total_bytes += size
        tiles[str(z)] = {"x": [zx0, zx1], "y": [zy0, zy1]}
        print(f"zoom {z}: x {zx0}-{zx1}, y {zy0}-{zy1}, "
              f"{(zx1 - zx0 + 1) * (zy1 - zy0 + 1)} tiles, {round(size / 1024)} KB")

    lat_mid = (BOX[0] + BOX[2]) / 2
    legend = {
        "what": "Slope steepness overlay. No tint means flat or gentle.",
        "tiles": "slope/{z}/{x}/{y}.png",
        "tileSize": 256,
        "bounds": [BOX[1], BOX[0], BOX[3], BOX[2]],           # west, south, east, north
        "minzoom": MINZOOM,
        "maxzoom": MAXZOOM,
        "covered": [tile_lon(x0, MINZOOM), tile_lat(y1 + 1, MINZOOM),
                    tile_lon(x1 + 1, MINZOOM), tile_lat(y0, MINZOOM)],
        "tileRanges": tiles,
        "cellMetres": round(EARTH * math.cos(math.radians(lat_mid)) / (256 * 2 ** MAXZOOM), 2),
        "bands": BANDS,
        "share": [round(100.0 * n / sum(counts), 1) for n in counts],
        "note": "From a 10 m height grid. Narrow tracks cut across a steep slope show as steep.",
        "source": "Height data: Geospatial Information Authority of Japan (GSI) elevation tiles",
    }
    with open(os.path.join(OUT, "legend.json"), "w", encoding="utf-8") as fh:
        json.dump(legend, fh, indent=1)
        fh.write("\n")
    total_bytes += os.path.getsize(os.path.join(OUT, "legend.json"))

    print(f"{total_tiles} tiles + legend.json, {round(total_bytes / 1024)} KB in {OUT}")
    print("share of the area in each band:")
    for b, n in zip(BANDS, counts):
        to = "+" if b["to"] >= 90 else f"-{b['to']}"
        print(f"  {str(b['from']) + to:>6} deg  {b['label']:<15} {100.0 * n / sum(counts):5.1f} %")
    return 0


if __name__ == "__main__":
    sys.exit(main())
