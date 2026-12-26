# blender -b --factory-startup -P scripts/bake_env.py -- public/assets/env.hdr
import bpy
import math
import sys
import os

out = sys.argv[sys.argv.index("--") + 1]
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene

w = bpy.data.worlds.new("Night")
sc.world = w
w.use_nodes = True
bg = w.node_tree.nodes["Background"]
bg.inputs[0].default_value = (0.006, 0.013, 0.038, 1.0)
bg.inputs[1].default_value = 1.0

def emit(name, col, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    e = nt.nodes.new("ShaderNodeEmission")
    o = nt.nodes.new("ShaderNodeOutputMaterial")
    e.inputs[0].default_value = (*col, 1.0)
    e.inputs[1].default_value = strength
    nt.links.new(e.outputs[0], o.inputs[0])
    return m

def noisy(name, a, b, scale):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    p = nt.nodes["Principled BSDF"]
    n = nt.nodes.new("ShaderNodeTexNoise")
    r = nt.nodes.new("ShaderNodeValToRGB")
    n.inputs["Scale"].default_value = scale
    r.color_ramp.elements[0].position = 0.4
    r.color_ramp.elements[0].color = (*a, 1.0)
    r.color_ramp.elements[1].position = 0.6
    r.color_ramp.elements[1].color = (*b, 1.0)
    g = nt.nodes.new("ShaderNodeNewGeometry")
    nt.links.new(g.outputs["Position"], n.inputs["Vector"])
    nt.links.new(n.outputs[0], r.inputs[0])
    nt.links.new(r.outputs[0], p.inputs["Base Color"])
    p.inputs["Roughness"].default_value = 0.9
    return m

def put(m):
    bpy.context.object.data.materials.append(m)

C = (0, -32)
bpy.ops.mesh.primitive_circle_add(radius=130, fill_type='NGON', location=(*C, 0))
put(noisy("grass", (0.015, 0.06, 0.012), (0.03, 0.11, 0.02), 0.4))
bpy.ops.mesh.primitive_circle_add(radius=2.75, fill_type='NGON', location=(0, 0, 0.02))
put(noisy("dirt", (0.16, 0.07, 0.035), (0.25, 0.12, 0.06), 3.0))
bpy.ops.mesh.primitive_cone_add(
    vertices=128, radius1=68, radius2=112, depth=28, end_fill_type='NOTHING', location=(*C, 18)
)
put(noisy("crowd", (0.02, 0.025, 0.04), (0.35, 0.28, 0.25), 1.2))
bpy.ops.mesh.primitive_cylinder_add(
    vertices=128, radius=67.5, depth=1.3, end_fill_type='NOTHING', location=(*C, 3.6)
)
put(emit("led", (0.05, 0.38, 1.0), 5.5))

# 6 Stadium Night Floodlight Towers (broad emitters so PMREM has crisp smooth specular lobes!)
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=1.05, location=(0, 0, -50))
src = bpy.context.object
put(emit("lamp", (1.0, 0.94, 0.84), 110.0))
for deg in (25, 65, 115, 155, 215, 325):
    a = math.radians(deg)
    cx, cy = C[0] + 112 * math.cos(a), C[1] + 112 * math.sin(a)
    tx, ty = -math.sin(a), math.cos(a)
    for i in range(9):
        for j in range(5):
            o = bpy.data.objects.new("L", src.data)
            sc.collection.objects.link(o)
            d = (i - 4) * 2.3
            o.location = (cx + tx * d, cy + ty * d, 46 + j * 2.3)

cd = bpy.data.cameras.new("cam")
cam = bpy.data.objects.new("cam", cd)
sc.collection.objects.link(cam)
sc.camera = cam
cam.location = (0, 0, 1.8)
cam.rotation_euler = (math.pi / 2, 0, 0)
cd.type = 'PANO'
cd.clip_end = 1000
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
if hasattr(cd, "panorama_type"):
    cd.panorama_type = 'EQUIRECTANGULAR'
else:
    cd.cycles.panorama_type = 'EQUIRECTANGULAR'

sc.cycles.samples = 64
sc.cycles.use_denoising = True
sc.cycles.sample_clamp_indirect = 10
r = sc.render
r.resolution_x, r.resolution_y, r.resolution_percentage = 1024, 512, 100
r.image_settings.file_format = 'HDR'
r.filepath = out
bpy.ops.render.render(write_still=True)
print("ENV_HDR_OK")
