import bpy
import math
import random
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def hermite(keys, t):
    k = np.asarray(keys, float)
    x, y = k[:, 0], k[:, 1:]
    m = np.gradient(y, x, axis=0)
    i = np.clip(np.searchsorted(x, t, side='right') - 1, 0, len(x) - 2)
    h = (x[i + 1] - x[i])[:, None]
    u = (t - x[i])[:, None] / h
    return (
        (2 * u**3 - 3 * u**2 + 1) * y[i]
        + (u**3 - 2 * u**2 + u) * h * m[i]
        + (3 * u**2 - 2 * u**3) * y[i + 1]
        + (u**3 - u**2) * h * m[i + 1]
    )


def path(J, ts, b=0.18):
    J = np.asarray(J, float)
    n = len(J) - 1

    def lin(s):
        k = min(max(math.floor(s), 0), n - 1)
        return J[k] + (J[k + 1] - J[k]) * (s - k)

    out = []
    for s in ts:
        k = round(s)
        if 0 < k < n and abs(s - k) < b:
            u = (s - k + b) / (2 * b)
            out.append((1 - u) ** 2 * lin(k - b) + 2 * u * (1 - u) * J[k] + u * u * lin(k + b))
        else:
            out.append(lin(s))
    return np.array(out)


def loft(
    name,
    joints,
    keys,
    front,
    mat,
    rings=28,
    seg=20,
    bumps=(),
    disp=None,
    arc=None,
    exact=False,
    origin=None,
):
    """Cross-section super-ellipse lofting with anatomical bumps and surface displacement.
    keys = (t, front_back_radius, left_right_radius, superellipse_exp, forward_offset)
    bumps = (t0, angle_deg, height_m, sigma_t, sigma_deg)
    origin = optional local object origin (useful for IK articulated arm segments!)
    """
    ts = (
        np.array([k[0] for k in keys], float)
        if exact
        else np.linspace(keys[0][0], keys[-1][0], rings)
    )
    P = np.asarray(keys, float)[:, 1:] if exact else hermite(keys, ts)
    C = path(joints, ts)
    T = np.gradient(C, axis=0)
    wrap = arc is None
    th = (
        np.arange(seg) * 2 * math.pi / seg
        if wrap
        else np.radians(np.linspace(arc[0], arc[1], seg + 1))
    )
    f = np.asarray(front, float)
    if f.ndim == 1:
        f = np.stack([f, f])

    org = np.asarray(origin, float) if origin is not None else np.zeros(3)
    V = []
    N = len(ts)
    M = len(th)
    for i, t in enumerate(ts):
        w = i / max(1, N - 1)
        d_norm = np.linalg.norm(T[i])
        d = T[i] / max(1e-9, d_norm)
        A = f[0] * (1 - w) + f[1] * w
        A = A - d * A.dot(d)
        a_norm = np.linalg.norm(A)
        if a_norm < 1e-6:
            fallback = np.array([1.0, 0.0, 0.0]) if abs(d[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
            A = np.cross(d, fallback)
            A /= np.linalg.norm(A)
        else:
            A /= a_norm
        B = np.cross(d, A)
        ra, rb, e, off = P[i]
        c, s = np.cos(th), np.sin(th)
        r = np.zeros(M)
        for t0, a0, h, st, sa in bumps:
            da = (np.degrees(th) - a0 + 180) % 360 - 180
            r += h * np.exp(-((t - t0) / st) ** 2 - (da / sa) ** 2)
        if disp:
            r += disp(t, th)
        x = np.sign(c) * np.abs(c) ** (2.0 / e) * ra + c * r + off
        y = np.sign(s) * np.abs(s) ** (2.0 / e) * rb + s * r
        for j in range(M):
            pt = C[i] + A * x[j] + B * y[j] - org
            V.append(tuple(pt))

    F = []
    UV = []
    for i in range(N - 1):
        for j in range(M if wrap else M - 1):
            k = (j + 1) % M
            F.append((i * M + j, i * M + k, (i + 1) * M + k, (i + 1) * M + j))
            u0, u1, v0, v1 = j / seg, (j + 1) / seg, ts[i], ts[i + 1]
            UV += [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]

    if wrap:
        for i, rev in ((0, True), (N - 1, False)):
            c_idx = len(V)
            V.append(tuple(np.mean(V[i * M : (i + 1) * M], axis=0)))
            for j in range(M):
                a, b = i * M + j, i * M + (j + 1) % M
                F.append((c_idx, b, a) if rev else (c_idx, a, b))
                UV += [(0.5, ts[i])] * 3

    me = bpy.data.meshes.new(name)
    me.from_pydata(V, [], F)
    me.update()
    uv = me.uv_layers.new(name='UVMap')
    for l, q in zip(uv.data, UV):
        l.uv = q
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    ob.location = tuple(org)
    bpy.context.collection.objects.link(ob)
    return ob


def tube_curve(name, pts, radius, mat, cyclic=False, bevel_res=2):
    c = bpy.data.curves.new(name, 'CURVE')
    c.dimensions = '3D'
    c.bevel_depth = radius
    c.bevel_resolution = bevel_res
    s = c.splines.new('POLY')
    s.points.add(len(pts) - 1)
    for q, p in zip(s.points, pts):
        q.co = (p[0], p[1], p[2], 1.0)
    s.use_cyclic_u = cyclic
    ob = bpy.data.objects.new(name, c)
    bpy.context.collection.objects.link(ob)
    c.materials.append(mat)
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.convert(target='MESH')
    out = bpy.context.object
    for p in out.data.polygons:
        p.use_smooth = True
    return out


def material(name, rgb, rough, metal=0.0, coat=0.0, double=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (*rgb, 1.0)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if 'Coat Weight' in b.inputs:
        b.inputs['Coat Weight'].default_value = coat
        b.inputs['Coat Roughness'].default_value = 0.08
    m.use_backface_culling = not double
    return m


def ribs(t0, t1, n, off, step, half):
    def ss(x):
        xc = np.clip(x, 0.0, 1.0)
        return xc * xc * (3.0 - 2.0 * xc)

    def f(t, th):
        v = (t - t0) / max(1e-6, t1 - t0)
        e = ss(min(v, 1.0 - v) / 0.06) * ss((math.radians(half) - np.abs(th)) / 0.25)
        return e * (off + step * np.abs(np.sin(math.pi * n * v)) ** 0.5) - 0.004 * (1.0 - e)

    return f


def make_contact_shadow(name, center, radius, occluders, rings=10, segs=36, dist=0.60, floor=0.22):
    V = []
    F = []
    cx, cy, cz = center
    V.append((cx, cy, cz))
    for ri in range(1, rings + 1):
        r = radius * (ri / rings)
        for j in range(segs):
            a = 2.0 * math.pi * j / segs
            V.append((cx + r * math.cos(a), cy + r * math.sin(a), cz))
    for j in range(segs):
        F.append((0, 1 + j, 1 + (j + 1) % segs))
    for ri in range(1, rings):
        b0 = 1 + (ri - 1) * segs
        b1 = 1 + ri * segs
        for j in range(segs):
            k = (j + 1) % segs
            F.append((b0 + j, b1 + j, b1 + k, b0 + k))

    me = bpy.data.meshes.new(name)
    me.from_pydata(V, [], F)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)

    # Bake ground AO raycast upward onto the disc (white at outer 2 rings for seamless falloff)
    oV = []
    oF = []
    for o in occluders:
        b = len(oV)
        oV += [o.matrix_world @ v.co for v in o.data.vertices]
        oF += [tuple(b + i for i in p.vertices) for p in o.data.polygons]
    bvh = BVHTree.FromPolygons(oV, oF)
    rnd = random.Random(19)
    rays = 28
    dirs = []
    for _ in range(rays):
        d = Vector((rnd.gauss(0, 0.75), rnd.gauss(0, 0.75), abs(rnd.gauss(0.6, 0.5)) + 0.15)).normalized()
        dirs.append(d)

    ca = me.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='POINT')
    me.color_attributes.active_color = ca
    for idx, v in enumerate(me.vertices):
        rr = math.hypot(v.co.x - cx, v.co.y - cy) / max(1e-5, radius)
        if rr >= 0.82:
            a = 1.0
        else:
            p = Vector((v.co.x, v.co.y, cz + 0.008))
            hit = 0.0
            for d in dirs:
                h = bvh.ray_cast(p, d, dist)
                if h[0] is not None:
                    hit += 1.0 - h[3] / dist
            raw = max(floor, 1.0 - (hit / rays) * 1.45)
            fade = max(0.0, min(1.0, (rr - 0.55) / 0.27))
            a = raw * (1.0 - fade) + 1.0 * fade
        ca.data[idx].color = (a, a, a, 1.0)
    return ob


def bake_ao(obs, occluders, rays=28, dist=0.45, floor=0.30):
    V = []
    F = []
    for o in occluders:
        b = len(V)
        V += [o.matrix_world @ v.co for v in o.data.vertices]
        F += [tuple(b + i for i in p.vertices) for p in o.data.polygons]
    b = len(V)
    V += [Vector(p) for p in ((-4, -4, 0), (4, -4, 0), (4, 4, 0), (-4, 4, 0))]
    F.append((b, b + 1, b + 2, b + 3))
    bvh = BVHTree.FromPolygons(V, F)
    rnd = random.Random(7)
    dirs = [Vector([rnd.gauss(0, 1) for _ in range(3)]).normalized() for _ in range(rays)]

    for o in obs:
        me = o.data
        ca = me.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='POINT')
        me.color_attributes.active_color = ca
        mw = o.matrix_world
        rot = mw.to_3x3()
        for v in me.vertices:
            n = (rot @ v.normal).normalized()
            p = mw @ v.co + n * 0.004
            hit = 0.0
            for d in dirs:
                q = n + d * 0.96
                h = bvh.ray_cast(p, q.normalized(), dist)
                if h[0] is not None:
                    hit += 1.0 - h[3] / dist
            a = max(floor, 1.0 - (hit / rays) * 1.22)
            ca.data[v.index].color = (a, a, a, 1.0)


def export_glb(filepath):
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format='GLB',
        export_yup=True,
        export_apply=True,
        export_vertex_color='ACTIVE',
    )
