// ============================================================================
// AETHERION v3 — WebGL 2 Pixel-Art Renderer
// Renders:
//  - Seamless 3D pixel cosmos + Dusk-Sim R16UI planetary height & cloud pyramids
//  - Sculpted non-blocky Orbital Citadel, Heavy Bulk Freighters, Patrol Corvettes,
//    Scout Skiffs, Syndicate Boss Cruiser, Jammer Towers & 3D Dusk-Sim Missiles
//  - Real 3D Volumetric Ion Plumes (no flat center square!) + Ion Contrails
//  - Dusk-Sim Instanced Pixel Particles (missile smoke trails, fireballs, rings, sparks)
// ============================================================================

import { BIOME_RAMPS, getVenatorBasis, QUALITY_PRESETS } from './data.js';
import {
  buildKnollLut, buildYliluomaLut, getPaletteUniformArray,
} from './dither-lut.js';
import { loadAllGlbAssets, loadLazyGlb } from './glb-loader.js';
import {
  clamp, dot, flattenMat3, len, lookBasis, ma, mix, mod, rng, rotateMat3, sub, unit, X_AXIS, Y_AXIS, yawPitchRoll,
} from './math.js';
import {
  buildAeroBuoy, buildAirPort, buildAsteroid, buildBlackBox,
  buildBossBastionParts, buildBossLeviathanParts, buildBossOmegaParts,
  buildHangarBarrierQuad, buildHeavyFreighter, buildIonPlume, buildLaserBolt3D,
  buildLootCanister, buildMissile, buildPatrolCorvette, buildPirateDroneParts,
  buildPirateGunshipParts, buildPirateInterceptorParts, buildPlayerShipParts,
  buildScoutSkiff, buildSpaceStation,
} from './meshes.js';
import { loadHiResModels } from './model-loader.js';
import {
  CLOUD_N, PLANET_N, PLANET_SCALE, PLANET_WORLD_SIZE,
} from './planet-worker.js';
import {
  BARRIER_FS, BARRIER_VS, BEACON_FS, BEACON_VS, COMMON_GLSL, DISPLAY_FS, FX_FS, FX_VS, GLB_FS, GLB_VS,
  MESH_FS, MESH_VS, PART_FS, PART_VS, PLANET_FS, PLUME_FS, PLUME_VS, POST_FS,
  QUAD_VS, RADIATION_FS, RADIATION_VS, SHOT3D_FS, SHOT3D_VS, SPACE_CLOUD_FS,
  SPACE_CLOUD_VS, SPACE_FS,
} from './shaders.js';
import { PLAYER_SHIPS, VALID_QUALITIES } from './state.js';

const Q_SCALES = [1.0, 0.85, 0.71, 0.56];
const LANDMARK_INDEX = {
  nebula_spire: 0,
  ion_arc: 1,
  glacial_halo: 2,
  ember_rift: 3,
  void_lensing: 4,
};

export class AetherionRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('Aetherion требует WebGL 2. Включите аппаратное ускорение в браузере.');
    }
    this.gl = gl;

    this.W = 600;
    this.H = 340;
    this.displayW = 1280;
    this.displayH = 720;
    this.Q = 0;
    this.qualityMode = 'auto';
    this.renderMode = 'bayer4';
    this.paletteId = 'aetherion32';
    this.ditherModeInt = 0; // 0=bayer4, 1=bayer8, 2=smooth (post LUT)
    this.postModeInt = 0;   // 0=RGB555, 1=yliluoma, 2=knoll
    this.lutCache = new Map();
    this.activeLutTex = null;
    this.activePaletteArr = getPaletteUniformArray('aetherion32');
    this.meanMs = 16.7;
    this.slowMs = 0;
    this.fastMs = 0;
    this.fps = 60;

    this.fb = null;
    this.sceneTex = null;
    this.depthTex = null;
    this.postFb = null;
    this.postTex = null;
    this.noiseTex = null;
    this.glb = {};
    this.lazyPromises = {};
    this.hangarPromise = null;
    this.loadProgress = 0.05;
    this.loadLabel = 'ИНИЦИАЛИЗАЦИЯ WEBGL 2';
    this.assetLoadError = null;
    this.allAssetsReady = false;
    this.onAssetProgress = null;

    this.planetH = null;
    this.planetC = null;
    this.planetA = null;

    this.fxVerts = [];
    this.fxMaxFloats = 56000;
    this.maxParticles = 1400;
    this.partBuf = new Float32Array(this.maxParticles * 8);
    this.maxBeacons = 512;
    this.beaconBuf = new Float32Array(this.maxBeacons * 8);

    this._initPrograms();
    this._initNoise();
    this._initMeshes();
    this._initSpaceClouds();
    this._initParticles();
    this._initBeacons();
    this._initFxBuffer();
    this.resize(window.innerWidth, window.innerHeight);
  }

  _compile(vs, fs) {
    const gl = this.gl;
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, COMMON_GLSL + src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(`Shader compile error: ${gl.getShaderInfoLog(sh)}`);
      }
      gl.attachShader(p, sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(p)}`);
    }
    const u = {};
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(p, i);
      const base = info.name.replace(/\[0\]$/, '');
      u[base] = gl.getUniformLocation(p, info.name);
      u[info.name] = u[base];
    }
    return { p, u };
  }

  _initPrograms() {
    const gl = this.gl;
    this.progSpace = this._compile(QUAD_VS, SPACE_FS);
    this.progPlanet = this._compile(QUAD_VS, PLANET_FS);
    this.progMesh = this._compile(MESH_VS, MESH_FS);
    this.progGlb = this._compile(GLB_VS, GLB_FS);
    this.progSpaceCloud = this._compile(SPACE_CLOUD_VS, SPACE_CLOUD_FS);
    this.progPlume = this._compile(PLUME_VS, PLUME_FS);
    this.progPart = this._compile(PART_VS, PART_FS);
    this.progFx = this._compile(FX_VS, FX_FS);
    this.progPost = this._compile(QUAD_VS, POST_FS);
    this.progDisplay = this._compile(QUAD_VS, DISPLAY_FS);
    this.progRadiation = this._compile(RADIATION_VS, RADIATION_FS);
    this.progBarrier = this._compile(BARRIER_VS, BARRIER_FS);
    this.progShot3d = this._compile(SHOT3D_VS, SHOT3D_FS);
    this.progBeacon = this._compile(BEACON_VS, BEACON_FS);

    this.uPlanets = [0, 1, 2, 3].map((i) => ({
      sphere: gl.getUniformLocation(this.progSpace.p, `uPlanetSphere[${i}]`),
      ring: gl.getUniformLocation(this.progSpace.p, `uPlanetRing[${i}]`),
      ringCol: gl.getUniformLocation(this.progSpace.p, `uPlanetRingCol[${i}]`),
      atmo: gl.getUniformLocation(this.progSpace.p, `uPlanetAtmo[${i}]`),
      c0: gl.getUniformLocation(this.progSpace.p, `uPlanetC0[${i}]`),
      c1: gl.getUniformLocation(this.progSpace.p, `uPlanetC1[${i}]`),
      c2: gl.getUniformLocation(this.progSpace.p, `uPlanetC2[${i}]`),
      c3: gl.getUniformLocation(this.progSpace.p, `uPlanetC3[${i}]`),
      seed: gl.getUniformLocation(this.progSpace.p, `uPlanetSeed[${i}]`),
    }));
    this.uSkyPlanets = [0, 1, 2].map((i) => ({
      dir: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetDir[${i}]`),
      rad: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetRad[${i}]`),
      atmo: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetAtmo[${i}]`),
      c0: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetC0[${i}]`),
      c1: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetC1[${i}]`),
      c2: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetC2[${i}]`),
      c3: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetC3[${i}]`),
      ring: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetRing[${i}]`),
      ringCol: gl.getUniformLocation(this.progPlanet.p, `uSkyPlanetRingCol[${i}]`),
    }));
    this.uBlasts = [0, 1, 2, 3].map((i) => ({
      posRad: gl.getUniformLocation(this.progPlanet.p, `uBlasts[${i}]`),
      meta: gl.getUniformLocation(this.progPlanet.p, `uBlastMeta[${i}]`),
    }));
    this.uThruster = [0, 1].map((i) => gl.getUniformLocation(this.progPost.p, `uThruster[${i}]`));
  }

  _initNoise() {
    const gl = this.gl;
    const r = rng(7331);
    const buf = new Uint8Array(256 * 256);
    for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(r() * 256);
    this.noiseTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, buf);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  }

  _uploadMesh(meshInput) {
    const gl = this.gl;
    const isIndexed = Boolean(meshInput && meshInput.vertices);
    const floatData = isIndexed ? meshInput.vertices : meshInput;
    const indices = isIndexed ? meshInput.indices : null;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, floatData, gl.STATIC_DRAW);

    const stride = 11 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 40);

    const instVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 4 * 6 * 16, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, 24, 0);
    gl.vertexAttribDivisor(5, 1);
    gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 2, gl.FLOAT, false, 24, 16);
    gl.vertexAttribDivisor(6, 1);

    let ebo = null;
    let indexCount = 0;
    let indexType = gl.UNSIGNED_SHORT;
    if (indices && indices.length > 0) {
      ebo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      indexCount = indices.length;
      indexType = (indices instanceof Uint32Array || meshInput.iType === 'u32')
        ? gl.UNSIGNED_INT
        : gl.UNSIGNED_SHORT;
    }

    gl.bindVertexArray(null);
    return {
      vao, vbo, instVbo, ebo,
      count: floatData.length / 11,
      indexCount,
      indexType,
    };
  }

  _disposeMesh(mesh, seen = null) {
    if (!mesh || (seen && seen.has(mesh))) return;
    if (seen) seen.add(mesh);
    const gl = this.gl;
    if (mesh.vao) gl.deleteVertexArray(mesh.vao);
    if (mesh.vbo) gl.deleteBuffer(mesh.vbo);
    if (mesh.instVbo) gl.deleteBuffer(mesh.instVbo);
    if (mesh.ebo) gl.deleteBuffer(mesh.ebo);
  }

  _disposeParts(parts, seen = null) {
    if (!Array.isArray(parts)) return;
    for (const p of parts) {
      if (p && p.mesh) this._disposeMesh(p.mesh, seen);
    }
  }

  _initMeshes() {
    const shipBuilt = buildPlayerShipParts();
    const droneBuilt = buildPirateDroneParts();
    const interceptorBuilt = buildPirateInterceptorParts();
    const gunshipBuilt = buildPirateGunshipParts();
    const bastionBuilt = buildBossBastionParts();
    const omegaBuilt = buildBossOmegaParts();
    const leviathanBuilt = buildBossLeviathanParts();

    const uploadPartBuilt = (built) => ({
      combined: this._uploadMesh(built.combined),
      parts: built.parts.map((p) => ({ mesh: this._uploadMesh(p.data), center: p.center })),
    });

    const bastionEntry = uploadPartBuilt(bastionBuilt);
    const omegaEntry = uploadPartBuilt(omegaBuilt);
    const leviathanEntry = uploadPartBuilt(leviathanBuilt);
    const interceptorMesh = this._uploadMesh(interceptorBuilt.combined);
    const gunshipMesh = this._uploadMesh(gunshipBuilt.combined);
    const asteroids = [
      this._uploadMesh(buildAsteroid(1337)),
      this._uploadMesh(buildAsteroid(4242)),
      this._uploadMesh(buildAsteroid(9001)),
    ];

    this.meshes = {
      ship: this._uploadMesh(shipBuilt.combined),
      shipParts: shipBuilt.parts.map((p) => ({ mesh: this._uploadMesh(p.data), center: p.center })),
      drone: this._uploadMesh(droneBuilt.combined),
      droneParts: droneBuilt.parts.map((p) => ({ mesh: this._uploadMesh(p.data), center: p.center })),
      interceptor: interceptorMesh,
      pirate_interceptor: interceptorMesh,
      interceptorParts: interceptorBuilt.parts.map((p) => ({ mesh: this._uploadMesh(p.data), center: p.center })),
      gunship: gunshipMesh,
      pirate_gunship: gunshipMesh,
      gunshipParts: gunshipBuilt.parts.map((p) => ({ mesh: this._uploadMesh(p.data), center: p.center })),
      bosses: {
        bastion: bastionEntry,
        omega: omegaEntry,
        leviathan: leviathanEntry,
      },
      boss: bastionEntry.combined,
      bossParts: bastionEntry.parts,
      ionPlume: this._uploadMesh(buildIonPlume()),
      missile: this._uploadMesh(buildMissile()),
      station: this._uploadMesh(buildSpaceStation()),
      airPort: this._uploadMesh(buildAirPort()),
      freighter: this._uploadMesh(buildHeavyFreighter()),
      corvette: this._uploadMesh(buildPatrolCorvette()),
      scout: this._uploadMesh(buildScoutSkiff()),
      buoy: this._uploadMesh(buildAeroBuoy()),
      blackBox: this._uploadMesh(buildBlackBox()),
      lootCanister: this._uploadMesh(buildLootCanister()),
      asteroids,
      asteroid: asteroids[0],
    };

    this.modelsUpgraded = false;
    this._startAssetPreload();

    // Upload crisp 3D laser bolt geometry (7 floats/vert) & hangar bay barrier quad (5 floats/vert)
    const gl = this.gl;
    const boltData = buildLaserBolt3D();
    this.shot3dCount = boltData.length / 7;
    this.shot3dVao = gl.createVertexArray();
    gl.bindVertexArray(this.shot3dVao);
    this.shot3dVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shot3dVbo);
    gl.bufferData(gl.ARRAY_BUFFER, boltData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    gl.bindVertexArray(null);

    const barData = buildHangarBarrierQuad();
    this.barrierVao = gl.createVertexArray();
    gl.bindVertexArray(this.barrierVao);
    this.barrierVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.barrierVbo);
    gl.bufferData(gl.ARRAY_BUFFER, barData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    gl.bindVertexArray(null);
  }

  _startAssetPreload() {
    this.assetLoadError = null;
    this.allAssetsReady = false;
    this.loadProgress = 0.05;
    this.loadLabel = 'ПОДГОТОВКА К ЗАГРУЗКЕ 3D-АССЕТОВ';
    let hiResDone = 0;
    let glbFrac = 0;
    const reportProg = (label, errMsg = null) => {
      this.loadProgress = clamp(0.05 + hiResDone * 0.12 + glbFrac * 0.83, 0.05, 1.0);
      if (label) this.loadLabel = label;
      if (this.onAssetProgress) this.onAssetProgress(this.loadProgress, this.loadLabel, errMsg);
    };

    this.modelsReadyPromise = loadHiResModels()
      .then((models) => {
        if (!models) throw new Error('Не удалось загрузить 3D-модели');
        this.upgradeMeshes(models);
        hiResDone = 1;
        reportProg('МОДЕЛИ СЕКТОРА ГОТОВЫ');
        return models;
      });
    this.modelsReady = this.modelsReadyPromise;

    this.glbReadyPromise = loadAllGlbAssets(this.gl, (frac, label) => {
      glbFrac = frac;
      reportProg(label);
    }).then((loaded) => {
      Object.assign(this.glb, loaded || {});
      glbFrac = 1;
      reportProg('СИСТЕМЫ ГОТОВЫ');
      return this.glb;
    });

    const fontsReady = (typeof document !== 'undefined' && document.fonts?.ready)
      ? document.fonts.ready
      : Promise.resolve();

    this.allAssetsReadyPromise = Promise.all([
      this.modelsReadyPromise,
      this.glbReadyPromise,
      fontsReady,
    ]).then(() => {
      this.assetLoadError = null;
      this.loadProgress = 1.0;
      this.loadLabel = 'СИСТЕМЫ ГОТОВЫ';
      this.allAssetsReady = true;
      if (this.onAssetProgress) this.onAssetProgress(1.0, this.loadLabel, null);
    }).catch((err) => {
      const msg = err?.message || String(err) || 'Сбой загрузки ресурсов';
      this.assetLoadError = msg;
      this.allAssetsReady = false;
      this.loadLabel = 'ОШИБКА ЗАГРУЗКИ АССЕТОВ';
      console.error('[Aetherion] Asset preload failed:', err);
      if (this.onAssetProgress) this.onAssetProgress(this.loadProgress, this.loadLabel, msg);
    });

    return this.allAssetsReadyPromise;
  }

  retryAllAssets() {
    return this._startAssetPreload();
  }

  async ensureLazyGlb(key) {
    if (!key) return null;
    if (this.glb[key]) return this.glb[key];
    if (this.glbReadyPromise && !this.allAssetsReady && !this.assetLoadError) {
      await this.glbReadyPromise.catch(() => null);
      if (this.glb[key]) return this.glb[key];
    }
    if (this.lazyPromises[key]) return this.lazyPromises[key];
    this.lazyPromises[key] = loadLazyGlb(this.gl, key)
      .then((model) => {
        if (model) this.glb[key] = model;
        return model;
      })
      .catch((err) => {
        console.warn(`[Aetherion] Lazy GLB load failed (${key}):`, err);
        delete this.lazyPromises[key];
        return null;
      });
    return this.lazyPromises[key];
  }

  ensureHangarLoaded() {
    return this.ensureLazyGlb('hangar');
  }

  ensureSystemAssets(sys) {
    if (!sys) return Promise.resolve([]);
    const tasks = [];
    if (sys.station?.glbKey && sys.station.glbKey !== 'gangutHub') {
      tasks.push(this.ensureLazyGlb(sys.station.glbKey));
    }
    if (Array.isArray(sys.extraStations)) {
      for (const st of sys.extraStations) {
        if (st.glbKey && st.glbKey !== 'gangutHub') tasks.push(this.ensureLazyGlb(st.glbKey));
      }
    }
    if (sys.blackHole) tasks.push(this.ensureLazyGlb('theiaBlackHole'));
    if (sys.venator) tasks.push(this.ensureLazyGlb('venatorDestroyer'));
    if (Array.isArray(sys.planets) && sys.planets.some((p) => p.airPort)) {
      tasks.push(this.ensureLazyGlb('stationNimbus'));
    }
    return Promise.all(tasks);
  }

  upgradeMeshes(models) {
    if (!models || !this.meshes) return;
    const m = this.meshes;
    const disposed = new Set();

    const replaceSingle = (modelId, meshKey) => {
      const desc = models[modelId]?.single;
      if (!desc) return;
      this._disposeMesh(m[meshKey], disposed);
      m[meshKey] = this._uploadMesh(desc);
    };

    const uploadMultiDesc = (desc) => ({
      combined: this._uploadMesh(desc.combined),
      parts: desc.parts
        .slice()
        .sort((a, b) => (a.partIdx ?? 0) - (b.partIdx ?? 0))
        .map((p) => ({ mesh: this._uploadMesh(p), center: p.center || [0, 0, 0] })),
    });

    if (models.player_ship?.combined && models.player_ship?.parts) {
      this._disposeMesh(m.ship, disposed);
      this._disposeParts(m.shipParts, disposed);
      const u = uploadMultiDesc(models.player_ship);
      m.ship = u.combined;
      m.shipParts = u.parts;
    }

    if (models.pirate_raider?.combined && models.pirate_raider?.parts) {
      this._disposeMesh(m.drone, disposed);
      this._disposeParts(m.droneParts, disposed);
      const u = uploadMultiDesc(models.pirate_raider);
      m.drone = u.combined;
      m.droneParts = u.parts;
    }

    if (models.pirate_interceptor?.combined && models.pirate_interceptor?.parts) {
      this._disposeMesh(m.interceptor, disposed);
      this._disposeMesh(m.pirate_interceptor, disposed);
      this._disposeParts(m.interceptorParts, disposed);
      const u = uploadMultiDesc(models.pirate_interceptor);
      m.interceptor = u.combined;
      m.pirate_interceptor = u.combined;
      m.interceptorParts = u.parts;
    }

    if (models.pirate_gunship?.combined && models.pirate_gunship?.parts) {
      this._disposeMesh(m.gunship, disposed);
      this._disposeMesh(m.pirate_gunship, disposed);
      this._disposeParts(m.gunshipParts, disposed);
      const u = uploadMultiDesc(models.pirate_gunship);
      m.gunship = u.combined;
      m.pirate_gunship = u.combined;
      m.gunshipParts = u.parts;
    }

    replaceSingle('npc_freighter', 'freighter');
    replaceSingle('npc_corvette', 'corvette');
    replaceSingle('npc_scout', 'scout');
    replaceSingle('station_orbital', 'station');
    replaceSingle('air_port', 'airPort');
    replaceSingle('missile', 'missile');
    replaceSingle('aero_buoy', 'buoy');
    replaceSingle('black_box', 'blackBox');

    for (const [arch, modelId] of [['bastion', 'boss_bastion'], ['omega', 'boss_omega'], ['leviathan', 'boss_leviathan']]) {
      const desc = models[modelId];
      if (desc?.combined && desc?.parts) {
        const old = m.bosses[arch];
        if (old) {
          this._disposeMesh(old.combined, disposed);
          this._disposeParts(old.parts, disposed);
        }
        m.bosses[arch] = uploadMultiDesc(desc);
      }
    }
    m.boss = m.bosses.bastion.combined;
    m.bossParts = m.bosses.bastion.parts;

    const astIds = ['asteroid_a', 'asteroid_b', 'asteroid_c'];
    for (let i = 0; i < 3; i++) {
      const desc = models[astIds[i]]?.single;
      if (desc) {
        this._disposeMesh(m.asteroids[i], disposed);
        m.asteroids[i] = this._uploadMesh(desc);
      }
    }
    m.asteroid = m.asteroids[0];

    this.modelsUpgraded = true;
  }

  _initSpaceClouds() {
    const gl = this.gl;
    this.spaceCloudVao = gl.createVertexArray();
    gl.bindVertexArray(this.spaceCloudVao);
    this.spaceCloudVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spaceCloudVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 120 * 8 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  _initParticles() {
    const gl = this.gl;
    this.partVao = gl.createVertexArray();
    gl.bindVertexArray(this.partVao);
    this.partVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.maxParticles * 8 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  _initBeacons() {
    const gl = this.gl;
    this.beaconVao = gl.createVertexArray();
    gl.bindVertexArray(this.beaconVao);
    this.beaconVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.beaconVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.maxBeacons * 8 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  _emitStationBeacons(list, relPos, basis, style, dist) {
    if (dist > 240000) return;
    const s = style === 'nimbus' ? 1.0 : (style === 'venator' ? 10.0 : 15.0);
    const push = (lx, ly, lz, size, col, pulse) => {
      if (list.length >= this.maxBeacons) return;
      const wp = ma(relPos, rotateMat3(basis, [lx * s, ly * s, lz * s]), 1);
      list.push({ pos: wp, size: size * s, col, pulse });
    };
    const sizeScale = clamp(1.0 + dist * 0.000025, 1.0, 3.6);

    if (style === 'gangut') {
      // Rich contour, warm dock-window illumination & prominent blinking red/cyan lights around Gangut Space Hub!
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const r = 286;
        const isRed = i % 4 === 0;
        const isWarm = i % 2 === 0;
        const col = isRed ? [1.0, 0.22, 0.16] : (isWarm ? [1.0, 0.76, 0.30] : [0.28, 0.90, 1.0]);
        const pulse = isRed ? -(i * 0.17 + 0.04) : (0.15 + i * 0.06);
        push(Math.cos(a) * r, isWarm ? 20 : -18, Math.sin(a) * r, (isRed ? 15.0 : 12.0) * sizeScale, col, pulse);
      }
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + 0.26;
        const r = 186;
        push(Math.cos(a) * r, 58, Math.sin(a) * r, 10.0 * sizeScale, [0.36, 0.92, 1.0], 0.22 + i * 0.08);
        push(Math.cos(a) * r, -54, Math.sin(a) * r, 9.5 * sizeScale, [1.0, 0.62, 0.24], 0.44 + i * 0.07);
      }
      // Tall axial spires & 4 cardinal approach blinking red warning beacons + white docking strobes
      push(0, 170, 0, 21.0 * sizeScale, [1.0, 0.20, 0.14], -0.05);
      push(0, -164, 0, 20.0 * sizeScale, [1.0, 0.20, 0.14], -0.55);
      for (let k = 0; k < 4; k++) {
        const a = k * Math.PI * 0.5;
        push(Math.cos(a) * 312, 0, Math.sin(a) * 312, 15.0 * sizeScale, [0.95, 0.99, 1.0], -(0.2 + k * 0.25));
        push(Math.cos(a) * 124, 98, Math.sin(a) * 124, 11.5 * sizeScale, [1.0, 0.24, 0.16], -(0.35 + k * 0.24));
      }
    } else if (style === 'nimbus') {
      // Airborne Cloud Port «АЭРОС» (station_nimbus.glb, span ~224x234x223m!)
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const r = 112;
        const col = i % 3 === 0 ? [1.0, 0.22, 0.16] : (i % 2 === 0 ? [1.0, 0.80, 0.34] : [0.38, 0.92, 1.0]);
        const pulse = i % 3 === 0 ? -(0.12 + i * 0.11) : (0.18 + i * 0.09);
        push(Math.cos(a) * r, (i % 2 === 0 ? 12 : -14), Math.sin(a) * r, 9.2 * sizeScale, col, pulse);
      }
      push(0, 122, 0, 16.5 * sizeScale, [1.0, 0.18, 0.14], -0.08);
      push(0, -118, 0, 13.0 * sizeScale, [0.38, 0.90, 1.0], -0.58);
      for (let k = 0; k < 4; k++) {
        const a = k * Math.PI * 0.5 + 0.39;
        push(Math.cos(a) * 76, 62, Math.sin(a) * 76, 8.5 * sizeScale, [1.0, 0.92, 0.72], 0.25 + k * 0.18);
      }
    } else if (style === 'isf') {
      // Ceto I.S.F. Orbital Station (span ~524x599x209m)
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const isRed = i % 4 === 0;
        const col = isRed ? [1.0, 0.20, 0.14] : (i % 2 ? [0.26, 0.90, 1.0] : [0.95, 0.98, 1.0]);
        push(Math.cos(a) * 255, Math.sin(a) * 140, (i % 2 ? 96 : -96), (isRed ? 14.5 : 11.5) * sizeScale, col, isRed ? -(i * 0.16) : 0.2 + i * 0.05);
      }
      push(0, 300, 0, 21.0 * sizeScale, [1.0, 0.20, 0.14], -0.1);
      push(0, -298, 0, 19.0 * sizeScale, [1.0, 0.22, 0.16], -0.6);
      push(264, 0, 0, 15.0 * sizeScale, [1.0, 0.78, 0.32], -0.35);
      push(-264, 0, 0, 15.0 * sizeScale, [1.0, 0.78, 0.32], -0.85);
    } else if (style === 'kryon') {
      // Kryon Quarantine Station-3 (span ~533x593x499m)
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const isRed = i % 4 === 0;
        const col = isRed ? [1.0, 0.20, 0.14] : (i % 2 === 0 ? [0.76, 0.44, 1.0] : [0.32, 0.92, 0.96]);
        push(Math.cos(a) * 290, (i % 2 ? 36 : -36), Math.sin(a) * 280, (isRed ? 15.0 : 12.5) * sizeScale, col, isRed ? -(i * 0.16) : 0.25 + i * 0.07);
      }
      push(0, 340, 0, 22.0 * sizeScale, [1.0, 0.20, 0.14], -0.12);
      push(0, -335, 0, 21.0 * sizeScale, [1.0, 0.20, 0.14], -0.62);
    } else if (style === 'outer') {
      // Aetheris Outer Relay «АРГОС» (span ~348x538x420m)
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const col = i % 2 === 0 ? [1.0, 0.22, 0.16] : [1.0, 0.80, 0.34];
        push(Math.cos(a) * 192, (i % 2 ? 46 : -46), Math.sin(a) * 212, 12.0 * sizeScale, col, i % 2 === 0 ? -(i * 0.18) : 0.2 + i * 0.09);
      }
      push(0, 286, 0, 20.0 * sizeScale, [1.0, 0.18, 0.14], -0.04);
      push(0, -280, 0, 18.0 * sizeScale, [0.36, 0.88, 1.0], -0.54);
    } else if (style === 'venator') {
      // Venator-class Star Destroyer (measured local XZ yaw/pitch hull bounds in 1/10 scale):
      // Twin command bridge towers & main dorsal crest
      push(-1, 108, -229, 13.0 * sizeScale, [0.92, 0.97, 1.0], 0.15);
      push(20, 106, -200, 13.0 * sizeScale, [0.92, 0.97, 1.0], 0.45);
      // Distinct blinking red navigation strobes on bridge spires, dorsal crest & stern!
      push(-1, 121, -229, 17.5 * sizeScale, [1.0, 0.16, 0.12], -0.12);
      push(20, 120, -200, 17.5 * sizeScale, [1.0, 0.16, 0.12], -0.62);
      push(11, 124, -202, 16.0 * sizeScale, [1.0, 0.16, 0.12], -0.38);
      push(-39, -40, -505, 21.0 * sizeScale, [1.0, 0.14, 0.10], -0.35);
      push(-39, -85, -512, 18.5 * sizeScale, [1.0, 0.18, 0.12], -0.82);
      // Prow tip strobe
      push(143, 8, 510, 15.0 * sizeScale, [0.95, 0.99, 1.0], -0.05);
      // Port wedge edge (prow [143,6,511] -> port wingtip [-252,-38,-246]) & starboard wedge edge (-> [252,-34,144])
      for (let i = 0; i < 6; i++) {
        const t = (i + 0.5) / 6;
        push(mix(143, -252, t), mix(6, -38, t), mix(511, -246, t), 11.0 * sizeScale, [1.0, 0.26, 0.18], i % 2 === 0 ? -(0.1 + i * 0.16) : 0.3);
        push(mix(143, 252, t), mix(6, -34, t), mix(511, 144, t), 11.0 * sizeScale, [0.32, 0.92, 1.0], i % 2 === 0 ? -(0.35 + i * 0.16) : 0.6);
      }
      // Dorsal flight-deck strip along angled hull centerline
      for (let i = 0; i < 4; i++) {
        const t = i / 3;
        push(mix(132, 52, t), mix(22, 28, t), mix(420, -40, t), 9.5 * sizeScale, [1.0, 0.82, 0.40], 0.12 + i * 0.2);
      }
      // Glowing aft thruster bank along stern (z = -512, x in [-98..+23], y in [-115..-52])
      for (const [ex, ey] of [[-82, -96], [-52, -92], [-22, -88], [8, -84], [-68, -64], [-8, -58]]) {
        push(ex, ey, -512, 24.0 * sizeScale, [0.34, 0.82, 1.0], 0.4 + ex * 0.01);
      }
    }
  }

  _drawBeacons(list, cam, sys, time, liveSunDir) {
    if (!list || !list.length) return;
    const gl = this.gl;
    const count = Math.min(list.length, this.maxBeacons);
    const fwd = cam.basis[2];
    let n = 0;
    for (let i = 0; i < count; i++) {
      const b = list[i];
      if (dot(b.pos, fwd) < 0.8) continue;
      const k = n * 8;
      this.beaconBuf[k] = b.pos[0];
      this.beaconBuf[k + 1] = b.pos[1];
      this.beaconBuf[k + 2] = b.pos[2];
      this.beaconBuf[k + 3] = b.size;
      this.beaconBuf[k + 4] = b.col[0];
      this.beaconBuf[k + 5] = b.col[1];
      this.beaconBuf[k + 6] = b.col[2];
      this.beaconBuf[k + 7] = b.pulse;
      n++;
    }
    if (!n) return;
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    this._useCommon(this.progBeacon, cam, sys, time, liveSunDir);
    gl.bindVertexArray(this.beaconVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.beaconVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.beaconBuf.subarray(0, n * 8));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  _initFxBuffer() {
    const gl = this.gl;
    this.fxVao = gl.createVertexArray();
    gl.bindVertexArray(this.fxVao);
    this.fxVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fxVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.fxMaxFloats * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    gl.bindVertexArray(null);
  }

  uploadPlanetData(data) {
    const gl = this.gl;
    this.clearPlanetData();

    const uploadU16Pyramid = (slot, levels, baseSize) => {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      for (let lv = 0; lv < levels.length; lv++) {
        const s = baseSize >> lv;
        gl.texImage2D(gl.TEXTURE_2D, lv, gl.R16UI, s, s, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, levels[lv]);
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels.length - 1);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      return tex;
    };

    this.planetH = uploadU16Pyramid(1, data.heightLevels, PLANET_N);
    this.planetC = uploadU16Pyramid(2, data.cloudLevels, CLOUD_N);

    this.planetA = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.planetA);
    for (let lv = 0; lv < data.attribLevels.length; lv++) {
      const s = PLANET_N >> lv;
      gl.texImage2D(gl.TEXTURE_2D, lv, gl.RGBA8, s, s, 0, gl.RGBA, gl.UNSIGNED_BYTE, data.attribLevels[lv]);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, data.attribLevels.length - 1);
  }

  clearPlanetData() {
    const gl = this.gl;
    if (this.planetH) { gl.deleteTexture(this.planetH); this.planetH = null; }
    if (this.planetC) { gl.deleteTexture(this.planetC); this.planetC = null; }
    if (this.planetA) { gl.deleteTexture(this.planetA); this.planetA = null; }
  }

  setQualityMode(mode) {
    const key = String(mode ?? 'auto');
    this.qualityMode = VALID_QUALITIES.includes(key) ? key : 'auto';
    if (this.qualityMode === 'auto') this.Q = 0;
    else if (['0', '1', '2', '3'].includes(this.qualityMode)) this.Q = Number(this.qualityMode);
    else this.Q = 0;
    this.slowMs = 0; this.fastMs = 0; this.meanMs = 16.7;
    this.resize(window.innerWidth, window.innerHeight);
  }

  _getOrBuildLut(mode, paletteId) {
    const key = `${mode}:${paletteId}`;
    if (this.lutCache.has(key)) return this.lutCache.get(key);
    const gl = this.gl;
    const built = mode === 'yliluoma' ? buildYliluomaLut(paletteId) : buildKnollLut(paletteId);
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, built.width, built.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, built.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.lutCache.set(key, tex);
    return tex;
  }

  setRenderStyle(renderMode = 'bayer4', paletteId = 'aetherion32') {
    const validModes = ['bayer4', 'bayer8', 'yliluoma', 'knoll'];
    this.renderMode = validModes.includes(renderMode) ? renderMode : 'bayer4';
    this.paletteId = paletteId || 'aetherion32';
    if (this.renderMode === 'bayer4') {
      this.ditherModeInt = 0;
      this.postModeInt = 0;
      this.activeLutTex = null;
    } else if (this.renderMode === 'bayer8') {
      this.ditherModeInt = 1;
      this.postModeInt = 0;
      this.activeLutTex = null;
    } else if (this.renderMode === 'yliluoma') {
      this.ditherModeInt = 2;
      this.postModeInt = 1;
      this.activePaletteArr = getPaletteUniformArray(this.paletteId);
      this.activeLutTex = this._getOrBuildLut('yliluoma', this.paletteId);
    } else {
      this.ditherModeInt = 2;
      this.postModeInt = 2;
      this.activePaletteArr = getPaletteUniformArray(this.paletteId);
      this.activeLutTex = this._getOrBuildLut('knoll', this.paletteId);
    }
  }

  stepAdaptive(ms) {
    if (ms <= 0 || document.hidden) return;
    const clamped = Math.min(ms, 140);
    this.meanMs = mix(this.meanMs, clamped, 0.05);
    this.fps = mix(this.fps, 1000 / Math.max(1, clamped), 0.08);
    if (this.qualityMode !== 'auto') return;
    this.slowMs = this.meanMs > 24 ? this.slowMs + clamped : Math.max(0, this.slowMs - clamped);
    this.fastMs = this.meanMs < 18 ? this.fastMs + clamped : 0;
    if (this.slowMs > 1500 && this.Q < 3) {
      this.Q += 1; this.meanMs = 19; this.slowMs = 0;
      this.resize(window.innerWidth, window.innerHeight);
    } else if (this.fastMs > 8500 && this.Q > 0) {
      this.Q -= 1; this.meanMs = 19; this.fastMs = 0;
      this.resize(window.innerWidth, window.innerHeight);
    }
  }

  resize(vw, vh) {
    const gl = this.gl;
    const aspect = Math.max(0.4, vw / Math.max(1, vh));
    let H;
    if (this.qualityMode === 'auto' || ['0', '1', '2', '3'].includes(this.qualityMode)) {
      const baseH = clamp(vh * 0.5, 336, 346);
      H = Math.round(Math.min(Math.round(Math.max(328, baseH * aspect) / aspect), 520) * Q_SCALES[this.Q]);
    } else {
      const preset = QUALITY_PRESETS[this.qualityMode];
      H = Math.round(clamp(preset?.targetH || 450, 194, 720));
    }
    const W = Math.round(H * aspect);
    this.W = W; this.H = H;

    // Native display canvas size (capped cleanly at DPR 1.5 & max 1920x1080 for locked 60 FPS smooth radiation!)
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const displayH = Math.max(H, Math.min(1080, Math.round(vh * dpr)));
    const displayW = Math.max(W, Math.round(displayH * aspect));
    this.displayW = displayW;
    this.displayH = displayH;
    this.canvas.width = displayW;
    this.canvas.height = displayH;

    if (!this.fb) this.fb = gl.createFramebuffer();
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.depthTex) gl.deleteTexture(this.depthTex);

    this.sceneTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Depth texture enables exact 3D occlusion for native-resolution 3D laser bolts in Pass 7!
    this.depthTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, W, H, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.depthTex, 0);

    // Post-process output FBO (pixel-art quantized result sampled NEAREST into native full-res Display pass!)
    if (!this.postFb) this.postFb = gl.createFramebuffer();
    if (this.postTex) gl.deleteTexture(this.postTex);
    this.postTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.postTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.postFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.postTex, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  projectToScreen(relPos, cam, vw, vh) {
    const vx = dot(relPos, cam.basis[0]);
    const vy = dot(relPos, cam.basis[1]);
    const vz = dot(relPos, cam.basis[2]);
    if (vz <= 0.4) return { x: 0, y: 0, z: vz, visible: false };
    const k = (vh * cam.focal) / vz;
    return { x: vw * 0.5 + vx * k, y: vh * cam.cy - vy * k, z: vz, visible: true };
  }

  _useCommon(prog, cam, sys, time, sunOverride = null) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    const u = prog.u;
    if (u.uCamMat) gl.uniformMatrix3fv(u.uCamMat, false, flattenMat3(cam.basis));
    if (u.uSize) gl.uniform2f(u.uSize, this.W, this.H);
    if (u.uFocal) gl.uniform1f(u.uFocal, cam.focal);
    if (u.uCy) gl.uniform1f(u.uCy, cam.cy);
    if (u.uTime) gl.uniform1f(u.uTime, time);
    if (u.uSunDir) gl.uniform3fv(u.uSunDir, unit(sunOverride || sys.sunDir));
    if (u.uSunColor) gl.uniform3fv(u.uSunColor, sys.sunColor);
    if (u.uNoise) gl.uniform1i(u.uNoise, 0);
    if (u.uDitherMode) gl.uniform1i(u.uDitherMode, this.ditherModeInt);
    return u;
  }

  _pushFxQuad(a, b, widthA, widthB, rgb, alphaA, alphaB, camRight, camUp) {
    const dir = sub(b, a);
    let side = [
      dir[1] * camRight[2] - dir[2] * camRight[1],
      dir[2] * camRight[0] - dir[0] * camRight[2],
      dir[0] * camRight[1] - dir[1] * camRight[0],
    ];
    side = len(side) < 0.001 ? camUp : unit(side);
    const a0 = ma(a, side, widthA), a1 = ma(a, side, -widthA);
    const b0 = ma(b, side, widthB), b1 = ma(b, side, -widthB);
    const [r, g, bl] = rgb;
    this.fxVerts.push(
      a0[0], a0[1], a0[2], r, g, bl, alphaA,
      a1[0], a1[1], a1[2], r, g, bl, alphaA,
      b0[0], b0[1], b0[2], r, g, bl, alphaB,
      a1[0], a1[1], a1[2], r, g, bl, alphaA,
      b1[0], b1[1], b1[2], r, g, bl, alphaB,
      b0[0], b0[1], b0[2], r, g, bl, alphaB,
    );
  }

  _drawSingleMesh(mesh, relPos, basis, scale, opts = {}) {
    const gl = this.gl;
    const u = this.progMesh.u;
    gl.uniform1f(u.uInstanced, 0.0);
    gl.uniform3fv(u.uObjRelPos, relPos);
    gl.uniformMatrix3fv(u.uObjBasis, false, flattenMat3(basis));
    gl.uniform1f(u.uObjScale, scale);
    gl.uniform1f(u.uUseTag, opts.useTag ? 1.0 : 0.0);
    gl.uniform1f(u.uReentryHeat, opts.reentryHeat || 0.0);
    gl.uniform1f(u.uCharred, opts.charred || 0.0);
    gl.uniform3fv(u.uFogColor, opts.fogColor || [0, 0, 0]);
    gl.uniform1f(u.uFogStart, opts.fogStart || 0.0);
    gl.uniform1f(u.uFogEnd, opts.fogEnd || 0.0);
    gl.uniform1f(u.uFadeDist, opts.fadeDist || 0.0);
    gl.uniform3fv(u.uTintOverride, opts.tint || [0, 0, 0]);
    gl.bindVertexArray(mesh.vao);
    if (mesh.ebo && mesh.indexCount > 0) {
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, mesh.indexType, 0);
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    }
  }

  _drawInstancedMesh(mesh, instFloatArray, count, opts = {}) {
    if (!count) return;
    const gl = this.gl;
    const u = this.progMesh.u;
    gl.uniform1f(u.uInstanced, 1.0);
    gl.uniform1f(u.uUseTag, 0.0);
    gl.uniform1f(u.uReentryHeat, 0.0);
    gl.uniform1f(u.uCharred, 0.0);
    gl.uniform3fv(u.uFogColor, opts.fogColor || [0, 0, 0]);
    gl.uniform1f(u.uFogStart, opts.fogStart || 0.0);
    gl.uniform1f(u.uFogEnd, opts.fogEnd || 0.0);
    gl.uniform1f(u.uFadeDist, opts.fadeDist || 0.0);
    gl.uniform3fv(u.uTintOverride, opts.tint || [0, 0, 0]);
    gl.bindVertexArray(mesh.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, instFloatArray.subarray(0, count * 6), gl.DYNAMIC_DRAW);
    if (mesh.ebo && mesh.indexCount > 0) {
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, mesh.indexType, 0, count);
    } else {
      gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.count, count);
    }
  }

  _drawGlbModel(model, relPos, basis, scale, cam, sys, time, liveSunDir, opts = {}) {
    if (!model) return;
    const gl = this.gl;
    const u = this._useCommon(this.progGlb, cam, sys, time, liveSunDir);
    gl.uniform3fv(u.uObjRelPos, relPos);
    gl.uniformMatrix3fv(u.uObjBasis, false, flattenMat3(basis));
    gl.uniform1f(u.uObjScale, scale);
    gl.uniform1f(u.uNearPlane, opts.nearPlane || 0.35);
    gl.uniform1f(u.uUseTag, opts.useTag ? 1.0 : 0.0);
    gl.uniform1f(u.uIsCockpit, opts.isCockpit ? 1.0 : 0.0);
    if (u.uHangarMode) gl.uniform1f(u.uHangarMode, opts.hangarMode ? 1.0 : 0.0);
    if (u.uStationFill) gl.uniform1f(u.uStationFill, opts.stationFill ? 1.0 : 0.0);
    if (u.uMuzzleGlow) gl.uniform1f(u.uMuzzleGlow, opts.muzzleGlow || 0.0);
    if (u.uBlackHoleObj) gl.uniform1f(u.uBlackHoleObj, opts.blackHoleObj ? 1.0 : 0.0);
    if (u.uStormRain) gl.uniform1f(u.uStormRain, opts.stormRain || 0.0);
    gl.uniform1f(u.uReentryHeat, opts.reentryHeat || 0.0);
    gl.uniform3fv(u.uFogColor, opts.fogColor || [0, 0, 0]);
    gl.uniform1f(u.uFogStart, opts.fogStart || 0.0);
    gl.uniform1f(u.uFogEnd, opts.fogEnd || 0.0);
    gl.uniform1i(u.uBaseTex, 7);
    gl.uniform1i(u.uEmissiveTex, 8);

    const identM3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const partAnim = opts.partAnim || null;

    const drawList = (list, isBlend) => {
      if (!list || !list.length) return;
      if (isBlend) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
        gl.depthMask(false);
      } else {
        gl.disable(gl.BLEND);
        gl.depthMask(true);
      }
      for (const p of list) {
        const mat = p.mat;
        // Per-part local pivot animation (e.g., live tilting cockpit joystick & sliding throttle!)
        const pa = partAnim ? partAnim(p) : null;
        if (u.uPartPivot) gl.uniform3fv(u.uPartPivot, pa?.pivot || [0, 0, 0]);
        if (u.uPartRot) gl.uniformMatrix3fv(u.uPartRot, false, pa?.rot || identM3);
        if (u.uPartOffset) gl.uniform3fv(u.uPartOffset, pa?.offset || [0, 0, 0]);

        gl.uniform4fv(u.uBaseColor, mat.baseColor);
        gl.uniform3fv(u.uEmissiveFactor, mat.emissiveFactor);
        if (u.uEmissiveStrength) gl.uniform1f(u.uEmissiveStrength, mat.emissiveStrength || 1.0);
        const alphaModeVal = mat.alphaMode === 'BLEND' ? 2.0 : (mat.alphaMode === 'MASK' ? 1.0 : 0.0);
        gl.uniform1f(u.uAlphaMode, alphaModeVal);
        if (mat.baseTex) {
          gl.activeTexture(gl.TEXTURE7);
          gl.bindTexture(gl.TEXTURE_2D, mat.baseTex);
          gl.uniform1f(u.uHasBaseTex, 1.0);
        } else {
          gl.uniform1f(u.uHasBaseTex, 0.0);
        }
        if (mat.emissiveTex) {
          gl.activeTexture(gl.TEXTURE8);
          gl.bindTexture(gl.TEXTURE_2D, mat.emissiveTex);
          gl.uniform1f(u.uHasEmissiveTex, 1.0);
        } else {
          gl.uniform1f(u.uHasEmissiveTex, 0.0);
        }
        gl.bindVertexArray(p.vao);
        gl.drawElements(gl.TRIANGLES, p.indexCount, p.indexType, 0);
      }
      if (isBlend) {
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
    };

    drawList(model.opaque, false);
    drawList(model.blend, true);
    gl.bindVertexArray(null);
  }

  _drawVolumetricPlume(relPos, basis, rad, length, color, coreColor, intensity) {
    const gl = this.gl;
    const u = this.progPlume.u;
    gl.uniform3fv(u.uPlumePos, relPos);
    gl.uniformMatrix3fv(u.uPlumeBasis, false, flattenMat3(basis));
    gl.uniform3f(u.uPlumeScale, rad, rad, length);
    gl.uniform3fv(u.uPlumeColor, color);
    gl.uniform3fv(u.uPlumeCore, coreColor);
    gl.uniform1f(u.uPlumeIntensity, intensity);
    gl.drawArrays(gl.TRIANGLES, 0, this.meshes.ionPlume.count);
  }

  renderScene(scene) {
    const gl = this.gl;
    const {
      cam, sys, time, mode, activePlanet, planetData,
      atmoBlend, cloudVeil, reentryHeat, solarHeat = 0, spaceFade, swarmGlitch = 0,
      stormLightning = 0,
      warpCharge, warpAmount, warpExit, flash, damageFlash,
      ship, shipAlive, shipModelId = 'aetherion',
      cockpitSway = [0, 0, 0], cockpitStick = [0, 0], cockpitThrottle = 0.35,
      muzzleGlow = 0,
      isMap3d = false, galaxyMode = 0,
      hangarState = null,
      skyPlanets = [], surfaceBlasts = [],
      drones = [], npcs = [], ambientTraffic = [], boss = null,
      aeroBuoys = [], airPort = null, blackBoxes = [],
      asteroids = [], spaceClouds = [], debris = [], abandonedDebris = [], projectiles = [], missiles = [],
      particles = [], ionTrails = [[], []], speedLines = [],
    } = scene;
    const inHangar = !!(hangarState && hangarState.active);
    const frameBeacons = [];
    const ap = sys?.atmosProfile || {};
    const atmosDeep = ap.deepTint || (sys?.isBlackHoleSector ? [0.036, 0.016, 0.022] : [0.010, 0.022, 0.040]);
    const atmosBandWarm = ap.bandWarmTint || sys?.nebulaC || [0.22, 0.24, 0.16];
    const atmosHorizon = ap.horizonGlow || [0.26, 0.56, 0.72];
    const atmosDustTint = ap.dustColor || [0.55, 0.80, 0.96];
    const atmosDustDensity = ap.dustDensity ?? 1.0;
    const atmosIon = ap.ionStreak ?? 0.74;
    const atmosLandmark = LANDMARK_INDEX[ap.landmarkKind] ?? (sys?.isBlackHoleSector ? 4 : 0);

    // Live heliocentric sun direction: in space, sunlight genuinely radiates from the physical central Star!
    const starRel = sys.star ? sub(sys.star.pos, cam.pos) : [sys.sunDir[0] * 120000, sys.sunDir[1] * 120000, sys.sunDir[2] * 120000];
    const spaceSunDir = len(starRel) > 1 ? unit(starRel) : unit(sys.sunDir);
    const liveSunDir = mode === 'surface' && activePlanet && planetData
      ? (() => {
          const ramp = BIOME_RAMPS[activePlanet.biome] || BIOME_RAMPS.forest;
          const sunEl = ramp.sunEl || 0.24;
          return unit([planetData.sunAz[0] * Math.cos(sunEl), Math.sin(sunEl), planetData.sunAz[1] * Math.cos(sunEl)]);
        })()
      : spaceSunDir;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.viewport(0, 0, this.W, this.H);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);

    // -----------------------------------------------------------------------
    // PASS 1: World Backdrop (Seamless 3D Cosmos OR Dusk-Sim Planet Surface)
    // -----------------------------------------------------------------------
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.ALWAYS);
    gl.bindVertexArray(null);

    if (mode === 'surface' && activePlanet && planetData && this.planetH && this.planetC && this.planetA) {
      const ramp = BIOME_RAMPS[activePlanet.biome] || BIOME_RAMPS.forest;
      const sunEl = ramp.sunEl || 0.24;
      const pSunDir = unit([planetData.sunAz[0] * Math.cos(sunEl), Math.sin(sunEl), planetData.sunAz[1] * Math.cos(sunEl)]);
      const up = this._useCommon(this.progPlanet, cam, sys, time, pSunDir);

      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.planetH);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.planetC);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.planetA);
      gl.uniform1i(up.uH, 1);
      gl.uniform1i(up.uC, 2);
      gl.uniform1i(up.uA, 4);

      const tileO = [
        Math.floor(cam.pos[0] / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE,
        0,
        Math.floor(cam.pos[2] / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE,
      ];
      gl.uniform3fv(up.uEyeWorld, sub(cam.pos, tileO));
      gl.uniform3fv(up.uShipWorld, sub(ship.pos, tileO));
      gl.uniform2f(up.uCloudOff, time * 0.45, time * 0.18);
      if (up.uWorldCloudBase) {
        gl.uniform2f(
          up.uWorldCloudBase,
          mod(cam.pos[0] / PLANET_SCALE, 65536.0),
          mod(cam.pos[2] / PLANET_SCALE, 65536.0),
        );
      }
      gl.uniform2fv(up.uSunAz, planetData.sunAz);
      gl.uniform1f(up.uSunTan, planetData.sunTan);
      gl.uniform1f(up.uEmissiveWater, ramp.emissiveWater ? 1.0 : 0.0);
      gl.uniform3fv(up.uWaterR, new Float32Array(ramp.water.flat()));
      gl.uniform3fv(up.uCloudR, new Float32Array(ramp.cloud.flat()));
      gl.uniform3fv(up.uSkyR, new Float32Array(ramp.sky.flat()));
      gl.uniform3fv(up.uMats, new Float32Array(ramp.mats.flat(2)));

      // Up to 3 real heliocentric aligned sibling planets in the planetary sky!
      const skyList = skyPlanets.length ? skyPlanets : (() => {
        const sibling = sys.planets.find((p) => p.id !== activePlanet.id) || sys.planets[0];
        return [{ planet: sibling, dir: unit([0.46, 0.30, 0.83]), rad: 0.172 }];
      })();
      const skyCnt = Math.min(3, skyList.length);
      if (up.uSkyPlanetCount) gl.uniform1i(up.uSkyPlanetCount, skyCnt);
      for (let i = 0; i < 3; i++) {
        const slot = this.uSkyPlanets[i];
        if (!slot) continue;
        const item = skyList[i];
        if (i < skyCnt && item && item.planet) {
          const sib = item.planet;
          gl.uniform3fv(slot.dir, item.dir);
          gl.uniform1f(slot.rad, item.rad);
          gl.uniform3fv(slot.atmo, sib.atmoColor);
          gl.uniform3fv(slot.c0, sib.spaceColors[0]);
          gl.uniform3fv(slot.c1, sib.spaceColors[1]);
          gl.uniform3fv(slot.c2, sib.spaceColors[2]);
          gl.uniform3fv(slot.c3, sib.spaceColors[3]);
          gl.uniform4f(slot.ring, sib.ringTilt[0], sib.ringTilt[1], sib.ringTilt[2], sib.hasRings ? 1.0 : 0.0);
          gl.uniform3fv(slot.ringCol, sib.ringColor || [0.85, 0.72, 0.45]);
        } else {
          gl.uniform1f(slot.rad, 0.0);
        }
      }

      // Up to 4 Dusk-Sim ground shockwave / ocean splash ripple waves!
      for (let i = 0; i < 4; i++) {
        const bSlot = this.uBlasts[i];
        if (!bSlot) continue;
        const bl = surfaceBlasts[i];
        if (bl && bl.intensity > 0.01) {
          const bx = (bl.pos[0] - tileO[0]) / PLANET_SCALE;
          const bz = (bl.pos[2] - tileO[2]) / PLANET_SCALE;
          gl.uniform4f(bSlot.posRad, bx, bz, bl.radius / PLANET_SCALE, bl.intensity);
          gl.uniform4f(bSlot.meta, bl.isWater ? 1.0 : 0.0, clamp(bl.age / bl.life, 0, 1), 0.0, 0.0);
        } else {
          gl.uniform4f(bSlot.posRad, 0, 0, 1, 0);
          gl.uniform4f(bSlot.meta, 0, 0, 0, 0);
        }
      }

      gl.uniform1f(up.uSpaceFade, spaceFade);
      gl.uniform1f(up.uCloudVeil, cloudVeil);
      gl.uniform1f(up.uReentryHeat, reentryHeat);
      if (up.uPlanetKind) {
        const b = activePlanet.biome;
        const pKind = b === 'cloud' ? 1.0 : b === 'canyon' ? 2.0 : b === 'alpine' ? 3.0 : b === 'storm' ? 4.0 : 0.0;
        gl.uniform1f(up.uPlanetKind, pKind);
      }
      if (up.uStormMode) gl.uniform1f(up.uStormMode, activePlanet.biome === 'storm' ? 1.0 : 0.0);
      if (up.uLightning) gl.uniform1f(up.uLightning, activePlanet.biome === 'storm' ? stormLightning : 0.0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      const us = this._useCommon(this.progSpace, cam, sys, time, liveSunDir);
      gl.uniform3fv(us.uNebulaA, sys.nebulaA);
      gl.uniform3fv(us.uNebulaB, sys.nebulaB);
      gl.uniform3fv(us.uNebulaC, sys.nebulaC);
      if (us.uAtmosDeep) gl.uniform3fv(us.uAtmosDeep, atmosDeep);
      if (us.uAtmosHorizon) gl.uniform3fv(us.uAtmosHorizon, atmosHorizon);
      if (us.uDustTint) gl.uniform3fv(us.uDustTint, atmosDustTint);
      if (us.uBandWarmTint) gl.uniform3fv(us.uBandWarmTint, atmosBandWarm);
      if (us.uIonIntensity) gl.uniform1f(us.uIonIntensity, atmosIon);
      if (us.uLandmarkKind) gl.uniform1f(us.uLandmarkKind, atmosLandmark);
      gl.uniform1i(us.uPlanetCount, galaxyMode > 0.65 ? 0 : Math.min(4, sys.planets.length));
      gl.uniform1f(us.uAtmoBlend, isMap3d ? 0.0 : atmoBlend);
      gl.uniform1f(us.uCloudVeil, cloudVeil);
      gl.uniform1f(us.uReentryHeat, isMap3d ? 0.0 : reentryHeat);
      gl.uniform1f(us.uSolarHeat, isMap3d ? 0.0 : solarHeat);
      if (us.uMapMode) gl.uniform1f(us.uMapMode, isMap3d ? 1.0 : 0.0);
      gl.uniform1f(us.uWarpCharge, isMap3d ? 0.0 : warpCharge);
      gl.uniform1f(us.uWarp, isMap3d ? 0.0 : warpAmount);
      gl.uniform1f(us.uWarpExit, isMap3d ? 0.0 : warpExit);

      // Physical 3D central Star uniforms (smoothly collapses to star node in Level 3 Galaxy View!)
      const st = sys.star;
      const starVisScale = clamp(1.0 - galaxyMode * 1.4, 0, 1);
      gl.uniform4f(us.uStarSphere, starRel[0], starRel[1], starRel[2], st ? st.radius * starVisScale : 0);
      gl.uniform3fv(us.uStarCore, st ? st.coreColor : [1, 0.94, 0.72]);
      gl.uniform3fv(us.uStarCol, st ? st.color : sys.sunColor);
      gl.uniform3fv(us.uStarCorona, st ? st.coronaColor : [1, 0.56, 0.14]);

      // Supermassive Black Hole sector amber cosmos & radiant lensing halo!
      if (us.uBlackHoleMode) {
        gl.uniform1f(us.uBlackHoleMode, sys.isBlackHoleSector && galaxyMode < 0.65 ? 1.0 : 0.0);
      }
      if (us.uBlackHoleSphere) {
        if (sys.blackHole && galaxyMode < 0.65) {
          const bhRel = sub(sys.blackHole.pos, cam.pos);
          gl.uniform4f(us.uBlackHoleSphere, bhRel[0], bhRel[1], bhRel[2], sys.blackHole.visualRadius * starVisScale);
        } else {
          gl.uniform4f(us.uBlackHoleSphere, 0, 0, 0, 0);
        }
      }

      const skyP = activePlanet || sys.planets[0] || {
        skyZenith: [0.08, 0.04, 0.01],
        skyHorizon: [0.95, 0.62, 0.18],
        cloudColor: [1.0, 0.86, 0.52],
      };
      gl.uniform3fv(us.uSkyZenith, skyP.skyZenith);
      gl.uniform3fv(us.uSkyHorizon, skyP.skyHorizon);
      gl.uniform3fv(us.uCloudColor, skyP.cloudColor);

      for (let i = 0; i < Math.min(4, sys.planets.length); i++) {
        const p = sys.planets[i];
        const rel = sub(p.pos, cam.pos);
        const slot = this.uPlanets[i];
        gl.uniform4f(slot.sphere, rel[0], rel[1], rel[2], p.radius);
        gl.uniform4f(slot.ring, p.ringTilt[0], p.ringTilt[1], p.ringTilt[2], p.hasRings ? 1.0 : 0.0);
        gl.uniform3fv(slot.ringCol, p.ringColor || [0.85, 0.72, 0.45]);
        gl.uniform3fv(slot.atmo, p.atmoColor);
        gl.uniform3fv(slot.c0, p.spaceColors[0]);
        gl.uniform3fv(slot.c1, p.spaceColors[1]);
        gl.uniform3fv(slot.c2, p.spaceColors[2]);
        gl.uniform3fv(slot.c3, p.spaceColors[3]);
        gl.uniform1f(slot.seed, p.seed);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.depthFunc(gl.LESS);

    // -----------------------------------------------------------------------
    // PASS 2: Local Subtle Mist Pockets around Belts & Stations
    // -----------------------------------------------------------------------
    if (mode === 'space' && warpAmount < 0.4 && spaceClouds.length) {
      const cBuf = new Float32Array(spaceClouds.length * 8);
      let nc = 0;
      const fwd = cam.basis[2];
      for (const cl of spaceClouds) {
        const rel = sub(cl.pos, cam.pos);
        const d = len(rel);
        if (d > 28000 || d < 85) continue;
        if (dot(rel, fwd) < -cl.radius) continue;
        const k = nc * 8;
        cBuf[k] = rel[0]; cBuf[k + 1] = rel[1]; cBuf[k + 2] = rel[2]; cBuf[k + 3] = cl.radius;
        cBuf[k + 4] = cl.col[0]; cBuf[k + 5] = cl.col[1]; cBuf[k + 6] = cl.col[2]; cBuf[k + 7] = cl.seed;
        nc++;
      }
      if (nc > 0) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
        gl.depthMask(false);
        const uc = this._useCommon(this.progSpaceCloud, cam, sys, time, liveSunDir);
        if (uc.uAtmosHorizon) gl.uniform3fv(uc.uAtmosHorizon, atmosHorizon);
        if (uc.uDustTint) gl.uniform3fv(uc.uDustTint, atmosDustTint);
        if (uc.uShipSpeed) {
          const shipSpd = ship?.vel ? len(ship.vel) : 0;
          gl.uniform1f(uc.uShipSpeed, clamp(shipSpd / 450, 0, 1.5));
        }
        gl.bindVertexArray(this.spaceCloudVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.spaceCloudVbo);
        gl.bufferData(gl.ARRAY_BUFFER, cBuf.subarray(0, nc * 8), gl.DYNAMIC_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nc);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
    }

    // -----------------------------------------------------------------------
    // PASS 3: 3D Meshes (Station, NPC Fleet, Boss, Missiles, Jammers, Debris, Ship)
    // -----------------------------------------------------------------------
    const fogColor = mode === 'surface' && activePlanet ? activePlanet.fogColor : [0, 0, 0];
    const fogStart = mode === 'surface' ? 750 : 0;
    const fogEnd = mode === 'surface' ? 2800 : 0;
    const wrapRel = (wx, wy, wz) => {
      let dx = wx - cam.pos[0], dz = wz - cam.pos[2];
      dx -= Math.round(dx / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE;
      dz -= Math.round(dz / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE;
      return [dx, wy - cam.pos[1], dz];
    };

    this._useCommon(this.progMesh, cam, sys, time, liveSunDir);

    if (inHangar) {
      // ---------------------------------------------------------------------
      // 3D STATION HANGAR SCENE (Live Space Backdrop + Passing Outside Traffic
      // + sci_fi_hangar.glb Bay + Player Ship on Turntable + Blue Energy Barrier!)
      // ---------------------------------------------------------------------
      const hPos = hangarState.hangarPos || [0, 0, 0];
      const hBasis = hangarState.hangarBasis || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const hScale = hangarState.hangarScale || 12.0;
      const hRel = sub(hPos, cam.pos);
      const hTraffic = hangarState.traffic || [];

      // 1. Passing space traffic cruising & strafing outside the open bay!
      this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
      for (const tr of hTraffic) {
        const rel = sub(tr.pos, cam.pos);
        const m = tr.kind === 'freighter' ? this.meshes.freighter
          : tr.kind === 'corvette' ? this.meshes.corvette
            : this.meshes.scout;
        this._drawSingleMesh(m, rel, tr.basis, tr.scale || 1.0, { useTag: false });
      }

      // 2. High-detail 3D Sci-Fi Station Hangar (sci_fi_hangar.glb!)
      if (this.glb.hangar) {
        this._drawGlbModel(this.glb.hangar, hRel, hBasis, hScale, cam, sys, time, liveSunDir, {
          nearPlane: 0.35,
          hangarMode: true,
          useTag: false,
        });
      }

      // 3. Player Starfighter parked on turntable OR gliding in / launching out!
      const hShipPos = hangarState.shipPos || ship.pos;
      const hShipBasis = hangarState.shipBasis || ship.basis;
      const hShipRel = sub(hShipPos, cam.pos);
      if (hangarState.showShip !== false) {
        if (shipModelId === 'valkyrie' && this.glb.fighterValkyrie) {
          this._drawGlbModel(this.glb.fighterValkyrie, hShipRel, hShipBasis, 1.0, cam, sys, time, liveSunDir, {
            useTag: true,
            hangarMode: true,
          });
        } else {
          this._useCommon(this.progMesh, cam, sys, time, unit([0.38, 0.84, -0.38]));
          this._drawSingleMesh(this.meshes.ship, hShipRel, hShipBasis, 1.0, {
            useTag: true,
          });
        }
      }

      // 4. Engine plumes (ambient outside traffic + player ship during docking/launch!)
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      gl.depthMask(false);
      this._useCommon(this.progPlume, cam, sys, time, liveSunDir);
      gl.bindVertexArray(this.meshes.ionPlume.vao);

      for (const tr of hTraffic) {
        const rel = sub(tr.pos, cam.pos);
        if (tr.kind === 'corvette') {
          for (const s of [-1, 1]) {
            const p = ma(rel, rotateMat3(tr.basis, [s * 4.5, 0, -14.2]), 1);
            this._drawVolumetricPlume(p, tr.basis, 2.4, 11.5, [0.32, 0.84, 1.0], [0.94, 0.99, 1.0], 0.80);
          }
        } else if (tr.kind === 'freighter') {
          for (const [ex, ey] of [[-11, 5.5], [11, 5.5], [-11, -5.5], [11, -5.5]]) {
            const p = ma(rel, rotateMat3(tr.basis, [ex, ey, -77]), 1);
            this._drawVolumetricPlume(p, tr.basis, 9.5, 36.0, [0.30, 0.76, 1.0], [0.90, 0.98, 1.0], 0.68);
          }
        } else {
          const p = ma(rel, rotateMat3(tr.basis, [0, 0, -5.8]), 1);
          this._drawVolumetricPlume(p, tr.basis, 1.2, 6.2, [0.42, 0.90, 1.0], [0.96, 0.99, 1.0], 0.85);
        }
      }

      const hThr = hangarState.shipThrust || 0;
      if (hangarState.showShip !== false && hThr > 0.04) {
        const spec = PLAYER_SHIPS[shipModelId] || PLAYER_SHIPS.aetherion;
        const pRad = (0.92 + hThr * 0.25) * (spec.plumeRadScale || 1.0);
        const pLen = (1.6 + hThr * 5.2) * (spec.plumeLenScale || 1.0);
        for (const nozOff of spec.nozzles) {
          const noz = ma(hShipRel, rotateMat3(hShipBasis, nozOff), 1);
          this._drawVolumetricPlume(noz, hShipBasis, pRad, pLen, [0.34, 0.82, 1.0], [0.92, 0.99, 1.0], clamp(hThr * 0.95, 0.2, 1.2));
        }
      }

      // 5. Shimmering Electric-Blue Hangar Bay Energy Barrier + Interior Bay Beacons & Motes!
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      const ub = this._useCommon(this.progBarrier, cam, sys, time, liveSunDir);
      gl.uniform3fv(ub.uObjRelPos, hRel);
      gl.uniformMatrix3fv(ub.uObjBasis, false, flattenMat3(hBasis));
      gl.uniform1f(ub.uObjScale, hScale);
      gl.bindVertexArray(this.barrierVao);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.disable(gl.BLEND);

      if (Array.isArray(hangarState.beacons) && hangarState.beacons.length) {
        for (const hb of hangarState.beacons) {
          frameBeacons.push({ pos: sub(hb.pos, cam.pos), size: hb.size, col: hb.col, pulse: hb.pulse });
        }
        this._drawBeacons(frameBeacons, cam, sys, time, liveSunDir);
      }
    } else if (warpAmount < 0.45 && galaxyMode < 0.65) {
      if (mode === 'space') {
        // 0. Distant Supermassive Black Hole 3D GLB (theia_black_hole.glb) rendered FIRST in its own
        //    dedicated deep-space depth range (nearPlane = bhDist * 0.08) for ZERO z-fighting stripes
        //    across Event Horizon & Accretion Disk, then depth-cleared so foreground ships & Venator draw cleanly in front!
        if (sys.blackHole && this.glb.theiaBlackHole) {
          const bhRel = sub(sys.blackHole.pos, cam.pos);
          const bhDist = len(bhRel);
          if (bhDist < 420000) {
            const spin = time * 0.065;
            const cs = Math.cos(spin), sn = Math.sin(spin);
            const tilt = 0.24;
            const ct = Math.cos(tilt), st = Math.sin(tilt);
            const bhBasis = [
              [cs, sn * st, -sn * ct],
              [0, ct, st],
              [sn, -cs * st, cs * ct],
            ];
            this._drawGlbModel(this.glb.theiaBlackHole, bhRel, bhBasis, 1.0, cam, sys, time, liveSunDir, {
              nearPlane: Math.max(400.0, bhDist * 0.08),
              useTag: false,
              blackHoleObj: true,
            });
            gl.clear(gl.DEPTH_BUFFER_BIT);
            this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
          }
        }

        // Helper to draw any orbital station GLB (Gangut, ISF, Kryon, Outer Relay) + glowing contour beacons!
        // Distant mega-structures (> 20km) use distance-scaled nearPlane in a pre-clear pass to eliminate 24-bit z-fighting
        // at 50-240 km without clipping foreground ships/asteroids/bolts!
        const DISTANT_GLB_THRESHOLD = 20000;
        const distantTasks = [];
        const queueOrDrawStation = (stObj, drawDistantPass) => {
          if (!stObj) return;
          const stRel = sub(stObj.pos, cam.pos);
          const stDist = len(stRel);
          if (stDist >= 240000) return;
          const isDistant = stDist > DISTANT_GLB_THRESHOLD;
          if (isDistant && !drawDistantPass) {
            distantTasks.push({ dist: stDist, fn: () => queueOrDrawStation(stObj, true) });
            return;
          }
          const rot = time * 0.024;
          const cr = Math.cos(rot), sr = Math.sin(rot);
          const stBasis = [[cr, 0, -sr], [0, 1, 0], [sr, 0, cr]];
          const glbModel = (stObj.glbKey && this.glb[stObj.glbKey]) || (stObj.useGangutHub && this.glb.gangutHub);
          if (glbModel) {
            this._drawGlbModel(glbModel, stRel, stBasis, 1.0, cam, sys, time, liveSunDir, {
              nearPlane: isDistant ? Math.max(0.35, stDist * 0.004) : 0.35,
              useTag: false,
              stationFill: true,
            });
            this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
          } else if (stDist < 180000) {
            this._drawSingleMesh(this.meshes.station, stRel, stBasis, 15.0, {
              useTag: stDist < 2400,
            });
          }
          if (!drawDistantPass || isDistant) {
            this._emitStationBeacons(frameBeacons, stRel, stBasis, stObj.beaconStyle || (stObj.useGangutHub ? 'gangut' : 'isf'), stDist);
          }
        };

        const queueOrDrawAbandoned = (drawDistantPass) => {
          const ab = sys.abandonedStation;
          if (!ab || !Array.isArray(this.glb.abandonedStationParts)) return;
          const abCenterDist = len(sub(ab.pos, cam.pos));
          if (abCenterDist >= 240000) return;
          const isDistant = abCenterDist > DISTANT_GLB_THRESHOLD;
          if (isDistant && !drawDistantPass) {
            distantTasks.push({ dist: abCenterDist, fn: () => queueOrDrawAbandoned(true) });
            return;
          }
          const partsDef = ab.parts || [];
          const glbParts = this.glb.abandonedStationParts;
          const partEntries = [];
          for (let i = 0; i < glbParts.length; i++) {
            const partModel = glbParts[i];
            if (!partModel) continue;
            const pd = partsDef[i] || { offset: [0, 0, 0], rot: [0, 0, 0], driftAmp: 30, driftFreq: 0.15, phase: i };
            const floatY = Math.sin(time * (pd.driftFreq || 0.15) + (pd.phase || 0)) * (pd.driftAmp || 30);
            const worldPos = [
              ab.pos[0] + (pd.offset?.[0] || 0),
              ab.pos[1] + (pd.offset?.[1] || 0) + floatY,
              ab.pos[2] + (pd.offset?.[2] || 0),
            ];
            const pRel = sub(worldPos, cam.pos);
            const pDist = len(pRel);
            if (pDist >= 240000) continue;
            const rot = pd.rot || [0, 0, 0];
            const pBasis = yawPitchRoll(rot[1] || 0, rot[0] || 0, rot[2] || 0);
            partEntries.push({ i, partModel, pRel, pDist, pBasis });
          }
          if (isDistant) partEntries.sort((a, b) => b.pDist - a.pDist);
          for (const pe of partEntries) {
            this._drawGlbModel(pe.partModel, pe.pRel, pe.pBasis, 1.0, cam, sys, time, liveSunDir, {
              nearPlane: isDistant ? Math.max(0.35, pe.pDist * 0.004) : 0.35,
              useTag: false,
              stationFill: true,
            });
            // Dim flickering emergency red strobes on 3 of the 7 abandoned fragments
            if ((pe.i === 0 || pe.i === 2 || pe.i === 5) && frameBeacons.length < this.maxBeacons) {
              const flicker = 0.65 + 0.35 * Math.sin(time * 9.5 + pe.i * 2.1);
              const sz = clamp(1.0 + pe.pDist * 0.000025, 1.0, 3.6) * 195 * flicker;
              frameBeacons.push({
                pos: ma(pe.pRel, rotateMat3(pe.pBasis, [0, 320, 0]), 1),
                size: sz,
                col: [0.85, 0.14, 0.10],
                pulse: -(0.12 + pe.i * 0.23),
              });
              frameBeacons.push({
                pos: ma(pe.pRel, rotateMat3(pe.pBasis, [260, -180, 140]), 1),
                size: sz * 0.72,
                col: [0.72, 0.22, 0.10],
                pulse: -(0.48 + pe.i * 0.19),
              });
            }
          }
          this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
        };

        const queueOrDrawVenator = (drawDistantPass) => {
          if (!sys.venator || !this.glb.venatorDestroyer) return;
          const vRel = sub(sys.venator.pos, cam.pos);
          const vDist = len(vRel);
          if (vDist >= 420000) return;
          const isDistant = vDist > DISTANT_GLB_THRESHOLD;
          if (isDistant && !drawDistantPass) {
            distantTasks.push({ dist: vDist, fn: () => queueOrDrawVenator(true) });
            return;
          }
          const vBasis = getVenatorBasis(sys);
          this._drawGlbModel(this.glb.venatorDestroyer, vRel, vBasis, 1.0, cam, sys, time, liveSunDir, {
            nearPlane: isDistant ? Math.max(0.35, vDist * 0.004) : 0.35,
            useTag: false,
            stationFill: true,
          });
          this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
          if (!drawDistantPass || isDistant) {
            this._emitStationBeacons(frameBeacons, vRel, vBasis, 'venator', vDist);
          }
        };

        if (sys.station) queueOrDrawStation(sys.station, false);
        if (Array.isArray(sys.extraStations)) {
          for (const exSt of sys.extraStations) queueOrDrawStation(exSt, false);
        }
        queueOrDrawAbandoned(false);
        queueOrDrawVenator(false);

        if (distantTasks.length > 0) {
          distantTasks.sort((a, b) => b.dist - a.dist);
          for (const task of distantTasks) task.fn();
          gl.clear(gl.DEPTH_BUFFER_BIT);
          this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
        }

        // Non-interactive Ambient Space LOD Traffic (arriving/departing stations & cruising space lanes!)
        for (const tr of ambientTraffic) {
          const rel = sub(tr.pos, cam.pos);
          const dTr = len(rel);
          if (dTr > 28000) continue;
          const m = tr.kind === 'freighter' ? this.meshes.freighter
            : tr.kind === 'corvette' ? this.meshes.corvette
              : this.meshes.scout;
          this._drawSingleMesh(m, rel, tr.basis, tr.scale || 1.0, { useTag: false });
        }
        // Living Space NPC Fleet (Colossal Freighters, Allied Patrol Corvettes, Agile Scouts)
        for (const npc of npcs) {
          if (!npc.alive) continue;
          const rel = sub(npc.pos, cam.pos);
          const dNpc = len(rel);
          if (dNpc > 14000) continue;
          const m = npc.kind === 'freighter' ? this.meshes.freighter
            : npc.kind === 'corvette' ? this.meshes.corvette
              : this.meshes.scout;
          const tagGate = npc.kind === 'freighter' ? 2400 : 350;
          this._drawSingleMesh(m, rel, npc.basis, npc.scale || 1.0, { useTag: dNpc < tagGate });
        }
        // Syndicate / Sector Multi-Zone Bosses (Per-Part Rendering skipping destroyed zones!)
        if (boss && boss.alive) {
          const bRel = sub(boss.pos, cam.pos);
          const bDist = len(bRel);
          if (bDist < 12000) {
            const bossEntry = this.meshes.bosses[boss.archetypeId || 'bastion'] || this.meshes.bosses.bastion;
            const scale = boss.scale || 1.35;
            const useTag = bDist < 2400;
            if (bossEntry.parts && bossEntry.parts.length) {
              const destroyedParts = new Set();
              if (Array.isArray(boss.zones)) {
                for (const z of boss.zones) {
                  if (!z.alive && z.partIdx !== undefined) destroyedParts.add(z.partIdx);
                }
              }
              for (let i = 0; i < bossEntry.parts.length; i++) {
                if (destroyedParts.has(i)) continue;
                const part = bossEntry.parts[i];
                const partRel = ma(bRel, rotateMat3(boss.basis, part.center), scale);
                this._drawSingleMesh(part.mesh, partRel, boss.basis, scale, { useTag });
              }
            } else {
              this._drawSingleMesh(bossEntry.combined, bRel, boss.basis, scale, { useTag });
            }
          }
        }
        // Hidden Deep-Space Condor Black-Box Transponder Pods
        for (const bb of blackBoxes) {
          if (bb.scanned) continue;
          const rel = sub(bb.pos, cam.pos);
          const dBb = len(rel);
          if (dBb > 8500) continue;
          const ang = time * 0.9;
          const cA = Math.cos(ang), sA = Math.sin(ang);
          this._drawSingleMesh(this.meshes.blackBox, rel, [[cA, 0, -sA], [0, 1, 0], [sA, 0, cA]], 1.45, {
            useTag: dBb < 350,
          });
        }
        // Instanced Asteroids (3 sculpted irregular asteroid variants!)
        if (asteroids.length) {
          const bufs = [
            new Float32Array(asteroids.length * 6),
            new Float32Array(asteroids.length * 6),
            new Float32Array(asteroids.length * 6),
          ];
          const counts = [0, 0, 0];
          for (const a of asteroids) {
            if (!a.alive) continue;
            const rel = sub(a.pos, cam.pos);
            if (len(rel) > 18000) continue;
            const v = a.variant !== undefined ? (a.variant % 3) : (Math.floor(Math.abs(a.rot) * 1000) % 3);
            const n = counts[v];
            const buf = bufs[v];
            buf[n * 6] = rel[0]; buf[n * 6 + 1] = rel[1]; buf[n * 6 + 2] = rel[2];
            buf[n * 6 + 3] = a.radius; buf[n * 6 + 4] = a.rot + time * a.spin; buf[n * 6 + 5] = a.tint;
            counts[v] = n + 1;
          }
          for (let v = 0; v < 3; v++) {
            if (counts[v] > 0) {
              this._drawInstancedMesh(this.meshes.asteroids[v], bufs[v], counts[v], { fadeDist: 17000 });
            }
          }
        }
        // Structural debris chunks drifting around abandoned station «Эреб-7»
        if (abandonedDebris.length) {
          for (const db of abandonedDebris) {
            if (db.alive === false) continue;
            const rel = sub(db.pos, cam.pos);
            const dDb = len(rel);
            if (dDb > 18000) continue;
            const idx = Math.abs(db.partIdx || 0);
            const partList = db.kind === 'boss'
              ? (this.meshes.bosses[db.archetypeId || 'bastion']?.parts || this.meshes.bossParts)
              : db.kind === 'ship'
                ? this.meshes.shipParts
                : this.meshes.droneParts;
            const mesh = db.kind === 'asteroid'
              ? this.meshes.asteroids[idx % this.meshes.asteroids.length]
              : partList[idx % partList.length]?.mesh;
            if (mesh) {
              const basis = db.basis || yawPitchRoll(db.rot || 0, db.pitch || 0, db.roll || 0);
              this._drawSingleMesh(mesh, rel, basis, db.scale || 1.0, {
                useTag: false,
                charred: db.charred ?? 0.35,
              });
            }
          }
        }
      } else if (mode === 'surface' && activePlanet && planetData) {
        // Airborne Trading Port («ПОРТ «АЭРОС»») suspended in Nimbus cloud pocket (station_nimbus.glb + blinking beacons!)
        if (airPort && (this.glb.stationNimbus || this.meshes.airPort)) {
          const bob = Math.sin(time * 0.75) * 1.6;
          const pRel = wrapRel(airPort.pos[0], airPort.pos[1] + bob, airPort.pos[2]);
          const pDist = len(pRel);
          if (pDist < 4200) {
            const pRot = time * 0.032;
            const cP = Math.cos(pRot), sP = Math.sin(pRot);
            const pBasis = [[cP, 0, -sP], [0, 1, 0], [sP, 0, cP]];
            if (this.glb.stationNimbus) {
              this._drawGlbModel(this.glb.stationNimbus, pRel, pBasis, 1.0, cam, sys, time, liveSunDir, {
                useTag: false,
                stationFill: true,
                fogColor, fogStart, fogEnd,
              });
              this._useCommon(this.progMesh, cam, sys, time, liveSunDir);
            } else {
              this._drawSingleMesh(this.meshes.airPort, pRel, pBasis, 1.0, {
                useTag: pDist < 2400,
                fogColor, fogStart, fogEnd,
              });
            }
            this._emitStationBeacons(frameBeacons, pRel, pBasis, 'nimbus', pDist);
          }
        }
        // Ambient Colorful Planetary Sky Traffic (flying through Nimbus clouds & skies of all planets — no HUD markers!)
        for (const tr of ambientTraffic) {
          const rel = wrapRel(tr.pos[0], tr.pos[1], tr.pos[2]);
          const dTr = len(rel);
          if (dTr > 3600) continue;
          const m = tr.kind === 'corvette' ? this.meshes.corvette : this.meshes.scout;
          this._drawSingleMesh(m, rel, tr.basis, tr.scale || 1.0, {
            useTag: false,
            fogColor, fogStart, fogEnd,
          });
        }
        // Surface NPCs (e.g. orbiting cargo shuttle around Air Port «АЭРОС»)
        for (const npc of npcs) {
          if (!npc.alive) continue;
          const rel = wrapRel(npc.pos[0], npc.pos[1], npc.pos[2]);
          const dNpc = len(rel);
          if (dNpc > 3200) continue;
          const m = npc.kind === 'freighter' ? this.meshes.freighter
            : npc.kind === 'corvette' ? this.meshes.corvette
              : this.meshes.scout;
          this._drawSingleMesh(m, rel, npc.basis, npc.scale || 1.0, {
            useTag: dNpc < 1200,
            fogColor, fogStart, fogEnd,
          });
        }
        // Suspended Aerial Telemetry Buoys floating cleanly in the sky (untouched Dusk Sim landscape!)
        for (const b of aeroBuoys) {
          const rel = wrapRel(b.pos[0], b.pos[1] + Math.sin(time * 1.6 + b.phase) * 3.2, b.pos[2]);
          const dSq = rel[0] * rel[0] + rel[2] * rel[2];
          if (dSq > 2600 * 2600) continue;
          const ang = time * (b.scanned ? 0.3 : 1.1) + b.phase;
          const cA = Math.cos(ang), sA = Math.sin(ang);
          this._drawSingleMesh(this.meshes.buoy, rel, [[cA, 0, -sA], [0, 1, 0], [sA, 0, cA]], 1.15, {
            useTag: len(rel) < 350,
            fogColor, fogStart, fogEnd,
            tint: b.scanned ? [0.46, 0.92, 0.68] : [0, 0, 0],
          });
        }
      }

      // Hostile Pirate Drones / Interceptors / Gunships
      for (const dr of drones) {
        if (!dr.alive) continue;
        const rel = sub(dr.pos, cam.pos);
        const dDr = len(rel);
        if (dDr > 14000) continue;
        const kind = dr.kind || dr.enemyClass || 'raider';
        const dMesh = (kind === 'interceptor' || kind === 'pirate_interceptor')
          ? (this.meshes.pirate_interceptor || this.meshes.interceptor)
          : (kind === 'gunship' || kind === 'pirate_gunship')
            ? (this.meshes.pirate_gunship || this.meshes.gunship)
            : this.meshes.drone;
        this._drawSingleMesh(dMesh, rel, dr.basis, dr.scale || 1.35, {
          useTag: dDr < 350,
          fogColor, fogStart, fogEnd,
        });
      }

      // Physical Sculpted 3D Dusk-Sim Homing Missiles in Flight!
      for (const ms of missiles) {
        if (!ms.alive) continue;
        const rel = sub(ms.pos, cam.pos);
        const dMs = len(rel);
        if (dMs > 2600) continue;
        this._drawSingleMesh(this.meshes.missile, rel, ms.basis, 1.15, {
          useTag: dMs < 350,
          fogColor, fogStart, fogEnd,
        });
      }

      // Physical Multi-Part Shattered Ship / Drone / Boss Warship Debris!
      for (const db of debris) {
        if (!db.alive) continue;
        const rel = sub(db.pos, cam.pos);
        const dDb = len(rel);
        if (dDb > 2600) continue;
        const partList = db.kind === 'ship' ? this.meshes.shipParts
          : db.kind === 'boss' ? (this.meshes.bosses[db.archetypeId || 'bastion']?.parts || this.meshes.bossParts)
            : db.kind === 'interceptor' ? this.meshes.interceptorParts
              : db.kind === 'gunship' ? this.meshes.gunshipParts
                : this.meshes.droneParts;
        const entry = partList[db.partIdx];
        if (entry) {
          this._drawSingleMesh(entry.mesh, rel, db.basis, db.scale, {
            useTag: db.kind === 'ship' || dDb < (db.kind === 'boss' ? 2400 : 350),
            charred: clamp(1.0 - (db.age / db.life) * 0.7, 0.25, 1.0),
            fogColor, fogStart, fogEnd,
          });
        }
      }
    }

    // Player Starfighter (Aetherion Mk.II OR New GLB Interceptor «Валькирия»!)
    const shipRel = sub(ship.pos, cam.pos);
    const activeShipSpec = PLAYER_SHIPS[shipModelId] || PLAYER_SHIPS.aetherion;
    if (!inHangar && cam.showShip && shipAlive && galaxyMode < 0.5) {
      if (shipModelId === 'valkyrie' && this.glb.fighterValkyrie) {
        this._drawGlbModel(this.glb.fighterValkyrie, shipRel, ship.basis, 1.0, cam, sys, time, liveSunDir, {
          useTag: true,
          reentryHeat: Math.max(reentryHeat, solarHeat * 0.9),
        });
      } else {
        this._drawSingleMesh(this.meshes.ship, shipRel, ship.basis, 1.0, {
          useTag: true,
          reentryHeat: Math.max(reentryHeat, solarHeat * 0.9),
        });
      }
    }

    // -----------------------------------------------------------------------
    // PASS 3.5: Real 3D Volumetric Ion Plumes (Player, Missiles, Freighters, Boss!)
    // -----------------------------------------------------------------------
    if (!inHangar) {
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    this._useCommon(this.progPlume, cam, sys, time);
    gl.bindVertexArray(this.meshes.ionPlume.vao);

    if (cam.showShip && shipAlive && galaxyMode < 0.5) {
      const pwr = clamp(0.32 + Math.max(0, ship.throttle) * 0.68 + ship.boost * 0.65 + ship.cruise * 0.85, 0.2, 2.2);
      const pLen = (2.0 + Math.max(0, ship.throttle) * 3.1 + ship.boost * 5.2 + ship.cruise * 7.4) * (activeShipSpec.plumeLenScale || 1.0);
      const pRad = (0.92 + ship.boost * 0.25 + ship.cruise * 0.30) * (activeShipSpec.plumeRadScale || 1.0);
      const col = ship.boost > 0.2 || ship.cruise > 0.2 ? [0.55, 0.88, 1.0] : [0.28, 0.78, 1.0];
      const core = ship.boost > 0.2 || ship.cruise > 0.2 ? [1.0, 0.96, 0.76] : [0.88, 0.98, 1.0];
      for (const nozOff of activeShipSpec.nozzles) {
        const noz = ma(shipRel, rotateMat3(ship.basis, nozOff), 1);
        this._drawVolumetricPlume(noz, ship.basis, pRad, pLen, col, core, clamp(pwr * 0.78, 0.25, 1.25));
      }
    }

    // Volumetric rocket flame cones behind ignited Dusk-Sim missiles!
    for (const ms of missiles) {
      if (!ms.alive || ms.age < 0.14) continue;
      const rel = sub(ms.pos, cam.pos);
      if (len(rel) > 2200) continue;
      const tail = ma(rel, ms.basis[2], -2.1);
      this._drawVolumetricPlume(tail, ms.basis, 0.78, 5.4, [1.0, 0.56, 0.14], [1.0, 0.98, 0.84], 1.15);
    }

    // Volumetric ion plumes on colossal freighters & allied corvettes & boss!
    if (mode === 'space' && warpAmount < 0.45) {
      for (const npc of npcs) {
        if (!npc.alive) continue;
        const rel = sub(npc.pos, cam.pos);
        if (len(rel) > 5500) continue;
        if (npc.kind === 'freighter') {
          for (const [ex, ey] of [[-11, 5.5], [11, 5.5], [-11, -5.5], [11, -5.5]]) {
            const p = ma(rel, rotateMat3(npc.basis, [ex, ey, -77]), 1);
            this._drawVolumetricPlume(p, npc.basis, 10.5, 42.0, [0.30, 0.76, 1.0], [0.90, 0.98, 1.0], 0.72);
          }
        } else if (npc.kind === 'corvette') {
          for (const s of [-1, 1]) {
            const p = ma(rel, rotateMat3(npc.basis, [s * 4.5, 0, -14.2]), 1);
            this._drawVolumetricPlume(p, npc.basis, 2.8, 12.5, [0.32, 0.84, 1.0], [0.94, 0.99, 1.0], 0.82);
          }
        }
      }
      if (boss && boss.alive) {
        const bRel = sub(boss.pos, cam.pos);
        if (len(bRel) < 7500) {
          const bScale = boss.scale || 1.35;
          const arch = boss.archetypeId || 'bastion';
          if (arch === 'omega') {
            const enginesAlive = !Array.isArray(boss.zones) || boss.zones.some((z) => z.alive && z.role === 'engines');
            if (enginesAlive) {
              for (const [ex, ey] of [[-7.5, 3.8], [7.5, 3.8], [-7.5, -3.8], [7.5, -3.8]]) {
                const p = ma(bRel, rotateMat3(boss.basis, [ex * bScale, ey * bScale, -30.5 * bScale]), 1);
                this._drawVolumetricPlume(p, boss.basis, 3.6 * bScale, 16.0 * bScale, [0.38, 0.90, 1.0], [0.92, 0.98, 1.0], 0.9);
              }
            }
          } else if (arch === 'leviathan') {
            for (const s of [-1, 1]) {
              const p = ma(bRel, rotateMat3(boss.basis, [s * 12.5 * bScale, 0.2 * bScale, -33.6 * bScale]), 1);
              this._drawVolumetricPlume(p, boss.basis, 4.4 * bScale, 18.0 * bScale, [0.42, 0.88, 1.0], [0.94, 0.99, 1.0], 0.95);
            }
          } else {
            for (const s of [-1, 1]) {
              const p = ma(bRel, rotateMat3(boss.basis, [s * 10.5 * bScale, 0, -28.4 * bScale]), 1);
              this._drawVolumetricPlume(p, boss.basis, 4.4 * bScale, 18.0 * bScale, [1.0, 0.36, 0.12], [1.0, 0.88, 0.52], 0.95);
            }
          }
        }
      }
    }

    // Tight subtle volumetric engine nozzles on Ambient Space & Planetary Sky Traffic (alpha <= 0.45, no firefly trails!)
    if (warpAmount < 0.45 && galaxyMode < 0.5 && ambientTraffic.length) {
      for (const tr of ambientTraffic) {
        const rel = mode === 'surface' ? wrapRel(tr.pos[0], tr.pos[1], tr.pos[2]) : sub(tr.pos, cam.pos);
        const dTr = len(rel);
        if (dTr > (mode === 'surface' ? 3400 : 18000)) continue;
        const sc = tr.scale || 1.0;
        const pCol = tr.trailCol || [0.36, 0.88, 1.0];
        const pCore = [Math.min(1, pCol[0] * 0.45 + 0.58), Math.min(1, pCol[1] * 0.45 + 0.58), Math.min(1, pCol[2] * 0.45 + 0.58)];
        if (tr.kind === 'freighter') {
          for (const [ex, ey] of [[-11, 5.5], [11, 5.5], [-11, -5.5], [11, -5.5]]) {
            const p = ma(rel, rotateMat3(tr.basis, [ex * sc, ey * sc, -76.5 * sc]), 1);
            this._drawVolumetricPlume(p, tr.basis, 5.2 * sc, 16.0 * sc, pCol, pCore, 0.42);
          }
        } else if (tr.kind === 'corvette') {
          for (const s of [-1, 1]) {
            const p = ma(rel, rotateMat3(tr.basis, [s * 4.5 * sc, 0, -14.0 * sc]), 1);
            this._drawVolumetricPlume(p, tr.basis, 1.6 * sc, 5.8 * sc, pCol, pCore, 0.44);
          }
        } else {
          const p = ma(rel, rotateMat3(tr.basis, [0, 0, -5.8 * sc]), 1);
          this._drawVolumetricPlume(p, tr.basis, 0.85 * sc, 3.4 * sc, pCol, pCore, 0.44);
        }
      }
    }

    // -----------------------------------------------------------------------
    // PASS 4: Dusk-Sim Instanced Pixel Particles (Missile Smoke, Fireballs, Shock Rings!)
    // -----------------------------------------------------------------------
    if (particles.length) {
      let np = 0;
      const fwd = cam.basis[2];
      for (const pt of particles) {
        if (np >= this.maxParticles) break;
        const rel = sub(pt.pos, cam.pos);
        const vz = dot(rel, fwd);
        if (vz < 2.0 || vz > 3200) continue;
        const k = np * 8;
        this.partBuf[k] = rel[0];
        this.partBuf[k + 1] = rel[1];
        this.partBuf[k + 2] = rel[2];
        this.partBuf[k + 3] = pt.size;
        this.partBuf[k + 4] = pt.type;
        this.partBuf[k + 5] = clamp(pt.age / pt.life, 0, 1);
        this.partBuf[k + 6] = pt.seed;
        this.partBuf[k + 7] = 0;
        np++;
      }
      if (np > 0) {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
        this._useCommon(this.progPart, cam, sys, time);
        gl.bindVertexArray(this.partVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.partVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.partBuf.subarray(0, np * 8));
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, np);
      }
    }

    // -----------------------------------------------------------------------
    // PASS 5: Additive FX (Subtle Ion Contrails, Plasma Bolts, Bow Shock, Speed Streaks)
    // -----------------------------------------------------------------------
    this.fxVerts.length = 0;
    const camR = cam.basis[0], camU = cam.basis[1];

    // Delicate lingering translucent ion contrails streaming behind twin engines!
    if (shipAlive) {
      const trailCol = ship.boost > 0.2 || ship.cruise > 0.2 ? [0.68, 0.90, 1.0] : [0.34, 0.78, 0.96];
      for (const tr of ionTrails) {
        for (let i = 0; i + 1 < tr.length; i++) {
          const p0 = tr[i], p1 = tr[i + 1];
          const a0 = (1 - p0.age / p0.life);
          const a1 = (1 - p1.age / p1.life);
          if (a0 <= 0.01 || a1 <= 0.01) continue;
          const r0 = sub(p0.pos, cam.pos);
          const r1 = sub(p1.pos, cam.pos);
          if (len(sub(r1, r0)) > 120) continue; // skip wrap jump
          this._pushFxQuad(r0, r1, 0.24 * a0, 0.24 * a1, trailCol, a0 * 0.26, a1 * 0.26, camR, camU);
        }
      }
      if (cam.showShip && reentryHeat > 0.12) {
        const nose = ma(shipRel, rotateMat3(ship.basis, [0, -0.04, 5.4]), 1);
        for (const s of [-1, 1]) {
          const wingE = ma(shipRel, rotateMat3(ship.basis, [s * 4.3, -0.08, -1.2]), 1);
          this._pushFxQuad(nose, wingE, 0.7 * reentryHeat, 1.4 * reentryHeat, [1.0, 0.52, 0.12], 0.85 * reentryHeat, 0.0, camR, camU);
        }
      }
    }

    // Note: Projectiles now render as crisp non-pixelated 3D volumetric energy bolts in Pass 7!
    // Ambient traffic uses real 3D ships with tight engine nozzles only (no detached trail ribbons/fireflies).

    const isNormalSpaceDust = mode === 'space' && !(ship.cruise > 0.08) && reentryHeat <= 0.2;
    for (const sl of speedLines) {
      if (sl.alpha < 0.02) continue;
      const a = sub(sl.pos, cam.pos);
      const b = ma(a, sl.dir, -sl.len);
      let col = sl.col;
      let alpha = sl.alpha;
      let width = sl.width;
      if (isNormalSpaceDust) {
        const dDust = len(a);
        const depthCue = clamp(1.15 - dDust / 210.0, 0.35, 1.15);
        col = [
          mix(sl.col[0], atmosDustTint[0], 0.48),
          mix(sl.col[1], atmosDustTint[1], 0.48),
          mix(sl.col[2], atmosDustTint[2], 0.48),
        ];
        alpha = clamp(sl.alpha * depthCue * clamp(atmosDustDensity, 0.75, 1.30), 0, 0.92);
        width = sl.width * (0.85 + 0.30 * depthCue);
      }
      this._pushFxQuad(a, b, width, width * 0.28, col, alpha, 0.0, camR, camU);
    }

    if (this.fxVerts.length > 0) {
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      this._useCommon(this.progFx, cam, sys, time);
      gl.bindVertexArray(this.fxVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxVbo);
      const slice = this.fxVerts.length > this.fxMaxFloats ? this.fxVerts.slice(0, this.fxMaxFloats) : this.fxVerts;
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(slice));
      gl.drawArrays(gl.TRIANGLES, 0, slice.length / 7);
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // PASS 5A: Instanced 3D Station Contour Beacons, Navigation Strobes & Venator Running Lights!
    if (frameBeacons.length > 0) {
      this._drawBeacons(frameBeacons, cam, sys, time, liveSunDir);
    }
    } // end if (!inHangar)

    // -----------------------------------------------------------------------
    // PASS 5B: 3D Wasp Interdictor Cockpit Interior (Animated Stick + Realistic Canopy Glass!)
    // -----------------------------------------------------------------------
    if (!inHangar && cam.isCockpit && shipAlive && !isMap3d && this.glb.cockpitWasp) {
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      // Apply subtle pilot-head inertial sway relative to camera basis!
      const swayRel = rotateMat3(cam.basis, cockpitSway);
      const stickX = clamp(cockpitStick[0] || 0, -1, 1);
      const stickY = clamp(cockpitStick[1] || 0, -1, 1);
      const pitchAng = -stickY * 0.44;
      const rollAng = -stickX * 0.48;
      const cp = Math.cos(pitchAng), sp = Math.sin(pitchAng);
      const cr = Math.cos(rollAng), sr = Math.sin(rollAng);
      // Rz(rollAng) * Rx(pitchAng) in column-major order for GLSL mat3
      const stickRot = new Float32Array([
        cr, sr, 0,
        -sr * cp, cr * cp, sp,
        sr * sp, -cr * sp, cp,
      ]);
      const thrNorm = clamp(cockpitThrottle, 0, 1) - 0.35;
      const thrPitch = thrNorm * 0.42;
      const ct = Math.cos(thrPitch), st = Math.sin(thrPitch);
      const thrRot = new Float32Array([
        1, 0, 0,
        0, ct, st,
        0, -st, ct,
      ]);
      const thrOff = [0, 0, thrNorm * 0.065];
      const stormRain = mode === 'surface' && activePlanet?.biome === 'storm' ? 1.0 : 0.0;

      this._drawGlbModel(this.glb.cockpitWasp, swayRel, cam.basis, 1.0, cam, sys, time, liveSunDir, {
        nearPlane: 0.045,
        isCockpit: true,
        muzzleGlow,
        stormRain,
        useTag: false,
        partAnim: (part) => {
          if (part.name.includes('steering')) {
            return { pivot: part.basePivot || [0, -0.388, 0.367], rot: stickRot, offset: [0, 0, 0] };
          }
          if (part.name.includes('throttle')) {
            return { pivot: part.basePivot || [-0.225, -0.388, 0.342], rot: thrRot, offset: thrOff };
          }
          return null;
        },
      });
    }

    // -----------------------------------------------------------------------
    // PASS 6: Post-Process (1px Outer + Internal Panel Creases + Sun Flare + Quantization -> postFb)
    // -----------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.postFb);
    gl.viewport(0, 0, this.W, this.H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);

    const up = this._useCommon(this.progPost, cam, sys, time, liveSunDir);
    gl.uniform1i(up.uScene, 3);
    if (up.uPostMode) gl.uniform1i(up.uPostMode, this.postModeInt);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.activeLutTex || this.noiseTex);
    if (up.uDitherLut) gl.uniform1i(up.uDitherLut, 5);
    if (this.postModeInt > 0 && up.uPalette) {
      gl.uniform3fv(up.uPalette, this.activePaletteArr);
    }
    gl.uniform1f(up.uBoost, isMap3d ? 0.0 : clamp(ship.boost + ship.cruise * 0.7, 0, 1));
    // Smooth non-pixelated cruise radiation runs in Pass 7 at full native resolution!
    gl.uniform1f(up.uCruise, 0.0);
    gl.uniform1f(up.uFlash, isMap3d ? 0.0 : flash);
    gl.uniform1f(up.uDamageFlash, isMap3d ? 0.0 : damageFlash);
    gl.uniform1f(up.uReentryHeat, isMap3d ? 0.0 : Math.max(reentryHeat, solarHeat * 0.85));
    gl.uniform1f(up.uSwarmGlitch, isMap3d ? 0.0 : swarmGlitch);

    const shipProj = this.projectToScreen(shipRel, cam, this.W, this.H);
    const allowReentryRim = (!isMap3d && cam.showShip && shipAlive && shipProj.visible && Math.max(reentryHeat, solarHeat * 0.85) > 0.01) ? 1.0 : 0.0;
    const shipRadiusPx = shipProj.visible ? clamp((this.H * cam.focal * 6.8) / Math.max(1.0, shipProj.z), 14, 220) : 0.0;
    if (up.uShipRimBounds) {
      gl.uniform4f(up.uShipRimBounds, shipProj.x, this.H - shipProj.y, shipRadiusPx, allowReentryRim);
    }

    // Compute Cinematic Anamorphic Sun Lens Flare screen projection (pixel-exact occlusion runs in POST_FS!)
    const sunWorldRel = mode === 'space' && sys.star
      ? starRel
      : [liveSunDir[0] * 50000, liveSunDir[1] * 50000, liveSunDir[2] * 50000];
    const sunProj = this.projectToScreen(sunWorldRel, cam, this.W, this.H);
    const biomeFlare = activePlanet ? (
      activePlanet.biome === 'storm' ? 0.16
        : activePlanet.biome === 'cloud' ? 0.28
          : activePlanet.biome === 'volcanic' ? 0.36
            : 0.42
    ) : 0.42;
    const flareStrength = mode === 'surface'
      ? mix(biomeFlare, 0.95, clamp(spaceFade, 0, 1))
      : 1.0;
    let flareVis = 0.0;
    if (!sys.isBlackHoleSector && sunProj.visible && warpAmount < 0.25 && cloudVeil < 0.78 && galaxyMode < 0.5) {
      const sunAlign = clamp(dot(liveSunDir, cam.basis[2]), 0, 1);
      const smoothRange = (e0, e1, x) => {
        const t = clamp((x - e0) / (e1 - e0), 0, 1);
        return t * t * (3 - 2 * t);
      };
      const mLo = -0.18 * this.H;
      const mHi = 0.08 * this.H;
      const marginX = smoothRange(mLo, mHi, sunProj.x) * smoothRange(mLo, mHi, this.W - sunProj.x);
      const marginY = smoothRange(mLo, mHi, sunProj.y) * smoothRange(mLo, mHi, this.H - sunProj.y);
      const horFade = mode === 'surface' ? smoothRange(-0.08, 0.04, liveSunDir[1]) : 1.0;
      flareVis = sunAlign * marginX * marginY
        * clamp(1.0 - cloudVeil * 1.25, 0, 1)
        * clamp(1.0 - warpAmount * 4.0, 0, 1)
        * horFade
        * (isMap3d ? 0.667 : 1.0); // 1.5x gentler sun flare when viewing 3D Map [M]!
    }
    gl.uniform4f(up.uSunFlare, sunProj.x, this.H - sunProj.y, flareStrength * (isMap3d ? 0.667 : 1.0), clamp(flareVis, 0, 1));

    for (let idx = 0; idx < 2; idx++) {
      const nozOff = activeShipSpec.nozzles[idx];
      if (!nozOff || inHangar) {
        gl.uniform4f(this.uThruster[idx], 0, 0, 1, 0);
        continue;
      }
      const nozRel = ma(shipRel, rotateMat3(ship.basis, nozOff), 1);
      const proj = this.projectToScreen(nozRel, cam, this.W, this.H);
      const strength = cam.showShip && shipAlive && !isMap3d && proj.visible ? (0.28 + ship.boost * 0.36 + ship.cruise * 0.42) : 0.0;
      const radBoost = activeShipSpec.plumeRadScale || 1.0;
      const invR = Math.max(0.01, proj.z) / (this.H * cam.focal * (1.75 + ship.boost * 1.1) * radBoost);
      gl.uniform4f(this.uThruster[idx], proj.x, this.H - proj.y, invR, strength);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // -----------------------------------------------------------------------
    // PASS 7: Native Full-Resolution Display Composite + 3D Smooth Shots + Smooth Radiation
    // -----------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.displayW, this.displayH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.postTex);

    const cruiseRad = (!isMap3d && !inHangar && mode === 'space') ? clamp(ship.cruise * 0.92, 0, 1) : 0.0;
    const warpRad = (!isMap3d && !inHangar && mode === 'space') ? clamp(Math.max(warpCharge * 0.72, warpAmount), 0, 1) : 0.0;
    const radStrength = Math.max(cruiseRad, warpRad);
    // Keep center crisp during Cruise so ship & approaching planet stay readable; full immersion during Hyperjump!
    const radCenterClear = warpAmount > 0.05 ? clamp(1.0 - warpAmount * 1.15, 0, 1) : 1.0;

    // Switch postTex to LINEAR during strong radial blur for silky smooth streaks, NEAREST otherwise for razor pixel art!
    const filter = radStrength > 0.02 ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);

    const ud = this._useCommon(this.progDisplay, cam, sys, time, liveSunDir);
    gl.uniform1i(ud.uPostTex, 6);
    gl.uniform2f(ud.uDisplaySize, this.displayW, this.displayH);
    gl.uniform1f(ud.uRadStrength, radStrength);
    gl.uniform1f(ud.uRadCenterClear, radCenterClear);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // PASS 7B: Cinema-Grade EVERSPACE 2 / Star Wars 3-Layer Blaster Bolts (bloom + motion-blur + exact cockpit mask!)
    if (!inHangar && !isMap3d && projectiles && projectiles.length > 0 && galaxyMode < 0.5) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
      gl.activeTexture(gl.TEXTURE9);
      gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
      const us3 = this._useCommon(this.progShot3d, cam, sys, time, liveSunDir);
      gl.uniform1i(us3.uSceneColor, 3);
      gl.uniform1i(us3.uSceneDepth, 9);
      gl.uniform2f(us3.uDisplaySize, this.displayW, this.displayH);
      gl.bindVertexArray(this.shot3dVao);

      for (const pr of projectiles) {
        if (!pr.alive) continue;
        const pRel = sub(pr.pos, cam.pos);
        const dP = len(pRel);
        const latX = Math.abs(dot(pRel, cam.basis[0]));
        const minZ = cam.isCockpit ? (latX > 1.5 ? 0.4 : 2.0) : 1.5;
        if (dP > 2800 || dot(pRel, cam.basis[2]) < minZ) continue;
        const dir = unit(pr.vel);
        const upRef = Math.abs(dir[1]) > 0.95 ? X_AXIS : Y_AXIS;
        const bBasis = lookBasis(dir, upRef);
        const col = pr.faction === 'ally' ? [0.28, 0.98, 0.78]
          : pr.fromPlayer ? [0.24, 0.86, 1.0]
            : [1.0, 0.26, 0.12];
        const core = pr.faction === 'ally' ? [0.92, 1.0, 0.96]
          : pr.fromPlayer ? [0.98, 1.0, 1.0]
            : [1.0, 0.94, 0.76];
        const fullHalfLen = (pr.fromPlayer ? 2.6 : 2.2) * (1.0 + clamp(dP / 900.0, 0.0, 0.35));
        // Unfurl smoothly out of the muzzle so the trailing wake NEVER reaches behind the wingtips or camera!
        const maxBack = pr.dist !== undefined ? Math.max(0.8, pr.dist * 0.45) : fullHalfLen;
        const halfLen = Math.min(fullHalfLen, maxBack);
        const midRel = ma(pRel, dir, -halfLen * 0.65);
        const thick = (pr.fromPlayer ? 0.14 : 0.16) * (1.0 + clamp(dP / 520.0, 0.0, 0.75));
        gl.uniform3fv(us3.uObjRelPos, midRel);
        gl.uniformMatrix3fv(us3.uObjBasis, false, flattenMat3(bBasis));
        gl.uniform3f(us3.uShotScale, thick, thick, halfLen);
        gl.uniform3fv(us3.uShotCol, col);
        gl.uniform3fv(us3.uShotCore, core);
        gl.drawArrays(gl.TRIANGLES, 0, this.shot3dCount);
      }
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    // Optional Full-Res 3D Translucent Cosmic Radiation Vortex Mesh (radiation_of_space.glb!)
    if (radStrength > 0.04 && this.glb.radiationTunnel) {
      const tun = this.glb.radiationTunnel;
      const parts = [...(tun.opaque || []), ...(tun.blend || [])];
      if (parts.length) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
        const ur = this._useCommon(this.progRadiation, cam, sys, time, liveSunDir);
        gl.uniform2f(ur.uDisplaySize, this.displayW, this.displayH);
        gl.uniform1f(ur.uRadFocal, cam.focal);
        gl.uniform1f(ur.uRadAlpha, radStrength * (0.55 + 0.45 * (1.0 - radCenterClear)));
        for (let pi = 0; pi < parts.length; pi++) {
          const p = parts[pi];
          const isCone = pi > 0 || p.name.includes('6');
          const spin = time * (isCone ? 1.45 : -0.85);
          const cs = Math.cos(spin), sn = Math.sin(spin);
          gl.uniformMatrix3fv(ur.uRotMat, false, new Float32Array([cs, sn, 0, -sn, cs, 0, 0, 0, 1]));
          gl.uniform3f(ur.uTunnelScale, isCone ? 1.55 : 2.1, isCone ? 1.55 : 2.1, isCone ? 1.35 : 2.1);
          gl.uniform1f(ur.uPartKind, isCone ? 1.0 : 0.0);
          gl.bindVertexArray(p.vao);
          gl.drawElements(gl.TRIANGLES, p.indexCount, p.indexType, 0);
        }
        gl.bindVertexArray(null);
        gl.disable(gl.BLEND);
      }
    }
  }
}
