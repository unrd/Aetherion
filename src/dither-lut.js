// ============================================================================
// AETHERION — High-Performance CPU-Precomputed Dithering LUT Engine
// Supports:
//  - bayer4   : Native 4-tone Bayer 4x4 (bit-for-bit original look)
//  - bayer8   : Native 8x8 Bayer matrix (finer ordered pattern)
//  - yliluoma : Joel Yliluoma Algorithm 1 (8x8 Bayer) via cached 32^3 RGB LUT
//  - knoll    : Thomas Knoll Pattern Dithering (4x4, 16 luma-sorted candidates
//               with error accumulation) via cached 24^3 RGB LUT
// Zero per-pixel palette loops in GLSL -> rock-solid 60 FPS in WebGL 2!
// ============================================================================

export const RENDER_MODES = [
  { id: 'bayer4', label: 'BAYER 4×4', sub: 'РОДНОЙ' },
  { id: 'bayer8', label: 'BAYER 8×8', sub: 'МЕЛКИЙ' },
  { id: 'yliluoma', label: 'YLILUOMA', sub: 'ПАЛИТРА 8×8' },
  { id: 'knoll', label: 'KNOLL', sub: 'ПАТТЕРН 4×4' },
];

export const PALETTE_LIST = [
  { id: 'aetherion32', label: 'AETHERION 32', sub: 'SCI-FI · 32 ЦВ.' },
  { id: 'dos24', label: 'DOS SPACE 24', sub: 'РЕТРО 90-Х · 24 ЦВ.' },
  { id: 'pico16', label: 'PICO 16', sub: 'ПИКСЕЛЬ · 16 ЦВ.' },
  { id: 'amber8', label: 'AMBER CRT 8', sub: 'ТЕРМИНАЛ · 8 ЦВ.' },
];

function hexToRgb01(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Carefully curated perceptual palettes with clean dark-space ramps and crisp highlights
const PALETTE_HEX = {
  // 32 balanced sci-fi colors: cosmic void, teal nebula, gold, ochre, terracotta, storm slate, ice, white highlights
  aetherion32: [
    '#050811', '#0c1324', '#162238', '#243652',
    '#395270', '#5b7694', '#8ba5bd', '#c8d9e6',
    '#0a2029', '#133d4a', '#216773', '#3fa0a8',
    '#74d6de', '#bceff2', '#172d22', '#285239',
    '#497d4d', '#7da865', '#1d1226', '#3d2247',
    '#6d3861', '#b05d78', '#2a110e', '#592018',
    '#94351c', '#c95c24', '#e88d32', '#f5c24c',
    '#fae38c', '#8c694a', '#c9a67d', '#f7f9fc',
  ],
  // 24 classic 1990s VGA/DOS space-opera colors
  dos24: [
    '#06060e', '#11162b', '#1c2b4f', '#2f4e82',
    '#487cb5', '#76b4de', '#b8e2f5', '#f4f8fc',
    '#0e2629', '#1e544d', '#3e8762', '#7ec278',
    '#24142b', '#522552', '#8f3d70', '#d47ca3',
    '#29100c', '#632116', '#a83c1c', '#db6e25',
    '#f0ab35', '#fae078', '#525766', '#9da4b3',
  ],
  // 16 vibrant PICO-8 inspired pixel-art colors
  pico16: [
    '#06070d', '#1d2b53', '#7e2553', '#008751',
    '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
    '#ff004d', '#ffa300', '#ffec27', '#00e436',
    '#29adff', '#83769c', '#ff77a8', '#ffccaa',
  ],
  // 8 warm monochrome amber CRT terminal tones
  amber8: [
    '#080401', '#1c0c02', '#3d1b04', '#6b3207',
    '#9e4e0b', '#d17615', '#f5ab35', '#ffeaa3',
  ],
};

export const PALETTES = {};
for (const [id, list] of Object.entries(PALETTE_HEX)) {
  const colors = list.map(hexToRgb01);
  const lumas = colors.map(([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b);
  PALETTES[id] = { id, colors, lumas, count: colors.length };
}

export function getPaletteUniformArray(paletteId) {
  const pal = PALETTES[paletteId] || PALETTES.aetherion32;
  const arr = new Float32Array(32 * 3);
  for (let i = 0; i < 32; i++) {
    const c = pal.colors[Math.min(i, pal.count - 1)];
    arr[i * 3] = c[0];
    arr[i * 3 + 1] = c[1];
    arr[i * 3 + 2] = c[2];
  }
  return arr;
}

// Perceptual redmean + luma-weighted distance squared (keeps space shadows clean & neutral!)
function colorDistSq(r1, g1, b1, r2, g2, b2) {
  const rMean = 0.5 * (r1 + r2);
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const dl = 0.299 * dr + 0.587 * dg + 0.114 * db;
  return (2.0 + rMean) * dr * dr + 4.0 * dg * dg + (3.0 - rMean) * db * db + 2.2 * dl * dl;
}

// ----------------------------------------------------------------------------
// 1. Yliluoma Algorithm 1 LUT (32x32x32 RGB cube -> 1024x32 RGBA8 texture)
//    Stores R = idx1, G = idx2, B = round(ratio * 255), A = 255
// ----------------------------------------------------------------------------
export function buildYliluomaLut(paletteId) {
  const pal = PALETTES[paletteId] || PALETTES.aetherion32;
  const { colors, lumas, count } = pal;
  const N = 32;
  const inv = 1 / (N - 1);
  const width = N * N; // 1024
  const height = N;    // 32
  const data = new Uint8Array(width * height * 4);

  // Precompute pairwise color distances for contrast penalty
  const pairDist = new Float32Array(count * count);
  for (let i = 0; i < count; i++) {
    const ci = colors[i];
    for (let j = i + 1; j < count; j++) {
      const cj = colors[j];
      const d = colorDistSq(ci[0], ci[1], ci[2], cj[0], cj[1], cj[2]);
      pairDist[i * count + j] = d;
      pairDist[j * count + i] = d;
    }
  }

  const candCount = Math.min(count, 10);
  const topIdx = new Int32Array(candCount);
  const topDist = new Float32Array(candCount);

  for (let bi = 0; bi < N; bi++) {
    const b = bi * inv;
    for (let gi = 0; gi < N; gi++) {
      const g = gi * inv;
      for (let ri = 0; ri < N; ri++) {
        const r = ri * inv;

        // Collect nearest candidates quickly
        for (let k = 0; k < candCount; k++) { topIdx[k] = 0; topDist[k] = 1e9; }
        for (let i = 0; i < count; i++) {
          const ci = colors[i];
          const d = colorDistSq(r, g, b, ci[0], ci[1], ci[2]);
          if (d < topDist[candCount - 1]) {
            let pos = candCount - 1;
            while (pos > 0 && d < topDist[pos - 1]) {
              topDist[pos] = topDist[pos - 1];
              topIdx[pos] = topIdx[pos - 1];
              pos--;
            }
            topDist[pos] = d;
            topIdx[pos] = i;
          }
        }

        let bestI1 = topIdx[0];
        let bestI2 = topIdx[0];
        let bestRatio = 0;
        let bestErr = topDist[0];

        // Evaluate optimal mix ratio for candidate pairs (Yliluoma Algo 1 with contrast penalty)
        for (let a = 0; a < candCount; a++) {
          const i1 = topIdx[a];
          const c1 = colors[i1];
          for (let bIdx = a + 1; bIdx < candCount; bIdx++) {
            const i2 = topIdx[bIdx];
            const c2 = colors[i2];
            const vx = c2[0] - c1[0];
            const vy = c2[1] - c1[1];
            const vz = c2[2] - c1[2];
            const vv = vx * vx + vy * vy + vz * vz;
            if (vv < 1e-6) continue;

            // Optimal projection onto segment c1 -> c2 quantized to 1/64 Bayer-8 steps
            let t = ((r - c1[0]) * vx + (g - c1[1]) * vy + (b - c1[2]) * vz) / vv;
            if (t <= 0) t = 0;
            else if (t >= 1) t = 1;
            const qStep = Math.round(t * 64);
            t = qStep / 64;

            const mr = c1[0] + vx * t;
            const mg = c1[1] + vy * t;
            const mb = c1[2] + vz * t;
            // Penalty discourages mixing two wildly distant colors across large surfaces
            const spreadWeight = t * (1 - t) * 0.22;
            const err = colorDistSq(r, g, b, mr, mg, mb) + pairDist[i1 * count + i2] * spreadWeight;
            if (err < bestErr) {
              bestErr = err;
              // Canonical luma ordering ensures smooth coherent Bayer transitions
              if (lumas[i1] <= lumas[i2]) {
                bestI1 = i1;
                bestI2 = i2;
                bestRatio = t;
              } else {
                bestI1 = i2;
                bestI2 = i1;
                bestRatio = 1 - t;
              }
            }
          }
        }

        const px = (gi * width + (bi * N + ri)) * 4;
        data[px] = bestI1;
        data[px + 1] = bestI2;
        data[px + 2] = Math.round(bestRatio * 255);
        data[px + 3] = 255;
      }
    }
  }

  return { data, width, height, size: N };
}

// ----------------------------------------------------------------------------
// 2. Thomas Knoll Pattern Dithering LUT (24x24x24 RGB cube -> 576x96 RGBA8)
//    Each cell stores 16 luma-sorted palette indices across 4 stacked RGBA8 texels:
//      x = bi * 24 + ri   (0..575)
//      y = gi * 4 + (slot >> 2)  (0..95)
//      channel (slot & 3) = candidate[slot] (0..31)
// ----------------------------------------------------------------------------
export function buildKnollLut(paletteId) {
  const pal = PALETTES[paletteId] || PALETTES.aetherion32;
  const { colors, lumas, count } = pal;
  const N = 24;
  const inv = 1 / (N - 1);
  const width = N * N;     // 576
  const height = N * 4;    // 96
  const data = new Uint8Array(width * height * 4);

  // Error multiplier tuned for balanced pattern stability across both 8 and 32 color palettes
  const errScale = count <= 10 ? 0.55 : count <= 18 ? 0.65 : 0.72;
  const cands = new Int32Array(16);

  for (let bi = 0; bi < N; bi++) {
    const b = bi * inv;
    for (let gi = 0; gi < N; gi++) {
      const g = gi * inv;
      for (let ri = 0; ri < N; ri++) {
        const r = ri * inv;

        // Accumulate 16 Thomas Knoll error-compensated palette candidates
        let er = 0, eg = 0, eb = 0;
        for (let k = 0; k < 16; k++) {
          let ar = r + er * errScale;
          let ag = g + eg * errScale;
          let ab = b + eb * errScale;
          ar = ar < 0 ? 0 : ar > 1 ? 1 : ar;
          ag = ag < 0 ? 0 : ag > 1 ? 1 : ag;
          ab = ab < 0 ? 0 : ab > 1 ? 1 : ab;

          let bestI = 0;
          let bestD = 1e9;
          for (let i = 0; i < count; i++) {
            const ci = colors[i];
            const d = colorDistSq(ar, ag, ab, ci[0], ci[1], ci[2]);
            if (d < bestD) { bestD = d; bestI = i; }
          }
          cands[k] = bestI;
          const chosen = colors[bestI];
          er += r - chosen[0];
          eg += g - chosen[1];
          eb += b - chosen[2];
        }

        // Insertion sort 16 candidates by perceptual luma (very fast for length 16!)
        for (let i = 1; i < 16; i++) {
          const idx = cands[i];
          const lVal = lumas[idx];
          let j = i - 1;
          while (j >= 0 && lumas[cands[j]] > lVal) {
            cands[j + 1] = cands[j];
            j--;
          }
          cands[j + 1] = idx;
        }

        const x = bi * N + ri;
        for (let row = 0; row < 4; row++) {
          const y = gi * 4 + row;
          const off = (y * width + x) * 4;
          const base = row * 4;
          data[off] = cands[base];
          data[off + 1] = cands[base + 1];
          data[off + 2] = cands[base + 2];
          data[off + 3] = cands[base + 3];
        }
      }
    }
  }

  return { data, width, height, size: N };
}
