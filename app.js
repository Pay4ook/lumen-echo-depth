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
const VOID_R = 6;
const FLOOR_Y = 0;
const CEIL_Y = 9;
const CAM_R_MAX = 4.4;
const CAM_R_CLAMP = 4.6;
const CAM_Y_MIN = 1.2;
const CAM_Y_MAX = 8.2;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const remap = (v, a, b) => clamp01((v - a) / (b - a));
const segment = (v, a, b, c, d) => {
  const t = remap(v, a, b);
  const o = 1 - remap(v, c, d);
  return smooth(Math.min(t, o));
};
const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

const root = document.documentElement;
const canvas = document.getElementById('scene');
const hudIndex = document.getElementById('hudIndex');
const depthVal = document.getElementById('depthVal');
const depthFill = document.getElementById('depthFill');
const depthRail = document.getElementById('depthRail');
const btnQuality = document.getElementById('btnQuality');
const btnSound = document.getElementById('btnSound');
const whiteInsert = document.getElementById('whiteInsert');
const whiteCanvas = document.getElementById('whiteCanvas');
const whiteShadow = document.querySelector('.white-shadow');
const specSpans = Array.from(document.querySelectorAll('#specLines span'));
const panels = Array.from(document.querySelectorAll('.panel[data-depth]'));

const state = {
  progress: 0,
  targetProgress: 0,
  velocity: 0,
  section: 0,
  quality: 1,
  sound: false,
  audio: null,
  pointerX: 0,
  pointerY: 0,
  pointerTX: 0,
  pointerTY: 0,
  width: innerWidth,
  height: innerHeight,
  time: 0
};

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !MOBILE,
  alpha: false,
  powerPreference: 'high-performance'
});
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, DPR_CAP));
renderer.setSize(state.width, state.height, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.setClearColor(FOG_COLOR, 1);
// three r160 uses physically-correct lighting by default

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);
scene.background = new THREE.Color(FOG_COLOR);

const camera = new THREE.PerspectiveCamera(44, state.width / state.height, 0.1, 60);
camera.position.set(0, 6.2, 3.2);

const whiteScene = new THREE.Scene();
whiteScene.background = new THREE.Color(0xf2f0ec);
const whiteCamera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
whiteCamera.position.set(0, 0.45, 4.8);
whiteCamera.lookAt(0, 0.18, 0);

const whiteRenderer = new THREE.WebGLRenderer({
  canvas: whiteCanvas,
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance'
});
whiteRenderer.setPixelRatio(Math.min(devicePixelRatio || 1, DPR_CAP));
whiteRenderer.setSize(640, 820, false);
whiteRenderer.outputColorSpace = THREE.SRGBColorSpace;
whiteRenderer.toneMapping = THREE.ACESFilmicToneMapping;
whiteRenderer.toneMappingExposure = 1.28;
whiteRenderer.setClearColor(0x000000, 0);

const pmrem = new THREE.PMREMGenerator(renderer);
const envTex = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
scene.environment = envTex;
whiteScene.environment = envTex;

/* -------------------- rock: PBR + fbm-strata fallback -------------------- */
const texLoader = new THREE.TextureLoader();
const ROCK_BASE = 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_boulder_cracked/rock_boulder_cracked_';
const texState = { ok: 0, err: 0, total: 4, settled: false };

function tuneTex(t, srgb) {
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3.5, 3.5);
  t.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy() || 1, 8);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

const rockMat = new THREE.MeshStandardMaterial({
  color: 0x9fb4c0,
  roughness: 0.96,
  metalness: 0.02,
  envMapIntensity: 0.35,
  side: THREE.BackSide,
  dithering: true
});
const floorMat = new THREE.MeshStandardMaterial({
  color: 0x8fa1ad,
  roughness: 0.98,
  metalness: 0.02,
  envMapIntensity: 0.22,
  side: THREE.FrontSide,
  dithering: true
});
const pedestalMat = new THREE.MeshStandardMaterial({
  color: 0x9aaab5,
  roughness: 0.92,
  metalness: 0.02,
  envMapIntensity: 0.25,
  side: THREE.FrontSide,
  dithering: true
});

function fallbackStrataMaterial(baseColor, side) {
  // Procedural fbm strata fallback (banding + detail) — no cells/cells.
  return new THREE.ShaderMaterial({
    side,
    uniforms: {
      uColor: { value: new THREE.Color(baseColor) },
      uIce: { value: new THREE.Color(0x86c7dd) },
      uFogColor: { value: new THREE.Color(FOG_COLOR) },
      uFogDensity: { value: FOG_DENSITY },
      uTime: { value: 0 }
    },
    fog: false,
    vertexShader: `varying vec3 vW;
      varying vec3 vN;
      varying vec2 vUv;
      void main(){
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        vUv = uv;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `uniform vec3 uColor;
      uniform vec3 uIce;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      varying vec3 vW;
      varying vec3 vN;
      varying vec2 vUv;

      float hash(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      float noise(vec3 p){
        vec3 i=floor(p); vec3 f=fract(p); f=f*f*(3.0-2.0*f);
        float n000=hash(i+vec3(0,0,0)); float n100=hash(i+vec3(1,0,0));
        float n010=hash(i+vec3(0,1,0)); float n110=hash(i+vec3(1,1,0));
        float n001=hash(i+vec3(0,0,1)); float n101=hash(i+vec3(1,0,1));
        float n011=hash(i+vec3(0,1,1)); float n111=hash(i+vec3(1,1,1));
        return mix(mix(mix(n000,n100,f.x),mix(n010,n110,f.x),f.y),
                   mix(mix(n001,n101,f.x),mix(n011,n111,f.x),f.y),f.z);
      }
      float fbm(vec3 p){
        float v=0.0; float a=0.55;
        for(int i=0;i<5;i++){ v+=a*noise(p); p=p*2.1 + vec3(11.3,7.1,3.7); a*=0.55; }
        return v;
      }
      void main(){
        vec3 N = normalize(vN);
        vec3 p = vW * 0.55;
        float n1 = fbm(p);
        float n2 = fbm(p * 2.4 + 4.0);
        float bands = sin((vW.y * 2.6 + n1 * 2.2) * 3.14159);
        float strata = smoothstep(-0.15, 0.25, bands) * 0.18;
        float macro = n1 * 0.35;
        float detail = n2 * 0.22;
        float dark = smoothstep(0.62, 0.18, n1 + detail * 0.5) * 0.18;
        vec3 col = uColor * (0.58 + macro + detail + strata - dark);
        col = mix(col, uColor * 0.45, smoothstep(0.75, 0.95, n2) * 0.15);
        float crease = smoothstep(0.55, 0.78, n2) * (1.0 - abs(N.y));
        col += uIce * crease * 0.06;
        float e = 0.08;
        float nx = fbm(p + vec3(e,0.0,0.0)) - fbm(p - vec3(e,0.0,0.0));
        float ny = fbm(p + vec3(0.0,e,0.0)) - fbm(p - vec3(0.0,e,0.0));
        float nz = fbm(p + vec3(0.0,0.0,e)) - fbm(p - vec3(0.0,0.0,e));
        N = normalize(N + vec3(nx,ny,nz) * 0.35);
        vec3 L = normalize(vec3(1.8, 3.5, 1.5));
        vec3 V = normalize(cameraPosition - vW);
        float diff = max(dot(N,L), 0.0);
        float hemi = 0.55 + 0.45 * N.y;
        float spec = pow(max(dot(reflect(-L,N), V), 0.0), 18.0) * 0.06;
        col = col * (0.22 + hemi * 0.55 + diff * 0.55) + spec * vec3(0.75,0.86,0.92);
        float fogF = 1.0 - exp(-uFogDensity * length(cameraPosition - vW) * 0.72);
        col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
        col = clamp(col, 0.0, 1.0);
        gl_FragColor = vec4(col, 1.0);
      }`
  });
}

let rockFallback = fallbackStrataMaterial(0x97a9b5, THREE.BackSide);
let floorFallback = fallbackStrataMaterial(0x8f9faa, THREE.FrontSide);
let pedestalFallback = fallbackStrataMaterial(0x98a8b3, THREE.FrontSide);

function markTex(settledOk) {
  texState.ok += settledOk ? 1 : 0;
  texState.err += settledOk ? 0 : 1;
  if (texState.ok + texState.err < texState.total || texState.settled) return;
  texState.settled = true;
  if (texState.ok === texState.total) {
    // swap to PBR
    rockMat.map = tuneTex(rockMat.map, true);
    rockMat.normalMap = tuneTex(rockMat.normalMap, false);
    rockMat.roughnessMap = tuneTex(rockMat.roughnessMap, false);
    rockMat.displacementMap = tuneTex(rockMat.displacementMap, false);
    rockMat.displacementScale = 0.25;
    rockMat.normalScale = new THREE.Vector2(0.8, 0.8);
    rockMat.needsUpdate = true;

    floorMat.map = tuneTex(floorMat.map.clone(), true);
    floorMat.normalMap = tuneTex(floorMat.normalMap.clone(), false);
    floorMat.roughnessMap = tuneTex(floorMat.roughnessMap.clone(), false);
    floorMat.normalScale = new THREE.Vector2(0.7, 0.7);
    floorMat.needsUpdate = true;

    pedestalMat.map = tuneTex(pedestalMat.map.clone(), true);
    pedestalMat.normalMap = tuneTex(pedestalMat.normalMap.clone(), false);
    pedestalMat.roughnessMap = tuneTex(pedestalMat.roughnessMap.clone(), false);
    pedestalMat.normalScale = new THREE.Vector2(0.6, 0.6);
    pedestalMat.needsUpdate = true;

    caveWall.material = rockMat;
    caveFloor.material = floorMat;
    pedestal.material = pedestalMat;
    outcrop.material = pedestalMat;
  } else {
    // keep procedural strata fallback
    caveWall.material = rockFallback;
    caveFloor.material = floorFallback;
    pedestal.material = pedestalFallback;
    outcrop.material = pedestalFallback;
  }
  console.log('[lamen] rock textures ok=' + texState.ok + ' err=' + texState.err + ' fallback=' + (texState.ok !== texState.total));
}

function loadRockTextures() {
  const diff = texLoader.load(ROCK_BASE + 'diff_1k.jpg', () => markTex(true), undefined, () => markTex(false));
  const nor = texLoader.load(ROCK_BASE + 'nor_gl_1k.jpg', () => markTex(true), undefined, () => markTex(false));
  const rough = texLoader.load(ROCK_BASE + 'rough_1k.jpg', () => markTex(true), undefined, () => markTex(false));
  const disp = texLoader.load(ROCK_BASE + 'disp_1k.jpg', () => markTex(true), undefined, () => markTex(false));
  rockMat.map = diff;
  rockMat.normalMap = nor;
  rockMat.roughnessMap = rough;
  rockMat.displacementMap = disp;
  floorMat.map = diff;
  floorMat.normalMap = nor;
  floorMat.roughnessMap = rough;
  pedestalMat.map = diff;
  pedestalMat.normalMap = nor;
  pedestalMat.roughnessMap = rough;
}

/* -------------------- cave geometry -------------------- */
const caveGroup = new THREE.Group();
scene.add(caveGroup);

const wallGeo = new THREE.CylinderGeometry(VOID_R, VOID_R * 1.02, CEIL_Y - FLOOR_Y, 128, 64, true);
wallGeo.translate(0, (CEIL_Y + FLOOR_Y) / 2, 0);
const caveWall = new THREE.Mesh(wallGeo, rockFallback);
caveWall.receiveShadow = false;
caveGroup.add(caveWall);

const floorGeo = new THREE.CircleGeometry(VOID_R * 1.02, 96);
floorGeo.rotateX(-Math.PI / 2);
floorGeo.translate(0, FLOOR_Y, 0);
const caveFloor = new THREE.Mesh(floorGeo, floorFallback);
caveGroup.add(caveFloor);

const ceilGeo = new THREE.CircleGeometry(VOID_R * 1.0, 64);
ceilGeo.rotateX(Math.PI / 2);
ceilGeo.translate(0, CEIL_Y, 0);
const caveCeil = new THREE.Mesh(ceilGeo, rockFallback.clone());
caveGroup.add(caveCeil);

// load PBR textures (fallback stays if any fail)
loadRockTextures();

/* -------------------- stalactites (irregular, non-emissive) -------------------- */
const stalGroup = new THREE.Group();
caveGroup.add(stalGroup);
const stalMat = new THREE.MeshStandardMaterial({
  color: 0x8f9eaa,
  roughness: 0.96,
  metalness: 0.02,
  envMapIntensity: 0.18
});
function addStalactite(x, z, h, r) {
  const seg = 7;
  const geo = new THREE.CylinderGeometry(r * 0.18, r, h, seg, 6, true);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = (y + h / 2) / h;
    const n = Math.sin(i * 12.3) * 0.18 + Math.cos(i * 7.7) * 0.12;
    const wobble = (1 - t) * n * r;
    pos.setX(i, pos.getX(i) + wobble);
    pos.setZ(i, pos.getZ(i) + wobble * 0.7);
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, stalMat);
  m.position.set(x, CEIL_Y - h / 2 - 0.05, z);
  m.rotation.y = (x * 1.3 + z * 0.7);
  stalGroup.add(m);
}
const stalSeed = [[-2.2,-2.4,1.8,0.42], [2.0,-1.8,1.4,0.34], [1.8,2.3,2.1,0.48], [-2.6,1.4,1.2,0.28], [0.8,-2.9,1.0,0.24], [-0.6,2.8,1.6,0.36], [3.0,0.5,0.9,0.2], [-3.1,-0.6,1.1,0.25], [0.2,1.2,2.4,0.52], [-1.2,-0.8,0.8,0.18]];
for (const s of stalSeed) addStalactite(s[0], s[1], s[2], s[3]);

/* -------------------- crystals (embedded, weak glow) -------------------- */
const crystalGroup = new THREE.Group();
caveGroup.add(crystalGroup);
const crystalMat = new THREE.MeshPhysicalMaterial({
  color: 0xd8eef6,
  metalness: 0.0,
  roughness: 0.12,
  transmission: 0.9,
  thickness: 0.8,
  ior: 1.6,
  clearcoat: 0.4,
  clearcoatRoughness: 0.2,
  attenuationColor: new THREE.Color(0xa9d8ea),
  attenuationDistance: 1.8,
  transparent: true,
  opacity: 0.95
});
const crystalGeo = new THREE.OctahedronGeometry(1, 0);
const crystalSeeds = [
  [-3.2, 1.2, -2.2, 0.22, 0.8], [3.4, 2.6, -1.0, 0.16, 0.6], [-2.8, 5.4, 2.0, 0.18, 0.7],
  [3.1, 4.8, 2.3, 0.14, 0.5], [-1.6, 2.2, 3.3, 0.12, 0.5], [2.4, 1.6, 3.0, 0.15, 0.55],
  [-3.7, 3.6, 0.6, 0.13, 0.45], [1.2, 6.4, -3.2, 0.17, 0.6]
];
for (const c of crystalSeeds) {
  const m = new THREE.Mesh(crystalGeo, crystalMat);
  m.position.set(c[0], c[1], c[2]);
  m.scale.setScalar(c[3] * (1.1 + c[4]));
  m.rotation.set(c[0]*0.3, c[2]*0.2, c[1]*0.15);
  crystalGroup.add(m);
}
// weak crack-only glow (very subtle)
const crackGlow = new THREE.PointLight(0x86c7dd, 0.8, 5, 2);
crackGlow.position.set(-2.8, 2.6, -1.8);
caveGroup.add(crackGlow);
const crackGlow2 = new THREE.PointLight(0x86c7dd, 0.45, 4, 2);
crackGlow2.position.set(2.6, 5.0, 2.0);
caveGroup.add(crackGlow2);

/* -------------------- outcrop + pedestal -------------------- */
const outcropGeo = new THREE.CylinderGeometry(0.95, 1.45, 0.9, 10, 5, false);
const outcropPos = outcropGeo.attributes.position;
for (let i = 0; i < outcropPos.count; i++) {
  const x = outcropPos.getX(i), y = outcropPos.getY(i), z = outcropPos.getZ(i);
  const n = Math.sin(x * 4.2 + z * 3.1) * 0.08 + Math.cos(x * 2.4 - z * 5.2) * 0.05;
  outcropPos.setX(i, x + n * 0.5);
  outcropPos.setZ(i, z + n * 0.4);
  if (y > 0.2) outcropPos.setY(i, y + Math.abs(n) * 0.35);
}
outcropGeo.computeVertexNormals();
const outcrop = new THREE.Mesh(outcropGeo, pedestalFallback);
outcrop.position.set(1.9, FLOOR_Y + 0.45, -1.2);
caveGroup.add(outcrop);

const pedestalGeo = new THREE.CylinderGeometry(0.62, 0.95, 0.72, 12, 4, false);
const ppos = pedestalGeo.attributes.position;
for (let i = 0; i < ppos.count; i++) {
  const x = ppos.getX(i), y = ppos.getY(i), z = ppos.getZ(i);
  const n = Math.sin(x * 6.1 + z * 4.3) * 0.03;
  ppos.setX(i, x + n);
  ppos.setZ(i, z + n * 0.6);
  if (y > 0.15) ppos.setY(i, y + Math.max(0, n) * 0.8);
}
pedestalGeo.computeVertexNormals();
const pedestal = new THREE.Mesh(pedestalGeo, pedestalFallback);
pedestal.position.set(0.0, FLOOR_Y + 0.36, 0.0);
caveGroup.add(pedestal);

/* -------------------- ring -------------------- */
function makeRing(scale = 1) {
  const g = new THREE.Group();
  const ptMat = new THREE.MeshStandardMaterial({
    color: 0xd7dde2,
    metalness: 1.0,
    roughness: 0.15,
    envMapIntensity: 1.8
  });
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.82, 0.085, 32, 120), ptMat);
  band.rotation.x = Math.PI / 2;
  g.add(band);

  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.1, 24), ptMat);
  seat.position.y = 0.86;
  g.add(seat);

  const prongGeo = new THREE.CylinderGeometry(0.018, 0.022, 0.34, 10);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const pr = new THREE.Mesh(prongGeo, ptMat);
    pr.position.set(Math.cos(a) * 0.14, 1.08, Math.sin(a) * 0.14);
    pr.rotation.z = Math.cos(a) * 0.2;
    pr.rotation.x = Math.sin(a) * 0.2;
    g.add(pr);
  }

  const diamondMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 0.0,
    roughness: 0.02,
    transmission: 1.0,
    thickness: 1.2,
    ior: 2.42,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    attenuationColor: new THREE.Color(0xf3fbff),
    attenuationDistance: 2.2,
    specularIntensity: 1,
    specularColor: new THREE.Color(0xffffff),
    envMapIntensity: 2.8
  });
  const diaGeo = new THREE.OctahedronGeometry(0.34, 0);
  diaGeo.scale(1, 1.35, 1);
  const dia = new THREE.Mesh(diaGeo, diamondMat);
  dia.position.y = 1.2;
  dia.castShadow = false;
  g.add(dia);

  const halo = new THREE.Mesh(
    new THREE.CircleGeometry(0.7, 48),
    new THREE.MeshBasicMaterial({ color: 0xd6f0fb, transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.02;
  g.add(halo);

  g.scale.setScalar(scale);
  g.userData.diamond = dia;
  g.userData.band = band;
  g.userData.halo = halo;
  return g;
}

const ring = makeRing(1);
scene.add(ring);

const outcropAnchor = new THREE.Vector3(1.9, FLOOR_Y + 0.9 + 0.30, -1.2);
const pedestalAnchor = new THREE.Vector3(0.0, FLOOR_Y + 0.72 + 0.30, 0.0);

const ringLight = new THREE.PointLight(0xcfe8f2, 2.2, 8, 2);
ringLight.position.set(0.8, 2.2, 1.4);
scene.add(ringLight);
const ringLight2 = new THREE.PointLight(0xfff5e6, 0.8, 6, 2);
ringLight2.position.set(-1.4, 1.6, -0.8);
scene.add(ringLight2);

const heroSpot = new THREE.SpotLight(0xeaf6fb, 8, 18, Math.PI / 8, 0.45, 1.2);
heroSpot.position.set(0.5, 6.2, 3.0);
heroSpot.target.position.copy(outcropAnchor);
scene.add(heroSpot);
scene.add(heroSpot.target);

const fill = new THREE.HemisphereLight(0xa9c3d2, 0x0a0f14, 0.18);
scene.add(fill);

/* -------------------- white scene ring -------------------- */
const whiteRing = makeRing(1);
whiteRing.position.set(0, -0.45, 0);
whiteScene.add(whiteRing);
const wKey = new THREE.DirectionalLight(0xffffff, 2.9);
wKey.position.set(3, 5, 4);
whiteScene.add(wKey);
const wFill = new THREE.DirectionalLight(0xdde8ef, 1.0);
wFill.position.set(-4, 2.5, 3);
whiteScene.add(wFill);
const wBack = new THREE.DirectionalLight(0xc8d8e5, 1.4);
wBack.position.set(-2.5, 3.5, -3.5);
whiteScene.add(wBack);
const wAmb = new THREE.AmbientLight(0xffffff, 0.45);
whiteScene.add(wAmb);
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(6, 6),
  new THREE.ShadowMaterial({ opacity: 0.08 })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.position.y = -0.45;
whiteScene.add(shadowPlane);

/* -------------------- atmosphere -------------------- */
function makeSmokeTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64,64,8,64,64,64);
  g.addColorStop(0,'rgba(210,225,235,0.22)');
  g.addColorStop(0.35,'rgba(180,200,215,0.12)');
  g.addColorStop(1,'rgba(180,200,215,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0,0,128,128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}
const smokeTex = makeSmokeTexture();
const smokeGroup = new THREE.Group();
caveGroup.add(smokeGroup);
const smokeMats = [];
const smokePlanes = [];
for (let i = 0; i < 2; i++) {
  const mat = new THREE.MeshBasicMaterial({
    map: smokeTex,
    color: 0xc8d8e2,
    transparent: true,
    opacity: 0.06,
    depthWrite: false,
    blending: THREE.NormalBlending
  });
  smokeMats.push(mat);
  const p = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 2.4), mat);
  p.position.set(i === 0 ? -0.8 : 1.0, 2.2 + i * 2.0, -0.4 + i * 0.6);
  p.rotation.y = i === 0 ? 0.25 : -0.2;
  smokeGroup.add(p);
  smokePlanes.push(p);
}

/* dust */
const DUST_COUNT = MOBILE ? 110 : 240;
const dustGeo = new THREE.BufferGeometry();
const dustPos = new Float32Array(DUST_COUNT * 3);
const dustVel = new Float32Array(DUST_COUNT);
for (let i = 0; i < DUST_COUNT; i++) {
  const a = Math.random() * Math.PI * 2;
  const r = Math.random() * (VOID_R - 0.8);
  dustPos[i * 3] = Math.cos(a) * r;
  dustPos[i * 3 + 1] = FLOOR_Y + 0.2 + Math.random() * (CEIL_Y - FLOOR_Y - 0.4);
  dustPos[i * 3 + 2] = Math.sin(a) * r;
  dustVel[i] = 0.08 + Math.random() * 0.16;
}
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
const dustMat = new THREE.PointsMaterial({
  color: 0xdce8ee,
  size: MOBILE ? 0.025 : 0.02,
  transparent: true,
  opacity: 0.26,
  depthWrite: false,
  blending: THREE.AdditiveBlending
});
const dust = new THREE.Points(dustGeo, dustMat);
caveGroup.add(dust);

/* sparks (<=10) */
const SPARK_MAX = 10;
const sparkGeo = new THREE.BufferGeometry();
const sparkPos = new Float32Array(SPARK_MAX * 3);
const sparkVel = [];
for (let i = 0; i < SPARK_MAX; i++) {
  sparkPos[i*3+1] = -999;
  sparkVel.push({v: new THREE.Vector3(), life: 0, max: 1});
}
sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
const sparkMat = new THREE.PointsMaterial({
  color: 0xdff6ff,
  size: 0.05,
  transparent: true,
  opacity: 0.0,
  depthWrite: false,
  blending: THREE.AdditiveBlending
});
const sparks = new THREE.Points(sparkGeo, sparkMat);
scene.add(sparks);

function burstSparks(origin, count = 8) {
  count = Math.min(count, SPARK_MAX);
  for (let i = 0; i < count; i++) {
    sparkPos[i*3] = origin.x + (Math.random() - 0.5) * 0.3;
    sparkPos[i*3+1] = origin.y + (Math.random() - 0.5) * 0.2;
    sparkPos[i*3+2] = origin.z + (Math.random() - 0.5) * 0.3;
    sparkVel[i].v.set((Math.random()-0.5)*0.5, 0.2 + Math.random()*0.8, (Math.random()-0.5)*0.5);
    sparkVel[i].life = 0.8 + Math.random() * 0.5;
    sparkVel[i].max = sparkVel[i].life;
  }
  for (let i = count; i < SPARK_MAX; i++) { sparkPos[i*3+1] = -999; sparkVel[i].life = 0; }
  sparkGeo.attributes.position.needsUpdate = true;
  sparkMat.opacity = 0.9;
}

/* ray cones (2-3 weak additive) */
const rayGroup = new THREE.Group();
caveGroup.add(rayGroup);
function makeRay(x, y, z, sx, sy, sz, rotX, rotZ, op) {
  const geo = new THREE.ConeGeometry(0.55, 6.5, 24, 1, true);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0xaed3e4) },
      uOpacity: { value: op }
    },
    vertexShader: `varying vec2 vUv;
      varying vec3 vP;
      void main(){ vUv = uv; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv; varying vec3 vP;
      void main(){
        float along = clamp((vP.y + 3.25) / 6.5, 0.0, 1.0);
        float radial = 1.0 - abs(vUv.x - 0.5) * 2.0;
        float a = smoothstep(0.0, 0.25, radial) * smoothstep(0.0, 0.2, along) * (1.0 - along);
        a *= uOpacity;
        gl_FragColor = vec4(uColor, a);
      }`
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x,y,z);
  m.scale.set(sx,sy,sz);
  m.rotation.x = rotX;
  m.rotation.z = rotZ;
  rayGroup.add(m);
  return m;
}
const ray1 = makeRay(-0.4, 5.2, -0.2, 1.0, 1.0, 1.0, 0.15, 0.18, 0.07);
const ray2 = makeRay(1.6, 4.8, 0.8, 0.8, 0.9, 0.8, -0.1, -0.22, 0.05);
const ray3 = makeRay(-1.8, 6.2, 1.2, 0.6, 0.7, 0.6, 0.25, 0.35, 0.035);

/* -------------------- postprocessing -------------------- */
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
composer.addPass(renderPass);

const bloomPass = new UnrealBloomPass(new THREE.Vector2(state.width, state.height), 0.5, 0.5, 0.9);
composer.addPass(bloomPass);

const bokehPass = new BokehPass(scene, camera, {
  focus: 2.2,
  aperture: 0.00012,
  maxblur: 0.006,
  width: state.width,
  height: state.height
});
bokehPass.enabled = false;
composer.addPass(bokehPass);

const gradePass = new ShaderPass({
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uDesat: { value: 0.85 },
    uVignette: { value: 0.25 },
    uGrain: { value: 0.03 },
    uShadowLift: { value: 0.08 },
    uBlue: { value: 0.06 }
  },
  vertexShader: `varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uDesat;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uShadowLift;
    uniform float uBlue;
    varying vec2 vUv;
    float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453123); }
    void main(){
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;
      float lum = dot(col, vec3(0.2126,0.7152,0.0722));
      float shadow = 1.0 - smoothstep(0.0, 0.45, lum);
      col += vec3(-0.01, 0.01, 0.035) * shadow * uShadowLift * 2.2;
      col = mix(col, col * vec3(0.96, 0.99, 1.04), uBlue);
      float g = dot(col, vec3(0.333));
      col = mix(vec3(g), col, 1.0 - uDesat * 0.55);
      col = (col - 0.5) * 1.06 + 0.5;
      vec2 p = vUv - 0.5;
      float vig = smoothstep(0.85, 0.2, dot(p,p) * 1.35);
      col *= mix(1.0 - uVignette, 1.0, vig);
      float grain = (hash(vUv * vec2(1920.0,1080.0) + uTime * 60.0) - 0.5) * uGrain;
      col += grain;
      col = clamp(col, 0.0, 1.0);
      gl_FragColor = vec4(col, tex.a);
    }`
});
composer.addPass(gradePass);
composer.addPass(new OutputPass());

/* -------------------- camera path + collision clamp -------------------- */
const camPoints = [
  new THREE.Vector3( 0.0, 7.2, 4.2),
  new THREE.Vector3(-1.4, 6.2, 3.8),
  new THREE.Vector3(-2.6, 5.4, 2.2),
  new THREE.Vector3(-2.0, 4.6, 0.6),
  new THREE.Vector3(-0.6, 3.8, 2.8),
  new THREE.Vector3( 1.8, 3.1, 2.8),
  new THREE.Vector3( 2.8, 2.5, 1.0),
  new THREE.Vector3( 1.8, 2.0, -1.2),
  new THREE.Vector3( 0.2, 1.7, -2.0),
  new THREE.Vector3(-1.4, 1.6, -0.8),
  new THREE.Vector3(-0.6, 1.45, 1.2),
  new THREE.Vector3( 0.0, 1.5, 2.6)
];
// Enforce control point constraints (radius xz <= 4.4, y in [1.4,7.5])
for (const p of camPoints) {
  const r = Math.hypot(p.x, p.z);
  if (r > CAM_R_MAX) { const s = CAM_R_MAX / r; p.x *= s; p.z *= s; }
  p.y = Math.max(1.4, Math.min(7.5, p.y));
}
const camCurve = new THREE.CatmullRomCurve3(camPoints, false, 'catmullrom', 0.35);

const lookPoints = [
  new THREE.Vector3(0.0, 4.2, 0.0),
  new THREE.Vector3(0.8, 2.8, -0.4),
  new THREE.Vector3(1.6, 1.5, -0.9),  // outcrop/ring area
  new THREE.Vector3(0.8, 1.2, -0.2),
  new THREE.Vector3(0.0, 1.1, 0.0),   // pedestal
  new THREE.Vector3(0.0, 1.0, 0.0)
];
const lookCurve = new THREE.CatmullRomCurve3(lookPoints, false, 'catmullrom', 0.5);

function clampCameraPoint(p) {
  // y clamp
  p.y = Math.max(CAM_Y_MIN, Math.min(CAM_Y_MAX, p.y));
  // radial clamp
  const r = Math.hypot(p.x, p.z);
  if (r > CAM_R_CLAMP) {
    const s = CAM_R_CLAMP / r;
    p.x *= s; p.z *= s;
  }
  return p;
}

function testCameraPath() {
  let minWall = Infinity;
  let minFloor = Infinity;
  let minCeil = Infinity;
  let maxR = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < 240; i++) {
    const t = i / 239;
    const p = camCurve.getPointAt(t).clone();
    clampCameraPoint(p);
    const r = Math.hypot(p.x, p.z);
    const wall = VOID_R - r;
    const floor = p.y - FLOOR_Y;
    const ceil = CEIL_Y - p.y;
    minWall = Math.min(minWall, wall);
    minFloor = Math.min(minFloor, floor);
    minCeil = Math.min(minCeil, ceil);
    maxR = Math.max(maxR, r);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    // assertions
    console.assert(r < 4.8, 'camera radius too large at t=' + t.toFixed(3) + ' r=' + r.toFixed(3));
    console.assert(p.y > 1.0 && p.y < 8.6, 'camera y out of bounds at t=' + t.toFixed(3) + ' y=' + p.y.toFixed(3));
  }
  const minClearance = Math.min(minWall, minFloor, minCeil);
  const report = {
    samples: 240,
    minWallClearance: +minWall.toFixed(3),
    minFloorClearance: +minFloor.toFixed(3),
    minCeilClearance: +minCeil.toFixed(3),
    minClearance: +minClearance.toFixed(3),
    maxRadius: +maxR.toFixed(3),
    minY: +minY.toFixed(3),
    maxY: +maxY.toFixed(3),
    ok: minClearance >= 0.4 && maxR < 4.8 && minY > 1.0 && maxY < 8.6
  };
  console.log('[lamen] camera-clearance', report);
  // expose for automated checks
  window.__lamenCameraTest = report;
  return report;
}
const camTest = testCameraPath();

/* -------------------- scroll / state -------------------- */
function updateProgress() {
  const max = Math.max(1, document.documentElement.scrollHeight - state.height);
  state.targetProgress = clamp01(window.scrollY / max);
}

function currentSectionIndex() {
  const mid = state.height * 0.45;
  let idx = 0;
  for (let i = 0; i < panels.length; i++) {
    const r = panels[i].getBoundingClientRect();
    if (r.top <= mid && r.bottom >= mid) { idx = i; break; }
    if (r.top < mid) idx = i;
  }
  return idx;
}

function setHud() {
  const idx = currentSectionIndex();
  if (idx !== state.section) {
    const prev = state.section;
    state.section = idx;
    // visual spark on section change
    if (!REDUCED) burstSparks(ring.position.clone().add(new THREE.Vector3(0, 1.0, 0)), 8);
  }
  const p = panels[idx];
  hudIndex.textContent = p.dataset.index || '01 / 06';
  const d = p.dataset.depth || '0';
  depthVal.textContent = d;
  // depth fill: 0 at top (21m) to 1 at bottom (1m)
  const depthNorm = 1 - (parseFloat(d) - 1) / (21 - 1);
  depthFill.style.transform = `scaleY(${0.08 + depthNorm * 0.92})`;
}

function setWhiteMode(on) {
  root.classList.toggle('white-mode', on);
  depthRail.classList.toggle('hide', on);
}

/* -------------------- ring placement (continuous) -------------------- */
function updateRing(t) {
  // fixed on outcrop through light/macro, then continuous move to pedestal
  // t is overall progress 0..1
  const toPedestal = smooth(remap(t, 0.62, 0.80));
  const pos = outcropAnchor.clone().lerp(pedestalAnchor, toPedestal);
  // subtle hover/breath, no teleport
  const hover = Math.sin(state.time * 0.7) * 0.008;
  ring.position.copy(pos);
  ring.position.y += hover;
  // rotation: gentle, with a bit more reveal in macro
  const macro = segment(t, 0.38, 0.50, 0.58, 0.66);
  ring.rotation.y = 0.45 + t * 1.2 + macro * 0.35;
  ring.rotation.x = -0.08 + Math.sin(state.time * 0.35) * 0.015;
  ring.rotation.z = 0.02;

  // scale subtly for macro intimacy
  const s = 1 + macro * 0.06;
  ring.scale.setScalar(s);

  // light follows ring
  ringLight.position.lerpVectors(
    new THREE.Vector3(outcropAnchor.x - 0.8, outcropAnchor.y + 1.8, outcropAnchor.z + 1.8),
    new THREE.Vector3(pedestalAnchor.x + 0.8, pedestalAnchor.y + 1.8, pedestalAnchor.z + 1.6),
    toPedestal
  );
  ringLight.intensity = 2.0 + macro * 1.6;
  ringLight2.position.lerpVectors(
    new THREE.Vector3(outcropAnchor.x + 1.2, outcropAnchor.y + 1.0, outcropAnchor.z - 1.2),
    new THREE.Vector3(pedestalAnchor.x - 1.2, pedestalAnchor.y + 1.2, pedestalAnchor.z - 1.0),
    toPedestal
  );
  heroSpot.target.position.copy(ring.position);
  heroSpot.intensity = 5.5 + macro * 5.0;
}

/* -------------------- white insert -------------------- */
function updateWhiteInsert(t) {
  // crossfade cave->white .45-.55 and back .62-.72
  const inT = smooth(remap(t, 0.45, 0.55));
  const outT = smooth(remap(t, 0.62, 0.72));
  const whiteVis = clamp01(inT * (1 - outT));
  whiteInsert.style.opacity = whiteVis.toFixed(3);
  whiteInsert.style.transform = `translateY(${(1 - whiteVis) * 18}px)`;
  setWhiteMode(whiteVis > 0.35);

  // spec stagger
  specSpans.forEach((el, i) => {
    const s = clamp01(remap(whiteVis, 0.15 + i * 0.05, 0.45 + i * 0.05));
    el.style.opacity = (0.25 + s * 0.75).toFixed(3);
    el.style.transform = `translateY(${(1 - s) * 10}px)`;
  });

  // shadow
  if (whiteShadow) {
    whiteShadow.style.setProperty('--shadow-scale', (0.9 + whiteVis * 0.2).toFixed(3));
    whiteShadow.style.setProperty('--shadow-op', (0.15 + whiteVis * 0.55).toFixed(3));
    whiteShadow.style.setProperty('--shadow-y', ((1 - whiteVis) * 6).toFixed(1) + 'px');
  }

  return { whiteVis, inT, outT };
}

function renderWhite(whiteVis, inT, outT) {
  if (whiteVis <= 0.01) return;
  // camera roll 0->.5->0 on entry, small reverse on exit, synced to crossfade
  const rollIn = Math.sin(inT * Math.PI) * 0.5;
  const rollOut = Math.sin(outT * Math.PI) * -0.08;
  const roll = rollIn + rollOut;
  whiteRing.rotation.y = 0.55 + state.time * 0.18 + roll * 0.9;
  whiteRing.rotation.x = -0.12 + roll * 0.35;
  whiteRing.rotation.z = roll * 0.25;
  whiteRing.position.y = -0.45 + Math.sin(state.time * 0.6) * 0.006;

  // fit canvas size
  const wrap = whiteCanvas.parentElement;
  const w = Math.max(2, Math.floor(wrap.clientWidth * Math.min(devicePixelRatio || 1, DPR_CAP)));
  const h = Math.max(2, Math.floor(wrap.clientHeight * Math.min(devicePixelRatio || 1, DPR_CAP)));
  if (whiteCanvas.width !== w || whiteCanvas.height !== h) {
    whiteRenderer.setSize(wrap.clientWidth, wrap.clientHeight, false);
    whiteCamera.aspect = wrap.clientWidth / Math.max(1, wrap.clientHeight);
    whiteCamera.updateProjectionMatrix();
  }
  whiteRenderer.render(whiteScene, whiteCamera);
}

/* -------------------- audio (ambience only) -------------------- */
function ensureAudio() {
  if (state.audio) return state.audio;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  const master = ctx.createGain();
  master.gain.value = 0.0001;
  master.connect(ctx.destination);

  // quiet cave ambience: filtered noise + low drone
  const bufferSize = 2 * ctx.sampleRate;
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;
  noise.loop = true;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 420;
  lp.Q.value = 0.2;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 40;
  const nGain = ctx.createGain();
  nGain.gain.value = 0.22;
  noise.connect(lp); lp.connect(hp); hp.connect(nGain); nGain.connect(master);

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = 58;
  const osc2 = ctx.createOscillator();
  osc2.type = 'sine';
  osc2.frequency.value = 116;
  const oGain = ctx.createGain();
  oGain.gain.value = 0.035;
  osc.connect(oGain); osc2.connect(oGain); oGain.connect(master);
  noise.start();
  osc.start();
  osc2.start();

  state.audio = { ctx, master };
  return state.audio;
}

async function toggleSound() {
  const a = ensureAudio();
  if (!a) return;
  if (a.ctx.state === 'suspended') await a.ctx.resume();
  state.sound = !state.sound;
  btnSound.setAttribute('aria-pressed', state.sound ? 'true' : 'false');
  btnSound.textContent = state.sound ? 'звук вкл' : 'звук';
  const now = a.ctx.currentTime;
  a.master.gain.cancelScheduledValues(now);
  a.master.gain.linearRampToValueAtTime(state.sound ? 0.35 : 0.0001, now + 0.6);
}

/* -------------------- quality -------------------- */
function applyQuality() {
  const dpr = Math.min(devicePixelRatio || 1, DPR_CAP) * state.quality;
  renderer.setPixelRatio(dpr);
  composer.setPixelRatio(dpr);
  bloomPass.enabled = state.quality > 0.7;
  const dustCount = Math.floor((MOBILE ? 110 : 240) * state.quality);
  dust.geometry.setDrawRange(0, dustCount);
  dust.visible = dustCount > 0;
  sparkMat.size = 0.05 * state.quality;
}
function toggleQuality() {
  state.quality = state.quality === 1 ? 0.6 : 1;
  btnQuality.setAttribute('aria-pressed', state.quality < 1 ? 'true' : 'false');
  btnQuality.textContent = state.quality < 1 ? 'качество 60%' : 'качество';
  applyQuality();
}

/* -------------------- resize -------------------- */
function resize() {
  state.width = window.innerWidth;
  state.height = window.innerHeight;
  camera.aspect = state.width / state.height;
  camera.updateProjectionMatrix();
  renderer.setSize(state.width, state.height, false);
  composer.setSize(state.width, state.height);
  bokehPass.setSize(state.width, state.height);
  applyQuality();
}

/* -------------------- reduced motion -------------------- */
function renderStatic() {
  updateProgress();
  state.progress = state.targetProgress;
  setHud();
  updateRing(state.progress);
  const { whiteVis, inT, outT } = updateWhiteInsert(state.progress);
  const p = camCurve.getPointAt(state.progress);
  clampCameraPoint(p);
  camera.position.copy(p);
  const look = lookCurve.getPointAt(clamp01(state.progress * 1.1));
  look.x = Math.max(-2.5, Math.min(2.5, look.x));
  look.y = Math.max(0.6, Math.min(7.5, look.y));
  look.z = Math.max(-2.5, Math.min(2.5, look.z));
  camera.lookAt(look);
  bokehPass.enabled = false;
  renderer.toneMappingExposure = 1.06 * (1 - whiteVis * 0.85) + 0.15;
  composer.render();
  renderWhite(Math.max(whiteVis, 0.001), inT, outT);
  root.style.setProperty('--scroll-p', state.progress.toFixed(4));
}

function setupReducedMotion() {
  // static readable page: no continuous animation
  resize();
  renderStatic();
  window.addEventListener('scroll', () => { renderStatic(); }, { passive: true });
  window.addEventListener('resize', () => { resize(); renderStatic(); });
  btnQuality.addEventListener('click', () => { toggleQuality(); renderStatic(); });
  btnSound.addEventListener('click', toggleSound);
}

/* -------------------- main loop -------------------- */
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  state.time += dt;

  updateProgress();
  const prevP = state.progress;
  state.progress = damp(state.progress, state.targetProgress, 6.5, dt); // ~0.08 feel
  state.velocity = (state.progress - prevP) / Math.max(dt, 0.001);

  // pointer parallax (subtle)
  state.pointerX = damp(state.pointerX, state.pointerTX, 2.5, dt);
  state.pointerY = damp(state.pointerY, state.pointerTY, 2.5, dt);

  setHud();
  updateRing(state.progress);

  // camera
  const camT = clamp01(state.progress);
  const p = camCurve.getPointAt(camT);
  clampCameraPoint(p);
  camera.position.copy(p);
  camera.position.x += state.pointerX * 0.35;
  camera.position.y += state.pointerY * 0.12;
  const lookT = clamp01(camT * 1.06);
  const look = lookCurve.getPointAt(lookT);
  // keep lookAt inside void
  look.x = Math.max(-2.5, Math.min(2.5, look.x));
  look.y = Math.max(0.6, Math.min(7.5, look.y));
  look.z = Math.max(-2.5, Math.min(2.5, look.z));
  camera.lookAt(look);

  // bokeh only macro hall (light panel index 3)
  const macro = segment(camT, 0.40, 0.50, 0.58, 0.66);
  bokehPass.enabled = macro > 0.05 && state.quality > 0.7 && !MOBILE;
  if (bokehPass.enabled) {
    bokehPass.uniforms.focus.value = camera.position.distanceTo(ring.position);
    bokehPass.uniforms.aperture.value = 0.00008 + macro * 0.00008;
    bokehPass.uniforms.maxblur.value = 0.003 + macro * 0.008;
  }

  // atmosphere animation
  for (let i = 0; i < smokePlanes.length; i++) {
    const sp = smokePlanes[i];
    sp.rotation.z = Math.sin(state.time * 0.08 + i) * 0.04;
    sp.position.x += Math.sin(state.time * 0.05 + i * 1.7) * 0.0008;
    sp.material.opacity = 0.045 + (i === 0 ? 0.015 : 0.01) * (0.7 + 0.3 * Math.sin(state.time * 0.12 + i));
  }
  // dust
  const arr = dust.geometry.attributes.position.array;
  for (let i = 0; i < DUST_COUNT; i++) {
    let y = arr[i*3+1] + dustVel[i] * dt * 0.25;
    arr[i*3] += Math.sin(state.time * 0.2 + i) * 0.0006;
    arr[i*3+2] += Math.cos(state.time * 0.18 + i * 0.7) * 0.0006;
    if (y > CEIL_Y - 0.3) y = FLOOR_Y + 0.3;
    arr[i*3+1] = y;
    // keep inside void
    const rr = Math.hypot(arr[i*3], arr[i*3+2]);
    const maxR = VOID_R - 0.8;
    if (rr > maxR) { const s = maxR / rr; arr[i*3] *= s; arr[i*3+2] *= s; }
  }
  dust.geometry.attributes.position.needsUpdate = true;

  // sparks
  let anySpark = false;
  for (let i = 0; i < SPARK_MAX; i++) {
    if (sparkVel[i].life > 0) {
      sparkVel[i].life -= dt;
      sparkPos[i*3] += sparkVel[i].v.x * dt;
      sparkPos[i*3+1] += sparkVel[i].v.y * dt;
      sparkPos[i*3+2] += sparkVel[i].v.z * dt;
      sparkVel[i].v.y -= dt * 0.25;
      anySpark = true;
    } else {
      sparkPos[i*3+1] = -999;
    }
  }
  if (anySpark) {
    sparkGeo.attributes.position.needsUpdate = true;
    sparkMat.opacity = Math.max(0, sparkMat.opacity - dt * 0.8);
  } else {
    sparkMat.opacity = 0;
  }

  // rays subtle pulse
  ray1.material.uniforms.uOpacity.value = 0.06 + 0.015 * Math.sin(state.time * 0.25);
  ray2.material.uniforms.uOpacity.value = 0.04 + 0.01 * Math.sin(state.time * 0.2 + 1.0);
  ray3.material.uniforms.uOpacity.value = 0.03 + 0.008 * Math.sin(state.time * 0.18 + 2.0);

  gradePass.uniforms.uTime.value = state.time;

  // render
  const { whiteVis, inT, outT } = updateWhiteInsert(camT);
  // crossfade: dim cave when white is visible
  renderer.toneMappingExposure = 1.06 * (1 - whiteVis * 0.85) + 0.15;
  composer.render();
  renderWhite(whiteVis, inT, outT);
}

/* -------------------- init -------------------- */
function init() {
  resize();
  updateProgress();
  state.progress = state.targetProgress;
  setHud();
  applyQuality();

  window.addEventListener('scroll', updateProgress, { passive: true });
  window.addEventListener('resize', resize);
  window.addEventListener('pointermove', (e) => {
    state.pointerTX = (e.clientX / state.width - 0.5) * 2;
    state.pointerTY = (e.clientY / state.height - 0.5) * -2;
  }, { passive: true });

  btnQuality.addEventListener('click', toggleQuality);
  btnSound.addEventListener('click', toggleSound);
  // start audio on first interaction
  const unlock = async () => {
    if (!state.audio) ensureAudio();
    if (state.audio && state.audio.ctx.state === 'suspended') {
      // don't force sound on, just unlock context
      try { await state.audio.ctx.resume(); if (!state.sound) { await state.audio.ctx.suspend(); } } catch (_) {}
    }
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  // expose for tests
  window.__lamen = { scene, camera, ring, state, camTest, renderer };

  if (REDUCED) {
    setupReducedMotion();
    return;
  }
  requestAnimationFrame(frame);
}

init();
