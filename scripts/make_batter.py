# blender -b --factory-startup -P scripts/make_batter.py
import os
import sys
import math
import numpy as np
import bpy

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
from loft import bake_ao, export_glb, loft, make_contact_shadow, material, tube_curve

bpy.ops.wm.read_factory_settings(use_empty=True)

# Right-handed batter (1.83m) in loaded athletic stance inside RHB box (-X = 3rd base side, screen RIGHT in Pitcher POV!)
J = dict(
    hipL=(-0.920, 0.060, 0.840),
    kneeL=(-0.714, 0.225, 0.477),
    ankL=(-0.860, 0.400, 0.090),
    hipR=(-0.920, -0.120, 0.840),
    kneeR=(-0.697, -0.265, 0.478),
    ankR=(-0.860, -0.420, 0.090),
    shL=(-0.690, 0.140, 1.320),
    elL=(-0.459, -0.060, 1.172),
    wrL=(-0.500, -0.275, 1.325),
    shR=(-0.750, -0.210, 1.340),
    elR=(-0.738, -0.503, 1.168),
    wrR=(-0.585, -0.420, 1.370),
)
TORSO = [(-0.935, -0.03, 0.77), (-0.885, -0.03, 0.97), (-0.785, -0.03, 1.20), (-0.710, -0.03, 1.41)]
HEAD = np.array((-0.660, 0.0, 1.550))
FACE = np.array((0.17, 0.98, -0.06))
FACE = FACE / np.linalg.norm(FACE)

KNOB = np.array((-0.500, -0.330, 1.300))
BAT = np.array((-0.300, -0.350, 0.887))  # length ~1.00m (actually 0.84m barrel)

# Linear PBR materials (broadcast home white uniform + navy trim + glossy clearcoat helmet + ash wood bat)
white = material('uniform', (0.78, 0.78, 0.75), 0.82)
navy = material('navy', (0.012, 0.024, 0.075), 0.72)
skin = material('skin', (0.46, 0.25, 0.16), 0.52)
black = material('black', (0.016, 0.016, 0.018), 0.45)
glove = material('glove', (0.82, 0.82, 0.80), 0.55)
shell = material('helmet', (0.010, 0.020, 0.068), 0.18, coat=1.0, double=True)
wood = material('wood', (0.52, 0.29, 0.12), 0.32, coat=0.5)


def drape(t, th):
    return 0.006 * math.exp(-((t - 1.0) / 0.28) ** 2) * np.sin(2 * math.pi * 5 * t + 1.5 * np.cos(th)) * (0.5 - 0.5 * np.cos(th))


def blouse(t, th):
    return 0.008 * math.exp(-((t - 1.16) / 0.12) ** 2) * (1.0 + 0.5 * np.sin(5 * th + 1.0))


# 1. Torso & Belt
loft(
    'torso',
    TORSO,
    [
        (0.0, 0.085, 0.120, 2.2, 0.0),
        (0.35, 0.128, 0.178, 2.3, -0.008),
        (1.0, 0.108, 0.150, 2.3, 0.0),
        (1.5, 0.114, 0.160, 2.4, 0.0),
        (2.0, 0.128, 0.180, 2.5, 0.004),
        (2.6, 0.110, 0.185, 2.4, 0.0),
        (2.85, 0.075, 0.105, 2.1, 0.0),
        (3.0, 0.060, 0.062, 2.0, 0.0),
    ],
    ((1, 0, 0), (0.986, -0.169, 0)),
    white,
    rings=36,
    seg=28,
    bumps=[
        (2.15, 28, 0.010, 0.28, 22),
        (2.15, -28, 0.010, 0.28, 22),
        (0.42, 155, 0.007, 0.32, 34),
        (0.42, -155, 0.007, 0.32, 34),
    ],
    disp=blouse,
)
loft('belt', TORSO, [(0.93, 0.114, 0.156, 2.3, 0), (1.10, 0.115, 0.157, 2.3, 0)], (1, 0, 0), black, 4, 28)
# Undershirt collar trim + pro jersey front button placket piping
loft('collar', TORSO, [(2.80, 0.078, 0.106, 2.1, 0), (2.96, 0.064, 0.068, 2.0, 0)], (1, 0, 0), navy, 4, 22)
loft('placket', TORSO, [(1.12, 0.114, 0.156, 2.3, 0.002), (2.78, 0.112, 0.180, 2.4, 0.002)], ((1, 0, 0), (0.986, -0.169, 0)), navy, 14, 6, arc=(-4.5, 4.5))

# 2. Legs, Socks, Cleats, Sleeves, Arms
for s in ('L', 'R'):
    leg = [J['hip' + s], J['knee' + s], J['ank' + s]]
    loft(
        'pants' + s,
        leg,
        [
            (-0.08, 0.092, 0.086, 2.1, 0),
            (0.30, 0.096, 0.088, 2.1, 0),
            (0.70, 0.076, 0.070, 2.1, 0),
            (1.00, 0.066, 0.062, 2.2, 0.004),
            (1.25, 0.060, 0.056, 2.0, -0.004),
        ],
        (1, 0, 0),
        white,
        rings=30,
        seg=22,
        bumps=[(0.45, 28, 0.008, 0.25, 24), (0.45, -28, 0.008, 0.25, 24), (0.5, 180, 0.006, 0.25, 35)],
        disp=drape,
    )
    loft(
        'sock' + s,
        leg,
        [
            (1.20, 0.054, 0.050, 2, -0.004),
            (1.36, 0.060, 0.055, 2, -0.010),
            (1.60, 0.048, 0.044, 2, -0.006),
            (1.85, 0.035, 0.033, 2, 0),
            (2.02, 0.037, 0.034, 2, 0),
        ],
        (1, 0, 0),
        navy,
        14,
        16,
    )
    x, y, _ = J['ank' + s]
    loft(
        'shoe' + s,
        [(x - 0.07, y, 0.0), (x + 0.20, y, 0.0)],
        [
            (0.0, 0.028, 0.030, 2.4, 0.030),
            (0.15, 0.044, 0.036, 2.4, 0.046),
            (0.45, 0.046, 0.041, 2.4, 0.048),
            (0.75, 0.034, 0.049, 2.6, 0.036),
            (0.95, 0.023, 0.038, 2.4, 0.025),
            (1.0, 0.008, 0.015, 2.0, 0.012),
        ],
        (0, 0, 1),
        black,
        14,
        16,
    )

    arm = [J['sh' + s], J['el' + s], J['wr' + s]]
    fr = (0.6, 0.1, 0.8)
    loft(
        'sleeve' + s,
        arm,
        [(-0.14, 0.045, 0.045, 2, 0), (0.08, 0.070, 0.068, 2, 0), (0.35, 0.064, 0.060, 2, 0), (0.66, 0.062, 0.058, 2, 0)],
        fr,
        white,
        12,
        18,
    )
    # Navy undershirt sleeve peeking out
    loft('under' + s, arm, [(0.62, 0.052, 0.050, 2, 0), (0.86, 0.046, 0.044, 2, 0)], fr, navy, 6, 16)
    loft(
        'arm' + s,
        arm,
        [
            (0.80, 0.045, 0.043, 2, 0),
            (1.00, 0.042, 0.040, 2, 0),
            (1.22, 0.047, 0.041, 2, 0),
            (1.60, 0.036, 0.032, 2, 0),
            (2.02, 0.029, 0.032, 2, 0),
        ],
        fr,
        skin,
        18,
        16,
    )

# 3. Neck & Head
loft('neck', [(-0.715, -0.03, 1.38), (-0.675, -0.01, 1.49)], [(0, 0.062, 0.064, 2, 0), (1, 0.056, 0.056, 2, 0)], FACE, skin, 6, 16)
loft(
    'head',
    [(HEAD[0], HEAD[1], 1.435), (HEAD[0], HEAD[1], 1.665)],
    [
        (0.0, 0.030, 0.026, 2.0, 0.045),
        (0.12, 0.062, 0.048, 2.2, 0.028),
        (0.35, 0.088, 0.066, 2.2, 0.008),
        (0.60, 0.097, 0.076, 2.1, 0.0),
        (0.85, 0.078, 0.062, 2.0, -0.004),
        (1.0, 0.020, 0.020, 2.0, -0.004),
    ],
    FACE,
    skin,
    18,
    20,
    bumps=[(0.42, 0, 0.020, 0.09, 11)],
)

# 4. Glossy Navy Batting Helmet (shell + left pitcher-side earflap + brim + trim rim!)
up = np.array([0.0, 0.0, 1.0])
right_h = np.cross(FACE, up)
right_h /= np.linalg.norm(right_h)
up_h = np.cross(right_h, FACE)

def build_helmet():
    # Build shell sphere mesh with contoured lower rim + left earflap (pitcher side = -right_h, i.e. phi ~ -90 deg!)
    n_az, n_el = 36, 16
    V = []
    F = []
    for ie in range(n_el + 1):
        v_frac = ie / n_el  # 0=bottom rim -> 1=crown
        for ia in range(n_az):
            az = 2.0 * math.pi * ia / n_az  # 0=FACE, +pi/2=right_h, -pi/2=left ear (-right_h = pitcher side!)
            # Lower rim contour: forehead high (+0.028), back low (-0.055), left earflap deep (-0.090)
            c_az = math.cos(az)
            s_az = math.sin(az)
            ear_dist = ((az + math.pi / 2 + math.pi) % (2 * math.pi)) - math.pi
            ear_flap = math.exp(-((ear_dist / 0.52) ** 2))
            z_bot = 0.026 * max(0.0, c_az) - 0.052 * max(0.0, -c_az) - 0.088 * ear_flap
            z_top = 0.128
            z_local = z_bot + (z_top - z_bot) * (math.sin(v_frac * math.pi * 0.5))
            # Ellipsoid radial scale at z_local
            zr = max(-0.92, min(0.995, (z_local - 0.005) / 0.126))
            rad_scale = math.sqrt(max(0.002, 1.0 - zr * zr))
            # Earflap stays slightly flared out over ear
            flare = 1.0 + 0.12 * ear_flap * (1.0 - v_frac)
            rx = 0.130 * rad_scale * flare
            ry = 0.109 * rad_scale * flare
            p = HEAD + FACE * (c_az * rx) + right_h * (s_az * ry) + up_h * z_local
            V.append(tuple(p))

    for ie in range(n_el):
        for ia in range(n_az):
            ia2 = (ia + 1) % n_az
            r0 = ie * n_az
            r1 = (ie + 1) * n_az
            F.append((r0 + ia, r0 + ia2, r1 + ia2, r1 + ia))

    me = bpy.data.meshes.new('helmet_shell')
    me.from_pydata(V, [], F)
    me.update()
    for poly in me.polygons:
        poly.use_smooth = True
    me.materials.append(shell)
    ob = bpy.data.objects.new('helmet_shell', me)
    bpy.context.collection.objects.link(ob)

    # Helmet brim extending forward (+FACE, +/-52 deg, tilted slightly down)
    brim_V = []
    brim_F = []
    nb = 16
    for ir, ext in enumerate((0.0, 0.064)):
        for ib in range(nb + 1):
            ang = math.radians(-52 + 104 * ib / nb)
            lobe = math.cos(ang * 1.45)
            p = (
                HEAD
                + FACE * (0.125 * math.cos(ang) + ext * max(0.2, lobe))
                + right_h * (0.108 * math.sin(ang) * (1.0 + 0.15 * ir))
                + up_h * (0.028 - 0.012 * ir)
            )
            brim_V.append(tuple(p))
    for ib in range(nb):
        brim_F.append((ib, ib + 1, nb + 1 + ib + 1, nb + 1 + ib))
    bme = bpy.data.meshes.new('helmet_brim')
    bme.from_pydata(brim_V, [], brim_F)
    bme.update()
    for poly in bme.polygons:
        poly.use_smooth = True
    bme.materials.append(shell)
    bob = bpy.data.objects.new('helmet_brim', bme)
    bpy.context.collection.objects.link(bob)

    # Rim highlight bead around lower helmet edge
    rim_pts = [V[ia] for ia in range(n_az)]
    tube_curve('helmet_rim', rim_pts, 0.0035, black, cyclic=True)


build_helmet()

# 5. Tapered Ash-Wood Bat + Black Grip Tape
bat_profile = [
    (0.0, 0.001),
    (0.002, 0.024),
    (0.013, 0.025),
    (0.024, 0.014),
    (0.055, 0.0125),
    (0.28, 0.013),
    (0.42, 0.0168),
    (0.54, 0.0245),
    (0.64, 0.0308),
    (0.74, 0.0332),
    (0.82, 0.0325),
    (0.85, 0.025),
    (0.86, 0.004),
]
bat_u = BAT / np.linalg.norm(BAT)
ax_bat = [tuple(KNOB), tuple(KNOB + bat_u * 0.86)]
loft('bat', ax_bat, [(s / 0.86, r, r, 2, 0) for s, r in bat_profile], (1, 0, 0), wood, seg=18, exact=True)
loft('bat_tape', ax_bat, [(0.028, 0.0148, 0.0148, 2, 0), (0.34, 0.0142, 0.0142, 2, 0)], (1, 0, 0), black, 4, 14)

# 6. Realistic Lofted Hands + Curled Batting-Glove Fingers + Wristbands
b_perp1 = np.cross(bat_u, np.array([1.0, 0.0, 0.0]))
b_perp1 /= np.linalg.norm(b_perp1)
b_perp2 = np.cross(bat_u, b_perp1)

for side, s_off, wr_key in (('L', 0.055, 'wrL'), ('R', 0.145, 'wrR')):
    h_center = KNOB + bat_u * s_off
    wr_pos = np.array(J[wr_key])
    # Wristband hiding wrist/glove seam
    wb_dir = h_center - wr_pos
    wb_dir /= max(1e-5, np.linalg.norm(wb_dir))
    loft(
        f'wristband_{side}',
        [tuple(wr_pos - wb_dir * 0.018), tuple(wr_pos + wb_dir * 0.022)],
        [(0, 0.035, 0.035, 2, 0), (1, 0.036, 0.036, 2, 0)],
        (1, 0, 0),
        navy,
        4,
        14,
    )
    # Back of gloved hand
    loft(
        f'hand_{side}',
        [tuple(wr_pos + wb_dir * 0.01), tuple(h_center)],
        [(0, 0.028, 0.033, 2.2, 0), (0.6, 0.025, 0.042, 2.2, 0), (1.0, 0.019, 0.040, 2.1, 0)],
        (0, 0, 1),
        glove,
        6,
        14,
    )
    # 4 curled fingers wrapping 230 deg around the bat handle
    for fi in range(4):
        f_base = h_center + bat_u * ((fi - 1.5) * 0.020)
        f_pts = []
        for k in range(7):
            ang = math.radians(-115 + 230 * k / 6)
            pt = f_base + (b_perp1 * math.cos(ang) + b_perp2 * math.sin(ang)) * 0.022
            f_pts.append(tuple(pt))
        tube_curve(f'finger_{side}_{fi}', f_pts, 0.0092, glove, cyclic=False, bevel_res=2)

# 7. Bake Vertex AO + Dual Foot Contact Shadow Discs
body_obs = [o for o in bpy.data.objects if o.type == 'MESH']
bake_ao(body_obs, body_obs, rays=28, dist=0.45, floor=0.30)

for s in ('L', 'R'):
    ax, ay, _ = J['ank' + s]
    make_contact_shadow(f'contact_shadow_{s}', (ax + 0.04, ay, 0.005), 0.30, body_obs, rings=8, segs=24, dist=0.55, floor=0.26)

out_path = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'public', 'assets', 'batter.glb'))
export_glb(out_path)
print("BATTER_GLB_OK", len(body_obs))
