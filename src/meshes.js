// ============================================================================
// AETHERION v3 — Sculpted Hard-Surface Procedural Low-Poly Mesh Builders
// Vertex layout (11 floats): [px, py, pz, nx, ny, nz, r, g, b, mode, tag]
//  mode: 0 = lit metallic/armor, 1 = emissive, 2 = pulsing core, 3 = glossy glass
//  tag:  contour depth tag (0.60..1.0) for crisp 1px internal panel creases
// ============================================================================

import { cross, hexRgb, sub, TAU, unit, rng } from './math.js';

function createBuilder(defaultTag = 0.85) {
  const verts = [];
  let curTag = defaultTag;

  function setTag(t) { curTag = t; }

  function tri(a, b, c, colorHex, mode = 0, tag = curTag) {
    const n = unit(cross(sub(b, a), sub(c, a)));
    const [r, g, bl] = Array.isArray(colorHex) ? colorHex : hexRgb(colorHex);
    verts.push(
      a[0], a[1], a[2], n[0], n[1], n[2], r, g, bl, mode, tag,
      b[0], b[1], b[2], n[0], n[1], n[2], r, g, bl, mode, tag,
      c[0], c[1], c[2], n[0], n[1], n[2], r, g, bl, mode, tag,
    );
  }

  function quad(a, b, c, d, colorHex, mode = 0, tag = curTag) {
    tri(a, b, c, colorHex, mode, tag);
    tri(a, c, d, colorHex, mode, tag);
  }

  function box(cx, cy, cz, hx, hy, hz, colorHex, mode = 0, topHex = null, tag = curTag) {
    // Chamfered 8-sided beveled pod (non-blocky replacement for raw cubes)
    const bv = Math.min(hx * 0.22, hy * 0.22, hz * 0.22, 0.25);
    const tCol = topHex ?? colorHex;
    const mk = (z, sx, sy) => {
      const x = hx * sx, y = hy * sy;
      const xb = Math.max(0.002, x - bv), yb = Math.max(0.002, y - bv);
      return [
        [cx + x, cy + yb, z], [cx + xb, cy + y, z],
        [cx - xb, cy + y, z], [cx - x, cy + yb, z],
        [cx - x, cy - yb, z], [cx - xb, cy - y, z],
        [cx + xb, cy - y, z], [cx + x, cy - yb, z],
      ];
    };
    const r0 = mk(cz + hz, 0.88, 0.88);
    const r1 = mk(cz + hz - bv, 1.0, 1.0);
    const r2 = mk(cz - hz + bv, 1.0, 1.0);
    const r3 = mk(cz - hz, 0.88, 0.88);
    loft([r0, r1, r2, r3], (i, k) => (k === 1 ? tCol : colorHex), mode, colorHex, colorHex, tag);
  }

  function ring8(x, y, z, w, t, b, k = 0.42) {
    return [
      [x + w, y + t * (1 - k), z], [x + w * (1 - k), y + t, z],
      [x - w * (1 - k), y + t, z], [x - w, y + t * (1 - k), z],
      [x - w, y - b * (1 - k), z], [x - w * (1 - k), y - b, z],
      [x + w * (1 - k), y - b, z], [x + w, y - b * (1 - k), z],
    ];
  }

  function ringN(x, y, z, rx, ry, n, ph = 0) {
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU + ph;
      return [x + Math.cos(a) * rx, y + Math.sin(a) * ry, z];
    });
  }

  // Horizontal circular/polygonal ring in XZ plane (for towers, domes, dishes, spires)
  function ringNY(x, y, z, rx, rz, n, ph = 0) {
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU + ph;
      return [x + Math.cos(a) * rx, y, z + Math.sin(a) * rz];
    });
  }

  // Smooth rotational lathe around Y axis: profile = [[radius, y, colorHex, mode], ...]
  function lathe(cx, cz, profile, segs = 16, ph = 0, capBot = null, capTop = null, tag = curTag) {
    const rings = profile.map(([r, y]) => ringNY(cx, y, cz, r, r, segs, ph));
    loft(
      rings,
      (i, k) => {
        const c = profile[i][2];
        return typeof c === 'function' ? c(i, k) : c;
      },
      (i, k) => {
        const m = profile[i][3] ?? 0;
        return typeof m === 'function' ? m(i, k) : m;
      },
      capBot,
      capTop,
      tag
    );
  }

  // Sculpted beveled ring torus around Y axis: sec = [[dr, dy], ...] closed cross-section
  function torusRing(R, yOff, segs, sec, colorFn, modeFn = 0, tag = curTag) {
    const getC = (i, k) => (typeof colorFn === 'function' ? colorFn(i, k) : colorFn);
    const getM = (i, k) => (typeof modeFn === 'function' ? modeFn(i, k) : modeFn);
    const m = sec.length;
    const rings = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      rings.push(sec.map(([dr, dy]) => [ca * (R + dr), yOff + dy, sa * (R + dr)]));
    }
    for (let i = 0; i < segs; i++) {
      const A = rings[i], B = rings[(i + 1) % segs];
      for (let k = 0; k < m; k++) {
        const l = (k + 1) % m;
        quad(A[k], A[l], B[l], B[k], getC(i, k), getM(i, k), tag);
      }
    }
  }

  // Arbitrary oriented multi-sided tapered cylinder / strut from p0 to p1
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

  function loft(rings, colorFn, modeFn = 0, capA = null, capB = null, tag = curTag) {
    const getC = (i, k) => (typeof colorFn === 'function' ? colorFn(i, k) : colorFn);
    const getM = (i, k) => (typeof modeFn === 'function' ? modeFn(i, k) : modeFn);
    for (let i = 0; i + 1 < rings.length; i++) {
      const A = rings[i], B = rings[i + 1], n = A.length;
      for (let k = 0; k < n; k++) {
        const l = (k + 1) % n;
        quad(A[k], A[l], B[l], B[k], getC(i, k), getM(i, k), tag);
      }
    }
    const cap = (R, col, flip) => {
      for (let k = 1; k + 1 < R.length; k++) {
        if (flip) tri(R[0], R[k + 1], R[k], col, 0, tag);
        else tri(R[0], R[k], R[k + 1], col, 0, tag);
      }
    };
    if (capA !== null) cap(rings[0], capA, true);
    if (capB !== null) cap(rings[rings.length - 1], capB, false);
  }

  function slab(ptsXZ, th, yVals, topCol, botCol, edgeCol = topCol, tag = curTag) {
    const T = ptsXZ.map((p, i) => [p[0], yVals[i] + th[i], p[1]]);
    const U = ptsXZ.map((p, i) => [p[0], yVals[i] - th[i], p[1]]);
    const n = ptsXZ.length;
    for (let k = 1; k + 1 < n; k++) {
      tri(T[0], T[k], T[k + 1], topCol, 0, tag);
      tri(U[0], U[k + 1], U[k], botCol, 0, tag);
    }
    for (let k = 0; k < n; k++) {
      const l = (k + 1) % n;
      quad(T[k], T[l], U[l], U[k], edgeCol, 0, tag);
    }
  }

  function prism(p0, p1, r0, r1, sides, colorHex, mode = 0, capTop = true, capBot = true, tag = curTag) {
    const ring0 = [], ring1 = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      ring0.push([p0[0] + ca * r0, p0[1], p0[2] + sa * r0]);
      ring1.push([p1[0] + ca * r1, p1[1], p1[2] + sa * r1]);
    }
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (r1 > 0.001 && r0 > 0.001) quad(ring0[i], ring0[j], ring1[j], ring1[i], colorHex, mode, tag);
      else if (r1 <= 0.001) tri(ring0[i], ring0[j], p1, colorHex, mode, tag);
      else tri(p0, ring1[j], ring1[i], colorHex, mode, tag);
      if (capBot && r0 > 0.001 && i > 0 && i < sides - 1) tri(ring0[0], ring0[i + 1], ring0[i], colorHex, mode, tag);
      if (capTop && r1 > 0.001 && i > 0 && i < sides - 1) tri(ring1[0], ring1[i], ring1[i + 1], colorHex, mode, tag);
    }
  }

  return {
    tri, quad, box, ring8, ringN, ringNY, lathe, torusRing, tube, loft, slab, prism, setTag,
    finish() { return new Float32Array(verts); },
  };
}

function recenterPart(floatArr) {
  let sx = 0, sy = 0, sz = 0;
  const n = floatArr.length / 11;
  if (!n) return { data: floatArr, center: [0, 0, 0] };
  for (let i = 0; i < floatArr.length; i += 11) {
    sx += floatArr[i]; sy += floatArr[i + 1]; sz += floatArr[i + 2];
  }
  const cx = sx / n, cy = sy / n, cz = sz / n;
  const centered = new Float32Array(floatArr.length);
  for (let i = 0; i < floatArr.length; i += 11) {
    centered[i] = floatArr[i] - cx;
    centered[i + 1] = floatArr[i + 1] - cy;
    centered[i + 2] = floatArr[i + 2] - cz;
    for (let k = 3; k < 11; k++) centered[i + k] = floatArr[i + k];
  }
  return { data: centered, center: [cx, cy, cz] };
}

function concatFloats(arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

// ---------------------------------------------------------------------------
// 1. High-Craft Player Starfighter — "Aetherion Mk.II" (8 Modular Parts!)
// Clean sleek tailcone (no orange center square!), twin sculpted ion nozzles.
// ---------------------------------------------------------------------------
export function buildPlayerShipParts() {
  const gold = 0xdfb13d;
  const goldHi = 0xf8d465;
  const ochre = 0xb58124;
  const steel = 0x455666;
  const slate = 0x2c3844;
  const dark = 0x161e26;
  const white = 0xe5eff4;
  const glass = 0x52c8de;
  const cyan = 0x7aeaff;
  const green = 0x9cf246;
  const orange = 0xff9830;

  const rawParts = [];

  // PART 1: Chamfered Multi-Ring Lofted Fuselage + Dorsal Spine + Tapered Tailcone
  {
    const b = createBuilder(0.96);
    const bodyCol = (i, k) => {
      if (k >= 4 && k <= 6) return slate;
      if (i <= 1) return dark;
      if (i === 2) return white;
      if (i >= 6) return steel;
      return i % 2 ? gold : goldHi;
    };
    b.loft([
      b.ringN(0, -0.08, 5.55, 0.04, 0.04, 8, 0.39),
      b.ring8(0, -0.06, 4.75, 0.28, 0.22, 0.20, 0.42),
      b.ring8(0, -0.02, 3.85, 0.50, 0.38, 0.32, 0.40),
      b.ring8(0, 0.02, 2.55, 0.72, 0.52, 0.42, 0.38),
      b.ring8(0, 0.05, 0.90, 0.90, 0.62, 0.48, 0.36),
      b.ring8(0, 0.04, -0.95, 0.86, 0.58, 0.46, 0.36),
      b.ring8(0, 0.01, -2.45, 0.62, 0.44, 0.38, 0.40),
      b.ring8(0, 0.00, -3.25, 0.26, 0.20, 0.18, 0.45),
      b.ringN(0, 0.00, -3.55, 0.06, 0.06, 8, 0.39), // sleek tapered tailcone stinger!
    ], bodyCol, 0, null, dark);

    // Dorsal armored spine + glowing cyan coolant radiator vents behind canopy
    b.loft([
      b.ring8(0, 0.56, -0.35, 0.36, 0.24, 0.10, 0.35),
      b.ring8(0, 0.54, -1.65, 0.30, 0.20, 0.08, 0.35),
      b.ring8(0, 0.38, -2.95, 0.14, 0.10, 0.06, 0.38),
    ], steel, 0, steel, dark);
    for (let i = 0; i < 4; i++) {
      b.box(0, 0.69 - i * 0.03, -0.75 - i * 0.42, 0.22, 0.05, 0.12, dark);
      b.box(0, 0.72 - i * 0.03, -0.78 - i * 0.42, 0.15, 0.03, 0.06, cyan, 1);
    }
    b.box(0, -0.36, 1.35, 0.30, 0.12, 1.45, dark, 0, slate);
    rawParts.push(b.finish());
  }

  // PART 2: Sculpted Bubble Canopy with Dark Structural Bow Frames
  {
    const b = createBuilder(0.64);
    const cz = [2.85, 2.25, 1.45, 0.55, -0.30];
    const cw = [0.08, 0.36, 0.46, 0.44, 0.24];
    const ct = [0.46, 0.94, 1.12, 1.04, 0.76];
    const cr = cz.map((z, i) => {
      const w = cw[i], t = ct[i], y = 0.42 + i * 0.04;
      return [
        [w, y, z], [w * 0.8, y + (t - y) * 0.65, z], [w * 0.32, t, z],
        [-w * 0.32, t, z], [-w * 0.8, y + (t - y) * 0.65, z], [-w, y, z],
      ];
    });
    b.loft(cr, glass, 3, glass, dark);
    for (const [z, w, y, t] of [[2.15, 0.37, 0.46, 0.96], [0.85, 0.46, 0.52, 1.09]]) {
      const a = [[w, y], [w * 0.8, y + (t - y) * 0.65], [w * 0.32, t], [-w * 0.32, t], [-w * 0.8, y + (t - y) * 0.65], [-w, y]];
      for (let k = 0; k < 5; k++) {
        b.quad(
          [a[k][0] * 1.04, a[k][1] + 0.02, z - 0.06],
          [a[k + 1][0] * 1.04, a[k + 1][1] + 0.02, z - 0.06],
          [a[k + 1][0] * 1.04, a[k + 1][1] + 0.02, z + 0.06],
          [a[k][0] * 1.04, a[k][1] + 0.02, z + 0.06],
          dark
        );
      }
    }
    rawParts.push(b.finish());
  }

  // PARTS 3 & 4: Swept Left & Right Armored Wings + Rotary Plasma Cannons + Missile Rails
  for (const s of [-1, 1]) {
    const b = createBuilder(0.76);
    b.slab(
      [[s * 0.72, 2.25], [s * 1.38, 1.35], [s * 1.72, -0.15], [s * 0.78, -0.25]],
      [0.10, 0.14, 0.18, 0.22],
      [0.06, 0.04, 0.04, 0.06],
      goldHi, slate, ochre
    );
    b.slab(
      [[s * 0.95, 1.05], [s * 4.35, -0.35], [s * 4.35, -1.55], [s * 2.75, -1.88], [s * 0.95, -1.95]],
      [0.18, 0.07, 0.06, 0.09, 0.15],
      [0.04, -0.08, -0.08, -0.02, 0.04],
      gold, slate, steel
    );
    b.box(s * 1.75, 0.21, -0.45, 0.65, 0.10, 1.15, steel, 0, goldHi);
    b.box(s * 1.75, 0.33, -0.35, 0.16, 0.04, 0.38, green, 1);
    b.box(s * 3.15, 0.06, -0.82, 0.78, 0.04, 0.44, white);
    b.box(s * 2.55, -0.03, -1.78, 1.15, 0.06, 0.18, dark, 0, steel);

    // Rotary twin plasma autocannon pod
    b.box(s * 2.05, -0.26, 0.85, 0.22, 0.20, 1.05, slate, 0, gold);
    for (let k = 0; k < 3; k++) {
      const a = (k * TAU) / 3;
      const bx = s * 2.05 + Math.cos(a) * 0.09;
      const by = -0.26 + Math.sin(a) * 0.09;
      b.loft([
        b.ringN(bx, by, 1.85, 0.05, 0.05, 6),
        b.ringN(bx, by, 3.35, 0.042, 0.042, 6),
      ], k === 0 ? steel : dark, 0, null, orange);
    }
    b.box(s * 2.05, -0.26, 3.10, 0.14, 0.14, 0.14, orange, 1);
    // Underwing missile pylon + visible white/red Dusk Sim missile mounted on rail!
    b.box(s * 3.15, -0.24, -0.55, 0.06, 0.14, 0.68, dark);
    b.loft([
      b.ringN(s * 3.15, -0.40, 0.45, 0.02, 0.02, 6),
      b.ringN(s * 3.15, -0.40, 0.10, 0.09, 0.09, 6),
      b.ringN(s * 3.15, -0.40, -1.15, 0.085, 0.085, 6),
    ], (i) => (i === 0 ? 0xd03828 : white), 0, null, dark);
    rawParts.push(b.finish());
  }

  // PARTS 5 & 6: Twin Heavy Ion Engine Nacelles + 12-Petal Sculpted Exhaust Nozzles
  for (const s of [-1, 1]) {
    const b = createBuilder(0.86);
    const ex = s * 1.18;
    b.loft([
      b.ring8(ex, -0.04, 1.45, 0.34, 0.34, 0.30, 0.30),
      b.ring8(ex, -0.02, 0.45, 0.48, 0.44, 0.40, 0.35),
      b.ring8(ex, -0.02, -1.75, 0.52, 0.48, 0.44, 0.38),
      b.ring8(ex, -0.02, -2.85, 0.46, 0.42, 0.40, 0.40),
    ], (i, k) => (i === 1 ? gold : k >= 4 && k <= 6 ? dark : steel), 0, dark, null);
    b.box(ex, -0.04, 1.44, 0.25, 0.24, 0.04, dark);
    for (let i = 0; i < 3; i++) {
      b.box(ex, 0.46, -0.4 - i * 0.55, 0.28, 0.06, 0.14, i === 1 ? goldHi : dark);
    }
    // 12-petal tapered nozzle shroud + recessed glowing ion plasma throat
    b.loft([
      b.ringN(ex, -0.02, -2.85, 0.44, 0.40, 12),
      b.ringN(ex, -0.02, -3.52, 0.35, 0.33, 12),
      b.ringN(ex, -0.02, -3.28, 0.27, 0.25, 12),
    ], (i, k) => (i === 1 ? dark : k % 2 ? dark : steel));
    b.loft([
      b.ringN(ex, -0.02, -3.30, 0.26, 0.24, 10),
      b.ringN(ex, -0.02, -3.12, 0.12, 0.12, 10),
    ], cyan, 2, cyan, null);
    rawParts.push(b.finish());
  }

  // PARTS 7 & 8: Canted Split Wingtip Vertical Stabilizers
  for (const s of [-1, 1]) {
    const b = createBuilder(0.60);
    b.box(s * 4.42, -0.08, -0.95, 0.16, 0.16, 0.88, dark, 0, steel);
    const at = (q, z) => [s * (4.42 + q * 0.28), 0.04 + q * 1.42, z];
    const le = (q) => -0.18 - q * 0.55;
    const te = (q) => -1.78 - q * 0.18;
    const finSeg = (y0, y1, col, mode = 0) => {
      const A = at(y0, le(y0)), Bq = at(y1, le(y1)), C = at(y1, te(y1)), D = at(y0, te(y0));
      const off = (p) => [[p[0] + 0.06 * s, p[1], p[2]], [p[0] - 0.06 * s, p[1], p[2]]];
      const [a, a2] = off(A), [b1, b2] = off(Bq), [c, c2] = off(C), [d, d2] = off(D);
      b.quad(a, b1, c, d, col, mode);
      b.quad(a2, d2, c2, b2, col, mode);
      b.quad(a, a2, b2, b1, dark, 0);
      b.quad(b1, b2, c2, c, col, mode);
      b.quad(d, c, c2, d2, dark, 0);
    };
    finSeg(0.0, 0.78, gold);
    finSeg(0.78, 1.0, white);
    b.box(s * 4.42, -0.58, -1.18, 0.07, 0.48, 0.58, slate, 0, dark);
    b.box(s * 4.62, 1.42, -0.82, 0.09, 0.09, 0.18, s > 0 ? green : orange, 1);
    rawParts.push(b.finish());
  }

  return {
    combined: concatFloats(rawParts),
    parts: rawParts.map(recenterPart),
  };
}

// ---------------------------------------------------------------------------
// 2. Real 3D Volumetric Ion Plume Mesh (Dusk Sim style: outer envelope + hot core)
// Extends along -Z from 0.0 to -1.0 (scaled dynamically by throttle/boost!)
// ---------------------------------------------------------------------------
export function buildIonPlume() {
  const b = createBuilder(0.0);
  const prof = [
    [0.00, 0.30], [0.10, 0.34], [0.28, 0.29], [0.52, 0.21], [0.78, 0.11], [1.00, 0.02],
  ];
  // Outer translucent volumetric plasma envelope (mode = 0)
  b.loft(prof.map(([z, r]) => b.ringN(0, 0, -z, r, r, 10)), 0x72d6e8, 0);
  // Inner bright core cone (mode = 1)
  b.loft(prof.map(([z, r]) => b.ringN(0, 0, -z * 0.62, r * 0.56, r * 0.56, 8)), 0xffffff, 1);
  return b.finish();
}

// ---------------------------------------------------------------------------
// 3. Dusk-Sim-Grade Sculpted 3D Homing Missile Mesh (nose at +Z)
// ---------------------------------------------------------------------------
export function buildMissile() {
  const b = createBuilder(0.85);
  const dark = 0x1a222c, white = 0xeaf2f6, red = 0xd93829, steel = 0x5c6e7e, fire = 0xffa638;
  b.loft([
    b.ringN(0, 0, 2.25, 0.03, 0.03, 6),
    b.ringN(0, 0, 1.75, 0.22, 0.22, 6),
    b.ringN(0, 0, 1.05, 0.25, 0.25, 6),
    b.ringN(0, 0, 0.65, 0.26, 0.26, 6),
    b.ringN(0, 0, -1.65, 0.24, 0.24, 6),
    b.ringN(0, 0, -2.05, 0.18, 0.18, 6),
  ], (i) => (i === 0 ? dark : i === 2 ? red : i === 4 ? steel : white), 0, null, fire);
  // 4 cruciform swept tail fins
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const c = Math.cos(a), s = Math.sin(a);
    b.quad([c * 0.22, s * 0.22, -0.75], [c * 0.85, s * 0.85, -1.45], [c * 0.85, s * 0.85, -1.92], [c * 0.20, s * 0.20, -1.92], steel);
    b.quad([c * 0.20, s * 0.20, -1.92], [c * 0.85, s * 0.85, -1.92], [c * 0.85, s * 0.85, -1.45], [c * 0.22, s * 0.22, -0.75], dark);
  }
  return b.finish();
}

// ---------------------------------------------------------------------------
// 4. Sculpted Non-Blocky Orbital Citadel Station (Zero Raw Cubes!)
// Uses 16-sided lathed spire, geodesic domes, beveled torus rings, tapered
// radar dishes, hexagonal docking collars & swept chamfered radiator wings.
// ---------------------------------------------------------------------------
export function buildSpaceStation() {
  const b = createBuilder(0.85);
  const steel = 0x566a7d;
  const lightSteel = 0x73889b;
  const mid = 0x374656;
  const dark = 0x19232d;
  const panel = 0x204d6c;
  const gold = 0xe8b84b;
  const rust = 0xa85534;
  const cyan = 0x72d6e8;
  const warm = 0xffad48;

  // 1. Central 16-Sided Lathed Citadel Spire + Geodesic Command Dome + Ventral Reactor Cone
  b.lathe(0, 0, [
    [4, -278, cyan, 2],
    [16, -242, dark, 0],
    [28, -210, mid, 0],
    [22, -182, dark, 0],
    [38, -148, steel, 0],
    [44, -96, mid, 0],
    [54, -56, steel, 0],
    [76, -42, dark, 0],
    [82, -24, (i, k) => (k % 2 ? mid : steel), 0],
    [82, 24, (i, k) => (k % 2 ? steel : lightSteel), 0],
    [74, 44, dark, 0],
    [56, 62, steel, 0],
    [48, 108, mid, 0],
    [52, 128, (i, k) => (k % 2 ? cyan : dark), (i, k) => (k % 2 ? 1 : 0)], // illuminated command deck band!
    [46, 146, steel, 0],
    [34, 186, mid, 0],
    [38, 202, gold, 0],
    [24, 224, lightSteel, 0],
    [14, 268, mid, 0],
    [5, 336, steel, 0],
    [2, 344, warm, 2],
  ], 16, 0, cyan, warm);

  // Geodesic glass observation dome collar & flared parabolic top comms dish
  b.lathe(0, 0, [
    [24, 224, glassCol(0x4cb8d4), 3],
    [22, 238, glassCol(0x4cb8d4), 3],
    [15, 250, dark, 0],
  ], 12, 0.25, null, dark);
  b.lathe(0, 0, [
    [12, 294, dark, 0],
    [34, 308, lightSteel, 0],
    [36, 312, gold, 0],
    [14, 302, mid, 0],
  ], 16);

  // 8 Sculpted Tapered Exterior Spine Ribs (angled hexagonal struts, no cubes!)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    b.tube([ca * 46, -140, sa * 46], [ca * 62, -46, sa * 62], 5.5, 7.5, 6, i % 2 ? steel : mid);
    b.tube([ca * 62, 46, sa * 62], [ca * 44, 184, sa * 44], 7.0, 4.5, 6, i % 2 ? lightSteel : steel);
    if (i % 2 === 0) {
      b.tube([ca * 50, -56, sa * 50], [ca * 50, 56, sa * 50], 3.5, 3.5, 6, gold);
    }
  }

  // 2. Three Beveled Chamfered Habitat & Docking Rings (16-sided smooth torus profiles!)
  const mainSec = [
    [-22, 10], [-14, 19], [14, 19], [23, 10],
    [23, -10], [14, -19], [-14, -19], [-22, -10],
  ];
  b.torusRing(202, 0, 20, mainSec, (i, k) => {
    if (k === 3 && i % 2 === 0) return i % 4 === 0 ? warm : cyan; // recessed viewport bands
    if (k === 1) return i % 5 === 0 ? gold : lightSteel;
    if (k === 5 || k === 6) return dark;
    return i % 2 === 0 ? steel : mid;
  }, (i, k) => (k === 3 && i % 2 === 0 ? (i % 4 === 0 ? 2 : 1) : 0));

  const upperSec = [[-13, 6], [-8, 12], [8, 12], [14, 6], [14, -6], [8, -12], [-8, -12], [-13, -6]];
  b.torusRing(142, 128, 16, upperSec, (i, k) => {
    if (k === 3 && i % 2 === 1) return cyan;
    if (k === 1) return i % 4 === 0 ? rust : steel;
    return k >= 5 ? dark : mid;
  }, (i, k) => (k === 3 && i % 2 === 1 ? 1 : 0));

  const lowerSec = [[-11, 5], [-6, 10], [6, 10], [11, 5], [11, -5], [6, -10], [-6, -10], [-11, -5]];
  b.torusRing(126, -124, 16, lowerSec, (i, k) => {
    if (k === 3 && i % 2 === 0) return warm;
    if (k === 1) return i % 4 === 0 ? gold : mid;
    return k >= 5 ? dark : steel;
  }, (i, k) => (k === 3 && i % 2 === 0 ? 1 : 0));

  // 3. 4 Hexagonal Docking Bay Tubes + Forcefield Portals + Radial Truss Spokes + Swept Solar Wings
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    // Docking bay tunnel extending from hub
    b.tube([ca * 74, 0, sa * 74], [ca * 116, 0, sa * 116], 22, 17, 8, dark, 0, null, cyan);
    b.tube([ca * 112, 0, sa * 112], [ca * 119, 0, sa * 119], 19, 19, 8, gold);
    // Glowing approach guide beacons along docking lane
    for (let st = 1; st <= 3; st++) {
      const r = 128 + st * 18;
      b.tube([ca * r - sa * 15, -8, sa * r + ca * 15], [ca * r - sa * 15, -3, sa * r + ca * 15], 2.5, 1.2, 6, warm, 2);
      b.tube([ca * r + sa * 15, -8, sa * r - ca * 15], [ca * r + sa * 15, -3, sa * r - ca * 15], 2.5, 1.2, 6, warm, 2);
    }

    // Diagonal structural spoke trusses connecting central spire to all 3 rings
    const ad = a + Math.PI / 4;
    const cd = Math.cos(ad), sd = Math.sin(ad);
    b.tube([cd * 76, 0, sd * 76], [cd * 182, 0, sd * 182], 12, 9, 8, steel);
    b.tube([cd * 50, 128, sd * 50], [cd * 130, 128, sd * 130], 7, 6, 6, mid);
    b.tube([cd * 44, -124, sd * 44], [cd * 116, -124, sd * 116], 6.5, 5.5, 6, mid);
    // Angled diagonal tension struts between rings (true sci-fi architecture!)
    b.tube([cd * 176, 12, sd * 176], [cd * 136, 120, sd * 136], 4.5, 4.0, 6, gold);
    b.tube([cd * 176, -12, sd * 176], [cd * 120, -116, sd * 120], 4.5, 4.0, 6, steel);

    // Sleek Swept Hexagonal Solar/Radiator Wings jutting cleanly out from primary ring (no cubes!)
    b.tube([cd * 222, 0, sd * 222], [cd * 316, 0, sd * 316], 7, 3.5, 6, dark);
    const tx = -sd, tz = cd;
    for (const side of [-1, 1]) {
      const p0 = [cd * 234 + tx * side * 9, 0, sd * 234 + tz * side * 9];
      const p1 = [cd * 246 + tx * side * 46, 0, sd * 246 + tz * side * 46];
      const p2 = [cd * 304 + tx * side * 38, 0, sd * 304 + tz * side * 38];
      const p3 = [cd * 316 + tx * side * 8, 0, sd * 316 + tz * side * 8];
      b.slab(
        [[p0[0], p0[2]], [p1[0], p1[2]], [p2[0], p2[2]], [p3[0], p3[2]]],
        [2.5, 1.5, 1.5, 2.0],
        [0, 0, 0, 0],
        panel, dark, cyan
      );
    }
  }

  return b.finish();
}

function glassCol(hex) { return hex; }

// ---------------------------------------------------------------------------
// 5. Colossal Heavy Bulk Freighter (~140m long — e.g., "АТЛАНТ-7", "ГЕЛИОС-4")
// Sculpted chamfered armored prow, twin 12-sided ribbed cargo drums, 4 ion bells.
// ---------------------------------------------------------------------------
export function buildHeavyFreighter() {
  const b = createBuilder(0.85);
  const hull = 0x526474;
  const light = 0x74899c;
  const dark = 0x1a232c;
  const rust = 0xb55930;
  const gold = 0xe4b243;
  const cyan = 0x72d6e8;
  const warm = 0xffa63e;

  // Main central spine keel & armored forward command prow (+Z forward)
  b.loft([
    b.ringN(0, -1, 72, 1.5, 1.5, 8, 0.39),
    b.ring8(0, 0, 62, 11, 7, 7, 0.38),
    b.ring8(0, 1, 44, 15, 10, 9, 0.35),
    b.ring8(0, 0, -48, 12, 8, 8, 0.36),
    b.ring8(0, 0, -64, 16, 11, 10, 0.35),
    b.ring8(0, 0, -74, 13, 9, 8, 0.38),
  ], (i, k) => (i === 1 ? gold : i === 4 ? dark : k >= 4 && k <= 6 ? dark : hull), 0, null, dark);

  // Elevated sculpted command bridge tower + wide glowing panoramic glass viewport
  b.loft([
    b.ring8(0, 10, 48, 9.5, 4.5, 2.0, 0.35),
    b.ring8(0, 16, 44, 11.5, 4.0, 2.0, 0.38),
    b.ring8(0, 21, 38, 8.0, 2.5, 1.5, 0.40),
  ], (i) => (i === 1 ? light : hull), 0, hull, dark);
  b.loft([
    b.ring8(0, 16.5, 53.2, 8.2, 2.1, 1.2, 0.30),
    b.ring8(0, 16.5, 51.0, 9.0, 2.2, 1.4, 0.30),
  ], cyan, 1, cyan, null);
  // Sensor mast & comms antenna atop bridge
  b.tube([0, 22, 38], [0, 34, 35], 1.6, 0.5, 6, dark);
  b.tube([0, 34, 35], [0, 36.5, 35], 1.4, 0.4, 6, warm, 2);

  // 2x3 Colossal Ribbed Cylindrical Cargo Drums along port & starboard flanks!
  for (const s of [-1, 1]) {
    // Longitudinal truss rail holding cargo drums
    b.tube([s * 22, 0, 38], [s * 22, 0, -54], 3.2, 3.2, 6, dark);
    for (let k = 0; k < 3; k++) {
      const cz = 22 - k * 28;
      const col = k === 1 ? gold : rust;
      b.loft([
        b.ringN(s * 21, 0, cz + 11.5, 7.2, 7.2, 10),
        b.ringN(s * 21, 0, cz + 9.5, 10.6, 10.6, 10),
        b.ringN(s * 21, 0, cz - 9.5, 10.6, 10.6, 10),
        b.ringN(s * 21, 0, cz - 11.5, 7.2, 7.2, 10),
      ], (i, j) => (i === 1 ? (j % 5 === 0 ? light : col) : dark), 0, dark, dark);
      // Connecting gantry collars
      b.tube([s * 10, 0, cz], [s * 19, 0, cz], 3.0, 3.0, 6, hull);
    }
    // Swept aft stabilizer fins
    b.slab(
      [[s * 14, -46], [s * 34, -56], [s * 34, -70], [s * 14, -68]],
      [2.2, 0.9, 0.9, 1.8],
      [0, -2, -2, 0],
      hull, dark, gold
    );
    // Navigation strobe pods at wingtips
    b.tube([s * 34, -2, -62], [s * 34, 1.5, -62], 1.5, 1.0, 6, s > 0 ? 0x8ef256 : 0xff7432, 2);
  }

  // 4 Massive Sculpted Aft Ion Drive Bells!
  for (const [ex, ey] of [[-11, 5.5], [11, 5.5], [-11, -5.5], [11, -5.5]]) {
    b.loft([
      b.ringN(ex, ey, -66, 5.8, 5.8, 10),
      b.ringN(ex, ey, -78, 4.6, 4.6, 10),
      b.ringN(ex, ey, -75, 3.5, 3.5, 10),
    ], (i) => (i === 0 ? hull : dark), 0, null, cyan);
    b.loft([
      b.ringN(ex, ey, -75.5, 3.3, 3.3, 8),
      b.ringN(ex, ey, -72.5, 1.5, 1.5, 8),
    ], cyan, 2, cyan, null);
  }

  return b.finish();
}

// ---------------------------------------------------------------------------
// 6. Allied Station Patrol Corvette (~32m — actively hunts pirates!)
// ---------------------------------------------------------------------------
export function buildPatrolCorvette() {
  const b = createBuilder(0.85);
  const white = 0xdce8f0, teal = 0x3b8ea5, steel = 0x465b6c, dark = 0x18232d, cyan = 0x72d6e8;
  b.loft([
    b.ringN(0, 0, 15.5, 0.4, 0.4, 6),
    b.ring8(0, 0.2, 10.5, 2.8, 1.8, 1.6, 0.40),
    b.ring8(0, 0.4, 2.0, 4.4, 2.5, 2.2, 0.36),
    b.ring8(0, 0.2, -9.5, 3.8, 2.2, 1.9, 0.36),
    b.ring8(0, 0.0, -14.0, 2.2, 1.4, 1.3, 0.40),
  ], (i, k) => (k >= 4 && k <= 6 ? dark : i === 1 ? teal : white), 0, null, dark);
  // Panoramic cockpit visor & dorsal autocannon turret
  b.loft([
    b.ring8(0, 1.9, 9.2, 1.6, 0.8, 0.2, 0.35),
    b.ring8(0, 2.4, 5.2, 2.1, 1.0, 0.2, 0.35),
    b.ring8(0, 1.8, 2.2, 1.4, 0.6, 0.2, 0.35),
  ], 0x52c8de, 3, 0x52c8de, dark);
  b.lathe(0, -3.5, [[1.8, 2.4, steel, 0], [1.4, 3.6, teal, 0], [0.4, 4.1, dark, 0]], 8);
  b.tube([0, 3.2, -3.5], [0, 3.3, 2.5], 0.35, 0.25, 6, dark);
  for (const s of [-1, 1]) {
    b.slab([[s * 3.8, 4.2], [s * 10.8, -3.5], [s * 10.2, -8.8], [s * 3.8, -9.8]], [0.65, 0.28, 0.28, 0.55], [0, -0.4, -0.4, 0], white, dark, teal);
    b.loft([b.ringN(s * 4.5, 0, -6.5, 1.6, 1.6, 8), b.ringN(s * 4.5, 0, -14.2, 1.25, 1.25, 8)], steel, 0, dark, cyan);
    b.loft([b.ringN(s * 4.5, 0, -14.3, 0.95, 0.95, 8), b.ringN(s * 4.5, 0, -13.0, 0.4, 0.4, 8)], cyan, 2, cyan, null);
  }
  return b.finish();
}

// ---------------------------------------------------------------------------
// 7. Agile Asteroid Miner / Scout Skiff (~13m — strafes around belts!)
// ---------------------------------------------------------------------------
export function buildScoutSkiff() {
  const b = createBuilder(0.85);
  const amber = 0xdf9432, steel = 0x4d5e6c, dark = 0x1a222b, cyan = 0x72d6e8, warm = 0xffbd48;
  b.loft([
    b.ringN(0, 0, 6.2, 0.3, 0.3, 6),
    b.ring8(0, 0.1, 3.8, 2.2, 1.5, 1.3, 0.42),
    b.ring8(0, 0.2, -0.8, 2.6, 1.7, 1.5, 0.40),
    b.ring8(0, 0.0, -5.2, 1.8, 1.2, 1.1, 0.42),
  ], (i, k) => (k >= 4 && k <= 6 ? dark : i === 1 ? amber : steel), 0, warm, dark);
  b.loft([b.ring8(0, 1.2, 3.4, 1.3, 0.8, 0.2, 0.35), b.ring8(0, 1.2, 0.2, 1.4, 0.7, 0.2, 0.35)], 0x62d4e8, 3, 0x62d4e8, dark);
  for (const s of [-1, 1]) {
    b.tube([s * 2.2, 0, 0.5], [s * 4.4, -0.2, -1.2], 0.55, 0.45, 6, dark);
    b.loft([b.ringN(s * 4.6, -0.2, 1.4, 0.85, 0.85, 8), b.ringN(s * 4.6, -0.2, -4.6, 0.72, 0.72, 8)], amber, 0, dark, cyan);
    b.loft([b.ringN(s * 4.6, -0.2, -4.7, 0.55, 0.55, 8), b.ringN(s * 4.6, -0.2, -3.8, 0.2, 0.2, 8)], cyan, 2, cyan, null);
  }
  return b.finish();
}

// ---------------------------------------------------------------------------
// 8. High-Craft Pirate Raider Drone (5 Modular Parts for Breakup!)
// ---------------------------------------------------------------------------
export function buildPirateDroneParts() {
  const hull = 0x262b35;
  const dark = 0x12151c;
  const crimson = 0xc43228;
  const rust = 0x7c201a;
  const steel = 0x5c6672;
  const eye = 0xff5a22;
  const rawParts = [];

  {
    const b = createBuilder(0.95);
    b.loft([
      b.ringN(0, -0.05, 3.8, 0.05, 0.05, 6),
      b.ring8(0, 0, 2.2, 0.65, 0.42, 0.36, 0.35),
      b.ring8(0, 0.05, 0.2, 1.05, 0.62, 0.52, 0.35),
      b.ring8(0, 0, -1.8, 0.78, 0.50, 0.44, 0.38),
    ], (i) => (i === 0 ? crimson : i === 2 ? hull : dark), 0, null, dark);
    b.box(0, 0.34, 1.55, 0.58, 0.16, 0.30, eye, 2);
    b.box(0, 0, -1.92, 0.52, 0.34, 0.16, 0xff7b22, 2);
    rawParts.push(b.finish());
  }
  for (const s of [-1, 1]) {
    const b = createBuilder(0.75);
    b.slab(
      [[s * 0.9, 0.9], [s * 3.5, 1.3], [s * 3.3, -0.6], [s * 0.9, -1.2]],
      [0.14, 0.06, 0.06, 0.14],
      [0, -0.18, -0.18, 0],
      hull, dark, crimson
    );
    b.box(s * 3.45, -0.25, 0.55, 0.14, 0.85, 1.15, crimson, 0, rust);
    b.box(s * 1.65, -0.32, 1.45, 0.12, 0.12, 0.92, steel);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.65);
    b.box(0, 0.82, -0.45, 0.14, 0.52, 1.25, crimson, 0, rust);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.65);
    b.box(0, -0.68, -0.25, 0.12, 0.40, 0.95, dark, 0, steel);
    rawParts.push(b.finish());
  }

  return {
    combined: concatFloats(rawParts),
    parts: rawParts.map(recenterPart),
  };
}

// ---------------------------------------------------------------------------
// 9. Syndicate Flagship "КРОВАВЫЙ БАСТИОН" (8 Breakable Warship Parts — Mission 3!)
// ---------------------------------------------------------------------------
export function buildBossCruiserParts() {
  const obsidian = 0x1c212b;
  const slate = 0x333c4a;
  const crimson = 0xc83226;
  const darkRed = 0x781c18;
  const amber = 0xff8c28;
  const rawParts = [];

  // Part 1: Forward Armored Ram Prow
  {
    const b = createBuilder(0.95);
    b.loft([
      b.ringN(0, 0, 32, 0.6, 0.6, 6),
      b.ring8(0, 0.5, 22, 5.5, 3.8, 3.2, 0.35),
      b.ring8(0, 1.0, 6, 8.8, 5.4, 4.6, 0.35),
    ], (i) => (i === 0 ? crimson : obsidian), 0, null, slate);
    b.box(0, 3.8, 14, 3.5, 0.9, 4.5, amber, 2);
    rawParts.push(b.finish());
  }
  // Part 2 (idx 1): Mid Warship Hull & Glowing Reactor Core
  {
    const b = createBuilder(0.86);
    b.loft([
      b.ring8(0, 1.0, 6, 9.2, 5.6, 4.8, 0.35),
      b.ring8(0, 1.0, -14, 10.2, 6.2, 5.2, 0.35),
      b.ring8(0, 0.5, -26, 7.6, 4.8, 4.2, 0.38),
    ], (i, k) => (k === 1 ? crimson : obsidian), 0, slate, obsidian);
    b.lathe(0, -4, [[5.4, 5.6, slate, 0], [4.8, 7.2, obsidian, 0]], 10);
    b.box(0, 6.8, 2.0, 3.2, 0.9, 1.4, amber, 2);
    rawParts.push(b.finish());
  }
  // Parts 3 & 4 (idx 2, 3): Swept Armored Heavy Gunwings (gunwing_l=2, gunwing_r=3)
  for (const s of [-1, 1]) {
    const b = createBuilder(0.75);
    b.slab(
      [[s * 8.5, 10], [s * 24, 15], [s * 23, -6], [s * 9, -18]],
      [2.2, 0.9, 0.9, 2.0],
      [0, -1.2, -1.2, 0],
      slate, obsidian, crimson
    );
    b.tube([s * 16, 0.5, 8], [s * 16, 0.5, 21], 1.1, 0.7, 8, darkRed, 0, null, amber);
    rawParts.push(b.finish());
  }
  // Parts 5 & 6 (idx 4, 5): Twin Heavy Aft Drive Nacelles
  for (const s of [-1, 1]) {
    const b = createBuilder(0.74);
    b.loft([
      b.ringN(s * 10.5, 0, -10, 3.6, 3.6, 12),
      b.ringN(s * 10.5, 0, -28, 3.0, 3.0, 12),
    ], obsidian, 0, crimson, amber);
    b.loft([
      b.ringN(s * 10.5, 0, -28.2, 2.4, 2.4, 10),
      b.ringN(s * 10.5, 0, -25.5, 1.0, 1.0, 10),
    ], amber, 2, amber, null);
    rawParts.push(b.finish());
  }
  // Part 7 (idx 6): Dorsal Shield Generator Tower + Blade Spine (shield_gen=6)
  {
    const b = createBuilder(0.62);
    b.lathe(0, -4, [[5.2, 6.2, slate, 0], [4.2, 11.5, obsidian, 0], [2.4, 13.5, crimson, 0], [1.6, 15.2, amber, 2]], 10);
    b.slab([[0, -4], [0, -24], [0.8, -22], [0.8, -6]], [0.6, 0.6, 0.6, 0.6], [8.5, 13.5, 13.5, 8.5], crimson, obsidian, crimson);
    rawParts.push(b.finish());
  }
  // Part 8 (idx 7): Ventral Blade Spine
  {
    const b = createBuilder(0.62);
    b.slab([[0, 6], [0, -16], [0.8, -14], [0.8, 4]], [0.5, 0.5, 0.5, 0.5], [-6.5, -9.5, -9.5, -6.5], obsidian, darkRed, crimson);
    rawParts.push(b.finish());
  }

  return {
    combined: concatFloats(rawParts),
    parts: rawParts.map(recenterPart),
  };
}

export const buildBossBastionParts = buildBossCruiserParts;

// ---------------------------------------------------------------------------
// 9b. Pirate Interceptor (5 Parts) & Heavy Corsair Gunship (6 Parts)
// ---------------------------------------------------------------------------
export function buildPirateInterceptorParts() {
  const hull = 0x2a2433, dark = 0x13111c, magenta = 0xd9385a, gold = 0xf08c2e, steel = 0x5f687a, cyan = 0xff6242;
  const rawParts = [];
  {
    const b = createBuilder(0.95);
    b.loft([
      b.ringN(0, -0.04, 4.9, 0.04, 0.04, 8),
      b.ring8(0, 0.04, 1.2, 0.72, 0.44, 0.34, 0.36),
      b.ring8(0, 0.02, -2.5, 0.58, 0.36, 0.28, 0.38),
    ], (i) => (i === 0 ? magenta : hull), 0, null, dark);
    b.box(0, 0.38, 1.35, 0.26, 0.14, 0.85, cyan, 3);
    rawParts.push(b.finish());
  }
  for (const s of [-1, 1]) {
    const b = createBuilder(0.75);
    b.slab([[s * 0.75, -0.25], [s * 3.8, 3.0], [s * 3.7, 1.6], [s * 0.75, -2.2]],
      [0.14, 0.06, 0.06, 0.14], [0, 0.1, 0.1, 0], hull, dark, magenta);
    b.tube([s * 2.5, -0.06, 0.45], [s * 2.5, -0.06, 3.4], 0.11, 0.05, 8, steel, 0, dark, gold);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.62);
    b.slab([[0, -0.2], [0, -2.3], [0.1, -2.5], [0.1, -1.2]], [0.08, 0.08, 0.05, 0.05], [0.42, 0.42, 1.48, 1.48], magenta, dark, gold);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.84);
    for (const s of [-1, 1]) {
      b.tube([s * 0.55, 0, -2.15], [s * 0.55, 0, -3.15], 0.34, 0.28, 10, steel, 0, dark, cyan);
    }
    rawParts.push(b.finish());
  }
  return { combined: concatFloats(rawParts), parts: rawParts.map(recenterPart) };
}

export function buildPirateGunshipParts() {
  const hull = 0x352c2a, dark = 0x171416, crimson = 0xb83622, bronze = 0xc8742a, steel = 0x5c6470, glow = 0xff7028;
  const rawParts = [];
  {
    const b = createBuilder(0.95);
    b.loft([
      b.ringN(0, -0.1, 4.5, 0.18, 0.14, 8),
      b.ring8(0, 0.06, 1.2, 1.6, 0.9, 0.76, 0.36),
      b.ring8(0, 0.0, -3.0, 1.05, 0.64, 0.54, 0.38),
    ], (i) => (i === 0 ? crimson : hull), 0, dark, dark);
    b.box(0, 0.76, 1.45, 0.62, 0.22, 0.72, glow, 3);
    rawParts.push(b.finish());
  }
  for (const s of [-1, 1]) {
    const b = createBuilder(0.75);
    b.slab([[s * 1.45, 1.65], [s * 4.55, 0.4], [s * 4.45, -1.2], [s * 1.45, -1.95]],
      [0.24, 0.10, 0.10, 0.22], [0.05, -0.2, -0.2, 0.05], hull, dark, bronze);
    b.box(s * 2.85, -0.42, 0.25, 0.48, 0.22, 0.95, dark, 0, crimson);
    rawParts.push(b.finish());
  }
  for (const s of [-1, 1]) {
    const b = createBuilder(0.85);
    b.tube([s * 1.92, 0.1, 0.4], [s * 1.92, 0.06, -3.7], 0.62, 0.42, 10, steel, 0, dark, glow);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.64);
    b.lathe(0, -0.35, [[1.05, 0.78, dark, 0], [0.68, 1.45, bronze, 0], [0.24, 1.62, glow, 2]], 10);
    rawParts.push(b.finish());
  }
  return { combined: concatFloats(rawParts), parts: rawParts.map(recenterPart) };
}

// ---------------------------------------------------------------------------
// 9c. Boss 2 "ОМЕГА" (8 parts: aft_engines=4, jammer_spire=6, drone_bay=7)
//     & Boss 3 "ЛЕВИАФАН" (8 parts: prow_lance=0, citadel=1, reactor_l=2, reactor_r=3)
// ---------------------------------------------------------------------------
export function buildBossOmegaParts() {
  const carapace = 0x241d34, voidDark = 0x120f1c, bioTeal = 0x2d8a8e, swarmViolet = 0x8642d6, coreCyan = 0x58f0ff;
  const rawParts = [];
  {
    const b = createBuilder(0.95);
    b.loft([b.ringN(0, 0, 30, 1.2, 1.0, 8), b.ring8(0, 1.0, 8, 11.2, 5.8, 4.8, 0.36)], swarmViolet, 0, null, voidDark);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.86);
    b.loft([b.ring8(0, 1.0, 8, 11.5, 5.9, 4.9, 0.36), b.ring8(0, 0.6, -18, 9.8, 5.0, 4.2, 0.38)], carapace, 0, voidDark, voidDark);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.76);
    b.slab([[-10.5, 12], [-30, -4], [-30, -20], [-10.5, -16]], [1.8, 0.8, 0.8, 1.8], [0.4, 2.8, 2.8, 0.4], carapace, voidDark, swarmViolet);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.76);
    b.slab([[10.5, 14], [28, 20], [28, -2], [10.5, -14]], [1.8, 0.8, 0.8, 1.8], [0.4, -1.6, -1.6, 0.4], carapace, voidDark, bioTeal);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.76);
    for (const [ex, ey] of [[-7.5, 3.8], [7.5, 3.8], [-7.5, -3.8], [7.5, -3.8]]) {
      b.tube([ex, ey, -14], [ex, ey, -30], 3.4, 2.6, 10, voidDark, 0, swarmViolet, coreCyan);
    }
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.68);
    b.slab([[0, 2], [0, -19], [0.9, -17], [0.9, -3]], [0.6, 0.6, 0.5, 0.5], [-4.5, -9.5, -9.5, -4.5], voidDark, carapace, bioTeal);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.60);
    b.lathe(0, -12, [[4.5, 5.5, voidDark, 0], [2.4, 15.5, swarmViolet, 0], [1.1, 21.0, coreCyan, 2]], 12);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.62);
    b.box(0, -7.2, 10.0, 4.8, 2.6, 6.2, bioTeal, 0, coreCyan);
    rawParts.push(b.finish());
  }
  return { combined: concatFloats(rawParts), parts: rawParts.map(recenterPart) };
}

export function buildBossLeviathanParts() {
  const hull = 0x263240, armor = 0x455668, dark = 0x131922, gold = 0xe8b43c, lance = 0xff5a2a, cyan = 0x6ce8ff;
  const rawParts = [];
  {
    const b = createBuilder(0.95);
    b.loft([b.ringN(0, 1.0, 38, 0.6, 0.6, 8), b.ring8(0, 1.0, 18, 6.2, 4.2, 3.8, 0.36)], gold, 0, lance, dark);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.62);
    b.lathe(0, 2.0, [[5.4, 6.5, armor, 0], [4.2, 12.5, hull, 0], [1.4, 19.5, gold, 0], [0.5, 22.5, cyan, 2]], 12);
    rawParts.push(b.finish());
  }
  for (const s of [-1, 1]) {
    const b = createBuilder(0.74);
    b.tube([s * 9.5, 1.5, -6], [s * 15.5, 2.0, -6], 2.0, 2.0, 8, dark);
    b.lathe(s * 16, -6, [[2.2, -3.5, dark, 0], [5.4, 2.0, lance, 2], [2.2, 7.5, gold, 0]], 12);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.86);
    b.loft([b.ring8(0, 0.8, 18.5, 8.2, 5.2, 4.6, 0.36), b.ring8(0, 0.0, -26.0, 9.2, 5.2, 4.6, 0.36)], hull, 0, dark, dark);
    rawParts.push(b.finish());
  }
  for (const s of [-1, 1]) {
    const b = createBuilder(0.78);
    b.slab([[s * 10, 12], [s * 22, 4], [s * 22, -24], [s * 10, -22]], [2.0, 1.2, 1.2, 2.0], [0.4, -0.6, -0.6, 0.4], armor, dark, gold);
    b.tube([s * 12.5, 0.2, -12], [s * 12.5, 0.2, -33], 3.8, 3.0, 10, hull, 0, dark, cyan);
    rawParts.push(b.finish());
  }
  {
    const b = createBuilder(0.66);
    b.slab([[0, 12], [0, -24], [0.9, -20], [0.9, 4]], [0.8, 0.8, 0.5, 0.5], [-4.8, -11.5, -11.5, -4.8], hull, dark, gold);
    rawParts.push(b.finish());
  }
  return { combined: concatFloats(rawParts), parts: rawParts.map(recenterPart) };
}

// ---------------------------------------------------------------------------
// 9d. Airborne Trading Port ("ПОРТ «АЭРОС»")
// ---------------------------------------------------------------------------
export function buildAirPort() {
  const b = createBuilder(0.95);
  const cream = 0xe8dfd0, bronze = 0xc89242, teal = 0x3b8ea5, dark = 0x1b242f, steel = 0x5c7084, cyan = 0x72e6ff, amber = 0xffae3d;
  b.lathe(0, 0, [
    [2.5, -42, cyan, 2], [18, -24, bronze, 0], [34, -4, cream, 0], [24, 18, dark, 0], [16, 28, cream, 0], [6, 56, steel, 0], [1.8, 72, amber, 2],
  ], 16, 0, cyan, amber);
  b.setTag(0.76);
  b.torusRing(78, 0, 24, [[-11, 4], [-7, 8], [7, 8], [11, 4], [11, -4], [7, -8], [-7, -8], [-11, -4]],
    (i, k) => (k === 1 ? bronze : k === 3 && i % 2 === 0 ? cyan : steel),
    (i, k) => (k === 3 && i % 2 === 0 ? 1 : 0));
  b.setTag(0.86);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    b.tube([ca * 30, 0, sa * 30], [ca * 72, 0, sa * 72], 5.2, 4.4, 8, steel);
    b.lathe(ca * 94, sa * 94, [[14, -5.5, dark, 0], [22, 0.5, cream, 0], [20, 1.8, teal, 0]], 10, a, dark, teal);
  }
  return b.finish();
}

// ---------------------------------------------------------------------------
// 10. Suspended Aerial Telemetry Buoy Ring (Planetary Sky Objectives — Zero Terrain Edits!)
// ---------------------------------------------------------------------------
export function buildAeroBuoy() {
  const b = createBuilder(0.85);
  const white = 0xe4eef4, steel = 0x4c5f70, dark = 0x1a222c, cyan = 0x72d6e8, gold = 0xf3c95b;
  // Sleek tapered hovering telemetry spire
  b.lathe(0, 0, [
    [1.0, -24, cyan, 2],
    [3.8, -14, dark, 0],
    [6.2, -3, steel, 0],
    [6.8, 3, white, 0],
    [4.4, 14, steel, 0],
    [1.5, 25, gold, 2],
  ], 10, 0, cyan, gold);
  // Wide illuminated floating scan ring around the buoy (fly through or scan [V]!)
  b.torusRing(24, 0, 20, [[-1.6, 1.1], [0, 1.8], [1.6, 1.1], [1.6, -1.1], [0, -1.8], [-1.6, -1.1]],
    (i, k) => (k === 1 || k === 4 ? gold : i % 2 === 0 ? cyan : steel),
    (i, k) => (i % 2 === 0 && (k === 2 || k === 5) ? 2 : 0)
  );
  // 4 delicate support struts connecting buoy core to outer ring
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    b.tube([Math.cos(a) * 6, 0, Math.sin(a) * 6], [Math.cos(a) * 22.5, 0, Math.sin(a) * 22.5], 0.9, 0.7, 6, dark);
  }
  return b.finish();
}

// ---------------------------------------------------------------------------
// 11. Deep-Space Condor Black-Box Transponder Pod
// ---------------------------------------------------------------------------
export function buildBlackBox() {
  const b = createBuilder(0.85);
  const orange = 0xe67a2e, dark = 0x1a202a, steel = 0x566472, gold = 0xffda68;
  b.lathe(0, 0, [
    [1.8, -7, dark, 0],
    [4.6, -4, orange, 0],
    [5.2, 0, steel, 0],
    [4.6, 4, orange, 0],
    [1.8, 7, dark, 0],
    [0.6, 14, gold, 2],
  ], 8, 0, dark, gold);
  b.torusRing(8.5, 0, 12, [[-0.6, 0.6], [0.6, 0.6], [0.6, -0.6], [-0.6, -0.6]], gold, 2);
  return b.finish();
}

// ---------------------------------------------------------------------------
// 11. Asteroids & Loot
// ---------------------------------------------------------------------------
export function buildAsteroid(seed = 1337) {
  const b = createBuilder(0.0);
  const r = rng(seed);
  const rings = 4, segs = 7;
  const pts = [];
  for (let i = 0; i <= rings; i++) {
    const phi = (i / rings) * Math.PI;
    const row = [];
    for (let j = 0; j < segs; j++) {
      const th = (j / segs) * TAU;
      const rad = (i === 0 || i === rings) ? 0.95 : 0.72 + r() * 0.48;
      row.push([
        Math.sin(phi) * Math.cos(th) * rad,
        Math.cos(phi) * rad * 0.88,
        Math.sin(phi) * Math.sin(th) * rad,
      ]);
    }
    pts.push(row);
  }
  const rockA = 0x5c554e, rockB = 0x766c5f, ore = 0xe8ad42;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const jn = (j + 1) % segs;
      const col = r() < 0.16 ? ore : (i + j) % 2 ? rockA : rockB;
      if (i === 0) b.tri(pts[0][0], pts[1][jn], pts[1][j], col);
      else if (i === rings - 1) b.tri(pts[i][j], pts[i][jn], pts[rings][0], col);
      else b.quad(pts[i][j], pts[i][jn], pts[i + 1][jn], pts[i + 1][j], col);
    }
  }
  return b.finish();
}

export function buildLootCanister() {
  const b = createBuilder(0.0);
  b.prism([0, 0, 0], [0, 2.6, 0], 1.8, 0.0, 4, 0xf3c95b, 1);
  b.prism([0, -2.6, 0], [0, 0, 0], 0.0, 1.8, 4, 0x72d6e8, 2);
  return b.finish();
}

// ---------------------------------------------------------------------------
// 12. Native-Resolution Cinematic 3-Layer 3D Energy Blaster Bolt (7 floats/vert)
//     Layout: [px, py, pz, nx, ny, nz, layerFlag]:
//       0.0 = wide soft Gaussian bloom & elongated motion-blur wake
//       0.5 = vivid mid plasma energy jacket
//       1.0 = incandescent white-hot plasma core
// ---------------------------------------------------------------------------
export function buildLaserBolt3D() {
  const out = [];
  const pushSpindle = (profile, segs, layerFlag) => {
    const rings = profile.map(([z, r]) => {
      const ring = [];
      for (let k = 0; k < segs; k++) {
        const a = (k / segs) * TAU;
        ring.push([Math.cos(a) * r, Math.sin(a) * r, z, Math.cos(a), Math.sin(a), 0]);
      }
      return ring;
    });
    const emit = (v) => out.push(v[0], v[1], v[2], v[3], v[4], v[5], layerFlag);
    for (let i = 0; i + 1 < rings.length; i++) {
      const r0 = rings[i], r1 = rings[i + 1];
      for (let k = 0; k < segs; k++) {
        const kn = (k + 1) % segs;
        emit(r0[k]); emit(r0[kn]); emit(r1[kn]);
        emit(r0[k]); emit(r1[kn]); emit(r1[k]);
      }
    }
  };
  // Layer 0: Wide soft atmospheric bloom & elongated motion-blur trail (layerFlag = 0.0)
  pushSpindle([
    [-1.72, 0.06], [-1.20, 1.05], [-0.45, 2.05], [0.28, 2.38], [0.78, 1.85], [1.08, 0.72], [1.18, 0.04],
  ], 12, 0.0);
  // Layer 1: Vivid outer plasma energy jacket (layerFlag = 0.5)
  pushSpindle([
    [-1.18, 0.02], [-0.76, 0.58], [-0.15, 0.98], [0.50, 0.95], [0.88, 0.58], [1.04, 0.02],
  ], 10, 0.5);
  // Layer 2: Superheated white-hot core needle (layerFlag = 1.0)
  pushSpindle([
    [-0.92, 0.01], [-0.52, 0.30], [0.10, 0.42], [0.68, 0.38], [0.98, 0.01],
  ], 8, 1.0);
  return new Float32Array(out);
}

// ---------------------------------------------------------------------------
// 13. Hangar Bay Energy Forcefield Portal Plane (5 floats/vert: px,py,pz,u,v)
//     Matches the exact trapezoid opening at z = -4.82 in sci_fi_hangar.glb!
// ---------------------------------------------------------------------------
export function buildHangarBarrierQuad() {
  const z = -4.82;
  const x0 = -1.92, x1 = 1.92;
  const y0 = -0.72, y1 = 0.98;
  return new Float32Array([
    x0, y0, z, 0, 0,
    x1, y0, z, 1, 0,
    x1, y1, z, 1, 1,
    x0, y0, z, 0, 0,
    x1, y1, z, 1, 1,
    x0, y1, z, 0, 1,
  ]);
}
