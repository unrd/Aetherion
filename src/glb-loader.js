// ============================================================================
// AETHERION — Zero-Dependency Native WebGL 2 glTF 2.0 (.glb) Loader
// Supports hierarchical node transforms, PBR baseColor + emissive textures,
// transparent glass (BLEND), double-sided materials, handedness alignment,
// and real streaming progress reporting for the intro loading screen.
// ============================================================================

const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function mat4Identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mat4Mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function nodeLocalMat4(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) {
    return node.matrix.slice();
  }
  const t = node.translation || [0, 0, 0];
  const r = node.rotation || [0, 0, 0, 1];
  const s = node.scale || [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

function xformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

// Compute inverse-transpose of upper 3x3 for accurate normal transform under non-uniform scale
function normalMat3FromMat4(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-10) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  det = 1.0 / det;
  // Transpose of inverse = cofactor matrix / det
  return [
    b01 * det,
    b11 * det,
    b21 * det,
    (-a22 * a01 + a02 * a21) * det,
    (a22 * a00 - a02 * a20) * det,
    (-a21 * a00 + a01 * a20) * det,
    (a12 * a01 - a02 * a11) * det,
    (-a12 * a00 + a02 * a10) * det,
    (a11 * a00 - a01 * a10) * det,
  ];
}

function xformNormal(nm, x, y, z) {
  const nx = nm[0] * x + nm[3] * y + nm[6] * z;
  const ny = nm[1] * x + nm[4] * y + nm[7] * z;
  const nz = nm[2] * x + nm[5] * y + nm[8] * z;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

function readAccessor(gltf, binBytes, accessorIdx) {
  const acc = gltf.accessors[accessorIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const compCount = TYPE_COMPS[acc.type] || 1;
  const compBytes = COMP_BYTES[acc.componentType] || 4;
  const stride = bv.byteStride || (compCount * compBytes);
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const dv = new DataView(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength);
  const count = acc.count;
  const total = count * compCount;

  if (acc.componentType === 5126) {
    const out = new Float32Array(total);
    for (let i = 0; i < count; i++) {
      const row = baseOff + i * stride;
      for (let c = 0; c < compCount; c++) {
        out[i * compCount + c] = dv.getFloat32(row + c * 4, true);
      }
    }
    return out;
  }
  if (acc.componentType === 5123) {
    const out = new Uint16Array(total);
    for (let i = 0; i < count; i++) {
      const row = baseOff + i * stride;
      for (let c = 0; c < compCount; c++) {
        out[i * compCount + c] = dv.getUint16(row + c * 2, true);
      }
    }
    return out;
  }
  if (acc.componentType === 5125) {
    const out = new Uint32Array(total);
    for (let i = 0; i < count; i++) {
      const row = baseOff + i * stride;
      for (let c = 0; c < compCount; c++) {
        out[i * compCount + c] = dv.getUint32(row + c * 4, true);
      }
    }
    return out;
  }
  if (acc.componentType === 5121) {
    const out = new Uint8Array(total);
    for (let i = 0; i < count; i++) {
      const row = baseOff + i * stride;
      for (let c = 0; c < compCount; c++) {
        out[i * compCount + c] = dv.getUint8(row + c);
      }
    }
    return out;
  }
  const out = new Float32Array(total);
  for (let i = 0; i < count; i++) {
    const row = baseOff + i * stride;
    for (let c = 0; c < compCount; c++) {
      out[i * compCount + c] = acc.componentType === 5122
        ? dv.getInt16(row + c * 2, true)
        : dv.getInt8(row + c);
    }
  }
  return out;
}

async function decodeImageToTexture(gl, bytes, mimeType) {
  const blob = new Blob([bytes], { type: mimeType || 'image/png' });
  let source = null;
  let shouldClose = false;
  if (typeof createImageBitmap === 'function') {
    try {
      source = await createImageBitmap(blob);
      shouldClose = true;
    } catch (_) {
      source = null;
    }
  }
  if (!source) {
    source = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = (err) => { URL.revokeObjectURL(url); reject(err); };
      img.src = url;
    });
  }

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  if (shouldClose && typeof source.close === 'function') source.close();
  return tex;
}

export async function loadGlbModel(gl, url, opts = {}) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`GLB fetch failed (${url}): HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) {
    throw new Error(`Invalid GLB magic in ${url}`);
  }

  const jsonLen = dv.getUint32(12, true);
  const jsonText = new TextDecoder('utf-8').decode(new Uint8Array(buf, 20, jsonLen));
  const gltf = JSON.parse(jsonText);

  const binChunkStart = 20 + jsonLen;
  let binBytes = new Uint8Array(0);
  if (binChunkStart + 8 <= buf.byteLength) {
    const binLen = dv.getUint32(binChunkStart, true);
    binBytes = new Uint8Array(buf, binChunkStart + 8, binLen);
  }

  // Decode all embedded textures in parallel
  const imageTextures = await Promise.all((gltf.images || []).map(async (im) => {
    if (im.bufferView === undefined) return null;
    const bv = gltf.bufferViews[im.bufferView];
    const slice = binBytes.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    try {
      return await decodeImageToTexture(gl, slice, im.mimeType);
    } catch (err) {
      console.warn(`[GLB] Texture decode failed in ${url}:`, err);
      return null;
    }
  }));

  const getTex = (texInfo) => {
    if (!texInfo || texInfo.index === undefined) return null;
    const texDef = gltf.textures?.[texInfo.index];
    if (!texDef || texDef.source === undefined) return null;
    return imageTextures[texDef.source] || null;
  };

  // Parse materials (supports BOTH pbrMetallicRoughness AND KHR_materials_pbrSpecularGlossiness + KHR_materials_emissive_strength!)
  const materials = (gltf.materials || []).map((m) => {
    const pbr = m.pbrMetallicRoughness || {};
    const sg = m.extensions?.KHR_materials_pbrSpecularGlossiness || null;
    const rawBc = Array.isArray(pbr.baseColorFactor)
      ? pbr.baseColorFactor
      : (Array.isArray(sg?.diffuseFactor) ? sg.diffuseFactor : [1, 1, 1, 1]);
    const baseTex = getTex(pbr.baseColorTexture) || getTex(sg?.diffuseTexture);
    const em = Array.isArray(m.emissiveFactor) ? m.emissiveFactor : [0, 0, 0];
    const emStr = Number(m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1.0);
    return {
      name: m.name || 'mat',
      baseColor: [rawBc[0] ?? 1, rawBc[1] ?? 1, rawBc[2] ?? 1, rawBc[3] ?? 1],
      baseTex,
      emissiveFactor: [em[0] ?? 0, em[1] ?? 0, em[2] ?? 0],
      emissiveTex: getTex(m.emissiveTexture),
      emissiveStrength: Math.min(4.2, Math.max(0.5, Number.isFinite(emStr) ? emStr : 1.0)),
      metallic: pbr.metallicFactor ?? 0.25,
      roughness: pbr.roughnessFactor ?? 0.65,
      alphaMode: m.alphaMode || 'OPAQUE',
      alphaCutoff: m.alphaCutoff ?? 0.5,
      doubleSided: !!m.doubleSided,
    };
  });
  const defaultMat = {
    name: 'default',
    baseColor: [0.85, 0.88, 0.92, 1],
    baseTex: null,
    emissiveFactor: [0, 0, 0],
    emissiveTex: null,
    emissiveStrength: 1.0,
    metallic: 0.2,
    roughness: 0.6,
    alphaMode: 'OPAQUE',
    alphaCutoff: 0.5,
    doubleSided: false,
  };

  // First pass: walk scene graph and collect raw transformed primitives + compute total BBox
  const rawPrims = [];
  const bbMin = [Infinity, Infinity, Infinity];
  const bbMax = [-Infinity, -Infinity, -Infinity];
  const sceneIdx = gltf.scene ?? 0;
  const rootNodes = gltf.scenes?.[sceneIdx]?.nodes || [];

  const walk = (nodeIdx, parentM) => {
    const node = gltf.nodes[nodeIdx];
    if (!node) return;
    const worldM = mat4Mul(parentM, nodeLocalMat4(node));
    if (node.mesh !== undefined) {
      const mesh = gltf.meshes[node.mesh];
      const nm = normalMat3FromMat4(worldM);
      for (const prim of (mesh.primitives || [])) {
        if (prim.mode !== undefined && prim.mode !== 4) continue; // Only rasterize TRIANGLES (ignore raw gl.POINTS clouds!)
        if (prim.attributes?.POSITION === undefined) continue;
        const posRaw = readAccessor(gltf, binBytes, prim.attributes.POSITION);
        const normRaw = prim.attributes.NORMAL !== undefined ? readAccessor(gltf, binBytes, prim.attributes.NORMAL) : null;
        const uvRaw = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(gltf, binBytes, prim.attributes.TEXCOORD_0) : null;
        const idxRaw = prim.indices !== undefined ? readAccessor(gltf, binBytes, prim.indices) : null;

        const vCount = posRaw.length / 3;
        const pos = new Float32Array(vCount * 3);
        const norm = new Float32Array(vCount * 3);
        const uv = new Float32Array(vCount * 2);

        for (let i = 0; i < vCount; i++) {
          const p = xformPoint(worldM, posRaw[i * 3], posRaw[i * 3 + 1], posRaw[i * 3 + 2]);
          pos[i * 3] = p[0];
          pos[i * 3 + 1] = p[1];
          pos[i * 3 + 2] = p[2];
          if (p[0] < bbMin[0]) bbMin[0] = p[0];
          if (p[1] < bbMin[1]) bbMin[1] = p[1];
          if (p[2] < bbMin[2]) bbMin[2] = p[2];
          if (p[0] > bbMax[0]) bbMax[0] = p[0];
          if (p[1] > bbMax[1]) bbMax[1] = p[1];
          if (p[2] > bbMax[2]) bbMax[2] = p[2];

          if (normRaw) {
            const n = xformNormal(nm, normRaw[i * 3], normRaw[i * 3 + 1], normRaw[i * 3 + 2]);
            norm[i * 3] = n[0];
            norm[i * 3 + 1] = n[1];
            norm[i * 3 + 2] = n[2];
          } else {
            norm[i * 3 + 1] = 1;
          }
          if (uvRaw) {
            uv[i * 2] = uvRaw[i * 2];
            uv[i * 2 + 1] = uvRaw[i * 2 + 1];
          }
        }

        let indices;
        if (idxRaw) {
          indices = vCount > 65535
            ? new Uint32Array(idxRaw)
            : new Uint16Array(idxRaw);
        } else {
          indices = vCount > 65535
            ? Uint32Array.from({ length: vCount }, (_, k) => k)
            : Uint16Array.from({ length: vCount }, (_, k) => k);
        }

        // Compute flat/smooth normals if absent
        if (!normRaw) {
          norm.fill(0);
          for (let t = 0; t + 2 < indices.length; t += 3) {
            const ia = indices[t] * 3, ib = indices[t + 1] * 3, ic = indices[t + 2] * 3;
            const abx = pos[ib] - pos[ia], aby = pos[ib + 1] - pos[ia + 1], abz = pos[ib + 2] - pos[ia + 2];
            const acx = pos[ic] - pos[ia], acy = pos[ic + 1] - pos[ia + 1], acz = pos[ic + 2] - pos[ia + 2];
            const nx = aby * acz - abz * acy;
            const ny = abz * acx - abx * acz;
            const nz = abx * acy - aby * acx;
            for (const k of [ia, ib, ic]) {
              norm[k] += nx; norm[k + 1] += ny; norm[k + 2] += nz;
            }
          }
          for (let i = 0; i < vCount; i++) {
            const l = Math.hypot(norm[i * 3], norm[i * 3 + 1], norm[i * 3 + 2]) || 1;
            norm[i * 3] /= l; norm[i * 3 + 1] /= l; norm[i * 3 + 2] /= l;
          }
        }

        const mat = prim.material !== undefined ? (materials[prim.material] || defaultMat) : defaultMat;
        rawPrims.push({ name: node.name || mesh.name || 'part', pos, norm, uv, indices, vCount, mat });
      }
    }
    for (const ch of (node.children || [])) walk(ch, worldM);
  };

  for (const rIdx of rootNodes) walk(rIdx, mat4Identity());

  // Apply normalization (offset / recenter / flipX / rotateY / scale)
  const ox = opts.recenter ? (bbMin[0] + bbMax[0]) * 0.5 : (opts.offset?.[0] || 0);
  const oy = opts.recenter ? (bbMin[1] + bbMax[1]) * 0.5 : (opts.offset?.[1] || 0);
  const oz = opts.recenter ? (bbMin[2] + bbMax[2]) * 0.5 : (opts.offset?.[2] || 0);
  const sc = opts.scale ?? 1.0;
  const flipX = !!opts.flipX;
  const rotY = opts.rotateY || 0;
  const cy = Math.cos(rotY), sy = Math.sin(rotY);

  const opaque = [];
  const blend = [];
  let totalTris = 0;

  for (const rp of rawPrims) {
    // Interleaved 8 floats/vert: [px, py, pz, nx, ny, nz, u, v]
    const interleaved = new Float32Array(rp.vCount * 8);
    const pMin = [Infinity, Infinity, Infinity];
    const pMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < rp.vCount; i++) {
      let px = (rp.pos[i * 3] - ox) * sc;
      const py = (rp.pos[i * 3 + 1] - oy) * sc;
      let pz = (rp.pos[i * 3 + 2] - oz) * sc;
      let nx = rp.norm[i * 3];
      const ny = rp.norm[i * 3 + 1];
      let nz = rp.norm[i * 3 + 2];

      if (flipX) { px = -px; nx = -nx; }
      if (rotY !== 0) {
        const rpx = px * cy + pz * sy;
        const rpz = -px * sy + pz * cy;
        const rnx = nx * cy + nz * sy;
        const rnz = -nx * sy + nz * cy;
        px = rpx; pz = rpz; nx = rnx; nz = rnz;
      }

      if (px < pMin[0]) pMin[0] = px;
      if (py < pMin[1]) pMin[1] = py;
      if (pz < pMin[2]) pMin[2] = pz;
      if (px > pMax[0]) pMax[0] = px;
      if (py > pMax[1]) pMax[1] = py;
      if (pz > pMax[2]) pMax[2] = pz;

      const o = i * 8;
      interleaved[o] = px;
      interleaved[o + 1] = py;
      interleaved[o + 2] = pz;
      interleaved[o + 3] = nx;
      interleaved[o + 4] = ny;
      interleaved[o + 5] = nz;
      interleaved[o + 6] = rp.uv[i * 2];
      interleaved[o + 7] = rp.uv[i * 2 + 1];
    }

    if (flipX) {
      for (let t = 0; t + 2 < rp.indices.length; t += 3) {
        const tmp = rp.indices[t + 1];
        rp.indices[t + 1] = rp.indices[t + 2];
        rp.indices[t + 2] = tmp;
      }
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.STATIC_DRAW);

    const stride = 8 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);

    const ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, rp.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    const entry = {
      name: rp.name,
      vao,
      vbo,
      ebo,
      indexCount: rp.indices.length,
      indexType: rp.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      mat: rp.mat,
      bboxMin: pMin,
      bboxMax: pMax,
      basePivot: [(pMin[0] + pMax[0]) * 0.5, pMin[1] + 0.008, (pMin[2] + pMax[2]) * 0.5],
    };
    totalTris += Math.floor(rp.indices.length / 3);
    if (rp.mat.alphaMode === 'BLEND') blend.push(entry);
    else opaque.push(entry);
  }

  // Build lightweight unit-normalized preview mesh (up to ~2400 triangles) for live 3D Map Card turntable!
  const previewMaxTris = 2400;
  const previewStep = Math.max(1, Math.floor(totalTris / previewMaxTris));
  const cxAll = (bbMin[0] + bbMax[0]) * 0.5;
  const cyAll = (bbMin[1] + bbMax[1]) * 0.5;
  const czAll = (bbMin[2] + bbMax[2]) * 0.5;
  const maxExt = Math.max(1e-4, Math.hypot(bbMax[0] - bbMin[0], bbMax[1] - bbMin[1], bbMax[2] - bbMin[2]) * 0.5);
  const invExt = 1.0 / maxExt;
  const pvList = [];
  for (const rp of rawPrims) {
    if (rp.mat.alphaMode === 'BLEND') continue;
    const nTris = Math.floor(rp.indices.length / 3);
    for (let t = 0; t < nTris; t += previewStep) {
      const ia = rp.indices[t * 3], ib = rp.indices[t * 3 + 1], ic = rp.indices[t * 3 + 2];
      for (const idx of [ia, ib, ic]) {
        pvList.push(
          (rp.pos[idx * 3] - cxAll) * invExt,
          (rp.pos[idx * 3 + 1] - cyAll) * invExt,
          (rp.pos[idx * 3 + 2] - czAll) * invExt,
          rp.norm[idx * 3],
          rp.norm[idx * 3 + 1],
          rp.norm[idx * 3 + 2],
        );
      }
      if (pvList.length >= previewMaxTris * 18) break;
    }
    if (pvList.length >= previewMaxTris * 18) break;
  }

  return {
    opaque,
    blend,
    textures: imageTextures.filter(Boolean),
    triCount: totalTris,
    previewVerts: new Float32Array(pvList),
  };
}

export async function loadAllGlbAssets(gl, onProgress = null) {
  const baseUrl = new URL('../assets/glb/', import.meta.url);
  const manifest = [
    {
      key: 'fighterValkyrie',
      file: 'space_fighter.glb',
      label: 'ПЕРЕХВАТЧИК «ВАЛЬКИРИЯ»',
      opts: { offset: [0, 1.4, 3.0], scale: 0.37 },
    },
    {
      key: 'gangutHub',
      file: 'gangut_space_hub.glb',
      label: 'КОСМОХАБ «ГАНГУТ»',
      opts: { recenter: true, scale: 0.44 },
    },
    {
      key: 'cockpitWasp',
      file: 'spacefighter_cockpit_wasp_interdictor.glb',
      label: 'КАБИНА ПИЛОТА WASP',
      opts: { offset: [0, 2.61, -1.29], flipX: true, scale: 1.0 },
    },
    {
      key: 'radiationTunnel',
      file: 'radiation_of_space.glb',
      label: 'КВАНТОВЫЙ ТУННЕЛЬ КРУИЗА',
      opts: { offset: [0, 0, 0], scale: 1.0 },
    },
  ];

  const out = {};
  let done = 0;
  if (onProgress) onProgress(0.08, 'ИНИЦИАЛИЗАЦИЯ WEBGL 2');

  await Promise.all(manifest.map(async (item) => {
    try {
      const model = await loadGlbModel(gl, new URL(item.file, baseUrl), item.opts);
      out[item.key] = model;
    } catch (err) {
      console.warn(`[Aetherion] Failed to load GLB "${item.file}":`, err);
      out[item.key] = null;
    } finally {
      done += 1;
      if (onProgress) {
        onProgress(0.15 + (done / manifest.length) * 0.85, item.label);
      }
    }
  }));

  return out;
}

// On-demand / sector-scoped manifest for heavy 3D GLB stations, Venator & Theia Black Hole!
export const LAZY_GLB_SPECS = {
  hangar: { file: 'sci_fi_hangar.glb', opts: { offset: [0, 0, 0], scale: 1.0 } },
  stationNimbus: { file: 'station_nimbus.glb', opts: { recenter: true, scale: 4.2 } },
  stationIsf: { file: 'station_isf.glb', opts: { recenter: true, scale: 18.5 } },
  stationKryon: { file: 'station_kryon.glb', opts: { recenter: true, scale: 38.0 } },
  stationOuter: { file: 'station_outer.glb', opts: { recenter: true, scale: 26.0 } },
  venatorDestroyer: { file: 'venator_destroyer.glb', opts: { recenter: true, scale: 95.0 } },
  theiaBlackHole: { file: 'theia_black_hole.glb', opts: { recenter: true, scale: 1950.0 } },
};

export async function loadLazyGlb(gl, key) {
  const spec = LAZY_GLB_SPECS[key];
  if (!spec) return null;
  const baseUrl = new URL('../assets/glb/', import.meta.url);
  return loadGlbModel(gl, new URL(spec.file, baseUrl), spec.opts);
}

export async function loadHangarGlb(gl) {
  return loadLazyGlb(gl, 'hangar');
}
