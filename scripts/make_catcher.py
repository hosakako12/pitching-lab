# blender -b --factory-startup -P scripts/make_catcher.py
import os
import sys
import math
import numpy as np
import bpy

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
from loft import bake_ao, export_glb, loft, make_contact_shadow, material, ribs, tube_curve

bpy.ops.wm.read_factory_settings(use_empty=True)

# Crouched catcher (1.80m) behind home plate (Y < 0 in Blender -> Z > 0 behind plate in Three.js!)
J = dict(
    hipR=(0.090, -1.431, 0.360),
    kneeR=(0.370, -1.110, 0.470),
    ankR=(0.240, -1.330, 0.110),
    hipL=(-0.090, -1.431, 0.360),
    kneeL=(-0.370, -1.110, 0.470),
    ankL=(-0.240, -1.330, 0.110),
    shR=(0.180, -1.200, 0.820),
    elR=(0.371, -1.391, 0.623),
    wrR=(0.360, -1.380, 0.360),
    shL=(-0.180, -1.160, 0.820),
    elL=(-0.261, -0.970, 0.556),
    wrL=(-0.060, -0.800, 0.560),
)
TORSO = [(0, -1.44, 0.27), (0, -1.41, 0.47), (0, -1.29, 0.67), (0, -1.16, 0.885)]
HEAD = np.array((0.0, -1.090, 1.030))

# Linear PBR materials (pro catcher dark navy matte-satin gear + light grey away/home pants + metallic steel mask cage)
white = material('uniform', (0.68, 0.69, 0.70), 0.82)
navy = material('navy', (0.012, 0.022, 0.068), 0.72)
guard = material('guard', (0.014, 0.028, 0.088), 0.36, coat=0.45, double=True)
guard_trim = material('guard_trim', (0.65, 0.68, 0.74), 0.42)
skin = material('skin', (0.45, 0.25, 0.16), 0.52)
black = material('black', (0.015, 0.015, 0.018), 0.48)
cage = material('cage', (0.05, 0.055, 0.065), 0.28, metal=0.85)
dark_inner = material('dark_inner', (0.010, 0.008, 0.007), 0.95)
shell = material('mask_shell', (0.012, 0.024, 0.078), 0.20, coat=1.0, double=True)

# 1. Torso & 7-Ribbed Chest Protector
TK = [
    (0.0, 0.10, 0.13, 2.2, 0),
    (0.4, 0.135, 0.185, 2.3, -0.01),
    (1.0, 0.120, 0.160, 2.3, 0),
    (2.0, 0.132, 0.182, 2.5, 0),
    (2.65, 0.110, 0.185, 2.4, 0),
    (3.0, 0.060, 0.064, 2.0, 0),
]
loft('torso', TORSO, TK, (0, 1, 0), navy, 28, 26)

PK = [
    (0.75, 0.125, 0.165, 2.3, 0),
    (1.50, 0.127, 0.172, 2.4, 0),
    (2.00, 0.132, 0.182, 2.5, 0),
    (2.72, 0.108, 0.170, 2.4, 0),
]
loft(
    'chest_protector',
    TORSO,
    PK,
    (0, 1, 0),
    guard,
    rings=44,
    seg=22,
    arc=(-82, 82),
    disp=ribs(0.75, 2.72, 7, 0.022, 0.013, 82),
)
# Shoulder wing caps on chest protector
for sx in (-1, 1):
    loft(
        f'shoulder_pad_{"R" if sx > 0 else "L"}',
        [(sx * 0.11, -1.16, 0.87), (sx * 0.23, -1.17, 0.83)],
        [(0, 0.075, 0.048, 2.4, 0.01), (1, 0.062, 0.036, 2.4, 0.008)],
        (0, 1, 0),
        guard,
        8,
        14,
    )

# 2. Deep Squat Legs + 3-Segment Knee Protectors + 4-Ribbed Shin Guards + Angled Cleats
for s, sx in (('R', 1), ('L', -1)):
    hip, kn, an = J['hip' + s], J['knee' + s], J['ank' + s]
    fr = (0.35 * sx, 0.94, 0)
    loft(
        'thigh' + s,
        [hip, kn],
        [
            (-0.10, 0.090, 0.090, 2.1, 0),
            (0.35, 0.098, 0.094, 2.1, 0),
            (0.80, 0.076, 0.074, 2.1, 0),
            (1.06, 0.064, 0.064, 2.0, 0),
        ],
        (0, 0, 1),
        white,
        16,
        20,
    )
    loft(
        'shin' + s,
        [kn, an],
        [(-0.05, 0.058, 0.056, 2, 0), (0.3, 0.060, 0.056, 2, -0.008), (1.0, 0.038, 0.036, 2, 0)],
        fr,
        white,
        14,
        16,
    )
    # 4-ribbed shin guard shell
    loft(
        'shin_guard' + s,
        [kn, an],
        [(0.16, 0.062, 0.062, 2.2, 0), (0.50, 0.058, 0.058, 2.2, 0), (0.98, 0.046, 0.048, 2.2, 0)],
        fr,
        guard,
        rings=28,
        seg=18,
        arc=(-78, 78),
        disp=ribs(0.16, 0.98, 4, 0.017, 0.008, 78),
    )
    # 3-tier articulated knee caps
    for n, (a, b, o) in enumerate([(-0.24, -0.03, 0.028), (-0.08, 0.11, 0.038), (0.06, 0.22, 0.027)]):
        loft(
            f'knee{n}{s}',
            [kn, an],
            [(a, 0.058, 0.060, 2.2, 0), (b, 0.060, 0.060, 2.2, 0)],
            fr,
            guard if n != 1 else guard_trim,
            rings=10,
            seg=16,
            arc=(-80, 80),
            disp=ribs(a, b, 1, o, 0.008, 80),
        )
    # Angled catcher cleats (toes out 30 deg!)
    ax, ay, _ = an
    dx_f, dy_f = 0.50 * sx, 0.866
    loft(
        'shoe' + s,
        [(ax - dx_f * 0.06, ay - dy_f * 0.06, 0.0), (ax + dx_f * 0.21, ay + dy_f * 0.21, 0.0)],
        [
            (0.0, 0.028, 0.030, 2.4, 0.030),
            (0.18, 0.044, 0.038, 2.4, 0.046),
            (0.48, 0.046, 0.042, 2.4, 0.048),
            (0.78, 0.034, 0.048, 2.6, 0.036),
            (0.95, 0.022, 0.036, 2.4, 0.024),
            (1.0, 0.008, 0.015, 2.0, 0.012),
        ],
        (0, 0, 1),
        black,
        12,
        14,
    )

# 3. Right Throwing Arm (tucked safely behind right thigh)
armR = [J['shR'], J['elR'], J['wrR']]
loft('sleeveR', armR, [(-0.12, 0.048, 0.048, 2, 0), (0.12, 0.068, 0.066, 2, 0), (0.65, 0.060, 0.058, 2, 0)], (0, 1, 0), navy, 10, 16)
loft('armR', armR, [(0.55, 0.046, 0.044, 2, 0), (1.0, 0.042, 0.040, 2, 0), (1.5, 0.038, 0.034, 2, 0), (2.0, 0.030, 0.030, 2, 0)], (0, 1, 0), skin, 14, 14)
# Tucked fist
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=0.042, location=J['wrR'])
fistR = bpy.context.object
fistR.name = 'fistR'
fistR.data.materials.append(skin)

# 4. Neck & Dark Inner Face Cavity + Hockey-Style Catcher's Mask & 5mm Steel Cage
loft('neck', [(0, -1.14, 0.87), (0, -1.10, 0.97)], [(0, 0.064, 0.066, 2, 0), (1, 0.058, 0.058, 2, 0)], (0, 1, 0), skin, 6, 14)
# Dark inner face cavity inside mask opening (gives real broadcast mask contrast!)
bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=12, radius=0.105, location=tuple(HEAD + np.array([0, 0.01, -0.005])))
inner_head = bpy.context.object
inner_head.name = 'inner_head'
inner_head.scale = (0.92, 1.04, 1.12)
inner_head.data.materials.append(dark_inner)

# Hockey-style catcher's mask shell (open face cutout in front +Y: width +-0.075, z +0.060..-0.085)
def build_hockey_mask():
    n_az, n_el = 36, 18
    V = []
    F = []
    valid = []
    for ie in range(n_el + 1):
        el = -0.78 + (1.57 + 0.78) * (ie / n_el)  # rad from bottom chin to top crown
        for ia in range(n_az):
            az = 2.0 * math.pi * ia / n_az  # 0 = +Y (front toward pitcher!)
            sx = math.sin(az) * math.cos(el) * 0.122
            sy = math.cos(az) * math.cos(el) * 0.148
            sz = math.sin(el) * 0.142
            # Elongate chin slightly forward/down
            if sy > 0 and sz < -0.05:
                sy += 0.018
            V.append((HEAD[0] + sx, HEAD[1] + sy, HEAD[2] + sz))
            # Check if vertex sits inside open face window
            in_window = sy > 0.04 and abs(sx) < 0.076 and (-0.082 < sz < 0.058)
            valid.append(not in_window)

    for ie in range(n_el):
        for ia in range(n_az):
            ia2 = (ia + 1) % n_az
            i0 = ie * n_az + ia
            i1 = ie * n_az + ia2
            i2 = (ie + 1) * n_az + ia2
            i3 = (ie + 1) * n_az + ia
            if valid[i0] or valid[i1] or valid[i2] or valid[i3]:
                # Keep quad unless all 4 corners are inside open face cutout
                if not (not valid[i0] and not valid[i1] and not valid[i2] and not valid[i3]):
                    F.append((i0, i1, i2, i3))

    me = bpy.data.meshes.new('hockey_mask')
    me.from_pydata(V, [], F)
    me.update()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(shell)
    ob = bpy.data.objects.new('hockey_mask', me)
    bpy.context.collection.objects.link(ob)

    # Chin guard pad below cage
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(HEAD[0], HEAD[1] + 0.132, HEAD[2] - 0.112))
    cg = bpy.context.object
    cg.name = 'chin_guard'
    cg.scale = (0.105, 0.032, 0.052)
    cg.rotation_euler = (0.28, 0, 0)
    cg.data.materials.append(guard)

    # 5mm anti-flicker Steel Cage Bars (leaving +0.008..+0.055 open as clear eye window!)
    # Horizontal bars at z = +0.055, +0.008, -0.030, -0.065
    for idx, hz in enumerate((0.055, 0.008, -0.030, -0.065)):
        pts = []
        for k in range(11):
            u = -1.0 + 2.0 * k / 10.0
            bx = u * 0.086
            by = 0.154 - 0.038 * u * u
            pts.append((HEAD[0] + bx, HEAD[1] + by, HEAD[2] + hz))
        tube_curve(f'cage_h_{idx}', pts, 0.0048, cage, cyclic=False, bevel_res=1)

    # Vertical bars at x = +-0.030 ONLY below eye window (+0.008 down to -0.085)
    for idx, vx in enumerate((-0.032, 0.032)):
        pts = []
        for k in range(8):
            hz = 0.008 - 0.093 * k / 7.0
            by = 0.152 - 0.010 * (hz / 0.08) ** 2
            pts.append((HEAD[0] + vx, HEAD[1] + by, HEAD[2] + hz))
        tube_curve(f'cage_v_{idx}', pts, 0.0048, cage, cyclic=False, bevel_res=1)

    # Outer frame U-bar
    frame_pts = [
        (HEAD[0] - 0.086, HEAD[1] + 0.116, HEAD[2] + 0.055),
        (HEAD[0] - 0.084, HEAD[1] + 0.118, HEAD[2] - 0.065),
        (HEAD[0] - 0.045, HEAD[1] + 0.145, HEAD[2] - 0.088),
        (HEAD[0] + 0.045, HEAD[1] + 0.145, HEAD[2] - 0.088),
        (HEAD[0] + 0.084, HEAD[1] + 0.118, HEAD[2] - 0.065),
        (HEAD[0] + 0.086, HEAD[1] + 0.116, HEAD[2] + 0.055),
    ]
    tube_curve('cage_frame', frame_pts, 0.0052, cage, cyclic=False, bevel_res=1)


build_hockey_mask()

# 5. Bake AO on static catcher body BEFORE adding moving 2-bone IK left arm!
static_obs = [o for o in bpy.data.objects if o.type == 'MESH']
bake_ao(static_obs, static_obs, rays=28, dist=0.45, floor=0.28)
make_contact_shadow('contact_shadow', (0.0, -1.30, 0.005), 0.75, static_obs, rings=10, segs=36, dist=0.60, floor=0.22)

# 6. Articulated Left Glove Arm (separate nodes with exact joint origins for live 2-bone IK into mitt.glb!)
# upperarm_L origin = shL, forearm_L origin = elL (extended 3cm past wrist into mitt cuff!)
shL = np.array(J['shL'])
elL = np.array(J['elL'])
wrL = np.array(J['wrL'])
fore_dir = wrL - elL
fore_dir /= np.linalg.norm(fore_dir)
wrL_ext = wrL + fore_dir * 0.035

upper_L = loft(
    'upperarm_L',
    [tuple(shL), tuple(elL)],
    [(-0.08, 0.058, 0.058, 2, 0), (0.15, 0.066, 0.064, 2, 0), (0.65, 0.056, 0.054, 2, 0), (1.02, 0.046, 0.046, 2, 0)],
    (0, 0, 1),
    navy,
    12,
    16,
    origin=shL,
)
fore_L = loft(
    'forearm_L',
    [tuple(elL), tuple(wrL_ext)],
    [(-0.08, 0.048, 0.048, 2, 0), (0.25, 0.046, 0.043, 2, 0), (0.72, 0.037, 0.034, 2, 0), (1.0, 0.033, 0.033, 2, 0)],
    (0, 0, 1),
    navy,
    12,
    16,
    origin=elL,
)
# Smooth elbow cap sphere attached to forearm_L origin so 2-bone IK never shows a seam gap!
bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=0.047, location=tuple(elL))
elbow_cap = bpy.context.object
elbow_cap.name = 'elbow_cap_L'
elbow_cap.data.materials.append(navy)
elbow_cap.parent = fore_L
elbow_cap.matrix_parent_inverse = fore_L.matrix_world.inverted()

# Give subtle default AO color attribute on IK arm so vertexColors work uniformly
for o in (upper_L, fore_L, elbow_cap):
    ca = o.data.color_attributes.new(name='Col', type='FLOAT_COLOR', domain='POINT')
    o.data.color_attributes.active_color = ca
    for i in range(len(o.data.vertices)):
        ca.data[i].color = (0.85, 0.85, 0.85, 1.0)

out_path = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'public', 'assets', 'catcher.glb'))
export_glb(out_path)
print("CATCHER_GLB_OK", len(static_obs))
