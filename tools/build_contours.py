"""Build height contour lines for the flat map from GSI Japan's elevation tiles.

Writes docs/contours.json: one line per contour, every 50 m (every 250 m marked as a main line).
Uses the zoom-13 tiles already cached in ../files/dem by build_terrain.py.
"""
import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.normpath(os.path.join(HERE, "..", "..", "files", "dem"))
OUT = os.path.normpath(os.path.join(HERE, "..", "docs", "contours.json"))
Z = 13
N = 2 ** Z * 256
BOX = (42.800, 140.580, 42.925, 140.745)   # south, west, north, east
STEP = 2            # use every 2nd height cell (about 28 m): smooth enough, small file
INTERVAL = 50

_tiles = {}


def tile(tx, ty):
    key = (tx, ty)
    if key not in _tiles:
        rows = []
        path = os.path.join(CACHE, f"{Z}_{tx}_{ty}.txt")
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if line:
                        rows.append(line.split(","))
        _tiles[key] = rows if len(rows) == 256 else None
    return _tiles[key]


def height(gx, gy):
    t = tile(gx // 256, gy // 256)
    if not t:
        return 0.0
    try:
        return float(t[gy % 256][gx % 256])
    except ValueError:
        return 0.0


def px(lat, lon):
    return ((lon + 180.0) / 360.0 * N, (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * N)


def lonlat(x, y):
    return (x / N * 360.0 - 180.0, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / N)))))


x0, y0 = px(BOX[2], BOX[1])
x1, y1 = px(BOX[0], BOX[3])
gx0, gy0, gx1, gy1 = int(x0), int(y0), int(x1), int(y1)
cols = (gx1 - gx0) // STEP + 1
rows = (gy1 - gy0) // STEP + 1
grid = [[height(gx0 + c * STEP, gy0 + r * STEP) for c in range(cols)] for r in range(rows)]
# a light blur so the lines flow instead of following every cell
smooth = [row[:] for row in grid]
for r in range(1, rows - 1):
    for c in range(1, cols - 1):
        smooth[r][c] = (grid[r][c] * 4 + grid[r - 1][c] + grid[r + 1][c] + grid[r][c - 1] + grid[r][c + 1]) / 8.0
grid = smooth
lo = min(min(r) for r in grid)
hi = max(max(r) for r in grid)

# which pairs of cell edges a contour joins, for each of the 16 corner patterns
CASES = {1: [(3, 0)], 2: [(0, 1)], 3: [(3, 1)], 4: [(1, 2)], 5: [(3, 2), (0, 1)], 6: [(0, 2)], 7: [(3, 2)],
         8: [(2, 3)], 9: [(0, 2)], 10: [(0, 3), (1, 2)], 11: [(1, 2)], 12: [(1, 3)], 13: [(0, 1)], 14: [(3, 0)]}


def chains(level):
    segs = []
    for r in range(rows - 1):
        ra, rb = grid[r], grid[r + 1]
        for c in range(cols - 1):
            tl, tr, br, bl = ra[c], ra[c + 1], rb[c + 1], rb[c]
            idx = (1 if tl >= level else 0) | (2 if tr >= level else 0) | (4 if br >= level else 0) | (8 if bl >= level else 0)
            if idx in (0, 15):
                continue

            def edge(e):
                if e == 0:
                    return (c + (level - tl) / (tr - tl), r)
                if e == 1:
                    return (c + 1, r + (level - tr) / (br - tr))
                if e == 2:
                    return (c + (level - bl) / (br - bl), r + 1)
                return (c, r + (level - tl) / (bl - tl))

            for a, b in CASES[idx]:
                pa, pb = edge(a), edge(b)
                segs.append(((round(pa[0], 3), round(pa[1], 3)), (round(pb[0], 3), round(pb[1], 3))))
    ends = {}
    for i, (a, b) in enumerate(segs):
        ends.setdefault(a, []).append(i)
        ends.setdefault(b, []).append(i)
    used = [False] * len(segs)
    out = []
    for i in range(len(segs)):
        if used[i]:
            continue
        used[i] = True
        line = [segs[i][0], segs[i][1]]
        for front in (False, True):
            while True:
                tip = line[0] if front else line[-1]
                nxt = next((j for j in ends.get(tip, ()) if not used[j]), None)
                if nxt is None:
                    break
                used[nxt] = True
                a, b = segs[nxt]
                other = b if a == tip else a
                if front:
                    line.insert(0, other)
                else:
                    line.append(other)
        out.append(line)
    return out


def simplify(pts, tol):
    if len(pts) < 4:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        seg = dx * dx + dy * dy
        worst, at = 0.0, -1
        for i in range(a + 1, b):
            px_, py_ = pts[i]
            if seg == 0:
                d = math.hypot(px_ - ax, py_ - ay)
            else:
                t = max(0.0, min(1.0, ((px_ - ax) * dx + (py_ - ay) * dy) / seg))
                d = math.hypot(px_ - ax - t * dx, py_ - ay - t * dy)
            if d > worst:
                worst, at = d, i
        if worst > tol and at > 0:
            keep[at] = True
            stack.append((a, at))
            stack.append((at, b))
    return [p for p, k in zip(pts, keep) if k]


lines = []
level = math.ceil(lo / INTERVAL) * INTERVAL
while level < hi:
    for chain in chains(level + 0.01):
        if len(chain) < 6:
            continue
        chain = simplify(chain, 0.22)      # in grid cells: about 6 m
        pts = []
        for cx, cy in chain:
            lon, lat = lonlat(gx0 + cx * STEP, gy0 + cy * STEP)
            pts.append([round(lon, 5), round(lat, 5)])
        lines.append({"e": int(level), "pts": pts})
    level += INTERVAL

with open(OUT, "w", encoding="utf-8") as fh:
    json.dump(lines, fh, separators=(",", ":"))
print("contours", len(lines), "lines,", sum(len(l["pts"]) for l in lines), "points,",
      round(os.path.getsize(OUT) / 1024), "KB, heights", int(lo), "to", int(hi))
