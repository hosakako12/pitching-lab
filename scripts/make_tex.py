# blender -b --factory-startup -P scripts/make_tex.py -- public/assets/tex
import bpy
import sys
import os
import numpy as np

out = sys.argv[sys.argv.index("--") + 1]
os.makedirs(out, exist_ok=True)
N = 512  # Crisp & ultra-lightweight (~200KB each) for instant mobile WebGL2 loading!
rng = np.random.default_rng(7)
V, U = np.mgrid[0:N, 0:N] / N

def save(name, a, data=False):
    if a.ndim == 2:
        a = np.repeat(a[..., None], 3, 2)
    px = np.ones((N, N, 4), np.float32)
    px[..., :3] = np.clip(a, 0, 1)
    im = bpy.data.images.new(name, N, N)
    if data:
        im.colorspace_settings.name = 'Non-Color'
    im.pixels.foreach_set(px.ravel())
    im.filepath_raw = os.path.join(out, name + ".png")
    im.file_format = 'PNG'
    im.save()

def make_normal(h, s):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * s
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * s
    n = np.stack([-dx, -dy, np.ones_like(h)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5

def fbm(fx, fy, p=1.6):
    F = np.fft.fft2(rng.standard_normal((N, N)))
    ky, kx = np.meshgrid(np.fft.fftfreq(N) * N, np.fft.fftfreq(N) * N, indexing='ij')
    n = np.fft.ifft2(F / (1 + (kx / fx) ** 2 + (ky / fy) ** 2) ** p).real
    return (n - n.min()) / (n.max() - n.min())

def worley(c):
    P = rng.random((c, c, 2))
    x, y = U * c, V * c
    ix, iy = x.astype(int), y.astype(int)
    f1 = np.full((N, N), 9.0)
    f2 = f1.copy()
    for j in (-1, 0, 1):
        for i in (-1, 0, 1):
            q = P[(iy + j) % c, (ix + i) % c]
            d = np.hypot(ix + i + q[..., 0] - x, iy + j + q[..., 1] - y)
            f2 = np.where(d < f1, f1, np.minimum(f2, d))
            f1 = np.minimum(f1, d)
    return f1, f2

def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)

def mix(a, b, t):
    return np.array(a) * (1 - t[..., None]) + np.array(b) * t[..., None]

# 1. Woven Baseball Jersey Pinstripe Cloth
k = 96
weave = np.where(
    (np.floor(U * k) + np.floor(V * k)) % 2 == 0,
    np.abs(np.sin(np.pi * U * k)),
    np.abs(np.sin(np.pi * V * k)),
)
wr = fbm(4, 4)
d = np.abs((U * 8) % 1 - 0.5)
save(
    "cloth_albedo",
    mix((0.92, 0.92, 0.89), (0.06, 0.10, 0.24), 1 - ss(0.032, 0.048, d))
    * (0.90 + 0.10 * weave)[..., None],
)
save("cloth_normal", make_normal(weave * 0.6 + wr * 5.0, 1.0), True)

# 2. Pebbled Cowhide Leather Catcher's Mitt
f1, f2 = worley(42)
g1, g2 = worley(96)
h = ss(0, 0.25, f2 - f1) * 0.8 + ss(0, 0.3, g2 - g1) * 0.2
big = fbm(5, 5)
save("leather_albedo", mix((0.20, 0.075, 0.025), (0.62, 0.30, 0.12), h * 0.55 + big * 0.45))
save("leather_normal", make_normal(h + big * 2.0, 2.2), True)
save("leather_rough", 0.72 - 0.28 * h + 0.12 * big, True)

# 3. Blond Ash Wood Grain Baseball Bat
g = fbm(36, 1.5)
ring = 0.5 + 0.5 * np.sin(2 * np.pi * (U * 14 + g * 3))
fib = fbm(160, 5)
save("wood_albedo", mix((0.48, 0.26, 0.10), (0.86, 0.63, 0.36), ring * 0.6 + fib * 0.4))
save("wood_normal", make_normal(fib + ring * 0.3, 0.85), True)

# 4. Realistic Human Finger & Hand Skin (pores, knuckle joint folds, warm fingertip redness!)
s1, s2 = worley(84)
pore = ss(0, 0.3, s2 - s1)
fold = np.zeros((N, N))
wob = (fbm(6, 6) - 0.5) * 0.03
for jv in (0.36, 0.68):
    for o, a in ((-0.022, 0.5), (-0.009, 0.9), (0.004, 1.0), (0.018, 0.6)):
        fold += a * np.exp(-(((V - jv - o + wob) / 0.0036) ** 2))
blot = fbm(7, 7)
red = np.clip(blot * 0.6 + 0.5 * ss(0.84, 1.0, V) + 0.35 * np.exp(-(((V - 0.68) / 0.05) ** 2)), 0, 1)
save(
    "finger_albedo",
    mix((0.86, 0.66, 0.53), (0.78, 0.44, 0.35), red)
    * (1 - 0.24 * np.clip(fold, 0, 1))[..., None],
)
save("finger_normal", make_normal(pore * 0.4 - fold * 2.4, 1.7), True)
save("finger_rough", 0.48 + 0.14 * (1 - pore) + 0.12 * blot, True)

print("PBR_TEX_OK")
