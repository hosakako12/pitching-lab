# blender -b scripts/preview/hand_rig.blend -t 3 -P scripts/check_hand_bake.py
# Lists faces whose baked albedo / normal is an outlier against the surrounding skin (hand space, mm).
import bpy
import numpy as np

me = bpy.data.objects['hand'].data


def px(name):
    im = bpy.data.images[name]
    a = np.empty(im.size[0] * im.size[1] * 4, np.float32)
    im.pixels.foreach_get(a)
    return a.reshape(im.size[1], im.size[0], 4)


uv = np.empty(len(me.loops) * 2, np.float32)
me.uv_layers.active.data.foreach_get('uv', uv)
uv = uv.reshape(-1, 3, 2)
co = np.empty(len(me.vertices) * 3, np.float32)
me.vertices.foreach_get('co', co)
co = co.reshape(-1, 3) * 1000
vi = np.empty(len(me.loops), np.int32)
me.loops.foreach_get('vertex_index', vi)
cen = co[vi.reshape(-1, 3)].mean(1)
alb, nrm = px('hand_albedo'), px('hand_normal')
n = alb.shape[0]
W = np.array([[1, 1, 1], [4, 1, 1], [1, 4, 1], [1, 1, 4]], float)
W /= W.sum(1, keepdims=True)
p = np.einsum('kj,fjc->fkc', W, uv)
ix = np.clip((p * n).astype(int), 0, n - 1)
lum = alb[ix[..., 1], ix[..., 0], :3].mean(2).min(1)
nz = nrm[ix[..., 1], ix[..., 0], 2].min(1) * 2 - 1
a, b, c = (co[vi.reshape(-1, 3)[:, i]] for i in range(3))
area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
uva = np.abs(np.cross(uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0])) / 2 * n * n
print('CHECK texels per mm2: median %.1f  min %.2f' % (np.median(uva / area), (uva / area).min()))
for label, bad in (('dark', lum < 0.45 * np.median(lum)), ('normal', nz < 0.25), ('texel', uva / area < 3)):
    idx = np.nonzero(bad)[0]
    left = list(idx)
    print('CHECK', label, len(idx), 'faces')
    k = 0
    while left and k < 14:
        near = [i for i in left if np.linalg.norm(cen[i] - cen[left[0]]) < 5]
        print('CHECK   at', np.round(cen[near].mean(0), 1), 'faces', len(near), 'lum %.2f nz %.2f' % (lum[near].min(), nz[near].min()))
        left = [i for i in left if i not in set(near)]
        k += 1
