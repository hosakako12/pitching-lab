# blender -b --factory-startup -P scripts/make_mitt.py -- public/assets
import bpy
import sys
import math
import os

out = sys.argv[sys.argv.index("--") + 1]
os.makedirs(out, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene

def make_leather(name, col, rough):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*col, 1.0)
    p.inputs["Roughness"].default_value = rough
    return m

dark_leather = make_leather("dark_leather", (0.14, 0.055, 0.022), 0.52)
tan_pocket = make_leather("tan_pocket", (0.32, 0.14, 0.048), 0.45)
lace_mat = make_leather("lace", (0.48, 0.25, 0.08), 0.55)

parts = []

# 1. Thick padded circular catcher's mitt rim (torus slightly ovalized, facing -Y = toward pitcher in Blender?
# Remember glTF export maps Blender(X, Y, Z) -> Three(X, Z, -Y).
# We want the mitt pocket facing -Z in Three.js (toward mound) -> in Blender facing +Y!
bpy.ops.mesh.primitive_torus_add(
    major_radius=0.145,
    minor_radius=0.042,
    major_segments=32,
    minor_segments=14,
    location=(0, 0, 0),
    rotation=(math.pi / 2, 0, 0),
)
rim = bpy.context.object
rim.scale = (1.02, 0.85, 1.08)
rim.data.materials.append(dark_leather)
bpy.ops.object.shade_smooth()
parts.append(rim)

# 2. Deep leather pocket dome behind rim (-Y side in Blender -> +Z in Three.js)
bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=14, radius=0.145, location=(0, -0.025, 0))
pocket = bpy.context.object
pocket.scale = (0.98, 0.52, 1.04)
pocket.data.materials.append(tan_pocket)
bpy.ops.object.shade_smooth()
parts.append(pocket)

# 3. Inner target circle stitching (visual catcher's target!)
bpy.ops.mesh.primitive_torus_add(
    major_radius=0.072,
    minor_radius=0.008,
    major_segments=24,
    minor_segments=8,
    location=(0.005, 0.028, 0.005),
    rotation=(math.pi / 2, 0, 0),
)
inner = bpy.context.object
inner.data.materials.append(lace_mat)
bpy.ops.object.shade_smooth()
parts.append(inner)

# 4. Webbing lace strips across upper pocket
for i in range(-2, 3):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=8,
        radius=0.007,
        depth=0.12,
        location=(i * 0.028, 0.024, 0.078),
        rotation=(0.15, 0, 0),
    )
    l = bpy.context.object
    l.data.materials.append(lace_mat)
    parts.append(l)

# 5. Rounded padded leather wrist strap & heel pad (no boxy cube!)
bpy.ops.mesh.primitive_uv_sphere_add(segments=18, ring_count=12, radius=0.075, location=(0, -0.028, -0.135))
cuff = bpy.context.object
cuff.scale = (1.15, 0.65, 0.58)
cuff.data.materials.append(dark_leather)
bpy.ops.object.shade_smooth()
parts.append(cuff)

bpy.ops.object.select_all(action='DESELECT')
for o in parts:
    o.select_set(True)
bpy.context.view_layer.objects.active = rim
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)

bpy.ops.export_scene.gltf(
    filepath=os.path.join(out, "mitt.glb"),
    export_format='GLB',
    use_selection=True,
)
print("MITT_EXPORT_OK")
