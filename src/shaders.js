// ============================================================================
// AETHERION v2 — WebGL 2 / GLSL ES 3.0 Shaders
// Combines:
//  - Scrapjaw 340p pixel art, 4-tone ramps, selective Bayer, 1px panel creases
//  - Dusk Sim raymarched height/forest pyramid, water reflections/foam & 3D cumulus clouds
//  - Visible sibling planets & rings in planetary sky
//  - 3D volumetric cosmic clouds, hull re-entry plasma & 3-phase gravity jump
// ============================================================================

export const COMMON_GLSL = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform mat3 uCamMat;   // columns: right, up, forward
uniform vec2 uSize;     // W, H internal pixel size
uniform float uFocal;   // focal length
uniform float uCy;      // vertical optical center
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform sampler2D uNoise;
uniform int uDitherMode; // 0 = bayer4 (native), 1 = bayer8, 2 = smooth/off for post LUT dithering!

const float PI = 3.14159265359;

// Camera-relative Floating Origin projection (near = 0.35m, infinite far)
// Window depth = 0.5 * ((v.z - 0.7)/v.z) + 0.5 = 1.0 - 0.35 / v.z
vec4 projectRel(vec3 rel) {
  vec3 v = vec3(dot(rel, uCamMat[0]), dot(rel, uCamMat[1]), dot(rel, uCamMat[2]));
  float aspect = uSize.y / max(1.0, uSize.x);
  return vec4(v.x * uFocal * 2.0 * aspect, v.y * uFocal * 2.0 + (1.0 - uCy * 2.0) * v.z, v.z - 0.7, v.z);
}

float sat(float x) { return clamp(x, 0.0, 1.0); }

float N(vec2 x) {
  return textureLod(uNoise, (x + 0.5) / 256.0, 0.0).r;
}

float hash21(vec2 p) {
  vec3 a = fract(p.xyx * vec3(0.1031, 0.11369, 0.13787));
  a += dot(a, a.yzx + 19.19);
  return fract((a.x + a.y) * a.z);
}

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// Seamless 3D cubic-smooth value noise (zero atan seams, zero pole pinching!)
float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

float fbm3(vec3 p) {
  return noise3(p) * 0.52 + noise3(p * 2.07 + 13.1) * 0.28 + noise3(p * 4.31 + 29.7) * 0.14 + noise3(p * 8.9 + 51.3) * 0.06;
}

int bayer4Slot(vec2 p) {
  ivec2 a = ivec2(p) & 3;
  const int B[16] = int[16](
    0, 8, 2, 10,
    12, 4, 14, 6,
    3, 11, 1, 9,
    15, 7, 13, 5
  );
  return B[a.x + a.y * 4];
}

float bayer4(vec2 p) {
  return (float(bayer4Slot(p)) + 0.5) / 16.0;
}

float bayer8(vec2 p) {
  ivec2 a = ivec2(p) & 7;
  const int B8[64] = int[64](
     0, 32,  8, 40,  2, 34, 10, 42,
    48, 16, 56, 24, 50, 18, 58, 26,
    12, 44,  4, 36, 14, 46,  6, 38,
    60, 28, 52, 20, 62, 30, 54, 22,
     3, 35, 11, 43,  1, 33,  9, 41,
    51, 19, 59, 27, 49, 17, 57, 25,
    15, 47,  7, 39, 13, 45,  5, 37,
    63, 31, 55, 23, 61, 29, 53, 21
  );
  return (float(B8[a.x + a.y * 8]) + 0.5) / 64.0;
}

float bayer(vec2 p) {
  if (uDitherMode == 1) return bayer8(p);
  if (uDitherMode >= 2) return 0.5;
  return bayer4(p);
}

float shelf(float a, float count, float d) {
  if (uDitherMode >= 2) return sat(a);
  return floor(sat(a) * count + 0.5 + 0.48 * (d - 0.5)) / count;
}

vec3 tone4(vec3 a, vec3 b, vec3 c, vec3 d, float val) {
  return val < 0.5 ? a : val < 1.5 ? b : val < 2.5 ? c : d;
}

vec3 ramp4(vec3 a, vec3 b, vec3 c, vec3 d, float val, float dither) {
  float y = 3.0 * sat(val);
  if (uDitherMode >= 2) {
    if (y < 1.0) return mix(a, b, y);
    if (y < 2.0) return mix(b, c, y - 1.0);
    return mix(c, d, y - 2.0);
  }
  return tone4(a, b, c, d, floor(y) + step(dither, fract(y)));
}
`;

export const QUAD_VS = `
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// ----------------------------------------------------------------------------
// 1. Space Backdrop + 3D Analytical Planets + Rings + 3-Phase Gravity Jump
// ----------------------------------------------------------------------------
export const SPACE_FS = `
uniform vec3 uNebulaA;
uniform vec3 uNebulaB;
uniform vec3 uNebulaC;
uniform vec3 uAtmosDeep;
uniform vec3 uAtmosHorizon;
uniform vec3 uDustTint;
uniform vec3 uBandWarmTint;
uniform float uIonIntensity;
uniform float uLandmarkKind; // 0=nebula_spire, 1=ion_arc, 2=glacial_halo, 3=ember_rift, 4=void_lensing

uniform int uPlanetCount;
uniform vec4 uPlanetSphere[4];
uniform vec4 uPlanetRing[4];
uniform vec3 uPlanetRingCol[4];
uniform vec3 uPlanetAtmo[4];
uniform vec3 uPlanetC0[4];
uniform vec3 uPlanetC1[4];
uniform vec3 uPlanetC2[4];
uniform vec3 uPlanetC3[4];
uniform float uPlanetSeed[4];

// Physical 3D Central Star at [0,0,0] (camera-relative)
uniform vec4 uStarSphere; // xyz = starRel, w = star radius
uniform vec3 uStarCore;
uniform vec3 uStarCol;
uniform vec3 uStarCorona;
uniform float uSolarHeat; // 0..1 when approaching lethal solar corona!
uniform float uMapMode;   // 1.0 in 3D Map [M]: dims star halo 3x & star glow 1.5x!
uniform float uBlackHoleMode;   // 1.0 ONLY in Theia Black Hole sector (amber-gold cosmos!)
uniform vec4 uBlackHoleSphere;  // xyz = cam-rel pos, w = visual radius (0 when none)

uniform float uAtmoBlend;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uCloudColor;
uniform float uCloudVeil;
uniform float uReentryHeat;

// 3-phase gravitational jump uniforms
uniform float uWarpCharge; // 0..1 Phase 1 gravity lens & collapsing rings
uniform float uWarp;       // 0..1 Phase 2 hyperspace plasma corridor
uniform float uWarpExit;   // 0..1 Phase 3 shockwave decompression ring

out vec4 outColor;

// Seamless cube-face projection (zero polar stretching, zero meridian seams!)
void cubeFaceUV(vec3 dir, out float faceId, out vec2 uv) {
  vec3 a = abs(dir);
  if (a.x >= a.y && a.x >= a.z) {
    faceId = dir.x > 0.0 ? 0.0 : 1.0;
    uv = vec2(dir.z, dir.y) / max(a.x, 1e-4);
  } else if (a.y >= a.x && a.y >= a.z) {
    faceId = dir.y > 0.0 ? 2.0 : 3.0;
    uv = vec2(dir.x, dir.z) / max(a.y, 1e-4);
  } else {
    faceId = dir.z > 0.0 ? 4.0 : 5.0;
    uv = vec2(dir.x, dir.y) / max(a.z, 1e-4);
  }
  // Equal-angle tangent remap keeps star density & roundness 100% uniform across all 6 faces
  uv = atan(uv) * (4.0 / PI);
}

vec3 starTempColor(float t) {
  if (t < 0.18) return vec3(0.54, 0.78, 1.00); // icy O/B blue giant
  if (t < 0.36) return vec3(0.76, 0.90, 1.00); // crisp sapphire-white
  if (t < 0.56) return vec3(0.98, 0.97, 0.90); // warm cream A/F star
  if (t < 0.74) return vec3(1.00, 0.88, 0.64); // golden G-type star
  if (t < 0.88) return vec3(1.00, 0.68, 0.46); // warm K-amber star
  return vec3(0.64, 0.95, 0.90);               // soft turquoise giant
}

vec3 cubeStarDust(float faceId, vec2 uv, float scale, float rarity, float densityBoost) {
  vec2 g = uv * scale;
  vec2 ij = floor(g);
  vec2 f = fract(g) - 0.5;
  vec3 seed = hash33(vec3(ij, faceId * 17.3 + scale));
  float effRarity = max(0.35, rarity - densityBoost);
  if (seed.x < effRarity) return vec3(0.0);
  vec2 off = (seed.yz - 0.5) * 0.64;
  float dist = length(f - off);
  float bright = (seed.x - effRarity) / (1.0 - effRarity);
  float rad = 0.055 + 0.075 * bright;
  if (dist > rad) return vec3(0.0);
  // Lively cozy twinkle (gentle velvety intensity!)
  float speed = 1.6 + seed.y * 3.0;
  float tw = 0.42 + 0.58 * (0.5 + 0.5 * sin(uTime * speed + seed.z * 62.83));
  float twinkle = mix(0.62, tw, smoothstep(0.25, 0.85, bright));
  vec3 col = starTempColor(fract(seed.y * 3.7 + seed.z));
  return col * (0.24 + 0.56 * bright) * twinkle;
}

// Delicate jewel-like pixel-art 4-point twinkling cross stars (softer intensity!)
vec3 cubeTwinkleCross(float faceId, vec2 uv, float scale, float rarity, float d) {
  vec2 g = uv * scale;
  vec2 ij = floor(g);
  vec2 f = fract(g) - 0.5;
  vec3 seed = hash33(vec3(ij, faceId * 31.7 + 91.0));
  if (seed.x < rarity) return vec3(0.0);
  vec2 off = (seed.yz - 0.5) * 0.52;
  vec2 p = abs(f - off);
  float bright = (seed.x - rarity) / (1.0 - rarity);
  // Subtle cozy twinkle (breathes between soft dot and delicate 4-point sparkle without blinding!)
  float wave = 0.5 + 0.5 * sin(uTime * (1.7 + seed.y * 2.8) + seed.z * 94.2);
  float stepPulse = floor(wave * 3.99) / 3.0;
  float armLen = mix(0.045, 0.145 + 0.045 * bright, stepPulse);
  float armThin = 0.017;
  float coreR = 0.030 + 0.012 * stepPulse;
  vec3 col = starTempColor(fract(seed.y * 5.1));
  float r = length(p);
  if (r < coreR) {
    return mix(col, vec3(0.95, 0.96, 1.0), 0.48 + 0.25 * stepPulse) * (0.45 + 0.34 * stepPulse);
  }
  if ((p.x < armThin && p.y < armLen) || (p.y < armThin && p.x < armLen)) {
    float fall = 1.0 - max(p.x, p.y) / armLen;
    return mix(col, vec3(0.94, 0.96, 1.0), 0.30 * fall) * (0.26 + 0.38 * stepPulse);
  }
  if (r < 0.18) {
    float halo = exp(-r * 16.0) * (0.20 + 0.36 * stepPulse);
    return col * shelf(halo, 4.0, d) * 0.36;
  }
  return vec3(0.0);
}

vec3 renderLandmarkSky(vec3 r, vec3 effHorizon, vec3 effDustTint, vec3 effBandWarm, float effIon, float lKind, float d) {
  vec3 outGlow = vec3(0.0);
  if (lKind < 0.5) {
    // 0: nebula_spire (Aetheris) — emerald/teal-gold ionized nebula pillars & warm stellar core
    vec3 lDir = normalize(vec3(0.46, 0.24, 0.85));
    vec3 lRight = normalize(cross(vec3(0.0, 1.0, 0.0), lDir));
    vec3 lUp = cross(lDir, lRight);
    float bz = dot(r, lDir);
    if (bz > 0.15) {
      float lx = dot(r, lRight);
      float ly = dot(r, lUp);
      float angEnv = smoothstep(0.18, 0.78, bz);
      float pNoise = fbm3(vec3(lx * 7.5 + 1.4, ly * 3.2 - 0.8, 4.1));
      float pDetail = fbm3(vec3(lx * 16.0 - pNoise * 1.4, ly * 7.0, 9.3));
      float spireA = exp(-pow((lx + 0.09 + (pNoise - 0.5) * 0.08) * 14.0, 2.0)) * smoothstep(-0.34, 0.02, ly) * smoothstep(0.42, 0.05, ly);
      float spireB = exp(-pow((lx - 0.07 + (pDetail - 0.5) * 0.06) * 17.0, 2.0)) * smoothstep(-0.28, 0.04, ly) * smoothstep(0.36, 0.02, ly);
      float spireC = exp(-pow((lx + 0.01 + (pDetail - 0.5) * 0.05) * 20.0, 2.0)) * smoothstep(-0.22, 0.08, ly) * smoothstep(0.48, 0.10, ly);
      float pillars = sat((spireA * 0.95 + spireB * 0.80 + spireC * 0.75) * (0.55 + 0.75 * pDetail)) * angEnv;
      float core = exp(-dot(vec2(lx * 2.4, ly * 2.8), vec2(lx * 2.4, ly * 2.8)) * 9.0) * (0.65 + 0.45 * pNoise) * angEnv;
      vec3 emeraldTeal = mix(effBandWarm, effDustTint, 0.55);
      outGlow += emeraldTeal * shelf(pillars * 0.78, 8.0, d) * (0.42 + 0.28 * effIon);
      outGlow += effHorizon * shelf(core * 0.72, 7.0, d) * 0.36;
    }
  } else if (lKind < 1.5) {
    // 1: ion_arc (Ceto) — deep pelagic cyan/indigo ion arcs & bioluminescent dust clouds
    vec3 lDir = normalize(vec3(-0.54, 0.22, 0.81));
    vec3 lRight = normalize(cross(vec3(0.0, 1.0, 0.0), lDir));
    vec3 lUp = cross(lDir, lRight);
    float bz = dot(r, lDir);
    if (bz > 0.10) {
      float lx = dot(r, lRight);
      float ly = dot(r, lUp);
      float angEnv = smoothstep(0.12, 0.76, bz);
      float rad = length(vec2(lx * 0.85, (ly + 0.12) * 1.15));
      float turb = fbm3(vec3(lx * 6.0, ly * 6.0, 3.7));
      float arc1 = exp(-pow((rad - 0.34 + (turb - 0.5) * 0.08) * 18.0, 2.0));
      float arc2 = exp(-pow((rad - 0.46 - (turb - 0.5) * 0.07) * 22.0, 2.0)) * 0.72;
      float bioCloud = smoothstep(0.36, 0.84, fbm3(vec3(lx * 4.5 + 2.1, ly * 4.5 - 1.3, 8.4))) * exp(-rad * 2.4) * angEnv;
      vec3 indigo = vec3(0.10, 0.24, 0.62);
      outGlow += mix(indigo, effBandWarm, 0.65) * shelf(bioCloud * 0.85, 8.0, d) * 0.44;
      outGlow += mix(effHorizon, effDustTint, 0.45) * shelf((arc1 + arc2) * angEnv * (0.65 + 0.55 * turb), 7.0, d) * (0.34 + 0.26 * effIon);
    }
  } else if (lKind < 2.5) {
    // 2: glacial_halo (Kryon) — crisp sapphire/violet aurora halo & ice-crystalline curtains
    vec3 lDir = normalize(vec3(0.34, 0.34, -0.88));
    vec3 lRight = normalize(cross(vec3(0.0, 1.0, 0.0), lDir));
    vec3 lUp = cross(lDir, lRight);
    float bz = dot(r, lDir);
    if (bz > 0.12) {
      float lx = dot(r, lRight);
      float ly = dot(r, lUp);
      float angEnv = smoothstep(0.14, 0.78, bz);
      float rad = length(vec2(lx * 0.92, ly * 1.18));
      float wave = fbm3(vec3(lx * 8.0, ly * 5.0, 12.1 + uTime * 0.02));
      float curtain = 0.55 + 0.45 * sin(atan(ly, lx) * 10.0 + wave * 4.5);
      float haloBand = exp(-pow((rad - 0.32 + (wave - 0.5) * 0.07) * 14.0, 2.0)) * curtain;
      float innerFrost = exp(-rad * 5.2) * smoothstep(0.32, 0.82, wave);
      vec3 violetAurora = mix(effBandWarm, vec3(0.46, 0.24, 0.86), 0.55);
      outGlow += violetAurora * shelf(innerFrost * angEnv * 0.9, 8.0, d) * 0.38;
      outGlow += mix(effHorizon, effDustTint, 0.50) * shelf(haloBand * angEnv * 0.95, 7.0, d) * (0.36 + 0.24 * effIon);
    }
  } else if (lKind < 3.5) {
    // 3: ember_rift (Erebus) — volcanic crimson/amber ember rift & ash-dark absorption lanes
    vec3 lDir = normalize(vec3(-0.44, 0.16, -0.88));
    vec3 lRight = normalize(cross(vec3(0.0, 1.0, 0.0), lDir));
    vec3 lUp = cross(lDir, lRight);
    float bz = dot(r, lDir);
    if (bz > 0.10) {
      float lx = dot(r, lRight);
      float ly = dot(r, lUp);
      float angEnv = smoothstep(0.14, 0.74, bz);
      float tilt = lx * 0.78 + ly * 0.62;
      float along = -lx * 0.62 + ly * 0.78;
      float jag = fbm3(vec3(along * 7.5, tilt * 9.0, 6.3)) - 0.5;
      float rift = exp(-pow((tilt + jag * 0.14) * 16.0, 2.0)) * smoothstep(0.54, 0.08, abs(along));
      float emberGlow = fbm3(vec3(along * 12.0 + 3.2, tilt * 14.0, 15.7));
      float ashLane = smoothstep(0.42, 0.76, fbm3(vec3(along * 5.0 - 2.1, tilt * 18.0, 1.9)));
      vec3 crimson = mix(vec3(0.68, 0.10, 0.06), effHorizon, emberGlow);
      outGlow += crimson * shelf(rift * (1.0 - ashLane * 0.65) * angEnv * (0.72 + 0.55 * emberGlow), 7.0, d) * (0.42 + 0.24 * effIon);
    }
  } else {
    // 4: void_lensing (Theia) — subtle deep violet/magenta peripheral accretion mist
    vec3 lDir = uBlackHoleSphere.w > 1.0 ? normalize(uBlackHoleSphere.xyz) : normalize(vec3(0.0, 0.14, -0.99));
    float polar = acos(clamp(dot(r, lDir), -1.0, 1.0));
    // Strictly peripheral (polar > 0.36 rad) so central event horizon core <= 0.14 remains pitch black!
    float periph = smoothstep(0.36, 0.88, polar) * (1.0 - smoothstep(1.35, 2.35, polar));
    if (periph > 0.005) {
      float shearN = fbm3(r * 5.2 + vec3(2.7, -4.1, 8.9));
      float shearBand = smoothstep(0.38, 0.86, shearN) * periph;
      vec3 violetMist = mix(vec3(0.28, 0.08, 0.36), effHorizon, 0.55);
      outGlow += violetMist * shelf(shearBand * 0.65, 7.0, d) * 0.24 * effIon;
    }
  }
  return outGlow;
}

vec3 renderSpaceBackdrop(vec3 r, float d) {
  // Safe non-zero defaults when uniforms are unconfigured
  vec3 effDeep = dot(uAtmosDeep, uAtmosDeep) > 1e-6
    ? uAtmosDeep
    : (uBlackHoleMode > 0.5 ? vec3(0.055, 0.026, 0.008) : vec3(0.008, 0.014, 0.034));
  vec3 effHorizon = dot(uAtmosHorizon, uAtmosHorizon) > 1e-6
    ? uAtmosHorizon
    : (uBlackHoleMode > 0.5 ? vec3(0.56, 0.22, 0.48) : vec3(0.26, 0.56, 0.72));
  vec3 effDustTint = dot(uDustTint, uDustTint) > 1e-6
    ? uDustTint
    : (uBlackHoleMode > 0.5 ? vec3(0.95, 0.72, 0.38) : vec3(0.55, 0.80, 0.96));
  vec3 effNebA = dot(uNebulaA, uNebulaA) > 1e-6 ? uNebulaA : vec3(0.04, 0.10, 0.18);
  vec3 effNebB = dot(uNebulaB, uNebulaB) > 1e-6 ? uNebulaB : vec3(0.18, 0.16, 0.32);
  vec3 effNebC = dot(uNebulaC, uNebulaC) > 1e-6 ? uNebulaC : vec3(0.30, 0.20, 0.14);
  vec3 effBandWarm = dot(uBandWarmTint, uBandWarmTint) > 1e-6 ? uBandWarmTint : effNebC;
  float effIon = uIonIntensity > 0.001 ? clamp(uIonIntensity, 0.0, 2.0) : 0.72;

  // Seamless 3D galactic band axis (zero atan seams, zero pole pinching anywhere in 360x360!)
  vec3 gDir = normalize(vec3(r.x, r.y * 0.94 - r.x * 0.26 + r.z * 0.14, r.z));
  vec3 q = gDir * 2.65 + vec3(4.1, -2.7, 7.3);
  vec3 warp = vec3(
    fbm3(q + vec3(1.7, 9.2, 3.4)),
    fbm3(q + vec3(8.3, 2.8, 6.1)),
    fbm3(q + vec3(4.9, 6.4, 1.2))
  ) - 0.5;
  float gas = fbm3(q + warp * 1.15);
  float fine = fbm3(q * 2.4 - warp * 0.75 + vec3(11.4, 3.2, 8.8));

  // Multi-octave dark absorption Milky Way dust lanes cutting through luminous bands
  float riftN1 = fbm3(q * 3.1 + warp * 1.45 + vec3(5.2, 1.9, 13.7));
  float riftN2 = fbm3(q * 6.4 - warp * 0.85 + vec3(19.3, 7.1, 2.4));
  float bandDist = abs(gDir.y + (gas - 0.5) * 0.52);
  float belt = exp(-bandDist * 3.6);
  float coreBelt = exp(-abs(gDir.y + (riftN1 - 0.5) * 0.26) * 11.0);
  float darkRift = coreBelt * smoothstep(0.38, 0.76, riftN1 * 0.62 + riftN2 * 0.38);

  // Soft tilted galactic nebula ribbon + gentle deep-space cosmic dust clouds
  float cloud = sat((belt * (gas * 1.18 + fine * 0.28) + gas * 0.16) * (1.0 - darkRift * 0.66));
  float a = shelf(cloud, 10.0, d);

  // Per-system deep vacuum base + multi-layered nebula & warm core dust band
  vec3 vacBase = mix(effDeep, vec3(0.055, 0.026, 0.008), uBlackHoleMode > 0.5 ? 0.45 : 0.0);
  vec3 bg = mix(vacBase, effNebA * (uBlackHoleMode > 0.5 ? 1.12 : 0.96), sat(a * 1.42));
  bg += mix(effNebA * 0.52, effNebB * (uBlackHoleMode > 0.5 ? 1.06 : 0.90), shelf(fine * 0.70 + gas * 0.38, 6.0, d)) * sat(a * 1.24 - 0.14);
  bg += mix(effNebC, effBandWarm, 0.45) * (uBlackHoleMode > 0.5 ? 0.92 : 0.74) * shelf((a - 0.46) * 2.1, 6.0, d);

  // Warm rim glow along dark dust-lane shoulders + subtle volumetric nebula filaments
  float riftRim = sat(coreBelt * (1.0 - darkRift) * smoothstep(0.36, 0.78, fine)) * 0.55;
  bg += effBandWarm * shelf(riftRim, 5.0, d) * 0.28;
  float filWave = sin(gDir.x * 8.5 + gDir.z * 6.5 + warp.x * 5.0 + fine * 4.2);
  float filaments = smoothstep(0.56, 0.95, 0.5 + 0.5 * filWave) * belt * smoothstep(0.34, 0.80, fine);
  bg += effDustTint * shelf(filaments * 0.42 * effIon, 6.0, d) * 0.30;

  if (uBlackHoleMode > 0.5) {
    // Rich golden-amber cosmic radiance ribbons unique to Singularity Theia sector
    float warmDust = sat(belt * (0.48 + 0.72 * fine) + gas * 0.24);
    bg += mix(vec3(0.42, 0.18, 0.04), vec3(0.95, 0.62, 0.18), shelf(fine, 4.0, d)) * shelf(warmDust * 0.52, 6.0, d) * 0.40;
  }

  // Distinct directional cosmic sky landmark per star system
  bg += renderLandmarkSky(r, effHorizon, effDustTint, effBandWarm, effIon, uLandmarkKind, d);

  // Seamless 6-face cube starfield (varied color temperatures + dense cluster dust + 4-pt crosses)
  float faceId;
  vec2 suv;
  cubeFaceUV(r, faceId, suv);
  float bandBoost = belt * 0.085 * (1.0 - darkRift * 0.75);
  float clusterMask = smoothstep(0.42, 0.82, gas) * belt * 0.07;
  vec3 starTint = uBlackHoleMode > 0.5 ? vec3(1.12, 0.94, 0.66) : mix(vec3(1.0), effDustTint * 0.35 + 0.72, 0.28);
  bg += cubeStarDust(faceId, suv, 72.0, 0.855, bandBoost + clusterMask) * 0.56 * starTint;
  bg += cubeStarDust(faceId, suv + vec2(0.53, 0.29), 96.0, 0.875, clusterMask * 1.45) * 0.36 * mix(starTint, effDustTint, 0.35);
  bg += cubeStarDust(faceId, suv + vec2(0.37, 0.19), 40.0, 0.87, bandBoost * 0.75) * 0.74 * starTint;
  bg += cubeTwinkleCross(faceId, suv + vec2(0.11, 0.63), 19.0, 0.922, d) * starTint;

  // Subtle far ambient glow in the direction of the central star (suppressed in Black Hole sector; 1.5x softer in Map [M]!)
  if (uBlackHoleMode < 0.5) {
    float sDot = sat(dot(r, uSunDir));
    float mapGlowMul = mix(1.0, 0.667, uMapMode);
    bg += uStarCorona * shelf(pow(sDot, 12.0) * 0.34, 5.0, d) * 0.42 * mapGlowMul;
  } else if (uBlackHoleSphere.w > 1.0) {
    // System-wide animated swirling cosmic dust & wind streams (2%-10% translucency) spiraling toward the Black Hole!
    vec3 bhDir = normalize(uBlackHoleSphere.xyz);
    vec3 bhUpRef = abs(bhDir.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 bhR = normalize(cross(bhUpRef, bhDir));
    vec3 bhU = cross(bhDir, bhR);
    float bx = dot(r, bhR);
    float by = dot(r, bhU);
    float bz = dot(r, bhDir);
    float ang = atan(by, bx);
    float polar = acos(clamp(bz, -1.0, 1.0)); // 0 right at Black Hole, PI opposite
    // Logarithmic inward-spiraling wind streamlines across the whole sky!
    float logP = log(max(0.055, polar));
    float spA = ang * 3.0 - logP * 3.6 - uTime * 0.24;
    float spB = ang * 6.0 - logP * 6.2 - uTime * 0.38;
    float w1 = fbm3(vec3(cos(spA) * 1.4, sin(spA) * 1.4, logP * 2.2 + uTime * 0.16));
    float w2 = fbm3(vec3(cos(spB) * 2.2 + 4.3, sin(spB) * 2.2 - 1.9, logP * 3.8 + uTime * 0.28));
    float windStreaks = smoothstep(0.36, 0.84, w1 * 0.60 + w2 * 0.48);
    float fineFilaments = smoothstep(0.54, 0.92, 0.5 + 0.5 * sin(spA * 2.0 + w2 * 4.2)) * smoothstep(0.30, 0.80, w2);
    // Subtle 2%..10% translucent amber-gold & dusty sepia wind veil stronger closer to the singularity (suppressed inside <=0.14 core)
    float prox = mix(0.28, 1.0, smoothstep(2.6, 0.22, polar)) * smoothstep(0.14, 0.24, polar);
    float dustOpacity = (0.022 + 0.068 * windStreaks + 0.032 * fineFilaments) * prox;
    vec3 dustCol = mix(vec3(0.88, 0.54, 0.20), vec3(1.00, 0.84, 0.46), fineFilaments);
    bg = mix(bg, bg + dustCol * 0.85, clamp(dustOpacity, 0.0, 0.11));
  }
  // Smooth soft-shoulder HDR compression prior to POST_FS quantization so dither LUTs never clip harshly
  bg = bg / (vec3(1.0) + max(bg - vec3(0.82), vec3(0.0)) * 0.42);
  return bg;
}

vec3 shadeStar(vec3 hitOff, vec3 viewRay, float d) {
  vec3 n = normalize(hitOff);
  vec3 viewDir = -viewRay;
  float spin = uTime * 0.04;
  float cs = cos(spin), sn = sin(spin);
  vec3 rn = vec3(n.x * cs - n.z * sn, n.y, n.x * sn + n.z * cs);
  float gran = fbm3(rn * 5.2 + vec3(uTime * 0.16, -uTime * 0.11, uTime * 0.09));
  float flares = fbm3(rn * 11.5 - vec3(uTime * 0.28, uTime * 0.19, 0.0));
  float limb = pow(sat(dot(n, viewDir)), 0.55);
  float temp = sat(limb * 0.72 + gran * 0.42 + flares * 0.22 - 0.14);
  return ramp4(uStarCorona, uStarCol, mix(uStarCol, uStarCore, 0.65), uStarCore, temp, d);
}

vec3 shadePlanet(int i, vec3 hitOff, vec3 center, vec3 viewRay, float d) {
  vec3 n = normalize(hitOff);
  float spin = uTime * 0.008;
  float cs = cos(spin), sn = sin(spin);
  vec3 rn = vec3(n.x * cs - n.z * sn, n.y, n.x * sn + n.z * cs);

  // Seamless 3D planetary continents, mountain chains & cloud swirls (ZERO seam!)
  vec3 mp = rn * 2.95 + vec3(uPlanetSeed[i] * 0.13, uPlanetSeed[i] * 0.07, uPlanetSeed[i] * 0.19);
  vec3 warp = vec3(noise3(mp * 1.45), noise3(mp * 1.45 + 13.7), noise3(mp * 1.45 + 27.3)) - 0.5;
  float f = fbm3(mp + warp * 0.68);

  // Subtle 3D crater dimples
  vec3 cp3 = rn * 4.5 + vec3(uPlanetSeed[i] * 0.05);
  vec3 ci = floor(cp3), cf = fract(cp3) - 0.5;
  float pit = length(cf - (hash33(ci) - 0.5) * 0.45);
  if (pit < 0.22) f -= 0.10;
  else if (pit < 0.27) f += 0.06;

  vec3 clp = rn * 2.5 + vec3(uTime * 0.012, uPlanetSeed[i] * 0.05, -uTime * 0.008);
  float cloud = fbm3(clp + warp * 0.35);

  vec3 albedo = ramp4(uPlanetC0[i], uPlanetC1[i], uPlanetC2[i], uPlanetC3[i], f * 1.18 - 0.08, d);
  if (cloud > 0.62) albedo = mix(albedo, vec3(0.95, 0.97, 0.96), shelf((cloud - 0.62) * 3.1, 3.0, d) * 0.72);

  // True heliocentric lighting from the physical central Star!
  vec3 toStar = normalize((uStarSphere.xyz - center) - hitOff);
  float ndl = dot(n, toStar);
  float lit = shelf(sat(ndl * 0.86 + 0.24), 5.0, d);
  vec3 col = albedo * mix(vec3(0.10, 0.12, 0.18), uSunColor * 1.14, lit);
  if (uPlanetC2[i].r > 0.75 && uPlanetC2[i].g < 0.45 && f > 0.55) {
    col += vec3(0.96, 0.38, 0.06) * shelf((f - 0.55) * 3.2, 4.0, d);
  }
  float viewDot = sat(dot(n, -viewRay));
  float fresnel = pow(1.0 - viewDot, 2.6) * sat(ndl + 0.44);
  col += uPlanetAtmo[i] * shelf(fresnel * 1.25, 5.0, d) * 0.92;
  return col;
}

vec3 renderWarpCorridor(vec2 ndc, float d) {
  float ang = atan(ndc.y, ndc.x);
  float rad = length(ndc);
  float depth = 1.35 / max(0.06, rad);

  float s1 = N(vec2(ang * 12.0, depth * 1.2 - uTime * 13.0));
  float s2 = N(vec2(ang * 26.0 + 5.1, depth * 2.4 - uTime * 21.0));
  float s3 = N(vec2(ang * 6.0 + uTime * 0.8, depth * 0.7 - uTime * 8.0));
  float bands = shelf(s1 * 0.55 + s2 * 0.45, 7.0, d);

  vec3 col = mix(vec3(0.02, 0.06, 0.16), vec3(0.16, 0.74, 0.96), bands);
  col += vec3(0.42, 0.22, 0.78) * shelf(s3 * 0.9, 5.0, d) * 0.55;
  col += vec3(1.0, 0.84, 0.40) * shelf(pow(s2, 3.0) * 1.6, 4.0, d);
  // Collapsing gravity rings racing past
  float rings = smoothstep(0.75, 0.98, sin(depth * 5.0 - uTime * 24.0));
  col += vec3(0.72, 0.94, 1.0) * shelf(rings * 0.8, 3.0, d) * 0.4;
  float core = exp(-rad * 4.2);
  col = mix(col, vec3(0.98, 1.0, 1.0), shelf(core, 5.0, d));
  return col;
}

void main() {
  vec2 ndc = (gl_FragCoord.xy - vec2(0.5 * uSize.x, uSize.y * (1.0 - uCy))) / (uSize.y * uFocal);
  float d = bayer(gl_FragCoord.xy);

  // Phase 1 Gravity Lensing: bend camera rays radially around forward singularity!
  vec2 warpedNdc = ndc;
  float rad = length(ndc);
  if (uWarpCharge > 0.005) {
    float lensR = mix(0.68, 0.14, uWarpCharge);
    float bend = uWarpCharge * 0.34 * exp(-abs(rad - lensR) * 5.2);
    warpedNdc = ndc * (1.0 - bend);
  }
  vec3 r = normalize(uCamMat[0] * warpedNdc.x + uCamMat[1] * warpedNdc.y + uCamMat[2]);
  // Black Hole gravitational spacetime lensing contour (bends background ray radially away from bhDir)
  vec3 bgRay = r;
  float bhAlong = 0.0;
  float bhBRay = 1e18;
  float bhHorizonR = 0.0;
  if (uBlackHoleSphere.w > 1.0) {
    vec3 bhC = uBlackHoleSphere.xyz;
    float bhR = uBlackHoleSphere.w;
    bhAlong = dot(bhC, r);
    if (bhAlong > 0.0) {
      vec3 perpV = r * bhAlong - bhC;
      bhBRay = length(perpV);
      bhHorizonR = bhR * 0.245;
      float bhLensOuter = bhHorizonR * 2.8;
      if (bhBRay >= bhHorizonR && bhBRay < bhLensOuter) {
        vec3 bhDir = normalize(bhC);
        vec3 radPerp = bhBRay > 1e-4 ? perpV / bhBRay : normalize(cross(bhDir, abs(bhDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
        vec3 azimPerp = cross(bhDir, radPerp);
        float lensT = smoothstep(bhHorizonR, bhLensOuter, bhBRay);
        float bend = (1.0 - lensT) * 0.42;
        float shear = sin(lensT * PI) * 0.09;
        bgRay = normalize(r + radPerp * bend + azimPerp * shear);
      }
    }
  }
  vec3 bg = renderSpaceBackdrop(bgRay, d);
  // Pure pitch-black core void inside Event Horizon so zero background leaks behind the Black Hole
  if (uBlackHoleSphere.w > 1.0 && bhAlong > 0.0) {
    float coreAng = bhBRay / max(1.0, bhAlong);
    if (bhBRay < bhHorizonR || (uBlackHoleMode > 0.5 && coreAng <= 0.14 && bhBRay < bhHorizonR * 1.08)) {
      bg = vec3(0.0);
    }
  }

  // Real 3D analytical Central Star + 4 Planets + Rings (true depth-sorted!)
  float bestT = 1e18;
  vec3 planetCol = bg;
  bool hitAny = false;
  bool hitOccluder = false;

  // 0. Physical Central Star sphere & animated solar corona at [0,0,0] (Float32-safe perpendicular-offset intersection)
  vec3 starC = uStarSphere.xyz;
  float starR = uStarSphere.w;
  float starAlong = dot(starC, r);
  float starT = 1e18;
  if (starR > 1.0 && starAlong > 0.0) {
    vec3 starPerp = starC - r * starAlong;
    float sDisc = starR * starR - dot(starPerp, starPerp);
    if (sDisc > 0.0) {
      float sSd = sqrt(sDisc);
      float tHit = starAlong - sSd;
      if (tHit > 1.0) {
        starT = tHit;
        vec3 hitOff = -(starPerp + r * sSd);
        planetCol = shadeStar(hitOff, r, d);
        bestT = starT;
        hitAny = true;
      }
    }
    // Volumetric solar corona glow surrounding the physical star (3x softer halo & 1.5x softer glow in 3D Map [M]!)
    float sOff = length(starPerp);
    float coronaR = starR * mix(2.45, 1.68, uMapMode);
    if (sOff < coronaR) {
      float cr = sat(1.0 - max(0.0, sOff - starR * 0.92) / (coronaR - starR * 0.92));
      float prom = fbm3(normalize(-starPerp + vec3(1e-5)) * 4.5 + vec3(uTime * 0.22, -uTime * 0.14, 0.0));
      float glow = pow(cr, 2.1) * (0.72 + 0.52 * prom) * mix(1.0, 0.333, uMapMode);
      bg += mix(uStarCorona, uStarCol, sat(cr * 1.2)) * shelf(glow * 1.15, 7.0, d);
      if (hitAny && bestT == starT) {
        planetCol += uStarCol * shelf(pow(cr, 3.0) * 0.25 * mix(1.0, 0.667, uMapMode), 4.0, d);
      }
    }
  }

  for (int i = 0; i < 4; i++) {
    if (i >= uPlanetCount) break;
    vec3 c = uPlanetSphere[i].xyz;
    float pRad = uPlanetSphere[i].w;
    float along = dot(c, r);
    vec3 perp = c - r * along;
    if (along > 0.0) {
      float off = length(perp);
      float haloR = pRad * 1.34;
      if (off < haloR && off > pRad * 0.88 && along < bestT) {
        float h = sat(1.0 - max(0.0, off - pRad) / (haloR - pRad));
        vec3 pDir = normalize(-perp + vec3(1e-5));
        float wisp = 0.72 + 0.38 * fbm3(pDir * 5.2 + vec3(uTime * 0.04, uPlanetSeed[i] * 0.1, -uTime * 0.03));
        bg += uPlanetAtmo[i] * shelf(h * h * 0.82 * wisp, 6.0, d);
      }
    }

    float disc = pRad * pRad - dot(perp, perp);
    float pSd = disc > 0.0 ? sqrt(disc) : 0.0;
    float sphereT = (along > 0.0 && disc > 0.0 && (along - pSd) > 1.0) ? (along - pSd) : 1e18;
    vec3 hitOff = -(perp + r * pSd);

    float ringT = 1e18;
    float ringMask = 0.0;
    vec3 ringOff = vec3(0.0);
    if (uPlanetRing[i].w > 0.5) {
      vec3 rn = normalize(uPlanetRing[i].xyz);
      float denom = dot(r, rn);
      if (abs(denom) > 0.001) {
        float tR = dot(c, rn) / denom;
        if (tR > 1.0) {
          ringOff = r * (tR - along) - perp;
          float rr = length(ringOff) / pRad;
          if (rr > 1.32 && rr < 2.28) {
            float bands = N(vec2(rr * 24.0, uPlanetSeed[i])) * 0.65 + N(vec2(rr * 64.0, 2.1)) * 0.35;
            if (bands > 0.38) {
              ringT = tR;
              ringMask = shelf((bands - 0.38) * 1.65, 4.0, d) * (1.0 - smoothstep(2.12, 2.28, rr)) * smoothstep(1.32, 1.44, rr);
            }
          }
        }
      }
    }

    if (ringT < sphereT && ringT < bestT && ringMask > 0.05) {
      vec3 rCol = uPlanetRingCol[i] * (0.74 + 0.30 * sat(dot(normalize(ringOff), normalize((uStarSphere.xyz - c) - ringOff)) + 0.5));
      planetCol = sphereT < bestT ? mix(shadePlanet(i, hitOff, c, r, d), rCol, ringMask * 0.85) : mix(hitAny ? planetCol : bg, rCol, ringMask * 0.85);
      bestT = ringT; hitAny = true; hitOccluder = true;
    } else if (sphereT < bestT) {
      planetCol = shadePlanet(i, hitOff, c, r, d);
      bestT = sphereT; hitAny = true; hitOccluder = true;
    } else if (ringT < bestT && ringMask > 0.05) {
      vec3 rCol = uPlanetRingCol[i] * (0.76 + 0.25 * sat(dot(normalize(ringOff), normalize((uStarSphere.xyz - c) - ringOff)) + 0.4));
      planetCol = mix(hitAny ? planetCol : bg, rCol, ringMask * 0.8);
      bestT = ringT; hitAny = true; hitOccluder = true;
    }
  }
  if (hitAny) bg = planetCol;

  // Solar danger heat shimmer when too close to central star corona
  if (uSolarHeat > 0.01) {
    float edge = sat(rad * 0.95 - 0.18);
    float w = N(vec2(atan(ndc.y, ndc.x) * 8.0, rad * 3.8 - uTime * 9.0));
    bg += mix(uStarCorona, uStarCore, w) * shelf(edge * (0.45 + 0.75 * w) * uSolarHeat * 1.15, 5.0, d);
  }

  // Upper Exosphere / Atmospheric Entry sky blend:
  // Keep the rushing planet surface clearly visible beneath plasma, only tinting it lightly with air haze!
  if (uAtmoBlend > 0.001) {
    float elev = sat(r.y * 0.85 + 0.15);
    vec3 atmoSky = mix(uSkyHorizon, uSkyZenith, shelf(pow(elev, 0.56), 10.0, d));
    float sGlow = pow(sat(dot(r, uSunDir)), 6.0);
    atmoSky += uSunColor * shelf(sGlow * 0.85, 6.0, d) * 0.45;
    float skyMix = hitAny ? (uAtmoBlend * 0.26) : (uAtmoBlend * 0.90);
    bg = mix(bg, atmoSky, skyMix);
  }

  // Dense rushing cloud transition wall — reaches 100% seamless opacity at uCloudVeil >= 0.96!
  if (uCloudVeil > 0.005) {
    vec2 cu = ndc * 1.45 + vec2(sin(uTime * 0.55) * 0.18, uTime * 1.25);
    float billow = N(cu * 1.7) * 0.55 + N(cu * 4.1 - uTime * 0.95) * 0.45;
    float solidWrap = smoothstep(0.76, 0.97, uCloudVeil);
    float cover = sat(max(solidWrap, shelf(uCloudVeil * (0.62 + 0.68 * billow), 8.0, d)));
    vec3 cCol = mix(uSkyHorizon * 0.84, uCloudColor, shelf(billow, 4.0, d));
    bg = mix(bg, cCol, cover);
  }

  // Re-entry plasma streaks around screen perimeter
  if (uReentryHeat > 0.01) {
    float edge = sat(rad * 0.98 - 0.22);
    float st = N(vec2(atan(ndc.y, ndc.x) * 10.0, rad * 4.5 - uTime * 11.0));
    bg += mix(vec3(1.0, 0.36, 0.06), vec3(1.0, 0.88, 0.45), st) * shelf(edge * st * uReentryHeat * 1.45, 5.0, d);
  }

  // Phase 1 Gravity Jump collapsing Einstein rings & bright singularity point
  if (uWarpCharge > 0.01) {
    float r1 = mix(0.85, 0.07, uWarpCharge);
    float r2 = mix(1.18, 0.14, uWarpCharge);
    float ring1 = exp(-abs(rad - r1) * 32.0);
    float ring2 = exp(-abs(rad - r2) * 24.0);
    float core = exp(-rad * mix(16.0, 5.5, uWarpCharge)) * uWarpCharge;
    bg += vec3(0.42, 0.88, 1.0) * shelf(ring1 * uWarpCharge * 1.3, 4.0, d);
    bg += vec3(1.0, 0.82, 0.38) * shelf(ring2 * uWarpCharge * 1.1, 4.0, d);
    bg += vec3(0.95, 0.99, 1.0) * shelf(core * 1.4, 5.0, d);
  }

  // Phase 2 Hyperspace plasma corridor
  if (uWarp > 0.005) {
    bg = mix(bg, renderWarpCorridor(ndc, d), sat(uWarp));
  }

  // Phase 3 Decompression shockwave ring upon exit
  if (uWarpExit > 0.01) {
    float rShock = mix(0.05, 1.35, 1.0 - uWarpExit);
    float ring = exp(-abs(rad - rShock) * 22.0) * uWarpExit;
    bg += vec3(0.62, 0.94, 1.0) * shelf(ring * 1.4, 4.0, d);
  }

  // Alpha = 0.25 if a planet/ring or thick entry cloud occludes the sun; 0.0 for clear sky/star!
  float occAlpha = (hitOccluder || uCloudVeil > 0.62) ? 0.25 : 0.0;
  outColor = vec4(bg, occAlpha);
  gl_FragDepth = 1.0;
}
`;

// ----------------------------------------------------------------------------
// 2. Dusk-Sim-Grade Planetary Surface Raymarch + Water + 3D Clouds + Sibling Sky!
// ----------------------------------------------------------------------------
export const PLANET_FS = `
uniform vec3 uEyeWorld;         // world meters (periodic 2662.4m)
uniform vec3 uShipWorld;        // ship world meters (for cloud porthole)
uniform usampler2D uH;          // 1024x1024 conservative max-height pyramid
uniform usampler2D uC;          // 512x512 volumetric cumulus cloud pyramid
uniform sampler2D uA;           // 1024x1024 mipmapped baked light/mat/shore/depth
uniform vec2 uCloudOff;         // drifting cloud wind offset (grid units)
uniform vec2 uWorldCloudBase;   // unwrapped modulo-65536 camera XZ in grid units (ZERO tile-wrap cloud jump!)
uniform vec2 uSunAz;            // horizontal unit direction toward sun
uniform float uSunTan;          // tan(sun elevation)
uniform float uEmissiveWater;   // 1 = molten lava sea, 0 = water with reflections
uniform vec3 uWaterR[4];
uniform vec3 uCloudR[4];
uniform vec3 uSkyR[4];
uniform vec3 uMats[28];         // 7 land materials x 4 tones

// Up to 3 real heliocentric neighbor planets visible in the planetary sky!
uniform int uSkyPlanetCount;
uniform vec3 uSkyPlanetDir[3];
uniform float uSkyPlanetRad[3];
uniform vec3 uSkyPlanetAtmo[3];
uniform vec3 uSkyPlanetC0[3];
uniform vec3 uSkyPlanetC1[3];
uniform vec3 uSkyPlanetC2[3];
uniform vec3 uSkyPlanetC3[3];
uniform vec4 uSkyPlanetRing[3];    // xyz = normal, w = 1 if ringed
uniform vec3 uSkyPlanetRingCol[3];

// Dusk-Sim Terrain Shockwaves & Ocean Impact Ripple Rings (up to 4 simultaneous blasts!)
uniform vec4 uBlasts[4];           // xy = tile-relative grid xz, z = radius in grid units, w = intensity
uniform vec4 uBlastMeta[4];        // x = isWater (0=land shockwave, 1=water splash ring), y = age (0..1)

uniform float uSpaceFade;       // 0 on surface -> 1 when climbing out to orbit
uniform float uCloudVeil;       // entry/exit dense mist veil
uniform float uReentryHeat;     // cooling plasma streaks right after cloud entry
uniform float uPlanetKind;      // 0=solid, 1=cloud, 2=canyon, 3=alpine, 4=storm
uniform float uStormMode;       // 1 = dynamic 3D ocean waves + storm weather
uniform float uLightning;       // 0..1 storm lightning flash intensity

out vec4 outColor;

const float SCALE = 2.6;
const float INV_SCALE = 1.0 / 2.6;
const float HTOP = 122.0;       // max mountain height in grid units (~317m)
const float TMAX = 1450.0;      // raymarch horizon in grid units (~3770m!)
const float CB = 148.0;         // raised volumetric cumulus cloud deck base (~385m, soaring above mountain peaks!)
const float CB_HIGH = 172.0;    // raised upper cloud canopy on Cloud Planet (~447m)
const float CB_STORM = 126.0;   // dramatic brooding thunderhead deck on Storm Planet (~328m)
const float CH = 40.0;          // cumulus cloud thickness (~104m)
const float K0 = 6.28318530718 / 1024.0;

float bil(vec4 h, vec2 f) { return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y); }
float hM(ivec2 c, int l) { return float(texelFetch(uH, c & ((1024 >> l) - 1), l).r) * 0.0078125 - 64.0; }
float cM(ivec2 c, int l) { return float(texelFetch(uC, c & ((512 >> l) - 1), l).r) * 0.00390625; }
float cTop(vec2 q) {
  vec2 c = floor(q);
  ivec2 i = ivec2(c);
  float v = bil(vec4(cM(i, 0), cM(i + ivec2(1, 0), 0), cM(i + ivec2(0, 1), 0), cM(i + ivec2(1, 1), 0)), q - c);
  if (uPlanetKind > 0.5 && uPlanetKind < 1.5) {
    vec2 port1024 = vec2(1591.2, 1851.2) * INV_SCALE;
    vec2 w1024 = (q + uCloudOff) * 2.0;
    vec2 dPort = abs(mod(w1024 - port1024 + 512.0, 1024.0) - 512.0);
    float dist512 = length(dPort) * 0.5;
    v *= smoothstep(30.0, 65.0, dist512);
  }
  return v;
}
float cBot(float c) { return min(c * 0.36, 9.0); }
bool inC(vec2 q, float y) { float c = cTop(q); return c > 0.5 && y < c && y > -cBot(c); }
float cTopL(vec2 q, float thresh, float hScale) {
  float v = max(0.0, cTop(q) - thresh) * hScale;
  return v;
}
bool inCL(vec2 q, float y, float thresh, float hScale) {
  float c = cTopL(q, thresh, hScale);
  return c > 0.5 && y < c && y > -cBot(c);
}

// Dusk-Sim Dynamic Terrain Shockwave & Ocean Ripple Ring Overlay!
vec3 applyBlastWaves(vec3 baseCol, vec2 pXZ, bool isWaterSurface, float B) {
  vec3 c = baseCol;
  for (int i = 0; i < 4; i++) {
    float inten = uBlasts[i].w;
    if (inten < 0.01) continue;
    vec2 dp = pXZ - uBlasts[i].xy;
    // Periodic shortest delta across 1024-grid tile
    dp -= round(dp / 1024.0) * 1024.0;
    float dist = length(dp);
    float rad = max(0.5, uBlasts[i].z);
    if (dist > rad + 18.0) continue;
    float isW = uBlastMeta[i].x;
    float age = uBlastMeta[i].y;
    if (isWaterSurface || isW > 0.5) {
      // Expanding concentric frothy ocean impact rings!
      float w1 = exp(-abs(dist - rad) * 0.55);
      float w2 = exp(-abs(dist - rad * 0.62) * 0.65) * 0.65;
      float w3 = exp(-abs(dist - rad * 0.30) * 0.80) * 0.35 * (1.0 - age);
      float coreFoam = smoothstep(rad * 0.45, 0.0, dist) * (1.0 - age) * 0.6;
      float ripple = sat((w1 + w2 + w3 + coreFoam) * inten);
      c = mix(c, vec3(0.92, 0.98, 1.0), shelf(ripple * 0.88, 5.0, B));
    } else {
      // Dusk-Sim luminous terrain shockwave ring + warm scorch flash!
      float ringW = mix(2.2, 4.8, age);
      float ring = exp(-pow((dist - rad) / ringW, 2.0));
      float innerGlow = smoothstep(rad * 0.85, 0.0, dist) * (1.0 - age) * 0.55;
      vec3 shockCol = mix(vec3(1.0, 0.95, 0.72), vec3(1.0, 0.52, 0.14), age);
      c = mix(c, shockCol, shelf(sat(ring * inten * 0.92), 5.0, B));
      c += vec3(1.0, 0.62, 0.22) * shelf(sat(innerGlow * inten * 0.65), 4.0, B);
    }
  }
  return c;
}

float azim(vec3 r) {
  vec2 h = r.xz;
  return dot(h * inversesqrt(dot(h, h) + 1e-8), uSunAz) * 0.5 + 0.5;
}

vec3 skyBase(vec3 r, float d) {
  float e = max(r.y, 0.0);
  float a = azim(r);
  float s = smoothstep(0.42, 1.0, a);
  vec3 cHor = mix(uSkyR[2], uSkyR[3], shelf(s, 5.0, d));
  vec3 cMid = mix(uSkyR[1], uSkyR[2], shelf(s * 0.7, 5.0, d));
  vec3 c = mix(cHor, cMid, shelf(smoothstep(0.0, 0.16 + 0.08 * s, e), 6.0, d));
  c = mix(c, uSkyR[0], shelf(smoothstep(0.14, 0.68, e), 6.0, d));
  return c;
}

vec3 hazeCol(vec3 r) {
  float s = smoothstep(0.35, 1.0, azim(r));
  return mix(mix(uSkyR[1], uSkyR[2], 0.6), mix(uSkyR[2], uSkyR[3], 0.65), s);
}

bool gWater;

// Dynamic non-repeating domain-warped 6-swell ocean wave heightfield (exact parity with JS sampleOceanWaveY!)
float oceanWaveH(vec2 xz, float t) {
  // Large-scale moving domain warp bends wave fronts organically so zero repeating grid ever appears!
  float wx = sin(dot(xz, vec2(2.0, -3.0) * K0) - t * 0.55) * 14.0
           + sin(dot(xz, vec2(-5.0, 2.0) * K0) + t * 0.42) * 9.0;
  float wz = sin(dot(xz, vec2(3.0, 4.0) * K0) + t * 0.48) * 14.0
           + sin(dot(xz, vec2(4.0, -5.0) * K0) - t * 0.37) * 9.0;
  vec2 p = xz + vec2(wx, wz);

  // Slow traveling ocean wave-set envelopes (big swells build and subside dynamically!)
  float envA = 0.70 + 0.30 * sin(dot(xz, vec2(3.0, 2.0) * K0) - t * 0.38);
  float envB = 0.68 + 0.32 * sin(dot(xz, vec2(-2.0, 4.0) * K0) + t * 0.46);

  float w1 = pow(max(0.0001, 0.5 + 0.5 * sin(dot(p, vec2(7.0, 5.0) * K0) - t * 1.95)), 1.75) * 2.0 - 1.0;
  float w2 = pow(max(0.0001, 0.5 + 0.5 * sin(dot(p, vec2(-11.0, 8.0) * K0) - t * 2.45 + 1.3)), 1.70) * 2.0 - 1.0;
  float w3 = pow(max(0.0001, 0.5 + 0.5 * sin(dot(p, vec2(6.0, -17.0) * K0) - t * 3.15 + 2.7)), 1.65) * 2.0 - 1.0;
  float w4 = pow(max(0.0001, 0.5 + 0.5 * sin(dot(p, vec2(-23.0, -13.0) * K0) - t * 3.85 + 0.8)), 1.60) * 2.0 - 1.0;
  float w5 = pow(max(0.0001, 0.5 + 0.5 * sin(dot(p, vec2(29.0, 19.0) * K0) + t * 4.40 + 4.1)), 1.55) * 2.0 - 1.0;
  float w6 = sin(dot(p, vec2(-37.0, 31.0) * K0) - t * 5.25 + 2.1);
  return (w1 * 2.35 * envA + w2 * 1.65 * envB + w3 * 1.15 * envA + w4 * 0.72 * envB + w5 * 0.42 + w6 * 0.24);
}

// Dusk Sim Quadtree Pyramid Land Raymarch
float traceLand(vec3 ro, vec3 rd, float t, float tmax, int iters, float uPx) {
  gWater = false;
  if (ro.y + rd.y * t > HTOP) {
    if (rd.y >= -1e-5) return -1.0;
    t = max(t, (HTOP - ro.y) / rd.y);
  }
  if (rd.y > 1e-5) tmax = min(tmax, (HTOP - ro.y) / rd.y);
  float waterFloor = uStormMode > 0.5 ? -6.5 : 0.0;
  float tw = rd.y < -1e-6 ? (waterFloor - ro.y) / rd.y : 1e9;
  float tl = min(tmax, tw);
  vec2 d = mix(rd.xz, vec2(1e-6), lessThan(abs(rd.xz), vec2(1e-6)));
  vec2 id = 1.0 / d, sg = step(0.0, d);
  int lv = 5;
  for (int i = 0; i < 120; i++) {
    if (i >= iters) break;
    if (t >= tl) {
      if (tw <= tmax && uStormMode < 0.5) { gWater = true; return tw; }
      return -1.0;
    }
    int lm = int(clamp(floor(log2(max(t * uPx * 0.9, 1.0))), 0.0, 5.0));
    float cs = float(1 << lv);
    vec2 c = floor((ro.xz + d * (t + 1e-3)) / cs);
    vec2 tb = ((c + sg) * cs - ro.xz) * id;
    float te = max(min(min(tb.x, tb.y), tl), t + 1e-3);
    float y0 = ro.y + rd.y * t, y1 = ro.y + rd.y * te;
    bool ax = tb.x < tb.y;
    int ci = int(ax ? c.x : c.y);
    bool up = (ci & 1) == int(ax ? sg.x : sg.y);
    if (lv > 0) {
      float m = hM(ivec2(c), lv);
      if (min(y0, y1) > m) {
        if (up) lv = min(lv + 1, 6);
        t = te;
        continue;
      }
      if (lv > lm) { lv--; continue; }
      return y0 > m && rd.y < 0.0 ? max(t, (m - ro.y) / rd.y) : t;
    }
    ivec2 ci0 = ivec2(c);
    vec4 H4 = vec4(hM(ci0, 0), hM(ci0 + ivec2(1, 0), 0), hM(ci0 + ivec2(0, 1), 0), hM(ci0 + ivec2(1, 1), 0));
    float hi = max(max(H4.x, H4.y), max(H4.z, H4.w));
    if (min(y0, y1) <= hi) {
      vec2 p0 = ro.xz + d * t - c;
      if (y0 <= bil(H4, clamp(p0, 0.0, 1.0))) return t;
      float a = t, b = -1.0;
      for (int k = 1; k <= 4; k++) {
        float s = mix(t, te, float(k) * 0.25);
        vec2 f = clamp(ro.xz + d * s - c, 0.0, 1.0);
        if (ro.y + rd.y * s <= bil(H4, f)) { b = s; break; }
        a = s;
      }
      if (b > 0.0) {
        for (int k = 0; k < 4; k++) {
          float s = 0.5 * (a + b);
          vec2 f = clamp(ro.xz + d * s - c, 0.0, 1.0);
          if (ro.y + rd.y * s <= bil(H4, f)) b = s; else a = s;
        }
        return b;
      }
    }
    t = te;
    if (up) lv = 1;
  }
  return -1.0;
}

// Dusk Sim Multi-Level 3D Volumetric Cumulus Cloud Pyramid Raymarch!
// Supports Level 1 (dense cumulus), Level 2 (rarer mid-altitude puffs), Level 3 (sparse high towers)
float traceCloudDeck(vec3 ro, vec3 rd, float t, float tmax, float uPx, float cbBase, vec2 phaseOff, float driftMult, float thresh, float hScale, bool flipUV) {
  float maxH = CH * hScale;
  float y = ro.y - cbBase;
  float rdy = abs(rd.y) < 1e-5 ? 1e-5 : rd.y;
  float ta = (maxH - y) / rdy, tb0 = (-9.5 * hScale - y) / rdy;
  t = max(t, min(ta, tb0));
  tmax = min(tmax, max(ta, tb0));
  if (t >= tmax) return -1.0;

  vec2 rawXZ = flipUV ? vec2(ro.z, ro.x) : ro.xz;
  vec2 rawD  = flipUV ? vec2(rd.z, rd.x) : rd.xz;
  vec2 oq = rawXZ * 0.5 - uCloudOff * driftMult + phaseOff;
  vec2 d = rawD * 0.5;
  d = mix(d, vec2(1e-6), lessThan(abs(d), vec2(1e-6)));
  vec2 id = 1.0 / d, sg = step(0.0, d);
  if (inCL(oq + d * t, y + rdy * t, thresh, hScale)) return t;

  int lv = 4;
  int maxSteps = thresh > 1.0 ? 46 : 64;
  for (int i = 0; i < 64; i++) {
    if (i >= maxSteps || t >= tmax) return -1.0;
    int lm = int(clamp(floor(log2(max(t * uPx * 0.5, 1.0))), 0.0, 4.0));
    float cs = float(1 << lv);
    vec2 c = floor((oq + d * (t + 2e-3)) / cs);
    vec2 tb = ((c + sg) * cs - oq) * id;
    float te = max(min(min(tb.x, tb.y), tmax), t + 2e-3);
    float y0 = y + rdy * t, y1 = y + rdy * te;
    bool ax = tb.x < tb.y;
    int ci = int(ax ? c.x : c.y);
    bool up = (ci & 1) == int(ax ? sg.x : sg.y);
    float mRaw = lv == 0 ? 99.0 : cM(ivec2(c), lv);
    float m = lv == 0 ? 99.0 : max(0.0, mRaw - thresh) * hScale;
    if (thresh < 1.0 && uPlanetKind > 0.5 && uPlanetKind < 1.5) {
      vec2 port1024 = vec2(1591.2, 1851.2) * INV_SCALE;
      vec2 cell1024 = ((c + 0.5) * cs + uCloudOff * driftMult - phaseOff) * 2.0;
      vec2 dCell = abs(mod(cell1024 - port1024 + 512.0, 1024.0) - 512.0);
      float cellDist512 = length(dCell) * 0.5;
      float halfDiag = cs * 0.72;
      if (cellDist512 + halfDiag < 30.0) m = 0.0;
      else if (cellDist512 - halfDiag < 65.0) lm = 0;
    }
    if (m < 0.5 || min(y0, y1) > m || max(y0, y1) < -cBot(m)) {
      if (up) lv = min(lv + 1, 5);
      t = te;
      continue;
    }
    if (lv > lm) { lv--; continue; }
    if (lv > 0) return y0 > m * 0.85 && rdy < 0.0 ? max(t, (m * 0.85 - y) / rdy) : t;
    float a = t, b = -1.0;
    for (int k = 1; k <= 3; k++) {
      float s = mix(t, te, float(k) / 3.0);
      if (inCL(oq + d * s, y + rdy * s, thresh, hScale)) { b = s; break; }
      a = s;
    }
    if (b > 0.0) {
      for (int k = 0; k < 3; k++) {
        float s = 0.5 * (a + b);
        if (inCL(oq + d * s, y + rdy * s, thresh, hScale)) b = s; else a = s;
      }
      return b;
    }
    t = te;
    if (up) lv = 1;
  }
  return -1.0;
}

// Lower Volumetric Billowing Cloud Sea Raymarch on Cloud Planet (uses 1024x1024 uH, zero water/rock!)
float traceCloudLow(vec3 ro, vec3 rd, float t, float tmax, int iters, float uPx) {
  const float CTOP_LOW = 58.0;
  if (ro.y + rd.y * t > CTOP_LOW) {
    if (rd.y >= -1e-5) return -1.0;
    t = max(t, (CTOP_LOW - ro.y) / rd.y);
  }
  if (rd.y > 1e-5) tmax = min(tmax, (CTOP_LOW - ro.y) / rd.y);
  float tl = tmax;
  vec2 d = mix(rd.xz, vec2(1e-6), lessThan(abs(rd.xz), vec2(1e-6)));
  vec2 id = 1.0 / d, sg = step(0.0, d);
  int lv = 5;
  for (int i = 0; i < 120; i++) {
    if (i >= iters || t >= tl) break;
    int lm = int(clamp(floor(log2(max(t * uPx * 0.9, 1.0))), 0.0, 5.0));
    float cs = float(1 << lv);
    vec2 c = floor((ro.xz + d * (t + 1e-3)) / cs);
    vec2 tb = ((c + sg) * cs - ro.xz) * id;
    float te = max(min(min(tb.x, tb.y), tl), t + 1e-3);
    float y0 = ro.y + rd.y * t, y1 = ro.y + rd.y * te;
    bool ax = tb.x < tb.y;
    int ci = int(ax ? c.x : c.y);
    bool up = (ci & 1) == int(ax ? sg.x : sg.y);
    if (lv > 0) {
      float m = hM(ivec2(c), lv);
      if (min(y0, y1) > m) {
        if (up) lv = min(lv + 1, 6);
        t = te;
        continue;
      }
      if (lv > lm) { lv--; continue; }
      return y0 > m && rd.y < 0.0 ? max(t, (m - ro.y) / rd.y) : t;
    }
    ivec2 ci0 = ivec2(c);
    vec4 H4 = vec4(hM(ci0, 0), hM(ci0 + ivec2(1, 0), 0), hM(ci0 + ivec2(0, 1), 0), hM(ci0 + ivec2(1, 1), 0));
    float hi = max(max(H4.x, H4.y), max(H4.z, H4.w));
    if (min(y0, y1) <= hi) {
      vec2 p0 = ro.xz + d * t - c;
      if (y0 <= bil(H4, clamp(p0, 0.0, 1.0))) return t;
      float a = t, b = -1.0;
      for (int k = 1; k <= 4; k++) {
        float s = mix(t, te, float(k) * 0.25);
        vec2 f = clamp(ro.xz + d * s - c, 0.0, 1.0);
        if (ro.y + rd.y * s <= bil(H4, f)) { b = s; break; }
        a = s;
      }
      if (b > 0.0) {
        for (int k = 0; k < 4; k++) {
          float s = 0.5 * (a + b);
          vec2 f = clamp(ro.xz + d * s - c, 0.0, 1.0);
          if (ro.y + rd.y * s <= bil(H4, f)) b = s; else a = s;
        }
        return b;
      }
    }
    t = te;
    if (up) lv = 1;
  }
  return -1.0;
}

float hTop(vec2 q) {
  vec2 c = floor(q);
  ivec2 i = ivec2(c);
  return bil(vec4(hM(i, 0), hM(i + ivec2(1, 0), 0), hM(i + ivec2(0, 1), 0), hM(i + ivec2(1, 1), 0)), q - c);
}

vec3 cloudAbyssColor(vec3 rd) {
  float s = smoothstep(0.30, 1.0, azim(rd));
  float depth = smoothstep(0.0, -0.85, rd.y);
  vec3 warmGlow = mix(uCloudR[1], uCloudR[2], 0.65);
  vec3 deepAmber = mix(uCloudR[0], uCloudR[1], 0.45) * vec3(0.95, 0.84, 0.72);
  vec3 hor = mix(warmGlow, uCloudR[3], s * 0.58);
  return mix(hor, deepAmber, depth * 0.78);
}

vec3 cloudSeaCol(vec3 p, vec3 rd, float t, float B, float uPx) {
  float w = max(1.0, t * uPx * 0.85);
  float w2 = w * 3.2;
  vec2 g = vec2(
    hTop(p.xz + vec2(w, 0.0)) - hTop(p.xz - vec2(w, 0.0)),
    hTop(p.xz + vec2(0.0, w)) - hTop(p.xz - vec2(0.0, w))
  ) / (2.0 * w);
  vec2 g2 = vec2(
    hTop(p.xz + vec2(w2, 0.0)) - hTop(p.xz - vec2(w2, 0.0)),
    hTop(p.xz + vec2(0.0, w2)) - hTop(p.xz - vec2(0.0, w2))
  ) / (2.0 * w2);
  g = clamp(g, -2.2, 2.2) * 0.62 + clamp(g2, -2.2, 2.2) * 0.56;
  vec3 n = normalize(vec3(-g.x, 0.78, -g.y));
  float ndl = dot(n, normalize(vec3(uSunAz.x, 0.52, uSunAz.y)));
  // Multi-octave sculptural billowing cumulus puffs + deep warm sunlit cloud shelves!
  float billowLo = N(p.xz * 0.0625 + uCloudOff * 0.25);
  float billowMid = N(p.xz * 0.1875 - uCloudOff * 0.375 + vec2(17.0, 9.0));
  float billowHi = N(p.xz * 0.4375 + uCloudOff * 0.5 + vec2(p.y * 0.125, -p.y * 0.125));
  float puff = billowLo * 0.48 + billowMid * 0.34 + billowHi * 0.18;
  float hNorm = sat((p.y - 14.0) / 42.0);
  // Deep violet-plum troughs rising to warm peach-gold sun-kissed cumulus domes
  float troughAO = smoothstep(0.05, 0.62, hNorm);
  float lit = 0.18 + ndl * 0.50 + hNorm * 0.36 + (puff - 0.5) * 0.34;
  lit *= mix(0.68, 1.12, troughAO);
  // Golden-silver sun-scattering silver lining along cloud crests!
  float silverRim = smoothstep(0.55, 1.0, azim(rd)) * smoothstep(0.20, 0.90, n.y) * smoothstep(0.32, 0.88, hNorm);
  lit += silverRim * 0.34;
  vec3 col = ramp4(uCloudR[0], uCloudR[1], uCloudR[2], uCloudR[3], lit, B);
  // Subtle iridescent peach-gold crown highlight on highest cumulus towers
  col = mix(col, vec3(1.0, 0.96, 0.86), shelf(silverRim * puff * 0.45, 4.0, B) * 0.32);
  return col;
}

float cloudShade(vec3 p) {
  float cbBase = (uPlanetKind > 0.5 && uPlanetKind < 1.5) ? CB_HIGH : (uStormMode > 0.5 ? CB_STORM : CB);
  if (p.y > cbBase) return 0.0;
  vec2 q = (p.xz + uSunAz * 0.45 * (cbBase - p.y)) * 0.5 - uCloudOff;
  return cTop(q);
}

// Distance-adaptive storm ocean raymarcher within t <= 450 + analytical y=0 fallback
float traceStormOcean(vec3 ro, vec3 rd, float tmax) {
  if (ro.y > 7.4 && rd.y >= -1e-5) return -1.0;
  if (ro.y < -7.0 && rd.y <= 1e-5) return -1.0;
  float t0 = 0.3;
  float t1 = tmax;
  if (abs(rd.y) > 1e-5) {
    float tTop = (7.4 - ro.y) / rd.y;
    float tBot = (-7.0 - ro.y) / rd.y;
    t0 = max(0.3, min(tTop, tBot));
    t1 = min(tmax, max(tTop, tBot));
  }
  if (t0 >= t1) return -1.0;

  float tMarchEnd = min(t1, 450.0);
  if (t0 < tMarchEnd) {
    vec3 p0 = ro + rd * t0;
    if (p0.y <= oceanWaveH(p0.xz, uTime)) return t0;
    float tPrev = t0;
    for (int i = 1; i <= 32; i++) {
      float s = float(i) / 32.0;
      float tCur = mix(t0, tMarchEnd, s * (0.4 + 0.6 * s));
      vec3 pCur = ro + rd * tCur;
      if (pCur.y <= oceanWaveH(pCur.xz, uTime)) {
        float a = tPrev, b = tCur;
        for (int k = 0; k < 4; k++) {
          float m = 0.5 * (a + b);
          vec3 pm = ro + rd * m;
          if (pm.y <= oceanWaveH(pm.xz, uTime)) b = m;
          else a = m;
        }
        return b;
      }
      tPrev = tCur;
    }
  }
  if (t1 > 450.0 && rd.y < -1e-5) {
    float tFlat = max(450.0, -ro.y / rd.y);
    if (tFlat <= tmax) return tFlat;
  }
  return -1.0;
}

vec3 stormWaterCol(vec3 p, vec3 rd, float t, float B) {
  float eps = clamp(0.32 + t * 0.0035, 0.32, 2.0);
  float hL = oceanWaveH(p.xz - vec2(eps, 0.0), uTime);
  float hR = oceanWaveH(p.xz + vec2(eps, 0.0), uTime);
  float hD = oceanWaveH(p.xz - vec2(0.0, eps), uTime);
  float hU = oceanWaveH(p.xz + vec2(0.0, eps), uTime);
  vec3 grad = vec3((hL - hR) / (2.0 * eps), 1.0, (hD - hU) / (2.0 * eps));

  // Multi-scale domain-warped wind-whipped choppy ripples & capillary micro-waves over the 3D swells!
  float detailFade = 1.0 - smoothstep(160.0, 620.0, t);
  vec2 warpN = vec2(
    N(p.xz * 0.045 + vec2(uTime * 0.06, -uTime * 0.04)) - 0.5,
    N(p.xz * 0.045 + vec2(19.3 - uTime * 0.05, 7.1 + uTime * 0.07)) - 0.5
  ) * 8.5;
  vec2 wp = p.xz + warpN;
  vec2 wPos1 = wp * 0.31 + vec2(-uTime * 0.46, uTime * 0.27);
  vec2 wPos2 = vec2(wp.x * 0.78 - wp.y * 0.62, wp.x * 0.62 + wp.y * 0.78) * 0.82 + vec2(uTime * 0.62, -uTime * 0.51);
  vec2 wPos3 = vec2(wp.x * 0.38 + wp.y * 0.92, -wp.x * 0.92 + wp.y * 0.38) * 1.48 + vec2(-uTime * 0.85, -uTime * 0.68);
  float r1x = N(wPos1 + vec2(0.35, 0.0)) - N(wPos1 - vec2(0.35, 0.0));
  float r1z = N(wPos1 + vec2(0.0, 0.35)) - N(wPos1 - vec2(0.0, 0.35));
  float r2x = N(wPos2 + vec2(0.42, 0.0)) - N(wPos2 - vec2(0.42, 0.0));
  float r2z = N(wPos2 + vec2(0.0, 0.42)) - N(wPos2 - vec2(0.0, 0.42));
  float r3x = N(wPos3 + vec2(0.48, 0.0)) - N(wPos3 - vec2(0.48, 0.0));
  float r3z = N(wPos3 + vec2(0.0, 0.48)) - N(wPos3 - vec2(0.0, 0.48));
  grad.x += (r1x * 0.48 + r2x * 0.30 + r3x * 0.18) * detailFade;
  grad.z += (r1z * 0.48 + r2z * 0.30 + r3z * 0.18) * detailFade;

  float farAtten = 1.0 - smoothstep(340.0, 620.0, t);
  vec3 nWave = normalize(mix(vec3(0.0, 1.0, 0.0), normalize(grad), 0.38 + 0.62 * farAtten));

  // Deep ocean trough vs backlit emerald-turquoise wave crest translucency (SSS!)
  float steep = clamp(1.0 - nWave.y, 0.0, 1.0);
  float crest = smoothstep(0.95, 4.4, p.y);
  float trough = smoothstep(0.4, -3.8, p.y);
  float ndl = dot(nWave, uSunDir);
  float shade = clamp(0.20 + ndl * 0.50 + crest * 0.24 - trough * 0.22, 0.0, 1.0);
  vec3 baseWater = ramp4(uWaterR[0], uWaterR[1], uWaterR[2], uWaterR[3], shade, B);

  // Glowing translucent teal-emerald light passing through thin breaking wave crests!
  float backLit = pow(sat(dot(rd, uSunDir) * 0.5 + 0.5), 2.0) * 0.65 + 0.35 + uLightning * 0.7;
  float sss = crest * (0.45 + 0.85 * steep) * backLit * detailFade;
  baseWater = mix(baseWater, vec3(0.08, 0.54, 0.64), shelf(sat(sss * 0.75), 4.0, B) * 0.62);

  // Fresnel storm-sky reflection + electric lightning shimmer
  float cv = max(dot(-rd, nWave), 0.0);
  float F = pow(1.0 - cv, 3.1);
  vec3 rr = reflect(rd, nWave);
  rr.y = abs(rr.y) + 0.03;
  vec3 reflSky = mix(skyBase(rr, B), uCloudR[2], 0.42);
  reflSky += vec3(0.58, 0.78, 1.0) * uLightning * 0.92;
  vec3 c = mix(baseWater, reflSky, clamp(F * 0.82, 0.0, 0.82));

  // Sparkling storm-sun & lightning specular glints dancing across choppy facets
  vec3 halfV = normalize(uSunDir - rd);
  float spec = pow(max(dot(nWave, halfV), 0.0), 34.0);
  float flashSpec = pow(max(dot(nWave, normalize(vec3(0.25, 0.88, -0.35) - rd)), 0.0), 18.0) * uLightning;
  c += mix(uSkyR[3], vec3(0.84, 0.95, 1.0), 0.55) * shelf(spec * 0.95 * detailFade, 4.0, B) * 0.52;
  c += vec3(0.74, 0.90, 1.0) * shelf(flashSpec * 1.3, 4.0, B) * 0.78;

  // Two-tier breaking lacy whitecaps + organic warped wind-blown sea-foam spindrift webs!
  float windA = N(vec2(dot(wp, vec2(0.16, 0.09)) - uTime * 0.62, dot(wp, vec2(-0.09, 0.16)) * 2.8));
  float windB = N(vec2(dot(wp, vec2(0.48, 0.24)) - uTime * 1.15, dot(wp, vec2(-0.24, 0.48)) * 3.4));
  float foamLace = N(wp * 0.88 - vec2(uTime * 0.45, -uTime * 0.35));
  float capDrive = crest * (0.55 + 0.75 * windB) + steep * 2.15 + (foamLace - 0.52) * 0.55;
  float whitecap = smoothstep(0.68, 1.18, capDrive) * smoothstep(0.28, 0.72, foamLace);
  float foamWeb = smoothstep(0.60, 0.88, windA * 0.58 + windB * 0.42 + crest * 0.22 - trough * 0.22) * (0.28 + 0.55 * detailFade);
  float foamMask = shelf(sat(max(whitecap * 0.88, foamWeb * 0.46)), 5.0, B);
  vec3 foamCol = mix(vec3(0.46, 0.64, 0.74), vec3(0.90, 0.97, 1.0), clamp(whitecap * 0.82 + uLightning * 0.32, 0.0, 1.0));
  c = mix(c, foamCol, foamMask * (1.0 - smoothstep(460.0, 1020.0, t)));

  // Lightning sheen across wave crests
  c += vec3(0.40, 0.62, 0.94) * uLightning * (0.20 + 0.58 * crest) * (1.0 - smoothstep(500.0, 1250.0, t));
  return applyBlastWaves(c, p.xz, true, B);
}

vec3 landCol(vec3 p, float t, float B, float uPx) {
  float lod = max(log2(t * uPx * 1.15), 0.0);
  float nr = 1.0 - smoothstep(45.0, 200.0, t);
  vec2 n = vec2(N(p.xz * 0.45), N(p.xz * 0.45 + 17.3));
  vec2 q = p.xz + (n - 0.5) * 1.3 * nr;
  vec4 a = textureLod(uA, (p.xz + 0.5) / 1024.0, lod);
  int l = int(clamp(lod + 0.5, 0.0, 8.0));
  int mt = int(texelFetch(uA, (ivec2(floor(q + 0.5)) >> l) & ((1024 >> l) - 1), l).g * 255.0) >> 5;
  if (mt == 0) mt = 1;
  mt = clamp(mt, 1, 7);

  float L = a.r;
  L += (N(p.xz * 0.9) - 0.5) * 0.18 * nr;
  // Rock cliff stratification detail (enhanced sandstone strata & sunlit rims on Canyon!)
  if (mt == 5 || mt == 6 || mt == 7) {
    float far = 1.0 - smoothstep(180.0, 560.0, t);
    float strata = N(vec2((p.x + p.z) * 0.08, p.y * 0.14) + n * 0.2);
    L += far * (strata - 0.5) * (mt == 5 || mt == 7 ? 0.30 : 0.12);
    if (uPlanetKind > 1.5 && uPlanetKind < 2.5 && (mt == 5 || mt == 7)) {
      float strataWave = sin(p.y * 0.85 + N(p.xz * 0.12) * 2.2) * 0.5 + 0.5;
      float fineBand = N(vec2((p.x + p.z) * 0.06, p.y * 0.42));
      L += (strataWave - 0.48) * 0.22 + (fineBand - 0.5) * 0.16;
      L += smoothstep(42.0, 88.0, p.y) * 0.12;
    }
  }
  // Real moving cloud shadows cast onto forests & mountains!
  float cs = smoothstep(0.9, 1.8, cloudShade(p) + (B - 0.5) * 0.8);
  L = mix(L, min(L * 0.44 + 0.05, 0.36), cs);

  int baseIdx = (mt - 1) * 4;
  vec3 col = ramp4(uMats[baseIdx], uMats[baseIdx + 1], uMats[baseIdx + 2], uMats[baseIdx + 3], L, B);
  // Volcanic molten magma fissures glow softly from within!
  if (uEmissiveWater > 0.5 && mt == 3) {
    float glow = 0.72 + 0.28 * sin(uTime * 2.4 + (p.x + p.z) * 0.14);
    col = mix(col, vec3(1.0, 0.44, 0.08) * (0.95 + 0.35 * glow), 0.55);
  }
  return applyBlastWaves(col, p.xz, false, B);
}

vec3 waterCol(vec3 p, vec3 rd, float t, float B, float uPx) {
  float lod = max(log2(t * uPx * 1.1), 0.0);
  vec4 a = textureLod(uA, (p.xz + 0.5) / 1024.0, min(lod, 4.0));
  float dep = max(0.0, (128.0 - a.a * 255.0) * 0.25);
  float sd = max(0.0, (128.0 - a.b * 255.0) * 0.25);
  float lit = a.r;

  float wv1 = N(p.xz * 0.09 + uTime * vec2(0.04, 0.03));
  float wv2 = N(p.zx * 0.24 - uTime * vec2(0.06, 0.09));

  if (uEmissiveWater > 0.5) {
    // Churning molten lava ocean for volcanic Caldera & Pyra with bright glowing magma veins!
    float pulse = 0.06 * sin(uTime * 1.9 + wv1 * 9.0);
    float crust = sat(wv1 * 0.62 + wv2 * 0.56 - sd * 0.022 + pulse);
    vec3 lc = ramp4(uWaterR[0], uWaterR[1], uWaterR[2], uWaterR[3], crust, B);
    return applyBlastWaves(lc, p.xz, false, B);
  }

  float cs = smoothstep(0.9, 1.8, cloudShade(p) + (B - 0.5) * 0.8);
  float shade = max(1.0 - lit, cs);
  float w = min(dep * 0.35 + sd * 0.1, 8.5);
  float depthBand = sat(1.08 - log2(1.0 + w) * 0.34 + (wv1 - 0.5) * 0.26 - shade * 0.22);
  vec3 c = ramp4(uWaterR[0], uWaterR[1], uWaterR[2], uWaterR[3], depthBand, B);

  // Fresnel sky + mountain reflection on lakes/seas!
  float cv = max(-rd.y, 0.0);
  float F = pow(1.0 - cv, 3.2);
  vec3 rn = normalize(vec3((wv1 - 0.5) * 0.16, 1.0, (wv2 - 0.5) * 0.16));
  vec3 rr = reflect(rd, rn);
  rr.y = abs(rr.y) + 0.02;
  vec3 rc = skyBase(rr, B);
  if (F > 0.22 && t < 520.0) {
    bool prevW = gWater;
    float tr = traceLand(p + vec3(0.0, 0.1, 0.0), normalize(rr), 0.8, 190.0, 26, uPx * 2.0);
    if (tr > 0.0 && !gWater) {
      vec3 lc = landCol(p + normalize(rr) * tr, max(tr + t, 140.0), B, uPx * 2.0);
      rc = mix(lc, uWaterR[0], 0.36);
    }
    gWater = prevW;
  }
  c = mix(c, rc, clamp(F * 0.92 - shade * 0.08, 0.0, 0.85));

  // Sparkling sunset glitter road under the sun
  vec3 rs = reflect(rd, normalize(vec3((wv1 - 0.5) * 0.42, 1.0, (wv2 - 0.5) * 0.42)));
  float glit = dot(normalize(rs), uSunDir) + (wv2 - 0.5) * 0.015;
  if ((1.0 - shade) * step(0.02, F) > 0.4) {
    if (glit > 0.992) c = vec3(1.0, 0.99, 0.95);
    else if (glit > 0.978) c = uSkyR[3];
    else if (glit > 0.955 && B > 0.38) c = uSkyR[2];
  }

  // Animated lapping white shore foam!
  if (sd < 7.0 && t < 480.0) {
    float edge = 0.55 + 0.45 * sin(uTime * 1.1 + wv1 * 18.0) + (wv2 - 0.5) * 1.4;
    float ph = fract(sd * 0.28 + uTime * 0.14 + wv1 * 1.5);
    vec3 fc = shade > 0.5 ? uCloudR[1] : uCloudR[3];
    if (sd < edge) c = fc;
    else if (ph < 0.14 && wv2 > 0.46 && sd < 5.0) c = mix(uWaterR[3], fc, step(sd, 3.0));
  }
  return applyBlastWaves(c, p.xz, true, B);
}

// Render real aligned neighboring planets (up to 3, with rings & crescent!) looming in the planetary sky!
vec3 renderSkyPlanets(vec3 r, vec3 skyCol, float d) {
  vec3 outC = skyCol;
  for (int pi = 0; pi < 3; pi++) {
    if (pi >= uSkyPlanetCount) break;
    vec3 c = normalize(uSkyPlanetDir[pi]);
    float rad = uSkyPlanetRad[pi];
    if (rad <= 0.002) continue;
    float along = dot(c, r);
    if (along <= 0.0) continue;
    float off = length(c - r * along);

    if (off < rad * 1.28 && off > rad * 0.92) {
      float h = sat(1.0 - (off - rad) / (rad * 0.28));
      outC += uSkyPlanetAtmo[pi] * shelf(h * h * 0.65, 5.0, d) * 0.55;
    }

    float sphereZ = 1e9;
    vec3 pCol = outC;
    bool hitP = false;
    if (off < rad) {
      sphereZ = along - sqrt(rad * rad - off * off);
      vec3 n = normalize(r * sphereZ - c);
      float f = fbm3(n * 3.1 + vec3(2.4 + float(pi) * 3.7, 5.1, 1.8));
      vec3 alb = ramp4(uSkyPlanetC0[pi], uSkyPlanetC1[pi], uSkyPlanetC2[pi], uSkyPlanetC3[pi], f * 1.15 - 0.05, d);
      float ndl = dot(n, uSunDir);
      float lit = shelf(sat(ndl * 0.9 + 0.18), 4.0, d);
      vec3 shaded = alb * uSunColor * 1.15;
      pCol = mix(mix(outC * 0.9, shaded, lit * 0.88 + 0.08), uSkyPlanetAtmo[pi], pow(sat(off / rad), 5.0) * sat(ndl + 0.3) * 0.55);
      hitP = true;
    }

    if (uSkyPlanetRing[pi].w > 0.5) {
      vec3 rn = normalize(uSkyPlanetRing[pi].xyz);
      float denom = dot(r, rn);
      if (abs(denom) > 0.001) {
        float tR = dot(c, rn) / denom;
        if (tR > 0.0) {
          float rr = length(r * tR - c) / rad;
          if (rr > 1.32 && rr < 2.25) {
            float bands = N(vec2(rr * 24.0, 4.2)) * 0.65 + N(vec2(rr * 58.0, 1.7)) * 0.35;
            if (bands > 0.38) {
              float mask = shelf((bands - 0.38) * 1.6, 3.0, d) * smoothstep(1.32, 1.44, rr) * (1.0 - smoothstep(2.1, 2.25, rr));
              if (tR < sphereZ || !hitP) {
                pCol = mix(hitP ? pCol : outC, uSkyPlanetRingCol[pi], mask * 0.78);
                hitP = true;
              }
            }
          }
        }
      }
    }
    if (hitP) outC = pCol;
  }
  return outC;
}

// Seamless Zero-Jump Atmospheric Cirrus / High Cloud Stratum Evaluator
// Uses exact dyadic periodic noise frequencies anchored to uWorldCloudBase (ZERO seam across 1024m tiles!)
vec4 evalCloudLayer(vec3 ro, vec3 rd, float layerY, float freq, float thresh, float density, float drift, float maxT, float B) {
  if (abs(rd.y) < 0.008) return vec4(0.0);
  float t = (layerY - ro.y) / rd.y;
  if (t < 8.0 || t > maxT) return vec4(0.0);
  float nearFade = smoothstep(10.0, 68.0, t) * (1.0 - smoothstep(maxT * 0.55, maxT, t));
  if (nearFade < 0.01) return vec4(0.0);
  vec2 worldXZ = uWorldCloudBase + rd.xz * t;
  vec2 p = worldXZ * freq - uCloudOff * drift;
  // Exact integer octave multipliers (1x, 2x, 4x) guarantee 100% seamless period over 256-texel N()!
  float n1 = N(p) * 0.54 + N(p * 2.0 + vec2(17.0, 31.0)) * 0.30 + N(p * 4.0 + vec2(53.0, 11.0)) * 0.16;
  float cov = smoothstep(thresh, thresh + 0.34, n1);
  if (cov < 0.02) return vec4(0.0);
  float sunSide = smoothstep(0.35, 1.0, azim(rd));
  float lit = (ro.y > layerY ? 0.62 : 0.42) + sunSide * 0.34 + (n1 - thresh) * 0.45;
  vec3 col = ramp4(uCloudR[0], uCloudR[1], uCloudR[2], uCloudR[3], lit, B);
  float alpha = shelf(cov * density * nearFade, 5.0, B);
  return vec4(col, alpha);
}

void main() {
  vec2 ndc = (gl_FragCoord.xy - vec2(0.5 * uSize.x, uSize.y * (1.0 - uCy))) / (uSize.y * uFocal);
  vec3 rd = normalize(uCamMat[0] * ndc.x + uCamMat[1] * ndc.y + uCamMat[2]);
  float B = bayer(gl_FragCoord.xy);
  float J = bayer4(gl_FragCoord.xy); // Stable raymarch start jitter even in smooth post-LUT modes!
  float uPx = 1.0 / (uSize.y * uFocal);

  vec3 ro = uEyeWorld * INV_SCALE;
  vec3 shipG = uShipWorld * INV_SCALE;
  bool isCloudWorld = (uPlanetKind > 0.5 && uPlanetKind < 1.5);
  bool isStormWorld = (uStormMode > 0.5);
  float cbActive = isCloudWorld ? CB_HIGH : (isStormWorld ? CB_STORM : CB);

  // Multi-Level 3D Volumetric Cumulus Cloud Decks!
  // Level 1: Main dense volumetric cumulus deck (~385m)
  // Level 2: Sparser volumetric mid-altitude clouds (~610m, threshold 13.5 -> ~40% rarer)
  // Level 3: Sparse high-altitude sculptural volumetric clouds (~825m, threshold 21.0 -> ~15% rare)
  float cb1 = cbActive;
  float cb2 = cbActive + 86.0;
  float cb3 = cbActive + 168.0;
  float tc1 = traceCloudDeck(ro, rd, 12.0 + J * 10.0, TMAX, uPx, cb1, vec2(0.0), 1.0, 0.0, 1.0, false);
  float tc2Lim = tc1 > 0.0 ? tc1 : TMAX;
  float tc2 = traceCloudDeck(ro, rd, 14.0 + J * 10.0, tc2Lim, uPx, cb2, vec2(173.0, 291.0), 1.22, isStormWorld ? 10.5 : 13.5, 1.12, true);
  float tc3Lim = tc2 > 0.0 ? tc2 : tc2Lim;
  float tc3 = traceCloudDeck(ro, rd, 16.0 + J * 10.0, tc3Lim, uPx, cb3, vec2(341.0, 117.0), 1.48, isStormWorld ? 17.5 : 21.0, 1.18, false);

  float tc = -1.0;
  float tcBase = cb1;
  vec2 tcPhase = vec2(0.0);
  float tcDrift = 1.0;
  float tcThresh = 0.0;
  float tcScale = 1.0;
  bool tcFlip = false;
  if (tc1 > 0.0) { tc = tc1; tcBase = cb1; }
  if (tc2 > 0.0 && (tc < 0.0 || tc2 < tc)) {
    tc = tc2; tcBase = cb2; tcPhase = vec2(173.0, 291.0); tcDrift = 1.22; tcThresh = isStormWorld ? 10.5 : 13.5; tcScale = 1.12; tcFlip = true;
  }
  if (tc3 > 0.0 && (tc < 0.0 || tc3 < tc)) {
    tc = tc3; tcBase = cb3; tcPhase = vec2(341.0, 117.0); tcDrift = 1.48; tcThresh = isStormWorld ? 17.5 : 21.0; tcScale = 1.18; tcFlip = false;
  }

  if (tc > 0.0) {
    vec3 jd = shipG - ro;
    float jl = length(jd);
    if (tc < jl && jl > 1.0 && length(cross(rd, jd / jl)) < 0.24 * (0.6 + 0.7 * J)) tc = -1.0;
  }

  // On Cloud Planet (uPlanetKind == 1): bypass traceLand/water completely and raymarch lower cloud sea!
  float maxRayT = tc > 0.0 ? tc : TMAX;
  float tl = isCloudWorld
    ? traceCloudLow(ro, rd, 4.5 + J * 3.5, maxRayT, 112, uPx)
    : traceLand(ro, rd, 0.3, maxRayT, 112, uPx);

  bool hitStormWave = false;
  if (isStormWorld) {
    float waveLim = tl > 0.0 ? tl : maxRayT;
    float tWave = traceStormOcean(ro, rd, waveLim);
    if (tWave > 0.0 && (tl < 0.0 || tWave < tl)) {
      tl = tWave;
      hitStormWave = true;
    }
  }

  vec3 c;
  float hitDistGrid = 1e9;

  if (tl > 0.0) {
    hitDistGrid = tl;
    vec3 p = ro + rd * tl;
    c = isCloudWorld
      ? cloudSeaCol(p, rd, tl, B, uPx)
      : (hitStormWave ? stormWaterCol(p, rd, tl, B) : (gWater ? waterCol(p, rd, tl, B, uPx) : landCol(p, tl, B, uPx)));
  } else if (tc > 0.0) {
    hitDistGrid = tc;
    vec3 p = ro + rd * tc;
    vec2 rawP = tcFlip ? vec2(p.z, p.x) : p.xz;
    vec2 q = rawP * 0.5 - uCloudOff * tcDrift + tcPhase;
    float y = p.y - tcBase;
    float h0 = cTopL(q, tcThresh, tcScale);
    float w = max(1.2, tc * uPx * 0.8), w2 = w * 3.5;
    vec2 g = vec2(cTopL(q + vec2(w, 0.0), tcThresh, tcScale) - cTopL(q - vec2(w, 0.0), tcThresh, tcScale), cTopL(q + vec2(0.0, w), tcThresh, tcScale) - cTopL(q - vec2(0.0, w), tcThresh, tcScale)) / (2.0 * w);
    vec2 g2 = vec2(cTopL(q + vec2(w2, 0.0), tcThresh, tcScale) - cTopL(q - vec2(w2, 0.0), tcThresh, tcScale), cTopL(q + vec2(0.0, w2), tcThresh, tcScale) - cTopL(q - vec2(0.0, w2), tcThresh, tcScale)) / (2.0 * w2);
    g = clamp(g, -2.2, 2.2) * 0.62 + clamp(g2, -2.2, 2.2) * 0.55;
    vec3 n = normalize(vec3(-g.x, 0.85, -g.y));
    float cl = dot(n, normalize(vec3(uSunAz.x, 0.58, uSunAz.y)));
    float down = smoothstep(0.32, 0.72, -rd.y);
    float f = (y > -0.35 || rd.y < 0.0)
      ? 0.32 + cl * 0.62 + clamp(y / 28.0, 0.0, 1.0) * 0.25 - 0.22 * (1.0 - down) * smoothstep(8.0, 0.0, y)
      : 0.22 + 0.42 * dot(normalize(vec3(-g2.x, -0.7, -g2.y)), normalize(vec3(uSunAz.x, 0.15, uSunAz.y))) + smoothstep(4.0, 1.0, h0) * 0.12;
    float rim = smoothstep(0.7, 1.0, azim(rd)) * (1.0 - down);
    f += rim * (0.14 + 0.38 * smoothstep(0.35, 0.9, n.y) * smoothstep(3.0, 16.0, y));
    // Exact 512->256 periodic noise multiplier (0.5) guarantees ZERO tile-wrap flicker!
    f += (N(q * 0.5 + vec2(y * 0.125, -y * 0.125)) - 0.5) * 0.20;
    c = ramp4(uCloudR[0], uCloudR[1], uCloudR[2], uCloudR[3], f, B);
    // Warm volcanic lava underglow on ash clouds!
    if (uEmissiveWater > 0.5 && y < 6.0) {
      c += vec3(0.55, 0.12, 0.03) * smoothstep(6.0, -4.0, y) * 0.42;
    }
    if (isStormWorld && uLightning > 0.01) {
      c += vec3(0.50, 0.70, 1.0) * uLightning * (0.45 + 0.45 * N(q * 0.5));
    }
  } else if (rd.y < 0.0) {
    c = isCloudWorld ? cloudAbyssColor(rd) : hazeCol(rd);
    if (isStormWorld && uLightning > 0.01) c += vec3(0.38, 0.54, 0.84) * uLightning * 0.45;
  } else {
    c = skyBase(rd, B);
    if (isStormWorld && uLightning > 0.01) c += vec3(0.46, 0.66, 0.96) * uLightning * 0.58;
    float sDot = dot(rd, uSunDir);
    float sa = acos(clamp(sDot, -1.0, 1.0));
    c = mix(c, uSkyR[3], (isStormWorld ? 0.28 : 0.68) * exp(-sa * 7.2));

    // High-altitude wispy cirrus streaks
    vec2 sp = rd.xz / (rd.y + 0.14);
    float st = N(sp * vec2(0.16, 1.8) + uTime * vec2(0.002, 0.0)) * 0.65 + N(sp * vec2(0.4, 3.2) + 4.1) * 0.35;
    float ms = smoothstep(0.04, 0.18, rd.y) * (1.0 - smoothstep(0.38, 0.76, rd.y));
    if (st * ms > 0.54) c = mix(c, uCloudR[3], 0.55);

    // Real heliocentric neighbor planets looming in the planetary sky!
    c = renderSkyPlanets(rd, c, B);

    // Sun disc
    if (sa < 0.068 && !isStormWorld) c = mix(uSkyR[3], vec3(1.0, 0.98, 0.92), smoothstep(0.068, 0.032, sa));

    // High-altitude stars darkening smoothly into orbit as you climb
    float starFade = sat(uSpaceFade * 0.96 + smoothstep(0.32, 0.95, rd.y) * 0.24);
    if (starFade > 0.05) {
      vec2 su = vec2(atan(rd.x, rd.z) / PI, asin(clamp(rd.y, -1.0, 1.0)) / PI) * 145.0;
      float h = hash21(floor(su));
      if (h > 0.945 && length(fract(su) - 0.5) < 0.18) {
        c = mix(c, vec3(0.95, 0.97, 1.0), starFade * 0.85);
      }
      c = mix(c, vec3(0.012, 0.020, 0.048), uSpaceFade * smoothstep(0.0, 0.65, rd.y) * 0.88);
    }
  }

  // Distance atmospheric haze + Layer 5 (Low Valley Mist / Cloud Abyss Fog / Volcanic Heat Haze!)
  if (tl > 0.0 || tc > 0.0) {
    float py = ro.y + rd.y * hitDistGrid;
    float f = 1.0 - exp(-pow(max(hitDistGrid - 120.0, 0.0) / (isStormWorld ? 580.0 : 720.0), 1.3));
    float valleyScale = isCloudWorld ? 0.34 : (uEmissiveWater > 0.5 ? 0.42 : (isStormWorld ? 0.36 : 0.28));
    f += (1.0 - f) * valleyScale * smoothstep(55.0, 480.0, hitDistGrid) * exp(-max(py, 0.0) * 0.032);
    f = mix(f, 1.0, smoothstep(1050.0, TMAX, hitDistGrid));
    vec3 mistCol = isCloudWorld
      ? cloudAbyssColor(rd)
      : (uEmissiveWater > 0.5 ? mix(hazeCol(rd), vec3(0.92, 0.18, 0.08), 0.46) : hazeCol(rd));
    if (isStormWorld && uLightning > 0.01) mistCol += vec3(0.36, 0.54, 0.86) * uLightning * 0.42;
    c = mix(c, mistCol, shelf(f, 8.0, B));
  }

  // Composite Seamless Multi-Level High Atmospheric Cirrus Strata (exact dyadic frequencies -> ZERO jumps!)
  float maxL = min(hitDistGrid, 1420.0);
  float l0bY = 56.0;
  float l0Y = 92.0;
  float l0cY = 148.0;
  float l3Y = isStormWorld ? 204.0 : (isCloudWorld ? 236.0 : 226.0);
  float l2Y = isStormWorld ? 286.0 : (isCloudWorld ? 312.0 : 304.0);
  float l1Y = isStormWorld ? 366.0 : (isCloudWorld ? 392.0 : 384.0);
  vec4 L0b = isCloudWorld ? evalCloudLayer(ro, rd, l0bY, 0.015625, 0.44, 0.62, 0.34, maxL, B) : vec4(0.0);
  vec4 L0  = isCloudWorld ? evalCloudLayer(ro, rd, l0Y, 0.0078125, 0.50, 0.46, 0.52, maxL, B) : vec4(0.0);
  vec4 L0c = isCloudWorld ? evalCloudLayer(ro, rd, l0cY, 0.0078125, 0.58, 0.30, 0.68, maxL, B) : vec4(0.0);
  float stormCov = isStormWorld ? 0.42 : 0.54;
  vec4 L3 = evalCloudLayer(ro, rd, l3Y, 0.015625, stormCov, isStormWorld ? 0.62 : 0.44, isStormWorld ? 0.90 : 0.55, maxL, B);
  vec4 L2 = evalCloudLayer(ro, rd, l2Y, 0.0078125, stormCov + 0.05, isStormWorld ? 0.54 : 0.36, isStormWorld ? 1.15 : 0.78, maxL, B);
  vec4 L1 = evalCloudLayer(ro, rd, l1Y, 0.00390625, stormCov + 0.09, isStormWorld ? 0.40 : 0.28, isStormWorld ? 1.40 : 1.05, maxL, B);
  if (isStormWorld && uLightning > 0.01) {
    vec3 lFlash = vec3(0.45, 0.65, 0.96) * uLightning * 0.55;
    L3.rgb += lFlash;
    L2.rgb += lFlash * 0.85;
    L1.rgb += lFlash * 0.70;
  }

  if (ro.y < l0bY) {
    if (L1.a > 0.01) c = mix(c, L1.rgb, L1.a * (1.0 - uSpaceFade * 0.6));
    if (L2.a > 0.01) c = mix(c, L2.rgb, L2.a * (1.0 - uSpaceFade * 0.5));
    if (L3.a > 0.01) c = mix(c, L3.rgb, L3.a);
    if (L0c.a > 0.01) c = mix(c, L0c.rgb, L0c.a);
    if (L0.a > 0.01) c = mix(c, L0.rgb, L0.a);
    if (L0b.a > 0.01) c = mix(c, L0b.rgb, L0b.a);
  } else if (ro.y < l0Y) {
    if (L0b.a > 0.01) c = mix(c, L0b.rgb, L0b.a);
    if (L1.a > 0.01) c = mix(c, L1.rgb, L1.a * (1.0 - uSpaceFade * 0.6));
    if (L2.a > 0.01) c = mix(c, L2.rgb, L2.a * (1.0 - uSpaceFade * 0.5));
    if (L3.a > 0.01) c = mix(c, L3.rgb, L3.a);
    if (L0c.a > 0.01) c = mix(c, L0c.rgb, L0c.a);
    if (L0.a > 0.01) c = mix(c, L0.rgb, L0.a);
  } else if (ro.y < l3Y) {
    if (L0b.a > 0.01) c = mix(c, L0b.rgb, L0b.a);
    if (L0.a > 0.01) c = mix(c, L0.rgb, L0.a);
    if (L0c.a > 0.01 && ro.y >= l0cY) c = mix(c, L0c.rgb, L0c.a);
    if (L1.a > 0.01) c = mix(c, L1.rgb, L1.a * (1.0 - uSpaceFade * 0.6));
    if (L2.a > 0.01) c = mix(c, L2.rgb, L2.a * (1.0 - uSpaceFade * 0.5));
    if (L3.a > 0.01) c = mix(c, L3.rgb, L3.a);
    if (L0c.a > 0.01 && ro.y < l0cY) c = mix(c, L0c.rgb, L0c.a);
  } else if (ro.y < l2Y) {
    if (L0b.a > 0.01) c = mix(c, L0b.rgb, L0b.a);
    if (L0.a > 0.01) c = mix(c, L0.rgb, L0.a);
    if (L0c.a > 0.01) c = mix(c, L0c.rgb, L0c.a);
    if (L1.a > 0.01) c = mix(c, L1.rgb, L1.a * (1.0 - uSpaceFade * 0.6));
    if (L3.a > 0.01) c = mix(c, L3.rgb, L3.a);
    if (L2.a > 0.01) c = mix(c, L2.rgb, L2.a * (1.0 - uSpaceFade * 0.4));
  } else {
    if (L0b.a > 0.01) c = mix(c, L0b.rgb, L0b.a);
    if (L0.a > 0.01) c = mix(c, L0.rgb, L0.a);
    if (L0c.a > 0.01) c = mix(c, L0c.rgb, L0c.a);
    if (L3.a > 0.01) c = mix(c, L3.rgb, L3.a);
    if (L2.a > 0.01) c = mix(c, L2.rgb, L2.a * (1.0 - uSpaceFade * 0.4));
    if (L1.a > 0.01) c = mix(c, L1.rgb, L1.a * (1.0 - uSpaceFade * 0.5));
  }

  // Nimbus perimeter wispy cloud tendrils & delicate atmospheric horizon mist!
  if (isCloudWorld) {
    float horBand = exp(-abs(rd.y - 0.02) * 8.5);
    float azA = atan(rd.z, rd.x);
    float wisp = N(vec2(azA * 2.2 + uTime * 0.015, rd.y * 14.0 + 3.7)) * 0.58
               + N(vec2(azA * 5.0 - uTime * 0.022, rd.y * 28.0 + 11.2)) * 0.42;
    float mistAmt = horBand * smoothstep(0.32, 0.82, wisp) * (0.28 + 0.22 * smoothstep(20.0, 260.0, hitDistGrid));
    vec3 wispCol = mix(uCloudR[2], uCloudR[3], smoothstep(0.25, 0.95, azim(rd)));
    c = mix(c, wispCol, shelf(mistAmt * (1.0 - uSpaceFade * 0.75), 5.0, B));
  }

  // Soft enveloping mist when diving deep inside Cloud Planet's lower cloud sea (y < 52 grid units)
  if (isCloudWorld && ro.y < 52.0) {
    float deepT = smoothstep(52.0, 16.0, ro.y);
    c = mix(c, cloudAbyssColor(rd), shelf(deepT * 0.52, 6.0, B));
  }

  // Entry/exit cloud mist veil — reaches 100% seamless opacity at uCloudVeil >= 0.96 matching SPACE_FS!
  if (uCloudVeil > 0.005) {
    vec2 cu = ndc * 1.45 + vec2(sin(uTime * 0.55) * 0.18, uTime * 1.25);
    float billow = N(cu * 1.7) * 0.55 + N(cu * 4.1 - uTime * 0.95) * 0.45;
    float solidWrap = smoothstep(0.76, 0.97, uCloudVeil);
    float cover = sat(max(solidWrap, shelf(uCloudVeil * (0.62 + 0.68 * billow), 8.0, B)));
    vec3 cCol = mix(uSkyR[2] * 0.86, uCloudR[3], shelf(billow, 4.0, B));
    c = mix(c, cCol, cover);
  }
  if (uReentryHeat > 0.01) {
    float edge = sat(length(ndc) * 0.95 - 0.24);
    float st = N(vec2(atan(ndc.y, ndc.x) * 10.0, length(ndc) * 4.5 - uTime * 10.0));
    c += vec3(1.0, 0.45, 0.1) * shelf(edge * st * uReentryHeat * 1.2, 4.0, B);
  }

  // Alpha = 0.25 for terrain, volumetric clouds, or thick cloud layers so sun flare is occluded pixel-exactly!
  float cloudCover = max(L0.a * 0.9, max(L3.a, max(L2.a * 0.85, L1.a * 0.6)));
  float cloudThresh = isStormWorld ? 0.30 : 0.42;
  float occAlpha = (tl > 0.0 || tc > 0.0 || cloudCover > cloudThresh || uCloudVeil > 0.55) ? 0.25 : 0.0;
  outColor = vec4(c, occAlpha);
  if (hitDistGrid < 1e8) {
    float zCam = (hitDistGrid * SCALE) * max(0.05, dot(rd, uCamMat[2]));
    gl_FragDepth = clamp(1.0 - 0.35 / max(0.35, zCam), 0.0, 1.0);
  } else {
    gl_FragDepth = 1.0;
  }
}
`;

// ----------------------------------------------------------------------------
// 3. Scrapjaw-Level 3D Mesh Shader (Internal Panel Creases + Hull Plasma Heat!)
// ----------------------------------------------------------------------------
export const MESH_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aMode;
layout(location = 4) in float aTag;

layout(location = 5) in vec4 aInstPosScale;
layout(location = 6) in vec2 aInstRotTint;

uniform float uInstanced;
uniform vec3 uObjRelPos;
uniform mat3 uObjBasis;
uniform float uObjScale;

out vec3 vRelPos;
out vec3 vLocalPos;
out vec3 vNorm;
flat out vec3 vColor;
flat out float vMode;
flat out float vTag;

void main() {
  vec3 wp;
  vec3 wn;
  vLocalPos = aPos;
  if (uInstanced > 0.5) {
    float cy = cos(aInstRotTint.x), sy = sin(aInstRotTint.x);
    vec3 rp = vec3(aPos.x * cy - aPos.z * sy, aPos.y, aPos.x * sy + aPos.z * cy);
    vec3 rn = vec3(aNorm.x * cy - aNorm.z * sy, aNorm.y, aNorm.x * sy + aNorm.z * cy);
    wp = aInstPosScale.xyz + rp * aInstPosScale.w;
    wn = rn;
    vColor = aColor * (0.86 + 0.28 * aInstRotTint.y);
  } else {
    wp = uObjRelPos + uObjBasis * (aPos * uObjScale);
    wn = normalize(uObjBasis * aNorm);
    vColor = aColor;
  }
  vRelPos = wp;
  vNorm = wn;
  vMode = aMode;
  vTag = aTag;
  gl_Position = projectRel(wp);
}
`;

export const MESH_FS = `
uniform float uUseTag;        // 1 for player ship (writes aTag to alpha for 1px outer & inner creases!)
uniform float uReentryHeat;   // 0..1 blazing hull plasma on nose & leading wing edges!
uniform float uCharred;       // 0..1 glowing scorched debris edges during ship breakup!
uniform vec3 uFogColor;
uniform float uFogStart;
uniform float uFogEnd;
uniform float uFadeDist;
uniform vec3 uTintOverride;

in vec3 vRelPos;
in vec3 vLocalPos;
in vec3 vNorm;
flat in vec3 vColor;
flat in float vMode;
flat in float vTag;

out vec4 outColor;

void main() {
  float d = bayer(gl_FragCoord.xy);
  float dist = length(vRelPos);
  if (uFadeDist > 0.0 && dist > uFadeDist + d * 110.0) discard;

  vec3 norm = length(vNorm) > 1e-5 ? normalize(vNorm) : vec3(0.0, 1.0, 0.0);
  vec3 n = dot(norm, -vRelPos) < 0.0 ? -norm : norm;
  vec3 viewDir = normalize(-vRelPos);
  vec3 c;

  if (vMode > 2.5) {
    // Glossy canopy glass with bright sun glint (Dusk Sim + Scrapjaw!)
    vec3 refl = reflect(-viewDir, n);
    float spec = dot(refl, uSunDir);
    float k = dot(n, uSunDir) * 0.7 + n.y * 0.3;
    c = spec > 0.74 ? vec3(1.0, 0.94, 0.74) : k > 0.15 ? vColor * 1.15 : vColor * 0.42;
  } else if (vMode > 1.5) {
    float pulse = 0.74 + 0.26 * sin(uTime * 6.5);
    vec3 em = length(uTintOverride) > 0.01 ? uTintOverride : vColor;
    c = em * pulse * 1.22;
  } else if (vMode > 0.5) {
    c = length(uTintOverride) > 0.01 ? uTintOverride : vColor;
  } else {
    float ndl = dot(n, uSunDir);
    float key = ndl * 0.76 + n.y * 0.24;
    float stepLit = shelf(key * 0.56 + 0.44, 4.0, d);
    c = vColor * mix(vec3(0.22, 0.28, 0.42), uSunColor * 1.22, stepLit);
    // Subtle Scrapjaw-style metallic specular & edge micro-wear on ship plates
    if (uUseTag > 0.5) {
      float shine = dot(reflect(-viewDir, n), uSunDir);
      if (shine > 0.78) c = mix(c, vec3(1.0, 0.9, 0.64), shine > 0.92 ? 0.78 : 0.36);
      float nick = hash21(floor(vLocalPos.xz * 5.2 + vLocalPos.y * 3.7));
      if (nick > 0.982) c *= 0.62;
    }
  }

  // Real 3D Hull Atmospheric Re-entry Plasma Heating along nose & wing leading edges!
  if (uReentryHeat > 0.01 && uUseTag > 0.5) {
    float noseLead = sat((vLocalPos.z + 1.2) / 5.5);
    float edgeLead = sat(abs(vLocalPos.x) * 0.18) * sat((vLocalPos.z + 2.2) / 3.0);
    float flow = N(vec2(vLocalPos.x * 1.8, vLocalPos.z * 2.4 - uTime * 14.0));
    float heat = sat((noseLead * 1.1 + edgeLead * 0.75) * uReentryHeat * (0.65 + 0.65 * flow));
    if (heat > 0.12) {
      vec3 plasma = ramp4(vec3(0.75, 0.16, 0.04), vec3(1.0, 0.42, 0.06), vec3(1.0, 0.82, 0.24), vec3(1.0, 0.98, 0.88), heat, d);
      c = mix(c, plasma, shelf(heat * 0.95, 4.0, d));
    }
  }

  // Scorched burning metal glow on shattered ship breakup debris!
  if (uCharred > 0.01) {
    float ember = N(vLocalPos.xz * 3.2 + vLocalPos.y * 2.5 + uTime * 0.8);
    c = mix(c * 0.48, vec3(1.0, 0.42, 0.08), shelf(uCharred * ember * 1.1, 3.0, d));
  }

  if (uFogEnd > uFogStart) {
    float fog = shelf(smoothstep(uFogStart, uFogEnd, dist), 6.0, d);
    c = mix(c, uFogColor, fog);
  }

  // Tagged meshes keep vTag >= 0.5 (1px outline + sun occlusion); fallback/untagged meshes write 0.25 (sun occlusion only!)
  outColor = vec4(c, (uUseTag > 0.5 && vTag > 0.05) ? vTag : 0.25);
}
`;

// ----------------------------------------------------------------------------
// 4. Local Soft Mist Pockets (Asteroid Belts & Station Perimeters — No Stripes!)
// ----------------------------------------------------------------------------
export const SPACE_CLOUD_VS = `
layout(location = 0) in vec4 aPosRad;   // xyz = camera-relative pos, w = radius
layout(location = 1) in vec4 aColSeed;  // rgb = tint, a = seed

out vec2 vUv;
out vec3 vSampleDir;
flat out vec3 vCol;
flat out float vSeed;
flat out float vDist;

void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vUv = q;
  vCol = aColSeed.rgb;
  vSeed = aColSeed.a;
  vDist = length(aPosRad.xyz);
  vec3 off = (uCamMat[0] * q.x + uCamMat[1] * q.y) * aPosRad.w;
  vec3 wp = aPosRad.xyz + off;
  // World-space offset direction prevents clouds from spinning like flat stickers during Q/E roll!
  vSampleDir = off / max(1.0, aPosRad.w);
  gl_Position = projectRel(wp);
}
`;

export const SPACE_CLOUD_FS = `
uniform vec3 uAtmosHorizon;
uniform vec3 uDustTint;
uniform float uShipSpeed;

in vec2 vUv;
in vec3 vSampleDir;
flat in vec3 vCol;
flat in float vSeed;
flat in float vDist;

out vec4 outColor;

void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  // Smooth fade when flying through + gentle distance fade (zero hard clipping or striped cards!)
  float prox = smoothstep(95.0, 440.0, vDist) * (1.0 - smoothstep(14000.0, 28000.0, vDist));
  if (prox < 0.01) discard;
  float speedBias = clamp(uShipSpeed, 0.0, 1.5);
  vec3 p = vSampleDir * vec3(1.85, 1.85, 1.85 + speedBias * 0.35)
         + vec3(vSeed * 1.37, vSeed * 0.73, vSeed * 2.11)
         + vec3(uTime * (0.015 + speedBias * 0.012), -uTime * 0.008, 0.0);
  float wisp = noise3(p) * 0.62 + noise3(p * 2.3 + 4.7) * 0.38;
  float edge = 1.0 - r * r;
  float falloff = edge * edge;
  float coreMask = smoothstep(0.65, 0.0, r);
  float rimMask = smoothstep(0.25, 0.92, r) * (1.0 - coreMask * 0.5);
  float alpha = falloff * smoothstep(0.22, 0.88, wisp) * prox * (0.21 + 0.03 * speedBias);
  if (alpha < 0.004) discard;
  vec3 rimAcc = dot(uAtmosHorizon, uAtmosHorizon) > 1e-6 ? uAtmosHorizon : (vCol * 1.12 + uSunColor * 0.14);
  vec3 coreAcc = dot(uDustTint, uDustTint) > 1e-6 ? mix(vCol * 1.10, uDustTint, 0.32) : (vCol * 1.15);
  vec3 baseGrad = mix(vCol * 0.56, coreAcc + uSunColor * 0.14, sat(wisp * 0.82 + coreMask * 0.36));
  vec3 lit = mix(baseGrad, mix(baseGrad, rimAcc, 0.48), rimMask * 0.55);
  // Keep atmospheric cloud luminance smoothly inside linear range prior to POST_FS
  lit = lit / (vec3(1.0) + max(lit - vec3(0.85), vec3(0.0)) * 0.35);
  outColor = vec4(lit, clamp(alpha, 0.0, 0.24));
}
`;

// ----------------------------------------------------------------------------
// 5. Real 3D Volumetric Ion Plume Shader (Dusk Sim style Mach Diamonds + Core)
// ----------------------------------------------------------------------------
export const PLUME_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aMode;

uniform vec3 uPlumePos;
uniform mat3 uPlumeBasis;
uniform vec3 uPlumeScale; // [radX, radY, length]

out vec3 vLocal;
out vec3 vRelPos;
out vec3 vNorm;
flat out float vMode;

void main() {
  vec3 sc = aPos * uPlumeScale;
  vec3 wp = uPlumePos + uPlumeBasis * sc;
  vLocal = aPos;
  vRelPos = wp;
  vNorm = normalize(uPlumeBasis * aNorm);
  vMode = aMode;
  gl_Position = projectRel(wp);
}
`;

export const PLUME_FS = `
uniform vec3 uPlumeColor;
uniform vec3 uPlumeCore;
uniform float uPlumeIntensity;

in vec3 vLocal;
in vec3 vRelPos;
in vec3 vNorm;
flat in float vMode;

out vec4 outColor;

void main() {
  float B = bayer(gl_FragCoord.xy);
  float z = clamp(-vLocal.z, 0.0, 1.0);
  vec3 viewDir = normalize(-vRelPos);
  float fres = pow(abs(dot(normalize(vNorm), viewDir)), 0.65);
  float shock = 0.5 + 0.5 * sin(z * 20.0 - uTime * 42.0);
  if (vMode > 0.5) {
    float k = (1.0 - z / 0.62) * (0.72 + 0.28 * shock) * uPlumeIntensity;
    if (k * 1.45 < B) discard;
    vec3 col = mix(uPlumeColor, uPlumeCore, smoothstep(0.0, 0.7, 1.0 - z));
    outColor = vec4(col, clamp(k * 0.92, 0.0, 0.95));
  } else {
    float k = (1.0 - z) * fres * (0.78 + 0.22 * shock) * uPlumeIntensity;
    if (k * 1.15 < B * 0.85) discard;
    vec3 col = mix(uPlumeColor * 0.55, uPlumeColor * 1.35, 1.0 - z);
    outColor = vec4(col, clamp(k * 0.56, 0.0, 0.65));
  }
}
`;

// ----------------------------------------------------------------------------
// 6. Dusk-Sim Instanced Pixel Particles (Missile Smoke, Fireballs, Shock Rings, Sparks)
// ----------------------------------------------------------------------------
export const PART_VS = `
layout(location = 0) in vec4 aPosSize;  // xyz = cam-rel pos, w = world radius
layout(location = 1) in vec4 aMeta;     // x = type (0 smoke, 1 fire, 2 soot, 3 spark, 4 ring), y = lifeT (0..1), z = seed, w = extra

out vec2 vUv;
flat out vec4 vMeta;

void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vUv = q;
  vMeta = aMeta;
  vec3 wp = aPosSize.xyz + (uCamMat[0] * q.x + uCamMat[1] * q.y) * aPosSize.w;
  gl_Position = projectRel(wp);
}
`;

export const PART_FS = `
in vec2 vUv;
flat in vec4 vMeta;

out vec4 outColor;

void main() {
  float B = bayer(gl_FragCoord.xy);
  float r = length(vUv);
  float L = vMeta.y;
  float seed = vMeta.z;
  int ty = int(vMeta.x + 0.5);

  if (ty == 8) {
    // Drifting dark volcanic ash flake with subtle glowing cinder rim (Caldera / Pyra!)
    if (r > 0.78) discard;
    float fade = sin(clamp(L, 0.0, 1.0) * PI);
    float core = 1.0 - r / 0.78;
    float alpha = fade * (0.35 + 0.65 * core) * 0.72;
    if (alpha < B * 0.45) discard;
    vec3 ashCol = mix(vec3(0.24, 0.14, 0.13), vec3(0.78, 0.26, 0.10), step(0.68, fract(seed * 19.7)) * (1.0 - L));
    outColor = vec4(ashCol, clamp(alpha, 0.16, 0.76));
    return;
  }
  if (ty == 7) {
    // Ocean sea-spray & Dusk-Sim tall water splash mist burst!
    if (r > 0.90 || B < L * 1.12) discard;
    float core = 1.0 - r / 0.90;
    float alpha = core * (1.0 - L * 0.85) * 0.86;
    if (alpha < B * 0.48) discard;
    vec3 c = mix(vec3(0.52, 0.74, 0.84), vec3(0.95, 0.99, 1.0), clamp(core * 1.25, 0.0, 1.0));
    outColor = vec4(c, clamp(alpha, 0.18, 0.92));
    return;
  }
  if (ty == 6) {
    // Delicate warm drifting volcanic ember / glowing ash cinder (soft, subtle, non-blinding!)
    if (r > 0.80) discard;
    float fade = sin(clamp(L, 0.0, 1.0) * PI);
    float core = 1.0 - r / 0.80;
    core = core * core;
    float alpha = fade * core * 0.58;
    if (alpha < B * 0.42) discard;
    vec3 c = mix(vec3(0.94, 0.46, 0.12), vec3(0.54, 0.14, 0.06), L * 0.85 + r * 0.25);
    outColor = vec4(c, clamp(alpha, 0.12, 0.56));
    return;
  }
  if (ty == 5) {
    // Expanding cyan Pulse Telemetry Scanner Ring ([V]!)
    float ringR = 0.90;
    float w = 0.075 * (1.0 - L * 0.45);
    if (abs(r - ringR) > w || B < L * 0.88) discard;
    outColor = vec4(mix(vec3(0.42, 0.92, 1.0), vec3(0.94, 0.99, 1.0), 1.0 - L), (1.0 - L) * 0.86);
    return;
  }
  if (ty == 4) {
    // Expanding white-gold shockwave ring!
    float ringR = 0.88;
    float w = 0.09 * (1.0 - L * 0.65);
    if (abs(r - ringR) > w || B < L * 0.95) discard;
    outColor = vec4(mix(vec3(1.0, 0.96, 0.85), vec3(1.0, 0.72, 0.34), L), (1.0 - L) * 0.92);
    return;
  }
  if (ty == 3) {
    // Hot flying explosion spark
    if (r > 0.72 || (L > 0.65 && B > 0.5)) discard;
    vec3 c = L < 0.35 ? vec3(1.0, 0.98, 0.82) : L < 0.7 ? vec3(1.0, 0.55, 0.14) : vec3(0.82, 0.20, 0.08);
    outColor = vec4(c, 0.95);
    return;
  }

  // Organic scalloped pixel puff silhouette (Dusk Sim style!)
  float ang = atan(vUv.y, vUv.x) + seed * 6.283;
  float edge = r + 0.12 * sin(ang * 3.0 + seed * 37.0) + 0.07 * sin(ang * 6.0 + seed * 83.0);
  if (edge > 0.92) discard;
  float shade = 0.55 + 0.45 * dot(vUv, vec2(0.55, 0.78)) + (0.45 - 0.45 * r);

  if (ty == 1) {
    // Blazing fireball cooling into soot!
    float q = L * 1.2 + r * 0.38 - shade * 0.14;
    if (L > 0.70 && B < (L - 0.70) * 3.3) discard;
    vec3 c = q < 0.30 ? vec3(1.0, 0.99, 0.92)
           : q < 0.52 ? vec3(1.0, 0.82, 0.32)
           : q < 0.76 ? vec3(0.98, 0.44, 0.10)
           : q < 0.98 ? vec3(0.56, 0.15, 0.08)
           : vec3(0.18, 0.17, 0.21);
    outColor = vec4(c, 0.95);
  } else if (ty == 2) {
    // Lingering dark explosion soot
    if (B < (L - 0.30) * 1.45) discard;
    vec3 c = shade > 0.72 ? vec3(0.36, 0.33, 0.38) : shade > 0.42 ? vec3(0.22, 0.21, 0.26) : vec3(0.12, 0.12, 0.16);
    outColor = vec4(c, 0.85);
  } else {
    // Missile billowing white/silver rocket smoke trail!
    if (B < (L - 0.20) * 1.25) discard;
    vec3 c = shade > 0.70 ? vec3(0.92, 0.95, 0.98) : shade > 0.42 ? vec3(0.70, 0.76, 0.84) : vec3(0.45, 0.52, 0.62);
    outColor = vec4(c, 0.82);
  }
}
`;

// ----------------------------------------------------------------------------
// 7. Additive FX (Plasma Bolts, Ion Contrails, Bow Shock, Speed Streaks)
// ----------------------------------------------------------------------------
export const FX_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aCol;
layout(location = 2) in float aAlpha;

out vec3 vCol;
out float vAlpha;

void main() {
  vCol = aCol;
  vAlpha = aAlpha;
  gl_Position = projectRel(aPos);
}
`;

export const FX_FS = `
in vec3 vCol;
in float vAlpha;
out vec4 outColor;

void main() {
  if (vAlpha < 0.01) discard;
  outColor = vec4(vCol, vAlpha);
}
`;

// ----------------------------------------------------------------------------
// 6. Post-Process (Scrapjaw 1px Outer Outline + Internal Panel Creases + RGB555)
// ----------------------------------------------------------------------------
export const POST_FS = `
uniform sampler2D uScene;
uniform vec4 uThruster[2];
uniform vec4 uSunFlare;   // xy = sun screen px, z = core glow strength, w = visible (0..1)
uniform float uSwarmGlitch; // 0..1 Lem-style Swarm electromagnetic interference!
uniform float uCruise;      // 0..1 EVERSPACE 2 Cruise Drive gravitational peripheral warp!
uniform float uBoost;
uniform float uFlash;
uniform float uDamageFlash;
uniform float uReentryHeat;
uniform vec4 uShipRimBounds; // xy = ship screen px, z = radius px, w = allowReentryRim
uniform int uPostMode;       // 0 = RGB555 (bayer4/bayer8), 1 = Yliluoma 8x8 LUT, 2 = Knoll 4x4 LUT
uniform sampler2D uDitherLut;
uniform vec3 uPalette[32];

out vec4 finalPixel;

float halo(vec4 spot) {
  if (spot.w < 0.005) return 0.0;
  vec2 a = (gl_FragCoord.xy - spot.xy) * spot.z;
  float q = dot(a, a);
  if (q > 1.0) return 0.0;
  float v = max(0.0, 1.0 - sqrt(q));
  if (uDitherMode >= 2) return v * v * spot.w;
  return floor(v * v * 7.0 + 0.5 + (bayer(gl_FragCoord.xy) - 0.5) * 0.5) * spot.w / 7.0;
}

void main() {
  ivec2 i = ivec2(gl_FragCoord.xy);
  ivec2 hi = ivec2(uSize) - 1;
  float B = bayer(gl_FragCoord.xy);

  // Subtle Swarm Electromagnetic Scanline Interference (Lem-style sensor disruption!)
  ivec2 sampleI = i;
  if (uSwarmGlitch > 0.01) {
    float band = hash21(vec2(floor(gl_FragCoord.y * 0.25), floor(uTime * 18.0)));
    if (band > 1.0 - uSwarmGlitch * 0.42) {
      int shift = int((band - 0.5) * 14.0 * uSwarmGlitch);
      sampleI.x = clamp(i.x + shift, 0, hi.x);
    }
  }

  // EVERSPACE 2 Cruise Drive: gentle peripheral gravitational warp + chromatic speed fringe
  // (Center stays 100% crisp & undistorted so ship never wobbles or shrinks!)
  vec2 uvCenter = (gl_FragCoord.xy / max(vec2(1.0), uSize)) - 0.5;
  float rCenter = length(uvCenter);
  float cruiseEdge = uCruise > 0.01 ? smoothstep(0.24, 0.72, rCenter) * uCruise : 0.0;
  ivec2 warpI = sampleI;
  if (cruiseEdge > 0.004) {
    vec2 dirU = uvCenter / max(0.001, rCenter);
    float ripple = 1.0 + 0.16 * sin(rCenter * 18.0 - uTime * 15.0);
    ivec2 shiftP = ivec2(round(-dirU * cruiseEdge * 7.5 * ripple));
    warpI = clamp(sampleI + shiftP, ivec2(0), hi);
  }

  vec4 c = texelFetch(uScene, warpI, 0);
  if (cruiseEdge > 0.01) {
    vec2 dirU = uvCenter / max(0.001, rCenter);
    ivec2 caOff = ivec2(round(dirU * (1.0 + cruiseEdge * 2.4)));
    float rC = texelFetch(uScene, clamp(warpI + caOff, ivec2(0), hi), 0).r;
    float bC = texelFetch(uScene, clamp(warpI - caOff, ivec2(0), hi), 0).b;
    c.r = mix(c.r, rC, cruiseEdge * 0.52);
    c.b = mix(c.b, bC, cruiseEdge * 0.52);
    // Delicate cyan-gold gravitational slipstream ripples flowing past viewport edges
    float ang = atan(uvCenter.y, uvCenter.x);
    float wave = N(vec2(ang * 9.0, rCenter * 5.2 - uTime * 10.5)) * 0.62
               + N(vec2(ang * 19.0 + 3.1, rCenter * 9.0 - uTime * 16.0)) * 0.38;
    float ribbon = smoothstep(0.58, 0.90, wave) * cruiseEdge;
    vec3 streamCol = mix(vec3(0.32, 0.82, 1.0), vec3(1.0, 0.84, 0.44), smoothstep(0.72, 0.92, wave));
    c.rgb += streamCol * shelf(ribbon * 0.24, 4.0, B);
  }

  if (uSwarmGlitch > 0.02) {
    float ca = uSwarmGlitch * 2.5;
    float rCh = texelFetch(uScene, clamp(sampleI + ivec2(int(ca), 0), ivec2(0), hi), 0).r;
    float bCh = texelFetch(uScene, clamp(sampleI - ivec2(int(ca), 0), ivec2(0), hi), 0).b;
    c.r = mix(c.r, rCh, 0.55);
    c.b = mix(c.b, bCh, 0.55);
    float snow = hash21(gl_FragCoord.xy + vec2(uTime * 97.0, uTime * 31.0));
    if (snow > 0.965 - uSwarmGlitch * 0.05) c.rgb = mix(c.rgb, vec3(0.75, 0.85, 1.0), uSwarmGlitch * 0.45);
  }

  ivec2 X = ivec2(1, 0), Y = ivec2(0, 1);
  float l = texelFetch(uScene, clamp(warpI - X, ivec2(0), hi), 0).a;
  float r = texelFetch(uScene, clamp(warpI + X, ivec2(0), hi), 0).a;
  float b = texelFetch(uScene, clamp(warpI - Y, ivec2(0), hi), 0).a;
  float t = texelFetch(uScene, clamp(warpI + Y, ivec2(0), hi), 0).a;

  // Scrapjaw-style 1px outer silhouette + crisp internal sub-assembly crease lines + rim light!
  // Uses max(...) >= 0.5 so 0.25 sun-occluders (planets/stations/terrain) NEVER trigger ship outlines!
  if (c.a < 0.5) {
    if (max(max(l, r), max(t, b)) >= 0.5) c.rgb = vec3(0.02, 0.024, 0.045);
  } else {
    float front = max(max(l, r), max(b, t));
    if (front > c.a + 0.075 && max(c.r, max(c.g, c.b)) < 0.85) c.rgb *= 0.44;
    float inShipRim = (uShipRimBounds.w > 0.5 && length(gl_FragCoord.xy - uShipRimBounds.xy) <= uShipRimBounds.z) ? 1.0 : 0.0;
    float rimHeat = uReentryHeat * inShipRim;
    if (t < 0.5 && b >= 0.5) c.rgb = mix(c.rgb, mix(vec3(1.0, 0.89, 0.58), vec3(1.0, 0.58, 0.2), rimHeat), 0.64);
    else if (l < 0.5 && r >= 0.5) c.rgb = mix(c.rgb, vec3(0.55, 0.88, 1.0), 0.42);
    else if (b < 0.5 && t >= 0.5) c.rgb *= vec3(0.66, 0.68, 0.78);
  }

  // Cinematic Anamorphic Sun Lens Flare with 9-tap PIXEL-EXACT Occlusion!
  // Automatically hides behind ship wings/hull, stations, freighters, asteroids, planets, mountains & thick clouds!
  if (uSunFlare.w > 0.01) {
    vec2 sp = uSunFlare.xy;
    float flareStr = clamp(uSunFlare.z, 0.0, 1.0);
    ivec2 spi = clamp(ivec2(round(sp)), ivec2(0), hi);
    float sunVis = 0.0;
    sunVis += step(texelFetch(uScene, spi, 0).a, 0.12) * 2.0;
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(3, 0), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(-3, 0), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(0, 3), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(0, -3), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(5, 5), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(-5, 5), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(5, -5), ivec2(0), hi), 0).a, 0.12);
    sunVis += step(texelFetch(uScene, clamp(spi + ivec2(-5, -5), ivec2(0), hi), 0).a, 0.12);
    float vis = uSunFlare.w * (sunVis / 10.0);

    if (vis > 0.01) {
      vec2 center = uSize * 0.5;
      vec2 dSun = (gl_FragCoord.xy - sp) / max(1.0, uSize.y);
      float dist = length(dSun);

      float edgeDist = min(min(sp.x, uSize.x - sp.x), min(sp.y, uSize.y - sp.y));
      float ghostVis = vis * flareStr * smoothstep(-0.14 * uSize.y, 0.04 * uSize.y, edgeDist);

      // 1. Soft atmospheric sun bloom + wide horizontal anamorphic lens streak
      float bloom = exp(-dist * mix(3.4, 4.4, flareStr)) * 0.42 * mix(0.55, 1.0, flareStr);
      float streak = exp(-abs(dSun.y) * 58.0) * exp(-abs(dSun.x) * 2.15) * 0.62 * flareStr;
      // 2. Delicate diagonal star diffraction rays
      float diag1 = exp(-abs(dSun.x * 0.86 - dSun.y * 0.50) * 65.0) * exp(-dist * 6.5) * 0.22 * flareStr;
      float diag2 = exp(-abs(dSun.x * 0.86 + dSun.y * 0.50) * 65.0) * exp(-dist * 6.5) * 0.22 * flareStr;
      vec3 flare = uSunColor * shelf((bloom + streak + diag1 + diag2) * vis, 8.0, B);
      flare += vec3(0.45, 0.78, 1.0) * shelf(streak * 0.48 * vis, 6.0, B);

      // 3. Chromatic iris bokeh ghosts marching across the lens axis!
      if (ghostVis > 0.01) {
        vec2 axis = center - sp;
        vec2 uvG1 = (gl_FragCoord.xy - (sp + axis * 0.52)) / max(1.0, uSize.y);
        vec2 uvG2 = (gl_FragCoord.xy - (sp + axis * 1.18)) / max(1.0, uSize.y);
        vec2 uvG3 = (gl_FragCoord.xy - (sp + axis * 1.56)) / max(1.0, uSize.y);
        float g1 = smoothstep(0.055, 0.042, length(uvG1)) * 0.16;
        float g2 = exp(-abs(length(uvG2) - 0.078) * 95.0) * 0.24;
        float g3 = smoothstep(0.036, 0.018, length(uvG3)) * 0.20;
        flare += vec3(1.0, 0.74, 0.36) * shelf(g1 * ghostVis, 4.0, B);
        flare += vec3(0.44, 0.86, 1.0) * shelf(g2 * ghostVis, 4.0, B);
        flare += vec3(0.95, 0.56, 0.72) * shelf(g3 * ghostVis, 4.0, B);
      }

      c.rgb += flare * (1.0 - c.rgb * 0.35);
    }
  }

  // Twin turbine glow halos
  vec3 jetCol = mix(vec3(0.32, 0.78, 1.0), vec3(1.0, 0.82, 0.34), uBoost);
  float glow = halo(uThruster[0]) + halo(uThruster[1]);
  c.rgb += jetCol * glow * (1.0 - c.rgb * 0.45);

  if (uFlash > 0.005) c.rgb = mix(c.rgb, vec3(0.94, 0.99, 1.0), sat(uFlash));

  if (uDamageFlash > 0.005) {
    vec2 uv = gl_FragCoord.xy / max(vec2(1.0), uSize) - 0.5;
    float vig = smoothstep(0.24, 0.68, length(uv));
    c.rgb = mix(c.rgb, vec3(0.96, 0.22, 0.14), vig * uDamageFlash * 0.65);
  }

  // Final Quantization / Palette Dithering Pass (60 FPS single-fetch LUT!)
  vec3 colOut = clamp(c.rgb, 0.0, 1.0);
  if (uPostMode == 1) {
    // Joel Yliluoma Algorithm 1 (8x8 Bayer) via cached 32x32x32 -> 1024x32 LUT
    ivec3 q = ivec3(floor(colOut * 31.0 + 0.5));
    vec4 lut = texelFetch(uDitherLut, ivec2(q.b * 32 + q.r, q.g), 0);
    int i1 = clamp(int(lut.r * 255.0 + 0.5), 0, 31);
    int i2 = clamp(int(lut.g * 255.0 + 0.5), 0, 31);
    float ratio = lut.b;
    finalPixel = vec4(ratio > bayer8(gl_FragCoord.xy) ? uPalette[i2] : uPalette[i1], 1.0);
  } else if (uPostMode == 2) {
    // Thomas Knoll Pattern Dithering (4x4, 16 luma-sorted candidates) via cached 24x24x24 -> 576x96 LUT
    ivec3 q = ivec3(floor(colOut * 23.0 + 0.5));
    int slot = bayer4Slot(gl_FragCoord.xy);
    int row = slot >> 2;
    int ch = slot & 3;
    vec4 lut = texelFetch(uDitherLut, ivec2(q.b * 24 + q.r, q.g * 4 + row), 0);
    float fIdx = ch == 0 ? lut.r : ch == 1 ? lut.g : ch == 2 ? lut.b : lut.a;
    int pi = clamp(int(fIdx * 255.0 + 0.5), 0, 31);
    finalPixel = vec4(uPalette[pi], 1.0);
  } else {
    // Native RGB555 32-level posterisation pass (bit-for-bit original for bayer4 & bayer8!)
    finalPixel = vec4(floor(colOut * 31.0 + 0.5) / 31.0, 1.0);
  }
}
`;

// ----------------------------------------------------------------------------
// 7. Native WebGL 2 Textured GLB PBR-Retro Shader (Fighter, Gangut, Hangar, 3D Wasp Cockpit!)
// ----------------------------------------------------------------------------
export const GLB_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec2 aUv;

uniform vec3 uObjRelPos;
uniform mat3 uObjBasis;
uniform float uObjScale;
uniform float uNearPlane; // 0.35 for world objects, 0.045 for close 3D cockpit interior!
uniform vec3 uPartPivot;
uniform mat3 uPartRot;
uniform vec3 uPartOffset;

out vec3 vRelPos;
out vec3 vLocalPos;
out vec3 vNorm;
out vec2 vUv;

void main() {
  vec3 lp = uPartPivot + uPartRot * (aPos - uPartPivot) + uPartOffset;
  vec3 ln = uPartRot * aNorm;
  vLocalPos = lp;
  vec3 wp = uObjRelPos + uObjBasis * (lp * uObjScale);
  vRelPos = wp;
  vNorm = normalize(uObjBasis * ln);
  vUv = aUv;
  vec3 v = vec3(dot(wp, uCamMat[0]), dot(wp, uCamMat[1]), dot(wp, uCamMat[2]));
  float aspect = uSize.y / max(1.0, uSize.x);
  float nearP = max(0.02, uNearPlane);
  gl_Position = vec4(v.x * uFocal * 2.0 * aspect, v.y * uFocal * 2.0 + (1.0 - uCy * 2.0) * v.z, v.z - 2.0 * nearP, v.z);
}
`;

export const GLB_FS = `
uniform vec3 uObjRelPos;
uniform sampler2D uBaseTex;
uniform sampler2D uEmissiveTex;
uniform float uHasBaseTex;
uniform float uHasEmissiveTex;
uniform vec4 uBaseColor;
uniform vec3 uEmissiveFactor;
uniform float uEmissiveStrength;
uniform float uBlackHoleObj; // 1 for theia_black_hole.glb (pitch-black horizon + glowing accretion!)
uniform float uAlphaMode;    // 0=OPAQUE, 1=MASK, 2=BLEND
uniform float uUseTag;       // 1 for player fighter (1px Scrapjaw silhouette outline!)
uniform float uIsCockpit;    // 1 for 3D interior cockpit (adds canopy glass realism + instrument fill!)
uniform float uHangarMode;   // 1 for 3D Station Hangar bay interior lighting!
uniform float uStationFill;  // 1 for orbital stations/Venator (rich hull/window illumination!)
uniform float uMuzzleGlow;   // 0..1 blaster muzzle flash bounce on cockpit interior & glass!
uniform float uStormRain;    // 0..1 animated rain streaks on canopy glass on Tempest!
uniform float uReentryHeat;
uniform vec3 uFogColor;
uniform float uFogStart;
uniform float uFogEnd;

in vec3 vRelPos;
in vec3 vLocalPos;
in vec3 vNorm;
in vec2 vUv;

out vec4 outColor;

void main() {
  float d = bayer(gl_FragCoord.xy);
  vec4 baseS = uHasBaseTex > 0.5 ? texture(uBaseTex, vUv) : vec4(1.0);
  vec4 alb = baseS * uBaseColor;
  if (uAlphaMode > 0.5 && uAlphaMode < 1.5 && alb.a < 0.45) discard;

  vec3 norm = length(vNorm) > 1e-5 ? normalize(vNorm) : vec3(0.0, 1.0, 0.0);
  vec3 viewDir = normalize(-vRelPos);
  vec3 n = dot(norm, viewDir) < 0.0 ? -norm : norm;

  // Translucent GLB Materials: Emissive Accretion Plasma / Holograms OR Pressurized Cockpit Glass!
  if (uAlphaMode > 1.5) {
    if (uBlackHoleObj > 0.5 || (uIsCockpit < 0.5 && (uHasEmissiveTex > 0.5 || length(uEmissiveFactor) > 0.04))) {
      vec3 emTex = uHasEmissiveTex > 0.5 ? texture(uEmissiveTex, vUv).rgb : vec3(1.0);
      if (uBlackHoleObj > 0.5) {
        // Colossal Interstellar Gargantua 28-shell swirling luminous accretion disk!
        // Compute exact sightline impact parameter bRay from Black Hole center uObjRelPos:
        // discard everything inside bRay < 10900.0 so the central Event Horizon disk stays 100% uninterrupted pitch-black void!
        vec3 rayD = normalize(vRelPos);
        float tClosest = dot(uObjRelPos, rayD);
        float bRay = length(uObjRelPos - rayD * tClosest);
        if (bRay < 10900.0) discard;
        float holeMask = smoothstep(10900.0, 12600.0, bRay);
        if (holeMask < 0.02) discard;

        float radDist = length(vLocalPos.xz);
        float radNorm = clamp((radDist - 10200.0) / 31800.0, 0.0, 1.0);
        float ang = atan(vLocalPos.z, vLocalPos.x);
        float spiral = ang * 3.0 - uTime * 1.15 + radNorm * 11.5;
        vec3 nPos = vec3(cos(ang) * (2.0 + radNorm * 3.8), sin(ang) * (2.0 + radNorm * 3.8), radNorm * 5.2 - uTime * 0.24);
        float turb = fbm3(nPos * 1.55) * 0.62 + (0.5 + 0.5 * sin(spiral)) * 0.38;
        float lanes = 0.55 + 0.45 * sin(radNorm * 28.0 + turb * 4.2 - uTime * 0.8);
        float texBoost = 0.52 + 0.48 * max(emTex.r, max(emTex.g, emTex.b));
        float heat = sat((1.0 - radNorm * 0.72) * (0.55 + 0.68 * turb * lanes) * texBoost);
        // Blazing Einstein photon-ring accent right around the silhouette of the jet-black Event Horizon!
        float einsteinRing = exp(-pow((bRay - 10450.0) / 1250.0, 2.0));
        vec3 outerEdge = vec3(0.58, 0.13, 0.02);
        vec3 midAmber = vec3(1.00, 0.50, 0.09);
        vec3 hotGold = vec3(1.00, 0.92, 0.60);
        vec3 col = mix(outerEdge, midAmber, sat(heat * 1.38));
        col = mix(col, hotGold, sat((heat - 0.50) * 2.10 + einsteinRing * 0.65));
        float edgeFade = smoothstep(1.0, 0.56, radNorm) * holeMask;
        float a = clamp((0.08 + 0.20 * heat + einsteinRing * 0.14) * edgeFade, 0.0, 0.30);
        if (a < 0.015) discard;
        outColor = vec4(col, a);
        return;
      }
      vec3 em = emTex * max(uEmissiveFactor, vec3(0.18)) * max(uEmissiveStrength, 1.0);
      vec3 col = alb.rgb * 0.35 + em * 1.35;
      float lum = max(col.r, max(col.g, col.b));
      float a = clamp(max(alb.a * 0.92, lum * 0.82), 0.0, 0.96);
      if (a < 0.015) discard;
      outColor = vec4(col, a);
      return;
    }

    float ndv = max(dot(n, viewDir), 0.0);
    float fres = pow(1.0 - ndv, 2.5);
    vec3 refl = reflect(-viewDir, n);
    float sunSpec = pow(max(dot(refl, uSunDir), 0.0), 22.0);
    float sunBroad = pow(max(dot(refl, uSunDir), 0.0), 4.5);

    // Subtle micro-scratches & optical curvature sheen across the armored canopy dome
    vec2 gUv = vLocalPos.xy * vec2(1.4, 1.8) + vec2(vLocalPos.z * 0.45, 0.0);
    float microScratch = pow(N(gUv * vec2(18.0, 42.0) + vec2(3.1, 7.4)), 4.5);
    float curvedStreak = smoothstep(0.55, 0.95, sin(vLocalPos.x * 7.5 + vLocalPos.y * 5.2 + dot(viewDir, uSunDir) * 3.0) * 0.5 + 0.5);

    // Soft cockpit instrument console glow bouncing weakly onto the lower curved glass!
    float lowerBounce = smoothstep(0.28, -0.35, vLocalPos.y) * (0.35 + 0.65 * fres);
    vec3 dashBounce = mix(vec3(0.14, 0.58, 0.72), vec3(0.88, 0.62, 0.24), smoothstep(-0.22, 0.22, vLocalPos.x)) * lowerBounce * 0.34;

    // Armored sapphire-blue perimeter tint (center sightline stays crystal clear!)
    float edgeRim = smoothstep(0.18, 0.68, abs(vLocalPos.x) * 1.15 + max(0.0, vLocalPos.y - 0.12) * 0.85);
    vec3 tintCol = mix(vec3(0.06, 0.16, 0.24), vec3(0.28, 0.60, 0.78), fres);
    vec3 gCol = tintCol * (0.55 + 0.45 * edgeRim)
              + dashBounce
              + vec3(0.32, 0.88, 1.0) * uMuzzleGlow * (0.28 + 0.45 * fres)
              + uSunColor * (sunSpec * 1.15 + sunBroad * 0.22 + microScratch * (0.18 + sunBroad * 0.65))
              + vec3(0.62, 0.86, 1.0) * curvedStreak * fres * 0.26;

    float alpha = 0.045 + fres * 0.22 + edgeRim * 0.12 + sunSpec * 0.44 + sunBroad * 0.08 + lowerBounce * 0.12 + microScratch * sunBroad * 0.16;

    // Animated rain droplets & streaks sweeping across the glass during Tempest storms!
    if (uStormRain > 0.05) {
      vec2 rUv = vec2(vLocalPos.x * 26.0, vLocalPos.y * 16.0 - uTime * 7.2);
      vec2 ri = floor(rUv);
      vec2 rf = fract(rUv) - 0.5;
      float rh = hash21(ri);
      float drop = step(0.76, rh) * smoothstep(0.32, 0.05, length(vec2(rf.x * 2.2, rf.y * 0.7)));
      float streak = step(0.82, rh) * smoothstep(0.16, 0.02, abs(rf.x)) * smoothstep(-0.5, 0.45, rf.y) * 0.55;
      float wet = (drop + streak) * uStormRain;
      gCol += vec3(0.68, 0.84, 0.96) * wet * 0.85;
      alpha += wet * 0.32;
    }

    outColor = vec4(gCol, clamp(alpha, 0.04, 0.58));
    return;
  }

  float ndl = dot(n, uSunDir);
  vec3 c;
  if (uBlackHoleObj > 0.5) {
    // Supermassive Black Hole opaque core:
    //  - EventHorizon (em == 0): ABSOLUTE PITCH-BLACK ZERO-LIGHT VOID (never sunlit white!)
    //  - PhotonRing (em ~ warm white): Pitch-black interior + razor-thin blazing Einstein photon ring ONLY at grazing edge!
    //  - DiskParticles (em ~ red): Shimmering golden-amber orbiting stardust embers
    float ndvBh = max(dot(n, viewDir), 0.0);
    if (uEmissiveFactor.r > 0.7 && uEmissiveFactor.g < 0.2) {
      float bhPulse = 0.78 + 0.26 * sin(uTime * 2.4 + vLocalPos.x * 0.002 + vLocalPos.z * 0.002);
      c = mix(vec3(1.0, 0.54, 0.12), vec3(1.0, 0.88, 0.44), bhPulse) * bhPulse;
    } else if (length(uEmissiveFactor) > 0.05) {
      // PhotonRing: pure pitch-black interior, razor-thin grazing rim ONLY at silhouette edge!
      float tightRim = pow(1.0 - ndvBh, 18.0) * 1.4;
      float sh = 0.86 + 0.14 * sin(atan(vLocalPos.y, vLocalPos.x) * 4.0 - uTime * 2.4);
      vec3 ringCol = mix(vec3(1.0, 0.50, 0.08), vec3(1.0, 0.96, 0.78), sat(tightRim));
      c = ringCol * tightRim * sh;
    } else {
      c = vec3(0.0);
    }
    outColor = vec4(c, 0.25);
    return;
  } else if (uHangarMode > 0.5) {
    // Enhanced Station Hangar Bay Studio Lighting: dual cool-cyan portal + warm amber maintenance floods
    // + rich metallic floor/turntable Fresnel reflections + subtle animated deck light sweep!
    float topLight = sat(n.y * 0.66 + 0.46);
    float portalRim = sat(dot(n, normalize(vec3(0.0, 0.16, -1.0))));
    float sideWarmL = sat(dot(n, normalize(vec3(-0.92, 0.32, 0.22))));
    float sideWarmR = sat(dot(n, normalize(vec3(0.92, 0.32, 0.22))));
    float fillKey = sat(dot(n, normalize(vec3(0.48, 0.78, 0.40))));
    float stepLit = shelf(topLight * 0.50 + fillKey * 0.38 + 0.18, 6.0, d);
    vec3 ambBay = vec3(0.19, 0.25, 0.36);
    vec3 keyBay = vec3(0.96, 0.98, 1.04) * 1.24;
    c = alb.rgb * mix(ambBay, keyBay, stepLit);
    // Cool holographic sapphire-cyan glow cast inward by the hangar energy forcefield!
    c += alb.rgb * vec3(0.22, 0.62, 1.0) * shelf(portalRim * 0.85, 5.0, d) * 0.56;
    // Warm amber-gold industrial service bay floodlights flanking the walls & alcoves!
    float warmSide = (sideWarmL + sideWarmR) * 0.52;
    c += alb.rgb * vec3(1.00, 0.66, 0.28) * shelf(warmSide * 0.68, 4.0, d) * 0.32;
    // Crisp metallic Fresnel reflections on circular turntable & steel deck plates!
    vec3 reflV = reflect(-viewDir, n);
    float fresBay = pow(1.0 - max(dot(n, viewDir), 0.0), 2.6);
    float portalRefl = pow(max(dot(reflV, normalize(vec3(0.0, 0.14, -1.0))), 0.0), 8.0);
    float ceilRefl = pow(max(dot(reflV, normalize(vec3(0.15, 0.94, -0.28))), 0.0), 14.0);
    float floorMask = smoothstep(0.45, 0.88, n.y);
    c += vec3(0.28, 0.74, 1.00) * shelf((portalRefl * (0.55 + 0.65 * floorMask) + fresBay * 0.32), 5.0, d) * 0.44;
    c += vec3(0.98, 0.95, 0.88) * shelf(ceilRefl * 0.82, 5.0, d) * 0.42;
    // Subtle animated floor diagnostic shimmer sweeping softly across the turntable pad
    float sweep = exp(-abs(fract(vLocalPos.z * 0.22 - uTime * 0.16) - 0.5) * 28.0) * floorMask * smoothstep(3.2, 0.4, length(vLocalPos.xz));
    c += vec3(0.32, 0.84, 1.0) * sweep * 0.22;
  } else {
    float key = ndl * 0.74 + n.y * 0.26;
    float stepLit = shelf(key * 0.56 + 0.44, 5.0, d);
    vec3 ambTint = uIsCockpit > 0.5 ? vec3(0.28, 0.36, 0.48)
                 : uStationFill > 0.5 ? vec3(0.25, 0.31, 0.44) : vec3(0.20, 0.26, 0.38);
    c = alb.rgb * mix(ambTint, uSunColor * 1.24, stepLit);

    // Subtle warm/cyan architectural bay fill on orbital stations & Venator hull!
    if (uStationFill > 0.5) {
      float rimSt = pow(1.0 - max(dot(n, viewDir), 0.0), 2.4);
      c += alb.rgb * vec3(0.34, 0.66, 0.96) * rimSt * 0.36;
      c += alb.rgb * vec3(1.0, 0.76, 0.40) * sat(-ndl * 0.5 + 0.25) * 0.16;
    }
    if (uIsCockpit > 0.5 && uMuzzleGlow > 0.01) {
      c += vec3(0.22, 0.72, 0.95) * uMuzzleGlow * sat(n.z * 0.5 + 0.5) * 0.26;
    }

    // Specular metallic sheen on fighter & hub panels
    float shine = dot(reflect(-viewDir, n), uSunDir);
    if (shine > 0.78) {
      c = mix(c, uSunColor * 1.05, shelf((shine - 0.78) * 3.8, 3.0, d) * (uIsCockpit > 0.5 ? 0.28 : 0.48));
    }
  }

  // Self-illuminated emissive lights (Gangut/ISF/Kryon/Nimbus bays, Venator command bridge, Hangar strips, Black Hole ring!)
  float emGain = uBlackHoleObj > 0.5 ? 1.15 : max(uEmissiveStrength, 1.0);
  if (uHasEmissiveTex > 0.5) {
    vec3 em = texture(uEmissiveTex, vUv).rgb * max(uEmissiveFactor, vec3(0.05));
    float pulse = uIsCockpit > 0.5 ? (0.94 + 0.06 * sin(uTime * 3.5))
                : uHangarMode > 0.5 ? (0.96 + 0.04 * sin(uTime * 2.2 + vLocalPos.x)) : 1.0;
    c += em * (uHangarMode > 0.5 ? 2.10 : 1.42) * emGain * pulse;
  } else if (length(uEmissiveFactor) > 0.02) {
    if (uBlackHoleObj > 0.5) {
      float ndvBh = max(dot(n, viewDir), 0.0);
      if (uEmissiveFactor.r > 0.7 && uEmissiveFactor.g < 0.2) {
        // Orbiting DiskParticles: shimmering golden-amber stardust embers
        float bhPulse = 0.78 + 0.26 * sin(uTime * 2.4 + vLocalPos.x * 0.002 + vLocalPos.z * 0.002);
        c = mix(vec3(1.0, 0.54, 0.12), vec3(1.0, 0.88, 0.44), bhPulse) * bhPulse;
      } else {
        // PhotonRing enclosing EventHorizon: pure pitch-black interior, razor-thin grazing rim ONLY!
        float tightRim = pow(1.0 - ndvBh, 18.0) * 1.4;
        float sh = 0.85 + 0.15 * sin(atan(vLocalPos.y, vLocalPos.x) * 4.0 - uTime * 2.2);
        vec3 ringCol = mix(vec3(1.0, 0.56, 0.12), vec3(1.0, 0.97, 0.82), sat(tightRim));
        c = ringCol * tightRim * sh;
      }
    } else {
      c += uEmissiveFactor * (uHangarMode > 0.5 ? 1.85 : 1.18) * emGain;
    }
  }

  // Hull atmospheric re-entry plasma heating along nose & leading wings
  if (uReentryHeat > 0.01 && uUseTag > 0.5) {
    float noseLead = sat((vLocalPos.z + 1.4) / 6.0);
    float edgeLead = sat(abs(vLocalPos.x) * 0.16) * sat((vLocalPos.z + 2.5) / 3.2);
    float flow = N(vec2(vLocalPos.x * 1.8, vLocalPos.z * 2.4 - uTime * 14.0));
    float heat = sat((noseLead * 1.1 + edgeLead * 0.75) * uReentryHeat * (0.65 + 0.65 * flow));
    if (heat > 0.12) {
      vec3 plasma = ramp4(vec3(0.75, 0.16, 0.04), vec3(1.0, 0.42, 0.06), vec3(1.0, 0.82, 0.24), vec3(1.0, 0.98, 0.88), heat, d);
      c = mix(c, plasma, shelf(heat * 0.95, 4.0, d));
    }
  }

  float dist = length(vRelPos);
  if (uFogEnd > uFogStart && uIsCockpit < 0.5 && uHangarMode < 0.5) {
    float fog = shelf(smoothstep(uFogStart, uFogEnd, dist), 6.0, d);
    c = mix(c, uFogColor, fog);
  }

  // Alpha tagging:
  //  0.92 = player ship silhouette (triggers 1px outline)
  //  0.38 = solid 3D cockpit interior (occludes sun flare & blocks blaster shots pixel-exactly, NO outline!)
  //  0.25 = stations/world props (occludes sun flare, NO outline)
  float outA = uIsCockpit > 0.5 ? 0.38 : (uUseTag > 0.5 ? 0.92 : 0.25);
  outColor = vec4(c, outA);
}
`;

// ----------------------------------------------------------------------------
// 7B. 3D Hangar Bay Shimmering Blue Energy Forcefield Barrier!
//     (Glowing electric-blue doorway membrane letting live space & NPCs shine through!)
// ----------------------------------------------------------------------------
export const BARRIER_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUv;

uniform vec3 uObjRelPos;
uniform mat3 uObjBasis;
uniform float uObjScale;

out vec2 vUv;
out vec3 vLocal;

void main() {
  vUv = aUv;
  vLocal = aPos;
  vec3 wp = uObjRelPos + uObjBasis * (aPos * uObjScale);
  gl_Position = projectRel(wp);
}
`;

export const BARRIER_FS = `
in vec2 vUv;
in vec3 vLocal;

out vec4 outColor;

// Signed distance to the exact trapezoid bay portal aperture of sci_fi_hangar.glb!
float portalDist(vec2 p) {
  // Bottom at y = -0.60, top at y = 0.88; half-width tapers from 1.72 at bottom to 1.06 at top
  float yNorm = clamp((p.y + 0.60) / 1.48, 0.0, 1.0);
  float halfW = mix(1.74, 1.08, smoothstep(0.18, 0.95, yNorm));
  float dx = abs(p.x) - halfW;
  float dyBot = -0.60 - p.y;
  float dyTop = p.y - 0.88;
  return max(dx, max(dyBot, dyTop));
}

void main() {
  float sd = portalDist(vLocal.xy);
  if (sd > 0.12) discard;

  // Distance inward from the metallic doorway frame
  float edgeIn = max(0.0, -sd);

  // Flowing organic Cartesian electric plasma tendrils (ZERO radial center pinch!)
  vec2 uv1 = vLocal.xy * 1.55 + vec2(sin(uTime * 0.52 + vLocal.y * 1.4) * 0.28, -uTime * 0.38);
  vec2 uv2 = vLocal.xy * 3.15 + vec2(uTime * 0.44, cos(uTime * 0.75 + vLocal.x * 1.9) * 0.24);
  vec2 uv3 = vLocal.xy * 5.8 + vec2(-uTime * 0.62, uTime * 0.48);
  float w1 = N(uv1 * 2.2) * 0.55 + N(uv2 * 2.4) * 0.45;
  float w2 = N(uv3 * 1.9 + vec2(w1 * 1.6, -w1 * 1.2));
  float tendrils = smoothstep(0.28, 0.84, w1 * 0.55 + w2 * 0.55);

  // Blazing electric-blue doorway frame rim + soft translucent cosmic window center!
  float rimHot = exp(-edgeIn * 11.0);
  float rimAura = exp(-edgeIn * 2.6) * (0.68 + 0.58 * tendrils);
  float pulse = 0.92 + 0.08 * sin(uTime * 3.4 + vLocal.x * 2.2 - vLocal.y * 1.8);

  vec3 deepBlue = vec3(0.07, 0.32, 0.94);
  vec3 cyanArc = vec3(0.32, 0.78, 1.00);
  vec3 whiteHot = vec3(0.86, 0.97, 1.00);

  vec3 col = mix(deepBlue, cyanArc, sat(tendrils * 0.85 + rimAura * 0.55));
  col = mix(col, whiteHot, sat(rimHot * 0.90));
  col *= pulse;

  // Center stays ~10-20% translucent so live stars, planets & flying ships shine crisply through!
  float centerMist = (0.07 + 0.14 * tendrils) * smoothstep(0.0, 0.35, edgeIn);
  float alpha = clamp(rimHot * 0.96 + rimAura * 0.64 + centerMist, 0.0, 0.96);
  outColor = vec4(col, alpha);
}
`;

// ----------------------------------------------------------------------------
// 7C. Crisp Native-Resolution 3D Volumetric Laser / Plasma Bolts (ZERO Pixelation!)
//     Depth-tested against low-res scene depth texture for exact occlusion!
// ----------------------------------------------------------------------------
export const SHOT3D_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in float aCore; // 1.0 = hot white core, 0.5 = plasma jacket, 0.0 = wide motion-blur bloom

uniform vec3 uObjRelPos;
uniform mat3 uObjBasis;
uniform vec3 uShotScale;
uniform vec2 uDisplaySize;

out vec3 vRelPos;
out vec3 vNorm;
out vec3 vAxis;
out float vCore;
out float vAlong;

void main() {
  vec3 lp = aPos * uShotScale;
  vec3 wp = uObjRelPos + uObjBasis * lp;
  vRelPos = wp;
  vNorm = normalize(uObjBasis * aNorm);
  vAxis = normalize(uObjBasis[2]);
  vCore = aCore;
  // Normalize along [-1.25 .. +0.95] -> 0 at trailing motion-blur wake, 1 at hot tip!
  vAlong = clamp((aPos.z + 1.25) / 2.20, 0.0, 1.0);
  vec3 v = vec3(dot(wp, uCamMat[0]), dot(wp, uCamMat[1]), dot(wp, uCamMat[2]));
  float aspect = uDisplaySize.y / max(1.0, uDisplaySize.x);
  gl_Position = vec4(v.x * uFocal * 2.0 * aspect, v.y * uFocal * 2.0 + (1.0 - uCy * 2.0) * v.z, v.z - 0.7, v.z);
}
`;

export const SHOT3D_FS = `
uniform vec3 uShotCol;
uniform vec3 uShotCore;
uniform sampler2D uSceneDepth;
uniform sampler2D uSceneColor;
uniform vec2 uDisplaySize;

in vec3 vRelPos;
in vec3 vNorm;
in vec3 vAxis;
in float vCore;
in float vAlong;

out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy / max(vec2(1.0), uDisplaySize);
  vec2 cuv = clamp(uv, 0.001, 0.999);
  // 1. Pixel-exact 3D cockpit mask (alpha = 0.38): blaster bolts NEVER draw on top of cockpit dashboard/struts!
  float sceneA = texture(uSceneColor, cuv).a;
  if (sceneA > 0.32 && sceneA < 0.46) discard;
  // 2. Exact 3D occlusion against world depth buffer (ships, stations, asteroids, planets, mountains!)
  float sceneZ = texture(uSceneDepth, cuv).r;
  if (gl_FragCoord.z > sceneZ + 0.0008) discard;

  vec3 viewDir = normalize(-vRelPos);
  vec3 n = length(vNorm) > 1e-5 ? normalize(vNorm) : viewDir;
  // Project viewDir perpendicular to bolt axis so shots look lush & glowing EVEN when fired straight ahead!
  vec3 axis = length(vAxis) > 1e-5 ? normalize(vAxis) : vec3(0.0, 0.0, 1.0);
  vec3 viewPerp = viewDir - axis * dot(viewDir, axis);
  float vpLen = length(viewPerp);
  float cylCenter = vpLen > 0.015 ? abs(dot(n, viewPerp / vpLen)) : 1.0;
  float edgeFac = mix(1.0, cylCenter, smoothstep(0.015, 0.16, vpLen));

  float headHot = smoothstep(0.22, 0.88, vAlong) * smoothstep(1.0, 0.91, vAlong);
  float tailWake = smoothstep(0.0, 0.56, vAlong) * smoothstep(1.0, 0.86, vAlong);

  // Cinematic 3-layer EVERSPACE 2 / Star Wars Blaster Pulse:
  //  - Incandescent white-hot inner plasma core
  //  - Saturated high-energy mid plasma jacket
  //  - Wide soft Gaussian bloom halo + elongated motion-blur wake fading smoothly backward!
  if (vCore > 0.75) {
    float coreFall = pow(edgeFac, 0.58) * (0.78 + 0.22 * headHot);
    vec3 col = mix(uShotCol, uShotCore, 0.94);
    outColor = vec4(col * 2.20, clamp(coreFall * 0.98, 0.0, 0.99));
  } else if (vCore > 0.25) {
    float jacket = pow(edgeFac, 1.45) * (0.38 + 0.62 * tailWake);
    vec3 col = mix(uShotCol * 0.92, mix(uShotCol, uShotCore, 0.45), pow(edgeFac, 1.6) * headHot);
    outColor = vec4(col * 1.48, clamp(jacket * 0.82, 0.0, 0.88));
  } else {
    // Sleek feathered Gaussian bloom aura + crisp motion-blur afterimage wake!
    float radialSoft = pow(edgeFac, 2.75);
    float blurTail = pow(tailWake, 1.25);
    float shimmer = 0.90 + 0.10 * sin(vAlong * 20.0 - uTime * 32.0);
    vec3 bloomCol = mix(uShotCol * 0.68, uShotCol * 1.32, headHot);
    outColor = vec4(bloomCol * shimmer, clamp(radialSoft * blurTail * 0.42, 0.0, 0.48));
  }
}
`;

// ----------------------------------------------------------------------------
// 8. Full Native-Resolution Smooth Cruise Cosmic Radiation Compositor & 3D Vortex
//    (ZERO pixelation on cruise radiation streaks, radial blur & chromatic dispersion!)
// ----------------------------------------------------------------------------
export const DISPLAY_FS = `
uniform sampler2D uPostTex;
uniform vec2 uDisplaySize;
uniform float uRadStrength;    // 0 = pure crisp pixel-art blit, >0 = smooth non-pixelated cosmic radiation!
uniform float uRadCenterClear; // 1 = clear readable center (Cruise), 0 = full vortex immersion (Hyperjump!)
uniform float uCloudVeilSmooth;

out vec4 outColor;

float hashH(vec2 p) {
  vec3 a = fract(p.xyx * vec3(0.1031, 0.11369, 0.13787));
  a += dot(a, a.yzx + 19.19);
  return fract((a.x + a.y) * a.z);
}

float sNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hashH(i), hashH(i + vec2(1.0, 0.0)), u.x),
    mix(hashH(i + vec2(0.0, 1.0)), hashH(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm2(vec2 p) {
  return sNoise(p) * 0.52 + sNoise(p * 2.04 + 11.7) * 0.28 + sNoise(p * 4.13 + 27.3) * 0.14 + sNoise(p * 8.2 + 43.1) * 0.06;
}

void main() {
  vec2 uv = gl_FragCoord.xy / max(vec2(1.0), uDisplaySize);
  // Crisp nearest-neighbor pixel-art sample (bit-for-bit sharp when not cruising!)
  vec3 baseCol = texture(uPostTex, uv).rgb;
  if (uRadStrength <= 0.002) {
    outColor = vec4(baseCol, 1.0);
    return;
  }

  vec2 d = uv - 0.5;
  float aspect = uDisplaySize.x / max(1.0, uDisplaySize.y);
  vec2 da = vec2(d.x * aspect, d.y);
  float r = length(da);
  vec2 dir = da / max(0.0005, r);
  float ang = atan(da.y, da.x);

  // Radial mask: keeps center ship & planet readable during Cruise, opens full-screen during Hyperjump!
  float innerR = mix(0.04, 0.19, uRadCenterClear);
  float outerR = mix(0.45, 0.68, uRadCenterClear);
  float radMask = smoothstep(innerR, outerR, r) * uRadStrength;

  // 1. Smooth native-res 10-tap radial zoom blur + chromatic RGB prism dispersion!
  vec3 acc = vec3(0.0);
  float wSum = 0.0;
  float pullMax = (0.045 + 0.075 * (1.0 - uRadCenterClear)) * radMask;
  float caSpread = (0.0065 + 0.011 * (1.0 - uRadCenterClear)) * radMask;
  for (int i = 0; i < 10; i++) {
    float t = float(i) / 9.0;
    float w = 1.0 - t * 0.62;
    vec2 stepUv = uv - d * (t * pullMax);
    vec2 caVec = d * (caSpread * (0.4 + 0.8 * t));
    float rc = texture(uPostTex, clamp(stepUv + caVec, 0.001, 0.999)).r;
    float gc = texture(uPostTex, clamp(stepUv, 0.001, 0.999)).g;
    float bc = texture(uPostTex, clamp(stepUv - caVec, 0.001, 0.999)).b;
    acc += vec3(rc, gc, bc) * w;
    wSum += w;
  }
  vec3 col = mix(baseCol, acc / max(0.001, wSum), sat(radMask * 1.15));

  // 2. Smooth Non-Pixelated Cosmic Radiation Nebulae (Cyan-Blue left/top + Coral-Gold-Magenta right/bottom!)
  float logR = log(max(0.035, r));
  vec2 polarA = vec2(ang * 3.0, logR * 2.4 - uTime * (2.6 + 2.2 * (1.0 - uRadCenterClear)));
  vec2 polarB = vec2(ang * 7.0 + 1.8, logR * 3.8 - uTime * (4.1 + 3.2 * (1.0 - uRadCenterClear)));
  float nebA = fbm2(polarA);
  float nebB = fbm2(polarB);
  float rays = pow(sat(nebA * 0.62 + nebB * 0.55 - 0.14), 2.1);

  float coolLobe = smoothstep(-0.35, 0.72, -dir.x * 0.82 + dir.y * 0.35);
  float warmLobe = smoothstep(-0.20, 0.82, dir.x * 0.88 - dir.y * 0.24);
  vec3 coolCol = mix(vec3(0.14, 0.44, 0.95), vec3(0.32, 0.88, 1.00), nebB);
  vec3 warmCol = mix(vec3(0.76, 0.18, 0.56), vec3(1.00, 0.52, 0.28), smoothstep(0.32, 0.78, nebA));
  vec3 violetCore = vec3(0.34, 0.14, 0.58) * (0.45 + 0.55 * nebA);

  vec3 radCloud = violetCore * 0.48 + coolCol * coolLobe * 0.95 + warmCol * warmLobe * 1.05;
  float nebInt = (0.38 + 0.58 * (1.0 - uRadCenterClear)) * radMask;
  col += radCloud * rays * nebInt;

  // 3. Razor-sharp full-res radial starlight velocity streaks (zero pixel stairs!)
  float angBins1 = floor((ang + PI) * 42.0);
  float angFrac1 = fract((ang + PI) * 42.0) - 0.5;
  float h1 = hashH(vec2(angBins1, 13.7));
  float streakRun1 = fract(logR * 1.85 - uTime * (1.8 + h1 * 2.2) + h1 * 7.0);
  float needle1 = exp(-abs(angFrac1) * (16.0 + 18.0 * h1)) * smoothstep(0.0, 0.28, streakRun1) * smoothstep(0.95, 0.35, streakRun1);
  vec3 sCol1 = mix(vec3(0.55, 0.90, 1.0), vec3(1.0, 0.78, 0.54), step(0.68, h1));

  float angBins2 = floor((ang + PI) * 96.0);
  float angFrac2 = fract((ang + PI) * 96.0) - 0.5;
  float h2 = hashH(vec2(angBins2, 41.3));
  float streakRun2 = fract(logR * 2.6 - uTime * (2.6 + h2 * 2.8) + h2 * 11.0);
  float needle2 = exp(-abs(angFrac2) * 26.0) * smoothstep(0.0, 0.25, streakRun2) * smoothstep(0.90, 0.30, streakRun2);
  vec3 sCol2 = mix(vec3(0.75, 0.94, 1.0), vec3(1.0, 0.56, 0.74), step(0.72, h2));

  float streakMask = smoothstep(mix(0.02, 0.14, uRadCenterClear), 0.55, r) * uRadStrength;
  col += sCol1 * needle1 * streakMask * (0.58 + 0.52 * (1.0 - uRadCenterClear));
  col += sCol2 * needle2 * streakMask * (0.42 + 0.44 * (1.0 - uRadCenterClear));

  // 4. Subtle chromatic rainbow lens prisms at outer edges + velvety deep-space vignette
  float prism = pow(sat(sNoise(vec2(ang * 14.0, r * 6.0 - uTime * 3.4))), 7.0) * radMask;
  col += vec3(0.35, 0.95, 0.85) * prism * 0.55 + vec3(1.0, 0.42, 0.68) * pow(prism, 1.4) * 0.45;
  float vig = 1.0 - smoothstep(0.58, 1.18, r) * 0.26 * uRadStrength;
  outColor = vec4(clamp(col * vig, 0.0, 1.0), 1.0);
}
`;

export const RADIATION_VS = `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec2 aUv;

uniform mat3 uRotMat;
uniform vec3 uTunnelScale;
uniform vec2 uDisplaySize;
uniform float uRadFocal;

out vec3 vLocal;
out vec3 vNorm;
out float vDepth;

void main() {
  vec3 p = uRotMat * (aPos * uTunnelScale);
  // Position tunnel forward along camera view axis so viewer flies smoothly down the vortex!
  vec3 v = vec3(p.x, p.y, -p.z + 8.5);
  vLocal = p;
  vNorm = normalize(uRotMat * aNorm);
  vDepth = v.z;
  float aspect = uDisplaySize.y / max(1.0, uDisplaySize.x);
  gl_Position = vec4(v.x * uRadFocal * 2.0 * aspect, v.y * uRadFocal * 2.0, v.z - 0.6, max(0.1, v.z));
}
`;

export const RADIATION_FS = `
uniform float uRadAlpha;
uniform float uPartKind; // 0 = icosphere halo, 1 = cone vortex

in vec3 vLocal;
in vec3 vNorm;
in float vDepth;

out vec4 outColor;

void main() {
  if (vDepth < 0.2 || uRadAlpha <= 0.004) discard;
  float ang = atan(vLocal.y, vLocal.x);
  float zNorm = clamp(vDepth / 42.0, 0.0, 1.0);
  float swirl = sin(ang * 5.0 + vDepth * 0.35 - uTime * 5.2) * 0.5 + 0.5;
  float streaks = pow(0.5 + 0.5 * sin(ang * 14.0 - uTime * 7.5 + vDepth * 0.22), 3.0);
  vec3 cool = vec3(0.22, 0.78, 1.0);
  vec3 warm = vec3(1.0, 0.44, 0.58);
  vec3 violet = vec3(0.42, 0.20, 0.85);
  vec3 col = mix(mix(violet, cool, swirl), warm, smoothstep(-0.2, 0.85, cos(ang - 0.5)) * (0.45 + 0.55 * streaks));
  float fade = smoothstep(0.05, 0.26, zNorm) * (1.0 - smoothstep(0.68, 1.0, zNorm));
  float facing = pow(abs(dot(normalize(vNorm), vec3(0.0, 0.0, 1.0))), 1.8);
  float edgeSoft = smoothstep(1.0, 0.22, length(vLocal.xy) / 9.8);
  float a = uRadAlpha * fade * facing * edgeSoft * (uPartKind > 0.5 ? (0.18 + 0.26 * streaks) : 0.12);
  outColor = vec4(col * (1.0 + streaks * 0.65), clamp(a, 0.0, 0.44));
}
`;

// ----------------------------------------------------------------------------
// 9. Instanced 3D Station Contour Beacons, Navigation Strobes & Hangar Glow Motes
// ----------------------------------------------------------------------------
export const BEACON_VS = `
layout(location = 0) in vec4 aPosSize;  // xyz = cam-rel pos, w = world billboard radius
layout(location = 1) in vec4 aColPulse; // rgb = beacon color, a = >0 steady/breathe, <0 strobe phase

out vec2 vUv;
flat out vec4 vColPulse;

void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vUv = q;
  vColPulse = aColPulse;
  vec3 wp = aPosSize.xyz + (uCamMat[0] * q.x + uCamMat[1] * q.y) * aPosSize.w;
  gl_Position = projectRel(wp);
}
`;

export const BEACON_FS = `
in vec2 vUv;
flat in vec4 vColPulse;

out vec4 outColor;

void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float p = vColPulse.a;
  float intensity = 1.0;
  if (p < 0.0) {
    // Crisp aviation/docking navigation strobe blink!
    float cyc = fract(uTime * 0.85 + abs(p));
    intensity = smoothstep(0.0, 0.08, cyc) * (1.0 - smoothstep(0.14, 0.42, cyc)) * 1.25 + 0.14;
  } else if (p > 0.01) {
    // Gentle warm pulse / hangar light shimmer
    intensity = 0.72 + 0.34 * sin(uTime * 2.1 + p * 6.283);
  }
  float core = exp(-r * r * 14.0);
  float halo = exp(-r * 3.4) * 0.58;
  float streak = exp(-abs(vUv.y) * 18.0) * exp(-abs(vUv.x) * 2.4) * 0.42;
  float g = (core * 1.35 + halo + streak) * intensity;
  if (g < 0.03) discard;
  vec3 col = mix(vColPulse.rgb, vec3(1.0, 0.99, 0.96), clamp(core * 0.85, 0.0, 1.0));
  outColor = vec4(col * 1.25, clamp(g, 0.0, 0.98));
}
`;
