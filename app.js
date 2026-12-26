/* ============================================================
   ЛУМЕН · «Эхо глубины» — реалистичная кристаллическая пещера.
   Three.js 0.160.0 (importmap), vanilla JS.
   Всё движение привязано к скроллу; анимации среды (дрейф,
   дым, пыль, блики) — непрерывны, но камера управляется только
   позицией скролла. Никаких таймеров вместо прокрутки.
   ============================================================ */

import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ---------- окружение ---------- */
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MOBILE = matchMedia('(max-width: 720px), (pointer: coarse)').matches;
const DPR_CAP = 1.75;

const ICE = 0x7fd8ff;
const GOLD = 0xc9a24f;

/* ---------- детерминированный шум (перенос из js/cave.js) ---------- */
function hash(x, y, z) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const n = (i, j, k) => hash(xi + i, yi + j, zi + k);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(n(0, 0, 0), n(1, 0, 0), u), l(n(0, 1, 0), n(1, 1, 0), u), v),
    l(l(n(0, 0, 1), n(1, 0, 1), u), l(n(0, 1, 1), n(1, 1, 1), u), v),
    w
  );
}
function fbm(x, y, z) {
  let a = 0, amp = 0.5, f = 1;
  for (let i = 0; i < 4; i++) { a += amp * noise3(x * f, y * f, z * f); amp *= 0.5; f *= 2.1; }
  return a; // ~0..1
}
/* шум с запаздывающими координатами — для дыма/каустик */
function fbm4(x, y, z, w) {
  let a = 0, amp = 0.5, f = 1;
  for (let i = 0; i < 4; i++) { a += amp * noise3(x * f + w * 0.7, y * f - w * 0.35, z * f + w * 0.15); amp *= 0.5; f *= 2.1; }
  return a;
}

/* ---------- рендерер ---------- */
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, DPR_CAP));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

/* ---------- сцена и камера ---------- */
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05070c);
scene.fog = new THREE.FogExp2(0x05070c, 0.045);

const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.05, 120);
camera.position.set(0, 1.6, 6);

/* ---------- окружение PMREM (для металла и бриллианта) ---------- */
const pmrem = new THREE.PMREMGenerator(renderer);
const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
scene.environment = envRT.texture;
scene.environmentIntensity = 0.6;
pmrem.dispose();

/* ---------- материалы ---------- */
/* процедурная карта нормалей камня (шум -> Sobel -> normal) */
function makeRockNormalTexture() {
  const S = 256;
  const data = new Uint8Array(S * S * 4);
  const h = (x, y) => fbm(x * 0.06, y * 0.06, 3.7);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const hl = h(x - 1, y), hr = h(x + 1, y), hd = h(x, y - 1), hu = h(x, y + 1);
      const dx = (hl - hr) * 2.2, dy = (hd - hu) * 2.2;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      data[i] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}
const rockNormal = makeRockNormalTexture();

const rockMat = new THREE.MeshStandardMaterial({
  color: 0x0a0d12,
  roughness: 0.9,
  metalness: 0.05,
  normalMap: rockNormal,
  normalScale: new THREE.Vector2(1.4, 1.4),
  envMapIntensity: 0.85, // влажный отклик камня на Environment без clearcoat (r160 Standard)
  fog: true,
});

const crystalMat = new THREE.MeshPhysicalMaterial({
  color: 0xdff4ff,
  metalness: 0,
  roughness: 0.08,
  transmission: 1,
  thickness: 1.2,
  ior: 2.42,
  attenuationColor: new THREE.Color(0x7fd8ff),
  attenuationDistance: 2,
  iridescence: 0.6,
  iridescenceIOR: 1.3,
  emissive: 0x123a4d,
  emissiveIntensity: 0.35,
  envMapIntensity: 1.4,
  flatShading: true,
  side: THREE.FrontSide,
});

const platinumMat = new THREE.MeshStandardMaterial({
  color: 0xe8ecf2,
  metalness: 1,
  roughness: 0.15,
  envMapIntensity: 1.6,
});

/* бриллиант: three r160 не имеет property `dispersion` (появилась в r167).
   Имитируем огранку через iridescence + высокий envMapIntensity + flatShading. */
const diamondMat = new THREE.MeshPhysicalMaterial({
  color: 0xffffff,
  metalness: 0,
  roughness: 0.02,
  transmission: 1,
  thickness: 1.5,
  ior: 2.42,
  attenuationColor: new THREE.Color(0xdff3ff),
  attenuationDistance: 3,
  iridescence: 0.35,
  iridescenceIOR: 2.0,
  specularIntensity: 1,
  envMapIntensity: 2.6,
  flatShading: true,
  side: THREE.DoubleSide,
});
/* ============================================================
   2. ПЕЩЕРА — кинематическая шахта + кристальный зал
   ============================================================ */
function displaceGeometry(geo, amp, freq, seed) {
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const len = v.length();
    if (len < 1e-6) continue;
    const n = fbm(v.x * freq + seed, v.y * freq + seed * 0.7, v.z * freq - seed * 1.3) - 0.5;
    const n2 = fbm(v.x * freq * 2.7 - seed, v.y * freq * 2.7 + seed, v.z * freq * 2.7 + seed) - 0.5;
    const d = (n * 0.75 + n2 * 0.25) * amp * len;
    v.multiplyScalar((len + d) / len);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

const cave = new THREE.Group();
scene.add(cave);

/* --- шахта: верхняя часть спуска, y ~ -2 .. 14 --- */
const shaft = new THREE.Mesh(
  displaceGeometry(new THREE.CylinderGeometry(4.6, 6.2, 18, 40, 24, true), 0.16, 0.35, 11.3),
  rockMat
);
shaft.position.set(0, 5, 0);
shaft.material = rockMat.clone();
shaft.material.side = THREE.BackSide;
shaft.material.normalScale = new THREE.Vector2(1.4, 1.4);
cave.add(shaft);

/* --- зал: купол нижней части, y ~ -16 .. 0, радиус ~14 --- */
const hall = new THREE.Mesh(
  displaceGeometry(new THREE.SphereGeometry(14, 48, 36), 0.14, 0.22, 4.7),
  rockMat.clone()
);
hall.material.side = THREE.BackSide;
hall.position.set(0, -13, 0);
hall.scale.set(1, 0.72, 1);
cave.add(hall);

/* --- пол зала --- */
const floor = new THREE.Mesh(
  displaceGeometry(new THREE.CircleGeometry(14, 48), 0.1, 0.4, 8.2),
  rockMat.clone()
);
floor.material.side = THREE.DoubleSide;
floor.rotation.x = -Math.PI / 2;
floor.position.y = -13.9;
cave.add(floor);

/* --- уступы (ledge rings) вокруг шахты и в зале --- */
const ledges = new THREE.Group();
const ledgeSpots = [
  { y: 9.5, r: 5.4, a: 0.6 }, { y: 5.5, r: 5.0, a: 2.9 },
  { y: 1.8, r: 5.6, a: 4.6 }, { y: -3.5, r: 6.5, a: 1.2 },
  { y: -7.5, r: 8.0, a: 3.7 }, { y: -10.5, r: 9.0, a: 5.3 },
];
for (const L of ledgeSpots) {
  const slab = new THREE.Mesh(
    displaceGeometry(new THREE.BoxGeometry(2.6, 0.7, 1.7, 6, 2, 4), 0.22, 0.6, L.y * 3.1),
    rockMat
  );
  const ang = L.a;
  slab.position.set(Math.cos(ang) * (L.r + 0.6), L.y, Math.sin(ang) * (L.r + 0.6));
  slab.rotation.y = -ang;
  slab.rotation.z = (hash(L.y, 1, 2) - 0.5) * 0.24;
  ledges.add(slab);
}
cave.add(ledges);

/* --- сталактиты и сталагмиты --- */
function stalactite(x, y, z, h, r) {
  const geo = displaceGeometry(new THREE.ConeGeometry(r, h, 7, 5), 0.18, 0.8, x * 7.7 + z);
  const m = new THREE.Mesh(geo, rockMat);
  m.rotation.x = Math.PI; // остриём вниз
  m.position.set(x, y - h / 2, z);
  m.rotation.z = (hash(x, y, z) - 0.5) * 0.18;
  return m;
}
function stalagmite(x, y, z, h, r) {
  const geo = displaceGeometry(new THREE.ConeGeometry(r, h, 7, 5), 0.2, 0.9, x * 3.3 + z);
  const m = new THREE.Mesh(geo, rockMat);
  m.position.set(x, y + h / 2, z);
  m.rotation.z = (hash(z, x, y) - 0.5) * 0.14;
  return m;
}
const spikes = new THREE.Group();
for (let i = 0; i < 26; i++) {
  const a = hash(i, 1, 7) * Math.PI * 2;
  const r = 2.4 + hash(i, 2, 9) * 2.6;
  const y = 12.5 - hash(i, 3, 4) * 4;
  spikes.add(stalactite(Math.cos(a) * r, y, Math.sin(a) * r, 1.6 + hash(i, 5, 6) * 2.6, 0.22 + hash(i, 7, 8) * 0.3));
}
for (let i = 0; i < 22; i++) {
  const a = hash(i, 11, 13) * Math.PI * 2;
  const r = 5 + hash(i, 14, 17) * 7;
  const x = Math.cos(a) * r, z = Math.sin(a) * r;
  if (Math.hypot(x, z) < 5.4) continue; // не заслоняем центр зала
  spikes.add(stalagmite(x, -13.8, z, 1.2 + hash(i, 19, 23) * 3.4, 0.24 + hash(i, 29, 31) * 0.34));
}
cave.add(spikes);

/* --- свет пещеры --- */
scene.add(new THREE.HemisphereLight(0x24384f, 0x05070c, 0.5));

const moon = new THREE.DirectionalLight(0xbcd8ff, 1.1); // лунный свет из устья
moon.position.set(2, 18, 6);
moon.target.position.set(0, -4, 0);
moon.castShadow = true;
moon.shadow.mapSize.set(1024, 1024);
moon.shadow.camera.near = 2;
moon.shadow.camera.far = 40;
moon.shadow.camera.left = -10;
moon.shadow.camera.right = 10;
moon.shadow.camera.top = 12;
moon.shadow.camera.bottom = -18;
moon.shadow.bias = -0.002;
scene.add(moon, moon.target);

const hallGlow = new THREE.PointLight(ICE, 14, 26, 2); // холодное свечение зала
hallGlow.position.set(0, -6, -6);
scene.add(hallGlow);

const ringSpot = new THREE.SpotLight(0xf2f6fa, 60, 18, Math.PI / 7, 0.55, 1.6); // ключевой свет на кольцо
ringSpot.position.set(1.6, -5.4, 3.2);
scene.add(ringSpot, ringSpot.target);

const warmFill = new THREE.PointLight(0x30465e, 8, 22, 2); // тёплый отклик стен
warmFill.position.set(-6, -2, 4);
scene.add(warmFill);
/* ============================================================
   3. КРИСТАЛЛЫ · КОЛЬЦО · ПЬЕДЕСТАЛ · ВОДЯНОЕ ЗЕРКАЛО
   ============================================================ */
const RING_POS = new THREE.Vector3(0, -8.2, -3.0);
const PEDESTAL_POS = new THREE.Vector3(0, -13.15, -3.0);

ringSpot.target.position.copy(RING_POS);
scene.add(ringSpot.target);

/* --- друзы кристаллов: 6-гранные конусы + октаэдры, свет изнутри --- */
const clusters = [];
const clusterSpots = [
  [-3.6, -0.4, -1.8, 0.85], [3.7, -1.6, -1.5, 0.9], [-3.1, -3.5, 1.6, 0.78],
  [-8.6, -13.7, -7.2, 1.45], [8.4, -13.7, -8.0, 1.5],
  [-6.9, -13.7, 0.8, 1.25], [7.0, -13.7, 1.2, 1.3],
  [-3.8, -13.6, -10.4, 1.15], [4.1, -13.6, -10.8, 1.2],
  [-10.2, -9.4, -5.2, 1.0], [10.0, -9.6, -4.4, 1.05],
];
const clusterLimit = MOBILE ? 6 : clusterSpots.length;
for (let i = 0; i < clusterLimit; i++) {
  const [x, y, z, sc] = clusterSpots[i];
  const g = new THREE.Group();
  const shards = MOBILE ? 3 : 5;
  for (let k = 0; k < shards; k++) {
    const h = (0.75 + ((k * 37 + i * 13) % 10) / 10) * sc;
    const r = (0.13 + ((k * 19 + i * 7) % 7) / 70) * sc;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6, 1), crystalMat);
    const ox = (k - (shards - 1) / 2) * 0.24 * sc + Math.sin(i * 3 + k) * 0.1;
    const oz = Math.cos(i * 2 + k * 1.7) * 0.28 * sc;
    cone.position.set(ox, h * 0.34, oz);
    cone.rotation.set(Math.sin(i + k) * 0.28, k * 1.1 + i, Math.cos(i + k * 0.7) * 0.28);
    g.add(cone);
    if (k % 2 === 0) {
      const oct = new THREE.Mesh(new THREE.OctahedronGeometry(r * 0.95, 0), crystalMat);
      oct.position.set(ox, h * 0.72, oz);
      oct.scale.y = 1.5;
      oct.rotation.y = k;
      g.add(oct);
    }
  }
  let glow = null;
  if ((MOBILE && i < 2) || (!MOBILE && i < 6)) {
    glow = new THREE.PointLight(ICE, 7, 10, 1.8);
    glow.position.set(0, 0.8 * sc, 0);
    g.add(glow);
  }
  g.position.set(x, y, z);
  scene.add(g);
  clusters.push({ group: g, glow, seed: i * 1.37 });
}

/* --- КОЛЬЦО «Эхо глубины»: платина 950 + бриллиант 1.2 ct --- */
const ring = new THREE.Group();
ring.position.copy(RING_POS);
scene.add(ring);

const band = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.055, 24, 72), platinumMat);
band.castShadow = true;
ring.add(band);

const innerBand = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.012, 12, 64), platinumMat);
innerBand.position.z = 0.04;
ring.add(innerBand);

const shoulderPositions = [[-0.16, 0.16], [0.16, 0.16], [-0.16, -0.16], [0.16, -0.16]];
for (const [px, pz] of shoulderPositions) {
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.032, 0.19, 10), platinumMat);
  leg.position.set(px, 0.56, pz);
  ring.add(leg);
  const prong = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), platinumMat);
  prong.position.set(px, 0.65, pz);
  ring.add(prong);
}

const diamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.27, 2), diamondMat);
diamond.position.set(0, 0.72, 0);
diamond.scale.set(1, 1.12, 1);
diamond.rotation.y = Math.PI / 4;
diamond.castShadow = true;
ring.add(diamond);

const girdle = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.014, 10, 48), platinumMat);
girdle.rotation.x = Math.PI / 2;
girdle.position.y = 0.72;
ring.add(girdle);

/* искры внутри огранки */
const sparkCount = MOBILE ? 24 : 56;
const sparkPos = new Float32Array(sparkCount * 3);
const sparkSeed = new Float32Array(sparkCount);
for (let i = 0; i < sparkCount; i++) {
  const a = i * 2.399963, r = 0.05 + (i % 7) / 30;
  sparkPos[i * 3] = Math.cos(a) * r;
  sparkPos[i * 3 + 1] = 0.72 + Math.sin(a * 1.7) * 0.16;
  sparkPos[i * 3 + 2] = Math.sin(a) * r;
  sparkSeed[i] = i * 0.71;
}
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
sparkGeo.setAttribute('aSeed', new THREE.BufferAttribute(sparkSeed, 1));
const facetSparks = new THREE.Points(sparkGeo, new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uBoost: { value: 0 }, uDpr: { value: renderer.getPixelRatio() } },
  vertexShader: `
    attribute float aSeed; uniform float uTime, uBoost, uDpr; varying float vA;
    void main(){
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      float tw = pow(max(0.0, sin(uTime * 2.6 + aSeed * 5.1)), 8.0);
      vA = tw * (0.55 + uBoost * 1.4);
      gl_PointSize = (2.0 + tw * 7.0) * uDpr * (3.0 / max(0.5, -mv.z));
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    varying float vA;
    void main(){
      float d = length(gl_PointCoord - 0.5);
      float a = smoothstep(0.5, 0.02, d) * vA;
      gl_FragColor = vec4(vec3(0.85, 0.96, 1.0), a);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
}));
ring.add(facetSparks);

/* --- пьедестал из смещённого камня --- */
const pedestalGeo = displaceGeometry(new THREE.BoxGeometry(1.7, 1.5, 1.7, 12, 10, 12), 0.06, 0.9, 21.4);
const pedestal = new THREE.Mesh(pedestalGeo, rockMat.clone());
pedestal.position.copy(PEDESTAL_POS);
pedestal.castShadow = true;
pedestal.receiveShadow = true;
scene.add(pedestal);

const pedRim = new THREE.Mesh(
  new THREE.TorusGeometry(0.86, 0.012, 8, 48),
  new THREE.MeshStandardMaterial({ color: ICE, emissive: ICE, emissiveIntensity: 1.4, metalness: 0.2, roughness: 0.3 })
);
pedRim.rotation.x = Math.PI / 2;
pedRim.position.set(PEDESTAL_POS.x, PEDESTAL_POS.y + 0.76, PEDESTAL_POS.z);
scene.add(pedRim);

/* --- водяное зеркало (Reflector) + рябь --- */
const water = new Reflector(new THREE.CircleGeometry(12.6, 48), {
  textureWidth: MOBILE ? 256 : 512,
  textureHeight: MOBILE ? 256 : 512,
  color: 0x2b3d4a,
  clipBias: 0.003,
});
water.rotation.x = -Math.PI / 2;
water.position.set(0, -13.8, -2.0);
scene.add(water);

const ripple = new THREE.Mesh(new THREE.CircleGeometry(12.5, 48), new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uAmp: { value: 0.5 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform float uTime, uAmp; varying vec2 vUv;
    float rippleN(vec2 p){
      float n = sin(p.x * 11.0 + uTime * 0.8) * cos(p.y * 9.0 - uTime * 0.6);
      n += 0.5 * sin((p.x + p.y) * 17.0 + uTime * 1.3);
      return n;
    }
    void main(){
      vec2 p = (vUv - 0.5) * 2.0;
      float r = length(p);
      float n = rippleN(p);
      float ring = pow(max(0.0, sin(r * 26.0 - uTime * 1.1)), 8.0) * smoothstep(1.0, 0.1, r);
      float a = (smoothstep(0.55, 0.95, n) * 0.07 + ring * 0.05) * uAmp;
      gl_FragColor = vec4(vec3(0.55, 0.84, 1.0), a);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
}));
ripple.rotation.x = -Math.PI / 2;
ripple.position.set(0, -13.78, -2.0);
scene.add(ripple);

/* ============================================================
   4. АТМОСФЕРА: ДЫМ · ПЫЛЬ · ИСКРЫ · ЛУЧИ · КАУСТИКА
   ============================================================ */
const GLSL_NOISE = `
  float hash3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise3d(vec3 x){
    vec3 i = floor(x), f = fract(x); f = f*f*(3.0 - 2.0*f);
    return mix(mix(mix(hash3(i+vec3(0,0,0)), hash3(i+vec3(1,0,0)), f.x),
                   mix(hash3(i+vec3(0,1,0)), hash3(i+vec3(1,1,0)), f.x), f.y),
               mix(mix(hash3(i+vec3(0,0,1)), hash3(i+vec3(1,0,1)), f.x),
                   mix(hash3(i+vec3(0,1,1)), hash3(i+vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p){ float v = 0.0, a = 0.5;
    for(int i = 0; i < 4; i++){ v += a * noise3d(p); p *= 2.02; a *= 0.5; }
    return v; }
`;

/* --- объёмный дым: 3 больших билборд-плоскости с FBM --- */
const smokePlanes = [];
const smokeSpots = [
  { p: [0, 2.2, -0.6], s: 24, seed: 0.4 },
  { p: [0.8, -5.8, -2.4], s: 28, seed: 2.7 },
  { p: [-0.6, -11.0, -3.6], s: 26, seed: 5.1 },
];
for (let i = 0; i < (MOBILE ? 2 : smokeSpots.length); i++) {
  const sp = smokeSpots[i];
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uDensity: { value: 0.4 }, uSeed: { value: sp.seed } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform float uTime, uDensity, uSeed; varying vec2 vUv;
      ${GLSL_NOISE}
      void main(){
        vec2 uv = vUv;
        float n = fbm(vec3(uv * 3.0, uTime * 0.05 + uSeed));
        float edge = smoothstep(0.0, 0.24, uv.x) * smoothstep(1.0, 0.76, uv.x)
                   * smoothstep(0.0, 0.24, uv.y) * smoothstep(1.0, 0.76, uv.y);
        float a = smoothstep(0.4, 0.8, n) * 0.35 * uDensity * edge;
        vec3 col = mix(vec3(0.039, 0.059, 0.086), vec3(0.102, 0.141, 0.188), n);
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sp.s, sp.s), mat);
  mesh.position.set(...sp.p);
  mesh.renderOrder = 4 + i;
  scene.add(mesh);
  smokePlanes.push(mesh);
}

/* --- пыль: 1200 / 400 частиц, дрейф + импульс от скролла --- */
const dustCount = MOBILE ? 400 : 1200;
const dustPos = new Float32Array(dustCount * 3);
const dustSeed = new Float32Array(dustCount);
const dustSize = new Float32Array(dustCount);
const dustCol = new Float32Array(dustCount * 3);
const cWarm = new THREE.Color(0xcfd8e3), cIce = new THREE.Color(ICE);
for (let i = 0; i < dustCount; i++) {
  const a = Math.random() * Math.PI * 2;
  const r = Math.pow(Math.random(), 0.65) * (i % 3 === 0 ? 10.5 : 5.4);
  dustPos[i * 3] = Math.cos(a) * r;
  dustPos[i * 3 + 1] = -13.2 + Math.random() * 21.5;
  dustPos[i * 3 + 2] = Math.sin(a) * r - (dustPos[i * 3 + 1] < -3 ? 2.0 : 0);
  dustSeed[i] = Math.random();
  dustSize[i] = 0.6 + Math.random() * 1.7;
  const c = cWarm.clone().lerp(cIce, Math.random() * 0.72);
  dustCol[i * 3] = c.r; dustCol[i * 3 + 1] = c.g; dustCol[i * 3 + 2] = c.b;
}
const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 1));
dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dustSize, 1));
dustGeo.setAttribute('aColor', new THREE.BufferAttribute(dustCol, 3));
const dustMat = new THREE.ShaderMaterial({
  uniforms: {
    uTime: { value: 0 }, uPixelRatio: { value: renderer.getPixelRatio() },
    uImpulse: { value: 0 }, uOpacity: { value: 0.35 },
  },
  vertexShader: `
    attribute float aSeed, aSize; attribute vec3 aColor;
    uniform float uTime, uPixelRatio, uImpulse;
    varying float vA; varying vec3 vC;
    void main(){
      vec3 p = position;
      p.x += sin(uTime * 0.25 + aSeed * 6.283) * 0.42 + uImpulse * sin(aSeed * 13.0) * 0.3;
      p.y += cos(uTime * 0.19 + aSeed * 4.1) * 0.34 + uImpulse * 0.55;
      p.z += sin(uTime * 0.21 + aSeed * 9.3) * 0.36;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      float tw = 0.45 + 0.55 * sin(uTime * 1.5 + aSeed * 17.0);
      vA = tw * (0.35 + abs(uImpulse) * 0.45);
      vC = aColor;
      gl_PointSize = aSize * uPixelRatio * (26.0 / max(0.6, -mv.z));
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    uniform float uOpacity; varying float vA; varying vec3 vC;
    void main(){
      float d = length(gl_PointCoord - 0.5);
      gl_FragColor = vec4(vC, smoothstep(0.5, 0.0, d) * vA * uOpacity);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
scene.add(new THREE.Points(dustGeo, dustMat));

/* --- 200 короткоживущих искр: всплеск при смене секции --- */
const SPARK_MAX = 200;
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
      gl_PointSize = (2.0 + vA * 6.0) * uDpr * (3.0 / max(0.5, -mv.z));
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: `
    varying float vA;
    void main(){
      float d = length(gl_PointCoord - 0.5);
      gl_FragColor = vec4(vec3(0.6, 0.9, 1.0), smoothstep(0.5, 0.0, d) * vA);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
scene.add(new THREE.Points(burstGeo, burstMat));

function burstSparks(center) {
  if (REDUCED) return;
  const n = MOBILE ? 80 : SPARK_MAX;
  for (let i = 0; i < n; i++) {
    sparkP[i * 3] = center.x + (Math.random() - 0.5) * 2.4;
    sparkP[i * 3 + 1] = center.y + (Math.random() - 0.5) * 2.4;
    sparkP[i * 3 + 2] = center.z + (Math.random() - 0.5) * 2.4;
    sparkV[i * 3] = (Math.random() - 0.5) * 1.4;
    sparkV[i * 3 + 1] = (Math.random() - 0.2) * 1.2;
    sparkV[i * 3 + 2] = (Math.random() - 0.5) * 1.4;
    sparkL[i] = 0.7 + Math.random() * 0.9;
  }
  burstGeo.attributes.position.needsUpdate = true;
  burstGeo.attributes.aLife.needsUpdate = true;
}

/* --- 4 луча света: конусы с аддитивным градиентом и радиальными штрихами --- */
const rayMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
  vertexShader: `varying vec2 vUv; varying vec3 vN;
    void main(){ vUv = uv; vN = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform float uTime, uIntensity; varying vec2 vUv; varying vec3 vN;
    void main(){
      float ang = atan(vN.z, vN.x);
      float streaks = 0.55 + 0.45 * sin(ang * 11.0 + uTime * 0.08)
                    * sin(ang * 5.0 - uTime * 0.05);
      float vert = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.45, vUv.y);
      float a = vert * streaks * 0.085 * uIntensity;
      gl_FragColor = vec4(0.55, 0.80, 1.0, a);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
const rays = [];
const raySpots = [
  { p: [0.4, 4.0, -0.6], r: 2.6, h: 17, rz: 0.06 },
  { p: [-2.0, 1.0, -2.2], r: 2.2, h: 16, rz: -0.12 },
  { p: [2.2, -1.0, -1.4], r: 2.4, h: 15, rz: 0.14 },
  { p: [-0.3, -4.2, -3.4], r: 3.1, h: 14, rz: -0.05 },
];
for (let i = 0; i < (MOBILE ? 2 : raySpots.length); i++) {
  const rs = raySpots[i];
  const m = new THREE.Mesh(new THREE.ConeGeometry(rs.r, rs.h, 24, 1, true), rayMat);
  m.position.set(...rs.p);
  m.rotation.z = rs.rz;
  m.renderOrder = 2;
  scene.add(m);
  rays.push(m);
}

/* --- каустика (Voronoi) на полу, пьедестале и стенах --- */
const causticMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 }, uScroll: { value: 0 }, uIntensity: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform float uTime, uScroll, uIntensity; varying vec2 vUv;
    vec2 h2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
    float vor(vec2 x){
      vec2 n = floor(x), f = fract(x); float md = 8.0;
      for(int j = -1; j <= 1; j++) for(int i = -1; i <= 1; i++){
        vec2 g = vec2(float(i), float(j)), o = h2(n + g);
        o = 0.5 + 0.5 * sin(uTime * 0.5 + 6.2831 * o);
        vec2 r = g + o - f; md = min(md, dot(r, r));
      }
      return sqrt(md);
    }
    void main(){
      vec2 uv = vUv * 7.0 + vec2(uScroll * 0.9, uScroll * 0.4);
      float c1 = pow(1.0 - smoothstep(0.02, 0.46, vor(uv)), 3.2);
      float c2 = pow(1.0 - smoothstep(0.02, 0.42, vor(uv * 1.6 + 3.1 - uScroll * 0.3)), 3.5);
      float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x)
                 * smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
      float a = (c1 + c2 * 0.65) * edge * 0.28 * uIntensity;
      gl_FragColor = vec4(0.5, 0.86, 1.0, a);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
const causticDecals = [
  { p: [0, -13.74, -2.0], r: [-Math.PI / 2, 0, 0], s: [20, 20] },
  { p: [PEDESTAL_POS.x, PEDESTAL_POS.y + 0.77, PEDESTAL_POS.z], r: [-Math.PI / 2, 0, 0], s: [1.9, 1.9] },
  { p: [-9.6, -10.2, -3.0], r: [0, Math.PI / 2.4, 0], s: [9, 9] },
  { p: [9.6, -10.0, -3.0], r: [0, -Math.PI / 2.4, 0], s: [9, 9] },
];
for (let i = 0; i < (MOBILE ? 2 : causticDecals.length); i++) {
  const d = causticDecals[i];
  const m = new THREE.Mesh(new THREE.PlaneGeometry(d.s[0], d.s[1]), causticMat);
  m.position.set(...d.p);
  m.rotation.set(...d.r);
  m.renderOrder = 1;
  scene.add(m);
}

/* ============================================================
   5. ПОСТ-ОБРАБОТКА: BLOOM → DOF → ГРЕЙДИНГ → OUTPUT
   ============================================================ */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

const bloom = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.9, 0.6, 0.82
);
composer.addPass(bloom);

const bokeh = new BokehPass(scene, camera, {
  focus: 3.0, aperture: 0.00015, maxblur: 0.012,
});
bokeh.enabled = false;
composer.addPass(bokeh);

const grade = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrain: { value: 0.04 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uGrain; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      // холодный подъём теней (в линейном пространстве — тонко)
      c += vec3(0.0025, 0.006, 0.014) * (1.0 - smoothstep(0.0, 0.45, lum));
      // ледяное усиление светов
      c += vec3(0.025, 0.055, 0.085) * pow(smoothstep(0.42, 1.0, lum), 1.5);
      c = mix(vec3(lum), c, 1.06);
      // виньетка
      float v = smoothstep(0.98, 0.24, length((vUv - 0.5) * vec2(1.0, 0.86)));
      c *= mix(0.58, 1.0, v);
      // плёночное зерно (0.04 в отображаемом пространстве)
      float g = fract(sin(dot(vUv * vec2(1234.5, 5678.9) + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      c += g * uGrain * 0.08;
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
});
composer.addPass(grade);
composer.addPass(new OutputPass());

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  composer.setPixelRatio(dpr);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  dustMat.uniforms.uPixelRatio.value = dpr;
  facetSparks.material.uniforms.uDpr.value = dpr;
  burstMat.uniforms.uDpr.value = dpr;
}
resize();

/* ============================================================
   6. ХОРЕОГРАФИЯ СКРОЛЛА · HUD · ЗВУК · ЦИКЛ
   ============================================================ */
const KEYS = [
  { p: [0, 2.6, 7.6], l: [0, 0.4, 0] },          // s0 Устье
  { p: [0.9, -2.2, 5.6], l: [0, -4.6, -1.2] },   // s1 Спуск
  { p: [2.8, -7.0, 0.8], l: [0, -8.2, -3.0] },   // s2 Кристальный зал
  { p: [1.05, -8.0, -0.85], l: [0, -8.2, -3.0] },// s3 Макро
  { p: [-2.3, -10.6, 0.5], l: [0, -13.1, -3.0] },// s4 Происхождение
  { p: [0, -9.4, 2.7], l: [0, -9.0, -3.0] },     // s5 Резерв
];

const vTmpA = new THREE.Vector3(), vTmpB = new THREE.Vector3();
const camTarget = new THREE.Vector3(), lookTarget = new THREE.Vector3();
const mouse = { x: 0, y: 0 };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function scrollProgress() {
  const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  return clamp(window.scrollY / max, 0, 1) * (KEYS.length - 1);
}

function cameraAt(t, outP, outL) {
  const i = clamp(Math.floor(t), 0, KEYS.length - 2);
  const k0 = KEYS[i], k1 = KEYS[i + 1];
  const f = smooth(0, 1, t - i);
  outP.set(
    THREE.MathUtils.lerp(k0.p[0], k1.p[0], f),
    THREE.MathUtils.lerp(k0.p[1], k1.p[1], f),
    THREE.MathUtils.lerp(k0.p[2], k1.p[2], f)
  );
  outL.set(
    THREE.MathUtils.lerp(k0.l[0], k1.l[0], f),
    THREE.MathUtils.lerp(k0.l[1], k1.l[1], f),
    THREE.MathUtils.lerp(k0.l[2], k1.l[2], f)
  );
  // в секции «Макро» камера орбитит вокруг кольца
  const m = Math.max(0, 1 - Math.abs(t - 3));
  if (m > 0) {
    const ang = (t - 3) * 1.15 + 0.42;
    const rad = 2.35;
    outP.x = THREE.MathUtils.lerp(outP.x, RING_POS.x + Math.sin(ang) * rad, m);
    outP.y = THREE.MathUtils.lerp(outP.y, RING_POS.y + 0.12 + Math.sin(ang * 2) * 0.16, m);
    outP.z = THREE.MathUtils.lerp(outP.z, RING_POS.z + Math.cos(ang) * rad, m);
    outL.lerp(RING_POS, m);
  }
  if (!MOBILE && !REDUCED) {
    outP.x += mouse.x * 0.28;
    outP.y += mouse.y * 0.18;
  }
}

const panels = [...document.querySelectorAll('.panel')];
const idxNum = document.getElementById('idxNum');
const idxName = document.getElementById('idxName');
const depthFill = document.getElementById('depthFill');
const depthNum = document.getElementById('depthNum');
let tTarget = 0, tCur = 0, section = -1, impulse = 0, lastScrollY = window.scrollY;

function setSection(n) {
  if (n === section) return;
  section = n;
  idxNum.textContent = String(n + 1).padStart(2, '0') + '/06';
  idxName.textContent = panels[n]?.dataset.name || '';
  const focus = n >= 2 ? RING_POS : vTmpA.copy(camera.position).add(new THREE.Vector3(0, 0, -3));
  burstSparks(focus);
  playChime(n);
}

const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) e.target.classList.add('in');
  }
}, { threshold: 0.22 });
document.querySelectorAll('[data-reveal]').forEach((el) => {
  if (REDUCED) el.classList.add('in'); else io.observe(el);
});

/* --- звук: эмбиент пещеры + хрустальный перезвон --- */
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
  if (audioCtx) {
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return;
  }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    master = audioCtx.createGain();
    master.gain.value = 0.5;
    master.connect(audioCtx.destination);
    const len = Math.floor(audioCtx.sampleRate * 3);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const d = buf.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < len; i++) {
      brown = (brown + 0.022 * (Math.random() * 2 - 1)) / 1.022;
      d[i] = brown * 3.4;
    }
    const src = audioCtx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 220;
    const wind = audioCtx.createGain(); wind.gain.value = 0.32;
    src.connect(lp).connect(wind).connect(master);
    src.start();
    muted = false;
    syncMuteUI();
  } catch (e) { /* аудио недоступно */ }
}

function playDrip() {
  if (!audioCtx || muted) return;
  const t = audioCtx.currentTime;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'sine';
  const f = 640 + Math.random() * 520;
  o.frequency.setValueAtTime(f, t);
  o.frequency.exponentialRampToValueAtTime(f * 1.75, t + 0.09);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.09, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + 0.26);
}

function playChime(n) {
  if (!audioCtx || muted) return;
  const t = audioCtx.currentTime;
  const notes = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25];
  [1, 1.5, 2].forEach((mul, k) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = k === 0 ? 'sine' : 'triangle';
    o.frequency.value = notes[n] * mul;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.055 / (k + 1), t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4 - k * 0.25);
    o.connect(g).connect(master);
    o.start(t); o.stop(t + 1.5);
  });
}

muteBtn.addEventListener('click', () => {
  if (!audioCtx) { initAudio(); return; }
  muted = !muted;
  if (master) master.gain.setTargetAtTime(muted ? 0 : 0.5, audioCtx.currentTime, 0.08);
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

const ctaBtn = document.getElementById('ctaBtn');
ctaBtn.setAttribute('href', 'mailto:pay4ook@example.com?subject=' + encodeURIComponent('Резерв кольца «Эхо глубины»'));

/* --- ввод --- */
window.addEventListener('pointermove', (e) => {
  mouse.x = (e.clientX / window.innerWidth - 0.5) * 2;
  mouse.y = -(e.clientY / window.innerHeight - 0.5) * 2;
}, { passive: true });
window.addEventListener('resize', () => { resize(); if (REDUCED) renderStatic(); });

function updateHUD(t) {
  const depth = Math.round(t * 24);
  depthFill.style.height = (t / (KEYS.length - 1) * 100).toFixed(1) + '%';
  depthNum.innerHTML = depth + '&nbsp;м';
  const n = clamp(Math.round(t), 0, 5);
  idxNum.textContent = String(n + 1).padStart(2, '0') + '/06';
  idxName.textContent = panels[n]?.dataset.name || '';
}

function applyAtmosphere(t, time, imp) {
  const smokeD = 0.45 + t * 0.11;
  for (const m of smokePlanes) {
    m.material.uniforms.uTime.value = time;
    m.material.uniforms.uDensity.value = smokeD;
    m.quaternion.copy(camera.quaternion);
  }
  dustMat.uniforms.uTime.value = time;
  dustMat.uniforms.uImpulse.value = imp;
  dustMat.uniforms.uOpacity.value = 0.18 + smooth(0, 2.2, t) * 0.52;
  rayMat.uniforms.uTime.value = time;
  rayMat.uniforms.uIntensity.value = smooth(0.6, 3.1, t);
  causticMat.uniforms.uTime.value = time;
  causticMat.uniforms.uScroll.value = t * 0.65;
  causticMat.uniforms.uIntensity.value = smooth(1.5, 3.0, t);
  ripple.material.uniforms.uTime.value = time;
  ripple.material.uniforms.uAmp.value = 0.5 + smooth(3.5, 4.6, t) * 0.6;
  facetSparks.material.uniforms.uTime.value = time;
  facetSparks.material.uniforms.uBoost.value = smooth(2.4, 3.2, t);
  const cg = 0.45 + smooth(1.2, 2.8, t) * 0.85;
  for (const c of clusters) {
    if (c.glow) c.glow.intensity = 7 * cg * (0.9 + 0.1 * Math.sin(time * 0.8 + c.seed));
  }
  scene.fog.density = 0.038 + smooth(0, 2.0, t) * 0.014;
  bloom.strength = 0.9 + smooth(4.5, 5.0, t) * 0.55;
  grade.uniforms.uTime.value = time;
}

function renderStatic() {
  cameraAt(2.4, camTarget, lookTarget);
  camera.position.copy(camTarget);
  camera.lookAt(lookTarget);
  applyAtmosphere(2.4, 0, 0);
  ring.rotation.y = 0.6; ring.rotation.z = 0.06;
  ring.position.copy(RING_POS);
  bokeh.enabled = false;
  composer.render();
}

if (REDUCED) {
  renderStatic();
  updateHUD(0);
  window.addEventListener('scroll', () => updateHUD(scrollProgress() / 5), { passive: true });
} else {
  cameraAt(0, camTarget, lookTarget);
  camera.position.copy(camTarget);
  camera.lookAt(lookTarget);
  let running = true, last = performance.now(), elapsed = 0;
  let fpsAcc = 0, fpsFrames = 0, tuned = false;

  function frame(now) {
    if (!running) return;
    requestAnimationFrame(frame);
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    elapsed += dt;

    tTarget = scrollProgress();
    tCur += (tTarget - tCur) * (1 - Math.exp(-3.2 * dt));
    const dScroll = window.scrollY - lastScrollY;
    lastScrollY = window.scrollY;
    impulse += (clamp(dScroll / 45, -1.6, 1.6) - impulse) * (1 - Math.exp(-6 * dt));

    setSection(clamp(Math.round(tTarget), 0, 5));
    updateHUD(tCur);

    cameraAt(tCur, camTarget, lookTarget);
    camera.position.lerp(camTarget, 1 - Math.exp(-4.5 * dt));
    camera.lookAt(lookTarget);
    applyAtmosphere(tCur, elapsed, impulse);

    ring.rotation.y = elapsed * 0.26 + tCur * 1.3;
    ring.rotation.z = 0.06 + Math.sin(elapsed * 0.45) * 0.02;
    ring.position.y = RING_POS.y + Math.sin(elapsed * 0.7) * 0.08;

    if (sparkL[0] >= 0) {
      let dirty = false;
      for (let i = 0; i < SPARK_MAX; i++) {
        if (sparkL[i] > 0) {
          sparkL[i] -= dt * 1.15;
          sparkP[i * 3] += sparkV[i * 3] * dt;
          sparkP[i * 3 + 1] += sparkV[i * 3 + 1] * dt;
          sparkP[i * 3 + 2] += sparkV[i * 3 + 2] * dt;
          sparkV[i * 3 + 1] -= dt * 0.35;
          dirty = true;
        }
      }
      if (dirty) {
        burstGeo.attributes.position.needsUpdate = true;
        burstGeo.attributes.aLife.needsUpdate = true;
      }
    }

    dripClock -= dt;
    if (dripClock <= 0) { playDrip(); dripClock = 2.2 + Math.random() * 4.5; }

    bokeh.enabled = !MOBILE && tCur > 2.55 && tCur < 3.55;
    if (bokeh.enabled) bokeh.uniforms['focus'].value = camera.position.distanceTo(RING_POS);

    composer.render();

    // авто-качество: один раз снижаем DPR при просадке FPS
    fpsAcc += dt; fpsFrames++;
    if (!tuned && fpsAcc > 3) {
      tuned = true;
      if (fpsFrames / fpsAcc < 48 && renderer.getPixelRatio() > 1.15) {
        renderer.setPixelRatio(1.15);
        composer.setPixelRatio(1.15);
        dustMat.uniforms.uPixelRatio.value = 1.15;
        facetSparks.material.uniforms.uDpr.value = 1.15;
        burstMat.uniforms.uDpr.value = 1.15;
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { running = false; }
    else if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
  });
  requestAnimationFrame(frame);
}
