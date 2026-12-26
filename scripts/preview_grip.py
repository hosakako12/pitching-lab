# blender -b scripts/preview/hand_rig.blend -t 3 -P scripts/preview_grip.py -- <pitch@t:view> [...]
# Contact sheet of the skinned hand holding the ball, using the app's own poses and lens
# (src/render/__snapshots__/poses.json). Output: scripts/preview/grip_<name>.png
import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..'))
SHOTS = sys.argv[sys.argv.index('--') + 1:]
# first argument may be another pose sheet (*.json), to look at a change before accepting it as the snapshot
SHEET = SHOTS.pop(0) if SHOTS[0].endswith('.json') else os.path.join(ROOT, 'src/render/__snapshots__/poses.json')
POSES = json.load(open(SHEET))
sc = bpy.context.scene
arm = bpy.data.objects['rig']
hand = bpy.data.objects['hand']


def vec(a):
    return Vector((a[0], -a[2], a[1]))


def quat(a):
    return Quaternion((a[3], a[0], -a[2], a[1]))


bs = hand.data.materials[0].node_tree.nodes['Principled BSDF']
bs.inputs['Subsurface Weight'].default_value = 0.12
bs.inputs['Subsurface Radius'].default_value = (1.0, 0.35, 0.2)
bs.inputs['Subsurface Scale'].default_value = 0.004

bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'public/assets/ball.glb'))
parts = [o for o in bpy.context.selected_objects if o.type == 'MESH']
ball = bpy.data.objects.new('ball', None)
sc.collection.objects.link(ball)
for o in parts:
    o.parent = ball
    o.matrix_parent_inverse = Matrix()
    nt = o.data.materials[0].node_tree
    p = nt.nodes['Principled BSDF']
    vc = nt.nodes.new('ShaderNodeVertexColor')
    vc.layer_name = o.data.color_attributes[0].name
    mx = nt.nodes.new('ShaderNodeMixRGB')
    mx.blend_type = 'MULTIPLY'
    mx.inputs[0].default_value = 1
    mx.inputs[1].default_value = (0.56, 0.012, 0.02, 1) if 'thread' in o.name else (0.80, 0.765, 0.70, 1)
    nt.links.new(vc.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], p.inputs['Base Color'])

w = bpy.data.worlds.new('w')
sc.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.010, 0.0105, 0.012, 1)
cd = bpy.data.cameras.new('c')
cam = bpy.data.objects.new('c', cd)
sc.collection.objects.link(cam)
sc.camera = cam
cd.sensor_fit = 'VERTICAL'
sc.render.engine = 'CYCLES'
sc.cycles.samples = 16
sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y = 520, 720
lights = []
for size, e, col in ((0.42, 11, (1, .955, .9)), (0.22, 8, (.84, .91, 1)), (0.5, 1.2, (1, .92, .86))):
    d = bpy.data.lights.new('a', 'AREA')
    d.size, d.energy, d.color = size, e, col
    o = bpy.data.objects.new('a', d)
    sc.collection.objects.link(o)
    lights.append(o)

for s in SHOTS:
    key, view = s.split(':')
    P = POSES[key]
    arm.matrix_world = Matrix.Translation(vec(P['wrist'])) @ quat(P['forearm']).to_matrix().to_4x4()
    for name, q in P['bones'].items():
        pb = arm.pose.bones[name]
        rest = pb.bone.matrix_local.to_3x3()
        pb.matrix_basis = (rest.inverted() @ quat(q).to_matrix() @ rest).to_4x4()
    ball.matrix_world = (Matrix.Translation(vec(P['ball'])) @ quat(P['ballQ']).to_matrix().to_4x4()
                         @ Matrix.Scale(0.0366, 4))
    c = P['cams'][view]
    pos, aim = vec(c['pos']), vec(c['aim'])
    cam.matrix_world = Matrix.Translation(pos) @ (aim - pos).to_track_quat('-Z', 'Y').to_matrix().to_4x4()
    cd.angle_y = math.radians(P['fov'])
    to = (pos - aim).normalized()
    right = Vector((0, 0, 1)).cross(to).normalized()
    for o, (x, y, z) in zip(lights, ((-.55, .72, .42), (.62, .30, -.72), (.7, -.2, .6))):
        l = aim + right * x + to * z + Vector((0, 0, y))
        o.matrix_world = Matrix.Translation(l) @ (aim - l).to_track_quat('-Z', 'Y').to_matrix().to_4x4()
    sc.render.filepath = os.path.join(HERE, 'preview', f"grip_{key.replace('@', '_')}_{view}.png")
    bpy.ops.render.render(write_still=True)
