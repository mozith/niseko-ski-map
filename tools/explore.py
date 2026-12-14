"""One-off look at the raw OpenStreetMap extract: what is in it and how well it joins up."""
import collections
import math
import os
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dem  # noqa: E402

SRC = sys.argv[1]
root = ET.parse(SRC).getroot()
nodes = {}
node_tags = {}
for n in root.iter("node"):
    nid = n.get("id")
    nodes[nid] = (float(n.get("lat")), float(n.get("lon")))
    t = {x.get("k"): x.get("v") for x in n.findall("tag")}
    if t:
        node_tags[nid] = t


def dist(a, b):
    la = math.radians((a[0] + b[0]) / 2)
    dx = (b[1] - a[1]) * math.cos(la) * 111320
    dy = (b[0] - a[0]) * 110540
    return math.hypot(dx, dy)


ways = []
for w in root.iter("way"):
    t = {x.get("k"): x.get("v") for x in w.findall("tag")}
    nd = [x.get("ref") for x in w.findall("nd")]
    ways.append((w.get("id"), t, nd))

pistes = [w for w in ways if w[1].get("piste:type") == "downhill"]
lifts = [w for w in ways if "aerialway" in w[1]]
print("pistes", len(pistes), "lifts", len(lifts))

use = collections.Counter()
for wid, t, nd in pistes + lifts:
    for n in set(nd):
        use[n] += 1
print("nodes shared between 2+ piste/lift ways:", sum(1 for v in use.values() if v > 1))

print("\n== LIFTS ==")
for wid, t, nd in lifts:
    pts = [nodes[n] for n in nd if n in nodes]
    if len(pts) < 2:
        print(wid, t.get("aerialway"), t.get("name"), "(not enough points)")
        continue
    L = sum(dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    h0 = dem.height(*pts[0])
    h1 = dem.height(*pts[-1])
    print(
        f"{wid:>11} {t.get('aerialway'):<12} {str(t.get('name:en') or t.get('name')):<32} "
        f"len {L:5.0f} m  first {h0:5.0f} m  last {h1:5.0f} m  "
        f"{'closed-ring' if nd[0] == nd[-1] else ''} "
        f"{ {k: v for k, v in t.items() if k not in ('aerialway', 'name', 'name:en', 'name:ja')} }"
    )

print("\n== PISTES ==")
tot = collections.Counter()
wrong_dir = 0
for wid, t, nd in sorted(pistes, key=lambda w: str(w[1].get("name:en") or w[1].get("name"))):
    pts = [nodes[n] for n in nd if n in nodes]
    L = sum(dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    hs = [dem.height(*p) for p in pts]
    area = t.get("area") == "yes" or nd[0] == nd[-1]
    tot[t.get("piste:difficulty")] += 0 if area else L
    drop = hs[0] - hs[-1]
    if not area and drop < -10:
        wrong_dir += 1
    shared = sum(1 for n in set(nd) if use[n] > 1)
    print(
        f"{wid:>11} {t.get('piste:difficulty'):<12} {str(t.get('name:en') or t.get('name')):<26} "
        f"{'AREA' if area else '    '} len {L:5.0f} m  {max(hs):5.0f}->{min(hs):5.0f} m  "
        f"first-last drop {drop:6.0f}  shared nodes {shared}"
    )
print("\nlength by difficulty (m):", {k: round(v) for k, v in tot.items()})
print("ways drawn uphill (first point lower than last by 10 m+):", wrong_dir)

print("\n== NAMED PLACES NEAR THE SLOPES ==")
keys = ("amenity", "tourism", "aerialway", "shop")
c = collections.Counter()
for nid, t in node_tags.items():
    for k in keys:
        if k in t:
            c[(k, t[k])] += 1
print(c.most_common(40))
c2 = collections.Counter()
for wid, t, nd in ways:
    for k in ("amenity", "tourism", "building", "highway", "natural", "landuse", "waterway"):
        if k in t:
            c2[(k, t[k])] += 1
print(c2.most_common(50))
rels = collections.Counter()
for r in root.iter("relation"):
    t = {x.get("k"): x.get("v") for x in r.findall("tag")}
    rels[(t.get("type"), t.get("site") or t.get("landuse") or t.get("natural") or t.get("route") or t.get("piste:type"), t.get("name:en") or t.get("name"))] += 1
print("relations:", rels.most_common(40))
