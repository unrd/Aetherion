// ============================================================================
// AETHERION — Live Spinning 3D Preview Renderer inside 3D Map Card (#map3dCard)
// Renders real rotating 3D Planets (with rings & atmosphere), Stars,
// Supermassive Black Hole, AND real 3D GLB Station/Venator/Ship turntables!
// ============================================================================

const PV_QUAD_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1) * 4.0 - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const PV_BODY_FS = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform int uKind; // 0=planet, 1=star, 2=blackhole, 3=uncharted, 4=backdrop-only
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform vec3 uAtmo;
uniform vec3 uRingCol;
uniform float uHasRing;
uniform float uSeed;

in vec2 vUv;
out vec4 outColor;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float n3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}
float fbm(vec3 p) {
  return n3(p) * 0.54 + n3(p * 2.03 + 7.1) * 0.28 + n3(p * 4.11 + 19.3) * 0.13 + n3(p * 8.2 + 31.7) * 0.05;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / max(1.0, uRes.y);
  // Subtle sci-fi deep starfield + faint telemetry grid backdrop
  vec3 bg = mix(vec3(0.014, 0.028, 0.052), vec3(0.032, 0.062, 0.095), clamp(0.65 - length(uv) * 0.85, 0.0, 1.0));
  vec2 g = abs(fract(uv * 8.0) - 0.5);
  float grid = smoothstep(0.47, 0.495, max(g.x, g.y)) * 0.08;
  bg += vec3(0.32, 0.72, 0.90) * grid;
  // Tiny twinkling backdrop stars
  vec2 sg = floor((uv + 2.0) * 34.0);
  float sh = hash31(vec3(sg, 3.1));
  if (sh > 0.955) {
    float tw = 0.55 + 0.45 * sin(uTime * 2.6 + sh * 62.0);
    bg += vec3(0.84, 0.92, 1.0) * tw * 0.55 * smoothstep(0.32, 0.05, length(fract((uv + 2.0) * 34.0) - 0.5));
  }

  if (uKind == 4) {
    outColor = vec4(bg, 1.0);
    return;
  }

  if (uKind == 3) {
    // Uncharted sector pulsing mystery holo-scanner rings
    float r = length(uv);
    float ang = atan(uv.y, uv.x);
    float ring1 = exp(-abs(r - 0.28) * 52.0) * (0.55 + 0.45 * sin(ang * 4.0 + uTime * 2.0));
    float ring2 = exp(-abs(r - 0.36) * 40.0) * step(0.15, sin(ang * 8.0 - uTime * 1.4));
    vec3 col = bg + vec3(0.36, 0.78, 0.96) * (ring1 * 0.8 + ring2 * 0.45);
    col = mix(col, vec3(0.02, 0.03, 0.05), smoothstep(0.24, 0.16, r));
    outColor = vec4(col, 1.0);
    return;
  }

  vec3 ro = vec3(0.0, 0.18, 2.55);
  vec3 rd = normalize(vec3(uv.x, uv.y - 0.06, -1.35));
  vec3 sunDir = normalize(vec3(0.76, 0.42, 0.50));

  if (uKind == 2) {
    // Live spinning Supermassive Black Hole preview!
    vec3 col = mix(vec3(0.04, 0.018, 0.006), vec3(0.16, 0.07, 0.015), exp(-length(uv) * 2.2));
    // Intersect tilted accretion disk plane (normal ~ [0.06, 0.95, 0.28])
    vec3 dn = normalize(vec3(0.08, 0.94, 0.32));
    float denom = dot(rd, dn);
    float tDisk = abs(denom) > 1e-4 ? -dot(ro, dn) / denom : -1.0;
    float rSph = 0.40;
    float b = dot(ro, rd);
    float disc = b * b - (dot(ro, ro) - rSph * rSph);
    float tSph = disc > 0.0 ? (-b - sqrt(disc)) : 1e9;

    // Shimmering background Einstein lensing halo around the black sphere
    float pDist = length(ro + rd * max(0.0, -b));
    float halo = exp(-max(0.0, pDist - rSph * 0.98) * 4.6) * 0.78;
    float ringHot = exp(-pow((pDist - rSph * 1.06) * 14.0, 2.0)) * 1.25;
    col += mix(vec3(0.95, 0.46, 0.08), vec3(1.0, 0.90, 0.56), clamp(ringHot, 0.0, 1.0)) * (halo + ringHot);

    vec3 diskCol = vec3(0.0);
    float diskA = 0.0;
    if (tDisk > 0.0) {
      vec3 hp = ro + rd * tDisk;
      float dr = length(hp);
      if (dr > rSph * 1.08 && dr < 1.25) {
        float ang = atan(hp.z, hp.x) - uTime * 0.9;
        float rn = (dr - rSph * 1.08) / (1.25 - rSph * 1.08);
        float swirl = fbm(vec3(cos(ang) * 2.6, sin(ang) * 2.6, rn * 6.0 - uTime * 0.4));
        float heat = clamp((1.0 - rn * 0.78) * (0.58 + 0.62 * swirl), 0.0, 1.0);
        diskCol = mix(vec3(0.68, 0.16, 0.04), vec3(1.0, 0.60, 0.14), clamp(heat * 1.3, 0.0, 1.0));
        diskCol = mix(diskCol, vec3(1.0, 0.95, 0.72), clamp((heat - 0.52) * 2.0, 0.0, 1.0));
        diskA = smoothstep(1.0, 0.65, rn) * smoothstep(0.0, 0.12, rn) * (0.45 + 0.55 * heat);
      }
    }

    // Back half of disk behind Event Horizon
    if (tDisk > 0.0 && tDisk > tSph && diskA > 0.01) col = mix(col, diskCol, diskA);
    if (tSph < 1e8) {
      vec3 hp = ro + rd * tSph;
      vec3 n = normalize(hp);
      float rim = pow(1.0 - max(dot(n, -rd), 0.0), 4.8);
      col = mix(vec3(0.0), vec3(1.0, 0.88, 0.52), rim * 1.15);
    }
    // Front half of disk crossing over Event Horizon
    if (tDisk > 0.0 && tDisk < tSph && diskA > 0.01) col = mix(col, diskCol, diskA);
    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }

  float rad = uHasRing > 0.5 ? 0.52 : 0.62;
  float b = dot(ro, rd);
  float cTerm = dot(ro, ro) - rad * rad;
  float disc = b * b - cTerm;
  float tSph = disc > 0.0 ? (-b - sqrt(disc)) : 1e9;

  // Star or Planet outer atmospheric/solar glow
  float pDist = length(ro + rd * max(0.0, -b));
  if (pDist > rad * 0.92) {
    float gAmt = exp(-max(0.0, pDist - rad) * (uKind == 1 ? 4.4 : 8.5));
    bg += uAtmo * gAmt * (uKind == 1 ? 0.85 : 0.52);
  }

  float tRing = 1e9;
  float ringA = 0.0;
  vec3 ringC = uRingCol;
  if (uKind == 0 && uHasRing > 0.5) {
    vec3 rn = normalize(vec3(0.18, 0.92, 0.34));
    float denom = dot(rd, rn);
    if (abs(denom) > 1e-4) {
      float tr = -dot(ro, rn) / denom;
      if (tr > 0.0) {
        vec3 rp = ro + rd * tr;
        float rr = length(rp) / rad;
        if (rr > 1.30 && rr < 2.15) {
          float bands = 0.55 + 0.45 * sin(rr * 34.0 + uSeed) * cos(rr * 13.0);
          ringA = smoothstep(1.30, 1.42, rr) * smoothstep(2.15, 1.98, rr) * (0.45 + 0.45 * bands);
          ringC = uRingCol * (0.78 + 0.25 * bands);
          tRing = tr;
        }
      }
    }
  }

  vec3 col = bg;
  if (tRing < 1e8 && tRing > tSph && ringA > 0.02) col = mix(col, ringC, ringA * 0.82);

  if (tSph < 1e8) {
    vec3 hp = ro + rd * tSph;
    vec3 n = normalize(hp);
    float spin = uTime * (uKind == 1 ? 0.24 : 0.32);
    float cs = cos(spin), sn = sin(spin);
    vec3 rn = vec3(n.x * cs - n.z * sn, n.y, n.x * sn + n.z * cs);
    if (uKind == 1) {
      float gran = fbm(rn * 4.8 + vec3(uTime * 0.22, -uTime * 0.14, 0.0));
      float limb = pow(max(dot(n, -rd), 0.0), 0.52);
      float t = clamp(limb * 0.72 + gran * 0.48 - 0.12, 0.0, 1.0);
      col = mix(uC0, uC1, clamp(t * 2.0, 0.0, 1.0));
      col = mix(col, uC2, clamp((t - 0.45) * 2.1, 0.0, 1.0));
    } else {
      vec3 mp = rn * 2.85 + vec3(uSeed * 0.13, uSeed * 0.07, uSeed * 0.19);
      float f = fbm(mp + vec3(n3(mp * 1.4), n3(mp * 1.4 + 9.2), n3(mp * 1.4 + 17.5)) * 0.55 - 0.27);
      float cl = fbm(rn * 2.6 + vec3(uTime * 0.08, uSeed * 0.05, 0.0));
      vec3 alb = f < 0.33 ? mix(uC0, uC1, f * 3.0)
               : f < 0.66 ? mix(uC1, uC2, (f - 0.33) * 3.0)
                          : mix(uC2, uC3, (f - 0.66) * 3.0);
      if (cl > 0.58) alb = mix(alb, vec3(0.96, 0.98, 1.0), clamp((cl - 0.58) * 2.6, 0.0, 0.68));
      float ndl = max(dot(n, sunDir), 0.0);
      col = alb * mix(vec3(0.11, 0.14, 0.22), vec3(1.16, 1.12, 1.05), clamp(ndl * 0.92 + 0.14, 0.0, 1.0));
      float fres = pow(1.0 - max(dot(n, -rd), 0.0), 2.5) * clamp(dot(n, sunDir) + 0.45, 0.0, 1.0);
      col += uAtmo * fres * 0.92;
    }
  }

  if (tRing < 1e8 && tRing < tSph && ringA > 0.02) col = mix(col, ringC, ringA * 0.85);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const PV_MESH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
uniform mat3 uRot;
uniform float uAspect;
out vec3 vNorm;
out vec3 vPos;
void main() {
  vec3 p = uRot * aPos;
  vPos = p;
  vNorm = normalize(uRot * aNorm);
  float z = 2.45 - p.z;
  float f = 2.45;
  gl_Position = vec4(p.x * f / max(0.5, uAspect), p.y * f, (z - 0.5) / 5.0 - 0.5, z);
}
`;

const PV_MESH_FS = `#version 300 es
precision highp float;
uniform vec3 uAccent;
uniform float uTime;
in vec3 vNorm;
in vec3 vPos;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNorm);
  vec3 v = normalize(vec3(0.0, 0.0, 2.75) - vPos);
  if (dot(n, v) < 0.0) n = -n;
  float key = max(dot(n, normalize(vec3(0.65, 0.72, 0.55))), 0.0);
  float fill = max(dot(n, normalize(vec3(-0.75, -0.25, 0.45))), 0.0);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 2.4);
  vec3 base = mix(vec3(0.14, 0.21, 0.30), vec3(0.76, 0.84, 0.92), key * 0.82 + 0.18);
  base += uAccent * (fill * 0.36 + fres * 0.78);
  // Subtle hologram scan shimmer sweeping up the station/ship preview
  float scan = exp(-abs(fract(vPos.y * 0.65 - uTime * 0.22) - 0.5) * 26.0);
  base += uAccent * scan * 0.26;
  outColor = vec4(clamp(base, 0.0, 1.0), 1.0);
}
`;

export class MapPreviewRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas ? canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true }) : null;
    this.meshCache = new Map();
    if (!this.gl) return;
    this.progBody = this._compile(PV_QUAD_VS, PV_BODY_FS);
    this.progMesh = this._compile(PV_MESH_VS, PV_MESH_FS);
  }

  _compile(vsSrc, fsSrc) {
    const gl = this.gl;
    const p = gl.createProgram();
    for (const [ty, src] of [[gl.VERTEX_SHADER, vsSrc], [gl.FRAGMENT_SHADER, fsSrc]]) {
      const sh = gl.createShader(ty);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.warn('[MapPreview] Shader error:', gl.getShaderInfoLog(sh));
        return null;
      }
      gl.attachShader(p, sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(p);
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      u[info.name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  _getMeshEntry(key, previewVerts) {
    if (!previewVerts || !previewVerts.length) return null;
    if (this.meshCache.has(key)) return this.meshCache.get(key);
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, previewVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
    const entry = { vao, vbo, count: Math.floor(previewVerts.length / 6) };
    this.meshCache.set(key, entry);
    return entry;
  }

  render(selected, app, time) {
    const gl = this.gl;
    if (!gl || !this.progBody || !this.progMesh || !selected) return;
    const w = this.canvas.width || 300;
    const h = this.canvas.height || 152;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.014, 0.028, 0.052, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // Check if this object has a real 3D GLB mesh turntable to spin!
    let glbKey = null;
    let previewVerts = null;
    let accent = [0.32, 0.84, 1.0];
    if (selected.kind === 'abandonedStation' || selected.kind === 'abandoned' || selected.obj?.id === 'erebus_abandoned') {
      glbKey = 'abandonedStationPreview';
      previewVerts = app.renderer?.glb?.abandonedStationPreview?.previewVerts
        || app.renderer?.glb?.abandonedStationParts?.previewVerts
        || null;
      accent = [0.94, 0.44, 0.22];
    } else if (selected.kind === 'station') {
      glbKey = selected.obj?.glbKey || (selected.obj?.useGangutHub ? 'gangutHub' : null);
      accent = [0.36, 0.88, 1.0];
    } else if (selected.kind === 'airport') {
      glbKey = 'stationNimbus';
      accent = [1.0, 0.78, 0.34];
    } else if (selected.kind === 'venator') {
      glbKey = 'venatorDestroyer';
      accent = [1.0, 0.68, 0.28];
    } else if (selected.kind === 'ship') {
      glbKey = app.getSelectedShipId?.() === 'valkyrie' ? 'fighterValkyrie' : null;
      accent = [0.46, 0.94, 0.72];
    }

    const glbModel = glbKey ? app.renderer?.glb?.[glbKey] : null;
    if (!previewVerts) previewVerts = glbModel?.previewVerts || null;
    const meshEntry = previewVerts ? this._getMeshEntry(glbKey, previewVerts) : null;

    // 1. Draw procedural raymarched body OR starfield backdrop
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.progBody.p);
    const ub = this.progBody.u;
    gl.uniform2f(ub.uRes, w, h);
    gl.uniform1f(ub.uTime, time);

    let bodyKind = 4; // backdrop-only (for 3D GLB mesh turntable!)
    let c0 = [0.1, 0.25, 0.45], c1 = [0.22, 0.52, 0.38], c2 = [0.76, 0.56, 0.34], c3 = [0.96, 0.96, 0.92];
    let atmo = [0.38, 0.78, 0.96];
    let ringCol = [0.92, 0.78, 0.52];
    let hasRing = 0;
    let seed = 17.3;

    if (!meshEntry) {
      if (selected.kind === 'planet') {
        bodyKind = 0;
        const pl = selected.obj;
        c0 = pl.spaceColors[0]; c1 = pl.spaceColors[1]; c2 = pl.spaceColors[2]; c3 = pl.spaceColors[3];
        atmo = pl.atmoColor;
        ringCol = pl.ringColor || [0.9, 0.75, 0.48];
        hasRing = pl.hasRings ? 1 : 0;
        seed = pl.seed || 42;
      } else if (selected.kind === 'star' || (selected.kind === 'system' && !selected.obj?.isBlackHoleSector)) {
        bodyKind = 1;
        const st = selected.kind === 'star' ? selected.obj : selected.obj?.star;
        c0 = st?.coronaColor || [1.0, 0.48, 0.14];
        c1 = st?.color || [1.0, 0.84, 0.42];
        c2 = st?.coreColor || [1.0, 0.98, 0.90];
        atmo = st?.coronaColor || [1.0, 0.62, 0.22];
      } else if (selected.kind === 'blackhole' || (selected.kind === 'system' && selected.obj?.isBlackHoleSector)) {
        bodyKind = 2;
      } else if (selected.kind === 'uncharted') {
        bodyKind = 3;
      } else {
        // Signal / fallback holographic sphere while station GLB decodes
        bodyKind = 3;
      }
    }

    gl.uniform1i(ub.uKind, bodyKind);
    gl.uniform3fv(ub.uC0, c0);
    gl.uniform3fv(ub.uC1, c1);
    gl.uniform3fv(ub.uC2, c2);
    gl.uniform3fv(ub.uC3, c3);
    gl.uniform3fv(ub.uAtmo, atmo);
    gl.uniform3fv(ub.uRingCol, ringCol);
    gl.uniform1f(ub.uHasRing, hasRing);
    gl.uniform1f(ub.uSeed, seed);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. If real 3D GLB model is available, spin it smoothly on top of the starfield grid!
    if (meshEntry && meshEntry.count > 0) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.useProgram(this.progMesh.p);
      const um = this.progMesh.u;
      const yaw = time * 0.55;
      const pitch = 0.28 + Math.sin(time * 0.45) * 0.08;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      // Rx(pitch) * Ry(yaw)
      const rot = new Float32Array([
        cy, sp * sy, -cp * sy,
        0, cp, sp,
        sy, -sp * cy, cp * cy,
      ]);
      gl.uniformMatrix3fv(um.uRot, false, rot);
      gl.uniform1f(um.uAspect, w / Math.max(1, h));
      gl.uniform3fv(um.uAccent, accent);
      gl.uniform1f(um.uTime, time);
      gl.bindVertexArray(meshEntry.vao);
      gl.drawArrays(gl.TRIANGLES, 0, meshEntry.count);
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST);
    }
  }
}
