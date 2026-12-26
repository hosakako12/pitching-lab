# blender -b --factory-startup -P scripts/preview_players.py
# Renders Front + Pitcher-POV + Side inspection shots of batter.glb + catcher.glb + mitt.glb!
import os
import math
import bpy
from mathutils import Vector

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = 24
sc.cycles.use_denoising = True
sc.view_settings.view_transform = 'AgX'

root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
assets = os.path.join(root, 'public', 'assets')

for fn in ('batter.glb', 'catcher.glb', 'mitt.glb'):
    bpy.ops.import_scene.gltf(filepath=os.path.join(assets, fn))

# Position mitt at catcher's left wrist in Blender space (-0.06, -0.76, 0.58)
for obj in bpy.data.objects:
    if 'Torus' in obj.name or 'Sphere' in obj.name or 'Cylinder' in obj.name or 'Cube' in obj.name:
        obj.location += Vector((-0.06, -0.76, 0.58))

# Simple ground plane + 3-point stadium broadcast lighting (Opus 5.6 spec!)
bpy.ops.mesh.primitive_plane_add(size=12, location=(0, -0.5, 0))
gnd = bpy.context.object
gm = bpy.data.materials.new('gnd')
gm.use_nodes = True
gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.14, 0.08, 0.04, 1)
gm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.9
gnd.data.materials.append(gm)

for name, loc, col, energy in (
    ('key', (-4.5, 5.0, 7.5), (1.0, 0.97, 0.90), 2200),
    ('rimL', (-7.0, -6.0, 5.5), (0.80, 0.90, 1.0), 2600),
    ('rimR', (7.5, -5.5, 5.0), (0.85, 0.93, 1.0), 2000),
):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    ld.size = 3.0
    ld.color = col
    lo = bpy.data.objects.new(name, ld)
    lo.location = loc
    lo.rotation_euler = (Vector((-0.3, -0.6, 0.85)) - lo.location).to_track_quat('-Z', 'Y').to_euler()
    sc.collection.objects.link(lo)

w = bpy.data.worlds.new('w')
sc.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.015, 0.024, 0.045, 1.0)

cam = bpy.data.cameras.new('cam')
co = bpy.data.objects.new('cam', cam)
sc.collection.objects.link(co)
sc.camera = co
sc.render.resolution_x = 768
sc.render.resolution_y = 768
sc.render.image_settings.file_format = 'PNG'

out_dir = os.path.join(root, 'scripts', 'preview')
os.makedirs(out_dir, exist_ok=True)

for tag, loc, target, lens in (
    ('front', (0.0, 4.2, 1.05), (-0.38, -0.55, 0.82), 55),
    ('side', (-4.4, -0.55, 1.02), (-0.35, -0.55, 0.82), 55),
):
    co.location = loc
    co.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    cam.lens = lens
    sc.render.filepath = os.path.join(out_dir, f'preview_{tag}.png')
    bpy.ops.render.render(write_still=True)

print("PREVIEW_RENDER_OK")
