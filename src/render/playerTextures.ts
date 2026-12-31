import * as THREE from 'three';

/**
 * The painted surfaces of the players: a sheet for the cloth (jersey, pants, sleeves, socks), a sheet for the gear (head,
 * cap or helmet, shoes, gloves, lettering) and the wood of the bat. Everything is drawn on canvases in the page: nothing
 * is fetched.
 *
 * Both sheets are laid out on SHEET x SHEET units, y down, whatever the size they are drawn at.
 */

export const SHEET = 1024;
/** x, y, width, height on a sheet */
export type Region = readonly [number, number, number, number];

/** Cloth. Around a tube, a quarter of the way is the front, half the outer side, three quarters the back. */
export const CLOTH = {
  torso: [0, 0, 1024, 440],
  belt: [0, 440, 1024, 40],
  hips: [0, 480, 1024, 96],
  leg: [0, 576, 512, 448],
  sleeve: [512, 576, 512, 128],
  under: [512, 704, 256, 320],
  sock: [768, 704, 256, 256],
  trim: [768, 960, 256, 64],
} as const satisfies Record<string, Region>;

export const GEAR = {
  head: [0, 0, 512, 512],
  crown: [512, 0, 512, 256],
  visor: [512, 256, 256, 128],
  visorUnder: [768, 256, 256, 128],
  shoe: [512, 384, 256, 128],
  sole: [768, 384, 256, 64],
  skin: [768, 448, 128, 64],
  lining: [896, 448, 128, 64],
  palm: [0, 512, 256, 256],
  back: [256, 512, 256, 256],
  word: [512, 512, 384, 192],
  emblem: [896, 512, 128, 128],
  number: [512, 704, 256, 256],
  grip: [768, 704, 256, 256],
  /** eight cells of 128, four in a row: the numbers of the fielders */
  roster: [0, 768, 512, 256],
} as const satisfies Record<string, Region>;

export interface Team {
  cloth: string;
  stripe: string;
  /** collar, placket, piping, undersleeves and socks */
  trim: string;
  /** bands on the socks and the sleeves, edge of the lettering */
  accent: string;
  belt: string;
  /** cap or helmet */
  shell: string;
  letter: string;
  number: string;
  word: string;
}

/** The side in the field: road greys with navy. */
export const ROAD: Team = {
  cloth: '#b4b9c1', stripe: '#3a4868', trim: '#17223d', accent: '#e6e8ea', belt: '#141b2c', shell: '#15203a',
  letter: '#17223d', number: '18', word: 'LAB',
};
/** The side at bat: home whites with crimson. */
export const HOME: Team = {
  cloth: '#dedbd2', stripe: '#9c2f3c', trim: '#84172a', accent: '#f0ede4', belt: '#121214', shell: '#8f141e',
  letter: '#8c1626', number: '7', word: 'LAB',
};
/** The numbers of the seven fielders, in the order they are posed. */
export const ROSTER = ['3', '4', '5', '6', '7', '8', '9', '1'] as const;

type G = CanvasRenderingContext2D;

/** Half-turns off the front to a share of the width of the head's sheet: the face gets most of it. */
const FACE_POWER = 0.75;
export const headU = (theta: number) => 0.5 + 0.5 * Math.sign(theta) * (Math.abs(theta) / Math.PI) ** FACE_POWER;
export const headTheta = (u: number) => {
  const k = 2 * u - 1;
  return Math.sign(k) * Math.abs(k) ** (1 / FACE_POWER) * Math.PI;
};
/** Heights of the head's sheet, from the crown down to under the chin (m from the centre of the head). */
export const HEAD_Y = { top: 0.118, bottom: -0.112 } as const;

/** Height of the hairline (m from the centre of the head) at a turn off the front (rad). */
export function hairline(theta: number): number {
  const a = Math.abs(theta) / Math.PI;
  const s = THREE.MathUtils.smoothstep;
  // over the brow, down in front of the ear, behind it and across the nape
  return 0.055 - 0.062 * s(a, 0.36, 0.44) + 0.012 * s(a, 0.47, 0.52) - 0.055 * s(a, 0.58, 0.72);
}

/** A canvas as a texture, or null where there is no page to draw on. */
export function paint(
  w: number, h: number, draw: (g: G) => void, opts: { data?: boolean; anisotropy?: number } = {},
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  if (g) draw(g);
  const t = new THREE.CanvasTexture(canvas);
  if (!opts.data) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = opts.anisotropy ?? 4;
  return t;
}

const line = (g: G, color: string, width: number, alpha: number, pts: readonly number[]) => {
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
  g.stroke();
  g.globalAlpha = 1;
};
const blob = (g: G, color: string, alpha: number, x: number, y: number, rx: number, ry: number, turn = 0) => {
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 1;
};
/** A blob with a soft edge. */
const soft = (g: G, color: string, alpha: number, x: number, y: number, rx: number, ry: number, turn = 0) => {
  for (let i = 0; i < 8; i++) blob(g, color, alpha / 5, x, y, rx * (1 - i * 0.11), ry * (1 - i * 0.11), turn);
};
/** Evenly spread numbers in 0..1 that are the same on every load. */
const spread = (i: number) => (i * 0.61803398875) % 1;

/** A fold of the cloth: a soft valley with a lit edge under it. */
function fold(g: G, x0: number, y0: number, x1: number, y1: number, width: number, depth: number) {
  const mx = (x0 + x1) / 2 + (y1 - y0) * 0.12;
  const my = (y0 + y1) / 2 - (x1 - x0) * 0.12;
  const curve = (color: string, w: number, alpha: number, off: number) => {
    g.globalAlpha = alpha;
    g.strokeStyle = color;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x0, y0 + off);
    g.quadraticCurveTo(mx, my + off, x1, y1 + off);
    g.stroke();
  };
  g.lineCap = 'round';
  // many faint strokes, each narrower: no edge anywhere
  for (let i = 0; i < 7; i++) curve('#1a1c26', width * (2.1 - i * 0.28), depth * 0.085, 0);
  for (let i = 0; i < 4; i++) curve('#ffffff', width * (1.3 - i * 0.28), depth * 0.12, width * 1.1);
  g.globalAlpha = 1;
}

/** The folds of the whole uniform, on the colour and on the relief alike. */
function folds(g: G, k: number) {
  const [, , tw, th] = CLOTH.torso;
  // the jersey blouses over the belt
  for (let i = 0; i < 26; i++) {
    const x = ((i + 0.6 * spread(i)) / 26) * tw;
    fold(g, x, th - 6, x + 26 * (spread(i * 3) - 0.5), th - 44 - 58 * spread(i * 7), 9, 0.3 * k);
  }
  // out of both armpits, across the ribs, front and back
  for (const [side, way] of [[0, 1], [512, -1], [512, 1], [1024, -1]] as const) {
    for (let i = 0; i < 4; i++) fold(g, side + way * 14, 168 + i * 26, side + way * (96 + 24 * spread(i)), 196 + i * 50, 11, (0.34 - 0.05 * i) * k);
  }
  // between the shoulder blades and down the spine, and under the chest
  const back = 768;
  for (const s of [-1, 1]) {
    fold(g, back + s * 34, 120, back + s * 66, 246, 16, 0.36 * k);
    fold(g, back + s * 118, 96, back + s * 70, 190, 13, 0.26 * k);
    fold(g, back + s * 8, 262, back + s * 74, 330, 13, 0.24 * k);
    fold(g, 256 + s * 30, 236, 256 + s * 130, 214, 13, 0.22 * k);
  }
  fold(g, back, 150, back + 2, 380, 16, 0.24 * k);
  // the hips: pulls from the crotch and under the seat
  const [, hy] = CLOTH.hips;
  for (const x of [256, 768]) for (const s of [-1, 1]) for (let i = 0; i < 3; i++) fold(g, x + s * 14, hy + 78 - i * 14, x + s * (108 + 20 * i), hy + 56 - i * 20, 8, 0.24 * k);
  // the pants: from the hip, behind the knee, and the drape over the calf
  const [lx, ly, lw, lh] = CLOTH.leg;
  for (let i = 0; i < 5; i++) fold(g, lx + 20 + i * 100, ly + 30 + 26 * spread(i), lx + 88 + i * 96, ly + 86 + 40 * spread(i * 3), 11, 0.24 * k);
  for (let i = 0; i < 4; i++) {
    const from = 0.55 + 0.12 * spread(i * 5 + 1);
    fold(g, lx + lw * from, ly + lh * (0.57 + 0.055 * i), lx + lw * (from + 0.18 + 0.16 * spread(i)), ly + lh * (0.55 + 0.07 * i), 9, 0.34 * k);
  }
  for (const [u0, v0, u1, v1] of [[0.06, 0.6, 0.24, 0.65], [0.44, 0.66, 0.27, 0.7], [0.1, 0.76, 0.34, 0.74]]) {
    fold(g, lx + lw * u0, ly + lh * v0, lx + lw * u1, ly + lh * v1, 10, 0.24 * k);
  }
  for (let i = 0; i < 14; i++) {
    const x = lx + ((i + 0.5) / 14) * lw;
    fold(g, x, ly + lh - 10, x + 20 * (spread(i) - 0.5), ly + lh - 40 - 36 * spread(i * 5), 8, 0.32 * k);
  }
  // the sleeves
  const [sx, sy, sw, sh] = CLOTH.sleeve;
  for (let i = 0; i < 7; i++) fold(g, sx + (i + 0.3) * (sw / 7), sy + sh * 0.35, sx + (i + 0.9) * (sw / 7), sy + sh * (0.62 + 0.2 * spread(i)), 9, 0.26 * k);
  // compression sleeves crease at the elbow only
  const [ux, uy, uw, uh] = CLOTH.under;
  for (let i = 0; i < 4; i++) fold(g, ux + 12, uy + uh * (0.34 + 0.035 * i), ux + uw * 0.46, uy + uh * (0.35 + 0.03 * i), 5, 0.4 * k);
}

/** The cloth of a team: `k` = canvas px per unit of the sheet. */
export function paintCloth(g: G, team: Team, k: number) {
  g.scale(k, k);
  g.fillStyle = team.cloth;
  g.fillRect(0, 0, SHEET, SHEET);
  // the weave: warp and weft, finer than the eye makes out but for its grain
  if (k >= 1) {
    g.globalAlpha = 0.045;
    g.fillStyle = '#1a1e28';
    for (let i = 0; i < SHEET; i += 3) {
      g.fillRect(i, 0, 1, SHEET);
      g.fillRect(0, i, SHEET, 1);
    }
    g.globalAlpha = 1;
  }

  // pinstripes: whole numbers of them around every tube, so that they close at the seams
  const stripes = ([x, y, w, h]: Region, n: number, px: number) => {
    g.fillStyle = team.stripe;
    g.globalAlpha = 0.78;
    for (let i = 0; i < n; i++) g.fillRect(x + ((i + 0.5) / n) * w - px / 2, y, px, h);
    g.globalAlpha = 1;
  };
  stripes(CLOTH.torso, 36, 2.6);
  stripes(CLOTH.hips, 36, 2.6);
  stripes(CLOTH.leg, 18, 2.7);
  stripes(CLOTH.sleeve, 14, 3.2);

  // the shade the body throws on itself: flanks, under the arms, inside of the legs
  const [tx, ty, tw, th] = CLOTH.torso;
  for (const x of [0, 512, 1024]) soft(g, '#2a2c38', 0.13, x, 250, 74, 190);
  soft(g, '#ffffff', 0.12, 700, 130, 60, 80);
  soft(g, '#ffffff', 0.12, 836, 130, 60, 80);
  const [lx, ly, lw, lh] = CLOTH.leg;
  for (const x of [0, 512]) soft(g, '#2a2c38', 0.15, lx + x, ly + 150, 64, 200);
  // the cloth in its own shade: under the collar, over and under the belt, the tops of the shoulders, behind the knee
  const band = (y0: number, y1: number, alpha: number, down: boolean) => {
    const gr = g.createLinearGradient(0, y0, 0, y1);
    gr.addColorStop(0, `rgba(30, 32, 44, ${down ? alpha : 0})`);
    gr.addColorStop(1, `rgba(30, 32, 44, ${down ? 0 : alpha})`);
    g.fillStyle = gr;
    g.fillRect(0, y0, SHEET, y1 - y0);
  };
  band(ty, ty + 46, 0.22, true);
  band(th - 34, th, 0.2, false);
  const [, hy0] = CLOTH.hips;
  band(hy0, hy0 + 22, 0.24, true);
  band(ly, ly + 26, 0.12, true);
  for (const x of [0.75, 0.25]) for (const s2 of [-1, 1]) soft(g, '#2a2c38', 0.08, tx + tw * x + s2 * 150, ty + 40, 70, 34);
  soft(g, '#2a2c38', 0.16, lx + lw * 0.75, ly + lh * 0.56, 70, 26);
  soft(g, '#2a2c38', 0.16, lx + lw * 0.25 + 512, ly + lh * 0.56, 70, 26);
  folds(g, 1);

  // placket with its buttons, and the seams of the raglan sleeves
  const front = tx + tw * 0.25;
  g.fillStyle = team.trim;
  for (const s of [-1, 1]) g.fillRect(front + s * 9 - 1.8, ty, 3.6, th);
  g.fillStyle = team.accent;
  for (let i = 0; i < 6; i++) blob(g, i % 2 ? '#d9dade' : '#eceef0', 1, front, 84 + i * 62, 3.4, 3.4);
  for (const c of [0.25, 0.75]) {
    for (const s of [-1, 1]) {
      const x = tx + tw * c;
      line(g, team.trim, 3.2, 0.95, [x + s * 74, 0, x + s * 118, 30, x + s * 160, 66, x + s * 196, 106, x + s * 226, 146, x + s * 254, 170]);
    }
  }
  // the seam under the arms
  for (const x of [1, 511, 1022]) line(g, '#1a2030', 1.6, 0.35, [x, 150, x, th]);

  // sleeves: two bands over the hem
  const [sx, sy, sw, sh] = CLOTH.sleeve;
  g.fillStyle = team.trim;
  g.fillRect(sx, sy + sh - 26, sw, 26);
  g.fillStyle = team.accent;
  g.fillRect(sx, sy + sh - 18, sw, 5);

  // belt, loops and buckle
  const [bx, by, bw, bh] = CLOTH.belt;
  g.fillStyle = team.belt;
  g.fillRect(bx, by, bw, bh);
  line(g, '#ffffff', 1.4, 0.22, [bx, by + 5, bx + bw, by + 5]);
  line(g, '#ffffff', 1.4, 0.14, [bx, by + bh - 5, bx + bw, by + bh - 5]);
  for (const u of [0.1, 0.17, 0.33, 0.4, 0.56, 0.66, 0.75, 0.84, 0.94]) {
    g.fillStyle = '#20242e';
    g.fillRect(bx + u * bw - 9, by, 18, bh);
    g.fillStyle = team.cloth;
    g.fillRect(bx + u * bw - 7, by, 14, bh);
  }
  g.fillStyle = '#c9ccd2';
  g.fillRect(front - 25, by + 3, 50, bh - 6);
  g.fillStyle = team.belt;
  g.fillRect(front - 18, by + 10, 36, bh - 20);
  g.fillStyle = '#dfe2e6';
  g.fillRect(front - 3, by + 7, 5, bh - 14);

  // the piping down the outer seam of the pants, back pockets, and the elastic of the hem
  g.fillStyle = team.trim;
  g.fillRect(lx + lw * 0.5 - 6, ly, 12, lh);
  g.fillStyle = team.accent;
  g.fillRect(lx + lw * 0.5 - 1.2, ly, 2.4, lh);
  const [, hy, hw, hh] = CLOTH.hips;
  g.fillStyle = team.trim;
  for (const x of [0, 512, 1024]) g.fillRect(x - 6, hy, 12, hh);
  for (const s of [-1, 1]) line(g, '#1a2030', 1.8, 0.5, [hw * 0.75 + s * 44, hy + 26, hw * 0.75 + s * 128, hy + 23]);
  line(g, '#1a2030', 1.8, 0.4, [hw * 0.75, hy, hw * 0.75, hy + hh]);
  line(g, '#1a2030', 1.8, 0.4, [lx, ly + lh - 7, lx + lw, ly + lh - 7]);

  // compression sleeves, with a sheen along the muscle
  const [ux, uy, uw, uh] = CLOTH.under;
  g.fillStyle = team.trim;
  g.fillRect(ux, uy, uw, uh);
  for (const u of [0.5, 0.86]) soft(g, '#ffffff', 0.09, ux + uw * u, uy + uh * 0.55, 20, uh * 0.4);
  line(g, '#ffffff', 1.6, 0.16, [ux + uw * 0.02, uy, ux + uw * 0.02, uy + uh]);
  // high socks: three bands under the hem of the pants, ribbed below
  const [kx, ky, kw, kh] = CLOTH.sock;
  g.fillStyle = team.trim;
  g.fillRect(kx, ky, kw, kh);
  g.globalAlpha = 0.12;
  g.fillStyle = '#000000';
  for (let i = 0; i < kw; i += 6) g.fillRect(kx + i, ky, 2, kh);
  g.globalAlpha = 1;
  g.fillStyle = team.accent;
  g.fillRect(kx, ky + kh * 0.24, kw, 12);
  g.fillRect(kx, ky + kh * 0.24 + 20, kw, 22);
  g.fillRect(kx, ky + kh * 0.24 + 50, kw, 12);
  // collar
  const [cx, cy, cw, ch] = CLOTH.trim;
  g.fillStyle = team.trim;
  g.fillRect(cx, cy, cw, ch);
  g.fillStyle = team.accent;
  g.fillRect(cx, cy + ch * 0.44, cw, ch * 0.12);
  // the sleeves and the elbow sit on sheets of their own colour: their folds go over it once more
  g.save();
  g.globalAlpha = 1;
  for (let i = 0; i < 4; i++) fold(g, ux + 14, uy + uh * (0.35 + 0.03 * i), ux + uw * 0.46, uy + uh * (0.36 + 0.026 * i), 4, 0.35);
  g.restore();
}

/** The relief of the cloth: mid grey, its folds and its stitching. */
export function paintClothRelief(g: G, k: number) {
  g.scale(k, k);
  g.fillStyle = '#808080';
  g.fillRect(0, 0, SHEET, SHEET);
  // the twill of heavy uniform cloth: too fine to see, but it breaks up the highlights
  if (k >= 0.5) {
    g.globalAlpha = 0.05;
    g.fillStyle = '#000000';
    for (let i = 0; i < SHEET; i += 4) g.fillRect(i, 0, 1.4, SHEET);
    g.fillStyle = '#ffffff';
    for (let i = 2; i < SHEET; i += 4) g.fillRect(0, i, SHEET, 1.4);
    g.globalAlpha = 1;
  }
  folds(g, 1.5);
  const [, by, bw, bh] = CLOTH.belt;
  g.fillStyle = '#707070';
  g.fillRect(0, by, bw, bh);
}

/** Roughness (green) and metal (blue) of the cloth. */
export function paintClothFinish(g: G, k: number) {
  g.scale(k, k);
  const fill = (rough: number, metal: number, [x, y, w, h]: Region) => {
    g.fillStyle = `rgb(0, ${Math.round(rough * 255)}, ${Math.round(metal * 255)})`;
    g.fillRect(x, y, w, h);
  };
  fill(0.84, 0, [0, 0, SHEET, SHEET]);
  fill(0.42, 0, CLOTH.belt);
  fill(0.58, 0, CLOTH.under);
  const [bx, by, bw, bh] = CLOTH.belt;
  fill(0.3, 0.85, [bx + bw * 0.25 - 25, by + 3, 50, bh - 6]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Gear
// ---------------------------------------------------------------------------------------------------------------------

const SKIN = '#cb9874';
const HAIR = '#16110f';

/** The face: painted for the head's own shape, in metres from its middle, so that every feature sits on its relief. */
function paintHead(g: G) {
  const [x0, y0, w, h] = GEAR.head;
  /** a point of the face `x` to his left and `y` up (m), on the sheet */
  const fx = (x: number) => x0 + headU(Math.asin(THREE.MathUtils.clamp(x / 0.086, -1, 1))) * w;
  const fy = (y: number) => y0 + ((HEAD_Y.top - y) / (HEAD_Y.top - HEAD_Y.bottom)) * h;
  const fold2 = (pts: ReadonlyArray<readonly [number, number]>, s: number) => pts.flatMap(([x, y]) => [fx(s * x), fy(y)]);
  const shape = (color: string, alpha: number, pts: ReadonlyArray<readonly [number, number]>, s: number) => {
    const p = fold2(pts, s);
    g.globalAlpha = alpha;
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    g.closePath();
    g.fill();
    g.globalAlpha = 1;
  };
  /** a soft spot, its size in metres */
  const spot = (color: string, alpha: number, x: number, y: number, rx: number, ry: number) =>
    soft(g, color, alpha, fx(x), fy(y), Math.abs(fx(x + rx) - fx(x - rx)) / 2, (ry / (HEAD_Y.top - HEAD_Y.bottom)) * h);

  g.fillStyle = SKIN;
  g.fillRect(x0, y0, w, h);
  // the shade of the brim over the brow, of the jaw and the neck under it
  const down = g.createLinearGradient(0, y0, 0, y0 + h);
  down.addColorStop(0, 'rgba(58, 28, 18, 0.62)');
  down.addColorStop((HEAD_Y.top - 0.018) / 0.23, 'rgba(58, 28, 18, 0.5)');
  down.addColorStop((HEAD_Y.top + 0.012) / 0.23, 'rgba(58, 28, 18, 0.08)');
  down.addColorStop((HEAD_Y.top + 0.075) / 0.23, 'rgba(58, 28, 18, 0)');
  down.addColorStop((HEAD_Y.top + 0.1) / 0.23, 'rgba(58, 28, 18, 0.38)');
  down.addColorStop(1, 'rgba(58, 28, 18, 0.6)');
  g.fillStyle = down;
  g.fillRect(x0, y0, w, h);
  spot('#e2b08a', 0.3, 0, -0.022, 0.007, 0.018);
  for (const s of [-1, 1]) {
    // cheekbone lit, hollow of the cheek and the side of the jaw in shade
    spot('#e0a984', 0.28, s * 0.044, -0.02, 0.018, 0.012);
    spot('#6d3c28', 0.26, s * 0.06, -0.052, 0.014, 0.024);
    // the socket of the eye, deep toward the nose
    spot('#4a2519', 0.42, s * 0.03, 0.006, 0.019, 0.011);
    spot('#4a2519', 0.34, s * 0.0135, 0.004, 0.006, 0.012);
    // the side of the nose
    spot('#6d3c28', 0.3, s * 0.0125, -0.022, 0.005, 0.016);
  }
  // beard shadow
  spot('#4b3a35', 0.2, 0, -0.08, 0.04, 0.024);
  for (const s of [-1, 1]) {
    // the jaw turning under, the bowl of the ear and the shade behind it, the side of the neck
    spot('#5a2f20', 0.24, s * 0.066, -0.078, 0.02, 0.012);
    spot('#6d3c28', 0.3, s * 0.08, -0.012, 0.008, 0.02);
    spot('#d9a07a', 0.22, s * 0.083, -0.006, 0.004, 0.014);
    spot('#4a2519', 0.22, s * 0.086, -0.04, 0.012, 0.03);
  }

  for (const s of [-1, 1]) {
    // the eye: a narrow almond under a heavy lid, no white rim around the iris
    shape('#b9ada3', 0.95,[[0.0185, -0.0005], [0.024, 0.0042], [0.031, 0.0056], [0.038, 0.0044], [0.0435, 0.0012], [0.037, -0.0022], [0.029, -0.0034], [0.0225, -0.0026]], s);
    blob(g, '#2a1a12', 1, fx(s * 0.031), fy(0.0014), Math.abs(fx(s * 0.031 + 0.0046) - fx(s * 0.031)), (0.0046 / 0.23) * h);
    blob(g, '#070504', 1, fx(s * 0.031), fy(0.0014), Math.abs(fx(s * 0.031 + 0.0022) - fx(s * 0.031)), (0.0022 / 0.23) * h);
    // the shade of the lid over the top of it, the lash line, the fold over it, the lower lid
    shape('#2b1710', 0.62, [[0.0185, 0.0004], [0.024, 0.0046], [0.031, 0.006], [0.038, 0.0048], [0.0435, 0.0014], [0.037, 0.0026], [0.031, 0.0032], [0.024, 0.0022]], s);
    line(g, '#1a0e0a', 3.2, 0.95, fold2([[0.0175, -0.0008], [0.024, 0.0046], [0.031, 0.0061], [0.038, 0.0049], [0.0455, 0.0008]], s));
    line(g, '#5a2f20', 2, 0.6, fold2([[0.0195, 0.0062], [0.03, 0.0098], [0.043, 0.0062]], s));
    line(g, '#6b3a29', 1.8, 0.5, fold2([[0.021, -0.0042], [0.03, -0.0056], [0.04, -0.0036]], s));
    // the brow: low, straight, thick at the nose and fine at the temple
    shape('#1b120e', 0.92, [[0.0125, 0.0112], [0.0135, 0.0172], [0.028, 0.0204], [0.042, 0.019], [0.0525, 0.012], [0.041, 0.0152], [0.027, 0.0146]], s);
    // wing of the nose, nostril, the fold down to the mouth
    line(g, '#6b3a29', 3, 0.24, fold2([[0.0125, -0.0255], [0.0165, -0.031], [0.0135, -0.037]], s));
    blob(g, '#2c130d', 0.8, fx(s * 0.0068), fy(-0.0382), Math.abs(fx(0.0036) - fx(0)), 3.2);
    line(g, '#6b3a29', 4, 0.1, fold2([[0.0175, -0.035], [0.0255, -0.047], [0.029, -0.06]], s));
    // corner of the mouth
    blob(g, '#3a1b13', 0.6, fx(s * 0.0232), fy(-0.0596), 3.4, 2.4);
  }
  // the mouth: closed, level, the lips hardly redder than the skin
  const lips = (pts: ReadonlyArray<readonly [number, number]>, color: string, alpha: number) => shape(color, alpha, pts, 1);
  lips([[-0.0225, -0.0592], [-0.008, -0.0546], [0, -0.0556], [0.008, -0.0546], [0.0225, -0.0592]], '#955140', 0.75);
  lips([[-0.0215, -0.0594], [-0.009, -0.0662], [0.009, -0.0662], [0.0215, -0.0594]], '#a8604b', 0.7);
  line(g, '#3c1a12', 3, 0.9, fold2([[-0.0235, -0.0596], [-0.009, -0.0588], [0, -0.0594], [0.009, -0.0588], [0.0235, -0.0596]], 1));
  spot('#5a2f20', 0.34, 0, -0.0705, 0.013, 0.0032);
  spot('#5a2f20', 0.22, 0, -0.046, 0.0035, 0.006);

  // short black hair: temples, over the ears, cropped at the nape
  const n = 64;
  g.fillStyle = HAIR;
  g.beginPath();
  g.moveTo(x0, y0);
  for (let i = 0; i <= n; i++) g.lineTo(x0 + (i / n) * w, fy(hairline(headTheta(i / n))));
  g.lineTo(x0 + w, y0);
  g.closePath();
  g.fill();
  // its edge is not cut with a ruler, and it has a grain
  for (let i = 0; i < 220; i++) {
    const u = (i + 0.5) / 220;
    const theta = headTheta(u);
    if (Math.abs(theta) < 1.05) continue;
    const y = fy(hairline(theta));
    line(g, HAIR, 1.8, 0.55, [x0 + u * w, y - 6, x0 + u * w + 1.5 * (spread(i) - 0.5), y + 3 + 10 * spread(i * 3)]);
    const up = y0 + (y - y0) * (0.35 + 0.6 * spread(i * 7));
    line(g, '#5a5048', 1.6, 0.3, [x0 + u * w, up, x0 + u * w + 2, Math.min(y, up + 24)]);
  }
}

function paintLeather(g: G) {
  for (const region of [GEAR.palm, GEAR.back]) {
    const [x, y, w, h] = region;
    const palm = region === GEAR.palm;
    g.fillStyle = palm ? '#8a4c20' : '#7a4018';
    g.fillRect(x, y, w, h);
    // oiled leather: lighter where it is rubbed, darker where the ball lands
    for (let i = 0; i < 26; i++) {
      soft(g, i % 3 ? '#4c240c' : '#b9702f', 0.16, x + 20 + spread(i) * (w - 40), y + 20 + spread(i * 5 + 2) * (h - 40), 14 + 20 * spread(i * 3), 10 + 14 * spread(i * 7), i);
    }
    // the pebble of the hide: tiny pits, dark, each with a lit rim
    for (let i = 0; i < 900; i++) {
      const px = x + spread(i * 3 + 1) * w;
      const py = y + spread(i * 7 + 2) * h;
      blob(g, '#2a1105', 0.22, px, py, 1.6, 1.3);
      blob(g, '#c88a4c', 0.1, px + 1, py - 1, 1.1, 0.9);
    }
    const cx = x + w / 2;
    const cy = y + h / 2;
    if (palm) soft(g, '#35180a', 0.6, cx + 4, cy + 16, 62, 58);
    // the stalls of the fingers fan out from the heel, a seam with its stitches between each two
    for (const a of [-0.56, -0.24, 0.05, 0.33]) {
      const from = palm ? 62 : 26;
      const p = [cx + Math.sin(a) * from, cy + 22 - Math.cos(a) * from, cx + Math.sin(a) * 138, cy + 22 - Math.cos(a) * 138];
      line(g, '#2c1307', 6, 0.85, p);
      line(g, '#d99a58', 1.8, 0.7, [p[0] + 5, p[1], p[2] + 5, p[3]]);
      line(g, '#d99a58', 1.8, 0.7, [p[0] - 5, p[1], p[2] - 5, p[3]]);
    }
    // the web between the thumb and the first finger: an H of leather with its laces
    const [wx, wy] = [cx + 82, cy - 62];
    blob(g, '#1f0d05', 0.92, wx, wy, 38, 48, 0.62);
    for (const d of [-20, 0, 20]) line(g, '#8f5122', 9, 1, [wx + d - 24, wy - 38 + d * 0.4, wx + d + 24, wy + 38 + d * 0.4]);
    for (const d of [-24, 4, 28]) line(g, '#8f5122', 8, 1, [wx - 30 + d * 0.5, wy + 20 + d, wx + 34 + d * 0.5, wy - 26 + d]);
    // rawhide laces around the edge
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2;
      const r = 112;
      line(g, i % 2 ? '#2a1206' : '#d09a5c', 3.4, 0.85, [cx + Math.cos(a) * r, cy + Math.sin(a) * r, cx + Math.cos(a + 0.05) * (r + 13), cy + Math.sin(a + 0.05) * (r + 13)]);
    }
    if (!palm) {
      // the strap over the wrist and its label
      g.fillStyle = '#4c260f';
      g.fillRect(cx - 74, cy + 62, 148, 22);
      line(g, '#c98a48', 1.6, 0.8, [cx - 72, cy + 65, cx + 72, cy + 65]);
      line(g, '#c98a48', 1.6, 0.8, [cx - 72, cy + 81, cx + 72, cy + 81]);
      blob(g, '#c9a24a', 1, cx, cy + 73, 15, 7);
    }
  }
}

/** Letters or figures with an edge around them and a second one around that. */
function sew(g: G, text: string, [x, y, w, h]: Region, font: number, fill: string, edge: string, outer: string, style = '') {
  g.font = `${style} 900 ${font}px "Arial Black", Impact, sans-serif`.trim();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  const cx = x + w / 2;
  const cy = y + h / 2 + font * 0.04;
  // never wider than its place, whatever font the device has
  const most = w * 0.84;
  g.strokeStyle = outer;
  g.lineWidth = font * 0.17;
  g.strokeText(text, cx, cy, most);
  g.strokeStyle = edge;
  g.lineWidth = font * 0.1;
  g.strokeText(text, cx, cy, most);
  g.fillStyle = fill;
  g.fillText(text, cx, cy, most);
}

/** Cap or helmet, visor, shoes, gloves and lettering of a team. `helmet` = a hard shell with vents and an ear hole. */
export function paintGear(g: G, team: Team, k: number, helmet: boolean) {
  g.scale(k, k);
  paintHead(g);

  const [cx, cy, cw, ch] = GEAR.crown;
  g.fillStyle = team.shell;
  g.fillRect(cx, cy, cw, ch);
  if (helmet) {
    // the ridges of the shell, the vents at the back, the hole over the ear on both sides (the flap covers one of them)
    for (const u of [0.13, 0.37]) line(g, '#3c050b', 3, 0.5, [cx + u * cw, cy, cx + u * cw, cy + ch * 0.55]);
    for (const u of [0.64, 0.7, 0.8, 0.86]) blob(g, '#160205', 0.95, cx + u * cw, cy + ch * 0.42, 6, 17, u < 0.75 ? 0.25 : -0.25);
    line(g, '#e6c263', 3, 0.9, [cx + 0.6 * cw, cy + ch * 0.6, cx + 0.9 * cw, cy + ch * 0.6]);
    blob(g, '#c23a45', 0.7, cx + 0.5 * cw, cy + ch * 0.79, 20, 20);
    blob(g, '#0c0304', 1, cx + 0.5 * cw, cy + ch * 0.79, 15, 15);
    // a lit edge beside each ridge, the deeper colour of the shell toward its rim, the rolled edge over the ear flap
    for (const u of [0.13, 0.37]) line(g, '#ff8a90', 2, 0.22, [cx + u * cw + 4, cy, cx + u * cw + 4, cy + ch * 0.55]);
    const deep = g.createLinearGradient(0, cy, 0, cy + ch);
    deep.addColorStop(0, 'rgba(255, 255, 255, 0.06)');
    deep.addColorStop(0.45, 'rgba(0, 0, 0, 0)');
    deep.addColorStop(1, 'rgba(40, 0, 6, 0.3)');
    g.fillStyle = deep;
    g.fillRect(cx, cy, cw, ch);
    line(g, '#2a0408', 3, 0.55, [cx, cy + ch * 0.96, cx + cw, cy + ch * 0.96]);
    for (const u of [0.42, 0.58]) soft(g, '#1c0205', 0.25, cx + u * cw, cy + ch * 0.86, 26, 12);
  } else {
    // six panels: a seam with a stitch on either side, eyelets, and the sweat band along the rim
    for (let i = 0; i < 6; i++) {
      const x = cx + ((i / 6 + 0.25) % 1) * cw;
      line(g, '#05080f', 2.6, 0.75, [x, cy, x, cy + ch]);
      for (const d of [-5, 5]) line(g, '#5d6c92', 1.2, 0.5, [x + d, cy, x + d, cy + ch]);
      const e = cx + (((i + 0.5) / 6 + 0.25) % 1) * cw;
      blob(g, '#4b5a80', 0.9, e, cy + ch * 0.42, 5, 5);
      blob(g, '#04060b', 1, e, cy + ch * 0.42, 2.6, 2.6);
    }
    g.fillStyle = 'rgba(0, 0, 0, 0.35)';
    g.fillRect(cx, cy + ch * 0.93, cw, ch * 0.07);
  }

  const [vx, vy, vw, vh] = GEAR.visor;
  g.fillStyle = team.shell;
  g.fillRect(vx, vy, vw, vh);
  if (!helmet) for (let i = 1; i < 6; i++) line(g, '#6677a0', 1.2, 0.4, [vx, vy + (i / 6) * vh, vx + vw, vy + (i / 6) * vh]);
  const [ox, oy, ow, oh] = GEAR.visorUnder;
  g.fillStyle = '#12141a';
  g.fillRect(ox, oy, ow, oh);
  const [ix, iy, iw, ih] = GEAR.lining;
  g.fillStyle = '#141416';
  g.fillRect(ix, iy, iw, ih);

  // spikes: a dark upper with the team's stripes, laces and a white edge to the sole
  const [sx, sy, sw, sh] = GEAR.shoe;
  g.fillStyle = '#14161c';
  g.fillRect(sx, sy, sw, sh);
  for (const u of [0.24, 0.76]) {
    for (const d of [-0.05, 0, 0.05]) line(g, '#eceef0', 6, 0.95, [sx + (u + (u < 0.5 ? 0.09 : -0.09)) * sw, sy + (0.42 + d) * sh * 1.2, sx + (u < 0.5 ? 0.06 : 0.94) * sw, sy + (0.5 + d) * sh * 1.2]);
  }
  for (let i = 0; i < 5; i++) line(g, '#d5d8dc', 3, 0.9, [sx + 0.43 * sw, sy + (0.42 + i * 0.055) * sh, sx + 0.57 * sw, sy + (0.42 + i * 0.055) * sh]);
  g.fillStyle = team.trim;
  g.fillRect(sx, sy, sw, sh * 0.1);
  const [px, py, pw, ph] = GEAR.sole;
  g.fillStyle = '#e4e6e8';
  g.fillRect(px, py, pw, ph);
  g.fillStyle = '#17181c';
  g.fillRect(px, py + ph * 0.55, pw, ph * 0.45);

  const [kx, ky, kw, kh] = GEAR.skin;
  g.fillStyle = SKIN;
  g.fillRect(kx, ky, kw, kh);
  g.fillStyle = 'rgba(86, 42, 26, 0.35)';
  g.fillRect(kx, ky + kh * 0.7, kw, kh * 0.3);

  paintLeather(g);

  // batting gloves: white leather, the team's panel over the knuckles, a black cuff
  const [gx, gy, gw, gh] = GEAR.grip;
  g.fillStyle = '#e6e3db';
  g.fillRect(gx, gy, gw, gh);
  g.fillStyle = team.trim;
  g.fillRect(gx, gy + gh * 0.5, gw, gh * 0.25);
  for (let i = 0; i < 8; i++) line(g, '#f3efe6', 3, 0.7, [gx + (i / 8) * gw, gy + gh * 0.52, gx + ((i + 0.6) / 8) * gw, gy + gh * 0.73]);
  g.fillStyle = '#121214';
  g.fillRect(gx, gy + gh * 0.75, gw, gh * 0.25);
  line(g, '#e8e8e8', 3, 0.85, [gx, gy + gh * 0.86, gx + gw * 0.55, gy + gh * 0.86]);
  // each finger, knuckle to tip: the team's leather to the second joint, creases, a seam along its sides
  for (let i = 0; i < 4; i++) {
    const [y, tall] = [gy + (0.02 + 0.08 * i) * gh, 0.075 * gh];
    g.fillStyle = team.trim;
    g.fillRect(gx, y, gw * 0.3, tall);
    g.fillStyle = '#f3efe6';
    g.fillRect(gx + gw * 0.3, y, 3, tall);
    g.fillStyle = 'rgba(52, 40, 40, 0.3)';
    for (const u of [0.5, 0.53, 0.72, 0.75]) g.fillRect(gx + gw * u, y, 3, tall);
    g.fillStyle = 'rgba(52, 40, 40, 0.42)';
    for (const v of [0, 0.5]) g.fillRect(gx, y + v * tall - 1, gw, 3);
  }

  // lettering: see-through around it
  for (const [x, y, w, h] of [GEAR.word, GEAR.emblem, GEAR.number, GEAR.roster]) g.clearRect(x, y, w, h);
  sew(g, team.word, GEAR.word, 136, team.letter, '#f4f3ee', team.letter, 'italic');
  sew(g, 'L', GEAR.emblem, 96, '#f6f4ec', '#d8a93a', '#0a0d16');
  sew(g, team.number, GEAR.number, 210, team.letter, '#f4f3ee', team.letter);
  const [rx, ry] = GEAR.roster;
  ROSTER.forEach((n, i) => sew(g, n, [rx + (i % 4) * 128, ry + Math.floor(i / 4) * 128, 128, 128], 100, team.letter, '#f4f3ee', team.letter));
}

/** Clear coat (red), roughness (green) and metal (blue) of the gear. */
export function paintGearFinish(g: G, k: number, helmet: boolean) {
  g.scale(k, k);
  const fill = (rough: number, metal: number, [x, y, w, h]: Region, coat = 0) => {
    g.fillStyle = `rgb(${Math.round(coat * 255)}, ${Math.round(rough * 255)}, ${Math.round(metal * 255)})`;
    g.fillRect(x, y, w, h);
  };
  fill(0.8, 0, [0, 0, SHEET, SHEET]);
  fill(0.58, 0, GEAR.head);
  fill(0.58, 0, GEAR.skin);
  fill(helmet ? 0.3 : 0.82, helmet ? 0.08 : 0, GEAR.crown, helmet ? 1 : 0);
  fill(helmet ? 0.3 : 0.82, helmet ? 0.08 : 0, GEAR.visor, helmet ? 1 : 0);
  if (helmet) {
    // the vents and the ear hole are open, not lacquered
    const [cx, cy, cw, ch] = GEAR.crown;
    for (const u of [0.64, 0.7, 0.8, 0.86]) fill(0.9, 0, [cx + u * cw - 8, cy + ch * 0.42 - 18, 16, 36]);
    fill(0.9, 0, [cx + 0.5 * cw - 16, cy + ch * 0.79 - 16, 32, 32]);
  }
  fill(0.38, 0, GEAR.shoe, 0.45);
  fill(0.55, 0, GEAR.sole);
  fill(0.46, 0, GEAR.palm);
  fill(0.5, 0, GEAR.back);
  fill(0.52, 0, GEAR.grip);
}

/** The bat, knob at the bottom of the canvas: maple grain, a stained barrel, the brand, the taped handle. */
export function paintBat(g: G, w: number, h: number) {
  /** canvas y of a height along the bat, 0 = knob, 1 = tip */
  const at = (t: number) => h * (1 - t);
  const wood = g.createLinearGradient(0, 0, 0, h);
  wood.addColorStop(0, '#6a3315');
  wood.addColorStop(0.34, '#7d4019');
  wood.addColorStop(0.5, '#c58b4a');
  wood.addColorStop(1, '#d09a58');
  g.fillStyle = wood;
  g.fillRect(0, 0, w, h);
  // the grain runs the length of the bat, drawn out into flames
  for (let i = 0; i < 46; i++) {
    const x = spread(i) * w;
    const sway = 5 + 9 * spread(i * 3);
    const y0 = spread(i * 7) * h * 0.4;
    const y1 = h * (0.6 + 0.4 * spread(i * 11));
    g.globalAlpha = 0.16 + 0.2 * spread(i * 5);
    g.strokeStyle = i % 4 ? '#3f1c0a' : '#f0c78a';
    g.lineWidth = 1 + 2 * spread(i * 13);
    g.beginPath();
    g.moveTo(x, y0);
    g.bezierCurveTo(x + sway, y0 + (y1 - y0) * 0.33, x - sway, y0 + (y1 - y0) * 0.66, x + sway * 0.4, y1);
    g.stroke();
  }
  g.globalAlpha = 1;
  // the flame figure of the maple on the barrel: nested arches of dark late wood, sharp at their tips
  for (let i = 0; i < 9; i++) {
    const x = (spread(i * 17 + 3) * 0.9 + 0.05) * w;
    const tip = h * (0.04 + 0.34 * spread(i * 5 + 1));
    for (let j = 0; j < 4; j++) {
      const half = 6 + j * 7;
      g.globalAlpha = 0.16 - j * 0.03;
      g.strokeStyle = '#4a220c';
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(x - half, tip + 90 + j * 26);
      g.quadraticCurveTo(x - half * 0.4, tip + j * 10, x, tip + j * 9);
      g.quadraticCurveTo(x + half * 0.4, tip + j * 10, x + half, tip + 90 + j * 26);
      g.stroke();
    }
  }
  // the sheen of the lacquer along the barrel
  const sheen = g.createLinearGradient(0, 0, w, 0);
  sheen.addColorStop(0, 'rgba(255, 236, 200, 0)');
  sheen.addColorStop(0.3, 'rgba(255, 236, 200, 0.07)');
  sheen.addColorStop(0.36, 'rgba(255, 236, 200, 0)');
  g.globalAlpha = 1;
  g.fillStyle = sheen;
  g.fillRect(0, 0, w, at(0.5));
  // the brand over the taper: a black band between two of silver
  g.fillStyle = '#101012';
  g.fillRect(0, at(0.56), w, h * 0.05);
  g.fillStyle = '#c4c8ce';
  g.fillRect(0, at(0.565), w, h * 0.004);
  g.fillRect(0, at(0.512), w, h * 0.004);
  for (const x of [0.25, 0.75]) sew(g, 'LAB', [w * x - 60, at(0.56), 120, h * 0.05], 34, '#e6c263', '#101012', '#101012');
  // the tape: black, cut in diamonds
  const top = at(0.325);
  g.fillStyle = '#19191c';
  g.fillRect(0, top, w, at(0.03) - top);
  g.save();
  g.beginPath();
  g.rect(0, top, w, at(0.03) - top);
  g.clip();
  for (let i = -12; i < 34; i++) {
    for (const s of [-1, 1]) line(g, '#4a4a50', 1.6, 0.75, [0, top + i * 16, w, top + i * 16 + s * w * 0.5]);
  }
  g.restore();
  g.fillStyle = '#c4c8ce';
  g.fillRect(0, top - 3, w, 5);
}

export function paintBatFinish(g: G, w: number, h: number) {
  // satin lacquer on the wood, gloss on the brand, matte tape
  g.fillStyle = 'rgb(0, 70, 0)';
  g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgb(0, 70, 150)';
  g.fillRect(0, h * 0.44, w, h * 0.05);
  g.fillStyle = 'rgb(0, 225, 0)';
  g.fillRect(0, h * 0.675, w, h * 0.295);
}
