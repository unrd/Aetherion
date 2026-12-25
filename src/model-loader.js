// ============================================================================
// AETHERION — Zero-Dependency Async HI-RES 3D Model Loader
// Fetches assets/models/manifest.json + *.json, decodes base64 Float32/u16/u32
// buffers, and returns ready mesh descriptors for renderer.upgradeMeshes().
// ============================================================================

function decodeBase64Bytes(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeMeshDescriptor(desc) {
  if (!desc || !desc.vB64 || !desc.iB64) return null;
  const vBytes = decodeBase64Bytes(desc.vB64);
  const iBytes = decodeBase64Bytes(desc.iB64);
  const vertices = new Float32Array(vBytes.buffer, vBytes.byteOffset, vBytes.byteLength / 4);
  const indices = desc.iType === 'u32'
    ? new Uint32Array(iBytes.buffer, iBytes.byteOffset, iBytes.byteLength / 4)
    : new Uint16Array(iBytes.buffer, iBytes.byteOffset, iBytes.byteLength / 2);
  return {
    vertices,
    indices,
    iType: desc.iType || 'u16',
    triCount: desc.triCount || Math.floor(indices.length / 3),
    vertCount: desc.vertCount || Math.floor(vertices.length / 11),
    center: desc.center || [0, 0, 0],
  };
}

export async function loadHiResModels() {
  const baseUrl = new URL('../assets/models/', import.meta.url);
  const manifestRes = await fetch(new URL('manifest.json', baseUrl), { cache: 'no-cache' });
  if (!manifestRes.ok) {
    throw new Error(`Model manifest fetch failed: HTTP ${manifestRes.status}`);
  }
  const manifest = await manifestRes.json();
  const entries = Object.entries(manifest.models || {});
  const loaded = {};

  await Promise.all(entries.map(async ([id, info]) => {
    const res = await fetch(new URL(info.file, baseUrl), { cache: 'no-cache' });
    if (!res.ok) {
      throw new Error(`Model "${id}" fetch failed: HTTP ${res.status}`);
    }
    const raw = await res.json();
    if (raw.parts && raw.combined) {
      loaded[id] = {
        combined: decodeMeshDescriptor(raw.combined),
        parts: raw.parts.map((p) => ({
          partIdx: p.partIdx,
          ...decodeMeshDescriptor(p),
        })),
      };
    } else if (raw.single) {
      loaded[id] = {
        single: decodeMeshDescriptor(raw.single),
      };
    }
  }));

  return loaded;
}
