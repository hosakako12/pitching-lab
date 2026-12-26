# blender -b scripts/preview/hand_rig.blend -t 3 -P scripts/check_hand_skin.py
# Finds places where neighbouring vertices follow different bones, or where the rest surface is folded.
import bpy
import numpy as np

o = bpy.data.objects['hand']
me = o.data
nv = len(me.vertices)
co = np.empty(nv * 3, np.float32)
me.vertices.foreach_get('co', co)
co = co.reshape(-1, 3) * 1000
W = np.zeros((nv, len(o.vertex_groups)))
for v in me.vertices:
    for g in v.groups:
        W[v.index, g.group] = g.weight
ed = np.empty(len(me.edges) * 2, np.int32)
me.edges.foreach_get('vertices', ed)
ed = ed.reshape(-1, 2)
L = np.linalg.norm(co[ed[:, 0]] - co[ed[:, 1]], axis=1)
dw = np.abs(W[ed[:, 0]] - W[ed[:, 1]]).sum(1)
names = [g.name for g in o.vertex_groups]


def report(label, pos, score, extra, count=10):
    left = list(np.argsort(-score))
    for _ in range(count):
        i = left[0]
        print('CHECK', label, np.round(pos[i], 1), 'score %.2f' % score[i], extra(i))
        left = [j for j in left[:4000] if np.linalg.norm(pos[j] - pos[i]) > 6]
        if not left:
            break


def bones(i):
    a = ed[i][0]
    b = ed[i][1]
    return [f'{names[k]} {W[a, k]:.2f}/{W[b, k]:.2f}' for k in np.argsort(-np.abs(W[a] - W[b]))[:3]]


report('weight step', co[ed].mean(1), dw / np.maximum(L, 0.4), bones)
fn = np.empty(len(me.polygons) * 3, np.float32)
me.polygons.foreach_get('normal', fn)
fn = fn.reshape(-1, 3)
vi = np.empty(len(me.loops), np.int32)
me.loops.foreach_get('vertex_index', vi)
vi = vi.reshape(-1, 3)
vn = np.zeros((nv, 3))
for k in range(3):
    np.add.at(vn, vi[:, k], fn)
vn /= np.linalg.norm(vn, axis=1, keepdims=True) + 1e-9
fold = 1 - np.min(np.stack([(fn * vn[vi[:, k]]).sum(1) for k in range(3)], 1), 1)
report('fold', co[vi].mean(1), fold, lambda i: '')
cnt = {}
for f in vi:
    for a, b in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])):
        e = (min(a, b), max(a, b))
        cnt[e] = cnt.get(e, 0) + 1
odd = [e for e, c in cnt.items() if c != 2]
print('CHECK non-manifold edges', len(odd), [np.round(co[e[0]], 1).tolist() for e in odd[:8]])
