import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/** Photographic studio: black void, one large softbox, a strip rim and a low bounce card. */
export function createSoftboxEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const s = new THREE.Scene();
  s.background = new THREE.Color(0.012, 0.0125, 0.014);
  const panel = (w: number, h: number, pos: [number, number, number], col: [number, number, number], k: number) => {
    // panels with a soft falloff toward the edge, like a real diffuser
    const m = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { c: { value: new THREE.Vector3(...col).multiplyScalar(k) } },
      vertexShader: 'varying vec2 q; void main(){ q = uv*2.-1.; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader:
        'varying vec2 q; uniform vec3 c; void main(){ vec2 e = smoothstep(vec2(1.), vec2(.55), abs(q)); gl_FragColor = vec4(c*e.x*e.y, 1.); }',
    });
    const o = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    o.position.set(...pos);
    o.lookAt(0, 0, 0);
    s.add(o);
  };
  panel(5.0, 4.0, [-3.6, 4.4, 3.2], [1.0, 0.965, 0.92], 7.5);
  panel(1.1, 6.5, [5.4, 1.4, -2.2], [0.86, 0.93, 1.0], 8.5);
  panel(1.0, 6.0, [-5.2, 0.6, -3.2], [0.92, 0.96, 1.0], 6.0);
  panel(7.0, 3.0, [0.5, -5.0, 2.0], [1.0, 0.93, 0.86], 0.55);
  panel(4.0, 1.2, [1.0, 5.8, -3.6], [1.0, 1.0, 1.0], 5.0);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0.015, 0.1, 40);
  pm.dispose();
  s.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  return rt;
}

/**
 * What a player at the plate sees around him at a night game, as light: a dark sky dome with the glow of the park low
 * on it, banks of floodlights high all round (the brightest over the outfield and behind the plate), dark stands, the
 * green of the lit grass underneath and the warm clay right under his feet. Only for reflections: built in a scene of
 * its own, blurred once into an environment map.
 */
export function stadiumEnvironmentScene(): { scene: THREE.Scene; dispose: () => void } {
  const s = new THREE.Scene();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
    geometries.push(g);
    materials.push(m);
    const o = new THREE.Mesh(g, m);
    s.add(o);
    return o;
  };
  // the dome: night sky, glow of the park at the horizon, the stands as a dark band, then grass, then clay at the foot
  add(new THREE.SphereGeometry(60, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: /* glsl */ `
      varying vec3 vD;
      void main(){
        float h = vD.y;
        vec3 sky = mix(vec3(.05, .065, .11), vec3(.006, .009, .022), smoothstep(.05, .6, h));
        sky += vec3(.09, .08, .065) * exp(-abs(h - .04) * 14.);
        // the stands all round: dark, a little warm from the concourses
        float stands = smoothstep(-.02, .0, h) * (1. - smoothstep(.12, .16, h));
        sky = mix(sky, vec3(.03, .026, .024) + vec3(.06, .035, .015) * exp(-pow((h - .07) / .02, 2.)), stands);
        // the lit grass, brighter toward the outfield where the banks pour their light
        vec3 grass = vec3(.035, .11, .045) * (.7 + .5 * smoothstep(.2, -.8, vD.z));
        // the clay right under the feet, warm
        vec3 clay = vec3(.17, .09, .05);
        vec3 ground = mix(grass, clay, smoothstep(-.72, -.92, h));
        gl_FragColor = vec4(h > 0. ? sky : mix(sky, ground, smoothstep(.0, -.04, h)), 1.);
      }`,
  }));
  // banks of floodlights: grids of bulbs, a few of them big and bright enough to draw a crisp highlight
  const bank = (azimuth: number, elevation: number, w: number, h: number, k: number, tint: [number, number, number]) => {
    const m = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { c: { value: new THREE.Vector3(...tint).multiplyScalar(k) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform vec3 c;
        void main(){
          vec2 q = fract(vUv * vec2(6., 3.)) - .5;
          float bulb = 1. - smoothstep(.18, .42, length(q));
          gl_FragColor = vec4(c * (.25 + .75 * bulb), 1.);
        }`,
    });
    const o = add(new THREE.PlaneGeometry(w, h), m);
    const r = 40;
    o.position.set(r * Math.cos(elevation) * Math.sin(azimuth), r * Math.sin(elevation), -r * Math.cos(elevation) * Math.cos(azimuth));
    o.lookAt(0, 0, 0);
  };
  // over the outfield (in front of the batter, -z), behind the plate and down both lines
  for (const a of [-0.62, -0.36, -0.15, 0.15, 0.36, 0.62]) bank(a, 0.2, 5.2, 2.6, 9, [1, 0.97, 0.9]);
  for (const a of [Math.PI - 0.5, Math.PI + 0.5]) bank(a, 0.42, 6, 3, 11, [1, 0.96, 0.88]);
  for (const a of [Math.PI / 2 + 0.2, -Math.PI / 2 - 0.2, Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5]) bank(a, 0.3, 5, 2.5, 8, [0.9, 0.95, 1]);
  return {
    scene: s,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

/** The night ballpark as an environment map, for the shine on helmets, bats, leather and cloth under the lights. */
export function createStadiumEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const { scene, dispose } = stadiumEnvironmentScene();
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.012, 0.1, 120);
  pm.dispose();
  dispose();
  return rt;
}

/** Graphite sweep: a barely lit wall with a soft pool of light behind the subject. */
export function createBackdrop(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { uCentre: { value: new THREE.Vector2(0.52, 0.56) }, uAspect: { value: 1 } },
    vertexShader: 'varying vec2 q; void main(){ q = uv; gl_Position = vec4(position.xy*2., 1., 1.); }',
    fragmentShader: /* glsl */ `
      varying vec2 q; uniform vec2 uCentre; uniform float uAspect;
      void main() {
        vec2 d = (q - uCentre) * vec2(uAspect, 1.0);
        float r = length(d * vec2(1.0, 0.86));
        float pool = exp(-r * r * 5.0);
        vec3 c = mix(vec3(0.0046, 0.0048, 0.0054), vec3(0.036, 0.038, 0.042), pool);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  m.frustumCulled = false;
  m.renderOrder = -100;
  return m;
}

export interface StudioPost {
  resize: (w: number, h: number, dpr: number) => void;
  render: (time: number) => void;
  dispose: () => void;
}

/** MSAA half-float render -> restrained bloom -> neutral tone map, vignette, fine grain. */
export function createStudioPost(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  bloomStrength = 0.16,
): StudioPost {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), bloomStrength, 0.5, 1.15);
  const sizeBloom = bloom.setSize.bind(bloom);
  bloom.setSize = (w: number, h: number) => sizeBloom(Math.max(1, w >> 1), Math.max(1, h >> 1));
  const final = new ShaderPass(
    new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uAspect: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform sampler2D tDiffuse; uniform float uTime, uAspect;
        float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
        // Khronos PBR Neutral: keeps skin and thread hue honest instead of filmic orange
        vec3 neutral(vec3 c){
          float x = min(c.r, min(c.g, c.b));
          float o = x < .08 ? x - 6.25*x*x : .04;
          c -= o;
          float p = max(c.r, max(c.g, c.b));
          if (p < .76) return c;
          float d = .24;
          float np = 1. - d*d/(p + d - .76);
          c *= np/p;
          float g = 1. - 1./(.15*(p-np)+1.);
          return mix(c, vec3(np), g);
        }
        void main(){
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          vec2 d = (vUv - .5) * vec2(mix(1., uAspect, .5), 1.);
          c *= 1. - .42*smoothstep(.30, .86, length(d));
          c = neutral(c * 1.06);
          c = mix(c*12.92, 1.055*pow(max(c, vec3(.0031308)), vec3(1./2.4)) - .055, step(.0031308, c));
          c += (hash(gl_FragCoord.xy + fract(uTime)*917.) - .5) * .014;
          gl_FragColor = vec4(c, 1.);
        }`,
    }),
  );
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(final);
  return {
    resize: (w, h, dpr) => {
      composer.setPixelRatio(dpr);
      composer.setSize(Math.max(1, w), Math.max(1, h));
      final.uniforms.uAspect.value = w / Math.max(1, h);
    },
    render: (time) => {
      final.uniforms.uTime.value = time;
      composer.render();
    },
    dispose: () => {
      bloom.dispose();
      final.dispose();
      composer.dispose();
      rt.dispose();
    },
  };
}
