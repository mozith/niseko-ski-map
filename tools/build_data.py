"""Build the app's map data from the OpenStreetMap extract and GSI height tiles.

Usage:  python3 tools/build_data.py ../files/osm/niseko-2026-12-14.osm.xml

Writes docs/data.json (runs, lifts, places, and the network the way-finder walks)
and docs/hillshade.png (the shaded-relief background).
"""
import collections
import datetime
import json
import math
import os
import struct
import sys
import xml.etree.ElementTree as ET
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dem  # noqa: E402

SRC = sys.argv[1]
OUT = os.path.normpath(os.path.join(HERE, "..", "docs"))
BOX = (42.82, 140.60, 42.90, 140.72)  # south, west, north, east

STEP = 20.0          # metres between network points along a run
LINK_MID = 25.0      # a point this close to another run can cross to it
LINK_END = 60.0      # the top or bottom end of a run reaches this far
LINK_LIFT_ON = 90.0  # run -> lift bottom
LINK_LIFT_OFF = 110.0  # lift top -> run
LINK_LIFT_LIFT = 160.0
FLAT_GRADE = 0.035   # below 3.5 % over ~120 m counts as a flat stretch

DIFF = {"novice": 0, "easy": 0, "intermediate": 1, "advanced": 2,
        "expert": 3, "freeride": 3, "extreme": 3}

# Which resort a lift belongs to (runs take the resort of the nearest lift).
RESORT_BY_LIFT = [
    ("Hanazono", "Hanazono"),
    ("Ace ", "Grand Hirafu"), ("King ", "Grand Hirafu"), ("Swinging Monkey", "Grand Hirafu"),
    ("Niseko Annupuri", "Annupuri"), ("Jumbo", "Annupuri"), ("Dream Quad", "Annupuri"),
    ("Niseko Gondola", "Niseko Village"), ("Village", "Niseko Village"),
    ("Community", "Niseko Village"), ("Banzai", "Niseko Village"),
    ("Country Road", "Niseko Village"), ("Wonderland", "Niseko Village"),
    ("Mori-no", "Niseko Village"),
    ("Quad Lift", "Moiwa"), ("No1 Pair", "Moiwa"), ("No2 Pair", "Moiwa"),
]


# ---- Corrections from the resorts' own 2026-27 maps and course lists (checked 14 Dec 2026).
# OpenStreetMap is the base; where the official level is HARDER, the official level wins.
# way id -> (level, note shown in the app)
OFFICIAL_LEVEL = {
    "213573389": (1, "The resort lists Silver Dream as intermediate (the open map had it green)."),
    "767713923": (1, "The resort lists Silver Dream as intermediate (the open map had it green)."),
    "1446633399": (1, "The resort lists Silver Dream as intermediate (the open map had it green)."),
    "1157358636": (1, ""),   # Silver Dream, the drawn area
    "334596805": (2, "The resort map shows all of Joppin as advanced."),
    "1263467837": (2, "The resort map shows all of Joppin as advanced."),
    "1262511739": (2, "The resort map draws Super black to its end; this last part may be gentler."),
    "1262154577": (2, "The resort map draws Large black to its end; this last part may be gentler."),
    "1155802477": (1, "The resort map draws Ukairo red to its end."),
}
# way id -> (height in metres, level, which side of that height gets the level, note).
# The official map marks part of these runs as steeper; where that part ends is our estimate from the height data.
OFFICIAL_SPLIT = {
    "213556371": (772, 1, "above", "The resort map marks the top of Holiday as partly steep (red). Where the steep part ends is an estimate."),
    "213556372": (1014, 2, "below", "The resort map marks the lower part of Jumbo as a steep run (black). Where it starts is an estimate."),
}
# Lifts renamed or replaced for 2026-27 (OpenStreetMap still has the old names).
LIFT_RENAME = {
    "Ace Pair #3": "Ace Quad Lift #3",
    "King Hooded Lift #3": "King Sixpack Lift #3",
    "King Lift #4": "King Single Lift #4",
    "Mori-no Chair": "Shin Mori-no Gondola",
}
# Our lift name -> (ski area id, lift id) in the public Niseko United status feed.
LIVE_LIFT = {
    "Ace Gondola": (390, 250), "King Gondola": (390, 257), "Ace Family Quad #1": (390, 248),
    "Ace Quad Lift #3": (390, 251), "Ace Pair #4": (390, 252), "King Sixpack Lift #3": (390, 255),
    "King Single Lift #4": (390, 256), "King Holiday Pair #1": (390, 258), "Swinging Monkey": (390, 259),
    "Hanazono Symphony Gondola": (379, 2767), "Hanazono Hooded Lift #1": (379, 1312),
    "Hanazono Quad #2": (379, 1313), "Hanazono Quad #3": (379, 1314),
    "Niseko Annupuri Gondola": (393, 1315), "Dream Quad Lift #1": (393, 1316), "Jumbo Quad Lift #1": (393, 1317),
    "Jumbo Pair Lift #2": (393, 1318), "Jumbo Pair #3": (393, 1319), "Jumbo Pair #4": (393, 1320),
    "Niseko Gondola": (394, 1321), "Upper Village Gondola": (394, 1322), "Village Express": (394, 1323),
    "Community Chair": (394, 1324), "Banzai Chair": (394, 1325), "Shin Mori-no Gondola": (394, 1326),
    "Country Road Chair": (394, 1327), "Wonderland Chair B": (394, 1328),
}


def dist(a, b):
    la = math.radians((a[0] + b[0]) / 2)
    dx = (b[1] - a[1]) * math.cos(la) * 111320.0
    dy = (b[0] - a[0]) * 110540.0
    return math.hypot(dx, dy)


def name_of(t):
    n = t.get("name:en") or t.get("name") or ""
    return n.replace(";", " / ").strip()


# ---------------------------------------------------------------- read the extract
root = ET.parse(SRC).getroot()
nodes = {}
node_tags = {}
for n in root.iter("node"):
    nid = n.get("id")
    nodes[nid] = (float(n.get("lat")), float(n.get("lon")))
    t = {x.get("k"): x.get("v") for x in n.findall("tag")}
    if t:
        node_tags[nid] = t
ways = []
for w in root.iter("way"):
    t = {x.get("k"): x.get("v") for x in w.findall("tag")}
    nd = [x.get("ref") for x in w.findall("nd") if x.get("ref") in nodes]
    ways.append((w.get("id"), t, nd))

# ---------------------------------------------------------------- lifts
lifts = []
for wid, t, nd in ways:
    kind = t.get("aerialway")
    if kind not in ("chair_lift", "gondola", "mixed_lift", "magic_carpet", "cable_car",
                    "drag_lift", "t-bar", "j-bar", "platter", "rope_tow"):
        continue
    if t.get("abandoned") == "yes" or t.get("disused") == "yes":
        continue
    if len(nd) < 2:
        continue
    pts = [nodes[n] for n in nd]
    ids = list(nd)
    if dem.height(*pts[0]) > dem.height(*pts[-1]):
        pts.reverse()
        ids.reverse()
    length = sum(dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    name = name_of(t) or ("Magic carpet" if kind == "magic_carpet" else "Lift")
    dur = t.get("aerialway:duration")
    try:
        minutes = float(dur.replace(",", ".")) if dur else None
    except ValueError:
        minutes = None
    if minutes is None:
        speed = {"gondola": 5.0, "mixed_lift": 4.0, "magic_carpet": 0.7}.get(kind, 2.3)
        minutes = length / speed / 60.0
    resort = ""
    for key, res in RESORT_BY_LIFT:
        if key in name:
            resort = res
            break
    lifts.append({
        "id": wid, "name": name, "type": kind, "pts": pts, "ids": ids, "len": length,
        "minutes": round(minutes, 1), "resort": resort,
        "bottomEle": dem.height(*pts[0]), "topEle": dem.height(*pts[-1]),
        "down": kind in ("gondola", "mixed_lift", "cable_car"),
        "seats": t.get("aerialway:occupancy") or "",
        "hood": t.get("aerialway:bubble") == "yes",
    })


def nearest_lift_resort(p):
    best = (1e9, "")
    for lf in lifts:
        if not lf["resort"]:
            continue
        for q in lf["pts"]:
            d = dist(p, q)
            if d < best[0]:
                best = (d, lf["resort"])
    return best[1]


for lf in lifts:
    if not lf["resort"]:
        lf["resort"] = nearest_lift_resort(lf["pts"][0])
for lf in lifts:
    if lf["name"] in LIFT_RENAME:
        lf["name"] = LIFT_RENAME[lf["name"]]
        if "Gondola" in lf["name"]:          # Mori-no: an 8-seat gondola replaced the old chair on this line
            lf["type"], lf["down"], lf["seats"] = "gondola", True, "8"
    lf["live"] = LIVE_LIFT.get(lf["name"])

# ---------------------------------------------------------------- runs and run areas
runs = []
areas = []
for wid, t, nd in ways:
    if t.get("piste:type") != "downhill":
        continue
    d = DIFF.get(t.get("piste:difficulty"), 1)
    note = ""
    if wid in OFFICIAL_LEVEL:
        d = max(d, OFFICIAL_LEVEL[wid][0])
        note = OFFICIAL_LEVEL[wid][1]
    is_area = t.get("area") == "yes" or (len(nd) > 3 and nd[0] == nd[-1])
    if is_area:
        areas.append({"id": wid, "name": name_of(t), "diff": d,
                      "ring": [nodes[n] for n in nd]})
        continue
    if len(nd) < 2:
        continue
    base = {"name": name_of(t), "lit": t.get("lit") == "yes", "note": note,
            "groomed": t.get("piste:grooming", "") not in ("", "backcountry", "no"),
            "oneway": t.get("oneway") == "yes"}
    if wid in OFFICIAL_SPLIT:
        level_at, level, side, split_note = OFFICIAL_SPLIT[wid]
        cut = next((i for i, n in enumerate(nd) if dem.height(*nodes[n]) < level_at), None)
        if cut and 0 < cut < len(nd) - 1:
            upper, lower = nd[:cut + 1], nd[cut:]
            for part, ids_part, which in (("a", upper, "above"), ("b", lower, "below")):
                hit = which == side
                runs.append(dict(base, id=wid + part, diff=max(d, level) if hit else d,
                                 note=split_note if hit else "", ids=list(ids_part),
                                 pts=[nodes[n] for n in ids_part]))
            continue
    runs.append(dict(base, id=wid, diff=d, ids=list(nd), pts=[nodes[n] for n in nd]))

# ---------------------------------------------------------------- the network
G_nodes = []           # [lat, lon, ele]
G_key = {}
G_edges = []           # [from, to, type, ref, metres, flag]
T_RUN, T_UP, T_DOWN, T_LINK = 0, 1, 2, 3
F_FLAT, F_WALK = 1, 2


def node_for(key, p):
    i = G_key.get(key)
    if i is None:
        i = len(G_nodes)
        G_key[key] = i
        G_nodes.append([p[0], p[1], dem.height(p[0], p[1])])
    return i


node_way = collections.defaultdict(set)   # network point -> runs that pass through it
for ri, r in enumerate(runs):
    chain = []  # (node index, point)
    for i in range(len(r["pts"])):
        a = r["pts"][i]
        chain.append((node_for("n" + r["ids"][i], a), a))
        if i + 1 < len(r["pts"]):
            b = r["pts"][i + 1]
            seg = dist(a, b)
            k = int(seg // STEP)
            for j in range(1, k + 1):
                f = j / (k + 1)
                p = (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)
                chain.append((node_for(f"r{r['id']}_{i}_{j}", p), p))
    idx = [c[0] for c in chain]
    r["chain"] = idx
    for n in idx:
        node_way[n].add(ri)
    # smoothed heights along the run, for steepness
    ele = [G_nodes[n][2] for n in idx]
    sm = []
    for i in range(len(ele)):
        lo, hi = max(0, i - 2), min(len(ele), i + 3)
        sm.append(sum(ele[lo:hi]) / (hi - lo))
    cum = [0.0]
    for i in range(1, len(idx)):
        cum.append(cum[-1] + dist(chain[i - 1][1], chain[i][1]))
    r["len"] = cum[-1]
    r["top"] = max(ele)
    r["bottom"] = min(ele)
    drop_total = ele[0] - ele[-1]

    def grade_at(i, half=3):
        lo, hi = max(0, i - half), min(len(idx) - 1, i + half)
        run_len = cum[hi] - cum[lo]
        return (sm[lo] - sm[hi]) / run_len if run_len > 1 else 0.0

    grades = [grade_at(i) for i in range(len(idx))]
    steep = [grade_at(i, 2) for i in range(len(idx))]
    r["avgDeg"] = math.degrees(math.atan(max(0.0, drop_total) / r["len"])) if r["len"] > 1 else 0.0
    r["maxDeg"] = math.degrees(math.atan(max(steep))) if steep else 0.0
    both_ways = (abs(drop_total) < 6 and r["len"] < 220 and not r["oneway"])
    flat_m = 0.0
    for i in range(len(idx) - 1):
        seg = cum[i + 1] - cum[i]
        if seg <= 0 or idx[i] == idx[i + 1]:
            continue
        flat = (grades[i] + grades[i + 1]) / 2 < FLAT_GRADE
        if flat:
            flat_m += seg
        G_edges.append([idx[i], idx[i + 1], T_RUN, ri, seg, F_FLAT if flat else 0])
        if both_ways:
            G_edges.append([idx[i + 1], idx[i], T_RUN, ri, seg, F_FLAT])
    r["flat"] = flat_m
    r["bothWays"] = both_ways

for li, lf in enumerate(lifts):
    b = node_for("n" + lf["ids"][0], lf["pts"][0])
    t_ = node_for("n" + lf["ids"][-1], lf["pts"][-1])
    lf["b"], lf["t"] = b, t_
    G_edges.append([b, t_, T_UP, li, lf["len"], 0])
    if lf["down"]:
        G_edges.append([t_, b, T_DOWN, li, lf["len"], 0])

# --- links between things that are close but not joined in the data
CELL = 0.0006  # about 50 to 65 m


def cell(p):
    return (int(p[0] / CELL), int(p[1] / CELL))


grid = collections.defaultdict(list)
for n, ws in node_way.items():
    grid[cell(G_nodes[n])].append(n)


def near(p, radius):
    cx, cy = cell(p)
    span = int(radius / 50) + 1
    out = []
    for dx in range(-span, span + 1):
        for dy in range(-span, span + 1):
            for n in grid.get((cx + dx, cy + dy), ()):
                d = dist(p, G_nodes[n])
                if d <= radius:
                    out.append((d, n))
    return out


link_seen = set()


def add_link(a, b, metres, flag=0):
    if a == b or (a, b) in link_seen:
        return
    link_seen.add((a, b))
    G_edges.append([a, b, T_LINK, -1, metres, flag])


n_links = 0
for ri, r in enumerate(runs):
    ch = r["chain"]
    for pos, a in enumerate(ch):
        is_end = pos == 0 or pos == len(ch) - 1
        radius = LINK_END if is_end else LINK_MID
        pa = G_nodes[a]
        best = {}
        for d, n in near(pa, radius):
            if n == a:
                continue
            for rj in node_way[n]:
                if rj == ri or rj in node_way[a]:
                    continue
                if rj not in best or d < best[rj][0]:
                    best[rj] = (d, n)
        for rj, (d, n) in best.items():
            if G_nodes[n][2] <= pa[2] + 4:
                add_link(a, n, d)
                n_links += 1

for li, lf in enumerate(lifts):
    pb, pt = G_nodes[lf["b"]], G_nodes[lf["t"]]
    best = {}
    for d, n in near(pb, LINK_LIFT_ON):          # ski to the bottom station
        for rj in node_way[n]:
            if rj not in best or d < best[rj][0]:
                best[rj] = (d, n)
    for rj, (d, n) in best.items():
        if G_nodes[n][2] >= pb[2] - 6:
            add_link(n, lf["b"], d)
        add_link(lf["b"], n, d, F_WALK)           # and you can step from the station onto the snow
    best = {}
    for d, n in near(pt, LINK_LIFT_OFF):          # leave the top station
        for rj in node_way[n]:
            if rj not in best or d < best[rj][0]:
                best[rj] = (d, n)
    for rj, (d, n) in best.items():
        if G_nodes[n][2] <= pt[2] + 6:
            add_link(lf["t"], n, d)
    for lj, other in enumerate(lifts):
        if lj == li:
            continue
        po = G_nodes[other["b"]]
        d = dist(pt, po)
        if d <= LINK_LIFT_LIFT and po[2] <= pt[2] + 8:
            add_link(lf["t"], other["b"], d, F_WALK)   # top of one lift to the bottom of the next
        d = dist(pb, po)
        if d <= 220:
            add_link(lf["b"], other["b"], d, F_WALK)   # walk between base lifts

# ---------------------------------------------------------------- resorts for runs
for r in runs:
    r["resort"] = nearest_lift_resort(r["pts"][len(r["pts"]) // 2])
for a in areas:
    a["resort"] = nearest_lift_resort(a["ring"][0])

# ---------------------------------------------------------------- places (food, toilets)
run_pts = [tuple(G_nodes[n][:2]) for n in node_way]


def near_slopes(p, radius=120):
    return bool(near(p, radius)) or any(
        dist(p, G_nodes[lf[k]]) < radius for lf in lifts for k in ("b", "t"))


KINDS = {"restaurant": "food", "cafe": "food", "fast_food": "food", "food_court": "food",
         "toilets": "toilets", "shelter": "shelter", "ski_rental": "rental",
         "ski_school": "school", "clinic": "firstaid"}
places = []
seen_place = set()


def add_place(t, p):
    kind = KINDS.get(t.get("amenity", ""))
    if not kind:
        return
    nm = name_of(t)
    if kind == "food" and not nm:
        return
    if not near_slopes(p):
        return
    key = (kind, nm, round(p[0], 4), round(p[1], 4))
    if key in seen_place:
        return
    seen_place.add(key)
    places.append({"kind": kind, "name": nm or kind.capitalize(), "lat": p[0], "lon": p[1],
                   "ele": dem.height(*p)})


for nid, t in node_tags.items():
    add_place(t, nodes[nid])
for wid, t, nd in ways:
    if "amenity" in t and nd:
        pts = [nodes[n] for n in nd]
        add_place(t, (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)))

# ---------------------------------------------------------------- village roads (for bearings at the base)
bases = [G_nodes[lf["b"]] for lf in lifts if lf["bottomEle"] < 460]


def simplify(pts, tol=6.0):
    if len(pts) < 3:
        return pts
    keep = [pts[0]]
    for p in pts[1:-1]:
        if dist(keep[-1], p) >= tol * 2:
            keep.append(p)
    keep.append(pts[-1])
    return keep


roads = []
for wid, t, nd in ways:
    hw = t.get("highway")
    if hw not in ("primary", "secondary", "tertiary", "unclassified", "residential"):
        continue
    pts = [nodes[n] for n in nd]
    if not any(dist(p, b) < 1400 for p in pts[:: max(1, len(pts) // 4)] + [pts[-1]] for b in bases):
        continue
    roads.append({"major": hw in ("primary", "secondary", "tertiary"),
                  "name": name_of(t), "pts": simplify(pts)})

# ---------------------------------------------------------------- checks
print(f"runs {len(runs)}  run areas {len(areas)}  lifts {len(lifts)}")
print(f"network points {len(G_nodes)}  edges {len(G_edges)}  links {sum(1 for e in G_edges if e[2] == T_LINK)}")
out_deg = collections.Counter(e[0] for e in G_edges)
dead = []
for ri, r in enumerate(runs):
    last = r["chain"][-1]
    if out_deg[last] == 0:
        nearest_base = min((dist(G_nodes[last], G_nodes[lf["b"]]), lf["name"]) for lf in lifts)
        dead.append((r["name"] or "(unnamed)", r["id"], round(G_nodes[last][2]), nearest_base))
print("run bottoms with no way onward:", len(dead))
for d in dead:
    print("   ", d)
for lf in lifts:
    outs = [e for e in G_edges if e[0] == lf["t"] and e[2] == T_LINK]
    ins = [e for e in G_edges if e[1] == lf["b"] and e[2] == T_LINK]
    names = sorted({runs[rj]["name"] or "?" for e in outs for rj in node_way[e[1]]})
    print(f"  {lf['name']:<28} {lf['resort']:<15} top exits {len(outs):2d} {names}  ways in to bottom {len(ins)}")

# ---------------------------------------------------------------- write data.json


def r6(p):
    return [round(p[0], 6), round(p[1], 6)]


data = {
    "meta": {
        "built": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "source": os.path.basename(SRC),
        "box": BOX,
        "credit": "Runs and lifts: OpenStreetMap contributors (ODbL). Heights: GSI Japan.",
    },
    "runs": [{
        "id": r["id"], "name": r["name"], "diff": r["diff"], "resort": r["resort"],
        "pts": [r6(p) for p in r["pts"]], "len": round(r["len"]),
        "top": round(r["top"]), "bottom": round(r["bottom"]),
        "avgDeg": round(r["avgDeg"], 1),
        "flat": round(r["flat"]), "lit": r["lit"], "note": r["note"],
    } for r in runs],
    "areas": [{"name": a["name"], "diff": a["diff"], "resort": a["resort"],
               "ring": [r6(p) for p in a["ring"]]} for a in areas],
    "lifts": [{
        "id": lf["id"], "name": lf["name"], "type": lf["type"], "resort": lf["resort"],
        "pts": [r6(p) for p in lf["pts"]], "len": round(lf["len"]), "minutes": lf["minutes"],
        "bottomEle": round(lf["bottomEle"]), "topEle": round(lf["topEle"]),
        "down": lf["down"], "seats": lf["seats"], "hood": lf["hood"],
        "b": lf["b"], "t": lf["t"], "live": lf["live"],
    } for lf in lifts],
    "places": [{"kind": p["kind"], "name": p["name"], "lat": round(p["lat"], 6),
                "lon": round(p["lon"], 6), "ele": round(p["ele"])} for p in places],
    "roads": [{"major": r["major"], "pts": [[round(p[0], 5), round(p[1], 5)] for p in r["pts"]]}
              for r in roads],
    "graph": {
        "nodes": [[round(n[0], 6), round(n[1], 6), round(n[2])] for n in G_nodes],
        "edges": [[e[0], e[1], e[2], e[3], round(e[4], 1), e[5]] for e in G_edges],
    },
}
os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, "data.json"), "w", encoding="utf-8") as fh:
    json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
print("data.json", round(os.path.getsize(os.path.join(OUT, "data.json")) / 1024), "KB",
      "| places", len(places), "| roads", len(roads))

# ---------------------------------------------------------------- shaded relief background
if "--no-hillshade" not in sys.argv:
    rows, (s_lat, w_lon, n_lat, e_lon) = dem.mosaic(*BOX)
    H, W = len(rows), len(rows[0])
    cellsize = 156543.03392 * math.cos(math.radians((s_lat + n_lat) / 2)) / (2 ** dem.Z)
    az, alt = math.radians(315.0), math.radians(45.0)
    zf = 1.6
    sin_alt, cos_alt = math.sin(alt), math.cos(alt)
    img = bytearray()
    prev = bytes(W)
    for y in range(H):
        row = bytearray(W)
        r0 = rows[max(0, y - 1)]
        r1 = rows[y]
        r2 = rows[min(H - 1, y + 1)]
        for x in range(W):
            xm, xp = max(0, x - 1), min(W - 1, x + 1)
            dzdx = (r1[xp] - r1[xm]) / (2 * cellsize) * zf
            dzdy = (r0[x] - r2[x]) / (2 * cellsize) * zf    # north minus south
            slope = math.atan(math.hypot(dzdx, dzdy))
            aspect = math.atan2(dzdx, dzdy)
            shade = sin_alt * math.cos(slope) + cos_alt * math.sin(slope) * math.cos(az - aspect + math.pi)
            v = 0.80 + 0.20 * max(0.0, min(1.0, (shade - 0.30) / 0.70))
            h = r1[x]
            if h == h:
                c = int(h // 50)
                hr = r1[xp]
                hd = r2[x]
                if (hr == hr and int(hr // 50) != c) or (hd == hd and int(hd // 50) != c):
                    v *= 0.93 if (max(c, int(hr // 50), int(hd // 50)) % 5) else 0.86
            row[x] = max(0, min(255, int(v * 255)))
        img.append(2)  # PNG "Up" filter: store the difference from the row above
        img.extend(bytes((row[i] - prev[i]) & 255 for i in range(W)))
        prev = bytes(row)

    def chunk(tag, body):
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 0, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(bytes(img), 9)) + chunk(b"IEND", b""))
    with open(os.path.join(OUT, "hillshade.png"), "wb") as fh:
        fh.write(png)
    with open(os.path.join(OUT, "hillshade.json"), "w") as fh:
        json.dump({"south": s_lat, "west": w_lon, "north": n_lat, "east": e_lon, "w": W, "h": H}, fh)
    print("hillshade.png", W, "x", H, round(len(png) / 1024), "KB", "bounds", s_lat, w_lon, n_lat, e_lon)
