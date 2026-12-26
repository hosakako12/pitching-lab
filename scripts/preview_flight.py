# blender -b --factory-startup -P scripts/preview_flight.py -- <pitch@moment:view> [...]
# Frames of the release -> mitt shot, using the app's own flight path and lens
# (src/render/__snapshots__/flight.json). Output: scripts/preview/flight_<name>.png   (no hand: see preview_grip.py)
# Line widths and opacities follow src/render/catcherStage.ts; the HUD bands of a 390 px phone are left empty.
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..'))
SHOTS = sys.argv[sys.argv.index('--') + 1:]
SHEET = json.load(open(os.path.join(ROOT, 'src/render/__snapshots__/flight.json')))
W, H = 390, 465
Y_PLATE, HW, Z0, Z1 = 0.4318, 0.2159, 0.48, 1.08

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene


def vec(a):
    return Vector((a[0], -a[2], a[1]))


def tint(ob, col, rough):
    nt = ob.data.materials[0].node_tree
    p = nt.nodes['Principled BSDF']
    vc = nt.nodes.new('ShaderNodeVertexColor')
    vc.layer_name = ob.data.color_attributes[0].name
    mx = nt.nodes.new('ShaderNodeMixRGB')
    mx.blend_type = 'MULTIPLY'
    mx.inputs[0].default_value = 1
    mx.inputs[1].default_value = (*col, 1)
    nt.links.new(vc.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], p.inputs['Base Color'])
    p.inputs['Roughness'].default_value = rough


def load(name):
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'public/assets', name))
    root = bpy.data.objects.new(name, None)
    sc.collection.objects.link(root)
    for o in [o for o in bpy.context.selected_objects if o.type == 'MESH']:
        o.parent = root
        o.matrix_parent_inverse = Matrix()
        if name == 'mitt.glb':
            tint(o, (1, 1, 1), 0.5)
        else:
            tint(o, (0.56, 0.012, 0.02) if 'thread' in o.name else (0.80, 0.765, 0.70), 0.5)
    return root


ball, mitt = load('ball.glb'), load('mitt.glb')


def glow(col, a):
    m = bpy.data.materials.new('g')
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    e, t, x, o = (nt.nodes.new(n) for n in ('ShaderNodeEmission', 'ShaderNodeBsdfTransparent', 'ShaderNodeMixShader', 'ShaderNodeOutputMaterial'))
    e.inputs[0].default_value = (*col, 1)
    x.inputs[0].default_value = a
    nt.links.new(t.outputs[0], x.inputs[1])
    nt.links.new(e.outputs[0], x.inputs[2])
    nt.links.new(x.outputs[0], o.inputs[0])
    return m


temp = []


def line(points, px, col, a, cam, fov, closed=False):
    """polyline as thin tubes whose radius grows with the distance to the lens"""
    if a < 0.01:
        return
    cu = bpy.data.curves.new('l', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = 1.0
    cu.bevel_resolution = 1
    sp = cu.splines.new('POLY')
    sp.points.add(len(points) - 1)
    k = math.tan(math.radians(fov) / 2) / H * px
    for q, p in zip(sp.points, points):
        q.co = (*p, 1)
        q.radius = (p - cam).length * k
    sp.use_cyclic_u = closed
    cu.materials.append(glow(col, a))
    o = bpy.data.objects.new('l', cu)
    o.visible_shadow = o.visible_diffuse = o.visible_glossy = False
    sc.collection.objects.link(o)
    temp.append(o)


w = bpy.data.worlds.new('w')
sc.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.014, 0.0145, 0.016, 1)
cd = bpy.data.cameras.new('c')
cd.clip_start, cd.clip_end, cd.sensor_fit = 0.05, 45, 'VERTICAL'
cam = bpy.data.objects.new('c', cd)
sc.collection.objects.link(cam)
sc.camera = cam
suns = []
for e, col in ((2.5, (1, .945, .886)), (2.6, (.81, .88, 1)), (0.3, (1, .91, .85)), (2.0, (1, .94, .87))):
    d = bpy.data.lights.new('s', 'SUN')
    d.energy, d.color, d.angle = e * 1.2, col, 0.25
    o = bpy.data.objects.new('s', d)
    sc.collection.objects.link(o)
    suns.append(o)
sc.render.engine = 'CYCLES'
sc.cycles.samples = 10
sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y = int(W * 1.6), int(H * 1.6)
ss = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(min(1, max(0, (x - a) / (b - a))))

for s in SHOTS:
    key, view = s.split(':')
    P = SHEET[key]
    c, u, p0 = P['cams'][view], P['u'], P['p0']
    pos, aim, fov = vec(c['pos']), vec(c['aim']), c['fov']
    cam.matrix_world = Matrix.Translation(pos) @ (aim - pos).to_track_quat('-Z', 'Y').to_matrix().to_4x4()
    cd.angle_y = math.radians(fov)
    ball.matrix_world = Matrix.Translation(vec(P['ball'])) @ Matrix.Rotation(P['t'] * 0.24, 4, 'X') @ Matrix.Scale(0.0369, 4)

    def at(x, y, z):
        return vec((0 - (x - p0[0]), z - p0[2], 0 - (p0[1] - y)))

    read = ss(.55, .97, u)
    target, arrival = at(0, Y_PLATE, .78), vec(P['arrival'])
    low = (1 - ss(.04, .42, P['arrival'][1] + p0[2])) * read
    reach = max(-.8, min(.8, arrival.x - target.x)) * read
    rot = (Matrix.Rotation(-.7 * low, 4, 'X') @ Matrix.Rotation(reach * .25, 4, 'Z') @ Matrix.Rotation(reach * .5, 4, 'Y'))
    mitt.matrix_world = Matrix.Translation(target.lerp(arrival, read)) @ rot
    to = (pos - aim).normalized()
    right = Vector((0, 0, 1)).cross(to).normalized()
    for o, d in zip(suns, (right * -.55 + to * .42 + Vector((0, 0, .72)), right * .62 - to * .72 + Vector((0, 0, .3)),
                           right * .7 + to * .6 - Vector((0, 0, .2)), Vector((-.9, -1.5, 1.5)))):
        o.matrix_world = d.to_track_quat('Z', 'Y').to_matrix().to_4x4()

    near = ss(.08, .6, u)
    L = lambda pts, px, col, a, closed=False: line(pts, px, col, a, pos, fov, closed)
    L([at(-HW, Y_PLATE, Z0), at(HW, Y_PLATE, Z0), at(HW, Y_PLATE, Z1), at(-HW, Y_PLATE, Z1)], 1.4, (1, 1, 1), .13 + .62 * near, True)
    L([at(-HW, Y_PLATE, 0), at(HW, Y_PLATE, 0), at(HW, HW, 0), at(0, 0, 0), at(-HW, HW, 0)], 1.4, (.85, .88, .9), .10 + .42 * near, True)
    for y in range(1, int(p0[1]) + 1):
        k = .42 if y % 5 == 0 else .13
        L([at(-k, y, 0), at(k, y, 0)], 1, (.4, .45, .52), .05 + .20 * near)
    if P['t'] > .4:
        L([vec(q) for q in P['trail']], 1.7, (1, .1, .045), .8)
        L([vec(q) for q in P['ghost']], 1.3, (.58, .67, .76), .42 * ss(.08, .34, u))
    if u > .99:
        x, y = cam.matrix_world.to_3x3().col[0], cam.matrix_world.to_3x3().col[1]
        ring = lambda o, r: [o + (x * math.cos(a) + y * math.sin(a)) * r for a in [i * math.pi / 24 for i in range(48)]]
        gp = vec(P['ghostArrival'])
        off = to * 0.3
        L(ring(gp, .0355), 2, (.58, .67, .76), .75, True)
        L(ring(arrival + off, .0575), 2.4, (1, .1, .045), .85, True)
        d = (arrival - gp).normalized()
        L([gp + d * .037 + off, arrival - d * .06 + off], 1.6, (1, 1, 1), .8)
    sc.render.filepath = os.path.join(HERE, 'preview', f"flight_{key.replace('@', '_')}_{view}.png")
    bpy.ops.render.render(write_still=True)
    for o in temp:
        bpy.data.objects.remove(o)
    temp.clear()
