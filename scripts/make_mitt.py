# blender -b --factory-startup -P scripts/make_mitt.py            -> public/assets/mitt.glb
# blender -b --factory-startup -P scripts/make_mitt.py -- preview -> also scripts/preview/mitt_preview*.png
#
# Catcher's mitt (left hand), one mesh "mitt", colour + baked occlusion in COLOR_0, metres.
#   origin : centre of a ball seated in the pocket, so the web scene puts the mitt exactly where the ball arrives
#   facing : Blender -Y = glTF / three.js +Z = back toward the pitcher. Fingers up (+Z here, +Y in three.js).
# Everything is written in "front view" coordinates (x right, y up, f toward the pitcher) as the pitcher sees it:
#   thumb pad on the left, finger pad on the right, web at the upper left between them, heel at the bottom.
import json
import math
import os
import struct
import sys

import bpy
import numpy as np

PREVIEW = 'preview' in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(os.path.join(HERE, '..', 'public', 'assets', 'mitt.glb'))
MM = 0.001
BALL = 36.9
rng = np.random.default_rng(7)

ESPRESSO = np.array([0.060, 0.021, 0.0085])
SADDLE = np.array([0.150, 0.056, 0.019])
TAN = np.array([0.400, 0.190, 0.072])
LACE = np.array([0.560, 0.330, 0.140])
PIPING = np.array([0.300, 0.130, 0.045])
THREAD = np.array([0.640, 0.480, 0.270])

verts, faces, cols = [], [], []
count = 0


def add(P, F, C):
    """P (n,3) front-view mm, F (m,4) quads wound counter-clockwise seen from outside"""
    global count
    verts.append(np.stack([P[:, 0], -P[:, 2], P[:, 1]], -1) * MM)
    faces.append(np.asarray(F) + count)
    cols.append(np.broadcast_to(C, P.shape).copy())
    count += len(P)


def ss(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def g(x, w):
    return np.exp(-0.5 * (np.asarray(x, float) / w) ** 2)


def mix(a, b, t):
    t = np.asarray(t)[..., None]
    return a * (1 - t) + b * t


def wrap(d):
    return (np.asarray(d) + 180) % 360 - 180


def noise2(u, v, seed=0):
    """cheap periodic-free value noise"""
    def h(i, j):
        return np.modf(np.abs(np.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453))[0]
    i, j = np.floor(u), np.floor(v)
    a, b = u - i, v - j
    a, b = a * a * (3 - 2 * a), b * b * (3 - 2 * b)
    return (h(i, j) * (1 - a) + h(i + 1, j) * a) * (1 - b) + (h(i, j + 1) * (1 - a) + h(i + 1, j + 1) * a) * b


# ------------------------------------------------------------------ outline and pad (polar around the pocket)
WEB = 118.0          # direction of the web (deg, counter-clockwise from +x)
WEB_HALF = 25.0
CREASE = -112.0      # the hinge: heel pad breaks away from thumb pad


def web_mask(th):
    return 1 - ss(WEB_HALF - 5, WEB_HALF + 5, np.abs(wrap(th - WEB)))


def outline(th):
    """outer radius (mm): an ellipse whose centre sits below and right of the pocket"""
    a = np.radians(th)
    cx, cy, A, B = 11.0, -21.0, 136.0, 148.0
    c, s = np.cos(a), np.sin(a)
    qa = (c / A) ** 2 + (s / B) ** 2
    qb = -2 * (cx * c / A ** 2 + cy * s / B ** 2)
    qc = (cx / A) ** 2 + (cy / B) ** 2 - 1
    R = (-qb + np.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa)
    R = R + 9 * g(wrap(th - 74), 15) + 5 * g(wrap(th - 164), 17)     # finger tips and thumb tip stand proud
    R = R - 7 * g(wrap(th - CREASE), 6.5)                            # pinch at the hinge
    return R


CROTCH = 92.0


def radius(th, q):
    """q 0..1 -> mm. In the web sector the leather stops at the crotch, but the pocket keeps the same metric."""
    R = outline(th)
    return q * R * (1 - web_mask(th)) + CROTCH * np.tanh(q * R / CROTCH) / np.tanh(R / CROTCH) * web_mask(th)


def body_radius(th):
    return radius(th, 1.0)


def crest(th):
    """height of the pad crest toward the pitcher"""
    h = 20 + 9 * g(wrap(th - 172), 34) + 6 * g(wrap(th - 18), 46) + 9 * g(wrap(th + 70), 34)
    h = h - 17 * g(wrap(th - CREASE), 6.0) - 7 * g(wrap(th + 28), 5) * 0.8
    return h * (1 - web_mask(th)) - 20 * web_mask(th)


SEAM_R = 0.60        # where the palm leather is sewn to the pad


def front(th, q):
    """surface height f for q = r / R in 0..1 (front half of the body)"""
    r = radius(th, q)
    # spherical seat for the ball that opens into a wide bowl
    seat = -BALL + r ** 2 / (2 * 74.0)
    lip = crest(th)
    f = seat + (lip - seat) * ss(0.30, 0.76, q)
    # the pad rolls over from the crest to the outer edge
    edge = -12.0
    f = f + (edge - lip) * np.clip((q - 0.76) / 0.24, 0, 1) ** 2.5
    pad = 1 - web_mask(th)
    f = f - 3.4 * g(q - SEAM_R, 0.013) * pad + 1.5 * g(q - SEAM_R - 0.035, 0.018) * pad
    # quilting between the fingers, soft pulls running out of the pocket
    quilt = sum(g(wrap(th - c), 2.6) for c in (56, 33, 9))
    f = f - 3.6 * quilt * ss(0.62, 0.72, q) * (1 - ss(0.90, 1.0, q))
    pull = noise2(th / 7.0, q * 2.0, 3) * 0.7 + noise2(th / 2.7, q * 3.0, 5) * 0.3 - 0.5
    f = f + 3.0 * pull * ss(0.26, 0.45, q) * (1 - ss(0.80, 0.98, q))
    # palm break lines
    x, y = r * np.cos(np.radians(th)), r * np.sin(np.radians(th))
    for (x0, y0, ang, w, d, L) in ((-22, -46, -112, 2.3, 3.0, 42), (24, -30, -48, 2.0, 2.0, 34), (34, 12, 8, 2.0, 1.4, 30)):
        ca, sa = math.cos(math.radians(ang)), math.sin(math.radians(ang))
        al, ac = (x - x0) * ca + (y - y0) * sa, -(x - x0) * sa + (y - y0) * ca
        f = f - d * g(ac + 3 * np.sin(al / 17), w) * g(al, L * 0.55)
    return f


NT, NQ, NB = 288, 62, 16
TH = np.linspace(-180, 180, NT, endpoint=False)


def body():
    P, C = [], []
    # front: q from the pocket out
    qs = np.concatenate([np.linspace(0.012, 0.52, 22, endpoint=False), np.linspace(0.52, 0.70, 22, endpoint=False),
                         np.linspace(0.70, 1.0, NQ - 44)])
    for q in qs:
        r = radius(TH, q)
        P.append(np.stack([r * np.cos(np.radians(TH)), r * np.sin(np.radians(TH)), front(TH, q)], -1))
        patina = (1 - ss(0.40, 0.66, q + 0.10 * (noise2(TH / 13, np.full(NT, q * 5), 9) - 0.5)))
        c = mix(np.broadcast_to(ESPRESSO, (NT, 3)), np.broadcast_to(SADDLE, (NT, 3)),
                0.30 * ss(0.62, 0.80, q) * (1 - ss(0.86, 1.0, q)) + 0.30 * noise2(TH / 5, np.full(NT, q * 9), 1) * np.ones(NT))
        c = mix(c, np.broadcast_to(SADDLE * 1.15, (NT, 3)), (1 - ss(0.50, 0.62, q)) * np.ones(NT))
        c = mix(c, np.broadcast_to(TAN, (NT, 3)), 0.86 * patina * np.ones(NT))
        # ball burnish: darker, oilier centre with a paler ring where the ball rolls in
        c = c * (1 - 0.34 * g(q, 0.13)) * (1 + 0.16 * g(q - 0.30, 0.07))
        c = c * (1 - 0.55 * g(q - SEAM_R, 0.012) * (1 - web_mask(TH)))[:, None]
        C.append(c)
    # back: a rounded shell from the outer edge to behind the hand
    R = body_radius(TH)
    f0 = front(TH, 1.0)
    for k in range(1, NB + 1):
        u = k / NB
        a = u * math.pi / 2
        depth = 58 * (1 - web_mask(TH)) + 34 * web_mask(TH)
        rr = R * np.cos(a) ** 0.62 if u < 1 else R * 0.02
        ff = f0 - depth * np.sin(a) ** 0.9
        P.append(np.stack([rr * np.cos(np.radians(TH)), rr * np.sin(np.radians(TH)), ff], -1))
        C.append(np.broadcast_to(ESPRESSO * 0.9, (NT, 3)) * (0.9 + 0.3 * noise2(TH / 6, np.full(NT, u * 7), 2))[:, None])
    n = len(P)
    P, C = np.concatenate(P), np.concatenate(C)
    F = []
    for i in range(n - 1):
        j = np.arange(NT)
        j1 = (j + 1) % NT
        F.append(np.stack([i * NT + j, (i + 1) * NT + j, (i + 1) * NT + j1, i * NT + j1], -1))
    # close the pocket floor and the back
    P = np.concatenate([P, [[0, 0, -BALL], [0, 0, P[-1, 2] - 0.2]]])
    C = np.concatenate([C, [C[0], C[-1]]])
    F = np.concatenate(F)
    c0, c1, base = len(P) - 2, len(P) - 1, (n - 1) * NT
    j = np.arange(0, NT, 2)
    F = np.concatenate([F, np.stack([np.full(len(j), c0), j, (j + 1) % NT, (j + 2) % NT], -1),
                        np.stack([np.full(len(j), c1), base + (j + 2) % NT, base + (j + 1) % NT, base + j], -1)])
    add(P, F, C)


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def tube(path, w, h, color, up=None, k=8, closed=False, taper=0.0):
    """rounded strap along a path: w across, h thick (half sizes, mm), up = flat side normal"""
    p = np.asarray(path, float)
    n = len(p)
    T = unit(np.roll(p, -1, 0) - np.roll(p, 1, 0)) if closed else unit(np.gradient(p, axis=0))
    if up is None:
        up = np.array([0, 0, 1.0])
    up = np.broadcast_to(up, p.shape)
    N = unit(up - T * np.sum(up * T, 1, keepdims=True))
    S = np.cross(T, N)
    a = np.linspace(0, 2 * np.pi, k, endpoint=False) + math.pi / k
    u = np.linspace(0, 1, n)
    s = 1 - taper * np.maximum(0, 1 - np.minimum(u, 1 - u) / 0.12) if not closed else np.ones(n)
    sg = lambda x: np.sign(x) * np.abs(x) ** 0.6
    Q = (p[:, None] + S[:, None] * (sg(np.cos(a)) * w)[None, :, None] * s[:, None, None]
         + N[:, None] * (sg(np.sin(a)) * h)[None, :, None] * s[:, None, None])
    F = []
    for i in range(n if closed else n - 1):
        for j in range(k):
            i1, j1 = (i + 1) % n, (j + 1) % k
            F.append((i * k + j, i * k + j1, i1 * k + j1, i1 * k + j))
    if not closed:
        for j in range(1, k - 2, 2):
            F.append((0, j + 2, j + 1, j))
            F.append(((n - 1) * k, (n - 1) * k + j, (n - 1) * k + j + 1, (n - 1) * k + j + 2))
    c = np.asarray(color, float)
    if c.ndim == 1:
        c = np.broadcast_to(c, (n, 3))
    c = c * (0.86 + 0.28 * noise2(np.arange(n) / 3.0, np.zeros(n), count % 97))[:, None]
    add(Q.reshape(-1, 3), F, np.repeat(c, k, 0))


def on_pad(th, q, lift=0.0):
    r = radius(th, q)
    return np.stack([r * np.cos(np.radians(th)), r * np.sin(np.radians(th)), front(th, q) + lift], -1)


def pad_normal(th, q):
    e = 0.004
    a = on_pad(th + 0.4, q) - on_pad(th - 0.4, q)
    b = on_pad(th, q + e) - on_pad(th, q - e)
    n = unit(np.cross(b, a))
    return n * np.sign(n[:, 2:3] + 1e-9)


# ------------------------------------------------------------------ web
W0, W1 = WEB + WEB_HALF + 2.0, WEB - WEB_HALF - 2.0          # thumb side, finger side


def web_point(a, b, lift=0.0):
    """a: 0 thumb side .. 1 finger side, b: 0 crotch .. 1 top"""
    a, b = np.asarray(a, float), np.asarray(b, float)
    th = W0 + (W1 - W0) * a
    r0, r1 = 60.0, 0.965 * (outline(np.full_like(th, W0)) * (1 - a) + outline(np.full_like(th, W1)) * a) + 5 * np.sin(np.pi * a)
    r = r0 + (r1 - r0) * b
    sag = -19 * np.sin(np.pi * np.clip(a, 0, 1)) * (0.45 + 0.55 * b)
    f = -20 + 20 * np.maximum(b, 0) ** 1.2 + sag + lift
    return np.stack([r * np.cos(np.radians(th)), r * np.sin(np.radians(th)), f], -1)


def web_up(a, b):
    e = 0.02
    n = unit(np.cross(web_point(a, b + e) - web_point(a, b - e), web_point(a + e, b) - web_point(a - e, b)))
    return n * np.sign(n[..., 2:3] + 1e-9)


def web():
    NV, NH = 5, 6
    dark = ESPRESSO * 1.35 + SADDLE * 0.25
    t = np.linspace(0, 1, 40)
    va = (np.arange(NV) + 0.5) / NV
    hb = 0.10 + 0.80 * (np.arange(NH) + 0.5) / NH
    for i, a in enumerate(va):               # uprights
        wv = 2.6 * np.cos(np.pi * ((0.02 + 0.98 * t - hb[0]) / (hb[1] - hb[0]) + i))
        aa = np.full(40, a)
        b = 0.02 + 0.98 * t
        tube(web_point(aa, b, wv), 7.4, 1.9, mix(dark[None], SADDLE[None], 0.35 * t), web_up(aa, b))
    for j, b in enumerate(hb):               # cross straps, over where the upright goes under
        wv = -2.6 * np.cos(np.pi * ((t - va[0]) / (va[1] - va[0]) + j))
        bb = np.full(40, b)
        tube(web_point(-0.03 + 1.06 * t, bb, wv), 6.9, 1.9, SADDLE * 1.05, web_up(t, bb))
    # rolled binding along the top, and the two posts laced to thumb and finger tips
    tube(web_point(-0.10 + 1.20 * t, np.full(40, 1.0), 0), 6.0, 5.0, ESPRESSO * 1.3)
    for a in (0.0, 1.0):
        aa = np.full(40, a)
        tube(web_point(aa, 0.02 + 0.98 * t, 1.5), 5.2, 3.6, ESPRESSO * 1.2, web_up(aa, t))
        # rawhide spiralling around each post into the pad
        s = np.linspace(0, 1, 150)
        turns = 8.0
        out = -1 if a == 0 else 1
        z = web_point(a + out * (0.045 + 0.085 * np.cos(2 * np.pi * turns * s)), 0.06 + 0.90 * s, 2.5 + 7.5 * np.sin(2 * np.pi * turns * s))
        tube(z, 2.5, 1.3, LACE)


# ------------------------------------------------------------------ piping, stitches, laces
def arc(a, b, n):
    return np.linspace(a, b, n)


PAD_A, PAD_B = WEB - WEB_HALF - 7, WEB + WEB_HALF + 7 - 360     # the padded rim, clockwise from finger tip to thumb tip


def trim():
    th = arc(PAD_A, PAD_B, 300)
    tube(on_pad(th, 0.997, 0.5), 3.5, 3.5, PIPING, k=8)                       # welt along the edge
    th2 = arc(PAD_A - 2, PAD_B + 2, 260)
    tube(on_pad(th2, 0.955, 0.0) + pad_normal(th2, 0.955) * 0.6, 2.2, 1.5, PIPING * 0.7, pad_normal(th2, 0.955), k=6)
    # two rows of saddle stitching beside the palm seam, one inside the welt
    for q, step, col in ((SEAM_R - 0.040, 2.6, THREAD), (SEAM_R + 0.075, 2.5, THREAD), (0.915, 2.2, THREAD * 0.85)):
        for c in np.arange(PAD_B + 3, PAD_A - 3, step):
            a = c + np.linspace(-0.33, 0.33, 4) * step
            n = pad_normal(a, q)
            lift = np.array([-0.5, 0.75, 0.75, -0.5])[:, None]
            tube(on_pad(a, q) + n * lift, 0.95, 0.75, col, n, k=5)
    # rawhide laced over the welt, front to back, all the way round
    for c in np.concatenate([np.arange(PAD_A - 7, -96, -10.5), np.arange(-128, PAD_B + 5, -10.5)]):
        u = np.linspace(0, 1, 11)
        q = np.interp(u, [0, 0.15, 0.6, 1], [0.862, 0.885, 1.012, 1.0])
        a = c + 3.4 * (u - 0.5)
        p = on_pad(a, np.minimum(q, 1.0), 0)
        n = pad_normal(a, np.minimum(q, 0.985))
        rad = np.stack([np.cos(np.radians(a)), np.sin(np.radians(a)), np.zeros(11)], -1)
        over = np.interp(u, [0, 0.12, 0.5, 0.75, 1], [-1.5, 1.6, 2.6, 0, 0])
        p = p + n * over[:, None] + rad * np.interp(u, [0, 0.5, 0.75, 1], [0, 0, 5.2, 4.5])[:, None]
        p[:, 2] -= np.interp(u, [0, 0.62, 0.8, 1], [0, 0, 5, 17])
        up = unit(n * (1 - ss(0.5, 0.9, u))[:, None] + rad * ss(0.4, 0.8, u)[:, None])
        tube(p, 2.7, 1.25, LACE, up, k=8)
    # criss-cross lacing that closes the hinge at the heel
    for q0, q1 in ((0.72, 0.80), (0.80, 0.88), (0.88, 0.96)):
        for sg in (-1, 1):
            u = np.linspace(-1, 1, 11)
            a = CREASE + sg * u * 6.8
            q = q0 + (q1 - q0) * (u + 1) / 2
            n = pad_normal(a, q)
            tube(on_pad(a, q) + n * (1.4 + 5.5 * (1 - u ** 2) ** 1.0 - 2.4 * (np.abs(u) > 0.95))[:, None], 2.4, 1.2, LACE, n)


def knot(th, r, f, tails):
    c = np.array([r * math.cos(math.radians(th)), r * math.sin(math.radians(th)), f])
    s = np.linspace(0, 2 * np.pi, 26, endpoint=False)
    k = np.stack([6.2 * np.cos(s), 4.4 * np.sin(s), 2.6 * np.sin(2 * s)], -1)
    tube(c + k, 2.3, 1.7, LACE, closed=True)
    for dx, dy, L, bend in tails:
        u = np.linspace(0, 1, 16)
        d = np.array([dx, dy]) / math.hypot(dx, dy)
        p = c + np.stack([d[0] * L * u + bend * np.sin(u * 3), d[1] * L * u - 9 * u * u, 2 + 5 * np.sin(u * 2.6)], -1)
        tube(p, 2.5, 1.1, LACE * 0.95, np.array([0.25, 0.1, 1.0]), taper=0.4)


def cuff():
    """padded wrist band and its strap below the heel"""
    a = np.radians(np.linspace(-164, -30, 60))
    p = np.stack([14 + 88 * np.cos(a), -64 + 104 * np.sin(a) * 0.98, -40 - 14 * np.cos(a) ** 2], -1)
    u = np.linspace(0, 1, 60)
    tube(p, 15 + 0 * a[0], 13, SADDLE * 0.62, np.array([0, 0, 1.0]), k=14, taper=0.55)
    q = p + np.stack([4.5 * np.cos(a), 4.5 * np.sin(a), np.full(60, 12.8)], -1)
    for off in (-7.5, 7.5):
        base = q + np.stack([off * np.cos(a), off * np.sin(a), np.full(60, -1.2)], -1)
        for i in range(5, 54, 2):
            tube(base[i:i + 2].repeat(2, 0)[[0, 1, 2, 3]] + np.array([[0, 0, 0], [0, 0, .7], [0, 0, .7], [0, 0, 0]]) + np.linspace(0, 1, 4)[:, None] * 0.01,
                 0.9, 0.7, THREAD * 0.8, k=5)
    del u


body()
web()
trim()
cuff()
knot(W1 - 8, outline(np.array([W1 - 8.0]))[0] * 0.90, crest(np.array([W1 - 8.0]))[0] * 0.55 + 8, ((0.9, 0.35, 34, 3), (0.5, 0.9, 27, -3)))
knot(W0 + 8, outline(np.array([W0 + 8.0]))[0] * 0.90, crest(np.array([W0 + 8.0]))[0] * 0.55 + 8, ((-0.95, 0.1, 30, -2), (-0.8, -0.6, 25, 2)))

# ------------------------------------------------------------------ mesh
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
V, F, C = np.concatenate(verts), np.concatenate(faces), np.concatenate(cols)
me = bpy.data.meshes.new('mitt')
me.from_pydata(V.tolist(), [], F.tolist())
me.update()
ob = bpy.data.objects.new('mitt', me)
sc.collection.objects.link(ob)
bpy.context.view_layer.objects.active = ob
ob.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.normals_make_consistent(inside=False)
bpy.ops.object.mode_set(mode='OBJECT')
me.shade_smooth()

# occlusion, baked per vertex with Cycles
sc.render.engine = 'CYCLES'
sc.cycles.samples = 48
w = bpy.data.worlds.new('w')
sc.world = w
w.light_settings.distance = 0.09
ao = me.color_attributes.new(name='AO', type='FLOAT_COLOR', domain='POINT')
me.color_attributes.active_color = ao
m = bpy.data.materials.new('mitt')
m.use_nodes = True
me.materials.append(m)
bpy.ops.object.bake(type='AO', target='VERTEX_COLORS')
buf = np.empty(len(V) * 4, np.float32)
me.color_attributes['AO'].data.foreach_get('color', buf)
occ = np.clip(buf.reshape(-1, 4)[:, 0], 0, 1)
print('AO range', occ.min(), occ.mean(), occ.max())
me.color_attributes.remove(me.color_attributes['AO'])
rgba = np.ones((len(V), 4), np.float32)
rgba[:, :3] = np.clip(C * (0.16 + 0.84 * occ[:, None] ** 1.15), 0, 1)
col = me.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='POINT')
col.data.foreach_set('color', rgba.ravel())
me.color_attributes.active_color = col
p = m.node_tree.nodes['Principled BSDF']
p.inputs['Roughness'].default_value = 0.5

bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_yup=True,
                          export_vertex_color='NAME', export_vertex_color_name='Col', export_all_vertex_colors=False,
                          export_animations=False)
# the web shader reads COLOR_0: it must be the baked leather, not a white placeholder
glb = open(OUT, 'rb').read()
n = struct.unpack('<I', glb[12:16])[0]
doc = json.loads(glb[20:20 + n])
att = doc['meshes'][0]['primitives'][0]['attributes']
acc = doc['accessors'][att['COLOR_0']]
at = 28 + n + doc['bufferViews'][acc['bufferView']].get('byteOffset', 0)
kind = {5121: np.uint8, 5123: np.uint16, 5126: np.float32}[acc['componentType']]
c0 = np.frombuffer(glb, kind, acc['count'] * 4, at).reshape(-1, 4)[:, :3].astype(float)
c0 /= {np.uint8: 255, np.uint16: 65535, np.float32: 1}[kind]
assert 'COLOR_1' not in att and 0.02 < c0.mean() < 0.3 and c0.std() > 0.02, (att, c0.mean(), c0.std())
print('COLOR_0 mean', c0.mean(0).round(3), 'max', c0.max(0).round(3))
lo, hi = V.min(0) * 1000, V.max(0) * 1000
print('MITT_OK', os.path.getsize(OUT) // 1024, 'KB', len(V), 'verts', len(F) * 2, 'tris', 'mm', lo.round(), hi.round(), flush=True)

if PREVIEW:
    from mathutils import Vector
    nt = m.node_tree
    vc = nt.nodes.new('ShaderNodeVertexColor')
    vc.layer_name = 'Col'
    nt.links.new(vc.outputs[0], p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = 0.46
    # leather grain, as the web shader adds it
    vo = nt.nodes.new('ShaderNodeTexVoronoi')
    vo.inputs['Scale'].default_value = 520
    tc = nt.nodes.new('ShaderNodeTexCoord')
    bp = nt.nodes.new('ShaderNodeBump')
    bp.inputs['Strength'].default_value = 0.22
    bp.inputs['Distance'].default_value = 0.0006
    nt.links.new(tc.outputs['Object'], vo.inputs['Vector'])
    nt.links.new(vo.outputs['Distance'], bp.inputs['Height'])
    nt.links.new(bp.outputs[0], p.inputs['Normal'])
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (0.012, 0.0125, 0.014, 1)
    for loc, size, e in (((-0.9, -1.0, 1.1), 0.8, 26), ((1.1, 0.35, 0.5), 0.5, 20), ((0.4, -1.2, -0.7), 0.8, 2.5)):
        d = bpy.data.lights.new('a', 'AREA')
        d.size, d.energy = size, e
        o = bpy.data.objects.new('a', d)
        o.location = loc
        o.rotation_euler = (-Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        sc.collection.objects.link(o)
    cd = bpy.data.cameras.new('c')
    cd.lens = 85
    cam = bpy.data.objects.new('c', cd)
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.cycles.samples = 24
    sc.cycles.use_denoising = True
    sc.render.resolution_x = sc.render.resolution_y = 720
    for name, loc in (('mitt_preview', (0.0, -1.05, 0.10)), ('mitt_preview_side', (-0.78, -0.72, 0.22))):
        cam.location = loc
        aim = Vector((0.005, 0.0, -0.012))
        cam.rotation_euler = (aim - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = os.path.join(HERE, 'preview', name + '.png')
        bpy.ops.render.render(write_still=True)
