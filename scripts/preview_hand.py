# blender -b scripts/preview/hand_rig.blend -P scripts/preview_hand.py -- <view> [curl]
# Cycles close-ups of the skinned hand. view: back | palm | side | tip | all
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

A = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
which = A[0] if A else 'all'
curl = float(A[1]) if len(A) > 1 else 0.0
HERE = os.path.dirname(os.path.abspath(__file__))
sc = bpy.context.scene
arm = bpy.data.objects['rig']
hand = bpy.data.objects['hand']

bs = hand.data.materials[0].node_tree.nodes['Principled BSDF']
bs.inputs['Subsurface Weight'].default_value = 0.12
bs.inputs['Subsurface Radius'].default_value = (1.0, 0.35, 0.2)
bs.inputs['Subsurface Scale'].default_value = 0.004

if curl:
    # extra flexion about each finger's lateral axis, in armature space
    for f in ('index', 'middle', 'ring', 'pinky'):
        for i in (1, 2, 3):
            pb = arm.pose.bones[f'{f}_{i}']
            M = pb.bone.matrix_local
            ax = M.inverted().to_3x3() @ Vector((1, 0, 0))
            pb.matrix_basis = Matrix.Rotation(math.radians(-curl), 4, ax)

w = bpy.data.worlds.new('w')
sc.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.012, 0.013, 0.015, 1)


def area(loc, size, power, col):
    d = bpy.data.lights.new('a', 'AREA')
    d.size, d.energy, d.color = size, power, col
    o = bpy.data.objects.new('a', d)
    o.location = loc
    o.rotation_euler = (Vector((0, 0.01, 0.07)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    sc.collection.objects.link(o)


cam_d = bpy.data.cameras.new('c')
cam = bpy.data.objects.new('c', cam_d)
sc.collection.objects.link(cam)
sc.camera = cam
sc.render.engine = 'CYCLES'
sc.cycles.samples = 20
sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y = 600, 800
sc.view_settings.view_transform = 'AgX'

VIEWS = {
    'back': ((-0.16, -0.62, 0.16), (0.0, 0.01, 0.045), 62, -1),
    'palm': ((-0.05, 0.62, 0.12), (0.0, 0.01, 0.045), 62, 1),
    'side': ((-0.62, 0.10, 0.10), (0.0, 0.015, 0.045), 62, 1),
    'tip': ((-0.08, -0.16, 0.30), (-0.015, 0.035, 0.150), 85, -1),
}
for name, (loc, tgt, lens, sgn) in VIEWS.items():
    if which not in ('all', name):
        continue
    for o in [o for o in bpy.data.objects if o.type == 'LIGHT']:
        bpy.data.objects.remove(o)
    area((-0.55, sgn * 0.45, 0.55), 0.35, 9, (1, .96, .9))
    area((0.60, sgn * 0.10, 0.25), 0.25, 5, (.85, .92, 1))
    area((0.1, -sgn * 0.6, 0.5), 0.3, 7, (.9, .95, 1))
    cam.location = loc
    cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    cam_d.lens = lens
    sc.render.filepath = os.path.join(HERE, 'preview', f'hand_{name}.png')
    bpy.ops.render.render(write_still=True)
