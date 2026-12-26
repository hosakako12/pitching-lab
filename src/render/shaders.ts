import * as THREE from 'three';

const NOISE3 = /* glsl */ `
float h31(vec3 p){ p = fract(p*.1031); p += dot(p, p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float vn3(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x), mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x), mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z);
}
// distance to the nearest feature point: leather pebbles, skin follicles
float cell3(vec3 p){
  vec3 i = floor(p), f = fract(p); float d = 1.;
  for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) for(int z=-1;z<=1;z++){
    vec3 g = vec3(x,y,z); vec3 o = vec3(h31(i+g), h31(i+g+19.7), h31(i+g+47.3));
    vec3 r = g + o - f; d = min(d, dot(r,r));
  }
  return sqrt(d);
}
vec3 bumpN(vec3 N, vec3 vp, float h, float k){
  vec3 sx = dFdx(vp), sy = dFdy(vp);
  vec3 r1 = cross(sy, N), r2 = cross(N, sx);
  float det = dot(sx, r1);
  vec3 g = sign(det) * (dFdx(h)*r1 + dFdy(h)*r2) * k;
  return normalize(abs(det)*N - g);
}
`;

/** Shared, view-space description of what touches what. Drives analytic contact occlusion. */
export interface ContactUniforms {
  /** xyz = ball centre (view space), w = radius */
  uBall: { value: THREE.Vector4 };
  /** distal phalanx segments a -> b (view space) */
  uSegA: { value: THREE.Vector3[] };
  uSegB: { value: THREE.Vector3[] };
  /** fingerprint left on the leather: ball-space direction, w = intensity */
  uMark: { value: THREE.Vector4[] };
  uAccent: { value: THREE.Color };
}

export function createContactUniforms(): ContactUniforms {
  const vs = () => Array.from({ length: 5 }, () => new THREE.Vector3(0, 0, 10));
  return {
    uBall: { value: new THREE.Vector4(0, 0, 10, 0.0366) },
    uSegA: { value: vs() },
    uSegB: { value: vs() },
    uMark: { value: Array.from({ length: 5 }, () => new THREE.Vector4(0, 1, 0, 0)) },
    uAccent: { value: new THREE.Color('#ff5a3c') },
  };
}

/**
 * Skin: baked albedo / normal / roughness from Blender + three things only a shader can add —
 * wrapped, red-shifted diffusion at the terminator, follicle-scale relief that never repeats,
 * and occlusion from the ball resting on the fingers.
 */
export function createSkinMaterial(src: THREE.MeshStandardMaterial, u: ContactUniforms, keyDir: { value: THREE.Vector3 }) {
  const m = new THREE.MeshPhysicalMaterial({
    map: src.map,
    normalMap: src.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: src.roughnessMap,
    roughness: 1.0,
    metalness: 0,
    specularIntensity: 0.62,
    sheen: 0.18,
    sheenRoughness: 0.45,
    sheenColor: new THREE.Color(0.9, 0.55, 0.42),
  });
  for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) t.anisotropy = 8;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, { uKeyV: keyDir });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position * 1000.0;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRest; uniform vec4 uBall; uniform vec3 uKeyV;
        ${NOISE3}
        float ballOcc(vec3 p, vec3 n){
          vec3 d = uBall.xyz - p; float l2 = max(dot(d,d), uBall.w*uBall.w); float l = sqrt(l2);
          float s = clamp(.5*(dot(n,d)/l + .35)/.675, 0., 1.);
          return 1. - .82*s*(uBall.w*uBall.w)/l2;
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          float px = max(length(dFdx(vRest)), length(dFdy(vRest)));
          float fade = 1. - smoothstep(.10, .34, px);
          if (fade > .001) {
            float nailMask = smoothstep(.30, .40, texture2D(roughnessMap, vRoughnessMapUv).g);
            float pore = smoothstep(.0, .55, cell3(vRest*1.25)) + .45*vn3(vRest*3.1);
            normal = bumpN(normal, -vViewPosition, pore, .000030*fade*nailMask);   // the baked map carries most of it
          }
        }`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          float occ = ballOcc(-vViewPosition, normal);
          float nl = dot(normal, uKeyV);
          vec3 w = vec3(.42, .15, .08);
          vec3 wrap = clamp((nl + w)/(1.+w), 0., 1.) - clamp(nl, 0., 1.);
          reflectedLight.directDiffuse += diffuseColor.rgb * wrap * vec3(1., .93, .86) * .62;
          // light bleeding through thin edges
          float rim = pow(1. - clamp(dot(normal, normalize(vViewPosition)), 0., 1.), 3.);
          reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1., .30, .18) * rim * .10;
          vec3 tint = mix(vec3(occ), vec3(1.), vec3(.22, .05, .02));
          reflectedLight.indirectDiffuse *= tint;
          reflectedLight.directDiffuse *= mix(vec3(1.), tint, .55);
          reflectedLight.indirectSpecular *= occ*occ;
          sheenSpecularIndirect *= occ;
        }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `// the forearm dissolves into the dark of the studio
        outgoingLight *= smoothstep(-245., -95., vRest.y);
        #include <opaque_fragment>`,
      );
  };
  return m;
}

const BALL_COMMON = /* glsl */ `
  uniform vec3 uSegA[5]; uniform vec3 uSegB[5]; uniform vec4 uMark[5]; uniform vec3 uAccent;
  varying vec3 vObj;
  ${NOISE3}
  float fingerOcc(vec3 p, vec3 n){
    float o = 1.;
    for (int i=0;i<5;i++){
      vec3 ab = uSegB[i]-uSegA[i]; vec3 ap = p-uSegA[i];
      float t = clamp(dot(ap,ab)/max(dot(ab,ab),1e-8), 0., 1.);
      vec3 c = uSegA[i]+ab*t-p; float d = length(c);
      float facing = clamp(dot(n, c)/max(d,1e-5)*.7+.3, 0., 1.);
      o *= 1. - .80*facing*exp(-max(d-.0075, 0.)/.0052);
    }
    return o;
  }
`;

/** Full-grain leather: geometry carries welt, gap and stitch holes; the shader adds pebble grain and wear. */
export function createLeatherMaterial(u: ContactUniforms) {
  const m = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0.80, 0.765, 0.70),
    roughness: 0.52,
    specularIntensity: 0.55,
    clearcoat: 0.10,
    clearcoatRoughness: 0.55,
    vertexColors: true,
  });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${BALL_COMMON}`)
      .replace(
        '#include <color_fragment>',
        `float cav = vColor.r;
        {
          vec3 q = vObj;
          float mott = vn3(q*5.)*.6 + vn3(q*13.)*.4;
          diffuseColor.rgb *= mix(vec3(.90,.865,.80), vec3(1.05,1.04,1.02), mott);
          float dirt = smoothstep(.62,.95, vn3(q*3.1+7.)*.7+vn3(q*22.)*.3);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb*vec3(.80,.70,.58), dirt*.35);
          diffuseColor.rgb *= mix(vec3(.30,.20,.15), vec3(1.), smoothstep(.05, 1., cav));
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          float px = max(length(dFdx(vObj)), length(dFdy(vObj)));
          float fade = 1. - smoothstep(.006, .022, px);
          if (fade > .001) {
            float g = smoothstep(.05,.62, cell3(vObj*46.)) + .35*vn3(vObj*150.) + .9*vn3(vObj*17.);
            normal = bumpN(normal, -vViewPosition, g, .000085*fade);
          }
        }`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          float occ = fingerOcc(-vViewPosition, normal);
          float a = occ*mix(.35, 1., cav);
          reflectedLight.indirectDiffuse *= mix(vec3(a), vec3(1.), vec3(.10,.04,.02));
          reflectedLight.indirectSpecular *= a;
          reflectedLight.directDiffuse *= mix(1., occ, .6)*mix(.55, 1., cav);
          reflectedLight.directSpecular *= a;
        }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{
          // fingerprint trace: a thin contour + faint fill where a finger just pulled the seam
          vec3 q = normalize(vObj);
          for (int i=0;i<5;i++){
            if (uMark[i].w < .004) continue;
            float r = acos(clamp(dot(q, uMark[i].xyz), -1., 1.))*36.6;
            float w = fwidth(r);
            float ring = 1. - smoothstep(.16, .16+1.4*w, abs(r - 6.2));
            float fill = smoothstep(6.2, 0., r);
            outgoingLight += uAccent * uMark[i].w * (ring*1.1 + fill*.16);
          }
        }
        #include <opaque_fragment>`,
      );
  };
  return m;
}

/** Waxed cotton: three-ply twist along each stitch, fuzz at grazing angles. */
export function createThreadMaterial(u: ContactUniforms) {
  const m = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0.56, 0.012, 0.020),
    roughness: 0.58,
    specularIntensity: 0.5,
    sheen: 0.6,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color(0.55, 0.06, 0.05),
    vertexColors: true,
  });
  m.defines = { ...m.defines, USE_UV: '' };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${BALL_COMMON}`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        float ply;
        {
          float ph = vUv.x*5.5 + vUv.y*2.;
          ply = abs(sin(ph*3.14159265));
          float fade = 1. - smoothstep(.12, .45, fwidth(ph));
          float fibre = vn3(vec3(vUv.x*22. - vUv.y*9., vUv.y*30., 1.));
          normal = bumpN(normal, -vViewPosition, sqrt(ply) + .22*fibre, .00016*fade);
          ply = mix(1., mix(.52, 1.08, sqrt(ply)), fade);
        }`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          float occ = fingerOcc(-vViewPosition, normal);
          reflectedLight.indirectDiffuse *= occ*ply;
          reflectedLight.directDiffuse *= mix(1., occ, .6)*ply;
          reflectedLight.indirectSpecular *= occ*ply;
        }`,
      );
  };
  return m;
}

/** Oiled mitt leather: colour and occlusion are baked per vertex, the shader adds grain and the pocket's sheen. */
export function createMittMaterial() {
  const m = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.5,
    specularIntensity: 0.6,
    clearcoat: 0.18,
    clearcoatRoughness: 0.42,
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position * 1000.0;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vObj;\n${NOISE3}`)
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(.56, .43, smoothstep(.10, .34, vColor.r)) + .10*(vn3(vObj*.09) - .5);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          float px = max(length(dFdx(vObj)), length(dFdy(vObj)));
          float fade = 1. - smoothstep(.5, 1.6, px);
          if (fade > .001) normal = bumpN(normal, -vViewPosition, smoothstep(.05, .62, cell3(vObj*.55)), .00016*fade);
        }`,
      );
  };
  return m;
}

/** Camera-facing ribbon with tapering alpha: motion arcs, flight path. */
export class Ribbon {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly n: number;
  private readonly p: Float32Array;
  private readonly d: Float32Array;

  constructor(n: number, color: THREE.ColorRepresentation, width: number, gain = 1, depthTest = true) {
    this.n = n;
    this.p = new Float32Array(n * 6);
    this.d = new Float32Array(n * 6);
    const a = new Float32Array(n * 4);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      a.set([i / (n - 1), -1, i / (n - 1), 1], i * 4);
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    g.setAttribute('dir', new THREE.BufferAttribute(this.d, 3));
    g.setAttribute('ts', new THREE.BufferAttribute(a, 2));
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: {
        uC: { value: new THREE.Color(color) }, uW: { value: width }, uA: { value: gain },
        uHead: { value: 1 }, uFlat: { value: 0 },
        /** extra half width per metre of depth: a constant width on screen */
        uPx: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 dir; attribute vec2 ts; uniform float uW, uFlat, uPx; varying vec2 v;
        void main(){
          vec4 mv = modelViewMatrix*vec4(position,1.);
          vec3 d = (modelViewMatrix*vec4(dir,0.)).xyz;
          vec3 s = cross(d, mv.xyz); float l = length(s);
          mv.xyz += (l > 1e-9 ? s/l : vec3(0.)) * ts.y * (uW + uPx*abs(mv.z)) * mix(mix(.25, 1., ts.x), 1., uFlat);
          v = ts; gl_Position = projectionMatrix*mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 v; uniform vec3 uC; uniform float uA, uHead, uFlat;
        void main(){
          float e = 1. - v.y*v.y; float along = mix(v.x*v.x, 1. - .75*v.x, uFlat);
          float a = e*along*uA*step(v.x, uHead);
          gl_FragColor = vec4(uC*a, a);
        }`,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  /** fill(i, u, out) supplies the i-th point, u in 0..1 from tail to head */
  update(fill: (i: number, u: number, out: THREE.Vector3) => void) {
    const v = Ribbon.tmp;
    for (let i = 0; i < this.n; i++) {
      fill(i, i / (this.n - 1), v);
      this.p.set([v.x, v.y, v.z, v.x, v.y, v.z], i * 6);
    }
    for (let i = 0; i < this.n; i++) {
      const a = Math.max(0, i - 1) * 6;
      const b = Math.min(this.n - 1, i + 1) * 6;
      const x = this.p[b] - this.p[a];
      const y = this.p[b + 1] - this.p[a + 1];
      const z = this.p[b + 2] - this.p[a + 2];
      this.d.set([x, y, z, x, y, z], i * 6);
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.dir.needsUpdate = true;
  }

  private static readonly tmp = new THREE.Vector3();

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Hairline vector with a small solid head. */
export class HairArrow {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshBasicMaterial;
  private readonly shaft: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly r: number;
  private static readonly up = new THREE.Vector3(0, 1, 0);

  constructor(color: THREE.ColorRepresentation, r = 0.00034, depthTest = false) {
    this.r = r;
    this.material = new THREE.MeshBasicMaterial({ color, transparent: true, depthTest, depthWrite: false });
    const c = new THREE.CylinderGeometry(1, 1, 1, 8);
    c.translate(0, 0.5, 0);
    const k = new THREE.ConeGeometry(1, 1, 18);
    k.translate(0, 0.5, 0);
    this.shaft = new THREE.Mesh(c, this.material);
    this.head = new THREE.Mesh(k, this.material);
    this.group.add(this.shaft, this.head);
    this.group.renderOrder = 20;
    this.shaft.renderOrder = this.head.renderOrder = 20;
  }

  set(origin: THREE.Vector3, dir: THREE.Vector3, length: number, opacity: number) {
    this.group.visible = opacity > 0.01 && length > this.r * 14;
    if (!this.group.visible) return;
    const h = Math.min(length * 0.4, this.r * 13);
    this.group.position.copy(origin);
    this.group.quaternion.setFromUnitVectors(HairArrow.up, dir);
    this.shaft.scale.set(this.r, length - h, this.r);
    this.head.position.y = length - h;
    this.head.scale.set(this.r * 3.6, h, this.r * 3.6);
    this.material.opacity = opacity;
  }

  dispose() {
    this.shaft.geometry.dispose();
    this.head.geometry.dispose();
    this.material.dispose();
  }
}
