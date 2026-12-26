# blender -b --factory-startup -P scripts/make_ball.py            -> public/assets/ball.glb
# blender -b --factory-startup -P scripts/make_ball.py -- preview -> also scripts/preview/ball.png
#
# Unit-radius baseball with REAL seam geometry (no baked equirect map):
#   leather : adaptively decimated sphere. Two panels roll up into a welt and dive into the seam gap,
#             every stitch hole is puckered. Exact analytic normals, cavity stored in COLOR_0.
#   thread  : 108 double stitches = 216 tapered, arched tubes. UV (u along, v around) drives the
#             twisted-ply bump in the web shader.
# Three.js axes: (x, y, z)_three = (x, z, -y)_blender
import math
import os
import sys

import bpy
import numpy as np

PREVIEW = 'preview' in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(os.path.join(HERE, '..', 'public', 'assets', 'ball.glb'))
MM = 1 / 36.6                      # one millimetre in ball radii
A, B = 0.67, 0.33


def seam(t):
    return np.stack([A * np.cos(t) + B * np.cos(3 * t), A * np.sin(t) - B * np.sin(3 * t),
                     2 * math.sqrt(A * B) * np.sin(2 * t)], -1)


def nrm(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


# arc-length table of the seam
M = 21600
tt = np.linspace(0, 2 * np.pi, M + 1)
P = nrm(seam(tt))
S = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
LEN = S[-1]
NST = 108
PITCH = LEN / NST


def at(s):
    s = np.mod(s, LEN)
    t = np.interp(s, S, tt)
    p = nrm(seam(t))
    q = nrm(seam(t + 1e-3)) - nrm(seam(t - 1e-3))
    tan = nrm(q)
    return p, tan, np.cross(p, tan)     # point, along, across


HOLE_D, HOLE_S = 4.1 * MM, 0.34 * PITCH
FS = np.linspace(0, LEN, 1728, endpoint=False)
FP, FT, FN = at(FS)


def seam_coords(D):
    """signed across-distance d and arc length s of the nearest seam point"""
    d = np.empty(len(D))
    s = np.empty(len(D))
    for i in range(0, len(D), 8000):
        q = D[i:i + 8000]
        j = np.argmax(q @ FP.T, 1)
        v = q - FP[j]
        s[i:i + 8000] = FS[j] + np.sum(v * FT[j], 1)
        d[i:i + 8000] = np.sum(v * FN[j], 1)
    return d, s


def g(x, w):
    return np.exp(-0.5 * (x / w) ** 2)


def height(D):
    """radial relief in ball radii + cavity (1 = open, 0 = deep)"""
    d, s = seam_coords(D)
    a = np.abs(d) / MM
    ph = np.mod(s / PITCH, 1.0)
    pull = 0.5 + 0.5 * np.cos(2 * np.pi * (ph - HOLE_S / PITCH))        # leather drawn in at every hole
    welt = 0.62 * g(a - 1.9, 1.15) * (1 - 0.22 * pull)
    gap = -0.95 * g(a, 0.42)
    ds = (np.mod(s - HOLE_S + PITCH / 2, PITCH) - PITCH / 2) / MM
    hole = -0.55 * np.exp(-0.5 * ((a - 4.1) ** 2 + ds ** 2) / 0.42 ** 2)
    puck = -0.16 * g(a - 4.9, 1.2) * pull
    cav = 1 - 0.80 * g(a, 0.50) - 0.62 * np.exp(-0.5 * ((a - 4.1) ** 2 + ds ** 2) / 0.62 ** 2) - 0.16 * g(a - 3.1, 1.3)
    return (welt + gap + hole + puck) * MM, np.clip(cav, 0.12, 1)


def normals(D):
    up = np.where(np.abs(D[:, 2:3]) < 0.9, [[0, 0, 1.0]], [[1.0, 0, 0]])
    u = nrm(np.cross(up, D))
    v = np.cross(D, u)
    e = 0.12 * MM
    f = lambda q: nrm(q) * (1 + height(nrm(q))[0])[:, None]
    n = np.cross(f(D + u * e) - f(D - u * e), f(D + v * e) - f(D - v * e))
    n = nrm(n)
    return n * np.sign(np.sum(n * D, 1, keepdims=True))


bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene


def material(name, col, rough):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*col, 1)
    p.inputs['Roughness'].default_value = rough
    return m


def set_color(o, val):
    at_ = o.data.color_attributes.new(name='Cav', type='FLOAT_COLOR', domain='POINT')
    b = np.ones((len(val), 4), np.float32)
    b[:, :3] = val[:, None]
    at_.data.foreach_set('color', b.ravel())


# ---- leather
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=9, radius=1.0)     # ~0.26 mm spacing
ball = bpy.context.object
ball.name = 'leather'


def get(o):
    v = np.empty(len(o.data.vertices) * 3, np.float32)
    o.data.vertices.foreach_get('co', v)
    return v.reshape(-1, 3).astype(float)


D = nrm(get(ball))
h, _ = height(D)
ball.data.vertices.foreach_set('co', (D * (1 + h)[:, None]).astype(np.float32).ravel())
dm = ball.modifiers.new('d', 'DECIMATE')
dm.ratio = 90000 / len(ball.data.polygons)
bpy.ops.object.modifier_apply(modifier='d')
D = nrm(get(ball))
h, cav = height(D)
ball.data.vertices.foreach_set('co', (D * (1 + h)[:, None]).astype(np.float32).ravel())
ball.data.shade_smooth()
ball.data.normals_split_custom_set_from_vertices(normals(D).tolist())
set_color(ball, cav)
ball.data.materials.append(material('leather', (0.80, 0.765, 0.70), 0.5))

# ---- thread: every leg runs hole -> over the welt -> down into the gap, forming the V
NU, NVV = 14, 9
verts, faces, uvs, cavs = [], [], [], []
for i in range(NST):
    s0 = i * PITCH
    for sg in (-1, 1):
        u = np.linspace(0, 1, NU)
        dist = sg * HOLE_D * (1 - u) ** 0.92 + sg * 0.10 * MM
        ss = s0 + HOLE_S - (0.80 * PITCH) * u ** 1.15
        p, tan, side = at(ss)
        c = nrm(p + side * dist[:, None])
        arch = np.interp(u, [0, .10, .30, .55, .82, 1], [-0.55, 0.30, 0.86, 1.02, 0.55, -0.25]) * MM
        c = c * (1 + arch)[:, None]
        T = nrm(np.gradient(c, axis=0))
        up = nrm(c - T * np.sum(c * T, 1, keepdims=True))
        si = np.cross(T, up)
        rad = np.interp(u, [0, .12, .5, .9, 1], [0.44, 0.60, 0.66, 0.60, 0.46]) * MM
        b0 = len(verts)
        for a in range(NU):
            for k in range(NVV):
                th = 2 * np.pi * k / (NVV - 1)
                verts.append(c[a] + (si[a] * math.cos(th) * 1.10 + up[a] * math.sin(th) * 0.86) * rad[a])
                uvs.append((u[a], k / (NVV - 1)))
                cavs.append(min(1.0, 0.35 + 2.6 * min(u[a], 1.15 - u[a])) * (0.62 + 0.38 * max(0, math.sin(th))))
        for a in range(NU - 1):
            for k in range(NVV - 1):
                q = b0 + a * NVV + k
                faces.append((q, q + 1, q + NVV + 1, q + NVV))
me = bpy.data.meshes.new('thread')
me.from_pydata([tuple(v) for v in verts], [], faces)
me.update()
thread = bpy.data.objects.new('thread', me)
sc.collection.objects.link(thread)
uvl = me.uv_layers.new(name='UVMap')
for l in me.loops:
    uvl.data[l.index].uv = uvs[l.vertex_index]
set_color(thread, np.array(cavs))
me.shade_smooth()
me.materials.append(material('thread', (0.50, 0.012, 0.018), 0.62))
# orient outward
bpy.ops.object.select_all(action='DESELECT')
thread.select_set(True)
bpy.context.view_layer.objects.active = thread
n0 = me.polygons[3].normal
c0 = me.polygons[3].center
axis = np.mean([me.vertices[v].co for v in range(0, NVV)], axis=0)
if (c0[0] - axis[0]) * n0[0] + (c0[1] - axis[1]) * n0[1] + (c0[2] - axis[2]) * n0[2] < 0:
    me.flip_normals()

ball.select_set(True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_yup=True,
                          export_vertex_color='ACTIVE', export_all_vertex_colors=True, export_animations=False)
print('BALL_OK', os.path.getsize(OUT) // 1024, 'KB', len(ball.data.polygons), 'leather tris',
      len(me.polygons) * 2, 'thread tris', flush=True)

if PREVIEW:
    from mathutils import Vector
    for o in (ball, thread):
        nt = o.data.materials[0].node_tree
        p = nt.nodes['Principled BSDF']
        vc = nt.nodes.new('ShaderNodeVertexColor')
        vc.layer_name = 'Cav'
        mx = nt.nodes.new('ShaderNodeMixRGB')
        mx.blend_type = 'MULTIPLY'
        mx.inputs[0].default_value = 1
        mx.inputs[1].default_value = p.inputs['Base Color'].default_value
        nt.links.new(vc.outputs[0], mx.inputs[2])
        nt.links.new(mx.outputs[0], p.inputs['Base Color'])
    w = bpy.data.worlds.new('w')
    sc.world = w
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (0.02, 0.02, 0.022, 1)
    for loc, size, e in (((-3, -2.5, 3.5), 2, 260), ((3.5, -1, 1.0), 1.2, 90), ((1, 3.5, 3), 2, 200)):
        d = bpy.data.lights.new('a', 'AREA')
        d.size, d.energy = size, e
        o = bpy.data.objects.new('a', d)
        o.location = loc
        o.rotation_euler = (-Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        sc.collection.objects.link(o)
    cd = bpy.data.cameras.new('c')
    cam = bpy.data.objects.new('c', cd)
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.location = (4.2, -3.6, 1.6)
    cam.rotation_euler = (-Vector(cam.location)).to_track_quat('-Z', 'Y').to_euler()
    cd.lens = 88
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 24
    sc.cycles.use_denoising = True
    sc.render.resolution_x = sc.render.resolution_y = 760
    sc.render.filepath = os.path.join(HERE, 'preview', 'ball.png')
    bpy.ops.render.render(write_still=True)
