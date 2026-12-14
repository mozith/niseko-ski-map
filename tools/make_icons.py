"""Draw the home-screen icon: a mountain in ink on paper, a green run down it, a blue 'you are here' dot."""
import math
import os
import struct
import zlib

OUT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs"))
PAPER, INK, GREEN, BLUE, WHITE = (244, 241, 234), (28, 27, 25), (23, 136, 74), (31, 111, 224), (255, 255, 255)


def seg_dist(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)))
    return math.hypot(px - ax - t * vx, py - ay - t * vy)


def in_tri(px, py, a, b, c):
    def side(p, q):
        return (px - q[0]) * (p[1] - q[1]) - (p[0] - q[0]) * (py - q[1])
    d1, d2, d3 = side(a, b), side(b, c), side(c, a)
    return not ((d1 < 0 or d2 < 0 or d3 < 0) and (d1 > 0 or d2 > 0 or d3 > 0))


def mix(c1, c2, t):
    return tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))


def draw(size):
    ss = 3  # supersample for smooth edges
    peak, left, right = (0.50, 0.20), (0.10, 0.80), (0.90, 0.80)
    run = [(0.50, 0.24), (0.56, 0.38), (0.44, 0.50), (0.56, 0.62), (0.42, 0.76)]
    dot = (0.42, 0.76)
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            acc = [0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    u = (x + (sx + 0.5) / ss) / size
                    v = (y + (sy + 0.5) / ss) / size
                    c = PAPER
                    if in_tri(u, v, peak, left, right):
                        c = INK
                    d = min(seg_dist(u, v, *run[i], *run[i + 1]) for i in range(len(run) - 1))
                    if d < 0.052:
                        c = PAPER
                    if d < 0.034:
                        c = GREEN
                    dd = math.hypot(u - dot[0], v - dot[1])
                    if dd < 0.095:
                        c = WHITE
                    if dd < 0.068:
                        c = BLUE
                    for i in range(3):
                        acc[i] += c[i]
            row.extend(int(a / (ss * ss)) for a in acc)
        rows.append(bytes(row))
    raw = b"".join(b"\x00" + r for r in rows)

    def chunk(tag, body):
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


for s in (180, 512):
    with open(os.path.join(OUT, f"icon-{s}.png"), "wb") as fh:
        fh.write(draw(s))
    print("icon", s)
