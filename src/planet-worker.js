// ============================================================================
// AETHERION — Dusk-Sim-Grade Planetary World & Volumetric Cloud Web Worker
// Generates:
//  - 1024x1024 derivative-damped ridge terrain + ocean/lake bathymetry
//  - Exact signed shoreline distance (sandy beaches, foam, shallow turquoise)
//  - Baked dense multi-species forests / spires / crystals into heightfield
//  - Long directional sun shadows + curvature AO + rock strata terraces
//  - Conservative max-height R16UI mip pyramid (for fast quadtree raymarching)
//  - 512x512 volumetric cauliflower cumulus cloud deck R16UI mip pyramid
//  - Pristine natural terrain (zero ground structures)
// ============================================================================

export const PLANET_N = 1024;
export const PLANET_SCALE = 2.6; // meters per texel -> 2662.4m periodic tile
export const PLANET_WORLD_SIZE = PLANET_N * PLANET_SCALE;
export const CLOUD_N = 512;
export const CLOUD_BASE_Y = 92 * PLANET_SCALE;   // ~239m cloud deck base
export const CLOUD_HEIGHT_Y = 38 * PLANET_SCALE; // ~99m thick volumetric clouds

function duskPlanetWorkerFn() {
  self.onmessage = function (e) {
    const { seed, biome, sunDir } = e.data;
    const N = 1024;
    const MASK = N - 1;
    const SCALE = 2.6;
    const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
    const smooth = (a, b, x) => {
      const t = clamp((x - a) / (b - a), 0, 1);
      return t * t * (3 - 2 * t);
    };

    // Periodic gradient noise with analytic derivatives (dX, dY) — from Dusk Sim!
    const P = new Uint8Array(512);
    const GX = new Float32Array(256);
    const GY = new Float32Array(256);
    const RV = new Float32Array(256);
    {
      let s = (seed * 7919 + 17) >>> 0;
      const rnd = () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
      for (let i = 0; i < 8; i++) rnd();
      const perm = Array.from({ length: 256 }, (_, i) => i);
      for (let i = 255; i > 0; i--) {
        const j = (rnd() * (i + 1)) | 0;
        const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
      }
      for (let i = 0; i < 512; i++) P[i] = perm[i & 255];
      for (let i = 0; i < 256; i++) {
        const a = (i / 256) * Math.PI * 2;
        GX[i] = Math.cos(a);
        GY[i] = Math.sin(a);
        RV[i] = rnd();
      }
    }

    let dX = 0, dY = 0;
    function gn(x, y, per, off) {
      let xi = Math.floor(x), yi = Math.floor(y);
      const fx = x - xi, fy = y - yi;
      xi %= per; if (xi < 0) xi += per;
      yi %= per; if (yi < 0) yi += per;
      const xj = xi + 1 === per ? 0 : xi + 1;
      const yj = yi + 1 === per ? 0 : yi + 1;
      const A = P[(xi + off * 37) & 255], B = P[(xj + off * 37) & 255];
      const h00 = P[(A + yi) & 255], h10 = P[(B + yi) & 255];
      const h01 = P[(A + yj) & 255], h11 = P[(B + yj) & 255];
      const g0x = GX[h00], g0y = GY[h00], g1x = GX[h10], g1y = GY[h10];
      const g2x = GX[h01], g2y = GY[h01], g3x = GX[h11], g3y = GY[h11];
      const a = g0x * fx + g0y * fy;
      const b = g1x * (fx - 1) + g1y * fy;
      const c = g2x * fx + g2y * (fy - 1);
      const d = g3x * (fx - 1) + g3y * (fy - 1);
      const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
      const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
      const vx = 30 * fx * fx * (fx * (fx - 2) + 1);
      const vy = 30 * fy * fy * (fy * (fy - 2) + 1);
      const k = a - b - c + d;
      dX = g0x + ux * (g1x - g0x) + uy * (g2x - g0x) + ux * uy * (g0x - g1x - g2x + g3x) + vx * (uy * k + b - a);
      dY = g0y + ux * (g1y - g0y) + uy * (g2y - g0y) + ux * uy * (g0y - g1y - g2y + g3y) + vy * (ux * k + c - a);
      return a + ux * (b - a) + uy * (c - a) + ux * uy * k;
    }

    const hash = (x, y, o) => RV[P[(P[(x + o * 53) & 255] + y + ((x >> 8) * 91) + ((y >> 8) * 57)) & 255]];

    // -----------------------------------------------------------------------
    // PHASE 1: Base elevation (water = 0), forest density, biome variation
    // -----------------------------------------------------------------------
    const baseH = new Float32Array(N * N);
    const dens = new Uint8Array(N * N);
    const vari = new Uint8Array(N * N);
    let spawnHint = null;

    if (biome === 'cloud') {
      // Nimbus: zero solid ground! Reuse heightfield as lower volumetric cloud sea deck (18..55 grid units)
      for (let y = 0, i = 0; y < N; y++) {
        const w = y / N;
        for (let x = 0; x < N; x++, i++) {
          const u = x / N;
          const b1 = gn(u * 4, w * 4, 4, 101) * 0.55 + gn(u * 9, w * 9, 9, 102) * 0.35 + gn(u * 21, w * 21, 21, 103) * 0.18;
          const dome = Math.max(0, b1 + 0.35);
          const puff = Math.abs(gn(u * 16 + 0.4, w * 16 + 0.2, 16, 104)) * 7.5;
          baseH[i] = clamp(18.0 + dome * 24.0 + puff, 18.0, 55.0);
          dens[i] = clamp(128 + b1 * 120, 0, 255);
          vari[i] = clamp(128 + gn(u * 14, w * 14, 14, 105) * 140, 0, 255);
        }
      }
    } else if (biome === 'canyon') {
      // Arroyo: 100% u,v-periodic Grand Canyon / Monument Valley + continuous river + flanking plateau plains
      const TAU = Math.PI * 2;
      const spineU = (v) => (
        0.5
        + 0.13 * Math.sin(TAU * v)
        + 0.055 * Math.sin(TAU * 2 * v + 1.1)
        + 0.025 * gn(1.5, v * 3, 3, 19)
      );
      const spineU2 = (v) => (
        0.5
        + 0.16 * Math.sin(TAU * (v - 0.35))
        + 0.04 * Math.sin(TAU * 2 * v + 0.8)
      );

      // Compute exact spawn position & local canyon tangent at v = 0.5
      const eps = 0.002;
      const uMid = spineU(0.5);
      const du = spineU(0.5 + eps) - spineU(0.5 - eps);
      spawnHint = {
        x: uMid * N * SCALE,
        z: 0.5 * N * SCALE,
        hdg: Math.atan2(du, 2 * eps),
      };

      const perDist = (a, b) => {
        const d = Math.abs(a - b);
        return Math.min(d, 1 - d);
      };

      const evalCanyonHeight = (dC, ePlat, riverDepth) => {
        if (dC < 0.020) {
          return -riverDepth - (0.020 - dC) * 220;
        }
        if (dC < 0.044) {
          const tF = (dC - 0.020) / 0.024;
          return 0.4 + tF * 4.9;
        }
        if (dC < 0.115) {
          const tW = smooth(0.044, 0.115, dC);
          const steps = 5.0;
          const raw = tW * steps;
          const st = Math.floor(raw);
          const fr = raw - st;
          const ter = (st + (fr < 0.46 ? fr * 0.32 : 0.1472 + (fr - 0.46) * 1.579)) / steps;
          return 5.3 + ter * (ePlat - 5.3);
        }
        return ePlat;
      };

      for (let y = 0, i = 0; y < N; y++) {
        const w = y / N;
        const s1 = spineU(w);
        const s2 = spineU2(w);
        const w2 = Math.pow(0.5 - 0.5 * Math.cos(TAU * w), 2.0);
        for (let x = 0; x < N; x++, i++) {
          const u = x / N;
          const d1Raw = perDist(u, s1);
          const d2Raw = perDist(u, s2);
          const rimJit = (gn(u * 14, w * 14, 14, 81) * 0.65 + gn(u * 30, w * 30, 30, 82) * 0.35) * 0.0055 * smooth(0.016, 0.06, d1Raw);
          const d1 = Math.max(0, d1Raw + rimJit);
          const d2 = Math.max(0, d2Raw + rimJit * 0.85);

          // Flanking plateau plains + Monument Valley flat-topped mesas
          const platBase = 62.0 + gn(u * 5, w * 5, 5, 85) * 5.8 + gn(u * 13, w * 13, 13, 86) * 2.8;
          const mesaMask = smooth(0.24, 0.44, gn(u * 6, w * 6, 6, 88) + 0.25 * gn(u * 14, w * 14, 14, 89));
          const ePlat = clamp(platBase + mesaMask * 26.0, 56.0, 98.0);

          const eMain = evalCanyonHeight(d1, ePlat, 5.5);
          const eTrib = evalCanyonHeight(d2, ePlat, 3.2);
          let e = eMain * (1 - w2) + Math.min(eMain, eTrib) * w2;
          // Fine floor/plateau erosion ripples without filling river channel
          if (e > 0.6) {
            e += gn(u * 28, w * 28, 28, 87) * (e < 8 ? 0.65 : 1.35);
          }
          baseH[i] = clamp(e, -14.0, 118.0);
          dens[i] = clamp(128 + gn(u * 10, w * 10, 10, 61) * 140, 0, 255);
          vari[i] = clamp(128 + (gn(u * 12, w * 12, 12, 71) + 0.45 * gn(u * 34, w * 34, 34, 72)) * 175, 0, 255);
        }
      }
    } else if (biome === 'storm') {
      // Tempest: ~88% deep stormy ocean (seafloor <= -10, well below -6.5 wave trough floor) + jagged basalt sea stacks
      for (let y = 0, i = 0; y < N; y++) {
        const w = y / N;
        for (let x = 0; x < N; x++, i++) {
          const u = x / N;
          const arch = gn(u * 4, w * 4, 4, 151) * 0.60
            + gn(u * 9 + 0.3, w * 9 + 0.6, 9, 152) * 0.45
            + gn(u * 18, w * 18, 18, 153) * 0.25;
          const stackMask = smooth(0.28, 0.54, arch);
          if (stackMask > 0.005) {
            let spire = 0, a = 1, per = 12;
            for (let o = 0; o < 4; o++) {
              const r = 1 - Math.abs(gn(u * per + o * 0.41, w * per + o * 0.73, per, 160 + o)) * 2.0;
              spire += a * Math.max(-0.35, r);
              a *= 0.52;
              per = per * 2 + (o & 1);
            }
            const hStack = stackMask * (15.0 + Math.max(0, spire) * 26.0) - (1.0 - stackMask) * 14.5;
            baseH[i] = clamp(hStack, -22.0, 46.0);
          } else {
            baseH[i] = clamp(-13.5 - Math.abs(gn(u * 7, w * 7, 7, 155)) * 8.5, -24.0, -10.0);
          }
          dens[i] = 0;
          vari[i] = clamp(128 + (gn(u * 12, w * 12, 12, 71) + 0.45 * gn(u * 34, w * 34, 34, 72)) * 175, 0, 255);
        }
      }
    } else {
      const TAU = Math.PI * 2;
      const riverU = (v) => (
        0.5
        + 0.14 * Math.sin(TAU * v + 0.4)
        + 0.06 * Math.sin(TAU * 2 * v + 1.7)
        + 0.024 * gn(1.5, v * 3, 3, 141)
      );
      for (let y = 0, i = 0; y < N; y++) {
        const w = y / N;
        const rSpine = biome === 'alpine' ? riverU(w) : 0;
        for (let x = 0; x < N; x++, i++) {
          const u = x / N;
          const wx = gn(u * 5, w * 5, 5, 11) + 0.5 * gn(u * 13, w * 13, 13, 12);
          const wz = gn(u * 5, w * 5, 5, 21) + 0.5 * gn(u * 13, w * 13, 13, 22);
          const U = u + wx * 0.055;
          const V = w + wz * 0.055;

          let c = gn(U * 4, V * 4, 4, 1)
            + gn(U * 8 + 0.3, V * 8 + 0.7, 8, 2) * 0.78
            + gn(U * 16, V * 16, 16, 3) * 0.48
            + gn(U * 32, V * 32, 32, 4) * 0.22;
          if (biome === 'desert') c += 0.24;
          else if (biome === 'volcanic') c += 0.14;
          else if (biome === 'ice') c += 0.04;
          else if (biome === 'alpine') c += 0.06;
          else c += 0.08;

          let e;
          if (c > 0) {
            // Derivative-damped alpine ridges: valleys stay smooth, crests stay sharp
            let s = 0, a = 1, gx = 0, gz = 0, per = 7;
            for (let o = 0; o < 6; o++) {
              let r = gn(U * per + o * 0.37, V * per + o * 0.71, per, 30 + o);
              const ab = Math.sqrt(r * r + 0.004);
              const sg = -r / ab;
              r = 1 - ab * 2.1;
              gx += sg * dX * a * 0.9;
              gz += sg * dY * a * 0.9;
              s += (a * r) / (1 + (gx * gx + gz * gz) * 0.32);
              a *= 0.5;
              per = per * 2 + (o & 1);
            }
            const m = smooth(0.02, 0.5, gn(u * 3 + 0.5, w * 3 + 0.2, 3, 7) + c * 0.5);
            const inl = smooth(0.02, 0.4, c);
            if (biome === 'alpine') {
              e = c * 32 * (0.36 + 0.64 * smooth(0, 0.22, c)) + m * inl * (s * 84 - 4) + inl * s * 10;
              if (e > 88) e = 88 + 30 * (1 - Math.exp(-(e - 88) / 36));
            } else {
              e = c * 28 * (0.36 + 0.64 * smooth(0, 0.22, c)) + m * inl * (s * 54 - 5) + inl * s * 6;
              if (biome === 'desert') {
                // Terraced canyon mesas!
                const step = Math.floor(e / 16) * 16;
                const fr = (e - step) / 16;
                e = step + (fr < 0.62 ? fr * 0.3 : 0.186 + (fr - 0.62) * 2.14) * 16;
              }
              if (e > 82) e = 82 + 28 * (1 - Math.exp(-(e - 82) / 32));
            }
            const flat = 5.5 + 2.5 * gn(u * 18, w * 18, 18, 50);
            if (e < 0) e = c * 7;
            if (e < flat) e = e * (0.45 + 0.55 * (e / flat));
            e += 0.12;
          } else {
            e = -(Math.pow(-c, 1.25) * 44 * (1 + gn(u * 20, w * 20, 20, 9) * 0.55)) - 0.06 + c * 3;
            if (e < -28) e = -28 + (e + 28) * 0.3;
          }

          if (biome === 'volcanic') {
            // Sculpt dramatic periodic volcanic caldera cones & impact craters with sunken magma bowls!
            const craters = [
              [0.24, 0.28, 0.125, 68, 12],
              [0.72, 0.32, 0.140, 82, 14],
              [0.48, 0.74, 0.135, 76, 13],
              [0.84, 0.80, 0.095, 52, 8],
              [0.16, 0.78, 0.090, 48, 7],
            ];
            for (let ci = 0; ci < craters.length; ci++) {
              const [cx0, cz0, cr, rimH, bowlDepth] = craters[ci];
              let dcx = Math.abs(u - cx0); if (dcx > 0.5) dcx = 1 - dcx;
              let dcz = Math.abs(w - cz0); if (dcz > 0.5) dcz = 1 - dcz;
              const jDist = gn(u * 24 + ci * 1.7, w * 24 + ci * 2.3, 24, 170 + ci) * 0.012;
              const dr = Math.hypot(dcx, dcz) + jDist;
              const nr = dr / cr;
              if (nr < 1.65) {
                if (nr < 0.52) {
                  // Deep sunken glowing magma caldera bowl inside the volcano!
                  const bowl = smooth(0.52, 0.18, nr);
                  e = e * (1 - bowl) + (-bowlDepth + gn(u * 18, w * 18, 18, 181) * 2.2) * bowl;
                } else {
                  // Steep jagged volcanic cone peaking at nr ~ 0.68 and sloping out to nr = 1.65
                  const rimProfile = nr < 0.70
                    ? smooth(0.50, 0.70, nr)
                    : Math.pow(smooth(1.65, 0.70, nr), 1.55);
                  const ridgeJ = 0.82 + 0.32 * Math.abs(gn(u * 20, w * 20, 20, 185 + ci));
                  e = Math.max(e, -4) + rimProfile * rimH * ridgeJ;
                }
              }
            }
            e = clamp(e, -24.0, 114.0);
          }

          if (biome === 'alpine') {
            let dR = Math.abs(u - rSpine);
            dR = Math.min(dR, 1 - dR);
            const jitR = gn(u * 18, w * 18, 18, 142) * 0.004 * smooth(0.012, 0.06, dR);
            const dRiver = Math.max(0, dR + jitR);
            if (dRiver < 0.017) {
              const rBed = -3.4 - ((0.017 - dRiver) / 0.017) * 5.2;
              e = Math.min(e, rBed);
            } else if (dRiver < 0.08 && e > 0) {
              const tVal = smooth(0.017, 0.08, dRiver);
              const bankFloor = 1.4 + e * 0.12 + gn(u * 14, w * 14, 14, 143) * 1.1;
              if (e > bankFloor) e = bankFloor + (e - bankFloor) * tVal;
            }
            e = Math.min(e, 118.0);
          }

          baseH[i] = e;
          const fd = gn(u * 10, w * 10, 10, 61) + 0.5 * gn(u * 26, w * 26, 26, 62);
          dens[i] = clamp(128 + fd * 155, 0, 255);
          const vd = gn(u * 12, w * 12, 12, 71) + 0.45 * gn(u * 34, w * 34, 34, 72);
          vari[i] = clamp(128 + vd * 175, 0, 255);
        }
      }
    }

    // -----------------------------------------------------------------------
    // PHASE 2: Exact signed distance to shoreline (+ = land, - = water)
    // -----------------------------------------------------------------------
    const sdMap = new Float32Array(N * N).fill(99);
    for (let y = 0; y < N; y++) {
      const row = y * N;
      const down = ((y + 1) & MASK) * N;
      for (let x = 0; x < N; x++) {
        const i = row + x, a = baseH[i];
        const xr = (x + 1) & MASK;
        const r = baseH[row + xr], d = baseH[down + x];
        if ((a < 0) !== (r < 0)) {
          const t = a / (a - r);
          if (t < sdMap[i]) sdMap[i] = t;
          if (1 - t < sdMap[row + xr]) sdMap[row + xr] = 1 - t;
        }
        if ((a < 0) !== (d < 0)) {
          const t = a / (a - d);
          if (t < sdMap[i]) sdMap[i] = t;
          if (1 - t < sdMap[down + x]) sdMap[down + x] = 1 - t;
        }
      }
    }
    const diag = 1.41;
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < N; y++) {
        const up = ((y - 1) & MASK) * N, row = y * N;
        for (let x = 0; x < N; x++) {
          let d = sdMap[row + x];
          const l = (x - 1) & MASK, k = (x + 1) & MASK;
          d = Math.min(d, sdMap[row + l] + 1, sdMap[up + x] + 1, sdMap[up + l] + diag, sdMap[up + k] + diag);
          sdMap[row + x] = d;
        }
      }
      for (let y = N - 1; y >= 0; y--) {
        const dn = ((y + 1) & MASK) * N, row = y * N;
        for (let x = N - 1; x >= 0; x--) {
          let d = sdMap[row + x];
          const l = (x - 1) & MASK, k = (x + 1) & MASK;
          d = Math.min(d, sdMap[row + k] + 1, sdMap[dn + x] + 1, sdMap[dn + l] + diag, sdMap[dn + k] + diag);
          sdMap[row + x] = d;
        }
      }
    }
    for (let i = 0; i < N * N; i++) if (baseH[i] < 0) sdMap[i] = -sdMap[i];

    // -----------------------------------------------------------------------
    // PHASE 3: Materials, dense baked forests / spires / crystals
    // 0=water, 1=sand/shore, 2=meadow, 3=warm tree/crystal, 4=conifer/spire,
    // 5=rock/cliff, 6=snow/peak, 7=mossy rock / natural terrain accent
    // -----------------------------------------------------------------------
    const H = new Float32Array(N * N);
    const matMap = new Uint8Array(N * N);
    const rndMap = new Uint8Array(N * N);
    const S = 4; // jittered canopy cell spacing

    for (let y = 0, i = 0; y < N; y++) {
      const row = y * N;
      const yUp = ((y - 1) & MASK) * N;
      const yDn = ((y + 1) & MASK) * N;
      for (let x = 0; x < N; x++, i++) {
        const e = baseH[i];
        const hx = baseH[row + ((x + 1) & MASK)] - baseH[row + ((x - 1) & MASK)];
        const hy = baseH[yDn + x] - baseH[yUp + x];
        const sl = Math.sqrt(hx * hx + hy * hy) * 0.5;
        const rn = hash(x, y, 1);
        const vr = vari[i];
        const sd = sdMap[i];
        let mat = 2, top = e, va = rn * 255;

        if (biome === 'cloud') {
          mat = clamp(Math.round(1 + ((e - 18) / 37) * 5), 1, 6);
        } else if (biome === 'canyon') {
          if (e < 0) {
            mat = 0;
          } else if (sd < 3.2 && e < 2.8) {
            mat = 1;
          } else if (e < 8.5) {
            mat = vr > 164 ? 2 : 1;
          } else if (sl > 0.72) {
            const band = Math.floor((e + (vr - 128) * 0.025) / 10.5) & 1;
            mat = band ? 7 : 5;
          } else if (e > 84) {
            mat = 6;
          } else if (e > 52) {
            mat = vr > 175 ? 5 : 2;
          } else {
            mat = 5;
          }
        } else if (biome === 'storm') {
          if (e < 0) {
            mat = 0;
          } else if (e < 6.5 || (vr > 135 && sl > 0.55)) {
            mat = 7;
          } else if (e > 34 && sl < 0.75) {
            mat = 6;
          } else {
            mat = 5;
          }
        } else if (e < 0) {
          mat = 0;
        } else {
          const jit = (vr - 128) * 0.02;
          if (biome === 'alpine') {
            if (e > 76 + jit * 4 + sl * 3.5 + rn * 2 || (e > 64 + jit * 3 && sl < 0.62)) mat = 6;
            else if (sl > 0.92 + rn * 0.14 || e > 52 + jit * 4 + rn * 3) mat = 5;
            else if (sd < 2.6 + (vr & 63) * 0.05 && sl < 0.56 && e < 3.4) mat = 1;
            else mat = 2;
          } else if (biome === 'volcanic') {
            // ZERO trees, ZERO snow! Scorched obsidian crags, glowing magma fissures & caldera rims!
            const fissure = Math.abs(gn((x / N) * 18, (y / N) * 18, 18, 192));
            if (sd < 2.2 && e < 3.5) mat = 1;
            else if (fissure < 0.042 && e < 46 && sl < 1.1) mat = 3; // glowing molten magma cracks!
            else if (e > 64 + jit * 4) mat = 6; // scorched glowing caldera rim (red-orange ramp, never snow!)
            else if (sl > 0.92 + rn * 0.14 || e > 42 + jit * 4) mat = 5; // dark volcanic cliff walls
            else if (vr > 172 && sl > 0.45) mat = 4; // jagged obsidian crags
            else mat = 2; // dark basalt ash plains
          } else {
            if (e > 76 + jit * 5 + sl * 5 + rn * 3) mat = 6;
            else if (sl > 0.96 + rn * 0.14 || e > 52 + jit * 5 + rn * 4) mat = 5;
            else if (sd < 2.4 + (vr & 63) * 0.05 && sl < 0.52 && e < 3.4) mat = 1;
            else mat = 2;
          }

          // Dense Dusk-Sim baked tree crowns / biome clusters (NEVER on volcanic planets!)
          const maxTreeH = biome === 'alpine' ? 76 : biome === 'forest' ? 56 : biome === 'ice' ? 46 : 38;
          const maxSlope = biome === 'alpine' ? 1.48 : 1.2;
          if (biome !== 'volcanic' && e < maxTreeH && sl < maxSlope && sd > 2.1) {
            const cx = x >> 2, cy = y >> 2;
            let best = 0, bm = 4, bv = 0;
            for (let gy = cy - 1; gy <= cy + 1; gy++) {
              for (let gx = cx - 1; gx <= cx + 1; gx++) {
                const wx = gx & ((N / S) - 1), wy = gy & ((N / S) - 1);
                const tx = gx * S + 0.4 + hash(wx, wy, 2) * 3.2;
                const ty = gy * S + 0.4 + hash(wx, wy, 3) * 3.2;
                const k = ((ty & MASK) * N) + (tx & MASK);
                const kind = hash(wx, wy, 4);
                const fd = dens[k] / 255;
                const hTree = baseH[k];
                const isAlpineSnowy = biome === 'alpine' && hTree >= 40 && hTree <= 76;
                const baseNeed = biome === 'alpine'
                  ? (isAlpineSnowy ? 0.34 : 0.36)
                  : biome === 'forest' ? 0.44 : biome === 'ice' ? 0.56 : 0.64;
                const altPenalty = biome === 'alpine'
                  ? (hTree > 64 ? (hTree - 64) * 0.020 : 0)
                  : (hTree > 40 ? (hTree - 40) * 0.02 : 0);
                const need = baseNeed - (kind - 0.5) * 0.16 + altPenalty;
                if (sdMap[k] < 2.6 || hTree > maxTreeH || (fd < need && kind < 0.955)) continue;

                const pv = vari[k];
                const isPointy = isAlpineSnowy
                  ? true
                  : (biome === 'volcanic' || biome === 'ice'
                    ? kind < 0.72
                    : (hTree > 36 ? kind < 0.62 : kind < 0.25 || (pv > 142 && pv < 172 && kind < 0.8)));
                const rad = isPointy ? 1.78 : 2.15 + kind * 0.65;
                const dx = x - tx, dy = y - ty;
                const dd = Math.sqrt(dx * dx + dy * dy) / rad;
                if (dd >= 1) continue;
                const crownH = isPointy
                  ? (1 - dd) * 5.6 + 0.55
                  : Math.sqrt(1 - dd * dd) * (2.6 + kind * 1.4) + 0.35;
                if (crownH > best) {
                  best = crownH;
                  bv = hash(wx, wy, 5) * 255;
                  bm = isAlpineSnowy ? 7 : (isPointy ? 4 : 3);
                }
              }
            }
            if (best > 0) {
              mat = bm;
              top = biome === 'alpine' ? Math.min(120.0, e + best) : e + best;
              va = bv;
            }
          }
        }
        H[i] = biome === 'alpine' ? Math.min(120.0, top) : top;
        matMap[i] = mat;
        rndMap[i] = va;
      }
    }

    // -----------------------------------------------------------------------
    // PHASE 4: Long directional sun shadows (Dusk Sim sweeping ceiling)
    // -----------------------------------------------------------------------
    const sl2d = Math.hypot(sunDir[0], sunDir[2]) || 1;
    const sunX = sunDir[0] / sl2d;
    const sunZ = sunDir[2] / sl2d;
    const sunTan = Math.max(0.24, Math.min(0.65, sunDir[1] / sl2d));

    const shadowCeil = new Float32Array(N * N);
    {
      const xm = Math.abs(sunX) > Math.abs(sunZ);
      const maj = xm ? sunX : sunZ;
      const min = xm ? sunZ : sunX;
      const st = maj > 0 ? 1 : -1;
      const sl = min / Math.abs(maj);
      const drop = sunTan / Math.abs(maj);
      let prev = new Float32Array(N).fill(-99);
      let cur = new Float32Array(N);
      const fl = Math.floor(sl), fr = sl - fl;
      for (let k = 0; k < Math.round(N * 1.25); k++) {
        const a = (st > 0 ? -k : k) & MASK;
        for (let b = 0; b < N; b++) {
          const i = xm ? b * N + a : a * N + b;
          const c = prev[(b + fl) & MASK] * (1 - fr) + prev[(b + fl + 1) & MASK] * fr - drop;
          const e = H[i] < 0 ? 0 : H[i];
          shadowCeil[i] = c;
          cur[b] = c > e ? c : e;
        }
        const tmp = prev; prev = cur; cur = tmp;
      }
    }

    // -----------------------------------------------------------------------
    // PHASE 5: Bake lighting, material, shore distance, bathymetry into RGBA8
    // -----------------------------------------------------------------------
    const attrib = new Uint8Array(N * N * 4);
    const el = Math.atan(sunTan), cy = Math.sin(el), ch = Math.cos(el);
    const Lx = sunX * ch, Lz = sunZ * ch, Ly = cy;
    for (let y = 0, i = 0; y < N; y++) {
      const row = y * N;
      const up = ((y - 1) & MASK) * N;
      const dn = ((y + 1) & MASK) * N;
      const up5 = ((y - 5) & MASK) * N;
      const dn5 = ((y + 5) & MASK) * N;
      for (let x = 0; x < N; x++, i++) {
        const e = H[i], mt = matMap[i];
        const sh = shadowCeil[i] - Math.max(e, 0);
        const lit = 1 - smooth(-0.1, 0.9, sh);
        let L;
        if (mt === 0) {
          L = lit;
        } else {
          const xl = (x - 1) & MASK, xr = (x + 1) & MASK;
          let nx = (Math.max(H[row + xl], 0) - Math.max(H[row + xr], 0)) * 0.5;
          let nz = (Math.max(H[up + x], 0) - Math.max(H[dn + x], 0)) * 0.5;
          const il = 1 / Math.sqrt(nx * nx + nz * nz + 1);
          nx *= il; nz *= il;
          const nd = Math.max(0, nx * Lx + nz * Lz + il * Ly);
          const fill = Math.max(0, 0.55 + 0.35 * il - 0.3 * (nx * Lx + nz * Lz));
          const av = (H[row + ((x - 5) & MASK)] + H[row + ((x + 5) & MASK)] + H[up5 + x] + H[dn5 + x]) * 0.25;
          const occ = clamp((e - av) * 0.036, -0.16, 0.14);
          const tr = mt === 5 || mt === 6 || mt === 2 ? ((e / 5.5) % 1) : 0.5;
          const ter = tr < 0.22 ? -0.08 : tr > 0.8 ? 0.05 : 0;
          L = 0.11 + 0.18 * fill + lit * (0.2 + 0.72 * Math.pow(nd, 0.85)) + occ + ter
            + (rndMap[i] / 255 - 0.5) * (mt === 3 || mt === 4 || (biome === 'alpine' && mt === 7) ? 0.18 : 0.1);
        }
        const o = i * 4;
        attrib[o] = Math.round(clamp(L, 0, 1) * 255);
        attrib[o + 1] = mt * 32 + 16;
        attrib[o + 2] = Math.round(clamp(128 + sdMap[i] * 4, 0, 255));
        attrib[o + 3] = Math.round(clamp(128 + (e < 0 ? e * 4 : 0), 0, 255));
      }
    }

    // -----------------------------------------------------------------------
    // PHASE 6: Conservative max-height R16UI pyramid + material-preserving mips
    // -----------------------------------------------------------------------
    function buildPyramid(src, size, enc, floor0) {
      const levels = [];
      const q = new Uint16Array(size * size);
      for (let i = 0; i < q.length; i++) q[i] = enc(src[i]);
      levels.push(q);
      let s = size >> 1;
      const M0 = size - 1;
      const l1 = new Uint16Array(s * s);
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          let b = floor0;
          for (let v = 0; v < 3; v++) {
            const rr = ((y * 2 + v) & M0) * size;
            for (let u = 0; u < 3; u++) {
              const t = q[rr + ((x * 2 + u) & M0)];
              if (t > b) b = t;
            }
          }
          l1[y * s + x] = b;
        }
      }
      levels.push(l1);
      let p = l1;
      while (s > 1) {
        const z = s >> 1;
        const o = new Uint16Array(z * z);
        for (let y = 0; y < z; y++) {
          for (let x = 0; x < z; x++) {
            const k = y * 2 * s + x * 2;
            o[y * z + x] = Math.max(p[k], p[k + 1], p[k + s], p[k + s + 1]);
          }
        }
        levels.push(o);
        p = o;
        s = z;
      }
      return levels;
    }

    function buildAttribMips(a0, size) {
      const levels = [a0];
      let p = a0, s = size;
      while (s > 1) {
        const z = s >> 1;
        const o = new Uint8Array(z * z * 4);
        for (let y = 0; y < z; y++) {
          for (let x = 0; x < z; x++) {
            const k = (y * 2 * s + x * 2) * 4;
            const k1 = k + 4, k2 = k + s * 4, k3 = k2 + 4;
            const idx = (y * z + x) * 4;
            const cs = [k, k1, k2, k3];
            const pick = cs[(x * 3 + y * 5 + s) & 3];
            let wet = 0;
            for (let t = 0; t < 4; t++) if (p[cs[t] + 1] < 32) wet++;
            let g = p[pick + 1];
            for (let t = 0; t < 4; t++) {
              let cnt = 0;
              for (let q = 0; q < 4; q++) if (p[cs[q] + 1] === p[cs[t] + 1]) cnt++;
              if (cnt > 1) { g = p[cs[t] + 1]; break; }
            }
            if (wet >= 2) g = 16;
            else if (g < 32) {
              for (let t = 0; t < 4; t++) if (p[cs[t] + 1] >= 32) { g = p[cs[t] + 1]; break; }
            }
            o[idx] = (p[k] + p[k1] + p[k2] + p[k3] + 2) >> 2;
            o[idx + 1] = g;
            o[idx + 2] = (p[k + 2] + p[k1 + 2] + p[k2 + 2] + p[k3 + 2] + 2) >> 2;
            o[idx + 3] = (p[k + 3] + p[k1 + 3] + p[k2 + 3] + p[k3 + 3] + 2) >> 2;
          }
        }
        levels.push(o);
        p = o;
        s = z;
      }
      return levels;
    }

    const heightLevels = buildPyramid(H, N, (v) => clamp(Math.round((v + 64) * 128), 0, 65535), 64 * 128);
    const attribLevels = buildAttribMips(attrib, N);

    // -----------------------------------------------------------------------
    // PHASE 7: 3D Volumetric Cumulus Cloud Deck (512x512 cauliflower spheres)
    // -----------------------------------------------------------------------
    const C = 512, CMASK = C - 1;
    const cloudTop = new Float32Array(C * C);
    {
      let s = ((seed * 48271 + 90211) >>> 0);
      const rnd = () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
      const ball = (cx, cy, r, base) => {
        const r2 = r * r;
        const y0 = Math.floor(cy - r), y1 = Math.ceil(cy + r);
        const x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
        for (let y = y0; y <= y1; y++) {
          const dy = y - cy;
          const row = (y & CMASK) * C;
          for (let x = x0; x <= x1; x++) {
            const dx = x - cx;
            const d = dx * dx + dy * dy;
            if (d >= r2) continue;
            const t = base + Math.sqrt(r2 - d);
            const idx = row + (x & CMASK);
            if (t > cloudTop[idx]) cloudTop[idx] = t;
          }
        }
      };
      const placed = [];
      const count = biome === 'desert' || biome === 'canyon' ? 42 : biome === 'storm' ? 96 : biome === 'cloud' ? 84 : 76;
      for (let k = 0; k < count; k++) {
        let x = 0, y = 0, R = 16, ok = false;
        for (let t = 0; t < 24 && !ok; t++) {
          x = rnd() * C;
          y = rnd() * C;
          R = 10 + Math.pow(rnd(), 1.55) * 28;
          ok = placed.every((q) => {
            let dx = Math.abs(q[0] - x), dy = Math.abs(q[1] - y);
            dx = Math.min(dx, C - dx); dy = Math.min(dy, C - dy);
            return Math.hypot(dx, dy) > (q[2] + R) * 0.9;
          });
        }
        if (!ok) continue;
        placed.push([x, y, R]);
        const st = 1 + rnd() * 0.65, an = rnd() * Math.PI, ca = Math.cos(an), sa = Math.sin(an);
        const nb = Math.floor(7 + R * 0.9);
        for (let q = 0; q < nb; q++) {
          const a = rnd() * 6.283, d = Math.pow(rnd(), 0.62) * R;
          const px = Math.cos(a) * d * st, py = Math.sin(a) * d;
          const f = 1 - d / R, r = 3 + f * R * 0.3 + rnd() * R * 0.14;
          const bx = x + px * ca - py * sa, by = y + px * sa + py * ca;
          ball(bx, by, r, f * R * 0.32 * (0.5 + rnd() * 0.5));
          for (let kb = 0; kb < 5; kb++) {
            const ba = rnd() * 6.283, wr = r * (0.28 + rnd() * 0.24), z = r * (0.45 + rnd() * 0.45);
            ball(bx + Math.cos(ba) * z, by + Math.sin(ba) * z, wr, f * R * 0.16 + r * 0.48);
          }
        }
      }
      for (let i = 0; i < cloudTop.length; i++) {
        const v = cloudTop[i] * 1.45;
        cloudTop[i] = v > 26 ? 26 + (v - 26) * 0.42 : v;
      }
      // On Cloud Planet (Nimbus), carve a clear cloud-free pocket (r = 65 grid units) around Air Port «АЭРОС»
      if (biome === 'cloud') {
        const portX = (N * 0.5 + 260 / SCALE) * 0.5;
        const portZ = (N * 0.5 + 520 / SCALE) * 0.5;
        for (let y = 0; y < C; y++) {
          let dz = Math.abs(y - portZ);
          dz = Math.min(dz, C - dz);
          for (let x = 0; x < C; x++) {
            let dx = Math.abs(x - portX);
            dx = Math.min(dx, C - dx);
            const dist = Math.hypot(dx, dz);
            if (dist < 65) {
              cloudTop[y * C + x] *= smooth(30, 65, dist);
            }
          }
        }
      }
    }
    const cloudLevels = buildPyramid(cloudTop, C, (v) => Math.min(65535, Math.round(v * 256)), 0);

    // Collect transferable ArrayBuffers (level 0 height copy for CPU collision!)
    const cpuH16 = new Uint16Array(heightLevels[0]);
    const transfer = [
      cpuH16.buffer,
      ...heightLevels.map((a) => a.buffer),
      ...attribLevels.map((a) => a.buffer),
      ...cloudLevels.map((a) => a.buffer),
    ];

    self.postMessage(
      {
        cpuH16,
        heightLevels,
        attribLevels,
        cloudLevels,
        sunAz: [sunX, sunZ],
        sunTan,
        spawnHint,
      },
      transfer
    );
  };
}

export function generatePlanetSurface(planet, sunDir) {
  return new Promise((resolve, reject) => {
    const src = `(${duskPlanetWorkerFn.toString()})()`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onerror = (err) => {
      w.terminate();
      reject(new Error(err.message || 'Planet worker error'));
    };
    w.onmessage = (e) => {
      w.terminate();
      resolve(e.data);
    };
    w.postMessage({
      seed: planet.seed,
      biome: planet.biome,
      sunDir,
    });
  });
}

// Exact bilinear height sampler (returns world meters; water level = 0)
export function sampleHeightmap(cpuH16, wx, wz) {
  if (!cpuH16) return 0;
  const N = PLANET_N;
  const MASK = N - 1;
  const gx = (((wx / PLANET_SCALE) % N) + N) % N;
  const gz = (((wz / PLANET_SCALE) % N) + N) % N;
  const xi = Math.floor(gx);
  const zi = Math.floor(gz);
  const fx = gx - xi;
  const fz = gz - zi;
  const x0 = xi & MASK, x1 = (xi + 1) & MASK;
  const z0 = (zi & MASK) * N, z1 = ((zi + 1) & MASK) * N;
  const a = cpuH16[z0 + x0], b = cpuH16[z0 + x1];
  const c = cpuH16[z1 + x0], d = cpuH16[z1 + x1];
  const raw = (a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz) * 0.0078125 - 64;
  return raw * PLANET_SCALE;
}
