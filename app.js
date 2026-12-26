/* ============================================================
   ЛУМЕН «Эхо глубины» · v3
   Реалистичная пещера, непрерывная постановка кольца,
   scroll-driven хореография, белая вставка с camera roll.
   Three.js 0.160.0 (importmap), vanilla JS.
   ============================================================ */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MOBILE = matchMedia('(max-width: 720px), (pointer: coarse)').matches;
const DPR_CAP = 1.75;
const ICE = 0x86c7dd;
const FOG_COLOR = 0x070b10;
const FOG_DENSITY = 0.03;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const bell = (u, a, b) => (u <= a || u >= b) ? 0 : Math.sin(Math.PI * (u - a) / (b - a));

function hash(x, y, z) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}
function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const lerp = (a, b, t) => a + (b - a) * t;
  return lerp(
    lerp(lerp(hash(ix, iy, iz), hash(ix + 1, iy, iz), ux), lerp(hash(ix, iy + 1, iz), hash(ix + 1, iy + 1, iz), ux), uy),
    lerp(lerp(hash(ix, iy, iz + 1), hash(ix + 1, iy, iz + 1), ux), lerp(hash(ix, iy + 1, iz + 1), hash(ix + 1, iy + 1, iz + 1), ux), uy),
    uz
  );
}
function fbm(x, y, z) {
  let v = 0, a = 0.5;
  for (let i = 0; i < 4; i++) { v += a * noise3(x, y, z); x *= 2.03; y *= 2.03; z *= 2.03; a *= 0.5; }
  return v;
}

function displaceGeometry(geo, amp, freq, seed) {
  const pos = geo.attributes.position;
  const ao = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = fbm(x * freq + seed, y * freq + seed * 0.7, z * freq - seed);
    const fine = noise3(x * freq * 4 + seed, y * freq * 4, z * freq * 4);
    const d = (n - 0.5) * 2 * amp + (fine - 0.5) * amp * 0.35;
    pos.setXYZ(i, x + d, y + d * 0.65, z + d);
    // запечённое AO: глубина трещин + притенение у пола
    const cav = fbm(x * freq * 2.2 + seed, y * freq * 2.2, z * freq * 2.2);
    ao[i] = clamp(0.42 + cav * 0.55 + clamp((y + 14) / 22, 0, 1) * 0.14, 0.28, 1.0);
  }
  geo.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/* ---------- рендерер и сцена ---------- */
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_CAP));

const scene = new THREE.Scene();
scene.background = new THREE.Color(FOG_COLOR);
scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.05, 120);
const pmrem = new THREE.PMREMGenerator(renderer);
const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
scene.environment = envRT.texture;
scene.environmentIntensity = 0.55;

/* ---------- трипланарный процедурный материал породы ---------- */
const rockUniforms = {
  uFogColor: { value: new THREE.Color(FOG_COLOR) },
  uFogDensity: { value: FOG_DENSITY },
  uIce: { value: new THREE.Color(ICE) },
  uLightDir: { value: new THREE.Vector3(-0.25, 1.0, 0.28).normalize() },
  uPointA: { value: new THREE.Vector3(-1.2, -6.2, -4.0) },
  uPointAColor: { value: new THREE.Color(0x9fc9dc) },
  uPointAInt: { value: 4.2 },
  uPointB: { value: new THREE.Vector3(0, -8.2, -3.4) },
  uPointBColor: { value: new THREE.Color(0xdceaf2) },
  uPointBInt: { value: 5.0 },
};

const GLSL_ROCK_NOISE = `
  float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
  float n2(vec2 p){
    vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f);
    return mix(mix(h21(i), h21(i + vec2(1.0,0.0)), f.x),
               mix(h21(i + vec2(0.0,1.0)), h21(i + vec2(1.0,1.0)), f.x), f.y);
  }
  float f2(vec2 p){ float v = 0.0, a = 0.5;
    for(int i = 0; i < 3; i++){ v += a * n2(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
    return v; }
  float vorEdge(vec2 p){
    vec2 n = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0;
    for(int j = -1; j <= 1; j++) for(int i = -1; i <= 1; i++){
      vec2 g = vec2(float(i), float(j));
      vec2 o = vec2(h21(n + g), h21(n + g + 31.7));
      vec2 r = g + o - f; float d = dot(r, r);
      if(d < d1){ d2 = d1; d1 = d; } else if(d < d2){ d2 = d; }
    }
    return sqrt(d2) - sqrt(d1);
  }
`;

const rockMat = new THREE.ShaderMaterial({
  uniforms: rockUniforms,
  vertexShader: `
    attribute float aAO;
    varying vec3 vW, vN; varying float vAO, vDepth;
    void main(){
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vW = wp.xyz;
      vN = normalize(mat3(modelMatrix) * normal);
      vAO = aAO;
      vec4 mv = viewMatrix * wp;
      vDepth = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    precision highp float;
    uniform vec3 uFogColor, uIce, uLightDir, uPointA, uPointAColor, uPointB, uPointBColor;
    uniform float uFogDensity, uPointAInt, uPointBInt;
    varying vec3 vW, vN; varying float vAO, vDepth;
    ${GLSL_ROCK_NOISE}
    void main(){
      vec3 N0 = normalize(vN);
      vec3 an = abs(N0);
      // доминирующая проекция трипланара: слои и трещины без тройного пересчёта
      vec2 uv = (an.x > an.y && an.x > an.z) ? vW.yz : ((an.y > an.z) ? vW.zx : vW.xy);
      float strata = sin(vW.y * 3.1 + f2(uv * 0.42) * 4.2) * 0.5 + 0.5;
      float micro = f2(uv * 2.8);
      float crack = 1.0 - smoothstep(0.0, 0.065, vorEdge(uv * 1.35));
      float bump = strata * 0.55 + micro * 0.45 - crack * 0.8;
      vec3 dpx = dFdx(vW), dpy = dFdy(vW);
      float dbx = dFdx(bump), dby = dFdy(bump);
      vec3 r1 = cross(dpy, N0), r2 = cross(N0, dpx);
      float det = dot(dpx, r1);
      vec3 grad = sign(det) * (dbx * r1 + dby * r2);
      vec3 N = normalize(abs(det) * N0 - grad * 0.9);
      vec3 V = normalize(cameraPosition - vW);
      float rough = mix(0.55, 0.9, clamp(micro * 0.7 + strata * 0.3, 0.0, 1.0));
      float shininess = mix(96.0, 10.0, rough);
      vec3 base = mix(vec3(0.0065, 0.0095, 0.0135), vec3(0.019, 0.026, 0.034),
                      clamp(strata * 0.62 + micro * 0.38, 0.0, 1.0));
      base *= (1.0 - crack * 0.62) * vAO;
      vec3 col = base * vec3(0.16, 0.21, 0.28);
      vec3 L = normalize(uLightDir);
      float ndl = max(dot(N, L), 0.0);
      float wet = pow(max(dot(N, normalize(L + V)), 0.0), shininess) * 0.25;
      col += base * vec3(0.85, 0.95, 1.05) * ndl * 1.15 + vec3(0.55, 0.72, 0.84) * wet * 0.25;
      vec3 dA = uPointA - vW; float distA = length(dA); vec3 lA = dA / max(distA, 0.001);
      float attA = uPointAInt / (1.0 + 0.11 * distA + 0.05 * distA * distA);
      col += (base * max(dot(N, lA), 0.0) * 1.4
            + vec3(0.5, 0.7, 0.82) * pow(max(dot(N, normalize(lA + V)), 0.0), shininess) * 0.35)
            * uPointAColor * attA;
      vec3 dB = uPointB - vW; float distB = length(dB); vec3 lB = dB / max(distB, 0.001);
      float attB = uPointBInt / (1.0 + 0.10 * distB + 0.045 * distB * distB);
      col += (base * max(dot(N, lB), 0.0) * 1.4
            + vec3(0.5, 0.7, 0.82) * pow(max(dot(N, normalize(lB + V)), 0.0), shininess) * 0.35)
            * uPointBColor * attB;
      col += uIce * crack * 0.0025 * vAO;
      float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDepth * vDepth);
      col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
      gl_FragColor = vec4(col, 1.0);
    }`,
  side: THREE.FrontSide,
});

/* ---------- материалы ---------- */
const crystalMat = new THREE.MeshPhysicalMaterial({
  color: 0xd3e8ef, metalness: 0, roughness: 0.12,
  transmission: 0.9, thickness: 0.55, ior: 1.6,
  attenuationColor: new THREE.Color(ICE), attenuationDistance: 1.6,
  iridescence: 0.15, emissive: 0x0b2430, emissiveIntensity: 0.12,
  envMapIntensity: 0.6, flatShading: true, side: THREE.FrontSide,
});
const platinumMat = new THREE.MeshStandardMaterial({
  color: 0xe8ecf2, metalness: 1, roughness: 0.15, envMapIntensity: 1.5,
});
const diamondMat = new THREE.MeshPhysicalMaterial({
  color: 0xffffff, metalness: 0, roughness: 0.02,
  transmission: 0.96, thickness: 1.35, ior: 2.42,
  attenuationColor: new THREE.Color(0xeef4f7), attenuationDistance: 3,
  iridescence: 0.28, iridescenceIOR: 2.0,
  specularIntensity: 1, envMapIntensity: 2.3,
  flatShading: true, side: THREE.DoubleSide,
});

/* ============================================================
   2. ПЕЩЕРА: МАССИВ ПОРОДЫ, ВЫСТУПЫ, СТАЛАКТИТЫ, ВРОСШИЕ КРИСТАЛЛЫ
   ============================================================ */
rockMat.side = THREE.DoubleSide;
function invertNormals(geo) {
  const n = geo.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  n.needsUpdate = true;
  return geo;
}
const cave = new THREE.Group();
scene.add(cave);

/* шахта (~20 м) и зал */
const shaft = new THREE.Mesh(
  invertNormals(displaceGeometry(new THREE.CylinderGeometry(4.8, 6.4, 20, 48, 28, true), 0.36, 0.22, 11.3)),
  rockMat
);
shaft.position.set(0, 4, 0);
cave.add(shaft);

const hall = new THREE.Mesh(
  invertNormals(displaceGeometry(new THREE.SphereGeometry(14, 56, 36), 0.32, 0.18, 4.7)),
  rockMat
);
hall.position.set(0, -13, 0);
hall.scale.set(1, 0.72, 1);
cave.add(hall);

const floor = new THREE.Mesh(
  displaceGeometry(new THREE.CircleGeometry(14, 64), 0.18, 0.32, 8.2),
  rockMat
);
floor.rotation.x = -Math.PI / 2;
floor.position.y = -13.9;
cave.add(floor);

/* естественный выступ для кольца в s02 и камень-порода в s04 */
const RING_A = new THREE.Vector3(0, -7.9, -3.4);
const RING_B = new THREE.Vector3(-2.2, -11.4, -2.4);

function outcrop(x, y, z, rx, ry, rz, seed) {
  const g = new THREE.Group();
  const cap = new THREE.Mesh(
    displaceGeometry(new THREE.IcosahedronGeometry(1.5, 3), 0.14, 0.8, seed), rockMat
  );
  cap.scale.set(rx, ry, rz);
  cap.position.set(x, y, z);
  cap.castShadow = true; cap.receiveShadow = true;
  g.add(cap);
  const column = new THREE.Mesh(
    displaceGeometry(new THREE.CylinderGeometry(0.95 * rx, 1.6 * rx, 4.9, 28, 18), 0.22, 0.5, seed + 3.1),
    rockMat
  );
  column.position.set(x, y - 2.4, z);
  g.add(column);
  cave.add(g);
  return g;
}
outcrop(RING_A.x, RING_A.y - 0.55, RING_A.z, 1.35, 0.42, 1.15, 21.4);
outcrop(RING_B.x, RING_B.y - 0.55, RING_B.z, 1.25, 0.40, 1.1, 37.9);

/* уступы на стенах шахты */
const ledgeSpots = [
  { y: 9.5, r: 5.0, a: 0.6, s: 1.5 }, { y: 5.5, r: 4.9, a: 2.9, s: 1.3 },
  { y: 1.8, r: 5.2, a: 4.6, s: 1.6 }, { y: -1.5, r: 5.6, a: 1.5, s: 1.4 },
  { y: -4.2, r: 6.0, a: 3.7, s: 1.7 }, { y: -6.5, r: 8.5, a: 0.9, s: 2.2 },
  { y: -8.5, r: 10.5, a: 4.1, s: 2.4 },
];
for (let i = 0; i < ledgeSpots.length; i++) {
  const l = ledgeSpots[i];
  const slab = new THREE.Mesh(
    displaceGeometry(new THREE.BoxGeometry(l.s * 2, 0.5, l.s * 1.3, 10, 4, 8), 0.16, 0.65, 50 + i * 2.3),
    rockMat
  );
  slab.position.set(Math.cos(l.a) * l.r, l.y, Math.sin(l.a) * l.r);
  slab.rotation.y = -l.a;
  slab.rotation.z = (i % 2 ? 1 : -1) * 0.08;
  cave.add(slab);
}

/* сталактиты: неровные вытянутые формы, свисают с потолка, НЕ светятся */
function stalactite(x, y, z, h, r, seed) {
  const geo = new THREE.CylinderGeometry(r, 0.012, h, 10, 14, false);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
    const t = (vy + h / 2) / h;
    const bulge = 0.65 + 0.55 * noise3(vx * 2 + seed, vy * 1.4, vz * 2 - seed);
    const twist = 0.12 * Math.sin(vy * 1.6 + seed);
    p.setXYZ(i, vx * bulge + twist * t, vy, vz * bulge + twist * 0.6 * t);
  }
  geo.setAttribute('aAO', new THREE.BufferAttribute(
    new Float32Array(p.count).fill(0.55), 1));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, rockMat);
  m.position.set(x, y - h / 2, z);
  m.rotation.z = Math.sin(seed) * 0.07;
  m.rotation.x = Math.cos(seed * 1.7) * 0.07;
  cave.add(m);
}
const stalCount = MOBILE ? 18 : 36;
for (let i = 0; i < stalCount; i++) {
  const a = i * 2.399963 + 0.3;
  const r = 4.2 + (i % 5) * 1.45;
  const h = 1.1 + ((i * 17) % 11) * 0.24;
  const rad = 0.13 + ((i * 7) % 9) * 0.035;
  const y = r < 7.2 ? -4.1 : -4.6 - (r - 7.2) * 0.45;
  stalactite(Math.cos(a) * r, y, Math.sin(a) * r - 1.2, h, rad, i * 1.37);
}

/* вросшие в породу кристаллы: меньше, мельче, без подсветки-светлячков */
const crystalSpots = [];
for (let i = 0; i < (MOBILE ? 7 : 14); i++) {
  const a = i * 2.399963 + 0.7;
  const r = 5.8 + (i % 4) * 1.55;
  crystalSpots.push({ x: Math.cos(a) * r, y: -13.7, z: Math.sin(a) * r - 1.0, tilt: 0.18, seed: i });
}
for (let i = 0; i < (MOBILE ? 3 : 6); i++) {
  const a = i * 2.1 + 0.4;
  crystalSpots.push({ x: Math.cos(a) * 4.8, y: -1.0 - i * 1.8, z: Math.sin(a) * 4.8, tilt: 1.25, a, seed: 20 + i });
}
for (const sp of crystalSpots) {
  const g = new THREE.Group();
  const shards = MOBILE ? 2 : 3;
  for (let k = 0; k < shards; k++) {
    const h = 0.3 + ((k * 13 + sp.seed * 7) % 7) * 0.06;
    const r = 0.055 + ((k * 5 + sp.seed) % 5) * 0.014;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6, 1), crystalMat);
    cone.position.set((k - 1) * 0.12, h * 0.25, Math.sin(k + sp.seed) * 0.09);
    cone.rotation.set(Math.sin(sp.seed + k) * 0.3, k * 1.3, Math.cos(sp.seed + k) * 0.25);
    g.add(cone);
    if (k === 1) {
      const oct = new THREE.Mesh(new THREE.OctahedronGeometry(r * 1.1, 0), crystalMat);
      oct.position.set(0, h * 0.62, 0);
      oct.scale.y = 1.4;
      g.add(oct);
    }
  }
  // основание уходит внутрь породы
  if (sp.a !== undefined) {
    g.position.set(sp.x * 0.96, sp.y, sp.z * 0.96);
    g.rotation.set(0, 0, sp.tilt * Math.cos(sp.a));
  } else {
    g.position.set(sp.x, sp.y - 0.08, sp.z);
  }
  cave.add(g);
}

/* ============================================================
   3. КОЛЬЦО · ЕДИНЫЙ ОБЪЕКТ, НИКАКИХ ТЕЛЕПОРТОВ
   ============================================================ */
function makeRing() {
  const g = new THREE.Group();
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.052, 24, 72), platinumMat);
  g.add(band);
  const inner = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.011, 12, 64), platinumMat);
  inner.position.z = 0.038;
  g.add(inner);
  for (const [px, pz] of [[-0.16, 0.16], [0.16, 0.16], [-0.16, -0.16], [0.16, -0.16]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.031, 0.18, 10), platinumMat);
    leg.position.set(px, 0.56, pz);
    g.add(leg);
    const prong = new THREE.Mesh(new THREE.SphereGeometry(0.043, 12, 10), platinumMat);
    prong.position.set(px, 0.65, pz);
    g.add(prong);
  }
  const diamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.265, 2), diamondMat);
  diamond.position.set(0, 0.72, 0);
  diamond.scale.set(1, 1.12, 1);
  diamond.rotation.y = Math.PI / 4;
  g.add(diamond);
  const girdle = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.013, 10, 48), platinumMat);
  girdle.rotation.x = Math.PI / 2;
  girdle.position.y = 0.72;
  g.add(girdle);
  return g;
}

const ring = makeRing();
ring.position.copy(RING_A);
ring.rotation.z = 0.05;
scene.add(ring);

/* один источник света на кольцо + минимальный отклик пещеры */
const moon = new THREE.DirectionalLight(0xbcd8ff, 0.7);
moon.position.set(-2.5, 12, 2.8);
scene.add(moon);
const ambient = new THREE.HemisphereLight(0x27384a, 0x05070c, 0.28);
scene.add(ambient);
const ringSpot = new THREE.SpotLight(0xeef4f7, 52, 18, Math.PI / 8, 0.65, 1.5);
ringSpot.position.set(-0.8, -4.2, -0.4);
scene.add(ringSpot);
scene.add(ringSpot.target);
ringSpot.target.position.copy(RING_A);

/* ============================================================
   4. АТМОСФЕРА И ПОСТ-ОБРАБОТКА
   ============================================================ */
const GLSL_NOISE = `
  float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float n3d(vec3 x){
    vec3 i = floor(x), f = fract(x); f = f*f*(3.0 - 2.0*f);
    return mix(mix(mix(h3(i+vec3(0,0,0)), h3(i+vec3(1,0,0)), f.x),
                   mix(h3(i+vec3(0,1,0)), h3(i+vec3(1,1,0)), f.x), f.y),
               mix(mix(h3(i+vec3(0,0,1)), h3(i+vec3(1,0,1)), f.x),
                   mix(h3(i+vec3(0,1,1)), h3(i+vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p){ float v = 0.0, a = 0.5;
    for(int i = 0; i < 4; i++){ v += a * n3d(p); p *= 2.02; a *= 0.5; }
    return v; }
`;

/* 2 billboard FBM-плоскости низкой плотности */
const smokePlanes = [];
const smokeSpots = [
  { p: [0, 1.0, -1.0], s: 26, seed: 0.7 },
  { p: [0.5, -9.2, -2.8], s: 28, seed: 3.4 },
];
for (let i = 0; i < (MOBILE ? 1 : 2); i++) {
  const sp = smokeSpots[i];
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uDensity: { value: 0.6 }, uSeed: { value: sp.seed } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform float uTime, uDensity, uSeed; varying vec2 vUv;
      ${GLSL_NOISE}
      void main(){
        vec2 uv = vUv;
        float n = fbm(vec3(uv * 3.0, uTime * 0.05 + uSeed));
        float edge = smoothstep(0.0, 0.26, uv.x) * smoothstep(1.0, 0.74, uv.x)
                   * smoothstep(0.0, 0.26, uv.y) * smoothstep(1.0, 0.74, uv.y);
        float a = smoothstep(0.4, 0.8, n) * 0.16 * uDensity * edge;
        vec3 col = mix(vec3(0.04, 0.06, 0.085), vec3(0.10, 0.14, 0.18), n);
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sp.s, sp.s), mat);
  mesh.position.set(...sp.p);
  mesh.renderOrder = 5 + i;
  scene.add(mesh);
  smokePlanes.push(mesh);
}

/* пыль: ≤260 / 120, медленный drift, без роя светлячков */
const dustCount = MOBILE ? 120 : 260;
const dustPos = new Float32Array(dustCount * 3);
const dustSeed = new Float32Array(dustCount);
const dustSize = new Float32Array(dustCount);
const dustCol = new Float32Array(dustCount * 3);
const cA = new THREE.Color(0xcfd8e3), cB = new THREE.Color(ICE);
for (let i = 0; i < dustCount; i++) {
  const a = Math.random() * Math.PI * 2;
  const r = Math.pow(Math.random(), 0.7) * (i % 3 === 0 ? 9.0 : 5.2);
  dustPos[i * 3] = Math.cos(a) * r;
  dustPos[i * 3 + 1] = -13.0 + Math.random() * 20.0;
  dustPos[i * 3 + 2] = Math.sin(a) * r - 1.2;
  dustSeed[i] = Math.random();
  dustSize[i] = 0.45 + Math.random() * 1.05;
  const c = cA.clone().lerp(cB, Math.random() * 0.5);
  dustCol[i * 3] = c.r; dustCol[i * 3 + 1] = c.g; dustCol[i * 3 + 2] = c.b;
}
const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 1));
dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dustSize, 1));
dustGeo.setAttribute('aColor', new THREE.BufferAttribute(dustCol, 3));
const dustMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uDpr: { value: renderer.getPixelRatio() }, uOpacity: { value: 0.22 } },
  vertexShader: `
    attribute float aSeed, aSize; attribute vec3 aColor;
    uniform float uTime, uDpr; varying vec3 vC; varying float vA;
    void main(){
      vec3 p = position;
      p.x += sin(uTime * 0.16 + aSeed * 6.283) * 0.28;
      p.y += cos(uTime * 0.13 + aSeed * 4.1) * 0.22;
      p.z += sin(uTime * 0.14 + aSeed * 9.3) * 0.24;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      vA = 0.55 + 0.45 * sin(uTime * 0.7 + aSeed * 11.0);
      vC = aColor;
      gl_PointSize = aSize * uDpr * (15.0 / max(0.7, -mv.z));
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform float uOpacity; varying vec3 vC; varying float vA;
    void main(){
      float d = length(gl_PointCoord - 0.5);
      gl_FragColor = vec4(vC, smoothstep(0.5, 0.0, d) * vA * uOpacity);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
scene.add(new THREE.Points(dustGeo, dustMat));

/* искры ≤12, только на смене секции */
const SPARK_MAX = 12;
const sparkP = new Float32Array(SPARK_MAX * 3);
const sparkV = new Float32Array(SPARK_MAX * 3);
const sparkL = new Float32Array(SPARK_MAX);
for (let i = 0; i < SPARK_MAX; i++) sparkP[i * 3 + 1] = 999;
const burstGeo = new THREE.BufferGeometry();
burstGeo.setAttribute('position', new THREE.BufferAttribute(sparkP, 3));
burstGeo.setAttribute('aLife', new THREE.BufferAttribute(sparkL, 1));
const burstMat = new THREE.ShaderMaterial({
  uniforms: { uDpr: { value: renderer.getPixelRatio() } },
  vertexShader: `
    attribute float aLife; uniform float uDpr; varying float vA;
    void main(){
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vA = clamp(aLife, 0.0, 1.0);
      gl_PointSize = (1.5 + vA * 3.5) * uDpr * (3.0 / max(0.6, -mv.z));
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    varying float vA;
    void main(){
      gl_FragColor = vec4(vec3(0.65, 0.85, 0.94), smoothstep(0.5, 0.0, length(gl_PointCoord - 0.5)) * vA * 0.6);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
scene.add(new THREE.Points(burstGeo, burstMat));

function burstSparks(center) {
  if (REDUCED) return;
  for (let i = 0; i < SPARK_MAX; i++) {
    sparkP[i * 3] = center.x + (Math.random() - 0.5) * 1.6;
    sparkP[i * 3 + 1] = center.y + (Math.random() - 0.5) * 1.6;
    sparkP[i * 3 + 2] = center.z + (Math.random() - 0.5) * 1.6;
    sparkV[i * 3] = (Math.random() - 0.5) * 0.8;
    sparkV[i * 3 + 1] = (Math.random() - 0.15) * 0.7;
    sparkV[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
    sparkL[i] = 0.5 + Math.random() * 0.4;
  }
  burstGeo.attributes.position.needsUpdate = true;
  burstGeo.attributes.aLife.needsUpdate = true;
}

/* 3 луча от потолка, низкая интенсивность */
const rayMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
  vertexShader: `varying vec2 vUv; varying vec3 vN;
    void main(){ vUv = uv; vN = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform float uTime, uIntensity; varying vec2 vUv; varying vec3 vN;
    void main(){
      float ang = atan(vN.z, vN.x);
      float streaks = 0.6 + 0.4 * sin(ang * 9.0 + uTime * 0.05);
      float vert = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.45, vUv.y);
      gl_FragColor = vec4(0.55, 0.76, 0.86, vert * streaks * 0.045 * uIntensity);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
const raySpots = [
  { p: [0.3, 3.5, -0.8], r: 2.4, h: 16, rz: 0.05 },
  { p: [-1.8, -1.0, -2.2], r: 2.2, h: 15, rz: -0.1 },
  { p: [1.9, -3.0, -1.6], r: 2.1, h: 14, rz: 0.12 },
];
for (let i = 0; i < (MOBILE ? 2 : raySpots.length); i++) {
  const rs = raySpots[i];
  const m = new THREE.Mesh(new THREE.ConeGeometry(rs.r, rs.h, 24, 1, true), rayMat);
  m.position.set(...rs.p);
  m.rotation.z = rs.rz;
  m.renderOrder = 3;
  scene.add(m);
}

/* пост: Bloom(.55,.5,.9) → Bokeh(s02 macro) → grade → Output */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.55, 0.5, 0.9);
composer.addPass(bloom);
const bokeh = new BokehPass(scene, camera, { focus: 3.0, aperture: 0.00012, maxblur: 0.01 });
bokeh.enabled = false;
composer.addPass(bokeh);
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 0.85);
      c += vec3(0.0015, 0.004, 0.009) * (1.0 - smoothstep(0.0, 0.42, l));
      float v = smoothstep(1.0, 0.22, length((vUv - 0.5) * vec2(1.0, 0.86)));
      c *= mix(0.75, 1.0, v);
      float g = fract(sin(dot(vUv * vec2(1234.5, 5678.9) + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      c += g * 0.03;
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
});
composer.addPass(grade);
composer.addPass(new OutputPass());

/* ============================================================
   5. БЕЛАЯ ВСТАВКА · ОРТО-РЕНДЕР КОЛЬЦА НА ПОРЦЕЛАНЕ
   ============================================================ */
const whiteInsert = document.getElementById('s03');
const whiteCanvas = document.getElementById('whiteCanvas');
const whiteRenderer = new THREE.WebGLRenderer({ canvas: whiteCanvas, alpha: true, antialias: true });
whiteRenderer.setClearColor(0xffffff, 0);
whiteRenderer.toneMapping = THREE.ACESFilmicToneMapping;
whiteRenderer.toneMappingExposure = 1.2;
whiteRenderer.outputColorSpace = THREE.SRGBColorSpace;

const whiteScene = new THREE.Scene();
whiteScene.environment = envRT.texture;
whiteScene.environmentIntensity = 1.0;
const whiteCam = new THREE.OrthographicCamera(-2, 2, 1.45, -1.45, 0.1, 20);
whiteCam.position.set(0, 0.32, 4.5);
whiteCam.lookAt(0, 0.12, 0);
const whiteRing = makeRing();
whiteRing.scale.setScalar(1.12);
whiteRing.position.y = -0.08;
whiteScene.add(whiteRing);
whiteScene.add(new THREE.HemisphereLight(0xffffff, 0xd8dde2, 1.9));
const wl1 = new THREE.DirectionalLight(0xffffff, 2.6); wl1.position.set(2.5, 4, 3.5); whiteScene.add(wl1);
const wl2 = new THREE.DirectionalLight(0xc9d8e2, 1.2); wl2.position.set(-3, 1.2, -2); whiteScene.add(wl2);

/* ============================================================
   6. ХОРЕОГРАФИЯ: CATMULL-ROM, ROLL, CROSSFADE, HUD
   ============================================================ */
const camCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 3.2, 8.0),
  new THREE.Vector3(0.6, -0.8, 6.2),
  new THREE.Vector3(2.4, -5.6, 2.8),
  new THREE.Vector3(1.5, -7.6, -0.6),
  new THREE.Vector3(0.2, -7.9, -1.55),
  new THREE.Vector3(-1.4, -8.6, -1.6),
  new THREE.Vector3(-2.6, -10.2, -0.4),
  new THREE.Vector3(-3.0, -11.5, 1.4),
  new THREE.Vector3(-1.0, -11.2, 3.4),
  new THREE.Vector3(0.2, -10.8, 3.8),
]);
const lookCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, 0.6, 0),
  new THREE.Vector3(0, -3.2, -0.8),
  new THREE.Vector3(0, -6.8, -3.0),
  RING_A.clone(),
  RING_A.clone(),
  RING_A.clone(),
  RING_A.clone().lerp(RING_B, 0.4),
  RING_B.clone(),
  RING_B.clone(),
  RING_B.clone(),
]);

const panels = {
  hero: document.getElementById('hero'),
  s01: document.getElementById('s01'),
  s02: document.getElementById('s02'),
  s04: document.getElementById('s04'),
};
const idxNum = document.getElementById('idxNum');
const depthFill = document.getElementById('depthFill');
const depthNum = document.getElementById('depthNum');
const foot = document.getElementById('foot');
const qualityEl = document.getElementById('quality');
const depthRail = document.getElementById('depthRail');
const stagger = [...whiteInsert.querySelectorAll('.white-title, .meta-list li, .big-metrics span, .spec-grid li, .white-body, .white-stage')];

const camTarget = new THREE.Vector3(), lookTarget = new THREE.Vector3();
let uTarget = 0, uCur = 0, rollCur = 0, section = -1;

function scrollU() {
  const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  return clamp(window.scrollY / max, 0, 1);
}

function updateScene(u, time) {
  /* камера по непрерывной кривой + один осознанный roll на входе в белую */
  camCurve.getPoint(u, camTarget);
  lookCurve.getPoint(u, lookTarget);
  const rollTarget = 0.5 * bell(u, 0.45, 0.55) - 0.18 * bell(u, 0.62, 0.72);
  rollCur += (rollTarget - rollCur) * 0.14;
  camera.position.copy(camTarget);
  camera.lookAt(lookTarget);
  camera.rotateZ(rollCur);

  /* кольцо: тот же объект непрерывно переходит с выступа A на камень B */
  const rp = smooth(0.56, 0.86, u);
  ring.position.lerpVectors(RING_A, RING_B, rp);
  ring.position.y += Math.sin(rp * Math.PI) * 0.42;
  ring.rotation.y = u * 2.4;
  ring.rotation.z = 0.05;
  ringSpot.target.position.copy(ring.position);
  rockUniforms.uPointB.value.copy(ring.position).add(new THREE.Vector3(0, 0.3, 0));
  rockUniforms.uPointBInt.value = 4.4 + bell(u, 0.36, 0.48) * 2.6;

  /* crossfade пещера → белая вставка → пещера */
  const whiteOpacity = smooth(0.45, 0.55, u) * (1 - smooth(0.62, 0.72, u));
  canvas.style.opacity = (1 - whiteOpacity).toFixed(3);
  whiteInsert.style.opacity = whiteOpacity.toFixed(3);
  document.documentElement.classList.toggle('white-mode', whiteOpacity > 0.5);
  depthRail.style.opacity = (1 - whiteOpacity).toFixed(3);

  /* панели пещеры */
  const opHero = 1 - smooth(0.08, 0.15, u);
  const op01 = smooth(0.13, 0.18, u) * (1 - smooth(0.28, 0.34, u));
  const op02 = smooth(0.32, 0.37, u) * (1 - smooth(0.43, 0.47, u));
  const op04 = smooth(0.73, 0.79, u);
  const setPanel = (el, op) => {
    el.style.opacity = op.toFixed(3);
    el.style.transform = `translate3d(0, ${((1 - op) * 16).toFixed(1)}px, 0)`;
  };
  setPanel(panels.hero, opHero);
  setPanel(panels.s01, op01);
  setPanel(panels.s02, op02);
  setPanel(panels.s04, op04);
  foot.style.opacity = (smooth(0.9, 0.98, u) * (1 - whiteOpacity)).toFixed(3);

  /* stagger внутри белой вставки, полностью scroll-driven */
  const wu = clamp((u - 0.48) / 0.2, 0, 1);
  stagger.forEach((el, i) => {
    const r = smooth(i * 0.022, i * 0.022 + 0.18, wu);
    el.style.opacity = r.toFixed(3);
    el.style.transform = `translate3d(0, ${((1 - r) * 14).toFixed(1)}px, 0)`;
  });
  whiteRing.rotation.y = (u - 0.45) * 3.6 + 0.35;
  whiteRing.rotation.x = -0.1 + (u - 0.45) * 0.25;

  /* HUD */
  const depth = Math.round(u * 21);
  depthFill.style.height = (u * 100).toFixed(1) + '%';
  depthNum.innerHTML = depth + '&nbsp;м';
  const sec = u < 0.14 ? 0 : u < 0.31 ? 1 : u < 0.47 ? 2 : u < 0.72 ? 3 : 4;
  idxNum.textContent = String(sec + 1).padStart(2, '0') + '/05';
  if (sec !== section) { section = sec; burstSparks(ring.position); playChime(sec); }

  /* атмосфера */
  for (const m of smokePlanes) {
    m.material.uniforms.uTime.value = time;
    m.material.uniforms.uDensity.value = 0.55 + u * 0.35;
    m.quaternion.copy(camera.quaternion);
  }
  dustMat.uniforms.uTime.value = time;
  dustMat.uniforms.uOpacity.value = 0.16 + smooth(0, 0.35, u) * 0.1;
  rayMat.uniforms.uTime.value = time;
  rayMat.uniforms.uIntensity.value = smooth(0.08, 0.44, u);
  grade.uniforms.uTime.value = time;

  bokeh.enabled = !MOBILE && u > 0.37 && u < 0.455 && whiteOpacity < 0.05;
  if (bokeh.enabled) bokeh.uniforms['focus'].value = camera.position.distanceTo(ring.position);
}

function sizeAll() {
  const w = window.innerWidth, h = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  composer.setPixelRatio(dpr);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dustMat.uniforms.uDpr.value = dpr;
  burstMat.uniforms.uDpr.value = dpr;
  const r = whiteCanvas.parentElement.getBoundingClientRect();
  const ww = Math.max(1, r.width), wh = Math.max(1, r.height);
  const aspect = ww / wh, halfH = 1.45;
  whiteCam.left = -halfH * aspect; whiteCam.right = halfH * aspect;
  whiteCam.top = halfH; whiteCam.bottom = -halfH;
  whiteCam.updateProjectionMatrix();
  whiteRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_CAP));
  whiteRenderer.setSize(ww, wh, false);
}

/* ---------- звук: тихий эмбиент + один мягкий chime ---------- */
let audioCtx = null, master = null, muted = true, dripClock = 0;
const icoMuted = document.getElementById('icoMuted');
const icoSound = document.getElementById('icoSound');
const muteBtn = document.getElementById('muteBtn');

function syncMuteUI() {
  icoMuted.hidden = !muted;
  icoSound.hidden = muted;
  muteBtn.setAttribute('aria-pressed', String(!muted));
  muteBtn.setAttribute('aria-label', muted ? 'Включить звук' : 'Выключить звук');
}
function initAudio() {
  if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume(); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    master = audioCtx.createGain();
    master.gain.value = 0.42;
    master.connect(audioCtx.destination);
    const len = Math.floor(audioCtx.sampleRate * 3);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < len; i++) {
      brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      d[i] = brown * 3.2;
    }
    const src = audioCtx.createBufferSource(); src.buffer = buf; src.loop = true;
    const lp = audioCtx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 200;
    const wind = audioCtx.createGain(); wind.gain.value = 0.3;
    src.connect(lp).connect(wind).connect(master); src.start();
    muted = false;
    syncMuteUI();
  } catch (e) { /* аудио недоступно */ }
}
function playDrip() {
  if (!audioCtx || muted) return;
  const t = audioCtx.currentTime;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'sine';
  const f = 620 + Math.random() * 480;
  o.frequency.setValueAtTime(f, t);
  o.frequency.exponentialRampToValueAtTime(f * 1.7, t + 0.09);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.07, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
  o.connect(g).connect(master); o.start(t); o.stop(t + 0.26);
}
function playChime(n) {
  if (!audioCtx || muted) return;
  const t = audioCtx.currentTime;
  const notes = [261.63, 293.66, 329.63, 392.0, 440.0];
  [1, 1.5].forEach((mul, k) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine';
    o.frequency.value = notes[clamp(n, 0, 4)] * mul;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.04 / (k + 1), t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.3 - k * 0.2);
    o.connect(g).connect(master); o.start(t); o.stop(t + 1.4);
  });
}
muteBtn.addEventListener('click', () => {
  if (!audioCtx) { initAudio(); return; }
  muted = !muted;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 0.42, audioCtx.currentTime, 0.08);
  syncMuteUI();
});
syncMuteUI();
const firstInteraction = (e) => {
  if (e.target && e.target.closest && e.target.closest('#muteBtn')) return;
  initAudio();
  window.removeEventListener('pointerdown', firstInteraction);
  window.removeEventListener('wheel', firstInteraction);
  window.removeEventListener('keydown', firstInteraction);
};
window.addEventListener('pointerdown', firstInteraction, { passive: true });
window.addEventListener('wheel', firstInteraction, { passive: true });
window.addEventListener('keydown', firstInteraction, { passive: true });

document.getElementById('ctaBtn').setAttribute('href',
  'mailto:pay4ook@example.com?subject=' + encodeURIComponent('Забронировать просмотр — Эхо глубины'));

/* ---------- reduced-motion: статичная читаемая страница ---------- */
sizeAll();
if (REDUCED) {
  for (const el of Object.values(panels)) { el.style.opacity = '1'; el.style.transform = 'none'; }
  whiteInsert.style.opacity = '1';
  stagger.forEach(el => { el.style.opacity = '1'; el.style.transform = 'none'; });
  foot.style.opacity = '0.6';
} else {
  camera.position.copy(camCurve.getPoint(0));
  camera.lookAt(lookCurve.getPoint(0));
  updateScene(0, 0);
  let running = true, last = performance.now(), elapsed = 0;
  let fpsAcc = 0, fpsFrames = 0, tuned = false;

  function frame(now) {
    if (!running) return;
    requestAnimationFrame(frame);
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    elapsed += dt;
    const alpha = 1 - Math.pow(1 - 0.08, dt * 60);
    uTarget = scrollU();
    uCur += (uTarget - uCur) * alpha;
    updateScene(uCur, elapsed);

    if (sparkL[0] >= 0) {
      let dirty = false;
      for (let i = 0; i < SPARK_MAX; i++) {
        if (sparkL[i] > 0) {
          sparkL[i] -= dt * 1.6;
          sparkP[i * 3] += sparkV[i * 3] * dt;
          sparkP[i * 3 + 1] += sparkV[i * 3 + 1] * dt;
          sparkP[i * 3 + 2] += sparkV[i * 3 + 2] * dt;
          sparkV[i * 3 + 1] -= dt * 0.25;
          dirty = true;
        }
      }
      if (dirty) { burstGeo.attributes.position.needsUpdate = true; burstGeo.attributes.aLife.needsUpdate = true; }
    }

    dripClock -= dt;
    if (dripClock <= 0) { playDrip(); dripClock = 3.0 + Math.random() * 5.0; }

    composer.render();
    if (+whiteInsert.style.opacity > 0.005) whiteRenderer.render(whiteScene, whiteCam);

    fpsAcc += dt; fpsFrames++;
    if (!tuned && fpsAcc > 3) {
      tuned = true;
      if (fpsFrames / fpsAcc < 48 && renderer.getPixelRatio() > 1.15) {
        renderer.setPixelRatio(1.15);
        composer.setPixelRatio(1.15);
        whiteRenderer.setPixelRatio(1.15);
        dustMat.uniforms.uDpr.value = 1.15;
        burstMat.uniforms.uDpr.value = 1.15;
        qualityEl.textContent = 'MQ';
      }
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) running = false;
    else if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
  });
  window.addEventListener('resize', sizeAll);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(sizeAll);
  if (window.ResizeObserver) new ResizeObserver(sizeAll).observe(whiteCanvas.parentElement);
  window.__lumen = { camera, ring, whiteRing, get u() { return uCur; }, get roll() { return rollCur; } };
  requestAnimationFrame(frame);
}
