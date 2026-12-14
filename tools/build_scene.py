"""Build the scenery for the 'Trail map' look from the OpenStreetMap extract.

Usage:  python3 tools/build_scene.py ../files/osm/niseko-2026-12-14.osm.xml

Writes docs/scene.json: forests, water, buildings (with rough heights), streams,
named places to stay, eat and shop, village names and peaks. All of it is real
map data placed where it really is; the app only chooses how to draw it.
"""
import json
import math
import os
import sys
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1]
OUT = os.path.normpath(os.path.join(HERE, "..", "docs", "scene.json"))


def name_of(t):
    return (t.get("name:en") or t.get("name") or "").replace(";", " / ").strip()


def xy(p, lat0):
    return (p[1] * 111320.0 * math.cos(math.radians(lat0)), p[0] * 110540.0)


def simplify(pts, tol):
    """Douglas-Peucker in metres; keeps the first and last point."""
    if len(pts) < 4:
        return pts
    lat0 = pts[0][0]
    P = [xy(p, lat0) for p in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = P[a]
        bx, by = P[b]
        dx, dy = bx - ax, by - ay
        seg = dx * dx + dy * dy
        worst, at = 0.0, -1
        for i in range(a + 1, b):
            px, py = P[i]
            if seg == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg))
                d = math.hypot(px - ax - t * dx, py - ay - t * dy)
            if d > worst:
                worst, at = d, i
        if worst > tol and at > 0:
            keep[at] = True
            stack.append((a, at))
            stack.append((at, b))
    return [p for p, k in zip(pts, keep) if k]


def area_m2(pts):
    lat0 = pts[0][0]
    P = [xy(p, lat0) for p in pts]
    s = 0.0
    for i in range(len(P) - 1):
        s += P[i][0] * P[i + 1][1] - P[i + 1][0] * P[i][1]
    return abs(s) / 2


def ring_out(pts, tol, digits=5):
    r = simplify(pts, tol) if tol else pts
    out = [[round(p[1], digits), round(p[0], digits)] for p in r]
    if out[0] != out[-1]:
        out.append(out[0])
    return out if len(out) >= 4 else None


def inside(p, ring):
    lat, lon = p
    hit = False
    j = len(ring) - 1
    for i in range(len(ring)):
        yi, xi = ring[i]
        yj, xj = ring[j]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


root = ET.parse(SRC).getroot()
nodes, node_tags = {}, {}
for n in root.iter("node"):
    nid = n.get("id")
    nodes[nid] = (float(n.get("lat")), float(n.get("lon")))
    t = {x.get("k"): x.get("v") for x in n.findall("tag")}
    if t:
        node_tags[nid] = t
ways = {}
for w in root.iter("way"):
    t = {x.get("k"): x.get("v") for x in w.findall("tag")}
    nd = [x.get("ref") for x in w.findall("nd") if x.get("ref") in nodes]
    ways[w.get("id")] = (t, nd)


def join_rings(way_ids):
    """Stitch member ways end to end into closed rings; pieces that never close are dropped."""
    parts = [list(ways[w][1]) for w in way_ids if w in ways and len(ways[w][1]) > 1]
    rings = []
    while parts:
        cur = parts.pop()
        grew = True
        while cur[0] != cur[-1] and grew:
            grew = False
            for i, p in enumerate(parts):
                if p[0] == cur[-1]:
                    cur += p[1:]
                elif p[-1] == cur[-1]:
                    cur += p[-2::-1]
                elif p[-1] == cur[0]:
                    cur = p[:-1] + cur
                elif p[0] == cur[0]:
                    cur = p[:0:-1] + cur
                else:
                    continue
                parts.pop(i)
                grew = True
                break
        if cur[0] == cur[-1] and len(cur) >= 4:
            rings.append([nodes[n] for n in cur])
    return rings


def is_wood(t):
    return t.get("natural") == "wood" or t.get("landuse") == "forest"


def is_water(t):
    return t.get("natural") == "water" or t.get("landuse") in ("reservoir", "basin")


forest, water = [], []
used_in_relation = set()
for r in root.iter("relation"):
    t = {x.get("k"): x.get("v") for x in r.findall("tag")}
    if t.get("type") != "multipolygon" or not (is_wood(t) or is_water(t)):
        continue
    outer = [m.get("ref") for m in r.findall("member") if m.get("type") == "way" and m.get("role") != "inner"]
    inner = [m.get("ref") for m in r.findall("member") if m.get("type") == "way" and m.get("role") == "inner"]
    used_in_relation.update(outer)
    outs, ins = join_rings(outer), join_rings(inner)
    tol = 9 if is_wood(t) else 5
    for o in outs:
        poly = [ring_out(o, tol)]
        if not poly[0]:
            continue
        for h in ins:
            if inside(h[0], o):
                hr = ring_out(h, tol)
                if hr:
                    poly.append(hr)
        (forest if is_wood(t) else water).append(poly)

buildings, streams = [], []
for wid, (t, nd) in ways.items():
    if len(nd) < 2:
        continue
    pts = [nodes[n] for n in nd]
    closed = nd[0] == nd[-1] and len(nd) >= 4
    if closed and is_wood(t) and wid not in used_in_relation:
        r = ring_out(pts, 9)
        if r:
            forest.append([r])
    elif closed and is_water(t) and wid not in used_in_relation:
        r = ring_out(pts, 5)
        if r:
            water.append([r])
    elif closed and "building" in t and t.get("building") != "roof":
        a = area_m2(pts)
        if a < 18:
            continue
        h = None
        try:
            h = float(str(t.get("height", "")).replace("m", "").strip())
        except ValueError:
            pass
        if h is None:
            try:
                h = float(t.get("building:levels")) * 3.2 + 1.5
            except (TypeError, ValueError):
                kind = t.get("building")
                big = kind in ("hotel", "apartments", "dormitory", "commercial", "retail") or t.get("tourism") in ("hotel", "apartment")
                h = 15 if a > 1500 else 11 if (a > 450 or big) else 6.5
        r = ring_out(pts, 0)
        if r:
            buildings.append({"h": round(min(h, 60), 1), "ring": r})
    elif t.get("waterway") in ("stream", "river"):
        line = simplify(pts, 6)
        streams.append({"big": t.get("waterway") == "river", "pts": [[round(p[1], 5), round(p[0], 5)] for p in line]})

# ---- named places: where to stay, eat and shop; village names; peaks
STAY = ("hotel", "apartment", "chalet", "guest_house", "hostel", "motel")
FOOD = ("restaurant", "cafe", "bar", "pub", "fast_food", "food_court", "izakaya")
SHOP = ("convenience", "supermarket", "sports", "ski", "bakery")
pois, towns, peaks = [], [], []
seen = set()


def add_poi(t, p):
    nm = name_of(t)
    if not nm:
        return
    kind = None
    if t.get("tourism") in STAY:
        kind = "stay"
    elif t.get("amenity") in FOOD:
        kind = "food"
    elif t.get("shop") in SHOP or t.get("amenity") in ("ski_rental", "pharmacy", "clinic", "atm"):
        kind = "shop"
    if not kind:
        return
    key = (nm, round(p[0], 3), round(p[1], 3))
    if key in seen:
        return
    seen.add(key)
    pois.append({"k": kind, "n": nm, "p": [round(p[1], 5), round(p[0], 5)]})


for nid, t in node_tags.items():
    p = nodes[nid]
    add_poi(t, p)
    if t.get("place") in ("town", "village", "hamlet", "suburb", "neighbourhood", "quarter") and name_of(t):
        towns.append({"n": name_of(t), "big": t.get("place") in ("town", "village"), "p": [round(p[1], 5), round(p[0], 5)]})
    if t.get("natural") in ("peak", "volcano") and name_of(t):
        ele = t.get("ele", "")
        try:
            ele = str(int(float(ele)))
        except ValueError:
            ele = ""
        peaks.append({"n": name_of(t), "e": ele, "p": [round(p[1], 5), round(p[0], 5)]})
for wid, (t, nd) in ways.items():
    if nd and ("tourism" in t or "amenity" in t or "shop" in t):
        pts = [nodes[n] for n in nd]
        add_poi(t, (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)))

scene = {"forest": forest, "water": water, "buildings": buildings, "streams": streams,
         "pois": pois, "towns": towns, "peaks": peaks}
with open(OUT, "w", encoding="utf-8") as fh:
    json.dump(scene, fh, ensure_ascii=False, separators=(",", ":"))
print("forest polygons", len(forest), "| water", len(water), "| buildings", len(buildings), "| streams", len(streams),
      "| places", len(pois), {k: sum(1 for p in pois if p["k"] == k) for k in ("stay", "food", "shop")},
      "| towns", len(towns), "| peaks", len(peaks))
print("peaks:", [(p["n"], p["e"]) for p in peaks][:12])
print("towns:", [t["n"] for t in towns][:20])
print("scene.json", round(os.path.getsize(OUT) / 1024), "KB")
