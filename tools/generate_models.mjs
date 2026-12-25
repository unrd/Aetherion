#!/usr/bin/env node
// ============================================================================
// AETHERION — HI-RES Non-Blocky Procedural 3D Model Generator (Offline Tool)
// Generates 18 sculpted indexed 3D assets (11-float vertex stride + u16/u32 EBO)
// into assets/models/*.json + assets/models/manifest.json.
//
// Techniques:
//  - Cubic Catmull-Rom / Hermite spline fuselage lofting (16-32 radial segs)
//  - NACA-style cambered airfoil wings & swept beveled fins
//  - Catmull-Clark subdivision for organic canopies, cowls & icosphere asteroids
//  - Rotational lathed domes, dishes, nozzles, reactor cores & beacons
//  - Beveled torus rings & chamfered hard-surface extrusions (ZERO raw cubes!)
//  - Crease-angle (36 deg) smooth-vs-hard normal splitting & index welding
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'assets', 'models');

const PI = Math.PI;
const TAU = PI * 2;
const CREASE_COS = Math.cos((36 * PI) / 180); // ~0.8090

// ---------------------------------------------------------------------------
// Vector & Color Helpers
// ---------------------------------------------------------------------------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
};
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function hexRgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hash3(x, y, z, seed = 1) {
  let h = Math.imul(Math.floor(x * 131) ^ seed, 374761393)
    + Math.imul(Math.floor(y * 197), 668265263)
    + Math.imul(Math.floor(z * 251), 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise3(x, y, z, seed = 1) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const g = (dx, dy, dz) => {
    let h = Math.imul((ix + dx) ^ seed, 374761393)
      + Math.imul(iy + dy, 668265263)
      + Math.imul(iz + dz, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const n00 = mix(g(0, 0, 0), g(1, 0, 0), ux);
  const n10 = mix(g(0, 1, 0), g(1, 1, 0), ux);
  const n01 = mix(g(0, 0, 1), g(1, 0, 1), ux);
  const n11 = mix(g(0, 1, 1), g(1, 1, 1), ux);
  return mix(mix(n00, n10, uy), mix(n01, n11, uy), uz);
}

function fbm3(x, y, z, seed = 1) {
  return smoothNoise3(x, y, z, seed) * 0.55
    + smoothNoise3(x * 2.07 + 7.1, y * 2.07 - 3.3, z * 2.07 + 11.7, seed + 17) * 0.30
    + smoothNoise3(x * 4.31 - 5.2, y * 4.31 + 9.4, z * 4.31 - 2.1, seed + 53) * 0.15;
}

// Catmull-Rom 1D/vector interpolation
function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
    0.5 * ((2 * p1[2]) + (-p0[2] + p2[2]) * t + (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * t2 + (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * t3),
  ];
}

function sampleSpline(pts, u) {
  const n = pts.length;
  if (n === 1) return pts[0];
  const f = clamp(u, 0, 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const t = f - i;
  const p0 = pts[Math.max(0, i - 1)];
  const p1 = pts[i];
  const p2 = pts[i + 1];
  const p3 = pts[Math.min(n - 1, i + 2)];
  return catmullRom(p0, p1, p2, p3, t);
}

// ---------------------------------------------------------------------------
// High-Craft Sculpted Mesh Builder with Crease-Angle Normal Splitting + EBO
// ---------------------------------------------------------------------------
function createSculptBuilder(defaultTag = 0.85) {
  const faces = []; // { pts: [vec3...], rgb: [r,g,b], mode, tag }
  let curTag = defaultTag;

  function setTag(t) { curTag = t; }

  function addTri(a, b, c, colorHex, mode = 0, tag = curTag) {
    const ab = sub(b, a), ac = sub(c, a);
    const cr = cross(ab, ac);
    if (len(cr) < 1e-9) return;
    const rgb = Array.isArray(colorHex) ? colorHex : hexRgb(colorHex);
    faces.push({ pts: [a, b, c], n: unit(cr), rgb, mode, tag });
  }

  function addQuad(a, b, c, d, colorHex, mode = 0, tag = curTag) {
    addTri(a, b, c, colorHex, mode, tag);
    addTri(a, c, d, colorHex, mode, tag);
  }

  // Super-ellipse / faceted-smooth fuselage ring in XY around (cx, cy, z)
  // shape: power exponent (1.0 = diamond, 2.0 = smooth ellipse, 3.2 = chined fuselage)
  function superRing(cx, cy, z, rx, ryTop, ryBot, segs = 16, chine = 2.2, ph = 0) {
    const ring = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU + ph;
      const ca = Math.cos(a), sa = Math.sin(a);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 2 / chine);
      const sy = Math.sign(sa) * Math.pow(Math.abs(sa), 2 / chine);
      const ry = sa >= 0 ? ryTop : ryBot;
      ring.push([cx + sx * rx, cy + sy * ry, z]);
    }
    return ring;
  }

  // Horizontal ring in XZ plane
  function ringXZ(cx, y, cz, rx, rz, segs = 16, ph = 0) {
    const ring = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU + ph;
      ring.push([cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz]);
    }
    return ring;
  }

  // Loft an array of closed rings with optional end caps
  function loft(rings, colorFn, modeFn = 0, capA = null, capB = null, tagFn = curTag) {
    const getC = (i, k) => (typeof colorFn === 'function' ? colorFn(i, k) : colorFn);
    const getM = (i, k) => (typeof modeFn === 'function' ? modeFn(i, k) : modeFn);
    const getT = (i, k) => (typeof tagFn === 'function' ? tagFn(i, k) : tagFn);

    for (let i = 0; i + 1 < rings.length; i++) {
      const A = rings[i], B = rings[i + 1], n = A.length;
      for (let k = 0; k < n; k++) {
        const l = (k + 1) % n;
        addQuad(A[k], A[l], B[l], B[k], getC(i, k), getM(i, k), getT(i, k));
      }
    }

    const cap = (R, col, flip) => {
      if (col === null) return;
      const center = R.reduce((acc, p) => add(acc, p), [0, 0, 0]).map((v) => v / R.length);
      const n = R.length;
      for (let k = 0; k < n; k++) {
        const l = (k + 1) % n;
        if (flip) addTri(center, R[l], R[k], col, 0, getT(0, k));
        else addTri(center, R[k], R[l], col, 0, getT(rings.length - 1, k));
      }
    };
    cap(rings[0], capA, true);
    cap(rings[rings.length - 1], capB, false);
  }

  // Spline-lofted fuselage: stations = [[z, y, rx, ryTop, ryBot, chine], ...]
  // Resamples stations smoothly via Catmull-Rom into `steps` axial rings!
  function splineLoft(stations, steps, segs, colorFn, modeFn = 0, capA = null, capB = null, tagFn = curTag, cx = 0) {
    const zPts = stations.map((s) => [s[0], s[1], s[2]]);
    const rPts = stations.map((s) => [s[3], s[4], s[5] ?? 2.2]);
    const rings = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const [z, y, rx] = sampleSpline(zPts, u);
      const [ryT, ryB, chine] = sampleSpline(rPts, u);
      rings.push(superRing(cx, y, z, Math.max(0.01, rx), Math.max(0.01, ryT), Math.max(0.01, ryB), segs, clamp(chine, 1.2, 4.0)));
    }
    loft(rings, colorFn, modeFn, capA, capB, tagFn);
  }

  // Rotational lathe around Y axis
  function lathe(cx, cz, profile, segs = 20, ph = 0, capBot = null, capTop = null, tag = curTag) {
    const rings = profile.map(([r, y]) => ringXZ(cx, y, cz, Math.max(0.005, r), Math.max(0.005, r), segs, ph));
    loft(
      rings,
      (i, k) => (typeof profile[i][2] === 'function' ? profile[i][2](i, k) : profile[i][2]),
      (i, k) => (typeof profile[i][3] === 'function' ? profile[i][3](i, k) : (profile[i][3] ?? 0)),
      capBot,
      capTop,
      tag,
    );
  }

  // Beveled torus ring around arbitrary center (cx, yOff, cz)
  function torusRingAt(cx, yOff, cz, R, segs, sec, colorFn, modeFn = 0, tag = curTag) {
    const getC = (i, k) => (typeof colorFn === 'function' ? colorFn(i, k) : colorFn);
    const getM = (i, k) => (typeof modeFn === 'function' ? modeFn(i, k) : modeFn);
    const m = sec.length;
    const rings = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      rings.push(sec.map(([dr, dy]) => [cx + ca * (R + dr), yOff + dy, cz + sa * (R + dr)]));
    }
    for (let i = 0; i < segs; i++) {
      const A = rings[i], B = rings[(i + 1) % segs];
      for (let k = 0; k < m; k++) {
        const l = (k + 1) % m;
        addQuad(A[k], A[l], B[l], B[k], getC(i, k), getM(i, k), tag);
      }
    }
  }

  // Beveled torus ring around Y axis
  function torusRing(R, yOff, segs, sec, colorFn, modeFn = 0, tag = curTag) {
    torusRingAt(0, yOff, 0, R, segs, sec, colorFn, modeFn, tag);
  }

  // Arbitrary oriented smooth tube / barrel / strut
  function tube(p0, p1, r0, r1, segs, colorHex, mode = 0, cap0 = null, cap1 = null, tag = curTag) {
    const dir = unit(sub(p1, p0));
    const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const rx = unit(cross(ref, dir));
    const ry = unit(cross(dir, rx));
    const mk = (c, rad) => Array.from({ length: segs }, (_, i) => {
      const a = (i / segs) * TAU;
      const ca = Math.cos(a) * rad, sa = Math.sin(a) * rad;
      return [c[0] + rx[0] * ca + ry[0] * sa, c[1] + rx[1] * ca + ry[1] * sa, c[2] + rx[2] * ca + ry[2] * sa];
    });
    loft([mk(p0, r0), mk(p1, r1)], colorHex, mode, cap0, cap1, tag);
  }

  // Chamfered 10-sided hard-surface armored pod / housing (NO raw cubes!)
  function chamferPod(cx, cy, cz, hx, hy, hz, bevel, colorHex, mode = 0, topHex = null, tag = curTag) {
    const bv = Math.min(bevel, hx * 0.42, hy * 0.42, hz * 0.42);
    const tCol = topHex ?? colorHex;
    const mkRing = (z, scaleX, scaleY) => {
      const x = hx * scaleX, y = hy * scaleY;
      const xb = Math.max(0.005, x - bv), yb = Math.max(0.005, y - bv);
      return [
        [cx + x, cy + yb, z], [cx + xb, cy + y, z],
        [cx - xb, cy + y, z], [cx - x, cy + yb, z],
        [cx - x, cy - yb, z], [cx - xb, cy - y, z],
        [cx + xb, cy - y, z], [cx + x, cy - yb, z],
      ];
    };
    const r0 = mkRing(cz + hz, 0.84, 0.84);
    const r1 = mkRing(cz + hz - bv, 1.0, 1.0);
    const r2 = mkRing(cz - hz + bv, 1.0, 1.0);
    const r3 = mkRing(cz - hz, 0.84, 0.84);
    loft([r0, r1, r2, r3], (i, k) => (k === 1 ? tCol : colorHex), mode, colorHex, colorHex, tag);
  }

  // NACA-style cambered airfoil wing lofted across spanwise stations:
  // stations = [{ x, y, zLead, zTrail, thick, camber, dihedral }, ...]
  function airfoilWing(stations, chordSegs = 8, topCol, botCol, edgeCol = topCol, tag = curTag) {
    const rings = [];
    for (const st of stations) {
      const ring = [];
      const chord = Math.max(0.05, st.zLead - st.zTrail);
      const th = st.thick;
      const camb = st.camber ?? 0.04;
      // Upper profile from trailing edge -> leading edge
      for (let i = 0; i <= chordSegs; i++) {
        const u = i / chordSegs; // 0 = trailing, 1 = leading
        const z = mix(st.zTrail, st.zLead, u);
        const env = Math.sin(Math.pow(clamp(1 - u, 0, 1), 0.72) * PI * 0.5 + u * 0.0) * 0.0; // smooth airfoil thickness
        const xN = 1 - u; // 0 at leading, 1 at trailing
        const yt = 5 * th * (0.2969 * Math.sqrt(Math.max(0, xN)) - 0.126 * xN - 0.3516 * xN * xN + 0.2843 * xN * xN * xN - 0.1015 * xN * xN * xN * xN);
        const yc = camb * chord * Math.sin(xN * PI);
        ring.push([st.x, st.y + yc + yt, z]);
      }
      // Lower profile from leading edge -> trailing edge
      for (let i = chordSegs - 1; i >= 1; i--) {
        const u = i / chordSegs;
        const z = mix(st.zTrail, st.zLead, u);
        const xN = 1 - u;
        const yt = 5 * th * (0.2969 * Math.sqrt(Math.max(0, xN)) - 0.126 * xN - 0.3516 * xN * xN + 0.2843 * xN * xN * xN - 0.1015 * xN * xN * xN * xN);
        const yc = camb * chord * Math.sin(xN * PI);
        ring.push([st.x, st.y + yc - yt * 0.72, z]);
      }
      rings.push(ring);
    }
    const nPts = rings[0].length;
    loft(
      rings,
      (i, k) => (k === 0 || k === chordSegs ? edgeCol : k < chordSegs ? topCol : botCol),
      0,
      edgeCol,
      edgeCol,
      tag,
    );
    return nPts;
  }

  // Smooth beveled multi-station slab for angled fins/strakes/decks (with chamfered edges)
  function beveledFin(stations, segs = 6, topCol, botCol, edgeCol = topCol, tag = curTag) {
    // stations: [[x, y, zLead, zTrail, halfThick], ...]
    const rings = stations.map(([x, y, zL, zT, ht]) => {
      const ch = zL - zT;
      return [
        [x, y, zL],
        [x, y + ht * 0.72, zL - ch * 0.14],
        [x, y + ht, zL - ch * 0.45],
        [x, y + ht * 0.78, zT + ch * 0.14],
        [x, y, zT],
        [x, y - ht * 0.78, zT + ch * 0.14],
        [x, y - ht, zL - ch * 0.45],
        [x, y - ht * 0.72, zL - ch * 0.14],
      ];
    });
    loft(rings, (i, k) => (k === 0 || k === 4 ? edgeCol : k < 4 ? topCol : botCol), 0, edgeCol, edgeCol, tag);
  }

  // Catmull-Clark Subdivision Surface from control quads
  function addSubdividedQuads(verts, quadIndices, iterations, colorFn, mode = 0, tag = curTag) {
    let V = verts.map((v) => [...v]);
    let Q = quadIndices.map((q) => [...q]);

    for (let it = 0; it < iterations; it++) {
      const facePts = Q.map((q) => {
        const s = q.reduce((a, idx) => add(a, V[idx]), [0, 0, 0]);
        return mul(s, 1 / q.length);
      });
      const edgeMap = new Map();
      const edgeList = [];
      const vertFaces = Array.from({ length: V.length }, () => []);
      const vertEdges = Array.from({ length: V.length }, () => new Set());

      const eKey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
      Q.forEach((q, fi) => {
        for (let k = 0; k < q.length; k++) {
          const a = q[k], b = q[(k + 1) % q.length];
          vertFaces[a].push(fi);
          const key = eKey(a, b);
          let e = edgeMap.get(key);
          if (!e) {
            e = { a: Math.min(a, b), b: Math.max(a, b), faces: [], idx: edgeList.length };
            edgeMap.set(key, e);
            edgeList.push(e);
          }
          e.faces.push(fi);
          vertEdges[a].add(e.idx);
          vertEdges[b].add(e.idx);
        }
      });

      const edgePts = edgeList.map((e) => {
        const mid = mul(add(V[e.a], V[e.b]), 0.5);
        if (e.faces.length === 2) {
          return mul(add(add(V[e.a], V[e.b]), add(facePts[e.faces[0]], facePts[e.faces[1]])), 0.25);
        }
        return mid;
      });

      const newVerts = V.map((v, vi) => {
        const fs = vertFaces[vi];
        const es = [...vertEdges[vi]];
        const bEdges = es.filter((ei) => edgeList[ei].faces.length < 2);
        if (bEdges.length >= 2) {
          let s = mul(v, 2);
          for (const ei of bEdges) {
            const e = edgeList[ei];
            s = add(s, mul(add(V[e.a], V[e.b]), 0.5));
          }
          return mul(s, 1 / (2 + bEdges.length));
        }
        const n = fs.length;
        if (n < 3) return v;
        const F = mul(fs.reduce((a, fi) => add(a, facePts[fi]), [0, 0, 0]), 1 / n);
        const R = mul(es.reduce((a, ei) => {
          const e = edgeList[ei];
          return add(a, mul(add(V[e.a], V[e.b]), 0.5));
        }, [0, 0, 0]), 1 / es.length);
        return mul(add(add(F, mul(R, 2)), mul(v, n - 3)), 1 / n);
      });

      const baseFaceIdx = newVerts.length;
      const baseEdgeIdx = baseFaceIdx + facePts.length;
      const outVerts = [...newVerts, ...facePts, ...edgePts];
      const outQuads = [];

      Q.forEach((q, fi) => {
        const fIdx = baseFaceIdx + fi;
        const m = q.length;
        for (let k = 0; k < m; k++) {
          const vCurr = q[k];
          const vNext = q[(k + 1) % m];
          const vPrev = q[(k - 1 + m) % m];
          const eNext = baseEdgeIdx + edgeMap.get(eKey(vCurr, vNext)).idx;
          const ePrev = baseEdgeIdx + edgeMap.get(eKey(vPrev, vCurr)).idx;
          outQuads.push([vCurr, eNext, fIdx, ePrev]);
        }
      });

      V = outVerts;
      Q = outQuads;
    }

    Q.forEach((q, qi) => {
      const c = typeof colorFn === 'function' ? colorFn(V[q[0]], qi) : colorFn;
      addQuad(V[q[0]], V[q[1]], V[q[2]], V[q[3]], c, mode, tag);
    });
  }

  // Subdivided Displaced Octahedron (subdiv=3 -> 512 tris, strictly in 350..650 budget!)
  function asteroidIcosphere(subdiv = 3, seed = 1337, rockA, rockB, oreCol, tag = curTag) {
    let verts = [
      [1, 0, 0], [-1, 0, 0],
      [0, 1, 0], [0, -1, 0],
      [0, 0, 1], [0, 0, -1],
    ];
    let tris = [
      [0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0],
      [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5],
    ];
    for (let s = 0; s < subdiv; s++) {
      const midCache = new Map();
      const getMid = (a, b) => {
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        if (midCache.has(key)) return midCache.get(key);
        const m = unit(mul(add(verts[a], verts[b]), 0.5));
        const idx = verts.length;
        verts.push(m);
        midCache.set(key, idx);
        return idx;
      };
      const next = [];
      for (const [a, b, c] of tris) {
        const ab = getMid(a, b), bc = getMid(b, c), ca = getMid(c, a);
        next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
      }
      tris = next;
    }

    const r = makeRng(seed);
    const craters = Array.from({ length: 5 }, () => ({
      dir: unit([r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]),
      rad: 0.34 + r() * 0.28,
      depth: 0.16 + r() * 0.14,
    }));
    const axisScale = [0.90 + r() * 0.28, 0.72 + r() * 0.24, 0.88 + r() * 0.28];

    const displaced = verts.map((v) => {
      const n1 = fbm3(v[0] * 1.85, v[1] * 1.85, v[2] * 1.85, seed);
      const ridge = 1 - Math.abs(fbm3(v[0] * 3.1, v[1] * 3.1, v[2] * 3.1, seed + 91) * 2 - 1);
      let rad = 0.72 + n1 * 0.36 + ridge * 0.14;
      for (const cr of craters) {
        const d = len(sub(v, cr.dir));
        if (d < cr.rad) {
          const u = d / cr.rad;
          if (u < 0.72) rad -= cr.depth * (1 - (u / 0.72) ** 2);
          else rad += cr.depth * 0.28 * (1 - Math.abs(u - 0.86) / 0.14);
        }
      }
      return [v[0] * rad * axisScale[0], v[1] * rad * axisScale[1], v[2] * rad * axisScale[2]];
    });

    tris.forEach(([a, b, c]) => {
      const center = mul(add(add(displaced[a], displaced[b]), displaced[c]), 1 / 3);
      const vein = fbm3(center[0] * 4.5, center[1] * 4.5, center[2] * 4.5, seed + 303);
      const col = vein > 0.67 ? oreCol : vein > 0.44 ? rockB : rockA;
      const mode = vein > 0.73 ? 1 : 0;
      addTri(displaced[a], displaced[b], displaced[c], col, mode, tag);
    });
  }

  // Finalize with Crease-Angle (36°) Normal Splitting + Vertex Welding -> Indexed EBO
  function finalize(recenter = false) {
    let cx = 0, cy = 0, cz = 0;
    if (recenter && faces.length > 0) {
      let count = 0;
      for (const f of faces) {
        for (const p of f.pts) {
          cx += p[0]; cy += p[1]; cz += p[2]; count++;
        }
      }
      cx /= count; cy /= count; cz /= count;
    }

    const posKey = (p) => `${Math.round(p[0] * 10000)},${Math.round(p[1] * 10000)},${Math.round(p[2] * 10000)}`;
    const cornerMap = new Map();
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi];
      for (let k = 0; k < 3; k++) {
        const key = `${posKey(f.pts[k])}|${Math.round(f.rgb[0] * 255)},${Math.round(f.rgb[1] * 255)},${Math.round(f.rgb[2] * 255)}|${f.mode}|${Math.round(f.tag * 100)}`;
        let list = cornerMap.get(key);
        if (!list) { list = []; cornerMap.set(key, list); }
        list.push({ fi, k });
      }
    }

    const vertFloats = [];
    const indices = [];
    const assigned = new Map(); // `${fi}_${k}` -> final vertex index

    for (const [, group] of cornerMap) {
      // Cluster corners inside this attribute+position bucket by crease angle <= 36°
      const clusters = [];
      for (const item of group) {
        const fn = faces[item.fi].n;
        let placed = false;
        for (const cl of clusters) {
          if (dot(cl.repN, fn) >= CREASE_COS) {
            cl.items.push(item);
            cl.sumN = add(cl.sumN, fn);
            placed = true;
            break;
          }
        }
        if (!placed) {
          clusters.push({ repN: fn, sumN: [...fn], items: [item] });
        }
      }

      for (const cl of clusters) {
        const avgN = unit(cl.sumN);
        const sample = cl.items[0];
        const f = faces[sample.fi];
        const p = f.pts[sample.k];
        const vIdx = vertFloats.length / 11;
        vertFloats.push(
          p[0] - cx, p[1] - cy, p[2] - cz,
          avgN[0], avgN[1], avgN[2],
          f.rgb[0], f.rgb[1], f.rgb[2],
          f.mode, f.tag,
        );
        for (const item of cl.items) {
          assigned.set(`${item.fi}_${item.k}`, vIdx);
        }
      }
    }

    for (let fi = 0; fi < faces.length; fi++) {
      indices.push(
        assigned.get(`${fi}_0`),
        assigned.get(`${fi}_1`),
        assigned.get(`${fi}_2`),
      );
    }

    const vertices = new Float32Array(vertFloats);
    const useU32 = (vertFloats.length / 11) > 65535;
    const idxArr = useU32 ? new Uint32Array(indices) : new Uint16Array(indices);
    return {
      vertices,
      indices: idxArr,
      iType: useU32 ? 'u32' : 'u16',
      triCount: faces.length,
      vertCount: vertFloats.length / 11,
      center: [cx, cy, cz],
      rawFaces: faces,
    };
  }

  return {
    setTag, addTri, addQuad, superRing, ringXZ, loft, splineLoft, lathe, torusRing, torusRingAt,
    tube, chamferPod, airfoilWing, beveledFin, addSubdividedQuads, asteroidIcosphere,
    finalize, faces,
  };
}

// Merge multiple un-recentered part builders into one combined indexed mesh
function mergeBuilders(builders) {
  const merged = createSculptBuilder();
  for (const b of builders) {
    for (const f of b.faces) merged.faces.push(f);
  }
  return merged.finalize(false);
}

// ===========================================================================
// 1. PLAYER STARFIGHTER — "Aetherion Mk.III" (8 Breakup Parts, ~3,400 tris)
// ===========================================================================
function buildPlayerShip() {
  const gold = 0xdfb13d, goldHi = 0xf8d465, ochre = 0xb58124;
  const steel = 0x455666, slate = 0x2c3844, dark = 0x161e26, white = 0xe5eff4;
  const glass = 0x52c8de, cyan = 0x7aeaff, green = 0x9cf246, orange = 0xff9830;

  const parts = [];

  // Part 0: Smooth Bezier/Spline Fuselage + Recessed Intakes + Dorsal Spine + Stinger
  {
    const b = createSculptBuilder(0.96);
    b.splineLoft([
      [5.65, -0.10, 0.04, 0.04, 0.04, 2.0],
      [4.95, -0.07, 0.24, 0.19, 0.16, 2.2],
      [4.15, -0.02, 0.48, 0.34, 0.28, 2.4],
      [2.85, 0.03, 0.72, 0.48, 0.38, 2.6],
      [1.20, 0.06, 0.92, 0.60, 0.46, 2.6],
      [-0.75, 0.05, 0.88, 0.56, 0.44, 2.5],
      [-2.35, 0.02, 0.62, 0.42, 0.35, 2.3],
      [-3.15, 0.00, 0.28, 0.20, 0.18, 2.1],
      [-3.62, 0.00, 0.05, 0.05, 0.05, 2.0],
    ], 10, 14, (i, k) => {
      if (k >= 9 && k <= 12) return slate;
      if (i <= 2) return dark;
      if (i === 3) return white;
      if (i >= 8) return steel;
      return i % 2 ? gold : goldHi;
    }, 0, null, dark);

    // Dorsal armored spine fairing + radiator louvers
    b.splineLoft([
      [0.10, 0.50, 0.34, 0.24, 0.08, 2.4],
      [-0.95, 0.54, 0.38, 0.26, 0.08, 2.4],
      [-2.10, 0.48, 0.28, 0.20, 0.08, 2.2],
      [-3.05, 0.32, 0.12, 0.10, 0.06, 2.0],
    ], 5, 10, steel, 0, steel, dark);

    for (let i = 0; i < 4; i++) {
      b.chamferPod(0, 0.72 - i * 0.035, -0.68 - i * 0.44, 0.22, 0.05, 0.13, 0.025, dark, 0, steel);
      b.chamferPod(0, 0.76 - i * 0.035, -0.70 - i * 0.44, 0.14, 0.025, 0.06, 0.012, cyan, 1);
    }
    // Ventral intake keel fairing
    b.chamferPod(0, -0.38, 1.30, 0.28, 0.12, 1.38, 0.05, dark, 0, slate);
    // Lateral intake cowls
    for (const s of [-1, 1]) {
      b.chamferPod(s * 0.84, -0.02, 1.45, 0.18, 0.22, 0.72, 0.05, dark, 0, steel);
    }
    parts.push(b);
  }

  // Part 1: Catmull-Clark Subdivided Bubble Canopy with Structural Bow Frames
  {
    const b = createSculptBuilder(0.64);
    const cz = [2.95, 2.35, 1.50, 0.55, -0.35];
    const cw = [0.09, 0.37, 0.47, 0.45, 0.24];
    const ct = [0.46, 0.94, 1.14, 1.05, 0.76];
    const verts = [];
    const quads = [];
    const ringPts = 6;
    cz.forEach((z, ri) => {
      const w = cw[ri], t = ct[ri], y = 0.42 + ri * 0.04;
      for (let k = 0; k < ringPts; k++) {
        const a = (k / (ringPts - 1)) * PI;
        verts.push([Math.cos(a) * w, y + Math.sin(a) * (t - y), z]);
      }
    });
    for (let ri = 0; ri + 1 < cz.length; ri++) {
      for (let k = 0; k + 1 < ringPts; k++) {
        const a = ri * ringPts + k;
        const bIdx = a + 1;
        const c = (ri + 1) * ringPts + k + 1;
        const d = (ri + 1) * ringPts + k;
        quads.push([a, bIdx, c, d]);
      }
    }
    b.addSubdividedQuads(verts, quads, 1, glass, 3);
    // Canopy bow frames
    for (const [z, w, y, t] of [[2.15, 0.38, 0.46, 0.98], [0.85, 0.47, 0.52, 1.11]]) {
      const pts = Array.from({ length: 7 }, (_, k) => {
        const a = (k / 6) * PI;
        return [Math.cos(a) * w * 1.04, y + Math.sin(a) * (t - y) + 0.025, z];
      });
      for (let k = 0; k + 1 < pts.length; k++) {
        b.tube(pts[k], pts[k + 1], 0.038, 0.038, 6, dark);
      }
    }
    parts.push(b);
  }

  // Parts 2 & 3: Port & Starboard Variable-Camber Airfoil Wings + Gatling Pods + Missiles
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.76);
    // Leading-edge root strake
    b.airfoilWing([
      { x: s * 0.72, y: 0.06, zLead: 2.30, zTrail: -0.28, thick: 0.24, camber: 0.03 },
      { x: s * 1.38, y: 0.04, zLead: 1.40, zTrail: -0.22, thick: 0.20, camber: 0.03 },
      { x: s * 1.74, y: 0.04, zLead: -0.05, zTrail: -0.35, thick: 0.16, camber: 0.02 },
    ], 5, goldHi, slate, ochre);

    // Swept main airfoil wing
    b.airfoilWing([
      { x: s * 0.95, y: 0.04, zLead: 1.08, zTrail: -1.96, thick: 0.26, camber: 0.04 },
      { x: s * 2.25, y: 0.00, zLead: 0.45, zTrail: -1.85, thick: 0.20, camber: 0.035 },
      { x: s * 3.55, y: -0.05, zLead: -0.05, zTrail: -1.68, thick: 0.14, camber: 0.03 },
      { x: s * 4.38, y: -0.08, zLead: -0.35, zTrail: -1.56, thick: 0.10, camber: 0.02 },
    ], 5, gold, slate, steel);

    // Chamfered conformal armor plate + nav beacon + flaps
    b.chamferPod(s * 1.75, 0.20, -0.45, 0.62, 0.08, 1.10, 0.04, steel, 0, goldHi);
    b.chamferPod(s * 1.75, 0.29, -0.35, 0.14, 0.035, 0.34, 0.015, green, 1);
    b.chamferPod(s * 3.15, 0.06, -0.82, 0.72, 0.035, 0.38, 0.018, white);
    b.chamferPod(s * 2.55, -0.02, -1.76, 1.08, 0.045, 0.16, 0.02, dark, 0, steel);

    // Rotary 3-barrel plasma autocannon pod
    b.chamferPod(s * 2.05, -0.26, 0.85, 0.21, 0.19, 1.02, 0.06, slate, 0, gold);
    for (let k = 0; k < 3; k++) {
      const a = (k * TAU) / 3;
      const bx = s * 2.05 + Math.cos(a) * 0.095;
      const by = -0.26 + Math.sin(a) * 0.095;
      b.tube([bx, by, 1.82], [bx, by, 3.36], 0.052, 0.040, 6, k === 0 ? steel : dark, 0, null, orange);
    }
    b.tube([s * 2.05, -0.26, 2.95], [s * 2.05, -0.26, 3.22], 0.13, 0.13, 8, orange, 1);

    // Underwing missile pylon + sculpted missile on rail
    b.chamferPod(s * 3.15, -0.24, -0.55, 0.055, 0.14, 0.65, 0.02, dark);
    b.splineLoft([
      [0.46, -0.40, 0.015, 0.015, 0.015, 2.0],
      [0.14, -0.40, 0.09, 0.09, 0.09, 2.0],
      [-0.55, -0.40, 0.09, 0.09, 0.09, 2.0],
      [-1.16, -0.40, 0.075, 0.075, 0.075, 2.0],
    ], 4, 8, (i) => (i <= 1 ? 0xd03828 : white), 0, null, dark, curTagSafe(0.76), s * 3.15);
    parts.push(b);
  }

  // Parts 4 & 5: Twin Heavy Ion Engine Nacelles + 16-Petal Exhaust Nozzles
  // (Nozzle center MUST match renderer.js: [+-1.18, -0.02, -3.45])
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.86);
    const ex = s * 1.18;
    b.splineLoft([
      [1.48, -0.04, 0.34, 0.34, 0.30, 2.6],
      [0.50, -0.02, 0.49, 0.45, 0.41, 2.4],
      [-1.65, -0.02, 0.53, 0.49, 0.45, 2.4],
      [-2.85, -0.02, 0.45, 0.42, 0.40, 2.2],
    ], 6, 14, (i, k) => (i === 2 ? gold : k >= 8 && k <= 12 ? dark : steel), 0, dark, null, 0.86, ex);
    b.tube([ex, -0.04, 1.48], [ex, -0.04, 1.32], 0.28, 0.22, 10, dark);
    for (let i = 0; i < 3; i++) {
      b.chamferPod(ex, 0.47, -0.42 - i * 0.56, 0.26, 0.055, 0.14, 0.02, i === 1 ? goldHi : dark);
    }
    // 16-petal articulated vectoring exhaust shroud + glowing ion core
    const nRing0 = b.superRing(ex, -0.02, -2.85, 0.44, 0.41, 0.41, 16, 2.0);
    const nRing1 = b.superRing(ex, -0.02, -3.54, 0.34, 0.32, 0.32, 16, 2.0);
    const nRing2 = b.superRing(ex, -0.02, -3.28, 0.26, 0.24, 0.24, 16, 2.0);
    b.loft([nRing0, nRing1, nRing2], (i, k) => (i === 1 ? dark : k % 2 ? dark : steel));
    b.loft([
      b.superRing(ex, -0.02, -3.32, 0.25, 0.23, 0.23, 12, 2.0),
      b.superRing(ex, -0.02, -3.10, 0.10, 0.10, 0.10, 12, 2.0),
    ], cyan, 2, cyan, null);
    parts.push(b);
  }

  // Parts 6 & 7: Canted Wingtip Stabilizers
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.60);
    b.chamferPod(s * 4.42, -0.08, -0.95, 0.16, 0.15, 0.88, 0.04, dark, 0, steel);
    b.beveledFin([
      [s * 4.42, 0.04, -0.18, -1.78, 0.065],
      [s * 4.62, 1.06, -0.58, -1.90, 0.055],
      [s * 4.70, 1.44, -0.74, -1.96, 0.040],
    ], 8, gold, gold, white);
    b.beveledFin([
      [s * 4.42, -0.10, -0.60, -1.75, 0.055],
      [s * 4.42, -0.96, -0.95, -1.68, 0.035],
    ], 6, slate, dark, steel);
    b.chamferPod(s * 4.64, 1.44, -0.82, 0.075, 0.075, 0.16, 0.025, s > 0 ? green : orange, 1);
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}

function curTagSafe(t) { return t; }

// ===========================================================================
// 2. PIRATE RAIDER DRONE (5 Parts, 1,100–1,800 tris)
// ===========================================================================
function buildPirateRaider() {
  const hull = 0x262b35, dark = 0x12151c, crimson = 0xc43228, rust = 0x7c201a, steel = 0x5c6672, eye = 0xff5a22;
  const parts = [];

  // Part 0: Curved Sensor-Cowl Central Hull
  {
    const b = createSculptBuilder(0.95);
    b.splineLoft([
      [3.95, -0.05, 0.05, 0.05, 0.05, 2.0],
      [2.60, 0.00, 0.62, 0.40, 0.34, 2.3],
      [0.80, 0.06, 1.05, 0.62, 0.50, 2.4],
      [-1.10, 0.02, 0.92, 0.56, 0.46, 2.2],
      [-2.15, 0.00, 0.55, 0.38, 0.34, 2.0],
    ], 14, 18, (i) => (i <= 3 ? crimson : i <= 9 ? hull : dark), 0, null, dark);
    // Curved glowing sensor visor cowl + intake cheeks
    b.chamferPod(0, 0.36, 1.50, 0.54, 0.15, 0.34, 0.05, eye, 2);
    for (const s of [-1, 1]) {
      b.chamferPod(s * 0.72, -0.08, 1.15, 0.18, 0.16, 0.65, 0.05, rust, 0, crimson);
    }
    // Sculpted 16-petal rear thruster bell
    b.tube([0, 0, -1.95], [0, 0, -2.45], 0.54, 0.40, 16, dark, 0, null, 0xff7b22);
    b.tube([0, 0, -2.45], [0, 0, -2.15], 0.36, 0.16, 12, 0xff7b22, 2);
    parts.push(b);
  }

  // Parts 1 & 2: Crescent Swept Blades + Angled Gun Pods
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.75);
    b.airfoilWing([
      { x: s * 0.92, y: 0.02, zLead: 0.95, zTrail: -1.25, thick: 0.22, camber: 0.03 },
      { x: s * 1.90, y: -0.05, zLead: 1.25, zTrail: -1.00, thick: 0.18, camber: 0.03 },
      { x: s * 2.85, y: -0.12, zLead: 1.45, zTrail: -0.75, thick: 0.14, camber: 0.025 },
      { x: s * 3.50, y: -0.18, zLead: 1.55, zTrail: -0.55, thick: 0.11, camber: 0.02 },
    ], 7, hull, dark, crimson);
    b.beveledFin([
      [s * 3.45, -1.05, 1.35, -0.55, 0.11],
      [s * 3.45, 0.00, 1.65, -0.55, 0.13],
      [s * 3.45, 0.65, 1.10, -0.60, 0.09],
    ], 6, crimson, rust, dark);
    b.chamferPod(s * 1.65, -0.28, 0.35, 0.20, 0.16, 0.65, 0.05, dark, 0, steel);
    b.tube([s * 1.65, -0.32, 0.55], [s * 1.65, -0.32, 2.45], 0.14, 0.085, 10, steel, 0, dark, eye);
    b.tube([s * 2.45, -0.14, 0.35], [s * 2.45, -0.14, -0.85], 0.22, 0.18, 10, rust, 0, dark, eye);
    parts.push(b);
  }

  // Part 3: Dorsal Crest Fin + Antenna
  {
    const b = createSculptBuilder(0.62);
    b.beveledFin([
      [0, 0.50, 0.65, -1.65, 0.11],
      [0, 1.05, 0.15, -1.72, 0.09],
      [0, 1.42, -0.25, -1.78, 0.06],
    ], 6, crimson, rust, dark);
    b.tube([0, 0.95, -0.45], [0, 1.65, -1.15], 0.06, 0.03, 8, steel);
    parts.push(b);
  }

  // Part 4: Ventral Keel Fin
  {
    const b = createSculptBuilder(0.62);
    b.beveledFin([
      [0, -0.45, 0.45, -1.25, 0.10],
      [0, -1.10, -0.15, -1.15, 0.06],
    ], 6, dark, steel, crimson);
    b.chamferPod(0, -0.58, 0.25, 0.18, 0.14, 0.55, 0.04, steel, 0, dark);
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}

// ===========================================================================
// 3. PIRATE INTERCEPTOR FIGHTER (5 Parts, 1,200–1,900 tris)
// ===========================================================================
function buildPirateInterceptor() {
  const hull = 0x2a2433, dark = 0x13111c, magenta = 0xd9385a, gold = 0xf08c2e, steel = 0x5f687a, cyan = 0xff6242;
  const parts = [];

  // Part 0: Sleek Dart Spline Fuselage + Twin Dorsal Intakes
  {
    const b = createSculptBuilder(0.95);
    b.splineLoft([
      [4.95, -0.04, 0.03, 0.03, 0.03, 2.0],
      [3.20, 0.00, 0.36, 0.24, 0.20, 2.4],
      [1.10, 0.06, 0.72, 0.44, 0.34, 2.5],
      [-1.05, 0.04, 0.84, 0.48, 0.38, 2.4],
      [-2.60, 0.00, 0.56, 0.34, 0.28, 2.1],
      [-3.15, 0.00, 0.18, 0.14, 0.14, 2.0],
    ], 14, 18, (i) => (i <= 3 ? magenta : i >= 11 ? steel : hull), 0, null, dark);
    b.chamferPod(0, 0.40, 1.35, 0.26, 0.14, 0.85, 0.05, cyan, 3);
    for (const s of [-1, 1]) {
      b.tube([s * 0.48, 0.34, 1.15], [s * 0.52, 0.32, -1.65], 0.20, 0.26, 12, dark, 0, steel, magenta);
      b.beveledFin([
        [s * 0.40, -0.05, 2.85, 1.65, 0.05],
        [s * 1.15, -0.10, 2.35, 1.75, 0.03],
      ], 6, magenta, dark, gold);
    }
    parts.push(b);
  }

  // Parts 1 & 2: Needle Forward-Swept Wings + Lance Barrels
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.75);
    b.airfoilWing([
      { x: s * 0.75, y: 0.02, zLead: -0.25, zTrail: -2.25, thick: 0.18, camber: 0.03 },
      { x: s * 1.65, y: 0.04, zLead: 0.75, zTrail: -1.35, thick: 0.15, camber: 0.03 },
      { x: s * 2.55, y: 0.07, zLead: 1.75, zTrail: -0.45, thick: 0.12, camber: 0.025 },
      { x: s * 3.85, y: 0.12, zLead: 3.10, zTrail: 1.65, thick: 0.08, camber: 0.02 },
    ], 7, hull, dark, magenta);
    b.chamferPod(s * 2.45, -0.06, 0.55, 0.18, 0.14, 0.75, 0.04, dark, 0, magenta);
    b.tube([s * 2.55, -0.06, 0.45], [s * 2.55, -0.06, 3.50], 0.11, 0.05, 10, steel, 0, dark, gold);
    b.chamferPod(s * 3.85, 0.12, 2.55, 0.08, 0.08, 0.55, 0.025, gold, 1);
    parts.push(b);
  }

  // Part 3: Dorsal Razor Stabilizer
  {
    const b = createSculptBuilder(0.62);
    b.beveledFin([
      [0, 0.42, -0.20, -2.30, 0.09],
      [0, 1.05, -0.70, -2.45, 0.07],
      [0, 1.52, -1.18, -2.58, 0.045],
    ], 6, magenta, dark, gold);
    parts.push(b);
  }

  // Part 4: Twin Aft Thruster Cluster
  {
    const b = createSculptBuilder(0.84);
    for (const s of [-1, 1]) {
      b.tube([s * 0.55, 0, -2.15], [s * 0.55, 0, -3.18], 0.34, 0.28, 14, steel, 0, dark, cyan);
      b.tube([s * 0.55, 0, -3.18], [s * 0.55, 0, -2.88], 0.24, 0.10, 12, cyan, 2);
    }
    b.chamferPod(0, 0, -2.55, 0.52, 0.18, 0.38, 0.04, dark, 0, magenta);
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}

// ===========================================================================
// 4. PIRATE GUNSHIP (6 Parts, 1,600–2,400 tris)
// ===========================================================================
function buildPirateGunship() {
  const hull = 0x352c2a, dark = 0x171416, crimson = 0xb83622, bronze = 0xc8742a, steel = 0x5c6470, glow = 0xff7028;
  const parts = [];

  // Part 0: Twin-Hull Armored Core + Chin Turret
  {
    const b = createSculptBuilder(0.95);
    b.splineLoft([
      [4.55, -0.10, 0.18, 0.14, 0.14, 2.5],
      [3.20, -0.02, 1.15, 0.68, 0.56, 2.8],
      [1.00, 0.06, 1.62, 0.92, 0.76, 2.9],
      [-1.50, 0.04, 1.54, 0.88, 0.72, 2.8],
      [-3.10, 0.00, 1.05, 0.64, 0.54, 2.5],
    ], 14, 18, (i) => (i <= 3 ? crimson : i >= 11 ? dark : hull), 0, dark, dark);
    b.chamferPod(0, 0.78, 1.45, 0.62, 0.22, 0.72, 0.06, glow, 3);
    // Chin ball turret + twin barrels
    b.lathe(0, 2.15, [[0.42, -0.95, steel], [0.54, -0.68, dark], [0.34, -0.45, crimson]], 14);
    for (const s of [-1, 1]) {
      b.tube([s * 0.22, -0.78, 2.20], [s * 0.22, -0.78, 3.65], 0.08, 0.055, 10, steel, 0, null, glow);
    }
    parts.push(b);
  }

  // Parts 1 & 2: Port & Starboard Armored Wings + Ventral Missile Racks
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.75);
    b.airfoilWing([
      { x: s * 1.45, y: 0.05, zLead: 1.65, zTrail: -1.95, thick: 0.34, camber: 0.03 },
      { x: s * 2.45, y: -0.02, zLead: 1.35, zTrail: -1.80, thick: 0.28, camber: 0.03 },
      { x: s * 3.55, y: -0.10, zLead: 0.90, zTrail: -1.55, thick: 0.21, camber: 0.025 },
      { x: s * 4.60, y: -0.22, zLead: 0.40, zTrail: -1.25, thick: 0.16, camber: 0.02 },
    ], 7, hull, dark, bronze);
    b.chamferPod(s * 2.85, -0.42, 0.25, 0.48, 0.22, 0.95, 0.06, dark, 0, crimson);
    b.tube([s * 4.25, -0.20, -0.65], [s * 4.25, -0.20, 1.45], 0.16, 0.10, 10, steel, 0, dark, glow);
    for (let k = -1; k <= 1; k += 2) {
      b.tube([s * (2.85 + k * 0.18), -0.42, 0.80], [s * (2.85 + k * 0.18), -0.42, 1.55], 0.11, 0.03, 10, glow, 1);
    }
    parts.push(b);
  }

  // Parts 3 & 4: Armored Engine Cowls + Heavy Nozzles
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.85);
    b.splineLoft([
      [0.45, 0.12, 0.56, 0.52, 0.48, 2.5],
      [-1.40, 0.10, 0.68, 0.62, 0.58, 2.5],
      [-3.15, 0.06, 0.58, 0.52, 0.48, 2.2],
      [-3.70, 0.06, 0.42, 0.38, 0.36, 2.0],
    ], 8, 16, (i) => (i >= 4 && i <= 5 ? bronze : steel), 0, dark, glow, 0.85, s * 1.92);
    b.tube([s * 1.92, 0.06, -3.72], [s * 1.92, 0.06, -3.35], 0.34, 0.15, 12, glow, 2);
    parts.push(b);
  }

  // Part 5: Dorsal Heavy Sensor & Turret Blister
  {
    const b = createSculptBuilder(0.64);
    b.lathe(0, -0.35, [
      [1.08, 0.78, dark], [0.96, 1.15, crimson], [0.68, 1.45, bronze], [0.24, 1.64, glow, 2],
    ], 16);
    for (const s of [-1, 1]) {
      b.tube([s * 0.28, 1.18, -0.35], [s * 0.28, 1.24, 1.65], 0.10, 0.07, 10, steel);
    }
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}

// ===========================================================================
// 5. NPC HEAVY BULK FREIGHTER (~2,800 tris)
// ===========================================================================
function buildNpcFreighter() {
  const hull = 0x526474, light = 0x74899c, dark = 0x1a232c, rust = 0xb55930;
  const gold = 0xe4b243, cyan = 0x72d6e8, warm = 0xffa63e;
  const b = createSculptBuilder(0.92);

  // Main spine & armored forward prow (+Z)
  b.splineLoft([
    [73, -1, 1.8, 1.6, 1.6, 2.0],
    [62, 0, 11.2, 7.2, 7.0, 2.6],
    [44, 1, 15.2, 10.2, 9.2, 2.8],
    [0, 0, 12.8, 8.6, 8.2, 2.8],
    [-48, 0, 12.2, 8.2, 8.0, 2.8],
    [-64, 0, 16.4, 11.2, 10.2, 2.7],
    [-75, 0, 12.8, 8.8, 8.0, 2.4],
  ], 14, 16, (i, k) => (i <= 2 ? gold : i >= 11 ? dark : k >= 10 && k <= 14 ? dark : hull), 0, null, dark);

  // Elevated Command Bridge Tower + Panoramic Visor
  b.setTag(0.80);
  b.splineLoft([
    [50, 9.5, 9.6, 3.8, 2.0, 2.8],
    [44, 15.5, 11.5, 3.8, 2.0, 2.8],
    [38, 21.0, 8.2, 2.4, 1.4, 2.6],
  ], 5, 14, (i) => (i >= 2 && i <= 3 ? light : hull), 0, hull, dark);
  b.chamferPod(0, 16.5, 52.0, 8.2, 2.1, 1.8, 0.4, cyan, 1);
  b.tube([0, 22, 38], [0, 35, 35], 1.7, 0.45, 10, dark);
  b.lathe(0, 35, [[1.6, 35, warm, 2], [0.5, 38, warm, 2]], 10);

  // 2x3 Ribbed Cylindrical Cargo Tanks
  b.setTag(0.68);
  for (const s of [-1, 1]) {
    b.tube([s * 22, 0, 40], [s * 22, 0, -56], 3.2, 3.2, 10, dark);
    for (let k = 0; k < 3; k++) {
      const cz = 22 - k * 28;
      const col = k === 1 ? gold : rust;
      b.splineLoft([
        [cz + 11.8, 0, 6.2, 6.2, 6.2, 2.0],
        [cz + 9.2, 0, 10.8, 10.8, 10.8, 2.0],
        [cz, 0, 11.2, 11.2, 11.2, 2.0],
        [cz - 9.2, 0, 10.8, 10.8, 10.8, 2.0],
        [cz - 11.8, 0, 6.2, 6.2, 6.2, 2.0],
      ], 6, 14, (i, j) => (i >= 2 && i <= 4 ? (j % 4 === 0 ? light : col) : dark), 0, dark, dark, 0.68, s * 21);
      b.tube([s * 10, 0, cz], [s * 19, 0, cz], 3.0, 3.0, 8, hull);
    }
    b.airfoilWing([
      { x: s * 14, y: 0, zLead: -45, zTrail: -69, thick: 2.2, camber: 0.02 },
      { x: s * 34, y: -2, zLead: -56, zTrail: -71, thick: 1.0, camber: 0.02 },
    ], 5, hull, dark, gold);
    b.tube([s * 34, -2, -62], [s * 34, 1.8, -62], 1.5, 0.9, 8, s > 0 ? 0x8ef256 : 0xff7432, 2);
  }

  // 4 Massive Sculpted Aft Ion Drive Bells (exact plume coordinates [+-11, +-5.5, -77])
  b.setTag(0.84);
  for (const [ex, ey] of [[-11, 5.5], [11, 5.5], [-11, -5.5], [11, -5.5]]) {
    b.splineLoft([
      [-65, ey, 5.8, 5.8, 5.8, 2.0],
      [-78, ey, 4.7, 4.7, 4.7, 2.0],
      [-75, ey, 3.5, 3.5, 3.5, 2.0],
    ], 4, 14, (i) => (i <= 1 ? hull : dark), 0, null, cyan, 0.84, ex);
    b.tube([ex, ey, -75.5], [ex, ey, -72.0], 3.2, 1.4, 12, cyan, 2);
  }

  return b.finalize(false);
}

// ===========================================================================
// 6. NPC PATROL CORVETTE (~1,800 tris)
// ===========================================================================
function buildNpcCorvette() {
  const white = 0xdce8f0, teal = 0x3b8ea5, steel = 0x465b6c, dark = 0x18232d, cyan = 0x72d6e8, glass = 0x52c8de;
  const b = createSculptBuilder(0.92);

  b.splineLoft([
    [16.0, 0.0, 0.35, 0.35, 0.35, 2.0],
    [10.8, 0.2, 2.8, 1.8, 1.6, 2.5],
    [2.5, 0.4, 4.5, 2.6, 2.2, 2.6],
    [-8.5, 0.2, 3.8, 2.2, 1.9, 2.5],
    [-14.2, 0.0, 2.1, 1.4, 1.3, 2.3],
  ], 16, 20, (i, k) => (k >= 12 && k <= 17 ? dark : i <= 4 ? teal : white), 0, null, dark);

  // Glossy canopy
  b.setTag(0.64);
  b.splineLoft([
    [9.4, 1.85, 1.5, 0.7, 0.2, 2.2],
    [5.4, 2.35, 2.1, 0.95, 0.2, 2.2],
    [2.0, 1.80, 1.4, 0.55, 0.2, 2.2],
  ], 7, 14, glass, 3, glass, dark);

  // Rotating Dorsal Autocannon Turret + Mast
  b.setTag(0.78);
  b.lathe(0, -3.5, [
    [2.1, 2.3, steel], [1.7, 3.6, teal], [0.8, 4.2, dark],
  ], 16);
  for (const s of [-1, 1]) {
    b.tube([s * 0.42, 3.2, -3.5], [s * 0.42, 3.3, 2.8], 0.28, 0.18, 10, dark);
  }
  b.tube([0, 2.1, -8.2], [0, 5.4, -9.2], 0.35, 0.14, 8, steel, 0, null, cyan);

  // Swept Wings & Twin Ion Nacelles (nozzle centers [+-4.5, 0, -14.2])
  b.setTag(0.74);
  for (const s of [-1, 1]) {
    b.airfoilWing([
      { x: s * 3.6, y: 0.0, zLead: 4.4, zTrail: -9.8, thick: 0.65, camber: 0.03 },
      { x: s * 7.4, y: -0.2, zLead: 0.4, zTrail: -9.3, thick: 0.46, camber: 0.025 },
      { x: s * 11.0, y: -0.4, zLead: -3.5, zTrail: -8.8, thick: 0.28, camber: 0.02 },
    ], 7, white, dark, teal);
    b.chamferPod(s * 6.5, -0.35, 1.0, 0.45, 0.32, 1.8, 0.12, dark, 0, teal);
    b.tube([s * 6.5, -0.35, 2.6], [s * 6.5, -0.35, 6.2], 0.18, 0.12, 8, steel, 0, null, cyan);
    b.splineLoft([
      [-5.6, 0, 1.65, 1.65, 1.65, 2.0],
      [-10.2, 0, 1.85, 1.85, 1.85, 2.0],
      [-14.4, 0, 1.25, 1.25, 1.25, 2.0],
    ], 6, 16, (i) => (i === 2 ? teal : steel), 0, dark, cyan, 0.84, s * 4.5);
    b.tube([s * 4.5, 0, -14.4], [s * 4.5, 0, -12.8], 0.95, 0.4, 14, cyan, 2);
  }

  return b.finalize(false);
}

// ===========================================================================
// 7. NPC SCOUT SKIFF (~1,150 tris)
// ===========================================================================
function buildNpcScout() {
  const amber = 0xdf9432, steel = 0x4d5e6c, dark = 0x1a222b, cyan = 0x72d6e8, warm = 0xffbd48, glass = 0x62d4e8;
  const b = createSculptBuilder(0.92);

  b.splineLoft([
    [6.5, 0.0, 0.28, 0.28, 0.28, 2.0],
    [3.8, 0.1, 2.2, 1.5, 1.3, 2.2],
    [-0.8, 0.2, 2.6, 1.7, 1.5, 2.2],
    [-5.3, 0.0, 1.7, 1.2, 1.1, 2.2],
  ], 12, 16, (i, k) => (k >= 10 && k <= 14 ? dark : i <= 4 ? amber : steel), 0, warm, dark);

  b.setTag(0.64);
  b.splineLoft([
    [3.5, 1.15, 1.3, 0.8, 0.2, 2.0],
    [1.6, 1.38, 1.5, 0.85, 0.2, 2.0],
    [0.0, 1.15, 1.3, 0.65, 0.2, 2.0],
  ], 6, 14, glass, 3, glass, dark);

  // Dorsal radar dish & ventral scanner pod
  b.setTag(0.80);
  b.lathe(0, -1.8, [[0.3, 1.4, dark], [1.1, 1.9, steel], [1.2, 2.0, amber], [0.2, 2.3, cyan, 2]], 12);
  b.chamferPod(0, -1.3, 0.8, 0.85, 0.35, 1.3, 0.12, dark, 0, amber);

  b.setTag(0.76);
  for (const s of [-1, 1]) {
    b.tube([s * 2.1, 0, 0.5], [s * 4.5, -0.2, -1.2], 0.55, 0.45, 10, dark);
    b.splineLoft([
      [1.8, -0.2, 0.88, 0.88, 0.88, 2.0],
      [-4.7, -0.2, 0.72, 0.72, 0.72, 2.0],
    ], 6, 14, amber, 0, dark, cyan, 0.76, s * 4.6);
    b.tube([s * 4.6, -0.2, -4.8], [s * 4.6, -0.2, -3.7], 0.54, 0.2, 12, cyan, 2);
  }

  return b.finalize(false);
}

// ===========================================================================
// 8. ORBITAL CITADEL STATION (~5,400 tris)
// ===========================================================================
function buildStationOrbital() {
  const steel = 0x566a7d, lightSteel = 0x73889b, mid = 0x374656, dark = 0x19232d;
  const panel = 0x204d6c, gold = 0xe8b84b, rust = 0xa85534, cyan = 0x72d6e8, warm = 0xffad48;
  const b = createSculptBuilder(0.95);

  // 1. 28-seg Lathed Citadel Spire
  b.lathe(0, 0, [
    [4, -278, cyan, 2], [16, -242, dark, 0], [28, -210, mid, 0], [22, -182, dark, 0],
    [38, -148, steel, 0], [44, -96, mid, 0], [54, -56, steel, 0], [76, -42, dark, 0],
    [82, -24, (i, k) => (k % 2 ? mid : steel), 0], [82, 24, (i, k) => (k % 2 ? steel : lightSteel), 0],
    [74, 44, dark, 0], [56, 62, steel, 0], [48, 108, mid, 0],
    [52, 128, (i, k) => (k % 2 ? cyan : dark), (i, k) => (k % 2 ? 1 : 0)],
    [46, 146, steel, 0], [34, 186, mid, 0], [38, 202, gold, 0], [24, 224, lightSteel, 0],
    [14, 268, mid, 0], [5, 336, steel, 0], [2, 344, warm, 2],
  ], 28, 0, cyan, warm);

  // Geodesic glass observation dome + parabolic top dish + outer sensor ring
  b.setTag(0.66);
  b.lathe(0, 0, [[24, 224, 0x4cb8d4, 3], [22, 238, 0x4cb8d4, 3], [15, 250, dark, 0]], 20, 0.25, null, dark);
  b.lathe(0, 0, [[12, 294, dark, 0], [34, 308, lightSteel, 0], [36, 312, gold, 0], [14, 302, mid, 0]], 24);
  b.torusRing(66, 202, 24, [[-4, 3], [0, 5], [4, 3], [4, -3], [0, -5], [-4, -3]], (i, k) => (k === 1 ? gold : steel), 0);

  // 8 Exterior Spine Ribs
  b.setTag(0.84);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    b.tube([ca * 46, -140, sa * 46], [ca * 62, -46, sa * 62], 5.5, 7.5, 10, i % 2 ? steel : mid);
    b.tube([ca * 62, 46, sa * 62], [ca * 44, 184, sa * 44], 7.0, 4.5, 10, i % 2 ? lightSteel : steel);
    if (i % 2 === 0) b.tube([ca * 50, -56, sa * 50], [ca * 50, 56, sa * 50], 3.5, 3.5, 10, gold);
  }

  // 3 Beveled Habitat Rings (36, 28, 26 segs)
  b.setTag(0.74);
  const mainSec = [[-22, 10], [-14, 19], [14, 19], [23, 10], [23, -10], [14, -19], [-14, -19], [-22, -10]];
  b.torusRing(202, 0, 36, mainSec, (i, k) => {
    if (k === 3 && i % 2 === 0) return i % 4 === 0 ? warm : cyan;
    if (k === 1) return i % 5 === 0 ? gold : lightSteel;
    if (k === 5 || k === 6) return dark;
    return i % 2 === 0 ? steel : mid;
  }, (i, k) => (k === 3 && i % 2 === 0 ? (i % 4 === 0 ? 2 : 1) : 0));

  const upperSec = [[-13, 6], [-8, 12], [8, 12], [14, 6], [14, -6], [8, -12], [-8, -12], [-13, -6]];
  b.torusRing(142, 128, 28, upperSec, (i, k) => (k === 3 && i % 2 ? cyan : k === 1 ? (i % 4 === 0 ? rust : steel) : k >= 5 ? dark : mid),
    (i, k) => (k === 3 && i % 2 ? 1 : 0));

  const lowerSec = [[-11, 5], [-6, 10], [6, 10], [11, 5], [11, -5], [6, -10], [-6, -10], [-11, -5]];
  b.torusRing(126, -124, 26, lowerSec, (i, k) => (k === 3 && i % 2 === 0 ? warm : k === 1 ? (i % 4 === 0 ? gold : mid) : k >= 5 ? dark : steel),
    (i, k) => (k === 3 && i % 2 === 0 ? 1 : 0));

  // 4 Docking Bays + Truss Spokes + Swept Solar Radiator Wings + Habitat Pods
  b.setTag(0.60);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    b.tube([ca * 74, 0, sa * 74], [ca * 116, 0, sa * 116], 22, 17, 16, dark, 0, null, cyan);
    b.tube([ca * 112, 0, sa * 112], [ca * 119, 0, sa * 119], 19, 19, 16, gold);
    // Ring-mounted comms towers on main habitat ring
    b.lathe(ca * 202, sa * 202, [[8, 19, dark], [6, 36, steel], [3, 52, gold], [1.2, 62, cyan, 2]], 12);
    for (let st = 1; st <= 3; st++) {
      const r = 128 + st * 18;
      b.tube([ca * r - sa * 15, -8, sa * r + ca * 15], [ca * r - sa * 15, -3, sa * r + ca * 15], 2.5, 1.2, 8, warm, 2);
      b.tube([ca * r + sa * 15, -8, sa * r - ca * 15], [ca * r + sa * 15, -3, sa * r - ca * 15], 2.5, 1.2, 8, warm, 2);
    }
    const ad = a + PI / 4, cd = Math.cos(ad), sd = Math.sin(ad);
    b.tube([cd * 76, 0, sd * 76], [cd * 182, 0, sd * 182], 12, 9, 12, steel);
    b.tube([cd * 50, 128, sd * 50], [cd * 130, 128, sd * 130], 7, 6, 10, mid);
    b.tube([cd * 44, -124, sd * 44], [cd * 116, -124, sd * 116], 6.5, 5.5, 10, mid);
    b.tube([cd * 176, 12, sd * 176], [cd * 136, 120, sd * 136], 4.5, 4.0, 8, gold);
    b.tube([cd * 176, -12, sd * 176], [cd * 120, -116, sd * 120], 4.5, 4.0, 8, steel);
    // Outer habitation dome pod on ring diagonal
    b.lathe(cd * 202, sd * 202, [[10, -24, dark], [14, -16, steel], [14, 16, lightSteel], [9, 25, 0x4cb8d4, 3]], 14);

    b.tube([cd * 222, 0, sd * 222], [cd * 316, 0, sd * 316], 7, 3.5, 10, dark);
    const tx = -sd, tz = cd;
    for (const side of [-1, 1]) {
      const mk = (r, off) => [cd * r + tx * side * off, 0, sd * r + tz * side * off];
      const p0 = mk(234, 9), p1 = mk(246, 46), p2 = mk(304, 38), p3 = mk(316, 8);
      b.addQuad([p0[0], 2.2, p0[2]], [p1[0], 1.4, p1[2]], [p2[0], 1.4, p2[2]], [p3[0], 1.8, p3[2]], panel);
      b.addQuad([p0[0], -2.2, p0[2]], [p3[0], -1.8, p3[2]], [p2[0], -1.4, p2[2]], [p1[0], -1.4, p1[2]], dark);
      b.addQuad([p0[0], 2.2, p0[2]], [p0[0], -2.2, p0[2]], [p1[0], -1.4, p1[2]], [p1[0], 1.4, p1[2]], cyan);
      b.addQuad([p1[0], 1.4, p1[2]], [p1[0], -1.4, p1[2]], [p2[0], -1.4, p2[2]], [p2[0], 1.4, p2[2]], cyan);
      b.addQuad([p2[0], 1.4, p2[2]], [p2[0], -1.4, p2[2]], [p3[0], -1.8, p3[2]], [p3[0], 1.8, p3[2]], cyan);
    }
  }

  return b.finalize(false);
}

// ===========================================================================
// 9. AIRBORNE TRADING PORT ("ПОРТ «АЭРОС»", ~5,100 tris)
// ===========================================================================
function buildAirPort() {
  const cream = 0xe8dfd0, bronze = 0xc89242, teal = 0x3b8ea5, dark = 0x1b242f;
  const steel = 0x5c7084, cyan = 0x72e6ff, amber = 0xffae3d, glass = 0x64d6ec;
  const b = createSculptBuilder(0.95);

  // 1. Tiered Repulsor Core Spire & Control Tower
  b.lathe(0, 0, [
    [2.5, -42, cyan, 2], [11, -34, dark, 0], [18, -24, bronze, 0], [28, -14, steel, 0],
    [34, -4, cream, 0], [32, 8, steel, 0], [24, 18, dark, 0], [16, 28, cream, 0],
    [18, 36, (i, k) => (k % 2 ? glass : dark), (i, k) => (k % 2 ? 3 : 0)],
    [13, 44, bronze, 0], [6, 56, steel, 0], [1.8, 72, amber, 2],
  ], 28, 0, cyan, amber);

  // Comms Dish & Rotating Beacon Collar
  b.setTag(0.64);
  b.lathe(0, 0, [[5, 58, dark], [14, 63, cream], [15, 65, bronze], [6, 61, steel]], 22);
  b.torusRing(36, 12, 24, [[-3, 2], [0, 3.5], [3, 2], [3, -2], [0, -3.5], [-3, -2]], (i, k) => (k === 1 ? bronze : steel), 0);

  // 2. Main Outer Repulsor Docking Ring (R = 78m matching hull bounds!)
  b.setTag(0.76);
  const ringSec = [[-11, 4], [-7, 8], [7, 8], [11, 4], [11, -4], [7, -8], [-7, -8], [-11, -4]];
  b.torusRing(78, 0, 40, ringSec, (i, k) => {
    if (k === 1) return i % 4 === 0 ? bronze : cream;
    if (k === 3 && i % 2 === 0) return i % 4 === 0 ? amber : cyan;
    return k >= 5 ? dark : steel;
  }, (i, k) => (k === 3 && i % 2 === 0 ? 1 : 0));

  // Inner & Lower Repulsor Levitation Rings
  b.torusRing(42, -16, 28, [[-5, 3], [0, 5], [5, 3], [5, -3], [0, -5], [-5, -3]],
    (i, k) => (k === 4 ? cyan : dark),
    (i, k) => (k === 4 ? 2 : 0));
  b.torusRing(56, 18, 28, [[-3.5, 2], [0, 3.5], [3.5, 2], [3.5, -2], [0, -3.5], [-3.5, -2]],
    (i, k) => (k === 1 ? cream : steel), 0);

  // 3. Three Open Landing Decks + Hangar Arches + Guide Beacons + Moored Sky-Barges
  b.setTag(0.86);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    const tx = -sa, tz = ca;
    // Spoke gantry to deck + upper suspension cable strut
    b.tube([ca * 30, 0, sa * 30], [ca * 72, 0, sa * 72], 5.2, 4.4, 10, steel);
    b.tube([ca * 26, 18, sa * 26], [ca * 76, 4, sa * 76], 2.2, 1.8, 8, bronze);
    // Landing Pad Platform (at r = 94)
    const cx = ca * 94, cz = sa * 94;
    b.lathe(cx, cz, [
      [14, -5.5, dark], [20, -2.5, steel], [23, 0.5, cream], [21, 1.8, teal],
    ], 18, a, dark, teal);
    // Landing guide beacons + holographic approach arch
    for (const s of [-1, 1]) {
      const bx = cx + tx * s * 17, bz = cz + tz * s * 17;
      b.tube([bx, 1.8, bz], [bx, 8.2, bz], 1.2, 0.65, 8, amber, 2);
      b.lathe(cx + tx * s * 14, cz + tz * s * 14, [[3.2, 1.8, dark], [3.2, 6.2, bronze], [2.4, 7.6, cream]], 10);
    }
    b.tube([cx - tx * 16, 8.2, cz - tz * 16], [cx + tx * 16, 8.2, cz + tz * 16], 0.9, 0.9, 8, cyan, 1);

    // Moored Sky-Barge + Cargo Pods hovering beside port spoke
    const ba = a + PI / 3, bca = Math.cos(ba), bsa = Math.sin(ba);
    const bPos = [bca * 60, -8, bsa * 60];
    b.tube([bca * 42, -4, bsa * 42], bPos, 1.2, 1.0, 8, bronze);
    b.lathe(bPos[0], bPos[2], [
      [3.5, -14, dark], [6.8, -10, bronze], [6.8, -5, cream], [3.0, -2, teal],
    ], 14);
    b.tube([bPos[0] - bsa * 7, -9, bPos[2] + bca * 7], [bPos[0] + bsa * 7, -9, bPos[2] - bca * 7], 2.2, 2.2, 10, steel, 0, amber, amber);
  }

  // 4. Six Wind Stabilizer Vanes & Ducted Repulsor Turbines
  b.setTag(0.60);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + PI / 6, ca = Math.cos(a), sa = Math.sin(a);
    b.tube([ca * 24, -18, sa * 24], [ca * 46, -34, sa * 46], 2.4, 1.0, 10, teal);
    b.tube([ca * 22, 18, sa * 22], [ca * 36, 36, sa * 36], 1.8, 0.8, 10, bronze);
    // Ducted repulsor pod around outer ring
    const rx = ca * 78, rz = sa * 78;
    b.lathe(rx, rz, [
      [4.5, -12, cyan, 2], [6.5, -8, dark], [7.2, 0, steel], [6.2, 8, bronze], [3.5, 11, dark],
    ], 14);
    b.torusRingAt(rx, -6, rz, 7.2, 14, [[-0.8, 0.8], [0.8, 0.8], [0.8, -0.8], [-0.8, -0.8]], cyan, 1);
  }

  return b.finalize(false);
}

// ===========================================================================
// 10. BOSS 1: «КРОВАВЫЙ БАСТИОН» (8 Parts: shield_gen=6, gunwing_l=2, gunwing_r=3)
// ===========================================================================
function buildBossBastion() {
  const obsidian = 0x1c212b, slate = 0x333c4a, crimson = 0xc83226, darkRed = 0x781c18, amber = 0xff8c28;
  const parts = [];

  // Part 0 (immutable): Jagged Dreadnought Ram Prow
  {
    const b = createSculptBuilder(0.95);
    b.splineLoft([
      [34.5, 0.0, 0.5, 0.5, 0.5, 2.0],
      [24.0, 0.5, 5.4, 3.8, 3.2, 2.6],
      [14.0, 0.8, 7.8, 4.8, 4.0, 2.8],
      [5.5, 1.0, 9.2, 5.5, 4.7, 2.8],
    ], 16, 24, (i, k) => (i <= 4 || k % 6 === 0 ? crimson : obsidian), 0, null, slate);
    b.chamferPod(0, 3.8, 14.5, 3.5, 0.9, 4.2, 0.35, amber, 2);
    for (const s of [-1, 1]) {
      b.beveledFin([
        [s * 4.5, 0.2, 24, 8, 0.9],
        [s * 8.8, -0.5, 17, 6, 0.6],
      ], 6, crimson, obsidian, amber);
      b.tube([s * 3.8, -1.2, 16], [s * 2.8, -1.2, 28], 0.9, 0.5, 12, steelCol(), 0, darkRed, amber);
      for (let r = 0; r < 3; r++) {
        b.chamferPod(s * 6.0, 2.2, 10 + r * 4.5, 1.1, 0.4, 1.1, 0.2, slate, 0, crimson);
      }
    }
    parts.push(b);
  }

  // Part 1 (immutable): Mid Warship Hull & Ventral Armor Core
  {
    const b = createSculptBuilder(0.86);
    b.splineLoft([
      [6.2, 1.0, 9.2, 5.6, 4.8, 2.8],
      [-5.0, 1.0, 10.6, 6.2, 5.2, 2.8],
      [-15.0, 0.9, 10.4, 6.0, 5.0, 2.7],
      [-26.5, 0.5, 7.6, 4.8, 4.2, 2.5],
    ], 18, 24, (i, k) => (k === 3 || k === 21 || i % 5 === 0 ? crimson : obsidian), 0, slate, obsidian);
    b.lathe(0, -4, [[5.6, 5.6, slate], [5.0, 7.2, obsidian]], 20);
    b.chamferPod(0, 6.8, 2.0, 3.2, 0.9, 1.4, 0.3, amber, 2);
    // Broadside armor ribs & secondary batteries
    for (const s of [-1, 1]) {
      for (let z = -18; z <= 2; z += 6.5) {
        b.chamferPod(s * 9.8, 1.2, z, 1.2, 1.8, 1.8, 0.35, slate, 0, crimson);
        b.tube([s * 10.4, 1.2, z], [s * 13.8, 1.2, z + 1.5], 0.45, 0.30, 10, darkRed, 0, null, amber);
      }
    }
    parts.push(b);
  }

  // Part 2 (zone gunwing_l): Port Heavy Armored Gunwing
  // Part 3 (zone gunwing_r): Starboard Heavy Armored Gunwing
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.75);
    b.airfoilWing([
      { x: s * 8.4, y: 0.2, zLead: 10.5, zTrail: -18.5, thick: 2.3, camber: 0.03 },
      { x: s * 13.5, y: -0.1, zLead: 12.2, zTrail: -14.8, thick: 1.9, camber: 0.03 },
      { x: s * 18.8, y: -0.5, zLead: 14.0, zTrail: -10.5, thick: 1.4, camber: 0.025 },
      { x: s * 24.8, y: -1.1, zLead: 15.2, zTrail: -6.5, thick: 1.0, camber: 0.02 },
    ], 10, slate, obsidian, crimson);
    b.chamferPod(s * 16.5, 0.5, 6.0, 2.8, 1.7, 5.4, 0.5, darkRed, 0, crimson);
    b.lathe(s * 16.5, 2.5, [[2.4, 2.0, slate], [1.8, 3.6, crimson], [0.8, 4.4, darkRed]], 16);
    b.tube([s * 16.0, 0.5, 8.5], [s * 16.0, 0.5, 22.5], 1.15, 0.68, 14, darkRed, 0, null, amber);
    b.tube([s * 18.2, 0.5, 7.5], [s * 18.2, 0.5, 19.5], 0.85, 0.52, 14, steelCol(), 0, null, amber);
    b.tube([s * 14.2, 0.5, 6.5], [s * 14.2, 0.5, 18.0], 0.78, 0.45, 12, steelCol(), 0, null, amber);
    b.chamferPod(s * 22.0, -0.8, 4.0, 1.2, 0.9, 4.5, 0.3, obsidian, 0, amber);
    parts.push(b);
  }

  // Parts 4 & 5 (immutable): Twin Heavy Aft Drive Nacelles (nozzles at [+-10.5, 0, -28])
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.74);
    b.splineLoft([
      [-8.5, 0, 3.6, 3.6, 3.6, 2.2],
      [-15.0, 0, 4.4, 4.4, 4.4, 2.2],
      [-22.0, 0, 4.2, 4.2, 4.2, 2.2],
      [-28.2, 0, 3.1, 3.1, 3.1, 2.0],
    ], 12, 22, (i) => (i === 4 || i === 8 ? crimson : obsidian), 0, crimson, amber, 0.74, s * 10.5);
    b.torusRingAt(s * 10.5, 0, -18, 4.5, 18, [[-0.5, 0.6], [0.5, 0.6], [0.5, -0.6], [-0.5, -0.6]], slate, 0);
    b.tube([s * 10.5, 0, -28.4], [s * 10.5, 0, -25.0], 2.5, 1.0, 16, amber, 2);
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * TAU + PI / 4;
      b.chamferPod(s * 10.5 + Math.cos(a) * 4.1, Math.sin(a) * 4.1, -20, 0.55, 0.55, 4.2, 0.18, darkRed, 0, crimson);
    }
    parts.push(b);
  }

  // Part 6 (zone shield_gen at [0, 13, -4]): Dorsal Shield Generator Tower + Blade Spine
  {
    const b = createSculptBuilder(0.62);
    b.lathe(0, -4, [
      [5.4, 6.2, slate], [4.8, 8.8, obsidian], [4.2, 11.2, slate], [3.6, 13.0, crimson], [2.4, 15.6, amber, 2],
    ], 24);
    b.torusRingAt(0, 10.5, -4, 4.9, 24, [[-0.7, 0.6], [0.7, 0.6], [0.7, -0.6], [-0.7, -0.6]], crimson, 0);
    b.torusRingAt(0, 13.2, -4, 4.2, 24, [[-0.6, 0.5], [0.6, 0.5], [0.6, -0.5], [-0.6, -0.5]], amber, 2);
    b.beveledFin([
      [0, 7.2, -5.5, -24.5, 0.7],
      [0, 11.0, -7.2, -23.5, 0.55],
      [0, 14.2, -8.8, -22.5, 0.45],
    ], 8, crimson, obsidian, amber);
    parts.push(b);
  }

  // Part 7 (immutable): Ventral Blade Spine
  {
    const b = createSculptBuilder(0.62);
    b.beveledFin([
      [0, -5.2, 6.5, -16.5, 0.6],
      [0, -10.5, 3.5, -14.5, 0.4],
    ], 6, obsidian, darkRed, crimson);
    b.lathe(0, -5, [[3.2, -5.5, darkRed], [2.4, -8.5, obsidian], [1.2, -10.5, amber, 2]], 16);
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}
function steelCol() { return 0x4b5668; }

// ===========================================================================
// 11. BOSS 2: «НОСИТЕЛЬ РОЯ «ОМЕГА» (8 Parts: aft_engines=4, jammer_spire=6, drone_bay=7)
// ===========================================================================
function buildBossOmega() {
  const carapace = 0x241d34, voidDark = 0x120f1c, bioTeal = 0x2d8a8e, swarmViolet = 0x8642d6, coreCyan = 0x58f0ff;
  const parts = [];

  // Part 0 (immutable): Organic Prow Carapace
  {
    const b = createSculptBuilder(0.95);
    b.splineLoft([
      [30.5, 0.0, 1.2, 1.0, 1.0, 2.0],
      [22.0, 0.5, 6.8, 4.2, 3.8, 2.5],
      [14.0, 0.8, 9.6, 5.2, 4.4, 2.6],
      [7.5, 1.0, 11.2, 5.8, 4.8, 2.6],
    ], 16, 24, (i, k) => (i <= 4 || k % 4 === 0 ? swarmViolet : carapace), 0, null, voidDark);
    b.chamferPod(0, 2.8, 18, 2.8, 1.0, 4.5, 0.4, coreCyan, 2);
    for (const s of [-1, 1]) {
      b.tube([s * 5.2, 1.2, 12], [s * 2.5, 0.8, 27], 1.1, 0.4, 12, bioTeal, 0, null, coreCyan);
    }
    parts.push(b);
  }

  // Part 1 (immutable): Asymmetric Central Carrier Hull
  {
    const b = createSculptBuilder(0.86);
    b.splineLoft([
      [8, 1.0, 11.5, 5.9, 4.9, 2.6],
      [-2, 1.2, 12.8, 6.5, 5.3, 2.7],
      [-10, 1.0, 12.2, 6.2, 5.0, 2.7],
      [-18, 0.6, 9.8, 5.0, 4.2, 2.5],
    ], 18, 24, (i, k) => (k % 3 === 0 ? bioTeal : carapace), 0, voidDark, voidDark);
    // Bio-carapace ribs along spine
    for (let z = -14; z <= 4; z += 4.5) {
      b.torusRingAt(0, 1.0, z, 8.8, 18, [[-1.0, 0.8], [1.0, 0.8], [1.0, -0.8], [-1.0, -0.8]], swarmViolet, 0);
    }
    parts.push(b);
  }

  // Part 2 (immutable): Port Asymmetric Wing Sponson
  {
    const b = createSculptBuilder(0.76);
    b.airfoilWing([
      { x: -10.5, y: 0.4, zLead: 12, zTrail: -16, thick: 2.2, camber: 0.04 },
      { x: -17.5, y: 1.0, zLead: 8, zTrail: -17, thick: 1.8, camber: 0.035 },
      { x: -24.5, y: 1.5, zLead: 4, zTrail: -18, thick: 1.4, camber: 0.03 },
      { x: -30.5, y: 2.8, zLead: -4, zTrail: -20, thick: 0.8, camber: 0.02 },
    ], 10, carapace, voidDark, swarmViolet);
    b.lathe(-20, -4, [[3.5, -1.5, voidDark], [4.2, 1.4, bioTeal], [2.4, 3.6, coreCyan, 2]], 16);
    b.tube([-16, 0.8, 4], [-16, 0.8, 16], 1.1, 0.5, 12, swarmViolet, 0, null, coreCyan);
    parts.push(b);
  }

  // Part 3 (immutable): Starboard Twin-Prong Carrier Wing
  {
    const b = createSculptBuilder(0.76);
    b.airfoilWing([
      { x: 10.5, y: 0.4, zLead: 14, zTrail: -14, thick: 2.2, camber: 0.04 },
      { x: 16.5, y: -0.2, zLead: 16, zTrail: -11, thick: 1.7, camber: 0.035 },
      { x: 22.5, y: -0.8, zLead: 18, zTrail: -8, thick: 1.3, camber: 0.03 },
      { x: 28.5, y: -1.6, zLead: 20, zTrail: -2, thick: 0.8, camber: 0.02 },
    ], 10, carapace, voidDark, bioTeal);
    b.lathe(19, 5, [[3.5, -2.0, voidDark], [4.2, 0.8, swarmViolet], [2.4, 2.8, coreCyan, 2]], 16);
    b.tube([18, -0.4, 6], [18, -0.4, 22], 1.1, 0.5, 12, bioTeal, 0, null, coreCyan);
    parts.push(b);
  }

  // Part 4 (zone aft_engines at [0, 0, -24]): Quad Nacelle Cluster
  {
    const b = createSculptBuilder(0.76);
    for (const [ex, ey] of [[-7.5, 3.8], [7.5, 3.8], [-7.5, -3.8], [7.5, -3.8]]) {
      b.splineLoft([
        [-13, ey, 3.2, 3.2, 3.2, 2.0],
        [-21, ey, 3.7, 3.7, 3.7, 2.0],
        [-26, ey, 3.4, 3.4, 3.4, 2.0],
        [-30.5, ey, 2.6, 2.6, 2.6, 2.0],
      ], 10, 18, (i) => (i >= 4 && i <= 6 ? swarmViolet : voidDark), 0, voidDark, coreCyan, 0.76, ex);
      b.tube([ex, ey, -30.6], [ex, ey, -27.2], 2.1, 0.9, 14, coreCyan, 2);
    }
    b.chamferPod(0, 0, -22, 6.2, 3.4, 3.2, 0.6, carapace);
    parts.push(b);
  }

  // Part 5 (immutable): Ventral Armored Keel
  {
    const b = createSculptBuilder(0.68);
    b.beveledFin([
      [0, -4.5, 2, -19, 0.9],
      [0, -9.5, -3, -17, 0.5],
    ], 8, voidDark, carapace, bioTeal);
    parts.push(b);
  }

  // Part 6 (zone jammer_spire at [0, 14, -12]): Tall Dorsal Swarm Jammer Spire
  {
    const b = createSculptBuilder(0.60);
    b.lathe(0, -12, [
      [4.8, 5.5, voidDark], [4.0, 9.5, carapace], [3.2, 13.5, swarmViolet], [2.2, 17.5, bioTeal], [1.1, 21.5, coreCyan, 2],
    ], 22);
    b.torusRingAt(0, 11.5, -12, 4.8, 22, [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]], bioTeal, 0);
    b.torusRingAt(0, 14.5, -12, 4.2, 22, [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]], coreCyan, 2);
    b.torusRingAt(0, 17.5, -12, 3.2, 20, [[-0.4, 0.4], [0.4, 0.4], [0.4, -0.4], [-0.4, -0.4]], swarmViolet, 1);
    parts.push(b);
  }

  // Part 7 (zone drone_bay at [0, -7, 10]): Ventral Drone Launch Bay Pod
  {
    const b = createSculptBuilder(0.62);
    b.splineLoft([
      [19.0, -6.5, 3.2, 2.2, 2.2, 2.4],
      [12.5, -7.2, 5.8, 3.0, 3.0, 2.6],
      [6.5, -7.0, 5.4, 2.8, 2.8, 2.6],
      [1.0, -6.5, 4.2, 2.4, 2.4, 2.4],
    ], 12, 20, (i) => (i >= 4 && i <= 7 ? bioTeal : carapace), 0, coreCyan, voidDark);
    b.chamferPod(0, -8.5, 10.5, 3.4, 0.9, 4.5, 0.35, coreCyan, 2);
    for (const s of [-1, 1]) {
      b.chamferPod(s * 4.2, -7.2, 10.0, 0.9, 1.1, 3.8, 0.25, swarmViolet, 0, bioTeal);
    }
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}

// ===========================================================================
// 12. BOSS 3: «ОСАДНЫЙ ЛИНКОР «ЛЕВИАФАН» (8 Parts: prow_lance=0, citadel=1, reactor_l=2, reactor_r=3)
// ===========================================================================
function buildBossLeviathanClean() {
  const hull = 0x263240, armor = 0x455668, dark = 0x131922, gold = 0xe8b43c, lance = 0xff5a2a, cyan = 0x6ce8ff;
  const parts = [];

  // Part 0 (zone prow_lance at [0, 1, 24]): Siege Lance Prow
  {
    const b = createSculptBuilder(0.95);
    b.splineLoft([
      [39.0, 1.0, 0.6, 0.6, 0.6, 2.0],
      [30.0, 1.0, 3.0, 2.3, 2.1, 2.4],
      [23.0, 1.0, 4.8, 3.4, 3.0, 2.5],
      [17.5, 1.0, 6.4, 4.2, 3.8, 2.6],
    ], 14, 22, (i) => (i <= 4 ? gold : armor), 0, lance, dark);
    for (const s of [-1, 1]) {
      b.tube([s * 2.2, 1.0, 18.0], [s * 1.4, 1.0, 38.5], 0.90, 0.45, 14, dark, 0, null, lance);
    }
    // Focusing accelerator rings along lance
    for (const [z, rad] of [[24, 4.6], [29, 3.8], [34, 2.8]]) {
      b.torusRingAt(0, 1.0, z, rad, 18, [[-0.45, 0.45], [0.45, 0.45], [0.45, -0.45], [-0.45, -0.45]], lance, 1);
    }
    b.chamferPod(0, 1.0, 26.5, 1.6, 1.2, 7.5, 0.4, lance, 2);
    parts.push(b);
  }

  // Part 1 (zone citadel at [0, 12, 2]): Multi-Deck Command Citadel
  {
    const b = createSculptBuilder(0.62);
    b.splineLoft([
      [11.5, 6.0, 5.2, 2.6, 1.2, 2.6],
      [4.0, 10.2, 6.6, 3.4, 1.5, 2.6],
      [-2.0, 10.5, 6.2, 3.2, 1.5, 2.6],
      [-8.0, 7.5, 4.8, 2.4, 1.2, 2.4],
    ], 12, 20, (i) => (i >= 4 && i <= 7 ? gold : armor), 0, dark, dark);
    b.lathe(0, 2.0, [
      [4.6, 11.2, hull], [3.8, 14.5, armor], [2.4, 17.5, gold], [1.2, 20.5, armor], [0.5, 23.0, cyan, 2],
    ], 20);
    b.torusRingAt(0, 15.0, 2.0, 4.2, 18, [[-0.4, 0.4], [0.4, 0.4], [0.4, -0.4], [-0.4, -0.4]], cyan, 1);
    b.chamferPod(0, 12.2, 7.5, 3.8, 0.8, 1.2, 0.25, cyan, 1);
    parts.push(b);
  }

  // Part 2 (zone reactor_l at [-16, 2, -6]) & Part 3 (zone reactor_r at [16, 2, -6])
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.74);
    b.tube([s * 9.5, 1.5, -6], [s * 15.5, 2.0, -6], 2.0, 2.0, 14, dark);
    b.lathe(s * 16, -6, [
      [2.2, -3.5, dark], [4.6, -1.5, armor], [5.4, 2.0, lance, 2], [4.6, 5.5, armor], [2.2, 7.5, gold],
    ], 22);
    b.torusRingAt(s * 16, 2.0, -6, 6.0, 24, [[-0.6, 0.8], [0.6, 0.8], [0.6, -0.8], [-0.6, -0.8]], gold, 0);
    b.torusRingAt(s * 16, 4.8, -6, 4.8, 20, [[-0.4, 0.5], [0.4, 0.5], [0.4, -0.5], [-0.4, -0.5]], lance, 1);
    b.torusRingAt(s * 16, -0.8, -6, 4.8, 20, [[-0.4, 0.5], [0.4, 0.5], [0.4, -0.5], [-0.4, -0.5]], lance, 1);
    parts.push(b);
  }

  // Part 4 (immutable): Main Armored Midsection Hull
  {
    const b = createSculptBuilder(0.86);
    b.splineLoft([
      [18.5, 0.8, 8.2, 5.2, 4.6, 2.8],
      [6.0, 0.8, 11.4, 6.2, 5.4, 2.8],
      [-8.0, 0.6, 12.0, 6.4, 5.4, 2.8],
      [-26.0, 0.0, 9.2, 5.2, 4.6, 2.6],
    ], 20, 24, (i, k) => (k === 3 || k === 21 || i % 6 === 0 ? gold : hull), 0, dark, dark);
    for (const s of [-1, 1]) {
      for (let z = -16; z <= 10; z += 8) {
        b.lathe(s * 9.5, z, [[1.8, 4.8, armor], [1.4, 6.2, hull], [0.7, 6.8, dark]], 12);
        b.tube([s * 9.5, 5.6, z], [s * 9.5, 5.6, z + 5.2], 0.35, 0.22, 8, dark, 0, null, lance);
      }
    }
    parts.push(b);
  }

  // Parts 5 & 6 (immutable): Port & Starboard Armored Flanks + Aft Heavy Nacelles
  for (const s of [-1, 1]) {
    const b = createSculptBuilder(0.78);
    b.airfoilWing([
      { x: s * 10.0, y: 0.4, zLead: 12.0, zTrail: -22.0, thick: 2.6, camber: 0.02 },
      { x: s * 16.0, y: -0.1, zLead: 8.0, zTrail: -23.0, thick: 2.0, camber: 0.02 },
      { x: s * 22.5, y: -0.6, zLead: 4.0, zTrail: -24.0, thick: 1.5, camber: 0.02 },
    ], 9, armor, dark, gold);
    b.splineLoft([
      [-11, 0.2, 3.6, 3.6, 3.6, 2.2],
      [-21, 0.2, 4.4, 4.4, 4.4, 2.2],
      [-29, 0.2, 4.2, 4.2, 4.2, 2.2],
      [-33.5, 0.2, 3.0, 3.0, 3.0, 2.0],
    ], 12, 22, (i) => (i >= 8 ? gold : hull), 0, dark, cyan, 0.78, s * 12.5);
    b.torusRingAt(s * 12.5, 0.2, -24, 4.6, 18, [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]], gold, 0);
    b.tube([s * 12.5, 0.2, -33.6], [s * 12.5, 0.2, -29.8], 2.5, 1.0, 16, cyan, 2);
    parts.push(b);
  }

  // Part 7 (immutable): Ventral Armored Spine & Keel Stabilizer
  {
    const b = createSculptBuilder(0.66);
    b.beveledFin([
      [0, -4.8, 12.0, -24.0, 1.0],
      [0, -11.5, 4.0, -20.0, 0.55],
    ], 8, hull, dark, gold);
    parts.push(b);
  }

  return { parts, combined: mergeBuilders(parts) };
}

// ===========================================================================
// 13-15. ASTEROID A / B / C (Displaced Subdivided Icospheres, 350–650 tris)
// ===========================================================================
function buildAsteroidVariant(seed, rockA, rockB, oreCol) {
  const b = createSculptBuilder(0.0);
  b.asteroidIcosphere(3, seed, rockA, rockB, oreCol, 0.0);
  return b.finalize(false);
}

// ===========================================================================
// 16-18. PROPS & MUNITIONS: Missile, Aero Buoy, Black Box (250–600 tris)
// ===========================================================================
function buildHiResMissile() {
  const dark = 0x1a222c, white = 0xeaf2f6, red = 0xd93829, steel = 0x5c6e7e, fire = 0xffa638;
  const b = createSculptBuilder(0.88);
  b.splineLoft([
    [2.30, 0, 0.02, 0.02, 0.02, 2.0],
    [1.75, 0, 0.22, 0.22, 0.22, 2.0],
    [1.05, 0, 0.25, 0.25, 0.25, 2.0],
    [0.55, 0, 0.26, 0.26, 0.26, 2.0],
    [-1.65, 0, 0.24, 0.24, 0.24, 2.0],
    [-2.08, 0, 0.17, 0.17, 0.17, 2.0],
  ], 10, 14, (i) => (i <= 1 ? dark : i === 4 ? red : i >= 8 ? steel : white), 0, null, fire);

  b.setTag(0.72);
  for (let i = 0; i < 4; i++) {
    const a = (i * PI) / 2 + PI / 4, c = Math.cos(a), s = Math.sin(a);
    const p0 = [c * 0.22, s * 0.22, -0.75], p1 = [c * 0.88, s * 0.88, -1.45];
    const p2 = [c * 0.88, s * 0.88, -1.94], p3 = [c * 0.20, s * 0.20, -1.94];
    const nx = -s * 0.025, ny = c * 0.025;
    b.addQuad([p0[0] + nx, p0[1] + ny, p0[2]], [p1[0] + nx, p1[1] + ny, p1[2]], [p2[0] + nx, p2[1] + ny, p2[2]], [p3[0] + nx, p3[1] + ny, p3[2]], steel);
    b.addQuad([p0[0] - nx, p0[1] - ny, p0[2]], [p3[0] - nx, p3[1] - ny, p3[2]], [p2[0] - nx, p2[1] - ny, p2[2]], [p1[0] - nx, p1[1] - ny, p1[2]], dark);
    b.addQuad([p0[0] + nx, p0[1] + ny, p0[2]], [p0[0] - nx, p0[1] - ny, p0[2]], [p1[0] - nx, p1[1] - ny, p1[2]], [p1[0] + nx, p1[1] + ny, p1[2]], red);
  }
  return b.finalize(false);
}

function buildHiResAeroBuoy() {
  const white = 0xe4eef4, steel = 0x4c5f70, dark = 0x1a222c, cyan = 0x72d6e8, gold = 0xf3c95b;
  const b = createSculptBuilder(0.90);
  b.lathe(0, 0, [
    [1.0, -24, cyan, 2], [3.8, -14, dark, 0], [6.2, -3, steel, 0],
    [6.8, 3, white, 0], [4.4, 14, steel, 0], [1.5, 25, gold, 2],
  ], 14, 0, cyan, gold);

  b.setTag(0.70);
  b.torusRing(24, 0, 24, [[-1.6, 1.1], [0, 1.8], [1.6, 1.1], [1.6, -1.1], [0, -1.8], [-1.6, -1.1]],
    (i, k) => (k === 1 || k === 4 ? gold : i % 2 === 0 ? cyan : steel),
    (i, k) => (i % 2 === 0 && (k === 2 || k === 5) ? 2 : 0));

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    b.tube([Math.cos(a) * 6, 0, Math.sin(a) * 6], [Math.cos(a) * 22.5, 0, Math.sin(a) * 22.5], 0.9, 0.7, 6, dark);
  }
  return b.finalize(false);
}

function buildHiResBlackBox() {
  const orange = 0xe67a2e, dark = 0x1a202a, steel = 0x566472, gold = 0xffda68;
  const b = createSculptBuilder(0.90);
  b.lathe(0, 0, [
    [1.8, -7, dark, 0], [4.6, -4, orange, 0], [5.2, 0, steel, 0],
    [4.6, 4, orange, 0], [1.8, 7, dark, 0], [0.6, 14, gold, 2],
  ], 16, 0, dark, gold);
  b.setTag(0.72);
  b.torusRing(8.5, 0, 20, [[-0.6, 0.6], [0, 0.9], [0.6, 0.6], [0.6, -0.6], [0, -0.9], [-0.6, -0.6]], gold, 2);
  return b.finalize(false);
}

// ===========================================================================
// Serialization & Main Runner
// ===========================================================================
function encodeTypedArray(typed) {
  return Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString('base64');
}

function serializeMesh(mesh) {
  return {
    vB64: encodeTypedArray(mesh.vertices),
    iB64: encodeTypedArray(mesh.indices),
    iType: mesh.iType,
    triCount: mesh.triCount,
    vertCount: mesh.vertCount,
    center: mesh.center,
  };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const specs = [
    { id: 'player_ship', budget: [2800, 4200], build: () => buildPlayerShip() },
    { id: 'pirate_raider', budget: [1100, 1800], build: () => buildPirateRaider() },
    { id: 'pirate_interceptor', budget: [1200, 1900], build: () => buildPirateInterceptor() },
    { id: 'pirate_gunship', budget: [1600, 2400], build: () => buildPirateGunship() },
    { id: 'npc_freighter', budget: [2400, 3600], build: () => ({ single: buildNpcFreighter() }) },
    { id: 'npc_corvette', budget: [1500, 2200], build: () => ({ single: buildNpcCorvette() }) },
    { id: 'npc_scout', budget: [900, 1400], build: () => ({ single: buildNpcScout() }) },
    { id: 'station_orbital', budget: [4500, 7000], build: () => ({ single: buildStationOrbital() }) },
    { id: 'air_port', budget: [4200, 6800], build: () => ({ single: buildAirPort() }) },
    { id: 'boss_bastion', budget: [5500, 8000], build: () => buildBossBastion() },
    { id: 'boss_omega', budget: [5500, 8500], build: () => buildBossOmega() },
    { id: 'boss_leviathan', budget: [6500, 9500], build: () => buildBossLeviathanClean() },
    { id: 'asteroid_a', budget: [350, 650], build: () => ({ single: buildAsteroidVariant(1337, 0x5c554e, 0x766c5f, 0xe8ad42) }) },
    { id: 'asteroid_b', budget: [350, 650], build: () => ({ single: buildAsteroidVariant(4242, 0x4b515c, 0x67707e, 0x58d4e8) }) },
    { id: 'asteroid_c', budget: [350, 650], build: () => ({ single: buildAsteroidVariant(9001, 0x5c463d, 0x7a5c4e, 0xff9436) }) },
    { id: 'missile', budget: [250, 600], build: () => ({ single: buildHiResMissile() }) },
    { id: 'aero_buoy', budget: [250, 600], build: () => ({ single: buildHiResAeroBuoy() }) },
    { id: 'black_box', budget: [250, 600], build: () => ({ single: buildHiResBlackBox() }) },
  ];

  const manifest = { version: 1, models: {} };
  let allInBudget = true;

  for (const spec of specs) {
    const built = spec.build();
    let payload;
    let totalTris = 0;
    let partCount = 0;

    if (built.parts) {
      const serParts = built.parts.map((b, idx) => {
        const m = b.finalize(true);
        return { partIdx: idx, ...serializeMesh(m) };
      });
      const combined = serializeMesh(built.combined);
      totalTris = combined.triCount;
      partCount = serParts.length;
      payload = { id: spec.id, combined, parts: serParts };
    } else {
      const single = serializeMesh(built.single);
      totalTris = single.triCount;
      payload = { id: spec.id, single };
    }

    const [minB, maxB] = spec.budget;
    const ok = totalTris >= minB && totalTris <= maxB;
    if (!ok) allInBudget = false;

    const filePath = path.join(OUT_DIR, `${spec.id}.json`);
    const jsonStr = JSON.stringify(payload);
    fs.writeFileSync(filePath, jsonStr);

    manifest.models[spec.id] = {
      file: `${spec.id}.json`,
      tris: totalTris,
      parts: partCount,
      bytes: Buffer.byteLength(jsonStr),
    };

    const status = ok ? 'OK' : 'OUT-OF-BUDGET';
    console.log(`[${status}] ${spec.id.padEnd(20)} tris=${String(totalTris).padStart(5)} (budget ${minB}..${maxB}) parts=${partCount} size=${(Buffer.byteLength(jsonStr) / 1024).toFixed(1)}KB`);
  }

  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (!allInBudget) {
    console.error('ERROR: One or more models fell outside SPEC.md triangle budget!');
    process.exitCode = 1;
  } else {
    console.log(`\nGenerated all ${specs.length} HI-RES models cleanly in assets/models/.`);
  }
}

main();
