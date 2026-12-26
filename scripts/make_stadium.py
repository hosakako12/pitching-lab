# blender -b --factory-startup -P scripts/make_stadium.py -- public/assets
import bpy
import sys
import random
import math
import os
from mathutils import Vector

out = sys.argv[sys.argv.index("--") + 1]
os.makedirs(out, exist_ok=True)
random.seed(11)

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = 64
sc.cycles.use_denoising = True
sc.view_settings.view_transform = 'AgX'
try:
    sc.view_settings.look = 'AgX - Punchy'
except Exception:
    pass

def emis(name, col, power):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs[0].default_value = (*col, 1.0)
    e.inputs[1].default_value = power
    nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs[0])
    return m

def diff(name, col, rough=0.82):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*col, 1.0)
    p.inputs["Roughness"].default_value = rough
    return m

def add_box(loc, size, mat, rot_z=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=(0, 0, rot_z))
    o = bpy.context.object
    o.scale = size
    o.data.materials.append(mat)
    return o

# Moody broadcast ballpark palette (darker stands so foreground pitch & mitt POP!)
conc = diff("concrete", (0.018, 0.024, 0.036), 0.90)
pad_green = diff("pad_wall", (0.008, 0.036, 0.022), 0.62)
rail_dark = diff("rail", (0.012, 0.016, 0.022), 0.45)

# Curved backstop padded dark-green wall segments
for seg in range(-6, 7):
    ang = seg * 0.085
    r = 16.5
    x = r * math.sin(ang)
    y = 1.0 + r * math.cos(ang)
    add_box((x, y, 0.62), (2.4, 0.4, 1.28), pad_green, rot_z=-ang)

# Subtle stadium ribbon LED fascia (warm amber + broadcast deep cyan glow)
led_blue = emis("led_blue", (0.06, 0.36, 0.78), 2.8)
led_warm = emis("led_warm", (0.95, 0.60, 0.16), 2.2)
for seg in range(-8, 9):
    ang = seg * 0.075
    r = 34.0
    x = r * math.sin(ang)
    y = 1.0 + r * math.cos(ang)
    add_box((x, y, 11.8), (3.1, 0.25, 0.72), led_blue, rot_z=-ang)
    if abs(seg) <= 3:
        add_box((x, y - 0.12, 12.25), (2.9, 0.12, 0.14), led_warm, rot_z=-ang)

# Night-game crowd silhouettes (natural muted clothing tones + occasional bright jersey bokeh points)
cloth_mats = [
    diff(f"fan_{i}", c, 0.88)
    for i, c in enumerate([
        (0.03, 0.04, 0.06),
        (0.05, 0.07, 0.12),
        (0.08, 0.09, 0.11),
        (0.16, 0.15, 0.14),
        (0.04, 0.09, 0.24),
        (0.32, 0.03, 0.04),
        (0.36, 0.34, 0.30),
        (0.18, 0.13, 0.09),
    ])
]
protos = []
for m in cloth_mats:
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=0.25, location=(0, -500, 0))
    bpy.context.object.data.materials.append(m)
    protos.append(bpy.context.object.data)

def build_curved_deck(r0, z0, rows, half_deg):
    for r_idx in range(rows):
        rad = r0 + r_idx * 0.92
        z = z0 + r_idx * 0.44
        # Curved riser steps
        for seg in range(-7, 8):
            ang = math.radians(seg * (half_deg / 7.0))
            add_box((rad * math.sin(ang), 1.0 + rad * math.cos(ang), z - 0.32), (rad * 0.16, 0.95, 0.50), conc, rot_z=-ang)
        # Fans along arc
        step_deg = max(0.75, 36.0 / rad)
        deg = -half_deg
        while deg <= half_deg:
            if random.random() < 0.82:
                ang = math.radians(deg + random.uniform(-0.22, 0.22))
                o = bpy.data.objects.new("fan", random.choice(protos))
                o.location = (rad * math.sin(ang), 1.0 + rad * math.cos(ang), z + 0.32)
                o.scale = (0.76, 0.68, random.uniform(1.22, 1.72))
                sc.collection.objects.link(o)
            deg += step_deg

build_curved_deck(18.0, 1.4, 18, 42)
build_curved_deck(35.0, 13.0, 14, 44)

# Dual Stadium Floodlight Banks (framed in upper left/right, glowing into creamy DOF bokeh!)
lamp_mat = emis("lamp", (1.0, 0.95, 0.85), 140.0)
for tx in (-20.0, 20.0):
    add_box((tx, 54.0, 17.0), (0.9, 0.9, 34.0), rail_dark)
    add_box((tx, 53.5, 27.5), (9.8, 0.5, 5.6), rail_dark)
    for i in range(7):
        for j in range(4):
            add_box((tx + (i - 3.0) * 1.18, 53.0, 25.8 + j * 1.18), (0.70, 0.14, 0.70), lamp_mat)

# Soft atmospheric stadium lights illuminating the crowd subtly (dark moody night ballpark!)
for lx, ly, lz, energy in (
    (-28, 36, 30, 24000),
    (28, 36, 30, 24000),
    (0, -12, 24, 14000),
):
    d = bpy.data.lights.new("key", 'AREA')
    d.energy = energy
    d.size = 12.0
    d.color = (1.0, 0.96, 0.90)
    o = bpy.data.objects.new("key", d)
    o.location = (lx, ly, lz)
    o.rotation_euler = (Vector((0, 24, 5)) - o.location).to_track_quat('-Z', 'Y').to_euler()
    sc.collection.objects.link(o)

# Rich deep twilight night sky gradient
w = bpy.data.worlds.new("night")
sc.world = w
w.use_nodes = True
nt = w.node_tree
bg = nt.nodes["Background"]
bg.inputs[0].default_value = (0.004, 0.009, 0.022, 1.0)
bg.inputs[1].default_value = 1.0

# Telephoto camera from pitcher's mound with CREAMY SHALLOW-DOF BOKEH focused at home plate (17m)!
cam = bpy.data.cameras.new("cam")
co = bpy.data.objects.new("cam", cam)
sc.collection.objects.link(co)
sc.camera = co
co.location = (0, -17.0, 1.95)
co.rotation_euler = (math.radians(92.0), 0, 0)
cam.sensor_fit = 'VERTICAL'
cam.angle = math.radians(48)
cam.dof.use_dof = True
cam.dof.focus_distance = 16.5
cam.dof.aperture_fstop = 0.075  # Authentic creamy broadcast telephoto bokeh!
cam.dof.aperture_blades = 7

sc.render.resolution_x = 1536
sc.render.resolution_y = 1536
sc.render.resolution_percentage = 100
sc.render.image_settings.file_format = 'JPEG'
sc.render.image_settings.quality = 88
sc.render.filepath = os.path.join(out, "stadium_plate.jpg")
bpy.ops.render.render(write_still=True)
print("STADIUM_BOKEH_OK")
