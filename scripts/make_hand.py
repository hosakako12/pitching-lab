# blender -b --factory-startup -P scripts/make_hand.py -- [draft]
#
# One continuous, skinned right hand + wrist + forearm.
#   1. Anatomy is written as a signed distance field (bones, pads, webbing, thenar, styloid ...)
#   2. The field is polygonised (surface nets) -> ONE closed surface, no part boundaries at all
#   3. Creases, knuckle folds, tendons, veins and embedded nails are displaced on the hi-res mesh
#   4. Decimated + UV unwrapped, hi-res detail baked to albedo / normal / roughness
#   5. Armature with analytic skin weights -> public/assets/hand.glb + src/render/handRig.json
#
# Sculpt space (mm):  +Z fingertips, +Y palm side, -X thumb, wrist crease at the origin.
# glTF / three.js  :  (x, y, z)_three = (x, z, -y)_blender
import json
import math
import os
import sys
import time

import bpy
import numpy as np

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
DRAFT = 'draft' in ARGS
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..'))
OUT_GLB = os.path.join(ROOT, 'public', 'assets', 'hand.glb')
OUT_RIG = os.path.join(ROOT, 'src', 'render', 'handRig.json')

VOX = 1.1 if DRAFT else 0.7
TRIS = 44000
TEX = 1024 if DRAFT else 3072
T0 = time.time()


def log(*a):
    print(f'[hand {time.time() - T0:6.1f}s]', *a, flush=True)


def V(*a):
    return np.array(a, dtype=np.float64)


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / np.linalg.norm(v)


def sstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def gauss(x, s):
    return np.exp(-0.5 * (x / s) ** 2)


def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def smax(a, b, k):
    return -smin(-a, -b, k)


# ------------------------------------------------------------------ noise
_rng = np.random.default_rng(7)
_LAT = _rng.random((64, 64, 64)).astype(np.float32)


def vnoise(P, scale, off=0.0):
    q = P / scale + off
    i = np.floor(q).astype(np.int64)
    f = q - i
    f = f * f * (3 - 2 * f)
    r = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = ((f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1])
                     * (f[:, 2] if dz else 1 - f[:, 2]))
                r = r + w * _LAT[(i[:, 0] + dx) & 63, (i[:, 1] + dy) & 63, (i[:, 2] + dz) & 63]
    return r * 2 - 1


def fbm(P, scale, octaves=3, off=0.0):
    r, a, t = 0, 1.0, 0
    for o in range(octaves):
        r = r + a * vnoise(P, scale / 2 ** o, off + 13.7 * o)
        t += a
        a *= 0.5
    return r / t


# ------------------------------------------------------------------ skeleton
class Finger:
    """A digit as one swept tube: smooth centre line + (lateral, palmar, dorsal) radius profiles."""

    def __init__(self, name, base, d, a, lengths, flex, width, profile, back):
        self.name = name
        self.a = unit(a)                       # lateral / flexion axis
        d = unit(d)
        p = unit(np.cross(d, self.a))          # palmar direction (flexion = negative turn about a)
        self.d0, self.p0 = d, p
        self.J = [np.array(base, dtype=float)]
        self.dirs, self.pals = [], []
        ang = 0.0
        for L, f in zip(lengths, flex):
            ang += math.radians(f)
            dd = math.cos(ang) * d + math.sin(ang) * p
            pp = math.cos(ang) * p - math.sin(ang) * d
            self.dirs.append(dd)
            self.pals.append(pp)
            self.J.append(self.J[-1] + dd * L)
        self.L = lengths
        cap = width * 0.62                     # spine stops short, spherical cap closes the tip
        pts = [self.J[0] - d * back]
        end = self.J[3] - self.dirs[2] * cap
        ctl = [pts[0], self.J[0], self.J[1], self.J[2], end]
        step = 0.4
        poly, s = [], []
        acc = -back
        for i in range(4):
            seg = ctl[i + 1] - ctl[i]
            n = max(2, int(np.linalg.norm(seg) / step))
            for j in range(n):
                poly.append(ctl[i] + seg * j / n)
                s.append(acc + np.linalg.norm(seg) * j / n)
            acc += np.linalg.norm(seg)
        poly.append(ctl[-1])
        s.append(acc)
        C = np.array(poly)
        # gaussian smoothing of the centre line (rounded joints), linear extrapolation at the ends
        sig = int(4.2 / step)
        pad = sig * 4
        pre = C[0] + (C[0] - C[1]) * np.arange(pad, 0, -1)[:, None]
        post = C[-1] + (C[-1] - C[-2]) * np.arange(1, pad + 1)[:, None]
        E = np.vstack([pre, C, post])
        k = gauss(np.arange(-pad, pad + 1), sig)
        k /= k.sum()
        self.C = np.stack([np.convolve(E[:, i], k, 'valid') for i in range(3)], 1)
        self.S = np.array(s)
        T = np.gradient(self.C, axis=0)
        self.T = T / np.linalg.norm(T, axis=1, keepdims=True)
        self.P = np.cross(self.T, self.a)
        self.P *= np.sign(np.sum(self.P * p, 1, keepdims=True).mean())
        self.P /= np.linalg.norm(self.P, axis=1, keepdims=True)
        # joint coordinate u: 0 MCP, 1 PIP, 2 DIP, 3 tip
        self.sJ = [0.0, lengths[0], lengths[0] + lengths[1], sum(lengths)]
        us = np.interp(self.S, [-back, 0, self.sJ[1], self.sJ[2], self.sJ[3]], [-back / lengths[0], 0, 1, 2, 3])
        prof = np.array(profile)
        kk = gauss(np.arange(-12, 13), 4.0)
        kk /= kk.sum()
        self.R = []
        for c in (1, 2, 3):
            r = np.interp(us, prof[:, 0], prof[:, c]) * width
            r = np.convolve(np.pad(r, 12, mode='edge'), kk, 'valid')
            self.R.append(r)

    def param(self, Q):
        """-> distance, arc length s, angle components (lat, pal) and local radius"""
        n = len(Q)
        dist = np.empty(n, np.float32)
        s = np.empty(n, np.float32)
        cl = np.empty(n, np.float32)
        cp = np.empty(n, np.float32)
        C = self.C.astype(np.float32)
        CC = (C * C).sum(1)
        for i in range(0, n, 60000):
            q = Q[i:i + 60000].astype(np.float32)
            j = np.argmin(CC[None] - 2 * (q @ C.T), axis=1)
            v = q - C[j]
            t = self.T[j].astype(np.float32)
            al = np.sum(v * t, 1)
            lim = np.where((j == 0) | (j == len(C) - 1), 0, np.clip(al, -0.3, 0.3))
            v = v - t * lim[:, None]
            s[i:i + 60000] = self.S[j] + lim + np.where(j == len(C) - 1, np.clip(al, 0, None), 0)
            r = np.linalg.norm(v, axis=1) + 1e-6
            x = (v @ self.a.astype(np.float32)) / r
            y = np.sum(v * self.P[j], 1) / r
            z2 = np.clip(1 - x * x - y * y, 0, 1)
            rx, rp, rd = self.R[0][j], self.R[1][j], self.R[2][j]
            ry = np.where(y > 0, rp, rd)
            rz = 0.62 * rx + 0.38 * ry
            rad = 1 / np.sqrt((x / rx) ** 2 + (y / ry) ** 2 + z2 / rz ** 2)
            dist[i:i + 60000] = r - rad
            cl[i:i + 60000] = x
            cp[i:i + 60000] = y
        return dist, s, cl, cp


# u,  lateral, palmar, dorsal   (× finger half width)
PROFILE = [
    (-0.6, 0.98, 0.95, 0.80), (0.0, 1.05, 1.02, 0.90), (0.35, 1.00, 1.10, 0.80), (0.72, 0.94, 0.96, 0.80),
    (0.90, 0.99, 0.90, 0.86), (1.02, 1.02, 0.88, 0.90), (1.16, 0.96, 0.92, 0.82), (1.45, 0.90, 0.98, 0.74),
    (1.80, 0.86, 0.86, 0.71), (2.00, 0.885, 0.79, 0.735), (2.18, 0.86, 0.83, 0.69), (2.48, 0.865, 0.92, 0.645),
    (2.75, 0.80, 0.84, 0.60), (3.00, 0.68, 0.70, 0.54),
]
THUMB_PROFILE = [
    (-0.4, 1.20, 1.10, 1.00), (0.0, 1.25, 1.25, 1.00), (0.5, 1.12, 1.18, 0.88), (0.85, 1.06, 1.0, 0.92),
    (1.02, 1.08, 0.98, 0.94), (1.30, 0.94, 0.98, 0.80), (1.70, 0.93, 0.92, 0.76), (1.98, 1.02, 0.86, 0.82),
    (2.20, 1.00, 0.90, 0.74), (2.50, 1.02, 0.98, 0.66), (2.78, 0.92, 0.88, 0.60), (3.00, 0.74, 0.72, 0.54),
]


def splayed(deg):
    s = math.radians(deg)
    return V(math.sin(s), 0, math.cos(s)), V(math.cos(s), 0, -math.sin(s))


FLEX = (20, 30, 18)
F = {}
for nm, base, spl, lens, w in [
    ('index', (-28.0, -1.0, 90.0), -6.0, (48.0, 28.5, 26.0), 10.2),
    ('middle', (-6.5, -4.0, 94.0), -0.5, (52.5, 33.0, 27.0), 10.4),
    ('ring', (14.5, -2.5, 88.5), 5.0, (48.0, 30.5, 26.5), 9.8),
    ('pinky', (33.0, 2.0, 79.0), 11.5, (37.5, 22.5, 24.0), 8.6),
]:
    d, a = splayed(spl)
    F[nm] = Finger(nm, base, d, a, lens, FLEX, w, PROFILE, 26.0)

_td = unit(V(-0.56, 0.40, 0.73))
_tp = V(0.76, 0.62, 0.05)
_tp = unit(_tp - _td * np.dot(_tp, _td))
F['thumb'] = Finger('thumb', (-20.0, 8.0, 19.0), _td, unit(np.cross(_tp, _td)), (48.0, 38.5, 32.0), (0, 12, 16),
                    11.0, THUMB_PROFILE, 6.0)
_t = F['thumb']
if np.dot(_t.pals[0], _tp) < 0:
    raise RuntimeError('thumb frame flipped')
ORDER = ['thumb', 'index', 'middle', 'ring', 'pinky']


# ------------------------------------------------------------------ palm + forearm field
PZ = np.array([-262, -225, -185, -145, -105, -70, -42, -20, -4, 12, 30, 52, 74, 92, 110], float)
PRX = np.array([47, 48.5, 47, 42.5, 36.5, 32, 29.5, 28.6, 28.8, 30.5, 35, 40.0, 42.5, 42.0, 40], float)
PRP = np.array([43, 43, 40, 34.5, 28, 23, 20.0, 18.4, 17.6, 17, 16.0, 15.0, 14.0, 13.0, 11], float)
PRD = np.array([36, 37, 35, 30, 24.5, 20.5, 18.2, 17.0, 16.4, 16.2, 15.8, 14.8, 13.6, 12.6, 11], float)
PCX = np.array([4, 4, 3, 2, 1, 0, 0, 0, 0, 0, 0.5, 1.5, 2.5, 3.0, 3.0], float)
PN = np.array([2.1, 2.1, 2.1, 2.15, 2.25, 2.35, 2.45, 2.5, 2.5, 2.5, 2.5, 2.55, 2.6, 2.6, 2.6], float)


def prof(z, tab):
    zz = np.arange(-275, 126, 1.0)
    r = np.interp(zz, PZ, tab)
    k = gauss(np.arange(-24, 25), 8.0)
    k /= k.sum()
    r = np.convolve(np.pad(r, 24, mode='edge'), k, 'valid')
    return np.interp(z, zz, r)


def slab(Q):
    x, y, z = Q[:, 0], Q[:, 1], Q[:, 2]
    rx, rp, rd, cx, n = (prof(z, t) for t in (PRX, PRP, PRD, PCX, PN))
    x = x - cx
    arch = sstep(15, 85, z)
    y = y - arch * (5.0 * (x / 40) ** 2 - 2.0)       # transverse metacarpal arch
    ry = np.where(y > 0, rp, rd)
    ax, ay = np.abs(x) / rx + 1e-5, np.abs(y) / ry + 1e-5
    f = (ax ** n + ay ** n) ** (1 / n)
    g = np.sqrt((f ** (1 - n) * ax ** (n - 1) / rx) ** 2 + (f ** (1 - n) * ay ** (n - 1) / ry) ** 2) + 1e-4
    d = np.clip((f - 1) / g, -30, 80)
    # distal edge follows the line of knuckles
    edge = np.interp(Q[:, 0], [-42, -28, -6, 15, 33, 45], [84, 91, 95, 90, 81, 74])
    return smax(d, z - edge, 16.0)


def ellipsoid(Q, c, axes, radii):
    v = Q - np.asarray(c, float)
    A = np.stack([unit(a) for a in axes])
    q = (v @ A.T) / np.asarray(radii, float)
    k0 = np.linalg.norm(q, axis=1) + 1e-6
    k1 = np.linalg.norm(q / np.asarray(radii, float), axis=1) + 1e-6
    return k0 * (k0 - 1) / k1


def capsule(Q, a, b, ra, rb):
    a, b = np.asarray(a, float), np.asarray(b, float)
    ab = b - a
    t = np.clip((Q - a) @ ab / (ab @ ab), 0, 1)
    return np.linalg.norm(Q - a - t[:, None] * ab, axis=1) - (ra + (rb - ra) * t)


def frame_along(d, up):
    d = unit(d)
    u = unit(np.asarray(up, float) - d * np.dot(up, d))
    return [np.cross(u, d), u, d]


def palm_sdf(Q):
    D = slab(Q)
    th = F['thumb']
    # thenar eminence hugging the thumb metacarpal, hypothenar on the ulnar border
    D = smin(D, ellipsoid(Q, (-21.5, 13.0, 35), frame_along((-0.42, 0.22, 0.86), (0.3, 1, 0)), (15.5, 13.5, 31)), 13)
    D = smin(D, ellipsoid(Q, (26.0, 8.5, 33), frame_along((0.06, 0.0, 1), (0.25, 1, 0)), (13.5, 12.5, 32)), 13)
    # distal palmar pads under the knuckles
    D = smin(D, capsule(Q, (-27, 8.5, 86), (-4, 6.0, 89), 7.5, 7.5), 9)
    D = smin(D, capsule(Q, (-4, 6.0, 89), (31, 9.5, 75), 7.5, 7.2), 9)
    # first web + first dorsal interosseous
    D = smin(D, capsule(Q, (-37, 17, 45), (-27, 4, 71), 6.0, 7.0), 17)
    D = smin(D, ellipsoid(Q, (-29.5, 1.5, 53), frame_along((-0.1, 0.05, 1), (0, 1, 0)), (10, 10.5, 24)), 11)
    # metacarpal heads
    for nm, r in (('index', 10.5), ('middle', 10.8), ('ring', 10.0), ('pinky', 9.0)):
        J = F[nm].J[0]
        D = smin(D, np.linalg.norm(Q - (J + V(0, -1.6, -1.5)), axis=1) - r, 8)
    # ulnar + radial styloid
    D = smin(D, ellipsoid(Q, (17.5, -8.6, -24), frame_along((0, 0, 1), (0, 1, 0)), (9.0, 8.6, 15)), 12)
    D = smin(D, ellipsoid(Q, (-22.5, 0.0, -11), frame_along((0, 0, 1), (0, 1, 0)), (8.6, 11, 14)), 10)
    # brachioradialis / flexor mass of the forearm
    D = smin(D, ellipsoid(Q, (-24, 4, -205), frame_along((0.12, 0, 1), (0, 1, 0)), (24, 28, 72)), 20)
    D = smin(D, ellipsoid(Q, (20, 14, -215), frame_along((-0.08, 0, 1), (0, 1, 0)), (28, 26, 74)), 20)
    # webbing between neighbouring fingers
    names = ['index', 'middle', 'ring', 'pinky']
    for A, B in zip(names, names[1:]):
        fa, fb = F[A], F[B]
        m0 = (fa.J[0] + fb.J[0]) / 2 + V(0, 2.5, -4)
        dm = unit(fa.dirs[0] + fb.dirs[0])
        pm = unit(fa.pals[0] + fb.pals[0])
        D = smin(D, capsule(Q, m0, m0 + dm * 17.5 + pm * 1.5, 8.0, 5.0), 7)
    return smax(D, -(Q[:, 2] + 250.0), 3.0)


BLEND = {'thumb': 11.0, 'index': 6.5, 'middle': 6.5, 'ring': 6.5, 'pinky': 6.5}


def field(Q, near=14.0):
    P = palm_sdf(Q)
    D = P.copy()
    for nm in ORDER:
        f = F[nm]
        lo, hi = f.C.min(0) - 13 - near, f.C.max(0) + 13 + near
        m = np.all((Q > lo) & (Q < hi), axis=1)
        if not m.any():
            continue
        d, *_ = f.param(Q[m])
        D[m] = np.minimum(D[m], smin(P[m], d, BLEND[nm]))
    return D


# ------------------------------------------------------------------ polygonise (surface nets)
def surface_nets(lo, hi, h):
    n = np.ceil((hi - lo) / h).astype(int) + 1
    log('grid', n, f'{np.prod(n) / 1e6:.1f}M')
    ax = [lo[i] + h * np.arange(n[i]) for i in range(3)]
    G = np.empty(n, np.float32)
    XY = np.stack(np.meshgrid(ax[0], ax[1], indexing='ij'), -1).reshape(-1, 2)
    # coarse rejection: only evaluate the expensive field near the surface
    step = 6
    for k in range(0, n[2]):
        z = ax[2][k]
        if k % step == 0:
            cx, cy = ax[0][::step], ax[1][::step]
            cc = np.stack(np.meshgrid(cx, cy, indexing='ij'), -1).reshape(-1, 2)
            coarse = field(np.column_stack([cc, np.full(len(cc), z + h * step / 2)])).reshape(len(cx), len(cy))
            up = np.repeat(np.repeat(coarse, step, 0), step, 1)[:n[0], :n[1]]
            mask = (np.abs(up) < h * step * 2.6 + 3.0).ravel()
        s = up.ravel().astype(np.float32).copy()
        q = XY[mask]
        s[mask] = field(np.column_stack([q, np.full(len(q), z)]))
        G[:, :, k] = s.reshape(n[0], n[1])
    log('field sampled')
    S = G < 0
    c = S[:-1, :-1, :-1].astype(np.uint8)
    cnt = np.zeros_like(c)
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                cnt += S[dx:n[0] - 1 + dx, dy:n[1] - 1 + dy, dz:n[2] - 1 + dz]
    act = (cnt > 0) & (cnt < 8)
    idx = np.argwhere(act)
    vid = np.full(act.shape, -1, np.int64)
    vid[act] = np.arange(len(idx))
    acc = np.zeros((len(idx), 3))
    num = np.zeros(len(idx))
    corners = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0), (0, 0, 1), (1, 0, 1), (0, 1, 1), (1, 1, 1)]
    edges = [(i, j) for i in range(8) for j in range(i + 1, 8)
             if sum(abs(np.subtract(corners[i], corners[j]))) == 1]
    val = [G[idx[:, 0] + q[0], idx[:, 1] + q[1], idx[:, 2] + q[2]] for q in corners]
    for i, j in edges:
        a, b = val[i], val[j]
        m = (a < 0) != (b < 0)
        t = np.where(m, a / np.where(a - b == 0, 1, a - b), 0)[:, None]
        p = np.array(corners[i]) * (1 - t) + np.array(corners[j]) * t
        acc += p * m[:, None]
        num += m
    verts = lo + (idx + acc / num[:, None]) * h
    quads = []
    for axis in range(3):
        u, v = (axis + 1) % 3, (axis + 2) % 3
        sl0 = [slice(1, -1)] * 3
        sl1 = [slice(1, -1)] * 3
        sl0[axis], sl1[axis] = slice(0, -1), slice(1, None)
        A, B = S[tuple(sl0)], S[tuple(sl1)]
        e = np.argwhere(A != B)
        off = np.ones(3, int)
        off[axis] = 0
        flip = A[tuple(e.T)]
        e = e + off
        du, dv = np.zeros(3, int), np.zeros(3, int)
        du[u], dv[v] = 1, 1
        q = np.stack([vid[tuple((e - du - dv).T)], vid[tuple((e - dv).T)], vid[tuple(e.T)], vid[tuple((e - du).T)]], 1)
        q[~flip] = q[~flip][:, ::-1]
        quads.append(q)
    quads = np.vstack(quads)
    return verts, quads[(quads >= 0).all(1)]


def grad(Q, e=0.35):
    g = np.stack([field(Q + e * np.eye(3)[i]) - field(Q - e * np.eye(3)[i]) for i in range(3)], 1)
    return g / (np.linalg.norm(g, axis=1, keepdims=True) + 1e-9)


verts, quads = surface_nets(V(-88, -52, -256), V(62, 92, 182), VOX)
log('verts', len(verts), 'quads', len(quads))
for _ in range(2):
    N = grad(verts)
    verts = verts - N * np.clip(field(verts), -1, 1)[:, None]
N = grad(verts)

# ------------------------------------------------------------------ detail: displacement + colour + roughness
palmar_n = N[:, 1]
dors = sstep(0.05, 0.65, -palmar_n)
palm = sstep(0.05, 0.65, palmar_n)
X, Y, Z = verts.T
disp = np.zeros(len(verts))
crease = np.zeros(len(verts))      # skin fold darkness
red = np.zeros(len(verts))         # blood under the skin
vein = np.zeros(len(verts))
nail = np.zeros(len(verts))
nail_u = np.zeros(len(verts))
nail_rim = np.zeros(len(verts))
warp = fbm(verts, 9.0, 3, 3.1)
warp2 = fbm(verts, 3.0, 2, 8.4)


def polydist(P2, pts):
    """2-D distance to a polyline and arc length fraction"""
    pts = np.asarray(pts, float)
    best = np.full(len(P2), 1e9)
    frac = np.zeros(len(P2))
    L = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    acc = np.concatenate([[0], np.cumsum(L)]) / L.sum()
    for i in range(len(pts) - 1):
        ab = pts[i + 1] - pts[i]
        t = np.clip((P2 - pts[i]) @ ab / (ab @ ab), 0, 1)
        d = np.linalg.norm(P2 - pts[i] - t[:, None] * ab, axis=1)
        m = d < best
        best[m] = d[m]
        frac[m] = acc[i] + t[m] * (acc[i + 1] - acc[i])
    return best, frac


def spline(pts, n=24):
    pts = np.asarray(pts, float)
    E = np.vstack([2 * pts[0] - pts[1], pts, 2 * pts[-1] - pts[-2]])
    out = []
    for i in range(1, len(E) - 2):
        p0, p1, p2, p3 = E[i - 1:i + 3]
        for t in np.linspace(0, 1, n, endpoint=False):
            out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    return np.array(out + [E[-2]])


XZ = np.column_stack([X + 0.5 * warp, Z + 0.7 * warp])
on_palm = np.ones(len(verts))
FP = {}
for nm in ORDER:
    d, s, cl, cp = F[nm].param(verts)
    FP[nm] = (d, s, cl, cp)
    if nm != 'thumb':
        on_palm *= 1 - sstep(3, 0.5, d) * sstep(4, 16, s)
    else:
        on_palm *= 1 - sstep(3, 0.5, d) * sstep(38, 48, s)


def fold(dist, amp, w, mask):
    """soft-walled skin crease: narrow valley with slightly swollen lips"""
    global disp, crease
    g = gauss(dist, w) * mask
    disp -= amp * g
    disp += amp * 0.30 * gauss(np.abs(dist) - 2.9 * w, 1.3 * w) * mask
    crease = np.maximum(crease, g * min(1.0, amp / 0.7))


# palm lines (life, head, heart) + wrist creases
for pts, amp, w in [
    ([(-34, 72), (-22, 64), (-11, 50), (-6, 32), (-8, 14)], 0.75, 0.62),
    ([(-35, 73), (-20, 66), (0, 60), (17, 50), (27, 42)], 0.62, 0.55),
    ([(-16, 84), (-8, 77), (8, 70), (24, 66), (38, 66)], 0.68, 0.58),
    ([(-23, 0.5), (-8, 2.5), (8, 2.5), (22, 0)], 0.60, 0.60),
    ([(-23, -7), (-8, -5), (8, -5), (23, -8)], 0.42, 0.55),
]:
    d, fr = polydist(XZ, spline(pts))
    fold(d, amp, w, palm * on_palm * sstep(0, 0.12, fr) * sstep(1.0, 0.85, fr) * (0.8 + 0.3 * warp2))
# fine secondary palm creasing
fold(np.abs(fbm(verts * V(1, 1, 0.45), 9.0, 2, 21.0)) * 9, 0.13, 0.55, palm * on_palm * sstep(-14, 8, Z))

# extensor tendons fanning over the back of the hand, flexor tendons at the inner wrist
for nm, x0, amp in (('index', -8, 1.05), ('middle', -3, 1.25), ('ring', 2, 1.0), ('pinky', 8, 0.75)):
    J = F[nm].J[0]
    d, fr = polydist(np.column_stack([X, Z]), spline([(x0, 2), ((x0 + J[0]) / 2 + 0.3 * J[0] * 0.1, 48), (J[0], J[2] - 6)]))
    disp += amp * gauss(d, 2.1) * dors * on_palm * sstep(0, 0.25, fr) * sstep(1.02, 0.82, fr)
    disp -= 0.45 * amp * gauss(d - 6.0, 3.0) * dors * on_palm * sstep(0.2, 0.5, fr)
for x0, x1, amp, w in ((-3, -5, 1.5, 1.9), (-11, -15, 1.3, 2.2), (15, 20, 0.7, 2.2)):
    d, fr = polydist(np.column_stack([X, Z]), [(x0, -4), (x1, -120)])
    disp += amp * gauss(d, w) * palm * sstep(0, 0.10, fr) * sstep(1.0, 0.35, fr)
    disp -= 0.35 * amp * gauss(d - 5, 2.4) * palm * sstep(0, 0.2, fr) * sstep(1.0, 0.4, fr)
# forearm musculature striation
disp += 0.8 * np.sin((X * 0.16 + Z * 0.012) * 2.2 + 0.8) * sstep(-60, -150, Z) * 0.6

# veins
for pts, amp in [
    ([(24, 70), (18, 54), (19, 38), (12, 20), (15, 2), (10, -26), (15, -62), (7, -110), (9, -160), (2, -230)], 0.55),
    ([(4, 74), (8, 58), (13, 44), (19, 38)], 0.45), ([(-17, 76), (-13, 58), (-15, 40), (-10, 26), (-15, 6)], 0.42),
    ([(-24, 44), (-20, 26), (-15, 6), (-20, -24), (-15, -70), (-19, -120), (-11, -170), (-10, -240)], 0.52),
    ([(15, -62), (6, -84), (-6, -98), (-17, -128)], 0.34),
]:
    d, fr = polydist(XZ + 1.4 * np.column_stack([warp, warp2 * 0.4]), spline(pts))
    m = dors * on_palm * sstep(0, 0.08, fr) * sstep(1, 0.94, fr)
    m = m * (0.55 + 0.6 * np.clip(0.5 + fbm(verts, 26, 2, 17.0), 0, 1))
    disp += amp * gauss(d, 1.9) * m
    vein = np.maximum(vein, gauss(d, 2.6) * m * amp * 1.3)
for pts, amp in [([(-6, -20), (-9, -60), (-2, -110), (4, -200)], 0.35), ([(9, -14), (12, -60), (4, -120)], 0.30)]:
    d, fr = polydist(XZ, spline(pts))
    m = palm * sstep(0, 0.1, fr) * sstep(1, 0.7, fr)
    disp += amp * gauss(d, 1.5) * m
    vein = np.maximum(vein, gauss(d, 2.2) * m * 0.9)

rig_pad = {}
for nm in ORDER:
    f = F[nm]
    d, s, cl, cp = FP[nm]
    near = sstep(3.2, 0.8, d)
    s1, s2, s3 = f.sJ[1], f.sJ[2], f.sJ[3]
    thumb = nm == 'thumb'
    W = f.R[0].max()
    psd = sstep(-0.25, 0.35, cp)      # palmar half incl. sides
    dsd = sstep(0.10, 0.60, -cp)
    # creases die out before they reach the back of the hand or the webs
    fsd = sstep(-0.05, 0.75, cp) * sstep(-0.35, 0.25, N @ f.p0)
    wob = 0.55 * warp + 0.25 * warp2
    # --- flexion creases on the palmar side (curve slightly around the finger)
    bow = 1.2 * cl ** 2
    if thumb:
        for c, amp, w in ((s1 - 1, .50, .60), (s1 + 4, .30, .5), (s2 - 0.8, .66, .58), (s2 + 2.0, .30, .45)):
            fold(s - c + bow + wob, amp, w, fsd * near)
    else:
        for c, amp, w in ((0.42 * s1, .70, .62), (s1 - 1.7, .62, .55), (s1 + 1.3, .55, .5), (s2 - 0.2, .66, .55)):
            fold(s - c + bow + wob, amp, w, fsd * near)
        fold(s - (s2 - 2.4) + bow + wob, .22, .4, fsd * near)
        fold(s - (0.42 * s1 + 3.4) + bow + wob, .25, .45, fsd * near)
    # --- dorsal knuckle skin: concentric elliptical folds, irregular
    for js, half, n, amp in ((s1 if not thumb else s2, 6.8, 7, 0.27), (s2 if not thumb else s1, 4.0, 4, 0.17)):
        if thumb and js == s1:
            amp *= 0.8
        ds = s - js + 0.6
        fan = 1 + 0.55 * cl ** 2
        ph = ds * fan + 0.9 * warp + 0.55 * warp2
        env = gauss(ds, half * 0.62) * dsd * near
        wave = np.abs(np.sin(ph * math.pi / (2 * half / n)))
        disp -= amp * (1 - wave) ** 2.2 * env
        crease = np.maximum(crease, 0.42 * (1 - wave) ** 3 * env)
        red = np.maximum(red, 0.55 * env)
        disp += (0.55 if js == (s1 if not thumb else s2) else 0.25) * gauss(ds, half * 0.55) * gauss(cl, .5) * dsd * near
    # MCP knuckles
    if not thumb:
        kd = np.linalg.norm((verts - (f.J[0] + V(0, -11, 0))) * V(1, .6, .8), axis=1)
        disp += 1.5 * gauss(kd, 6.0) * dors
        red = np.maximum(red, 0.45 * gauss(kd, 8.0) * dors)
        ring = np.abs(np.sin((Z - f.J[0][2] + 1.3 * warp + warp2) * 1.5))
        disp -= 0.13 * (1 - ring) ** 2 * gauss(kd, 6.5) * dors
    # finger pulp: flushed tips, softly mottled pads
    red = np.maximum(red, near * sstep(s2 + 3, s3 - 3, s) * (0.95 * psd + 0.45 * (1 - psd)))
    red = np.maximum(red, 0.42 * near * psd * (gauss(s - 0.72 * s1, 7) + gauss(s - (s1 + s2) / 2, 6)))
    # --- embedded nail
    q = verts - f.J[2]
    xl, zl, yl = q @ f.a, q @ f.dirs[2], q @ f.pals[2]
    L3 = f.L[2]
    root, tip = 0.415 * L3, L3 * 0.962
    hw = W * (0.530 if not thumb else 0.60)
    hwz = hw * (0.90 + 0.10 * sstep(root, root + 6, zl))
    # signed distance to a rounded nail outline (cuticle side is a deep arc, free edge a shallow one)
    cut = root + 3.4 * (np.abs(xl) / hw) ** 2.4
    free = tip - 1.9 * (np.abs(xl) / hw) ** 2.2
    sd = smax(smax(np.abs(xl) - hwz, cut - zl, 1.6), zl - free, 0.5)
    back = sstep(-0.5, -2.0, yl) * sstep(5, 2, d) * sstep(root - 6, root - 4, zl)
    m = sstep(0.12, -0.12, sd) * back
    jr = int(np.argmin(np.abs(f.S - (s2 + root))))
    y0 = -(f.R[2][jr]) + 0.10
    zz = np.clip((zl - root) / (tip - root), 0, 1.1)
    ytar = y0 + 2.15 * zz ** 1.7 + xl ** 2 / (2 * W * 0.86)
    ytar -= 0.05 * np.sin(xl * 5.2 + 2 * warp) * 0.5
    lift = np.clip(yl - ytar, -1.6, 2.4)
    disp = disp * (1 - m) + m * lift * np.clip(-(N @ f.pals[2]), 0.35, 1)
    # folds of skin around the plate: groove then a rounded wall
    side = sstep(tip - 1.2, tip - 4.5, zl) * back
    disp -= 0.42 * gauss(sd - 0.22, 0.34) * side
    disp += 0.42 * gauss(sd - 1.5, 0.85) * side
    crease = np.maximum(crease, 0.75 * gauss(sd - 0.15, 0.32) * side)
    nail = np.maximum(nail, m)
    nail_u = np.where(m > 0.02, (zl - root) / (tip - root), nail_u)
    nail_rim = np.where(m > 0.02, np.maximum(0, zl - free + 1.35), nail_rim)
    # contact pad used by the IK
    pz = 0.52 * L3
    c0 = f.J[2] + f.dirs[2] * pz
    jp = int(np.argmin(np.abs(f.S - (s2 + pz))))
    rig_pad[nm] = c0 + f.pals[2] * f.R[1][jp]

# skin micro relief: fine cross-hatched glyphics + follicle dimples
skin = 1 - nail
gl = np.abs(fbm(verts, 1.9, 2, 40.0)) + 0.7 * np.abs(fbm(verts, 1.2, 1, 55.0))
disp += 0.075 * (gl - 0.35) * skin * (1 - 0.4 * palm)
disp += 0.20 * fbm(verts, 13, 2, 70.0) * skin
verts = verts + N * disp[:, None]
log('displaced')

# linear-light albedo
base = np.tile(V(0.560, 0.318, 0.205), (len(verts), 1))
inner = np.maximum(palm, 0)
base = base * (1 - inner[:, None] * 0.75) + V(0.655, 0.375, 0.262) * inner[:, None] * 0.75
r = np.clip(red + 0.30 * palm * on_palm * sstep(0, 12, Z) * (0.6 + 0.8 * fbm(verts, 16, 2, 5.0)), 0, 1)[:, None]
base = base * (1 - r * 0.62) + V(0.640, 0.245, 0.180) * r * 0.62
base *= (1 + 0.10 * fbm(verts, 22, 3, 91.0) + 0.055 * fbm(verts, 4.0, 3, 11.0))[:, None]
mott = fbm(verts, 7.5, 3, 33.0)[:, None]
base *= 1 + mott * V(0.02, -0.055, -0.06)
base = base * (1 - 0.30 * vein[:, None]) + V(0.33, 0.27, 0.235) * 0.30 * vein[:, None]
c = np.clip(crease, 0, 1)[:, None]
base *= 1 - c * V(0.30, 0.50, 0.55)
frk = sstep(0.62, 0.80, vnoise(verts, 3.4, 77.0)) * dors * (Z < 60)
base *= 1 - 0.13 * frk[:, None] * V(0.7, 1, 1.1)
# nail plate: pink bed, pale lunula, ivory free edge
nb = np.tile(V(0.655, 0.345, 0.275), (len(verts), 1))
lun = sstep(0.24, 0.13, nail_u)[:, None]
nb = nb * (1 - 0.55 * lun) + V(0.74, 0.56, 0.48) * 0.55 * lun
onyx = sstep(-0.55, -0.1, nail_rim - 0.7) * sstep(0.35, 0.15, nail_rim - 0.7)
nb *= 1 - 0.10 * onyx[:, None]
fe = sstep(0.45, 0.75, nail_rim)[:, None]
nb = nb * (1 - fe) + V(0.74, 0.66, 0.56) * fe
nm_ = nail[:, None]
col = base * (1 - nm_) + nb * nm_
rough = 0.47 + 0.05 * dors + 0.06 * np.clip(crease, 0, 1) - 0.05 * np.clip(red, 0, 1) + 0.05 * fbm(verts, 5, 2, 61.0)
rough = rough * (1 - nail) + 0.25 * nail


# ------------------------------------------------------------------ to Blender
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene


def make_mesh(name, v, q):
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(v))
    me.vertices.foreach_set('co', (v * 0.001).astype(np.float32).ravel())
    k = q.shape[1]
    me.loops.add(len(q) * k)
    me.loops.foreach_set('vertex_index', q.astype(np.int32).ravel())
    me.polygons.add(len(q))
    me.polygons.foreach_set('loop_start', np.arange(0, len(q) * k, k, dtype=np.int32))
    me.update(calc_edges=True)
    me.validate()
    me.shade_smooth()
    o = bpy.data.objects.new(name, me)
    sc.collection.objects.link(o)
    return o


def activate(o, others=()):
    bpy.ops.object.select_all(action='DESELECT')
    for x in (*others, o):
        x.select_set(True)
    bpy.context.view_layer.objects.active = o


hi = make_mesh('hand_hi', verts, quads)
# keep the biggest shell only
activate(hi)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.normals_make_consistent(inside=False)
bpy.ops.object.mode_set(mode='OBJECT')


def add_attr(o, name, rgb):
    at = o.data.color_attributes.new(name=name, type='FLOAT_COLOR', domain='POINT')
    buf = np.ones((len(o.data.vertices), 4), np.float32)
    buf[:, :3] = rgb
    at.data.foreach_set('color', buf.ravel())


add_attr(hi, 'Alb', np.clip(col, 0, 1))
add_attr(hi, 'Rgh', np.repeat(np.clip(rough, 0.05, 1)[:, None], 3, 1))

lo = hi.copy()
lo.data = hi.data.copy()
lo.name = 'hand'
sc.collection.objects.link(lo)
activate(lo)
dm = lo.modifiers.new('dec', 'DECIMATE')
dm.ratio = TRIS / (len(quads) * 2)
bpy.ops.object.modifier_apply(modifier='dec')
for a in list(lo.data.color_attributes):
    lo.data.color_attributes.remove(a)
lo.data.shade_smooth()
log('lo tris', sum(len(p.vertices) - 2 for p in lo.data.polygons), 'verts', len(lo.data.vertices))

lv = np.empty(len(lo.data.vertices) * 3, np.float32)
lo.data.vertices.foreach_get('co', lv)
lv = lv.reshape(-1, 3) * 1000
# unwrap a temporarily shrunken forearm so the hand and fingers receive most of the texels
fz = np.arange(-260, 200, 1.0)
ff = 0.45 + 0.55 * sstep(-70, -10, fz)
iz = np.cumsum(ff)
iz -= np.interp(0, fz, iz)
kf = np.interp(lv[:, 2], fz, ff)
sq = np.column_stack([lv[:, 0] * kf, lv[:, 1] * kf, np.interp(lv[:, 2], fz, iz)])
lo.data.vertices.foreach_set('co', (sq * 0.001).astype(np.float32).ravel())
activate(lo)
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.quads_convert_to_tris()
bpy.ops.uv.smart_project(angle_limit=math.radians(72), island_margin=0.0025, area_weight=0.6)
bpy.ops.object.mode_set(mode='OBJECT')
lo.data.vertices.foreach_set('co', (lv * 0.001).astype(np.float32).ravel())
lo.data.update()

# ------------------------------------------------------------------ bake
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = 4
sc.render.bake.use_selected_to_active = True
sc.render.bake.cage_extrusion = 0.0018
sc.render.bake.max_ray_distance = 0.0060
sc.render.bake.margin = 12


def emit_mat(attr):
    m = bpy.data.materials.new('m_' + attr)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    o = nt.nodes.new('ShaderNodeOutputMaterial')
    e = nt.nodes.new('ShaderNodeEmission')
    a = nt.nodes.new('ShaderNodeVertexColor')
    a.layer_name = attr
    nt.links.new(a.outputs[0], e.inputs[0])
    nt.links.new(e.outputs[0], o.inputs[0])
    return m


def pore_mat():
    """Glyphic skin relief finer than the sculpt voxels: polygonal furrows + follicles, none on the nails."""
    m = bpy.data.materials.new('m_pores')
    m.use_nodes = True
    t = m.node_tree
    N_, Lk = t.nodes.new, t.links.new

    def math_(op, a, b=None, clamp=False):
        n = N_('ShaderNodeMath')
        n.operation, n.use_clamp = op, clamp
        for i, x in enumerate((a, b)):
            if x is None:
                continue
            if isinstance(x, (int, float)):
                n.inputs[i].default_value = x
            else:
                Lk(x, n.inputs[i])
        return n.outputs[0]

    co = N_('ShaderNodeTexCoord').outputs['Object']
    warp_ = N_('ShaderNodeTexNoise')
    warp_.inputs['Scale'].default_value = 420
    Lk(co, warp_.inputs['Vector'])
    jit = N_('ShaderNodeVectorMath')
    jit.operation = 'MULTIPLY_ADD'
    Lk(warp_.outputs['Color'], jit.inputs[0])
    jit.inputs[1].default_value = (0.0012,) * 3
    Lk(co, jit.inputs[2])

    def vor(scale, feature):
        v = N_('ShaderNodeTexVoronoi')
        v.feature = feature
        v.inputs['Scale'].default_value = scale
        Lk(jit.outputs[0], v.inputs['Vector'])
        return v.outputs['Distance']

    furrow = math_('MULTIPLY', vor(760, 'DISTANCE_TO_EDGE'), 4.5, True)      # ~1.3 mm plates
    fine = math_('MULTIPLY', vor(1500, 'DISTANCE_TO_EDGE'), 4.0, True)
    pore = math_('MULTIPLY', vor(620, 'F1'), 4.2, True)                      # follicle dimples
    h = math_('ADD', math_('ADD', furrow, math_('MULTIPLY', fine, 0.45)), math_('MULTIPLY', pore, 0.7))
    att = N_('ShaderNodeVertexColor')
    att.layer_name = 'Rgh'
    s_ = N_('ShaderNodeSeparateColor')
    Lk(att.outputs[0], s_.inputs[0])
    mask = math_('MULTIPLY', math_('SUBTRACT', s_.outputs['Red'], 0.33), 12.0, True)
    b = N_('ShaderNodeBump')
    b.inputs['Distance'].default_value = 0.00007
    Lk(mask, b.inputs['Strength'])
    Lk(h, b.inputs['Height'])
    Lk(b.outputs[0], t.nodes['Principled BSDF'].inputs['Normal'])
    return m


mat = bpy.data.materials.new('skin')
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes['Principled BSDF']
lo.data.materials.clear()
lo.data.materials.append(mat)


def bake(name, kind, attr=None, noncolor=False):
    img = bpy.data.images.new(name, TEX, TEX, alpha=False, float_buffer=False)
    if noncolor:
        img.colorspace_settings.name = 'Non-Color'
    t = nt.nodes.new('ShaderNodeTexImage')
    t.image = img
    nt.nodes.active = t
    hi.data.materials.clear()
    if attr:
        hi.data.materials.append(emit_mat(attr))
    else:
        hi.data.materials.append(pore_mat())
    activate(lo, (hi,))
    bpy.ops.object.bake(type=kind)
    if not DRAFT:
        img.scale(2048, 2048)           # 2x supersampled bake
    img.pack()
    log('baked', name)
    return t


t_alb = bake('hand_albedo', 'EMIT', 'Alb')
t_rgh = bake('hand_rough', 'EMIT', 'Rgh', True)
t_nrm = bake('hand_normal', 'NORMAL', None, True)
nt.links.new(t_alb.outputs[0], bsdf.inputs['Base Color'])
sep = nt.nodes.new('ShaderNodeSeparateColor')
nt.links.new(t_rgh.outputs[0], sep.inputs[0])
nt.links.new(sep.outputs['Green'], bsdf.inputs['Roughness'])
nmn = nt.nodes.new('ShaderNodeNormalMap')
nt.links.new(t_nrm.outputs[0], nmn.inputs['Color'])
nt.links.new(nmn.outputs[0], bsdf.inputs['Normal'])
bpy.data.objects.remove(hi, do_unlink=True)

# ------------------------------------------------------------------ armature
ad = bpy.data.armatures.new('rig')
arm = bpy.data.objects.new('rig', ad)
sc.collection.objects.link(arm)
activate(arm)
bpy.ops.object.mode_set(mode='EDIT')


def bone(name, a, b, parent=None):
    e = ad.edit_bones.new(name)
    e.head, e.tail = tuple(np.asarray(a) * 0.001), tuple(np.asarray(b) * 0.001)
    e.roll = 0
    if parent:
        e.parent = ad.edit_bones[parent]
    return e


bone('forearm', (0, 0, -250), (0, 0, -165))
bone('twist1', (0, 0, -165), (0, 0, -85), 'forearm')
bone('twist2', (0, 0, -85), (0, 0, 0), 'twist1')
bone('hand', (0, 0, 0), (0, 0, 60), 'twist2')
for nm in ORDER:
    f = F[nm]
    par = 'hand'
    for i in range(3):
        bone(f'{nm}_{i + 1}', f.J[i], f.J[i + 1], par)
        par = f'{nm}_{i + 1}'
bpy.ops.object.mode_set(mode='OBJECT')

# ------------------------------------------------------------------ analytic skin weights
nv = len(lv)
bones = ['forearm', 'twist1', 'twist2', 'hand'] + [f'{n}_{i}' for n in ORDER for i in (1, 2, 3)]
W = np.zeros((nv, len(bones)))
z = lv[:, 2]
wh = sstep(-17, 13, z)
c0, c1, c2 = -215.0, -130.0, -32.0
W[:, 0] = np.clip((c1 - z) / (c1 - c0), 0, 1)
W[:, 2] = np.clip((z - c1) / (c2 - c1), 0, 1)
W[:, 1] = 1 - W[:, 0] - W[:, 2]
W[:, :3] *= (1 - wh)[:, None]
W[:, 3] = wh
fi = np.zeros((nv, 5))
seg = {}
for k, nm in enumerate(ORDER):
    f = F[nm]
    d, s, cl, cp = f.param(lv)
    s1, s2 = f.sJ[1], f.sJ[2]
    if nm == 'thumb':
        own = sstep(17, 1.0, d) * sstep(-2, 27, s)
        a, b = sstep(s1 - 9, s1 + 9, s), sstep(s2 - 7, s2 + 7, s)
    else:
        own = sstep(9, 0.8, d) * sstep(-9, 14, s)
        a, b = sstep(s1 - 6.5, s1 + 6.5, s), sstep(s2 - 5.2, s2 + 5.2, s)
    fi[:, k] = own * np.exp(-np.clip(d, 0, None) / 2.0)
    fi[:, k] = np.where(own > 0, np.maximum(fi[:, k], 1e-9), 0)
    seg[k] = (own, a, b)
tot = fi.sum(1) + 1e-12
share = fi / tot[:, None]
own_all = np.max(np.stack([seg[k][0] for k in range(5)], 1), 1)
W[:, :4] *= (1 - own_all)[:, None]
for k in range(5):
    own, a, b = seg[k]
    w = own_all * share[:, k]
    W[:, 4 + k * 3] = w * (1 - a)
    W[:, 5 + k * 3] = w * a * (1 - b)
    W[:, 6 + k * 3] = w * a * b
# light Laplacian smoothing across the surface
ne = len(lo.data.edges)
ed = np.empty(ne * 2, np.int32)
lo.data.edges.foreach_get('vertices', ed)
ed = ed.reshape(-1, 2)
deg = np.bincount(ed.ravel(), minlength=nv)[:, None]
for _ in range(5):
    A = np.zeros_like(W)
    np.add.at(A, ed[:, 0], W[ed[:, 1]])
    np.add.at(A, ed[:, 1], W[ed[:, 0]])
    W = 0.5 * W + 0.5 * A / np.maximum(deg, 1)
top = np.sort(W, 1)[:, -4][:, None]
W = np.where(W >= np.maximum(top, 0.004), W, 0)
W /= W.sum(1, keepdims=True)
for j, b in enumerate(bones):
    g = lo.vertex_groups.new(name=b)
    for i in np.nonzero(W[:, j])[0]:
        g.add([int(i)], float(W[i, j]), 'REPLACE')
lo.parent = arm
md = lo.modifiers.new('arm', 'ARMATURE')
md.object = arm
log('skinned')


def t3(p, s=0.001):
    return [round(float(p[0]) * s, 6), round(float(p[2]) * s, 6), round(float(-p[1]) * s, 6)]


rig = {'fingers': {}}
for nm in ORDER:
    f = F[nm]
    rig['fingers'][nm] = {
        'joints': [t3(j) for j in f.J],
        'axis': t3(f.a, 1.0),
        'pad': t3(rig_pad[nm]),
        'padNormal': t3(f.pals[2], 1.0),
        'restFlexDeg': list(FLEX) if nm != 'thumb' else [0, 12, 16],
    }
with open(OUT_RIG, 'w') as fh:
    json.dump(rig, fh, indent=1)

activate(lo, (arm,))
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB, export_format='GLB', use_selection=True, export_yup=True, export_skins=True,
    export_tangents=True, export_animations=False, export_image_format='JPEG', export_image_quality=88,
    export_apply=False,
)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'preview', 'hand_rig.blend'))
log('HAND_OK', os.path.getsize(OUT_GLB) // 1024, 'KB')
