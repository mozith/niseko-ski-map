"""Checks for the slope overlay in docs/slope. Run: python3 tests/slope_tiles_test.py

Reads only the finished files (tiles and legend.json). No network, standard library only.
"""
import json
import math
import os
import struct
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
SLOPE = os.path.normpath(os.path.join(HERE, "..", "docs", "slope"))
NEED = (140.60, 42.82, 140.72, 42.90)        # west, south, east, north: the least we must cover
LIMIT = 4 * 1024 * 1024                      # whole folder, bytes
FLAT = (42.8590, 140.7064)                   # Hirafu village streets
FLAT_AREA = (42.858, 140.705, 150)           # the village around it: lat, lon, metres each way
STEEP = (42.874, 140.661)                    # upper mountain above Hirafu, about 28 degrees
SEAM_SLACK = 1.15                            # edge pairs may differ this much more than inside pairs

fails = []


def check(ok, text):
    print(("ok    " if ok else "FAIL  ") + text)
    if not ok:
        fails.append(text)


def tile_xy(lat, lon, z):
    n = 2 ** z
    return ((lon + 180.0) / 360.0 * n,
            (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n)


def read_png(path):
    """Decode a PNG by hand. Returns (width, height, rows of (r, g, b, a) tuples)."""
    with open(path, "rb") as fh:
        data = fh.read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos = 8
    head = None
    plte = b""
    trns = b""
    idat = b""
    ended = False
    while pos < len(data):
        size, tag = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + size]
        crc = struct.unpack(">I", data[pos + 8 + size:pos + 12 + size])[0]
        if zlib.crc32(tag + body) & 0xFFFFFFFF != crc:
            raise ValueError("bad checksum in " + tag.decode("ascii", "replace"))
        if tag == b"IHDR":
            head = struct.unpack(">IIBBBBB", body)
        elif tag == b"PLTE":
            plte = body
        elif tag == b"tRNS":
            trns = body
        elif tag == b"IDAT":
            idat += body
        elif tag == b"IEND":
            ended = True
        pos += 12 + size
    if head is None or not ended:
        raise ValueError("cut short")
    width, height, depth, kind, _, _, lace = head
    if depth != 8 or lace != 0 or kind not in (3, 6):
        raise ValueError("not an 8 bit colour-table or RGBA picture")
    step = 1 if kind == 3 else 4
    raw = zlib.decompress(idat)
    line = width * step
    if len(raw) != height * (line + 1):
        raise ValueError("wrong amount of picture data")
    rows = []
    prev = bytearray(line)
    for r in range(height):
        start = r * (line + 1)
        how = raw[start]
        cur = bytearray(raw[start + 1:start + 1 + line])
        for i in range(line):                # undo the PNG row filter
            a = cur[i - step] if i >= step else 0
            b = prev[i]
            c = prev[i - step] if i >= step else 0
            if how == 1:
                cur[i] = (cur[i] + a) & 255
            elif how == 2:
                cur[i] = (cur[i] + b) & 255
            elif how == 3:
                cur[i] = (cur[i] + (a + b) // 2) & 255
            elif how == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                cur[i] = (cur[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
            elif how != 0:
                raise ValueError("unknown row filter")
        if kind == 3:
            table = [(plte[i * 3], plte[i * 3 + 1], plte[i * 3 + 2], trns[i] if i < len(trns) else 255)
                     for i in range(len(plte) // 3)]
            rows.append([table[v] for v in cur])
        else:
            rows.append([tuple(cur[i:i + 4]) for i in range(0, line, 4)])
        prev = cur
    return width, height, rows


def main():
    with open(os.path.join(SLOPE, "legend.json"), encoding="utf-8") as fh:
        legend = json.load(fh)
    bands = legend["bands"]
    west, south, east, north = legend["bounds"]
    zooms = list(range(legend["minzoom"], legend["maxzoom"] + 1))

    # --- the legend itself
    check(west <= NEED[0] and south <= NEED[1] and east >= NEED[2] and north >= NEED[3],
          "bounds cover all four resorts")
    check(zooms[0] <= 12 and zooms[-1] >= 14, "zooms 12 to 14 are there")
    check(all(a["to"] == b["from"] for a, b in zip(bands, bands[1:])) and bands[0]["from"] == 0,
          "bands join up with no gaps")
    check(bands[0]["alpha"] == 0 and all(b["alpha"] > 0 for b in bands[1:]),
          "only the gentlest band is see-through")
    check(all(b.get("label") and b.get("who") for b in bands), "every band has plain words")

    def band_number(px):
        """Which band a pixel shows, from its colour. -1 if it matches none."""
        if px[3] == 0:
            return 0
        for n, b in enumerate(bands):
            rgb = tuple(int(b["color"][i:i + 2], 16) for i in (1, 3, 5))
            if n and px[:3] == rgb and abs(px[3] - round(b["alpha"] * 255)) <= 1:
                return n
        return -1

    # --- every tile inside the bounds is there and decodes
    grids = {}                               # (z, x, y) -> 256 rows of band numbers
    missing = []
    broken = []
    odd_colours = 0
    for z in zooms:
        x0, y0 = tile_xy(north, west, z)
        x1, y1 = tile_xy(south, east, z)
        for x in range(int(x0), int(x1) + 1):
            for y in range(int(y0), int(y1) + 1):
                path = os.path.join(SLOPE, str(z), str(x), f"{y}.png")
                if not os.path.exists(path):
                    missing.append(f"{z}/{x}/{y}")
                    continue
                try:
                    w, h, rows = read_png(path)
                    if (w, h) != (256, 256):
                        raise ValueError("not 256 by 256")
                except Exception as exc:
                    broken.append(f"{z}/{x}/{y}: {exc}")
                    continue
                cache = {}
                grid = []
                for row in rows:
                    out = []
                    for px in row:
                        n = cache.get(px)
                        if n is None:
                            n = cache[px] = band_number(px)
                        out.append(n)
                    grid.append(out)
                odd_colours += sum(r.count(-1) for r in grid)
                grids[(z, x, y)] = grid
    check(not missing, f"every tile inside the bounds exists ({len(grids)} found)"
          + (": missing " + ", ".join(missing[:5]) if missing else ""))
    check(not broken, "every tile is a valid 256 by 256 picture with see-through parts"
          + (": " + "; ".join(broken[:3]) if broken else ""))
    check(odd_colours == 0, "every pixel is one of the legend colours")
    if missing or broken:
        return finish()

    def band_at(lat, lon, z):
        x, y = tile_xy(lat, lon, z)
        return grids[(z, int(x), int(y))][int((y % 1) * 256)][int((x % 1) * 256)]

    # --- a flat place and a steep place
    for z in zooms:
        check(band_at(FLAT[0], FLAT[1], z) == 0, f"zoom {z}: Hirafu village street is see-through")
        n = band_at(STEEP[0], STEEP[1], z)
        check(n >= 3, f"zoom {z}: upper mountain is in a steep band ({bands[n]['label']})")
    lat, lon, reach = FLAT_AREA
    dlat = reach / 111320.0
    dlon = reach / (111320.0 * math.cos(math.radians(lat)))
    seen = [band_at(lat + dlat * i / 10.0, lon + dlon * j / 10.0, zooms[-1])
            for i in range(-10, 11) for j in range(-10, 11)]
    clear = seen.count(0) / len(seen)
    check(clear >= 0.6 and max(seen) <= 2,
          f"Hirafu village as a whole is mostly see-through ({round(clear * 100)} %), nothing steep")

    # --- no seam: pairs across a tile edge differ no more than pairs inside a tile
    for z in zooms:
        edge_sum = edge_n = in_sum = in_n = 0
        for (tz, x, y), g in grids.items():
            if tz != z:
                continue
            for r in range(256):
                row = g[r]
                in_sum += sum(abs(row[c] - row[c + 1]) for c in range(255))
                in_n += 255
                if r < 255:
                    nxt = g[r + 1]
                    in_sum += sum(abs(row[c] - nxt[c]) for c in range(256))
                    in_n += 256
            right = grids.get((z, x + 1, y))
            if right:
                edge_sum += sum(abs(g[r][255] - right[r][0]) for r in range(256))
                edge_n += 256
            below = grids.get((z, x, y + 1))
            if below:
                edge_sum += sum(abs(g[255][c] - below[0][c]) for c in range(256))
                edge_n += 256
        edge, inside = edge_sum / edge_n, in_sum / in_n
        check(edge <= inside * SEAM_SLACK,
              f"zoom {z}: no seam (step across tile edges {edge:.4f}, inside tiles {inside:.4f})")

    # --- size
    total = 0
    count = 0
    for folder, _, names in os.walk(SLOPE):
        for name in names:
            total += os.path.getsize(os.path.join(folder, name))
            count += 1
    check(total < LIMIT, f"folder is small enough: {count} files, {round(total / 1024)} KB "
          f"(limit {LIMIT // 1024} KB)")

    # --- share of the asked-for area in each band, counted at the finest zoom
    z = zooms[-1]
    x0, y0 = tile_xy(NEED[3], NEED[0], z)
    x1, y1 = tile_xy(NEED[1], NEED[2], z)
    counts = [0] * len(bands)
    for gy in range(int(y0 * 256), int(y1 * 256) + 1):
        for tx in range(int(x0), int(x1) + 1):
            row = grids[(z, tx, gy // 256)][gy % 256]
            lo = max(int(x0 * 256) - tx * 256, 0)
            hi = min(int(x1 * 256) - tx * 256, 255)
            part = row[lo:hi + 1]
            for n in range(len(bands)):
                counts[n] += part.count(n)
    print()
    print("share of the area in each band (zoom %d):" % z)
    for b, n in zip(bands, counts):
        span = f"{b['from']}+" if b["to"] >= 90 else f"{b['from']}-{b['to']}"
        print(f"  {span:>6} deg  {b['label']:<15} {100.0 * n / sum(counts):5.1f} %")
    check(counts[0] > 0 and all(n > 0 for n in counts), "every band shows up somewhere")
    return finish()


def finish():
    print()
    print("all good" if not fails else f"{len(fails)} check(s) failed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
