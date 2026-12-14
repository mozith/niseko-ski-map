"""Build the 3D-terrain tiles the map tilts over, from GSI Japan's elevation tiles.

Writes docs/terrain/{z}/{x}/{y}.png in the common "terrarium" colour coding
(height = R*256 + G + B/256 - 32768), for a padded box around Niseko.
Source tiles are cached in ../files/dem so a re-run needs no network.
"""
import math
import os
import struct
import time
import urllib.request
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.normpath(os.path.join(HERE, "..", "..", "files", "dem"))
OUT = os.path.normpath(os.path.join(HERE, "..", "docs", "terrain"))
URL = "https://cyberjapandata.gsi.go.jp/xyz/dem/{z}/{x}/{y}.txt"
BOX = (42.76, 140.50, 42.96, 140.82)   # south, west, north, east: Niseko with room to look around
ZOOMS = (11, 12, 13)


def tile_xy(lat, lon, z):
    n = 2 ** z
    return (int((lon + 180.0) / 360.0 * n),
            int((1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n))


def fetch(z, x, y):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{z}_{x}_{y}.txt")
    if not os.path.exists(path):
        req = urllib.request.Request(URL.format(z=z, x=x, y=y), headers={"User-Agent": "ski-map-build/0.1"})
        try:
            data = urllib.request.urlopen(req, timeout=40).read()
        except Exception as exc:
            print("  no tile", z, x, y, exc)
            data = b""
        with open(path, "wb") as fh:
            fh.write(data)
        time.sleep(0.15)
    rows = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(line.split(","))
    return rows if len(rows) == 256 else None


def chunk(tag, body):
    return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)


def encode(rows):
    raw = bytearray()
    for r in range(256):
        raw.append(0)
        row = rows[r] if rows else None
        for c in range(256):
            try:
                h = float(row[c]) if row else 0.0
            except (ValueError, IndexError):
                h = 0.0            # sea or no data
            whole = int(round(h)) + 32768      # whole metres: plenty for the view, and the files shrink a lot
            raw.append((whole >> 8) & 255)
            raw.append(whole & 255)
            raw.append(0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 256, 256, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


total = 0
count = 0
for z in ZOOMS:
    x0, y0 = tile_xy(BOX[2], BOX[1], z)
    x1, y1 = tile_xy(BOX[0], BOX[3], z)
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            png = encode(fetch(z, x, y))
            folder = os.path.join(OUT, str(z), str(x))
            os.makedirs(folder, exist_ok=True)
            with open(os.path.join(folder, f"{y}.png"), "wb") as fh:
                fh.write(png)
            total += len(png)
            count += 1
    print(f"zoom {z}: x {x0}-{x1}, y {y0}-{y1}")
print(f"{count} tiles, {round(total / 1024)} KB")
