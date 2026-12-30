// ============================================================================
// AETHERION v4 — «ЭХО "КОНДОРА"» Main Simulation Engine
//  - Linear Lem-Inspired Sci-Fi Story Campaign + Branching Dialogues [1][2][3]
//  - Voluntary Orbital Entry [F] / Deep Dive (abortable!) & Smooth Zero-Pop
//    Multi-Layer Cloud Entry/Exit Transitions
//  - Full Dusk-Sim Predictive AGCAS Auto-Pullup Terrain Avoidance
//  - Volcanic Atmosphere Rising Fire & Ember Particles on Caldera
//  - Pulse Telemetry Scanner [V], Suspended Aerial Buoys, Deep-Space Black Boxes
//  - Expanded 34-48 KM Cosmic Scale, Sun Lens Flare, Swarm Glitch & Dusk-Sim Missiles
// ============================================================================

import { CRUISE_EVENT_TYPES, getVenatorBasis, SYSTEMS } from './data.js';
import { StationHangarController } from './hangar.js';
import { Map3DController } from './map3d.js';
import { TransitionDirector } from './transitions.js';
import {
  add, basisToQ, clamp, cross, damp, dot, ease, formatDist, len, lerp3, lookBasis,
  ma, mix, mul, qRotateLocal, qSlerp, qToBasis, rng, rollBasis, rotateMat3,
  smooth, sub, TAU, unit, X_AXIS, Y_AXIS, yawPitchRoll,
} from './math.js';
import {
  createFreshProgress, DEFAULT_SETTINGS, getShipStats, loadFreeProgress,
  loadProgress, loadSettings, PLAYER_SHIPS, saveFreeProgress, saveProgress, saveSettings,
  SHIP_SPEC, VALID_QUALITIES,
} from './state.js';
import { ENEMY_CLASSES, FreeEncounterManager } from './encounters.js';
import {
  computeAimVector, computeIncomingAngle, createCombatState, HITSTOP_MAX,
  resetCombatState, segmentSphereHit, spawnTypedHitFx, stepCombatFxBursts,
  stepDroneAi, stepMissileLock,
} from './combat.js';
import {
  addCargoItem, ALL_GOODS, buyPortUpgrade, buyTradeGood, ensureCargoSlots,
  repairAndRearmShip, rollCollisionCargoLoss, sellTradeGood,
} from './trading.js';
import { AMBIENT_RADIO, ARCHIVE_LOGS, INFLIGHT_PROMPTS } from './story.js';
import {
  generatePlanetSurface, PLANET_N, PLANET_SCALE, PLANET_WORLD_SIZE, sampleHeightmap,
} from './planet-worker.js';
import { AetherionRenderer } from './renderer.js';
import { AetherionAudio } from './audio.js';
import { AetherionUI } from './ui-controller.js';

const PT = { SMOKE: 0, FIRE: 1, SOOT: 2, SPARK: 3, RING: 4, SCAN: 5, EMBER: 6, SPRAY: 7, ASH: 8 };
const CAMPAIGN_LOCKED = true;

class AetherionGame {
  constructor() {
    this.canvas = document.getElementById('view');
    this.settings = loadSettings();
    this.progress = loadProgress();
    this.freeProgress = loadFreeProgress();
    ensureCargoSlots(this.freeProgress);
    this.encounters = new FreeEncounterManager(this);
    this.combatState = createCombatState();
    this.combatFxBursts = [];

    this.renderer = new AetherionRenderer(this.canvas);
    this.renderer.setQualityMode(this.settings.quality);
    this.renderer.setRenderStyle(this.settings.renderMode, this.settings.paletteId);

    this.audio = new AetherionAudio();
    this.audio.setVolume(this.settings.volume);
    if (window.ESUI) {
      window.ESUI.setAudioHandler((type) => this.audio.playUi(type));
    }

    this.screen = 'intro'; // 'intro' | 'start' | 'cutscene' | 'flight' | 'map3d' | 'tactical' | 'port' | 'dead'
    this.introTimer = 0;
    this.introMinDuration = 4.2;
    this.introExiting = false;
    this.introExitT = 0;
    this.gameMode = 'free'; // 'story' | 'free'
    this.tacticalReturnTo = 'flight';
    this.mode = 'space'; // 'space' | 'surface'
    this.time = 0;
    this.lastFrame = 0;
    this.cameraMode = this.settings.defaultView;

    // Voluntary Orbital Entry & Smooth Multi-Layer Cloud Transition (6s nose-down entry + 5s orbit dissolve!)
    this.activePlanet = null;
    this.orbitalCandidatePlanet = null;
    this.planetData = null;
    this.planetCache = new Map();
    this.entryState = 'none'; // 'none' | 'descending'
    this.entryPlanet = null;
    this.entryStartDist = 0;
    this.entryTimer = 0;
    this.entryDuration = 6.2;
    this.entryPhaseText = '';
    this.landingBreakoutTimer = 0;
    this.exitPhaseText = '';
    this.exitAscentProgress = 0;
    this.orbitCloudFade = 0; // 1 -> 0 over 5 seconds after breaking into space!
    this.planetSkyYaw = 0;   // Alignment offset mapping planetary azimuth -> real heliocentric space!
    this.lockedEnemy = null;
    this.atmoBlend = 0;
    this.cloudVeil = 0;
    this.reentryHeat = 0;
    this.solarHeat = 0;
    this.solarWarnCd = 0;
    this.blackHoleWarn = false;
    this.blackHoleWarnStage = 0;
    this.blackHoleWarnCd = 0;
    this.muzzleGlow = 0;
    this.starAvoiding = false;
    this.starAvoidDir = null;
    this.spaceFade = 0;
    this.surfaceBlasts = [];
    this.lavaSplashTimer = 2.6;
    this.incomingMissileWarn = 0;
    this.cockpitSway = [0, 0, 0];
    this.cockpitStick = [0, 0];
    this.pointerLocked = false;
    this.sectorBannerTimer = 0;
    this.nearStation = false;
    this.nearStationObj = null;
    this.ambientTraffic = [];
    this.orbitExitStabilizeTimer = 0;
    this.cruiseCam = {
      azim: 0,
      targetAzim: 0,
      elev: 0.22,
      targetElev: 0.22,
      dist: 17.5,
      targetDist: 17.5,
      blend: 0,
      lastPtr: null,
    };

    // Authentic Dusk-Sim Surface Flight & AGCAS + Volcanic Embers + Swarm Glitch
    this.surfFlight = null;
    this.agcasActive = false;
    this.agcasWarnCd = 0;
    this.emberTick = 0;
    this.sprayTick = 0;
    this.stormLightning = 0;
    this.stormLightningTimer = 3.2;
    this.swarmGlitch = 0;
    this.scanCd = 0;

    // EVERSPACE 2 Deep-Space Cruise Signal Encounters
    this.pendingCruiseEvent = null;
    this.activeEncounter = null;
    this.cruiseEventCooldown = 7.5;
    this.cruiseEventCounter = 0;

    // Ship-local camera damping offset (ZERO world-lag jitter at any cruise velocity!)
    this.camLocalOff = [0, 3.65, -14.8];

    // Auto-rearming Dusk-Sim Missiles
    this.missilesReady = this.getActiveShipStats().maxMissiles;
    this.missileRearmTimer = 0;
    this.missileRailFlip = 1;

    // 2-Second Gaze Lock -> Guided Cruise
    this.gazeCandidateId = null;
    this.gazeLockTimer = 0;
    this.gazeLockProgress = 0;
    this.gazeLockedTarget = null;
    this.cruiseTarget = null;

    // 3-Phase Gravitational Hyperdrive
    this.warping = false;
    this.warpTimer = 0;
    this.warpDuration = 4.5;
    this.warpTargetId = null;
    this.warpSwapped = false;
    this.warpBurstPlayed = false;
    this.warpCharge = 0;
    this.warpAmount = 0;
    this.warpExit = 0;
    this.flash = 0;
    this.damageFlash = 0;

    // Multi-part ship breakup / death cam
    this.shipAlive = true;
    this.deathTimer = 0;
    this.deathPos = [0, 0, 0];

    // Story & Radio state
    this.storyHudState = { distStr: '4.2 СВ.Л.', kills: 0, total: 4, buoys: 0, bossPct: 100, foundBoxes: 0 };
    this.storyCutsceneDelay = 0;
    this.pendingStoryCutscene = null;
    this.radioTimer = 14;
    this.radioIdx = 0;

    // Input state
    this.keys = {};
    this.mouseAim = [0, 0];
    this.fireHeld = false;
    this.waypointId = null;

    // World entities (start in Aetheris so Intro & Menu frame Gangut Space Hub!)
    this.sys = SYSTEMS.aetheris || SYSTEMS[this.progress.systemId] || SYSTEMS.ceto;
    this.asteroids = [];
    this.spaceClouds = [];
    this.npcs = [];
    this.drones = [];
    this.encounters?.onEnterSurface();
    this.boss = null;
    this.aeroBuoys = [];
    this.airPort = null;
    this.nearAirPort = false;
    this.blackBoxes = [];
    this.debris = [];
    this.abandonedDebris = [];
    this.abandonedParticleTick = 0;
    this.worldConvoys = [];
    this.worldTransports = [];
    this.projectiles = [];
    this.missiles = [];
    this.particles = [];
    this.ionTrails = [[], []];
    this.ionTrailTick = 0;
    if (this.gameMode === 'free' && this.encounters) {
      this.encounters.resetForSystem(this.sys);
    }

    this.speedLines = [];

    this.ship = this._makeShipState();
    this.cam = {
      pos: [0, 325, -4225],
      basis: yawPitchRoll(0, 0, 0),
      focal: 0.74,
      cy: 0.5,
      showShip: true,
      isCockpit: false,
    };

    this.map3d = new Map3DController(this);
    this.map3d.onTriggerHyperjump = (targetSysId) => this.triggerHyperjump(targetSysId);
    this.hangar = new StationHangarController(this);
    this.transitions = new TransitionDirector(this);
    this.ui = new AetherionUI(this);
    this.renderer.onAssetProgress = (frac, label) => {
      this.ui.updateIntroProgress?.(frac, label);
    };
    this._loadSystem(this.sys.id, true);
    this._bindInputs();

    this.ui.syncSettingsUI(this.settings, this.audio.muted);
    this.ui.syncShipPickerUI?.(this.getSelectedShipId());
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    this.ui.updateIntroProgress?.(this.renderer.loadProgress, this.renderer.loadLabel);
    this.ui.updateTelemetry(true);

    window.AETHERION = this;
    window.addEventListener('resize', () => {
      this.renderer.resize(window.innerWidth, window.innerHeight);
      if (this.screen !== 'flight' && this.screen !== 'map3d' && this.screen !== 'intro') this._renderCurrent();
      this.ui.updateTelemetry(true);
    });

    requestAnimationFrame((t) => this._loop(t));
  }

  getSelectedShipId() {
    const id = this.freeProgress?.selectedShip || 'aetherion';
    return PLAYER_SHIPS[id] ? id : 'aetherion';
  }

  selectShip(shipId) {
    if (!PLAYER_SHIPS[shipId]) return;
    this.freeProgress.selectedShip = shipId;
    saveFreeProgress(this.freeProgress);
    this.ui.syncShipPickerUI?.(shipId);
    if (window.ESUI) window.ESUI.playSound('click');
  }

  skipIntro(immediate = false) {
    if (this.screen !== 'intro' || !this.renderer?.allAssetsReady) return;
    if (immediate) {
      this.introExiting = false;
      this.introExitT = 1;
      this.screen = 'start';
      this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
      return;
    }
    if (!this.introExiting) {
      this.introExiting = true;
      this.introExitT = 0;
    }
  }

  requestPointerLock() {
    if (this.screen !== 'flight' || !this.canvas?.requestPointerLock) return;
    try {
      const p = this.canvas.requestPointerLock();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) { /* ignore headless / denied */ }
  }

  exitPointerLock() {
    this.pointerLocked = false;
    document.getElementById('app')?.classList.remove('pointer-locked');
    try {
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch (_) { /* ignore */ }
  }

  engageLockedCruise(target) {
    if (this.mode !== 'space' || this.warping || this.entryState !== 'none' || !this.shipAlive) return;
    this.ship.cruiseOn = true;
    this.cruiseTarget = target || this.gazeLockedTarget || null;
    if (this.cruiseTarget) {
      this.waypointId = this.cruiseTarget.id;
    }
    this.audio.playUi('toggle');
    this.ui.showToast(
      this.cruiseTarget ? `АВТОКРУИЗ → ${this.cruiseTarget.name} · [C] ОТМЕНА` : 'ИМПУЛЬСНЫЙ КРУИЗ АКТИВИРОВАН',
      2.4,
    );
  }

  getActiveShipStats() {
    return getShipStats(this.gameMode === 'free' ? this.freeProgress : null);
  }

  addCredits(amount) {
    if (this.gameMode !== 'free') return;
    this.freeProgress.credits = Math.max(0, (this.freeProgress.credits || 0) + Math.round(amount));
    saveFreeProgress(this.freeProgress);
  }

  _makeShipState() {
    const stats = this.getActiveShipStats();
    const initBasis = yawPitchRoll(0.12, -0.02, 0);
    return {
      pos: [0, 320, -4200],
      vel: [0, 0, 0],
      q: basisToQ(initBasis),
      flightBasis: initBasis,
      basis: initBasis,
      bank: 0,
      rollTimer: 1,
      rollDir: 1,
      throttle: 0.35,
      boost: 0,
      boostEnergy: 1,
      cruise: 0,
      cruiseOn: false,
      heat: 0,
      overheated: false,
      fireCd: 0,
      missileCd: 0,
      shield: stats.maxShield,
      shieldDelay: 0,
      bumpCd: 0,
      armor: stats.maxArmor,
      hull: stats.maxHull,
      altitude: 0,
    };
  }

  _orientShipToward(dir, up = Y_AXIS) {
    const b = lookBasis(dir, up);
    this.ship.q = basisToQ(b);
    this.ship.flightBasis = b;
    this.ship.basis = b;
    this.ship.bank = 0;
  }

  applyDialogueEffect(eff) {
    if (!eff) return;
    if (eff.trustVarga) this.progress.trustVarga += eff.trustVarga;
    if (eff.trustKeller) this.progress.trustKeller += eff.trustKeller;
    if (eff.ariadneDrift) this.progress.ariadneDrift += eff.ariadneDrift;
    saveProgress(this.progress);
  }

  markPromptAnswered(promptId) {
    if (!this.progress.answeredPrompts.includes(promptId)) {
      this.progress.answeredPrompts.push(promptId);
      saveProgress(this.progress);
    }
  }

  _unlockArchiveLog(logId) {
    if (!ARCHIVE_LOGS[logId] || this.progress.discoveredLogs.includes(logId)) return;
    this.progress.discoveredLogs.push(logId);
    this.storyHudState.foundBoxes = this.progress.scannedBoxes.length;
    saveProgress(this.progress);
    this.audio.playPickup();
    this.ui.showToast(`НОВАЯ ЗАПИСЬ В АРХИВЕ [J]: ${ARCHIVE_LOGS[logId].title}`, 3.8);
  }

  // -------------------------------------------------------------------------
  // Star System Loading (34-48 KM Vast Cosmic Scale + Derelict Condor + Black Boxes)
  // -------------------------------------------------------------------------
  _loadSystem(sysId, resetPos = true) {
    this.sys = SYSTEMS[sysId] || SYSTEMS.ceto;
    this.progress.systemId = this.sys.id;
    if (!this.progress.visitedSystems.includes(this.sys.id)) {
      this.progress.visitedSystems.push(this.sys.id);
    }

    this.mode = 'space';
    this.activePlanet = null;
    this.orbitalCandidatePlanet = null;
    this.planetData = null;
    this.renderer.clearPlanetData();
    this.entryState = 'none';
    this.entryPlanet = null;
    this.entryStartDist = 0;
    this.entryTimer = 0;
    this.entryPhaseText = '';
    this.exitPhaseText = '';
    this.exitAscentProgress = 0;
    this.lockedEnemy = null;
    this.atmoBlend = 0;
    this.cloudVeil = 0;
    this.reentryHeat = 0;
    this.solarHeat = 0;
    this.blackHoleWarn = false;
    this.blackHoleWarnStage = 0;
    this.blackHoleWarnCd = 0;
    this.muzzleGlow = 0;
    this.starAvoiding = false;
    this.nearStation = false;
    this.nearStationObj = null;
    this.spaceFade = 0;
    this.renderer.ensureSystemAssets?.(this.sys);
    this.surfFlight = null;
    this.agcasActive = false;
    this.pendingCruiseEvent = null;
    this.activeEncounter = null;
    this.cruiseEventCooldown = 7.0;

    this.gazeCandidateId = null;
    this.gazeLockTimer = 0;
    this.gazeLockProgress = 0;
    this.gazeLockedTarget = null;
    this.cruiseTarget = null;

    this.asteroids = [];
    this.spaceClouds = [];
    this.npcs = [];
    this.drones = [];
    this.encounters?.onEnterSurface();
    this.boss = null;
    this.aeroBuoys = [];
    this.airPort = null;
    this.nearAirPort = false;
    this.blackBoxes = [];
    this.debris = [];
    this.abandonedDebris = [];
    this.abandonedParticleTick = 0;
    this.worldConvoys = [];
    this.worldTransports = [];
    this.projectiles = [];
    this.missiles = [];
    this.particles = [];
    this.ionTrails = [[], []];
    this.ambientTraffic = [];
    this.waypointId = this.sys.planets[0]?.id || this.sys.abandonedStation?.id || this.sys.blackHole?.id || null;

    // 1. Vast Asteroid Belts & Patrol Drones
    const r = rng(this.sys.seed);
    for (const belt of this.sys.belts) {
      for (let i = 0; i < belt.count; i++) {
        const a = r() * TAU;
        const rad = belt.radius * (0.14 + Math.sqrt(r()) * 0.86);
        const y = (r() - 0.5) * 2600;
        const size = 24 + r() * 71;
        this.asteroids.push({
          alive: true,
          variant: Math.floor(r() * 3),
          pos: [belt.pos[0] + Math.cos(a) * rad, belt.pos[1] + y, belt.pos[2] + Math.sin(a) * rad],
          radius: size,
          hp: size * 2.2,
          rot: r() * TAU,
          spin: (r() - 0.5) * 0.4,
          tint: r(),
        });
      }
      const beltDrones = this.gameMode === 'free' ? 0 : belt.drones;
      for (let i = 0; i < beltDrones; i++) {
        const a = (i / beltDrones) * TAU + r();
        const pos = [belt.pos[0] + Math.cos(a) * 1600, belt.pos[1] + (r() - 0.5) * 620, belt.pos[2] + Math.sin(a) * 1600];
        this._spawnDrone(pos, belt.pos, false);
      }
    }

    // 2. Subtle Local Mist Pockets around 15x Stations, Condor Derelict & Belts
    const rc = rng(this.sys.seed + 911);
    const tintA = this.sys.cloudTintA || [0.35, 0.72, 0.88];
    const tintB = this.sys.cloudTintB || [0.85, 0.52, 0.28];
    const pushCloud = (cx, cy, cz, radius, mixT) => {
      this.spaceClouds.push({
        pos: [cx, cy, cz], radius,
        col: lerp3(tintA, tintB, clamp(mixT, 0, 1)), seed: rc() * 120,
      });
    };
    if (this.sys.station) {
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU + rc() * 0.4;
        const distR = 4800 + rc() * 6200;
        pushCloud(this.sys.station.pos[0] + Math.cos(a) * distR, this.sys.station.pos[1] + (rc() - 0.5) * 2400, this.sys.station.pos[2] + Math.sin(a) * distR, 580 + rc() * 540, rc());
      }
    }
    for (const exSt of (this.sys.extraStations || [])) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + rc() * 0.4;
        const distR = 4800 + rc() * 5600;
        pushCloud(exSt.pos[0] + Math.cos(a) * distR, exSt.pos[1] + (rc() - 0.5) * 2200, exSt.pos[2] + Math.sin(a) * distR, 520 + rc() * 480, rc());
      }
    }
    for (const belt of this.sys.belts) {
      for (let i = 0; i < 10; i++) {
        const a = rc() * TAU;
        const rad = belt.radius * (0.2 + rc() * 0.75);
        pushCloud(belt.pos[0] + Math.cos(a) * rad, belt.pos[1] + (rc() - 0.5) * 1600, belt.pos[2] + Math.sin(a) * rad, 540 + rc() * 480, rc());
      }
    }

    // 2B. Subtle Translucent 3D Swirling Cosmic Dust Motes across Theia Black Hole Sector!
    if (this.sys.isBlackHoleSector) {
      const sp = this.sys.spawnPos || [0, 21500, 178500];
      for (let i = 0; i < 30; i++) {
        const a = (i / 30) * TAU + rc() * 0.4;
        const distR = 450 + rc() * 3200;
        const warmT = rc();
        this.spaceClouds.push({
          pos: [sp[0] + Math.cos(a) * distR, sp[1] + (rc() - 0.5) * 1400, sp[2] + Math.sin(a) * distR],
          radius: 260 + rc() * 340,
          col: [mix(0.18, 0.34, warmT), mix(0.10, 0.21, warmT), mix(0.03, 0.08, warmT)],
          seed: rc() * 200,
          isBhDust: true,
          swirlSpd: 26 + rc() * 44,
          inwardSpd: 14 + rc() * 28,
        });
      }
    }

    // 2C. Fractured Abandoned Station Wreckage Debris & Dust Clouds (System Erebus)
    if (this.sys.abandonedStation) {
      this._initAbandonedWreckage();
    }

    // 3. Hidden Deep-Space Condor Black Boxes along expanded cosmic lanes!
    for (const bb of this.sys.blackBoxes || []) {
      this.blackBoxes.push({
        ...bb,
        scanned: this.progress.scannedBoxes.includes(bb.id),
      });
    }
    this.storyHudState.foundBoxes = this.progress.scannedBoxes.length;

    // 4. Living Space Fleet & Silent Derelict "КОНДОР"!
    const stPos = this.sys.station ? this.sys.station.pos : null;
    const isCeto = this.sys.id === 'ceto';
    const condorPos = stPos ? [stPos[0] + 9500, stPos[1] - 400, stPos[2] + 11000] : [0, 0, 0];
    if (stPos) {
      if (isCeto && this.gameMode === 'story') {
        // The Silent Drifting Survey Cruiser "КОНДОР" (Act I centerpiece!)
        this.npcs.push({
          alive: true,
          id: 'condor_hulk',
          name: 'КРЕЙСЕР «КОНДОР» (ТИШИНА)',
          kind: 'freighter',
          faction: 'derelict',
          scale: 1.12,
          isStoryTarget: this.progress.storyStage === 'act1_approach',
          drifting: true,
          pos: condorPos,
          vel: [0, 0, 0],
          basis: yawPitchRoll(0.75, 0.14, 0.22),
          phase: 0,
        });
        // Eerie dark-indigo Swarm micro-dust pockets clinging to Condor's hull!
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU;
          this.spaceClouds.push({
            pos: [condorPos[0] + Math.cos(a) * 140, condorPos[1] + (i - 2.5) * 35, condorPos[2] + Math.sin(a) * 140],
            radius: 170,
            col: [0.22, 0.16, 0.34],
            seed: i * 19.3,
          });
        }
      }

      // Named Story Patrol Fleet (Story Mode only — Free Flight uses clean no-name ambientTraffic + world convoys!)
      if (this.gameMode === 'story') {
        this.npcs.push({
          alive: true,
          id: isCeto ? 'freighter_ceto' : 'freighter_kryon',
          name: isCeto ? 'БАРЖА «АВРОРА-4»' : 'ТРАНСПОРТ «НОРД-9»',
          kind: 'freighter',
          faction: 'ally',
          scale: 0.95,
          pos: [stPos[0] - 6200, stPos[1] + 520, stPos[2] + 7400],
          vel: [0, 0, 22],
          basis: yawPitchRoll(-0.6, 0, 0),
          angle: 2.3,
          orbitRad: 9200,
          orbitSpd: -0.006,
          heightOff: 520,
          phase: 1.5,
          fireCd: 0,
        });

        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * TAU + 0.4;
          const rad = 5400 + i * 1400;
          this.npcs.push({
            alive: true,
            id: `corvette_${i}`,
            name: `КАРАНТИН-0${i + 1}`,
            kind: 'corvette',
            faction: 'ally',
            scale: 1.0,
            pos: [stPos[0] + Math.cos(a) * rad, stPos[1] + (i - 1) * 420, stPos[2] + Math.sin(a) * rad],
            home: [...stPos],
            vel: [0, 0, 0],
            basis: yawPitchRoll(a, 0, 0),
            angle: a,
            orbitRad: rad,
            orbitSpd: (i % 2 === 0 ? 1 : -1) * (0.045 + i * 0.01),
            heightOff: (i - 1) * 420,
            phase: i * 2.1,
            fireCd: 0.9 + i * 0.3,
          });
        }

        for (let i = 0; i < 3; i++) {
          const belt = this.sys.belts.length ? this.sys.belts[i % this.sys.belts.length] : { pos: stPos };
          const anchor = i === 0 ? stPos : belt.pos;
          const rad = i === 0 ? 5200 : 2800 + i * 900;
          const a = i * 1.9;
          this.npcs.push({
            alive: true,
            id: `scout_${i}`,
            name: `ЗОНД-КАТЕР 0${i + 1}`,
            kind: 'scout',
            faction: 'neutral',
            scale: 1.4,
            pos: [anchor[0] + Math.cos(a) * rad, anchor[1] + (i - 1) * 280, anchor[2] + Math.sin(a) * rad],
            home: [...anchor],
            vel: [0, 0, 0],
            basis: yawPitchRoll(a, 0, 0),
            angle: a,
            orbitRad: rad,
            orbitSpd: (i % 2 === 0 ? 1 : -1) * (0.08 + i * 0.015),
            heightOff: (i - 1) * 280,
            phase: i * 1.7,
            strafeAmp: 220 + i * 60,
          });
        }
      }
    }

    // 4B. Lively Non-Interactive No-Name 3D Traffic (14-18 around stations, 6 around Venator!)
    this._initSpaceAmbientTraffic();

    // 4C. World Convoys (3-fighter V-formations) & Rare Cargo Transports along trade routes
    this._initWorldConvoys();

    // Act IV Climax: Swarm Anchor Carrier "НОСИТЕЛЬ ОМЕГА" in Kryon (Story mode only!)
    if (this.gameMode === 'story' && this.sys.id === 'kryon' && (this.progress.storyStage === 'act4_jump' || this.progress.storyStage === 'act4_core')) {
      this._spawnAct4Core();
    }

    if (resetPos) {
      this.ship.pos = [...this.sys.spawnPos];
      this.ship.vel = [0, 0, 28];
      let targetLook = [0, 0, 0];
      if (this.sys.isBlackHoleSector && this.sys.blackHole) {
        // Frame Venator Destroyer & colossal glowing Black Hole straight ahead on arrival!
        targetLook = this.sys.venator
          ? lerp3(this.sys.venator.pos, this.sys.blackHole.pos, 0.35)
          : this.sys.blackHole.pos;
      } else if (this.sys.abandonedStation) {
        targetLook = this.sys.abandonedStation.pos;
      } else if (this.gameMode === 'story' && isCeto && this.progress.storyStage === 'act1_approach') {
        targetLook = condorPos;
      } else if (this.sys.planets.length) {
        targetLook = this.sys.planets[0].pos;
      }
      this._orientShipToward(unit(sub(targetLook, this.ship.pos)), Y_AXIS);
      this.ship.cruiseOn = false;
      this.ship.cruise = 0;
      this.camLocalOff = [0, 3.65, -14.8];
    }

    if (this.gameMode === 'free' && this.encounters) {
      this.encounters.resetForSystem(this.sys);
    }

    this.speedLines = [];
    for (let i = 0; i < 68; i++) {
      this.speedLines.push({
        pos: add(this.ship.pos, [(r() - 0.5) * 260, (r() - 0.5) * 180, (r() - 0.5) * 260]),
        dir: [0, 0, 1],
        len: 4,
        width: 0.14,
        col: [0.75, 0.9, 1.0],
        alpha: 0,
        ringAng: (i / 68) * TAU + r() * 0.4,
        ringRad: 11 + r() * 26,
        warm: (i % 4) === 0,
      });
    }
  }

  _spawnAct4Core() {
    this.progress.storyStage = 'act4_core';
    saveProgress(this.progress);
    const st = this.sys.station.pos;
    const base = [st[0] - 14000, st[1] + 900, st[2] + 11000];
    this.boss = {
      alive: true,
      name: 'НОСИТЕЛЬ «ОМЕГА»',
      pos: [...base],
      home: [...base],
      vel: [0, 0, 0],
      basis: yawPitchRoll(Math.PI, 0, 0),
      hp: 440,
      maxHp: 440,
      fireCd: 1.55,
      phase: 0,
    };
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU;
      this._spawnDrone([base[0] + Math.cos(a) * 260, base[1] + 55, base[2] + Math.sin(a) * 260], base, true);
    }
    this.storyHudState.bossPct = 100;
    setTimeout(() => {
      if (this.screen === 'flight' && this.boss?.alive) {
        this.ui.pushRadio('keller', 'КОМ. КЕЛЛЕР', 'Носитель прямо по курсу, Роан! Разбей якорный корпус, пока Рой не синхронизировал маяк!', 6.2);
      }
    }, 900);
  }

  _spawnDrone(pos, home, isMissionRaider = false, enemyClass = 'raider') {
    const cls = ENEMY_CLASSES[enemyClass] || ENEMY_CLASSES.raider;
    const baseHp = this.gameMode === 'free'
      ? cls.hp
      : (isMissionRaider ? 72 : (this.sys.id === 'kryon' ? 102 : 80));
    const maxHp = this.gameMode === 'free' && this.sys.id === 'kryon' ? Math.round(baseHp * 1.15) : baseHp;
    const maxShield = this.gameMode === 'free' ? (cls.shield || 45) : 35;
    const drone = {
      alive: true,
      kind: cls.id,
      enemyClass: cls.id,
      archetype: cls.id,
      name: cls.name,
      scale: this.gameMode === 'free' ? cls.scale : 1.35,
      speed: this.gameMode === 'free' ? cls.speed : 118,
      fireRate: this.gameMode === 'free' ? cls.fireRate : 1.05,
      projDamage: this.gameMode === 'free' ? cls.damage : 12,
      projSpeed: this.gameMode === 'free' ? cls.projSpeed : 520,
      evasive: cls.evasive ?? 0.45,
      hasMissiles: !!cls.missiles,
      pos: [...pos],
      home: [...home],
      vel: [0, 0, 0],
      basis: yawPitchRoll(0, 0, 0),
      hp: maxHp,
      maxHp,
      shield: maxShield,
      maxShield,
      shieldRegen: cls.shieldRegen || 9,
      shieldDelay: 0,
      fireCd: 0.9 + Math.random() * 1.0,
      missileCd: 4.5 + Math.random() * 3.5,
      evadeTimer: 0,
      evadeCd: 0,
      evadeDir: Math.random() > 0.5 ? 1 : -1,
      flankSign: Math.random() > 0.5 ? 1 : -1,
      flankTimer: 2.5 + Math.random() * 2.5,
      role: cls.id,
      squadSlot: this.drones.length,
      aiPhase: 'approach',
      aiPhaseTimer: 1.4 + (this.drones.length % 4) * 0.35,
      telegraphTimer: 0,
      phase: Math.random() * TAU,
      isMissionRaider,
    };
    this.drones.push(drone);
    return drone;
  }

  _releaseInputs() {
    this.keys = {};
    this.fireHeld = false;
    this.mouseAim = [0, 0];
  }

  // -------------------------------------------------------------------------
  // Screen & Story Flow Actions
  // -------------------------------------------------------------------------
  startNewStory() {
    if (CAMPAIGN_LOCKED) return;
    this._releaseInputs();
    this.gameMode = 'story';
    this.progress = createFreshProgress();
    saveProgress(this.progress);
    this.ship = this._makeShipState();
    this.shipAlive = true;
    this.deathTimer = 0;
    this.missilesReady = SHIP_SPEC.maxMissiles;
    this.cameraMode = this.settings.defaultView;
    this._loadSystem('ceto', true);

    this._playCutscene('prologue', () => {
      this._enterFlightFromCutscene('АКТ I: ПОДОЙДИТЕ К «КОНДОРУ» И НАЖМИТЕ [V] СКАНЕР');
      this.ui.pushRadio('ariadne', 'АРИАДНА', 'Крейсер «Кондор» дрейфует в четырёх километрах по курсу. Сблизьтесь и дайте импульс сканера [V].', 6.2);
    });
  }

  _hasDiscoveredSystem(sysId) {
    if (this.gameMode !== 'free' || !sysId) return true;
    const list = this.freeProgress?.discoveredSystems;
    if (!Array.isArray(list)) return sysId === 'aetheris';
    return list.includes(sysId);
  }

  _markSystemDiscovered(sysId) {
    if (this.gameMode !== 'free' || !sysId) return;
    if (!Array.isArray(this.freeProgress.discoveredSystems)) {
      this.freeProgress.discoveredSystems = ['aetheris'];
    }
    if (!this.freeProgress.discoveredSystems.includes(sysId)) {
      this.freeProgress.discoveredSystems.push(sysId);
      saveFreeProgress(this.freeProgress);
    }
  }

  startFreeFlight() {
    this.transitions?.cancel?.({ silent: true, skipDomReset: true });
    this._releaseInputs();
    this.warping = false;
    this.warpTimer = 0;
    this.warpTargetId = null;
    this.warpSwapped = false;
    this.warpBurstPlayed = false;
    this.warpCharge = 0;
    this.warpAmount = 0;
    this.warpExit = 0;
    this.flash = 0;
    this.damageFlash = 0;
    this.swarmGlitch = 0;
    this.ui.setWarpBanner(false);
    this.gameMode = 'free';
    this.freeProgress = loadFreeProgress();
    ensureCargoSlots(this.freeProgress);
    const stats = this.getActiveShipStats();
    this.ship = this._makeShipState();
    this.shipAlive = true;
    this.deathTimer = 0;
    this.missilesReady = stats.maxMissiles;
    resetCombatState(this.combatState);
    this.combatFxBursts.length = 0;
    this.ui.clearCombatHud?.();
    this.cameraMode = this.settings.defaultView;
    this._loadSystem('aetheris', true);
    this.screen = 'flight';
    this.sectorBannerTimer = 4.2;
    this.lastFrame = 0;
    this.audio.setPaused(false);
    this.transitions?.syncDomCleanup?.(this.ui, this.screen, this.tacticalReturnTo, () => this._releaseInputs());
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    this.ui.showToast(`${stats.name} · СИСТЕМА ЭТЕРИС`, 2.6);
  }

  continueGame() {
    if (CAMPAIGN_LOCKED) return;
    this._releaseInputs();
    this.gameMode = 'story';
    this.progress = loadProgress();
    this.ship = this._makeShipState();
    this.shipAlive = true;
    this.deathTimer = 0;
    this.missilesReady = SHIP_SPEC.maxMissiles;
    this._loadSystem(this.progress.systemId, true);
    this.cameraMode = this.settings.defaultView;
    this.screen = 'flight';
    this.lastFrame = 0;
    this.audio.setPaused(false);
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    this.ui.showToast(`ЗАГРУЖЕНА ${this.sys.name}`);
  }

  _playCutscene(sceneId, onDone) {
    this._releaseInputs();
    this.screen = 'cutscene';
    this.audio.setPaused(true);
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    this.ui.startCutscene(sceneId, onDone);
  }

  _enterFlightFromCutscene(toastText = '') {
    this._releaseInputs();
    this.screen = 'flight';
    this.lastFrame = 0;
    this.audio.setPaused(false);
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    if (toastText) this.ui.showToast(toastText, 3.8);
  }

  openTactical(tab = 'settings', returnTo = 'flight') {
    this._releaseInputs();
    this.exitPointerLock();
    const safeTab = tab === 'map' ? 'settings' : tab;
    this.tacticalReturnTo = returnTo;
    this.screen = 'tactical';
    this.audio.setPaused(true);
    document.getElementById('tacTabs').select(safeTab, false);
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    if (safeTab === 'archive') this.ui.renderArchive();
    else if (safeTab === 'settings') this.ui.updateTelemetry(true);
  }

  closeTactical() {
    if (this.screen !== 'tactical') return;
    this._releaseInputs();
    this.screen = this.tacticalReturnTo === 'start' ? 'start' : 'flight';
    this.lastFrame = 0;
    this.audio.setPaused(this.screen !== 'flight');
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
  }

  openAirPort() {
    if (!this.airPort || !this.shipAlive || this.mode !== 'surface') return;
    this.transitions?.cancel?.({ silent: true, skipDomReset: true });
    this._releaseInputs();
    this.exitPointerLock();
    this.screen = 'port';
    this.audio.setPaused(true);
    const stats = this.getActiveShipStats();
    this.ship.shield = stats.maxShield;
    this.reentryHeat = 0;
    this.audio.playPickup();
    this.transitions?.syncDomCleanup?.(this.ui, this.screen, this.tacticalReturnTo, () => this._releaseInputs());
    this.ui.renderAirPort();
  }

  closeAirPort(opts = {}) {
    if (this.screen !== 'port') return;
    this._releaseInputs();
    this.screen = 'flight';
    this.lastFrame = 0;
    this.audio.setPaused(false);
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
    if (opts?.animate && this.transitions) {
      this.transitions.start('dock_exit', {
        duration: 0.85,
        initialFade: 0.72,
        captionTitle: 'ВОЗДУШНЫЙ ПОРТ «АЭРОС»',
        captionSub: 'ОТСТЫКОВКА · ВЫХОД В ПОЛЁТ',
      });
    } else {
      this.ui.showToast('ОТСТЫКОВКА ОТ ПОРТА «АЭРОС»', 2.2);
    }
  }

  buyTradeGood(goodId) {
    const res = buyTradeGood(this.freeProgress, goodId, this.time, this.sys.id, 1);
    if (res.ok) {
      this.audio.playPickup();
      this.ui.showToast(`КУПЛЕНО: ${res.good.name} (-${res.price} КР)`, 2.0);
    } else {
      this.audio.playUi('back');
      this.ui.showToast(res.reason, 2.2);
    }
    return res;
  }

  sellTradeGood(goodId) {
    const res = sellTradeGood(this.freeProgress, goodId, this.time, this.sys.id, 1);
    if (res.ok) {
      this.audio.playPickup();
      this.ui.showToast(`ПРОДАНО: ${res.good.name} (+${res.revenue} КР)`, 2.0);
    } else {
      this.audio.playUi('back');
      this.ui.showToast(res.reason, 2.2);
    }
    return res;
  }

  repairAtAirPort() {
    const res = repairAndRearmShip(this);
    if (res.ok) {
      this.audio.playPickup();
      this.ui.showToast(`КОРАБЛЬ ОБСЛУЖЕН (-${res.cost} КР)`, 2.2);
    } else {
      this.audio.playUi('back');
      this.ui.showToast(res.reason, 2.2);
    }
    return res;
  }

  buyPortUpgrade(upgradeId) {
    const res = buyPortUpgrade(this, upgradeId);
    if (res.ok) {
      this.audio.playPickup();
      this.ui.showToast(`МОДУЛЬ УЛУЧШЕН: ${res.def.name} УР.${res.newLevel}`, 2.4);
    } else {
      this.audio.playUi('back');
      this.ui.showToast(res.reason, 2.2);
    }
    return res;
  }

  returnToStart() {
    this.transitions?.cancel?.({ silent: true, skipDomReset: true });
    this._releaseInputs();
    this.exitPointerLock();
    this.map3d?.closeImmediate();
    this.hangar?.closeImmediate?.();
    this.warping = false;
    this.warpTimer = 0;
    this.warpTargetId = null;
    this.warpSwapped = false;
    this.warpBurstPlayed = false;
    this.warpCharge = 0;
    this.warpAmount = 0;
    this.warpExit = 0;
    this.flash = 0;
    this.damageFlash = 0;
    this.swarmGlitch = 0;
    this.ui.setWarpBanner(false);
    this.screen = 'start';
    this.shipAlive = true;
    this.deathTimer = 0;
    resetCombatState(this.combatState);
    this.combatFxBursts.length = 0;
    this.ui.clearCombatHud?.();
    this.audio.setPaused(true);
    if (this.mode === 'surface' || this.entryState !== 'none') {
      this._loadSystem(this.sys.id, true);
    }
    this.transitions?.syncDomCleanup?.(this.ui, this.screen, this.tacticalReturnTo, () => this._releaseInputs());
  }

  respawnAtStation() {
    this.transitions?.cancel?.({ silent: true, skipDomReset: true });
    this.warping = false;
    this.warpTimer = 0;
    this.warpTargetId = null;
    this.warpSwapped = false;
    this.warpBurstPlayed = false;
    this.warpCharge = 0;
    this.warpAmount = 0;
    this.warpExit = 0;
    this.flash = 0;
    this.damageFlash = 0;
    this.swarmGlitch = 0;
    this.ui.setWarpBanner(false);
    this.ship = this._makeShipState();
    this.shipAlive = true;
    this.deathTimer = 0;
    this.missilesReady = this.getActiveShipStats().maxMissiles;
    resetCombatState(this.combatState);
    this.combatFxBursts.length = 0;
    this.ui.clearCombatHud?.();
    this._loadSystem(this.sys.id, true);
    this.screen = 'flight';
    this.audio.setPaused(false);
    this.transitions?.syncDomCleanup?.(this.ui, this.screen, this.tacticalReturnTo, () => this._releaseInputs());
    this.ui.showToast(`ВОЗВРАЩЕНИЕ НА ОРБИТУ · ${this.sys.station?.name || this.sys.name}`);
  }

  // Settings actions
  setQuality(val) {
    this.settings.quality = VALID_QUALITIES.includes(String(val)) ? String(val) : 'auto';
    saveSettings(this.settings);
    this.renderer.setQualityMode(this.settings.quality);
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
    this._renderCurrent();
    this.ui.updateTelemetry(true);
  }

  setRenderMode(val) {
    this.settings.renderMode = ['bayer4', 'bayer8', 'yliluoma', 'knoll'].includes(val) ? val : 'bayer4';
    saveSettings(this.settings);
    this.renderer.setRenderStyle(this.settings.renderMode, this.settings.paletteId);
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
    this._renderCurrent();
    this.ui.updateTelemetry(true);
  }

  setPalette(val) {
    this.settings.paletteId = ['aetherion32', 'dos24', 'pico16', 'amber8'].includes(val) ? val : 'aetherion32';
    saveSettings(this.settings);
    this.renderer.setRenderStyle(this.settings.renderMode, this.settings.paletteId);
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
    this._renderCurrent();
    this.ui.updateTelemetry(true);
  }

  setTelemetryVisible(on) {
    this.settings.telemetry = on;
    saveSettings(this.settings);
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
  }

  toggleSound(force = null) {
    this.audio.toggle(force);
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
  }

  setVolume(val, persist) {
    this.settings.volume = val;
    this.audio.setVolume(val);
    if (persist) saveSettings(this.settings);
  }

  setDefaultCamera(idx) {
    this.settings.defaultView = idx;
    this.cameraMode = idx;
    saveSettings(this.settings);
    if (this.screen !== 'flight') this._renderCurrent();
  }

  setCockpitFov(val, persist = true) {
    const fov = clamp(Math.round(Number(val) || 82), 60, 110);
    this.settings.cockpitFov = fov;
    if (persist) saveSettings(this.settings);
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
    if (this.screen === 'flight' && this.cameraMode === 1) {
      this.ui.showToast(`ОБЗОР КАБИНЫ (FOV): ${fov}°`, 1.4);
    } else if (this.screen !== 'flight') {
      this._renderCurrent();
    }
  }

  resetSettings() {
    this.settings = { ...DEFAULT_SETTINGS };
    saveSettings(this.settings);
    this.renderer.setQualityMode(this.settings.quality);
    this.renderer.setRenderStyle(this.settings.renderMode, this.settings.paletteId);
    this.audio.setVolume(this.settings.volume);
    this.cameraMode = this.settings.defaultView;
    this.ui.syncSettingsUI(this.settings, this.audio.muted);
    this._renderCurrent();
    this.ui.updateTelemetry(true);
  }

  cycleCamera(idx = null) {
    this.cameraMode = idx === null ? (this.cameraMode + 1) % 3 : clamp(idx, 0, 2);
    this.audio.playUi('tab');
  }

  // 3-Phase Gravitational Hyperjump
  triggerHyperjump(targetSysId = null, opts = {}) {
    if (this.mode !== 'space' || this.warping || this.entryState !== 'none' || !this.shipAlive) return;
    if (this.transitions?.active && !opts?.fromTransition) return;
    const fallbackId = ['aetheris', 'ceto', 'kryon', 'erebus', 'theia'].find((id) => id !== this.sys.id) || 'ceto';
    const targetId = targetSysId && SYSTEMS[targetSysId] && targetSysId !== this.sys.id ? targetSysId : fallbackId;
    // Start preloading destination sector GLBs immediately during the hyperjump sequence!
    this.renderer.ensureSystemAssets?.(SYSTEMS[targetId]);
    this.ship.cruiseOn = false;
    this.cruiseTarget = null;
    this.screen = 'flight';
    this.audio.setPaused(false);
    this.ui.syncOverlays(this.screen, this.tacticalReturnTo);

    const beginWarp = () => {
      this.warpTargetId = targetId;
      this.warping = true;
      this.warpTimer = 0;
      this.warpSwapped = false;
      this.warpBurstPlayed = false;
      this.warpCharge = 0;
      this.warpAmount = 0;
      this.warpExit = 0;
      this.audio.playHyperdrive();
      this.ui.setWarpBanner(true, SYSTEMS[targetId].name, 0, 'ФАЗА 1/3 · ГРАВИТАЦИОННАЯ ЗАРЯДКА');
    };

    if (!opts?.fromTransition && !opts?.skipOut && this.transitions) {
      this.transitions.start('hyperjump_out', {
        targetSysId: targetId,
        targetName: SYSTEMS[targetId].name,
        duration: 0.95,
        onComplete: ({ skipped }) => {
          if (!skipped) beginWarp();
        },
      });
      return;
    }
    beginWarp();
  }

  // -------------------------------------------------------------------------
  // Pulse Telemetry Scanner [V] / Middle-Click (Condor, Aerial Buoys, Black Boxes!)
  // -------------------------------------------------------------------------
  _triggerScanner() {
    if (this.scanCd > 0 || !this.shipAlive || this.warping) return;
    this.scanCd = 2.6;
    this.audio.playScanPulse();
    // Expanding luminous 3D cyan volumetric scanner ring!
    this._puff(PT.SCAN, this.ship.pos, 18, [0, 0, 0], 420, 1.35);

    let foundAnything = false;

    if (this.mode === 'space') {
      // 1. Act I: Scan Silent Derelict Cruiser "КОНДОР" (Story mode)
      if (this.gameMode === 'story' && this.progress.storyStage === 'act1_approach') {
        const condor = this.npcs.find((n) => n.id === 'condor_hulk');
        if (condor && len(sub(condor.pos, this.ship.pos)) < 1650) {
          foundAnything = true;
          condor.isStoryTarget = false;
          this.progress.storyStage = 'act1_defend';
          this.storyHudState.kills = 0;
          this.storyHudState.total = 4;
          saveProgress(this.progress);
          this._unlockArchiveLog('log_condor');
          this.swarmGlitch = 0.92;
          this.audio.playSwarmStatic();
          for (let i = 0; i < 4; i++) {
            const a = (i / 4) * TAU + 0.35;
            this._spawnDrone(add(condor.pos, [Math.cos(a) * 320, (i - 1.5) * 65, Math.sin(a) * 320]), condor.pos, true);
          }
          this.ui.showInflightPrompt(INFLIGHT_PROMPTS.after_condor_scan);
        }
      }

      // 2. Hidden Deep-Space Black Boxes!
      for (const bb of this.blackBoxes) {
        if (bb.scanned) continue;
        if (len(sub(bb.pos, this.ship.pos)) < 1550) {
          bb.scanned = true;
          foundAnything = true;
          if (this.progress.scannedBoxes && !this.progress.scannedBoxes.includes(bb.id)) {
            this.progress.scannedBoxes.push(bb.id);
          }
          if (bb.logId) this._unlockArchiveLog(bb.logId);
          else this.ui.showToast(`СКАНЕР: ЗАПИСЬ ПОЛУЧЕНА · ${bb.name}`, 2.6);
          if (bb.isEncounterTarget) {
            const stats = this.getActiveShipStats();
            this.ship.shield = stats.maxShield;
            this.ship.armor = Math.min(stats.maxArmor, this.ship.armor + 35);
            this.ship.hull = Math.min(stats.maxHull, this.ship.hull + 35);
            this.ui.showToast('НАНИТЫ РЕМОНТА И ТЕЛЕМЕТРИЯ ЗАГРУЖЕНА!', 3.2);
          }
          this.swarmGlitch = Math.max(this.swarmGlitch, 0.45);
          this.audio.playSwarmStatic();
        }
      }

      // 2.5. Rare Cargo Transports (scan [V] to intercept rare cargo directly into hold!)
      for (const tr of this.worldTransports) {
        if (!tr.alive || tr.scanned) continue;
        if (len(sub(tr.pos, this.ship.pos)) < 2200) {
          tr.scanned = true;
          foundAnything = true;
          this._grantLootCargo(tr.lootGoodId || 'stormcore', 180, 'СКАНЕР ТРАНСПОРТА');
          for (const dr of this.drones) {
            if (dr.alive && dr.convoyId && dr.convoyId === tr.convoyId) {
              const conv = this.worldConvoys.find((c) => c.id === tr.convoyId);
              if (conv) conv.engaged = true;
            }
          }
          this.audio.playPickup();
          break;
        }
      }
    } else if (this.mode === 'surface') {
      // 3. Planetary Suspended Aerial Telemetry Buoys!
      for (const b of this.aeroBuoys) {
        if (b.scanned) continue;
        const rel = this.wrapSurfaceRel(b.pos);
        if (len(rel) < 420) {
          this._syncAeroBuoy(b);
          foundAnything = true;
        }
      }
    }

    if (!foundAnything) {
      this.ui.showToast('СКАНЕР: ЧИСТЫЙ ЭФИР (ПОДОЙДИТЕ БЛИЖЕ К СИГНАЛУ)', 1.8);
    }
  }

  _syncAeroBuoy(b) {
    if (b.scanned) return;
    b.scanned = true;
    this.audio.playPickup();
    this._puff(PT.SCAN, add(this.cam.pos, this.wrapSurfaceRel(b.pos)), 16, [0, 0, 0], 180, 0.95);
    this.swarmGlitch = Math.max(this.swarmGlitch, 0.65);
    this.audio.playSwarmStatic();
    this.ui.showToast(`ДАННЫЕ СНЯТЫ: ${b.name}`, 2.6);

    const synced = this.aeroBuoys.filter((x) => x.scanned).length;
    this.storyHudState.buoys = synced;

    if (this.progress.storyStage === 'act2_buoys' && synced === 1 && !this.progress.answeredPrompts.includes('verdant_glitch')) {
      this.ui.showInflightPrompt(INFLIGHT_PROMPTS.verdant_glitch);
    }
  }

  _bindInputs() {
    const appEl = document.getElementById('app');
    const isUi = (e) => !!e.target.closest?.('button,es-overlay,es-button,es-select,es-toggle,es-slider,es-tabs,.hud-tr,#radioFeed,#cutsceneOverlay,#map3dOverlay,#introOverlay');

    appEl.addEventListener('contextmenu', (e) => e.preventDefault());

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      appEl.classList.toggle('pointer-locked', this.pointerLocked && this.screen === 'flight');
      if (!this.pointerLocked) this.fireHeld = false;
    });

    window.addEventListener('pointermove', (e) => {
      if (this.screen !== 'flight' || this.warping || !this.shipAlive) return;
      if (this.transitions?.active && this.transitions.lockedInputs) return;
      // 360° Free-Orbit Cruise Camera: mouse freely orbits around the S-swaying starfighter!
      const inCruiseOrbit = this.mode === 'space' && this.ship.cruiseOn && this.entryState === 'none';
      if (inCruiseOrbit) {
        let dx = 0, dy = 0;
        if (this.pointerLocked) {
          dx = e.movementX || 0;
          dy = e.movementY || 0;
        } else if (this.cruiseCam.lastPtr) {
          dx = e.clientX - this.cruiseCam.lastPtr[0];
          dy = e.clientY - this.cruiseCam.lastPtr[1];
        }
        this.cruiseCam.lastPtr = [e.clientX, e.clientY];
        this.cruiseCam.targetAzim -= dx * 0.0058;
        this.cruiseCam.targetElev = clamp(this.cruiseCam.targetElev + dy * 0.0048, -1.12, 1.24);
        return;
      }
      this.cruiseCam.lastPtr = null;
      if (this.pointerLocked) {
        // Smooth EVERSPACE-2 virtual steering cursor inside Pointer Lock (NEVER escapes browser tabs!)
        const sens = 1.0 / Math.max(240, Math.min(window.innerWidth, window.innerHeight) * 0.42);
        let nx = this.mouseAim[0] + (e.movementX || 0) * sens;
        let ny = this.mouseAim[1] - (e.movementY || 0) * sens;
        const mag = Math.hypot(nx, ny);
        if (mag > 1.0) { nx /= mag; ny /= mag; }
        this.mouseAim = [nx, ny];
      } else {
        const nx = clamp((e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, -1, 1);
        const ny = clamp(1 - (e.clientY / Math.max(1, window.innerHeight)) * 2, -1, 1);
        this.mouseAim = [nx, ny];
      }
    });

    appEl.addEventListener('wheel', (e) => {
      if (this.screen !== 'flight' || this.entryState !== 'none') return;
      if (this.mode === 'space' && this.ship.cruiseOn) {
        e.preventDefault();
        this.cruiseCam.targetDist = clamp(this.cruiseCam.targetDist + clamp(e.deltaY * 0.015, -3.5, 3.5), 10.5, 34.0);
        return;
      }
      if (this.cameraMode === 1 && !isUi(e)) {
        e.preventDefault();
        const delta = e.deltaY > 0 ? 4 : -4;
        this.setCockpitFov((this.settings.cockpitFov ?? 82) + delta, true);
      }
    }, { passive: false });

    const retryBtn = document.getElementById('introRetryBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const errEl = document.getElementById('introError');
        if (errEl) errEl.hidden = true;
        retryBtn.hidden = true;
        if (typeof this.renderer.retryAllAssets === 'function') {
          this.renderer.retryAllAssets();
        }
      });
    }

    appEl.addEventListener('mousedown', (e) => {
      if (this.screen === 'intro') {
        if (this.renderer.allAssetsReady) this.skipIntro();
        return;
      }
      if (this.screen !== 'flight' || this.warping || !this.shipAlive || isUi(e)) return;
      if (this.transitions?.active && this.transitions.lockedInputs) return;
      e.preventDefault();
      if (!this.pointerLocked) this.requestPointerLock();
      if (e.button === 0) {
        this.fireHeld = true;
        this._firePrimary();
      } else if (e.button === 1) {
        this._triggerScanner();
      } else if (e.button === 2) {
        this._fireMissile();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.fireHeld = false;
    });

    window.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.code;

      if (this.screen === 'intro') {
        if (!e.repeat && (k === 'Space' || k === 'Enter' || k === 'Escape')) {
          e.preventDefault();
          if (this.renderer.allAssetsReady) this.skipIntro();
        }
        return;
      }

      if (this.screen === 'map3d') {
        this.map3d.handleKeyDown(e);
        return;
      }

      if (this.screen === 'hangar') {
        if (!e.repeat && k === 'Escape') {
          e.preventDefault();
          this.hangar.launch();
        }
        return;
      }

      if (this.screen === 'cutscene') {
        if (!e.repeat) {
          if (k === 'Space' || k === 'Enter') { e.preventDefault(); this.ui.advanceCutscene(); }
          else if (k === 'Escape') { e.preventDefault(); this.ui.skipCutscene(); }
          else if (k === 'Digit1') this.ui.selectCutsceneChoice(0);
          else if (k === 'Digit2') this.ui.selectCutsceneChoice(1);
          else if (k === 'Digit3') this.ui.selectCutsceneChoice(2);
        }
        return;
      }

      if (this.screen === 'flight' && this.transitions?.active) {
        if (!e.repeat && this.transitions.skippable && (k === 'Escape' || k === 'Space')) {
          e.preventDefault();
          this.transitions.skip();
          return;
        }
        if (this.transitions.lockedInputs) {
          if (k === 'Tab' || k === 'Space' || k === 'Escape' || k === 'KeyF' || k === 'KeyM') {
            e.preventDefault();
          }
          return;
        }
      }

      if (k === 'KeyM' && !e.repeat) {
        if (this.screen === 'tactical') {
          e.preventDefault();
          this.closeTactical();
          if (this.screen === 'flight') this.map3d.open();
          return;
        }
        if (this.screen === 'flight') {
          e.preventDefault();
          this.map3d.open();
          return;
        }
        if (this.screen === 'start') {
          e.preventDefault();
          this.toggleSound();
          return;
        }
      }

      if (k === 'Escape' && !e.repeat) {
        e.preventDefault();
        if (this.screen === 'port') {
          if (window.ESUI) window.ESUI.playSound('back');
          this.closeAirPort({ animate: true });
        } else if (this.screen === 'tactical') {
          if (window.ESUI) window.ESUI.playSound('back');
          this.closeTactical();
        } else if (this.screen === 'flight' && !this.warping && this.shipAlive) {
          this.openTactical('settings', 'flight');
        }
        return;
      }

      if (this.screen === 'start' && k === 'Enter' && !e.repeat && !isUi(e)) {
        e.preventDefault();
        this.startFreeFlight();
        return;
      }

      if (this.screen === 'dead' && k === 'Enter' && !e.repeat) {
        e.preventDefault();
        this.respawnAtStation();
        return;
      }

      if (this.screen === 'tactical') {
        if (k === 'Tab' && !e.repeat) {
          e.preventDefault();
          this.closeTactical();
          if (this.screen === 'flight') this.map3d.open();
        } else if (k === 'KeyJ' && !e.repeat) {
          e.preventDefault();
          const tabs = document.getElementById('tacTabs');
          if (tabs.value === 'archive') this.closeTactical();
          else { tabs.value = 'archive'; this.ui.renderArchive(); }
        } else if (k === 'KeyP' && !e.repeat) {
          e.preventDefault();
          const tabs = document.getElementById('tacTabs');
          if (tabs.value === 'settings') this.closeTactical();
          else { tabs.value = 'settings'; this.ui.updateTelemetry(true); }
        }
        if (k === 'KeyR' && !e.repeat && document.getElementById('tacTabs').value === 'settings' && document.activeElement?.tagName !== 'INPUT') {
          e.preventDefault();
          this.resetSettings();
        }
        return;
      }

      if (this.screen !== 'flight' || this.warping || !this.shipAlive) return;

      this.keys[k] = true;
      if (e.repeat) return;

      // In-flight Branching Radio Replies take priority on 1/2/3 when active!
      if (this.ui.activePrompt && (k === 'Digit1' || k === 'Digit2' || k === 'Digit3')) {
        e.preventDefault();
        const idx = k === 'Digit1' ? 0 : k === 'Digit2' ? 1 : 2;
        if (this.ui.answerInflightPrompt(idx)) return;
      }

      if (k === 'Tab') { e.preventDefault(); this.map3d.open(); }
      else if (k === 'KeyJ') { e.preventDefault(); this.openTactical('archive', 'flight'); }
      else if (k === 'KeyP') { e.preventDefault(); this.openTactical('settings', 'flight'); }
      else if (k === 'KeyV') { e.preventDefault(); this._triggerScanner(); }
      else if (k === 'KeyT') { e.preventDefault(); this.cycleLockedEnemy(); }
      else if (k === 'KeyF') {
        e.preventDefault();
        if (this.transitions?.active) return;
        if (this.mode === 'surface' && this.nearAirPort && this.airPort) {
          if (this.transitions) {
            this.transitions.start('air_port_approach', {
              airPort: this.airPort,
              duration: 0.95,
              onComplete: ({ skipped }) => {
                if (!skipped) this.openAirPort();
              },
            });
          } else {
            this.openAirPort();
          }
        } else if (this.mode === 'space' && this.entryState === 'none' && this.nearStation && this.nearStationObj) {
          const stObj = this.nearStationObj;
          if (this.transitions) {
            this.renderer.ensureHangarLoaded?.();
            this.transitions.start('dock_approach', {
              stationObj: stObj,
              duration: 0.85,
              onComplete: ({ skipped }) => {
                if (!skipped) this.hangar.open(false, stObj, { fromTransition: true });
              },
            });
          } else {
            this.hangar.open(false, stObj);
          }
        } else if (this.mode === 'space' && this.entryState === 'none' && this.orbitalCandidatePlanet) {
          this._beginVoluntaryEntry(this.orbitalCandidatePlanet);
        } else {
          this._firePrimary();
        }
      } else if (k === 'KeyC') {
        if (this.mode === 'space' && this.entryState === 'none') {
          if (this.pendingCruiseEvent) {
            this._dropIntoCruiseEvent();
          } else if (this.ship.cruiseOn) {
            this.ship.cruiseOn = false;
            this.cruiseTarget = null;
            this.starAvoiding = false;
            this.audio.playUi('toggle');
            this.ui.showToast('КРУИЗ ОТКЛЮЧЁН', 1.6);
          } else {
            this.engageLockedCruise(this.gazeLockedTarget || null);
          }
        }
      } else if (k === 'Space') { e.preventDefault(); this.cycleCamera(); }
      else if (k === 'Digit1') this.cycleCamera(0);
      else if (k === 'Digit2') this.cycleCamera(1);
      else if (k === 'Digit3') this.cycleCamera(2);
      else if (k === 'BracketLeft' && this.cameraMode === 1) {
        e.preventDefault();
        this.setCockpitFov((this.settings.cockpitFov ?? 82) - 4, true);
      } else if (k === 'BracketRight' && this.cameraMode === 1) {
        e.preventDefault();
        this.setCockpitFov((this.settings.cockpitFov ?? 82) + 4, true);
      } else if (k === 'KeyR') {
        if (this.ship.rollTimer >= 0.85) {
          this.ship.rollTimer = 0;
          this.ship.rollDir = this.mouseAim[0] < 0 ? -1 : 1;
          this.audio.playUi('tab');
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys[e.code] = false;
      this.map3d?.handleKeyUp(e);
    });
    window.addEventListener('blur', () => {
      this._releaseInputs();
      this.exitPointerLock();
    });
  }

  // Real heliocentric sky alignment: project true sibling planet directions into planetary sky!
  getAlignedSkyPlanets() {
    if (!this.activePlanet || !this.sys?.planets?.length) return [];
    const cur = this.activePlanet;
    const yaw = this.planetSkyYaw || 0;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const items = [];
    for (const p of this.sys.planets) {
      if (p.id === cur.id) continue;
      const rel = sub(p.pos, cur.pos);
      const d = len(rel);
      if (d < 10) continue;
      const u = mul(rel, 1 / d);
      // Rotate horizontal space direction into planet local sky frame, gently lifting low ecliptic bodies
      const rx = u[0] * cy + u[2] * sy;
      const rz = -u[0] * sy + u[2] * cy;
      const elev = clamp(u[1] * 1.4 + 0.28, 0.14, 0.72);
      const hScale = Math.sqrt(Math.max(0.05, 1 - elev * elev)) / Math.max(0.001, Math.hypot(rx, rz));
      const dir = unit([rx * hScale, elev, rz * hScale]);
      // Realistic apparent angular radius matching actual space size when emerging into orbit!
      const angRad = clamp(Math.atan2(p.radius, Math.max(24000, d)) * 1.35, 0.022, 0.056);
      items.push({ planet: p, dir, rad: angRad, dist: d });
    }
    items.sort((a, b) => a.dist - b.dist);
    return items.slice(0, 3);
  }

  // -------------------------------------------------------------------------
  // Voluntary Orbital Entry (6s Nose-Down Cloud Plunge!) & 5s Smooth Orbit Dissolve!
  // -------------------------------------------------------------------------
  _beginVoluntaryEntry(planet) {
    this.entryState = 'descending';
    this.entryPlanet = planet;
    this.activePlanet = planet;
    this.orbitalCandidatePlanet = null;
    this.pendingCruiseEvent = null;
    this.entryStartDist = Math.max(planet.radius + 520, len(sub(this.ship.pos, planet.pos)));
    this.entryTimer = 0;
    this.entryDuration = 6.2; // Longer 6-second cinematic atmospheric entry!
    this.ship.cruiseOn = false;
    this.cruiseTarget = null;
    this._prewarmPlanet(planet);
    this.ui.showToast(`ВХОД В АТМОСФЕРУ: ${planet.name}`, 2.6);
  }

  wrapSurfaceRel(worldPos) {
    let dx = worldPos[0] - this.cam.pos[0];
    let dz = worldPos[2] - this.cam.pos[2];
    dx -= Math.round(dx / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE;
    dz -= Math.round(dz / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE;
    return [dx, worldPos[1] - this.cam.pos[1], dz];
  }

  _prewarmPlanet(planet) {
    if (planet?.airPort) this.renderer.ensureLazyGlb?.('stationNimbus');
    if (this.planetCache.has(planet.id)) return this.planetCache.get(planet.id);
    const promise = generatePlanetSurface(planet, this.sys.sunDir).then((raw) => {
      this.planetCache.set(planet.id, raw);
      return raw;
    });
    this.planetCache.set(planet.id, promise);
    return promise;
  }

  _enterPlanetSurface(planet, data) {
    this.mode = 'surface';
    this.activePlanet = planet;
    this.planetData = data;
    this.entryState = 'none';
    this.entryPlanet = null;
    this.entryTimer = 0;
    this.entryPhaseText = '';
    this.orbitalCandidatePlanet = null;
    this.renderer.uploadPlanetData(data);

    // Compute real sky azimuth alignment offset so sun & neighbor planets match true heliocentric orbit!
    const starToPlanet = this.sys.star ? sub(this.sys.star.pos, planet.pos) : this.sys.sunDir;
    const realSunAz = Math.atan2(starToPlanet[0], starToPlanet[2]);
    const localSunAz = Math.atan2(data.sunAz[0], data.sunAz[1]);
    this.planetSkyYaw = localSunAz - realSunAz;

    // Cinematic nose-down cloud breakout: burst downward through dense clouds looking AT the ground/ocean!
    let startX = PLANET_WORLD_SIZE * 0.5;
    let startZ = PLANET_WORLD_SIZE * 0.5;
    let startY = 960;
    let initFwd = unit([0.32, -0.54, 0.78]); // Steep ~33° nose-down dive into landscape!
    let initSpd = 162;

    this.airPort = planet.airPort
      ? { ...planet.airPort, pos: [...planet.airPort.pos] }
      : null;
    this.nearAirPort = false;
    this.exitPhaseText = '';
    this.exitAscentProgress = 0;
    this.orbitCloudFade = 0;
    this.surfaceBlasts = [];
    this.landingBreakoutTimer = 2.6;

    if (planet.biome === 'cloud' && this.airPort) {
      startY = 840;
      startX = this.airPort.pos[0] - 460;
      startZ = this.airPort.pos[2] - 820;
      initFwd = unit(sub(this.airPort.pos, [startX, startY, startZ]));
      initSpd = 148;
    } else if (planet.biome === 'canyon' && data.spawnHint) {
      const h = data.spawnHint.hdg;
      startX = data.spawnHint.x - Math.sin(h) * 440;
      startZ = data.spawnHint.z - Math.cos(h) * 440;
      startY = 940;
      initFwd = unit([Math.sin(h) * 0.84, -0.54, Math.cos(h) * 0.84]);
      initSpd = 164;
    } else if (planet.biome === 'alpine') {
      startY = 980;
      initFwd = unit([0.32, -0.54, 0.78]);
      initSpd = 160;
    } else if (planet.biome === 'storm') {
      startY = 890;
      initFwd = unit([0.32, -0.54, 0.78]);
      initSpd = 162;
    }
    this.stormLightning = 0;
    this.stormLightningTimer = 2.6;
    this.sprayTick = 0;

    this.ship.pos = [startX, startY, startZ];
    this._orientShipToward(initFwd, Y_AXIS);
    this.ship.vel = mul(initFwd, initSpd);
    this.ship.throttle = 0.62;
    this.ship.cruiseOn = false;
    this.ship.cruise = 0;
    this.cruiseTarget = null;
    this.solarHeat = 0;
    this.cloudVeil = 1.0; // Starts 100% enveloped in clouds and smoothly breaks out nose-down!
    this.reentryHeat = 0.42;
    this.atmoBlend = 1.0;
    this.spaceFade = 0.14;
    this.camLocalOff = [0, 4.6, -15.6];
    this.sectorBannerTimer = 3.8;

    // Initialize nimble mouse-first planetary aerodynamics + smooth AGCAS state!
    this.surfFlight = {
      hdg: Math.atan2(initFwd[0], initFwd[2]),
      pit: Math.asin(clamp(initFwd[1], -0.85, 0.85)),
      rol: 0,
      rr: 0,
      yr: 0,
      pr: 0,
      spd: initSpd,
    };

    this.npcs = [];
    this.drones = [];
    this.encounters?.onEnterSurface();
    this.aeroBuoys = [];
    this.debris = [];
    this.projectiles = [];
    this.missiles = [];
    this.particles = [];
    this.ionTrails = [[], []];

    if (this.airPort) {
      this.renderer.ensureLazyGlb?.('stationNimbus');
      // Orbiting cargo shuttle circling Airborne Trading Port «АЭРОС»
      const ap = this.airPort.pos;
      this.npcs.push({
        alive: true,
        id: 'aeros_shuttle',
        name: 'ЧЕЛНОК «ЗЕФИР»',
        kind: 'freighter',
        faction: 'ally',
        scale: 0.55,
        orbitAnchor: [...ap],
        pos: [ap[0] + 420, ap[1] + 18, ap[2]],
        vel: [0, 0, 34],
        basis: yawPitchRoll(0, 0, 0),
        angle: 0,
        orbitRad: 420,
        orbitSpd: 0.08,
        heightOff: 18,
        phase: 0.7,
        fireCd: 0,
      });
    }

    // Spawn lively colorful non-interactive ambient ships gliding through Nimbus & all planetary skies!
    this._initSurfaceAmbientTraffic(planet, data);

    if (this.gameMode === 'story') {
      // Spawn 2-3 patrolling atmospheric interceptors in Story Campaign
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.5;
        const dx = startX + Math.cos(a) * 620;
        const dz = startZ + Math.sin(a) * 620;
        const gh = Math.max(0, sampleHeightmap(data.cpuH16, dx, dz));
        this._spawnDrone([dx, gh + 165, dz], [dx, gh + 165, dz], false);
      }

      // Spawn Suspended Aerial Telemetry Buoys in midair (ZERO terrain modification!)
      if (planet.id === 'verdant' && (this.progress.storyStage === 'act2_verdant' || this.progress.storyStage === 'act2_buoys')) {
        this.progress.storyStage = 'act2_buoys';
        this.storyHudState.buoys = 0;
        saveProgress(this.progress);
        const pts = [[240, 520, 175], [-160, 740, 215], [460, 820, 190]];
        pts.forEach(([ox, oz, altAbove], i) => {
          const bx = startX + ox;
          const bz = startZ + oz;
          const gh = Math.max(0, sampleHeightmap(data.cpuH16, bx, bz));
          this.aeroBuoys.push({
            id: `v_buoy_${i}`, name: `АЭРОЗОНД-0${i + 1}`,
            pos: [bx, gh + altAbove, bz], scanned: false, phase: i * 1.9,
          });
        });
        this.ui.pushRadio('varga', 'Д-Р ВАРГА · ВЕРДАНТ', 'Ты прошёл верхние облака! Впереди висят три аэрозонда «Кондора» — пролети сквозь кольца или просканируй [V].', 6.4);
      } else if (planet.id === 'caldera' && (this.progress.storyStage === 'act3_caldera' || this.progress.storyStage === 'act3_buoys')) {
        this.progress.storyStage = 'act3_buoys';
        this.storyHudState.buoys = 0;
        saveProgress(this.progress);
        const pts = [[280, 560, 185], [-210, 840, 210]];
        pts.forEach(([ox, oz, altAbove], i) => {
          const bx = startX + ox;
          const bz = startZ + oz;
          const gh = Math.max(0, sampleHeightmap(data.cpuH16, bx, bz));
          this.aeroBuoys.push({
            id: `c_buoy_${i}`, name: `ТЕПЛОВОЙ БУЙ-0${i + 1}`,
            pos: [bx, gh + altAbove, bz], scanned: false, phase: i * 2.4,
          });
        });
        if (!this.progress.answeredPrompts.includes('caldera_heat')) {
          this.ui.showInflightPrompt(INFLIGHT_PROMPTS.caldera_heat);
        }
      }
    }

    if (!this.progress.visitedPlanets.includes(planet.id)) {
      this.progress.visitedPlanets.push(planet.id);
      saveProgress(this.progress);
    }
    this.ui.showToast(`ПРОХОЖДЕНИЕ ОБЛАКОВ · ${planet.name}`, 3.2);
    if (this.transitions && !this.transitions.active && this.screen === 'flight') {
      this.transitions.start('atmo_entry', { planetName: planet.name, duration: 1.15 });
    }
  }

  _exitPlanetToSpace() {
    const planet = this.activePlanet;
    if (!planet) return;
    // Remember exact planetary look direction & convert back to TRUE heliocentric space direction!
    // If you stared at a neighbor planet in the sky on ascent, it stays RIGHT THERE in frame!
    const localHdg = this.surfFlight
      ? this.surfFlight.hdg
      : Math.atan2(this.ship.flightBasis[2][0], this.ship.flightBasis[2][2]);
    const localPit = this.surfFlight ? clamp(this.surfFlight.pit, 0.08, 0.85) : 0.34;
    const worldYaw = localHdg - (this.planetSkyYaw || 0);
    const cp = Math.cos(localPit * 0.40);
    const lookDir = unit([Math.sin(worldYaw) * cp, Math.sin(localPit * 0.40) * 0.36, Math.cos(worldYaw) * cp]);
    // Place ship cleanly outward along lookDir so the exited planet is ALWAYS 100% BEHIND the ship
    // and whatever sibling planet you stared at in the sky remains dead-center AHEAD in space!
    const outDir = lookDir;

    this.mode = 'space';
    this.planetData = null;
    this.renderer.clearPlanetData();
    this.entryState = 'none';
    this.entryPlanet = null;
    this.entryPhaseText = '';
    this.spaceFade = 0;
    this.surfFlight = null;
    this.agcasActive = false;
    this.stormLightning = 0;
    this.surfaceBlasts = [];
    this.cloudVeil = 1.0;      // Full cloud embrace at handoff -> ZERO snap!
    this.orbitCloudFade = 1.0; // Smoothly dissolves over 5 full seconds into starry space!
    this.aeroBuoys = [];
    this.airPort = null;
    this.nearAirPort = false;
    // Reset climb mouse pitch & stabilize briefly so climbing pitch NEVER backflips ship into exited planet!
    this.mouseAim = [0, 0];
    this.orbitExitStabilizeTimer = 1.8;
    this.ship.pos = add(planet.pos, mul(outDir, planet.atmoRadius + 1450));
    this._orientShipToward(lookDir, Y_AXIS);
    this.ship.vel = mul(lookDir, 210);
    this.camLocalOff = [0, 3.65, -14.8];
    this.sectorBannerTimer = 3.8;

    this.drones = [];
    this.debris = [];
    this.projectiles = [];
    this.missiles = [];
    this.particles = [];
    this.ionTrails = [[], []];
    this.encounters?.onExitSurface(this);
    if (this.gameMode === 'story') {
      for (const belt of this.sys.belts) {
        for (let i = 0; i < 2; i++) {
          const a = i * 2.4;
          this._spawnDrone([belt.pos[0] + Math.cos(a) * 580, belt.pos[1], belt.pos[2] + Math.sin(a) * 580], belt.pos, false);
        }
      }
    }
    this.ui.showToast(`ВЫХОД НА ОРБИТУ · ${this.sys.name}`, 2.8);
    if (this.transitions && !this.transitions.active && this.screen === 'flight') {
      this.transitions.start('atmo_exit', { planetName: planet.name, duration: 1.15 });
    }
  }

  _updateAtmosphereTransitions(dt) {
    if (this.mode === 'space') {
      let closest = null;
      let minDist = Infinity;
      for (const pl of this.sys.planets) {
        const d = len(sub(pl.pos, this.ship.pos));
        if (d < minDist) { minDist = d; closest = pl; }
      }
      if (!closest) return;

      if (minDist < closest.atmoRadius + 3200) {
        this.activePlanet = closest;
        this._prewarmPlanet(closest);
      }

      if (this.entryState === 'none') {
        const sh = this.ship;
        const toPl = sub(closest.pos, sh.pos);
        const inwardAlign = dot(unit(toPl), sh.flightBasis[2]);
        const inwardSpeed = dot(unit(toPl), sh.vel);

        // Voluntary Entry Logic: NEVER hijack player skimming past a planet!
        if (minDist < closest.atmoRadius) {
          this.orbitalCandidatePlanet = closest;
          // Manual OR guided cruise hitting outer atmosphere: disengage cruise & aerobrake cleanly!
          if (sh.cruiseOn) {
            const isManual = !this.cruiseTarget;
            sh.cruiseOn = false;
            this.cruiseTarget = null;
            if (isManual) {
              this.ui.showToast(`ТОРМОЖЕНИЕ В АТМОСФЕРЕ ${closest.name} · НАЖМИТЕ [F] ДЛЯ ВХОДА`, 3.0);
            }
          }
          const spdNow = len(sh.vel);
          // Only auto-start if player dives straight into the deep inner entry shell (post-aerobraking)
          if (minDist < closest.entryRadius && inwardAlign > 0.72 && inwardSpeed > 45 && spdNow <= 650) {
            this._beginVoluntaryEntry(closest);
          } else {
            // Smooth aerobraking so high-speed coasting never tunnels past entryRadius
            if (spdNow > 320 || sh.cruise > 0.05) {
              sh.cruise = damp(sh.cruise, 0, 12.0, dt);
              if (spdNow > 320) {
                const dampedSpd = damp(spdNow, 320, 12.0, dt);
                sh.vel = mul(unit(sh.vel), dampedSpd);
              }
            }
            // Tangential deflection shell: project out AND strip inward radial velocity (zero backward bounce!)
            const minOrbitDist = spdNow > 340 ? closest.radius + 340 : closest.radius + 320;
            if (minDist < minOrbitDist) {
              const outN = minDist > 1 ? unit(sub(sh.pos, closest.pos)) : [0, 1, 0];
              sh.pos = add(closest.pos, mul(outN, minOrbitDist));
              const vn = dot(sh.vel, outN);
              if (vn < 0) sh.vel = sub(sh.vel, mul(outN, vn));
            }
            const skimming = 1 - smooth(closest.entryRadius, closest.atmoRadius, minDist);
            this.atmoBlend = damp(this.atmoBlend, skimming * 0.25, 3.0, dt);
            this.reentryHeat = damp(this.reentryHeat, 0, 4.0, dt);
            if (this.orbitCloudFade > 0.001) {
              this.orbitCloudFade = Math.max(0, this.orbitCloudFade - dt / 5.0);
              this.cloudVeil = ease(this.orbitCloudFade);
            } else {
              this.cloudVeil = damp(this.cloudVeil, 0, 1.8, dt);
            }
          }
        } else {
          this.orbitalCandidatePlanet = null;
          this.atmoBlend = damp(this.atmoBlend, 0, 2.2, dt);
          this.reentryHeat = damp(this.reentryHeat, 0, 4.0, dt);
          if (this.orbitCloudFade > 0.001) {
            this.orbitCloudFade = Math.max(0, this.orbitCloudFade - dt / 5.0);
            this.cloudVeil = ease(this.orbitCloudFade);
          } else {
            this.cloudVeil = damp(this.cloudVeil, 0, 1.8, dt);
          }
        }
      } else if (this.entryState === 'descending' && this.entryPlanet) {
        const pl = this.entryPlanet;
        const sh = this.ship;
        this._prewarmPlanet(pl);
        const toPl = sub(pl.pos, sh.pos);
        const inwardAlign = dot(unit(toPl), sh.flightBasis[2]);

        // Abortable Descent: pulling nose away during Phases 1-2 cleanly lets you return to orbit!
        if (this.entryTimer < this.entryDuration * 0.66 && inwardAlign < -0.22) {
          this.entryState = 'none';
          this.entryPlanet = null;
          this.entryPhaseText = '';
          this.ui.showToast(`СПУСК ПРЕРВАН · ВОЗВРАТ НА ОРБИТУ ${pl.name}`, 2.6);
          return;
        }

        this.entryTimer += dt;
        const relOut = sub(sh.pos, pl.pos);
        const dist = len(relOut);
        const relOutN = dist > 1 ? mul(relOut, 1 / dist) : [0, 1, 0];
        const targetDist = pl.radius + 340;
        const span = Math.max(1, this.entryStartDist - targetDist);
        const distProgress = clamp((this.entryStartDist - dist) / span, 0, 1);
        const pDesc = clamp(this.entryTimer / this.entryDuration, 0, 1);
        const pVis = Math.max(pDesc, distProgress);

        // Smooth distance-coupled descent (never snaps or pushes backward!)
        const goalDist = this.entryStartDist - pDesc * span;
        if (dist > goalDist + 45) {
          sh.pos = add(pl.pos, mul(relOutN, damp(dist, goalDist, 2.4, dt)));
        }
        // Smooth radial damping as ship nears upper cloud shell
        const vn = dot(sh.vel, relOutN);
        if (vn < 0 && dist < pl.radius + 480) {
          const nearT = clamp((pl.radius + 480 - dist) / 140, 0, 1);
          sh.vel = sub(sh.vel, mul(relOutN, vn * nearT * (1 - Math.exp(-7.5 * dt))));
        }

        // Only gently guide attitude if player isn't actively pulling away
        if (inwardAlign > 0.15) {
          const diveQ = basisToQ(lookBasis(unit(toPl), sh.flightBasis[1]));
          sh.q = qSlerp(sh.q, diveQ, 1 - Math.exp(-0.55 * dt));
        }

        if (pVis < 0.28) {
          const k = ease(pVis / 0.28);
          this.atmoBlend = damp(this.atmoBlend, 0.15 + k * 0.55, 4.0, dt);
          this.reentryHeat = damp(this.reentryHeat, k * 0.28, 3.5, dt);
          this.cloudVeil = damp(this.cloudVeil, 0, 3.0, dt);
          this.entryPhaseText = `ФАЗА 1/3 · ВХОД В ЭКЗОСФЕРУ · ${pl.name} (ОТВЕРНИТЕ ДЛЯ ОТМЕНЫ)`;
        } else if (pVis < 0.76) {
          const k = (pVis - 0.28) / 0.48;
          const heatPeak = Math.sin(clamp(k * 1.12, 0, 1) * Math.PI * 0.85);
          this.atmoBlend = damp(this.atmoBlend, 0.70 + k * 0.26, 4.0, dt);
          this.reentryHeat = damp(this.reentryHeat, 0.34 + heatPeak * 0.66, 5.0, dt);
          this.cloudVeil = damp(this.cloudVeil, smooth(0.60, 1.0, k) * 0.42, 3.5, dt);
          this.entryPhaseText = `ФАЗА 2/3 · ПЛАЗМЕННЫЙ НАГРЕВ ОБШИВКИ · ${pl.name}`;
        } else {
          const k = ease((pVis - 0.76) / 0.24);
          this.atmoBlend = damp(this.atmoBlend, 1.0, 5.0, dt);
          this.reentryHeat = damp(this.reentryHeat, 0.82 - k * 0.42, 4.0, dt);
          this.cloudVeil = damp(this.cloudVeil, 0.42 + k * 0.58, 6.0, dt);
          this.entryPhaseText = `ФАЗА 3/3 · ПРОБИТИЕ ОБЛАКОВ · ${pl.name}`;
        }

        if (this.entryTimer >= this.entryDuration || (dist <= pl.radius + 360 && this.entryTimer >= this.entryDuration * 0.72)) {
          const cached = this.planetCache.get(pl.id);
          if (cached && !(cached instanceof Promise)) {
            this._enterPlanetSurface(pl, cached);
          } else {
            if (dist < targetDist) {
              sh.pos = add(pl.pos, mul(relOutN, targetDist));
            }
            const vnHold = dot(sh.vel, relOutN);
            if (vnHold < 0) sh.vel = sub(sh.vel, mul(relOutN, vnHold));
            this.atmoBlend = damp(this.atmoBlend, 1.0, 5.0, dt);
            this.cloudVeil = damp(this.cloudVeil, 0.98, 6.0, dt);
            this.entryPhaseText = `ФАЗА 3/3 · КАЛИБРОВКА СКАНЕРА ПОВЕРХНОСТИ · ${pl.name}`;
          }
        }
      }
    } else if (this.mode === 'surface' && this.activePlanet && this.planetData) {
      // Smooth 2.6s cloud-breakout arrival after entering surface, plus gentle 5s cloud-dissolve exit!
      const msl = this.ship.pos[1];
      if (this.landingBreakoutTimer > 0) {
        this.landingBreakoutTimer = Math.max(0, this.landingBreakoutTimer - dt);
      }
      this.spaceFade = smooth(980, 1520, msl);
      this.exitAscentProgress = smooth(1040, 1520, msl);
      this.atmoBlend = damp(this.atmoBlend, 1.0 - this.spaceFade * 0.55, 2.2, dt);
      this.reentryHeat *= Math.exp(-2.6 * dt);
      if (this.reentryHeat < 0.001) this.reentryHeat = 0;

      let targetVeil = 0.0;
      if (this.landingBreakoutTimer > 0) {
        // Silky opacity peel-away as ship plunges nose-first out of dense clouds!
        targetVeil = ease(this.landingBreakoutTimer / 2.6);
      } else if (msl > 1080) {
        // Soft full-screen cloud wrap before seamless handoff to 5-second space dissolve!
        targetVeil = smooth(1080, 1480, msl);
      }
      this.cloudVeil = damp(this.cloudVeil, targetVeil, this.landingBreakoutTimer > 0 ? 3.2 : 2.2, dt);

      if (this.landingBreakoutTimer > 0.25) {
        this.exitPhaseText = `СНИЖЕНИЕ СКВОЗЬ ОБЛАКА · ${this.activePlanet.name}`;
      } else if (msl > 1360) {
        this.exitPhaseText = `ФАЗА 3/3 · ВЫХОД НА ОРБИТУ · ${this.activePlanet.name}`;
      } else if (msl > 1140) {
        this.exitPhaseText = `ФАЗА 2/3 · ПРОРЫВ ВЕРХНИХ ОБЛАКОВ · ${this.activePlanet.name}`;
      } else if (msl > 980) {
        this.exitPhaseText = `ФАЗА 1/3 · НАБОР ВЫСОТЫ (${Math.round(msl)} / 1520 М)`;
      } else {
        this.exitPhaseText = '';
      }

      if (msl >= 1520 && this.landingBreakoutTimer <= 0) {
        this.exitPhaseText = '';
        this.exitAscentProgress = 0;
        this._exitPlanetToSpace();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Nimble EVERSPACE-2-style Mouse-First Planetary Flight + 0% Hover + Smooth AGCAS!
  // -------------------------------------------------------------------------
  _stepSurfaceDuskFlight(dt, turnX, turnY, manualRoll, wantBoost) {
    const sh = this.ship;
    const sf = this.surfFlight;
    if (!sf || !this.planetData) return;

    // 1. Direct, responsive mouse yaw + sleek visual bank (gently biased nose-down during cloud breakout!)
    const transLocked = Boolean(this.transitions?.active && this.transitions.lockedInputs);
    const stats = this.getActiveShipStats();
    const turnScale = stats.turnMult || 1.0;
    const strafeIn = transLocked ? 0 : ((this.keys.KeyD ? 1 : 0) - (this.keys.KeyA ? 1 : 0));
    const targetYawRate = turnX * 1.85 * turnScale;
    sf.yr = damp(sf.yr || 0, targetYawRate, 10.0, dt);
    sf.hdg += sf.yr * dt;

    const bankT = clamp(turnX * 0.65 + strafeIn * 0.28 - manualRoll * 0.85, -1.15, 1.15);
    const rT = clamp((bankT - sf.rol) * 6.0, -4.2, 4.2);
    sf.rr = damp(sf.rr, rT, 9.5, dt);
    sf.rol = clamp(sf.rol + sf.rr * dt, -1.25, 1.25);

    const hasSolidGround = this.activePlanet?.hasSolidGround !== false;
    const isStorm = this.activePlanet?.biome === 'storm';
    let pt = clamp(turnY * 1.12, -1.02, 1.18);
    if (this.landingBreakoutTimer > 0) {
      // Keep nose gently pitched down toward the approaching landscape while plunging through clouds!
      const lockFrac = smooth(0, 2.2, this.landingBreakoutTimer);
      pt = mix(pt, -0.52, lockFrac * 0.78);
    }

    if (hasSolidGround) {
      // 2. Smooth 7-step curved-trajectory AGCAS look-ahead (active when moving forward so 0% hover lets you look freely!)
      const cp = Math.cos(sf.pit);
      const vh = Math.max(0, sf.spd * cp);
      let need = -9;
      if (vh > 14) {
        for (const q of [0.12, 0.30, 0.55, 0.85, 1.20, 1.60, 2.05]) {
          const h = sf.hdg + sf.yr * q * 0.45;
          const dd = Math.max(12, vh * q);
          const fx = Math.sin(h), fz = Math.cos(h);
          for (const s of [-1, 0, 1]) {
            const sx = sh.pos[0] + fx * dd + fz * s * 10.5;
            const sz = sh.pos[2] + fz * dd - fx * s * 10.5;
            const g = sampleHeightmap(this.planetData.cpuH16, sx, sz);
            const waveClear = isStorm ? Math.max(0, this.sampleOceanWaveY(sx, sz, this.time)) : 0;
            const clearY = g < 0.15 ? Math.max(waveClear, 0) + 14 : Math.max(g + 24, waveClear + 14);
            need = Math.max(need, Math.atan2(clearY - sh.pos[1], dd));
          }
        }
      }

      const gUnder = Math.max(0, sampleHeightmap(this.planetData.cpuH16, sh.pos[0], sh.pos[2]));
      const wUnder = isStorm ? this.sampleOceanWaveY(sh.pos[0], sh.pos[2], this.time) : 0;
      sh.altitude = sh.pos[1] - Math.max(gUnder, wUnder);

      const prevAvoid = this.agcasActive;
      this.agcasActive = vh > 14 && need > pt + 0.06 && need > -0.35 + sf.pit * 0.2 && !(need < 0.02 && sh.altitude < 22);
      this.agcasWarnCd = Math.max(0, this.agcasWarnCd - dt);
      if (this.agcasActive && !prevAvoid && this.agcasWarnCd <= 0) {
        this.audio.playAgcasWarn();
        this.agcasWarnCd = 1.9;
      }
      if (need > pt) pt = Math.min(need * 1.08 + 0.015, 1.15);
    } else {
      // Cloud Planet (Nimbus): zero solid ground — bypass sampleHeightmap & AGCAS!
      this.agcasActive = false;
      sh.altitude = sh.pos[1];
    }

    const maxClimbRate = this.agcasActive ? 2.15 : 1.95;
    const prT = clamp((pt - sf.pit) * 4.4, -1.85, maxClimbRate);
    sf.pr = damp(sf.pr, prT, 9.5, dt);
    sf.pit = clamp(sf.pit + sf.pr * dt, -1.02, 1.24);

    // 3. Throttle 0%..100% (NO reverse! S brakes smoothly to 0% full hover!)
    if (!transLocked) {
      if (this.keys.KeyW) sh.throttle = clamp(sh.throttle + dt * 0.92, 0.0, 1.0);
      if (this.keys.KeyS) sh.throttle = clamp(sh.throttle - dt * 1.15, 0.0, 1.0);
    }

    const vTarget = (sh.throttle * 188 + (wantBoost ? 95 * stats.boostMult : 0)) * (stats.speedMult || 1.0);
    sf.spd = clamp(damp(sf.spd, vTarget, 3.6, dt), 0, 325);

    const fVec = [Math.sin(sf.hdg) * Math.cos(sf.pit), Math.sin(sf.pit), Math.cos(sf.hdg) * Math.cos(sf.pit)];
    const rVec = [Math.cos(sf.hdg), 0, -Math.sin(sf.hdg)];
    const strafeVel = mul(rVec, strafeIn * 92);
    const desiredVel = add(mul(fVec, sf.spd), strafeVel);
    sh.vel = [
      damp(sh.vel[0], desiredVel[0], 6.5, dt),
      damp(sh.vel[1], desiredVel[1], 6.5, dt),
      damp(sh.vel[2], desiredVel[2], 6.5, dt),
    ];
    sh.pos = add(sh.pos, mul(sh.vel, dt));

    if (hasSolidGround) {
      // Soft Dusk-Sim ground cushion (zero bounce, zero crash!)
      const gNow = sampleHeightmap(this.planetData.cpuH16, sh.pos[0], sh.pos[2]);
      const wNow = isStorm ? this.sampleOceanWaveY(sh.pos[0], sh.pos[2], this.time) : 0;
      const floorY = isStorm
        ? Math.max(wNow + 14, gNow + 14)
        : (gNow < 0.15 ? 12 : gNow + 18);
      const minHardY = isStorm ? Math.max(wNow + 8, gNow + 8, 8) : Math.max(gNow, 0) + 9;
      if (sh.pos[1] < floorY) {
        sh.pos[1] = damp(sh.pos[1], floorY, 14, dt);
        if (sh.pos[1] < minHardY) sh.pos[1] = minHardY;
        if (sf.pit < 0) sf.pit = damp(sf.pit, 0, 10, dt);
      }
    } else {
      // Soft buoyant updraft cushion above deep cloud abyss (y >= 32m, zero backward pushback)
      if (sh.pos[1] < 32) {
        sh.pos[1] = damp(sh.pos[1], 32, 8.5, dt);
        if (sh.pos[1] < 24) sh.pos[1] = 24;
        if (sf.pit < 0) sf.pit = damp(sf.pit, 0, 7.5, dt);
      }
    }

    // Air Port «АЭРОС» smooth tangential hull deflection & docking proximity check
    if (this.airPort) {
      let dx = sh.pos[0] - this.airPort.pos[0];
      let dz = sh.pos[2] - this.airPort.pos[2];
      dx -= Math.round(dx / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE;
      dz -= Math.round(dz / PLANET_WORLD_SIZE) * PLANET_WORLD_SIZE;
      const dy = sh.pos[1] - this.airPort.pos[1];
      const distPort = Math.hypot(dx, dy, dz);
      this.nearAirPort = distPort <= (this.airPort.dockRadius || 250);
      if (this.nearAirPort && this.screen === 'flight') {
        sh.shield = Math.min(stats.maxShield, sh.shield + dt * 24);
      }
      if (this.screen === 'flight') {
        const rXZ = Math.hypot(dx, dz);
        const deflect = (nx, ny, nz, pen) => {
          sh.pos[0] += nx * pen;
          sh.pos[1] += ny * pen;
          sh.pos[2] += nz * pen;
          const vn = sh.vel[0] * nx + sh.vel[1] * ny + sh.vel[2] * nz;
          if (vn < 0) {
            sh.vel[0] -= nx * vn;
            sh.vel[1] -= ny * vn;
            sh.vel[2] -= nz * vn;
          }
          if (sh.bumpCd <= 0) {
            sh.bumpCd = 0.75;
            this._damagePlayer(3);
            this._onHullCollision();
          }
        };
        if (rXZ < 42 && Math.abs(dy) < 36) {
          const radPen = 42 - rXZ;
          const verPen = 36 - Math.abs(dy);
          if (verPen < radPen) deflect(0, dy >= 0 ? 1 : -1, 0, verPen + 0.5);
          else {
            const inv = 1 / Math.max(0.1, rXZ);
            deflect(dx * inv, 0, dz * inv, radPen + 0.5);
          }
        } else if (Math.abs(rXZ - 78) < 14 && Math.abs(dy) < 10) {
          const radPen = 14 - Math.abs(rXZ - 78);
          const verPen = 10 - Math.abs(dy);
          if (verPen < radPen) deflect(0, dy >= 0 ? 1 : -1, 0, verPen + 0.5);
          else {
            const s = rXZ >= 78 ? 1 : -1;
            const inv = 1 / Math.max(0.1, rXZ);
            deflect(dx * inv * s, 0, dz * inv * s, radPen + 0.5);
          }
        }
      }
    } else {
      this.nearAirPort = false;
    }

    // Build silky horizon-aligned flightBasis (steady camera) + banked visual ship basis!
    const levelBasis = lookBasis(fVec, Y_AXIS);
    sh.flightBasis = levelBasis;
    sh.q = basisToQ(levelBasis);
    sh.bank = sf.rol * 0.88;
    let spin = 0;
    if (sh.rollTimer < 0.85) {
      sh.rollTimer = Math.min(0.85, sh.rollTimer + dt);
      spin = ease(sh.rollTimer / 0.85) * TAU * sh.rollDir;
    }
    sh.basis = rollBasis(levelBasis, sh.bank + spin);
  }

  _stepVolcanicAtmosphere(dt) {
    if (this.mode !== 'surface' || this.activePlanet?.biome !== 'volcanic') return;
    this.emberTick += dt;
    while (this.emberTick > 0.032) {
      this.emberTick -= 0.032;
      const sh = this.ship;
      const ahead = add(sh.pos, mul(sh.flightBasis[2], 24 + Math.random() * 145));
      const pos = add(ahead, [
        (Math.random() - 0.5) * 185,
        (Math.random() - 0.5) * 90,
        (Math.random() - 0.5) * 185,
      ]);
      // Mix of drifting volcanic ash flakes (PT.ASH) & soft warm glowing embers (PT.EMBER)!
      if (Math.random() < 0.62) {
        this._puff(
          PT.ASH,
          pos,
          0.42 + Math.random() * 0.68,
          [(Math.random() - 0.5) * 12, 3.5 + Math.random() * 9, (Math.random() - 0.5) * 12],
          0.14,
          2.2 + Math.random() * 1.8,
          0,
        );
      } else {
        this._puff(
          PT.EMBER,
          pos,
          0.30 + Math.random() * 0.45,
          [(Math.random() - 0.5) * 9, 10 + Math.random() * 18, (Math.random() - 0.5) * 9],
          0.08,
          1.8 + Math.random() * 1.4,
          0,
        );
      }
    }

    // Periodic dramatic lava splashes / magma fountains erupting from nearby molten lakes!
    this.lavaSplashTimer -= dt;
    if (this.lavaSplashTimer <= 0 && this.planetData) {
      this.lavaSplashTimer = 2.1 + Math.random() * 2.8;
      const sh = this.ship;
      const fwd = sh.flightBasis[2];
      for (let tries = 0; tries < 6; tries++) {
        const dist = 120 + Math.random() * 340;
        const side = (Math.random() - 0.5) * 280;
        const lx = sh.pos[0] + fwd[0] * dist + sh.flightBasis[0][0] * side;
        const lz = sh.pos[2] + fwd[2] * dist + sh.flightBasis[0][2] * side;
        const gh = sampleHeightmap(this.planetData.cpuH16, lx, lz);
        if (gh <= 0.25) {
          const basePos = [lx, 1.5, lz];
          this._spawnSurfaceBlast(basePos, false, false);
          for (let k = 0; k < 10; k++) {
            const a = Math.random() * TAU;
            const spd = 8 + Math.random() * 18;
            this._puff(
              PT.FIRE,
              add(basePos, [(Math.random() - 0.5) * 6, Math.random() * 4, (Math.random() - 0.5) * 6]),
              2.6 + Math.random() * 3.8,
              [Math.cos(a) * spd, 28 + Math.random() * 36, Math.sin(a) * spd],
              4.5,
              1.1 + Math.random() * 0.7,
              26,
            );
          }
          for (let k = 0; k < 12; k++) {
            const a = Math.random() * TAU;
            const spd = 14 + Math.random() * 28;
            this._puff(
              PT.SPARK,
              basePos,
              0.9 + Math.random() * 1.0,
              [Math.cos(a) * spd, 34 + Math.random() * 46, Math.sin(a) * spd],
              0,
              1.0 + Math.random() * 0.8,
              32,
            );
          }
          break;
        }
      }
    }
  }

  _spawnSurfaceBlast(pos, isWater = false, big = true) {
    if (this.mode !== 'surface') return;
    this.surfaceBlasts.push({
      pos: [...pos],
      isWater: !!isWater,
      radius: big ? 4 : 2.5,
      expandSpeed: isWater ? (big ? 46 : 28) : (big ? 62 : 34),
      age: 0,
      life: isWater ? (big ? 1.85 : 1.15) : (big ? 1.35 : 0.9),
      intensity: 1.0,
    });
    if (this.surfaceBlasts.length > 4) this.surfaceBlasts.shift();

    if (isWater) {
      // Dusk-Sim towering multi-tier frothy water-column geyser splash!
      const nCol = big ? 16 : 9;
      for (let i = 0; i < nCol; i++) {
        const a = Math.random() * TAU;
        const spread = 3 + Math.random() * 9;
        this._puff(
          PT.SPRAY,
          [pos[0] + Math.cos(a) * 3, pos[1] + 1 + Math.random() * 4, pos[2] + Math.sin(a) * 3],
          (big ? 3.2 : 2.0) + Math.random() * 2.8,
          [Math.cos(a) * spread, (big ? 36 : 22) + Math.random() * (big ? 34 : 18), Math.sin(a) * spread],
          big ? 7.5 : 4.5,
          0.95 + Math.random() * 0.65,
          32,
        );
      }
      const nCrown = big ? 14 : 7;
      for (let i = 0; i < nCrown; i++) {
        const a = (i / nCrown) * TAU + Math.random() * 0.3;
        const spd = (big ? 22 : 14) + Math.random() * 18;
        this._puff(
          PT.SPRAY,
          [pos[0] + Math.cos(a) * 6, pos[1] + 1.2, pos[2] + Math.sin(a) * 6],
          (big ? 2.8 : 1.8) + Math.random() * 2.0,
          [Math.cos(a) * spd, 10 + Math.random() * 14, Math.sin(a) * spd],
          big ? 6.0 : 3.5,
          0.75 + Math.random() * 0.45,
          26,
        );
      }
    }
  }

  _stepSurfaceBlasts(dt) {
    for (let i = this.surfaceBlasts.length - 1; i >= 0; i--) {
      const b = this.surfaceBlasts[i];
      b.age += dt;
      if (b.age >= b.life) {
        this.surfaceBlasts.splice(i, 1);
        continue;
      }
      const u = b.age / b.life;
      b.radius += b.expandSpeed * dt * (1 - u * 0.45);
      b.intensity = (1 - u) * (1 - u);
    }
  }

  sampleOceanWaveY(wx, wz, time = this.time) {
    const gx = wx / PLANET_SCALE;
    const gz = wz / PLANET_SCALE;
    const K0 = TAU / PLANET_N;
    const dwx = Math.sin((gx * 2 - gz * 3) * K0 - time * 0.55) * 14.0
              + Math.sin((gx * -5 + gz * 2) * K0 + time * 0.42) * 9.0;
    const dwz = Math.sin((gx * 3 + gz * 4) * K0 + time * 0.48) * 14.0
              + Math.sin((gx * 4 - gz * 5) * K0 - time * 0.37) * 9.0;
    const px = gx + dwx;
    const pz = gz + dwz;
    const envA = 0.70 + 0.30 * Math.sin((gx * 3 + gz * 2) * K0 - time * 0.38);
    const envB = 0.68 + 0.32 * Math.sin((gx * -2 + gz * 4) * K0 + time * 0.46);
    const w1 = Math.pow(Math.max(0.0001, 0.5 + 0.5 * Math.sin((px * 7 + pz * 5) * K0 - time * 1.95)), 1.75) * 2.0 - 1.0;
    const w2 = Math.pow(Math.max(0.0001, 0.5 + 0.5 * Math.sin((px * -11 + pz * 8) * K0 - time * 2.45 + 1.3)), 1.70) * 2.0 - 1.0;
    const w3 = Math.pow(Math.max(0.0001, 0.5 + 0.5 * Math.sin((px * 6 - pz * 17) * K0 - time * 3.15 + 2.7)), 1.65) * 2.0 - 1.0;
    const w4 = Math.pow(Math.max(0.0001, 0.5 + 0.5 * Math.sin((px * -23 - pz * 13) * K0 - time * 3.85 + 0.8)), 1.60) * 2.0 - 1.0;
    const w5 = Math.pow(Math.max(0.0001, 0.5 + 0.5 * Math.sin((px * 29 + pz * 19) * K0 + time * 4.40 + 4.1)), 1.55) * 2.0 - 1.0;
    const w6 = Math.sin((px * -37 + pz * 31) * K0 - time * 5.25 + 2.1);
    return (w1 * 2.35 * envA + w2 * 1.65 * envB + w3 * 1.15 * envA + w4 * 0.72 * envB + w5 * 0.42 + w6 * 0.24) * PLANET_SCALE;
  }

  _stepStormWeather(dt) {
    if (this.mode !== 'surface' || this.activePlanet?.biome !== 'storm') {
      this.stormLightning = damp(this.stormLightning, 0, 8.0, dt);
      return;
    }
    this.stormLightning = damp(this.stormLightning, 0, 7.5, dt);
    this.stormLightningTimer -= dt;
    if (this.stormLightningTimer <= 0) {
      this.stormLightningTimer = 4.2 + Math.random() * 6.2;
      this.stormLightning = 1.0;
      this.flash = Math.max(this.flash, 0.24);
      this.audio.playThunder();
    }
    const sh = this.ship;
    const waveY = this.sampleOceanWaveY(sh.pos[0], sh.pos[2], this.time);
    const clearance = sh.pos[1] - waveY;
    if (clearance < 28) {
      this.sprayTick += dt;
      const rate = clearance < 16 ? 0.022 : 0.042;
      while (this.sprayTick >= rate) {
        this.sprayTick -= rate;
        const side = (Math.random() - 0.5) * 14;
        const pos = [
          sh.pos[0] + sh.flightBasis[0][0] * side + sh.flightBasis[2][0] * (Math.random() * 8 - 2),
          waveY + 0.6 + Math.random() * 1.6,
          sh.pos[2] + sh.flightBasis[0][2] * side + sh.flightBasis[2][2] * (Math.random() * 8 - 2),
        ];
        this._puff(
          PT.SPRAY,
          pos,
          1.8 + Math.random() * 2.2,
          [(Math.random() - 0.5) * 16, 8 + Math.random() * 14, (Math.random() - 0.5) * 16],
          2.6,
          0.55 + Math.random() * 0.45,
          18
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Physical Central Star Solar Corona Danger Zone (Cannot Fly Through Star!)
  // -------------------------------------------------------------------------
  _stepSolarHazard(dt) {
    if (this.mode !== 'space' || !this.sys.star || !this.shipAlive || this.warping) {
      this.solarHeat = damp(this.solarHeat, 0, 3.0, dt);
      return;
    }
    const star = this.sys.star;
    const sh = this.ship;
    const fromStar = sub(sh.pos, star.pos);
    const dist = len(fromStar);
    const targetHeat = clamp(1 - smooth(star.coronaRadius, star.dangerRadius, dist), 0, 1);
    this.solarHeat = damp(this.solarHeat, targetHeat, 4.0, dt);

    if (dist < star.dangerRadius) {
      const outN = dist > 1 ? unit(fromStar) : [1, 0, 0];
      // Emergency cruise drop inside lethal inner corona (star auto-avoidance handles dangerRadius!)
      if (sh.cruiseOn && dot(sh.flightBasis[2], outN) < -0.15 && (!this.starAvoiding || dist < star.coronaRadius + 1000)) {
        sh.cruiseOn = false;
        this.cruiseTarget = null;
        this.starAvoiding = false;
        this.ui.showToast('АВАРИЙНЫЙ СБРОС КРУИЗА · ОПАСНАЯ КОРОНА ЗВЕЗДЫ!', 3.0);
      }
      this.solarWarnCd = Math.max(0, this.solarWarnCd - dt);
      if (this.solarWarnCd <= 0 && this.solarHeat > 0.25) {
        this.solarWarnCd = 2.8;
        this.audio.playAgcasWarn();
      }
      // Thermal radiation burn & pressure inside corona!
      if (dist < star.coronaRadius + 1800) {
        const burn = (12 + 54 * this.solarHeat * this.solarHeat) * dt;
        sh.shieldDelay = 2.5;
        this.damageFlash = clamp(this.damageFlash + burn * 0.025, 0, 0.72);
        let rem = burn;
        if (sh.shield > 0) { const s = Math.min(sh.shield, rem); sh.shield -= s; rem -= s; }
        if (rem > 0 && sh.armor > 0) { const a = Math.min(sh.armor, rem); sh.armor -= a; rem -= a; }
        if (rem > 0) sh.hull = Math.max(0, sh.hull - rem);
        if (sh.hull <= 0) this._damagePlayer(10);
      }
      // Hard thermal photosphere barrier prevents piercing inside the star!
      const hardMin = star.radius + 1500;
      if (dist < hardMin) {
        sh.pos = add(star.pos, mul(outN, hardMin));
        sh.vel = add(sh.vel, mul(outN, 260));
        this._damagePlayer(28);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Supermassive Black Hole 2-Stage Gravity Well (75 СВ.Л. Warning / 48 СВ.Л. AI Auto-Turnback!)
  // + Live 3D Swirling Cosmic Dust Drift toward the Event Horizon
  // -------------------------------------------------------------------------
  _stepBlackHoleGravity(dt) {
    const bh = this.sys.blackHole;
    if (this.mode !== 'space' || !bh || !this.shipAlive || this.warping) {
      this.blackHoleWarn = false;
      this.blackHoleWarnStage = 0;
      return;
    }

    // Gently swirl & pull translucent 3D cosmic dust wisps inward around the player in Theia!
    const sh = this.ship;
    for (const cl of this.spaceClouds) {
      if (!cl.isBhDust) continue;
      const toBh = sub(bh.pos, cl.pos);
      const dBh = len(toBh);
      if (dBh > 100) {
        const inDir = mul(toBh, 1 / dBh);
        const tang = unit([-inDir[2], 0.06, inDir[0]]);
        cl.pos = add(cl.pos, add(mul(tang, (cl.swirlSpd || 36) * dt), mul(inDir, (cl.inwardSpd || 20) * dt)));
      }
      if (len(sub(cl.pos, sh.pos)) > 4600) {
        const a = Math.random() * TAU;
        const rOff = 750 + Math.random() * 3000;
        cl.pos = [sh.pos[0] + Math.cos(a) * rOff, sh.pos[1] + (Math.random() - 0.5) * 1400, sh.pos[2] + Math.sin(a) * rOff];
      }
    }

    const fromBh = sub(sh.pos, bh.pos);
    const dist = len(fromBh);
    const warnR = bh.warnRadius || 75000;   // 75.0 СВ.Л. — feel the eerie void & gravity pull!
    const turnR = bh.dangerRadius || 48000; // 48.0 СВ.Л. — smooth AI auto-turnback!
    const outDir = dist > 1 ? unit(fromBh) : [0, 0, 1];

    if (dist < turnR) {
      const prevStage = this.blackHoleWarnStage;
      this.blackHoleWarn = true;
      this.blackHoleWarnStage = 2;
      if (prevStage < 2) {
        this.audio.playAgcasWarn();
        this.ui.showToast('ИИ: КРИТИЧЕСКОЕ ПРИТЯЖЕНИЕ «ТЕЙИ» · АВТОРАЗВОРОТ', 3.4);
      }
      this.blackHoleWarnCd = Math.max(0, this.blackHoleWarnCd - dt);
      if (this.blackHoleWarnCd <= 0) {
        this.blackHoleWarnCd = 3.2;
        this.audio.playAgcasWarn();
      }
      if (sh.cruiseOn && dot(sh.flightBasis[2], outDir) < 0.25) {
        sh.cruiseOn = false;
        this.cruiseTarget = null;
      }
      // Smoothly auto-turn ship nose away from the Event Horizon & carry ship safely back out!
      const safeUp = Math.abs(dot(outDir, Y_AXIS)) > 0.92 ? X_AXIS : Y_AXIS;
      const goalQ = basisToQ(lookBasis(outDir, safeUp));
      const depthFactor = clamp((turnR - dist) / 10000, 0.25, 1.0);
      sh.q = qSlerp(sh.q, goalQ, 1 - Math.exp(-(2.2 + depthFactor * 2.5) * dt));
      sh.throttle = Math.max(sh.throttle, 0.68);
      const pushV = mul(outDir, 195 + depthFactor * 165);
      sh.vel = [
        damp(sh.vel[0], pushV[0], 1.7, dt),
        damp(sh.vel[1], pushV[1], 1.7, dt),
        damp(sh.vel[2], pushV[2], 1.7, dt),
      ];
      if (dist < turnR - 8000) {
        sh.pos = add(bh.pos, mul(outDir, turnR - 8000));
      }
    } else if (dist < warnR) {
      const prevStage = this.blackHoleWarnStage;
      this.blackHoleWarn = true;
      this.blackHoleWarnStage = 1;
      if (prevStage === 0) {
        this.audio.playAgcasWarn();
        this.ui.showToast('ИИ: ЗОНА ПРИТЯЖЕНИЯ «ТЕЙИ» · ВЫСОКАЯ УГРОЗА', 3.2);
      }
      // Palpable inward tidal pull toward the Event Horizon while player still retains full control!
      const pullFrac = clamp((warnR - dist) / Math.max(1, warnR - turnR), 0, 1);
      const pullSpd = 18 + pullFrac * 56;
      sh.pos = add(sh.pos, mul(outDir, -pullSpd * dt));
    } else if (dist > warnR + 2400) {
      this.blackHoleWarn = false;
      this.blackHoleWarnStage = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Lively Non-Interactive Colorful Ambient Traffic (Stations, Open Space, Planets!)
  // -------------------------------------------------------------------------
  _ambientPalette(idx) {
    const pal = [
      [0.26, 0.90, 1.00], // electric cyan
      [1.00, 0.78, 0.28], // solar amber gold
      [1.00, 0.44, 0.58], // coral rose
      [0.32, 0.96, 0.74], // mint emerald
      [0.74, 0.52, 1.00], // lavender violet
      [0.64, 0.84, 1.00], // arctic ice blue
    ];
    return pal[((idx % pal.length) + pal.length) % pal.length];
  }

  _initSpaceAmbientTraffic() {
    this.ambientTraffic = [];
    const r = rng((this.sys.seed || 1001) + 7771);
    const stations = [
      ...(this.sys.station ? [this.sys.station] : []),
      ...(this.sys.extraStations || []),
    ];

    // 1. Dense 14-18 no-name 3D ships (freighter, corvette, scout) arriving/departing & strafing around EVERY 15x station!
    let cIdx = 0;
    for (const st of stations) {
      const count = st.useGangutHub ? 18 : 14;
      for (let i = 0; i < count; i++) {
        const isDockLane = i < Math.floor(count * 0.45);
        const laneAng = (i / Math.max(1, count)) * TAU + r() * 0.45;
        const laneDir = unit([Math.cos(laneAng), (r() - 0.5) * 0.34, Math.sin(laneAng)]);
        const laneSide = unit(cross(laneDir, Y_AXIS));
        const kind = i % 5 === 0 ? 'freighter' : (i % 3 === 0 ? 'corvette' : 'scout');
        const scale = kind === 'freighter'
          ? (0.42 + r() * 0.23)
          : kind === 'corvette'
            ? (0.9 + r() * 0.3)
            : (1.4 + r() * 0.6);
        const phase = r() * TAU;
        const tCycle = r();
        const rad = isDockLane ? mix(4800, 22000, tCycle) : (5400 + r() * 10600);
        const initPos = add(st.pos, mul(laneDir, rad));
        this.ambientTraffic.push({
          mode: isDockLane ? 'dock_lane' : 'orbit',
          anchor: [...st.pos],
          laneDir,
          laneSide,
          laneUp: unit(cross(laneSide, laneDir)),
          kind,
          scale,
          trailCol: this._ambientPalette(cIdx++),
          tCycle,
          dirSign: i % 2 === 0 ? 1 : -1,
          speed: isDockLane ? (240 + r() * 240) : ((i % 2 === 0 ? 1 : -1) * (0.022 + r() * 0.032)),
          orbitRad: rad,
          angle: laneAng,
          heightOff: (r() - 0.5) * 2600,
          strafeAmp: 220 + r() * 340,
          strafeFreq: 0.45 + r() * 0.55,
          phase,
          pos: initPos,
          basis: lookBasis(laneDir, Y_AXIS),
          trail: [],
          trailTick: 0,
        });
      }
    }

    // 2. 6 no-name strafing escort scouts & corvettes outside the 10x Venator hull (zero combat AI!)
    if (this.sys.venator) {
      const vp = this.sys.venator.pos;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + r() * 0.3;
        const rad = 6400 + r() * 3200;
        const kind = i % 2 === 0 ? 'corvette' : 'scout';
        this.ambientTraffic.push({
          mode: 'orbit',
          anchor: [...vp],
          kind,
          scale: kind === 'corvette' ? (0.95 + r() * 0.22) : (1.45 + r() * 0.48),
          trailCol: this._ambientPalette(cIdx++),
          angle: a,
          orbitRad: rad,
          speed: (i % 2 === 0 ? 1 : -1) * (0.028 + r() * 0.032),
          heightOff: (r() - 0.5) * 1800,
          strafeAmp: 240 + r() * 300,
          strafeFreq: 0.5 + r() * 0.5,
          phase: r() * TAU,
          pos: [vp[0] + Math.cos(a) * rad, vp[1] + (r() - 0.5) * 1200, vp[2] + Math.sin(a) * rad],
          basis: yawPitchRoll(a, 0, 0),
          trail: [],
          trailTick: 0,
        });
      }
    }

    // 3. Free-roaming no-name deep-space commuters along active star lanes (skip in derelict Erebus)
    const anchorBase = this.sys.station?.pos || this.sys.venator?.pos || null;
    if (anchorBase) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + 0.5;
        const rad = 12000 + r() * 14000;
        const kind = i % 2 === 0 ? 'corvette' : 'scout';
        this.ambientTraffic.push({
          mode: 'orbit',
          anchor: [...anchorBase],
          kind,
          scale: kind === 'corvette' ? 1.05 : 1.65,
          trailCol: this._ambientPalette(cIdx++),
          angle: a,
          orbitRad: rad,
          speed: (i % 2 === 0 ? 1 : -1) * (0.018 + r() * 0.022),
          heightOff: (r() - 0.5) * 3200,
          strafeAmp: 360 + r() * 280,
          strafeFreq: 0.4 + r() * 0.4,
          phase: r() * TAU,
          pos: [anchorBase[0] + Math.cos(a) * rad, anchorBase[1] + (r() - 0.5) * 2400, anchorBase[2] + Math.sin(a) * rad],
          basis: yawPitchRoll(a, 0, 0),
          trail: [],
          trailTick: 0,
        });
      }
    }
  }

  _initAbandonedWreckage() {
    const ab = this.sys.abandonedStation;
    if (!ab || !Array.isArray(ab.parts)) return;
    const r = rng((this.sys.seed || 666139) + 313);
    this.abandonedDebris = [];
    for (let i = 0; i < 48; i++) {
      const part = ab.parts[i % ab.parts.length];
      const pCenter = add(ab.pos, part.offset);
      const ang = r() * TAU;
      const dist = (part.radius || 2200) * (0.45 + r() * 0.95);
      const yOff = (r() - 0.5) * 1800;
      const pos = [pCenter[0] + Math.cos(ang) * dist, pCenter[1] + yOff, pCenter[2] + Math.sin(ang) * dist];
      const scale = 6 + r() * 14;
      const rotQ = basisToQ(yawPitchRoll(r() * TAU, (r() - 0.5) * 1.4, (r() - 0.5) * 1.4));
      const chunk = {
        alive: true,
        persistent: true,
        kind: 'boss',
        archetypeId: 'bastion',
        partIdx: i % 8,
        anchorPos: [...pCenter],
        orbitAng: ang,
        orbitRad: dist,
        orbitSpd: (r() - 0.5) * 0.04,
        yOff,
        pos,
        vel: [0, 0, 0],
        q: rotQ,
        basis: qToBasis(rotQ),
        angVel: [(r() - 0.5) * 0.35, (r() - 0.5) * 0.35, (r() - 0.5) * 0.35],
        scale,
        age: 0,
        life: 999999,
        smokeCd: 999,
      };
      this.abandonedDebris.push(chunk);
    }

    // Subtle cold derelict dust pockets around the 7 suspended fragments
    for (let i = 0; i < ab.parts.length; i++) {
      const part = ab.parts[i];
      const pCenter = add(ab.pos, part.offset);
      for (let k = 0; k < 2; k++) {
        const a = r() * TAU;
        const rad = 600 + r() * 1600;
        this.spaceClouds.push({
          pos: [pCenter[0] + Math.cos(a) * rad, pCenter[1] + (r() - 0.5) * 800, pCenter[2] + Math.sin(a) * rad],
          radius: 540 + r() * 480,
          col: k === 0 ? [0.22, 0.28, 0.38] : [0.44, 0.20, 0.14],
          seed: r() * 180,
        });
      }
    }
  }

  _stepAbandonedWreckage(dt) {
    const ab = this.sys?.abandonedStation;
    if (!ab || this.mode !== 'space') return;

    for (const ch of this.abandonedDebris) {
      ch.orbitAng += ch.orbitSpd * dt;
      const nx = ch.anchorPos[0] + Math.cos(ch.orbitAng) * ch.orbitRad;
      const ny = ch.anchorPos[1] + ch.yOff + Math.sin(this.time * 0.35 + ch.orbitAng) * 28;
      const nz = ch.anchorPos[2] + Math.sin(ch.orbitAng) * ch.orbitRad;
      ch.vel = mul(sub([nx, ny, nz], ch.pos), 1 / Math.max(0.01, dt));
      ch.pos = [nx, ny, nz];
      ch.q = qRotateLocal(ch.q, ch.angVel[1] * dt, ch.angVel[0] * dt, ch.angVel[2] * dt);
      ch.basis = qToBasis(ch.q);
    }

    // Emit ambient drifting debris particles (PT.SOOT, PT.SPARK, PT.ASH) around nearby 7 parts!
    this.abandonedParticleTick += dt;
    if (this.abandonedParticleTick < 0.08) return;
    this.abandonedParticleTick = 0;

    const camPos = this.cam.pos;
    for (const part of ab.parts || []) {
      const pPos = add(ab.pos, part.offset);
      const d = len(sub(pPos, camPos));
      if (d > 5800) continue;
      const spread = Math.min(part.radius || 2200, 1800);
      const pRnd = [
        pPos[0] + (Math.random() - 0.5) * spread,
        pPos[1] + (Math.random() - 0.5) * spread * 0.6,
        pPos[2] + (Math.random() - 0.5) * spread,
      ];
      const roll = Math.random();
      if (roll < 0.45) {
        this._puff(PT.SOOT, pRnd, 6.0 + Math.random() * 8.0, [(Math.random() - 0.5) * 10, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 10], 2.5, 2.8 + Math.random() * 1.8);
      } else if (roll < 0.80) {
        this._puff(PT.ASH, pRnd, 1.4 + Math.random() * 1.8, [(Math.random() - 0.5) * 16, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 16], 0.1, 2.4 + Math.random() * 1.6);
      } else {
        this._puff(PT.SPARK, pRnd, 1.2 + Math.random() * 1.4, [(Math.random() - 0.5) * 28, (Math.random() - 0.5) * 28, (Math.random() - 0.5) * 28], 0, 1.0 + Math.random() * 0.8);
      }
    }
  }

  _grantLootCargo(goodId, fallbackCredits = 160, sourceLabel = 'ТРОФЕЙ') {
    const good = ALL_GOODS.find((g) => g.id === goodId) || ALL_GOODS[0] || {
      id: goodId || 'stormcore',
      name: 'ШТОРМОВОЙ КОНДЕНСАТ',
    };
    if (this.gameMode === 'free' && this.freeProgress) {
      const res = addCargoItem(this.freeProgress, good.id, this.sys.id, 0);
      if (res && res.ok) {
        saveFreeProgress(this.freeProgress);
        this.ui.showToast(`${sourceLabel}: +1 ${good.name} В ТРЮМ`, 3.0);
        return true;
      }
    }
    this.addCredits(fallbackCredits);
    this.ui.showToast(`${sourceLabel}: +${fallbackCredits} КР`, 2.8);
    return false;
  }

  _initWorldConvoys() {
    this.worldConvoys = [];
    this.worldTransports = [];
    if (this.sys.isBlackHoleSector) return;

    const r = rng((this.sys.seed || 417293) + 8821);
    const anchor = this.sys.station?.pos || this.sys.abandonedStation?.pos || this.sys.spawnPos;
    const laneTargets = [
      ...(this.sys.planets || []).map((p) => p.pos),
      ...(this.sys.belts || []).map((b) => b.pos),
    ];
    if (!laneTargets.length) {
      laneTargets.push(add(anchor, [60000, 3000, 45000]));
    }

    // 1. World 3-Fighter V-Formation Convoys (strictly separate from FreeEncounterManager isWaveEnemy!)
    const convoyCount = this.sys.abandonedStation ? 1 : 2;
    for (let c = 0; c < convoyCount; c++) {
      const targetPt = laneTargets[c % laneTargets.length];
      const startPt = c === 0
        ? add(this.sys.spawnPos, [9500, 800, 8500])
        : lerp3(anchor, targetPt, 0.35 + c * 0.2);
      const endPt = lerp3(anchor, targetPt, 0.78);
      const cid = `world_convoy_${this.sys.id}_${c}`;
      const fwd = unit(sub(endPt, startPt));
      const basis = lookBasis(fwd, Y_AXIS);
      const right = basis[0], up = basis[1], back = basis[2];
      const vOffsets = [
        [0, 0, 0],
        add(mul(right, -72), add(mul(up, 14), mul(back, -82))),
        add(mul(right, 72), add(mul(up, -14), mul(back, -82))),
      ];
      const classes = ['gunship', 'interceptor', 'raider'];
      const members = [];
      for (let m = 0; m < 3; m++) {
        const mPos = add(startPt, vOffsets[m]);
        const dr = this._spawnDrone(mPos, startPt, false, classes[m]);
        dr.isConvoy = true;
        dr.isWaveEnemy = false;
        dr.convoyId = cid;
        dr.convoySlot = m;
        dr.name = `КОНВОЙ · ${dr.name}`;
        dr.basis = basis;
        members.push(dr);
      }
      this.worldConvoys.push({
        id: cid,
        kind: 'fighter_convoy',
        name: 'КОНВОЙ РЕЙДЕРОВ (3x)',
        routeA: [...startPt],
        routeB: [...endPt],
        t: 0.08,
        dirSign: 1,
        speed: 130,
        pos: [...startPt],
        basis,
        engaged: false,
        members,
      });
    }

    // 2. Rare Cargo Transports (freighter with HP, scan [V] & destroy looting + 2-fighter escort!)
    const trGoods = this.sys.id === 'erebus'
      ? ['swarm_shards', 'aether_cell']
      : ['stormcore', 'aether_cell', 'unmarked_isotopes'];
    const trStart = add(this.sys.spawnPos, [-8500, 1200, 11500]);
    const trEnd = laneTargets[0];
    const trId = `rare_tr_${this.sys.id}_0`;
    const trFwd = unit(sub(trEnd, trStart));
    const trBasis = lookBasis(trFwd, Y_AXIS);
    const trObj = {
      alive: true,
      id: trId,
      convoyId: trId,
      isRareTransport: true,
      isConvoy: true,
      name: 'РЕДКИЙ ТРАНСПОРТНИК «ГЕРМЕС»',
      kind: 'freighter',
      faction: 'neutral',
      scale: 0.95,
      hp: 420,
      maxHp: 420,
      shield: 180,
      maxShield: 180,
      shieldDelay: 0,
      lootGoodId: trGoods[Math.floor(r() * trGoods.length)],
      scanned: false,
      pos: [...trStart],
      vel: mul(trFwd, 85),
      basis: trBasis,
      routeA: [...trStart],
      routeB: [...trEnd],
      t: 0.05,
      dirSign: 1,
      speed: 85,
      phase: 0.4,
    };
    this.npcs.push(trObj);
    this.worldTransports.push(trObj);

    const trRight = trBasis[0];
    const escMembers = [];
    for (let e = 0; e < 2; e++) {
      const sideOff = mul(trRight, (e === 0 ? -1 : 1) * 140);
      const dr = this._spawnDrone(add(trStart, sideOff), trStart, false, e === 0 ? 'interceptor' : 'raider');
      dr.isConvoy = true;
      dr.isWaveEnemy = false;
      dr.convoyId = trId;
      dr.convoySlot = e + 1;
      dr.name = `ОХРАНА · ${dr.name}`;
      dr.basis = trBasis;
      escMembers.push(dr);
    }
    this.worldConvoys.push({
      id: trId,
      kind: 'rare_transport',
      name: trObj.name,
      routeA: [...trStart],
      routeB: [...trEnd],
      t: 0.05,
      dirSign: 1,
      speed: 85,
      pos: [...trStart],
      basis: trBasis,
      engaged: false,
      transport: trObj,
      members: escMembers,
    });
  }

  _stepWorldConvoys(dt) {
    if (this.mode !== 'space' || !this.worldConvoys.length) return;
    for (const conv of this.worldConvoys) {
      const tr = conv.transport;
      if (conv.kind === 'rare_transport' && (!tr || !tr.alive)) continue;
      const aliveMembers = (conv.members || []).filter((m) => m.alive);
      if (conv.kind === 'fighter_convoy' && !aliveMembers.length) continue;

      const span = Math.max(1000, len(sub(conv.routeB, conv.routeA)));
      if (!conv.engaged || conv.kind === 'rare_transport') {
        conv.t += (conv.speed / span) * dt * conv.dirSign;
        if (conv.t >= 1.0) { conv.t = 1.0; conv.dirSign = -1; }
        else if (conv.t <= 0.0) { conv.t = 0.0; conv.dirSign = 1; }
        const nextPos = lerp3(conv.routeA, conv.routeB, conv.t);
        const move = sub(nextPos, conv.pos);
        const mLen = len(move);
        conv.pos = nextPos;
        if (mLen > 0.1) {
          conv.basis = lookBasis(mul(move, 1 / mLen), Y_AXIS);
        }
        if (tr && tr.alive) {
          tr.vel = mul(move, 1 / Math.max(0.01, dt));
          tr.pos = [...conv.pos];
          tr.basis = conv.basis;
          if (tr.shieldDelay > 0) tr.shieldDelay -= dt;
          else if (tr.shield < tr.maxShield) tr.shield = Math.min(tr.maxShield, tr.shield + 8 * dt);
        }
      }

      // Engage convoy fighters when player comes within 2400 m
      if (!conv.engaged && len(sub(this.ship.pos, conv.pos)) < 2400) {
        conv.engaged = true;
      }

      // Update V-formation escort positions while unengaged
      if (!conv.engaged) {
        const right = conv.basis[0], up = conv.basis[1], fwd = conv.basis[2];
        for (const m of aliveMembers) {
          const slot = m.convoySlot || 0;
          const off = slot === 0
            ? [0, 0, 0]
            : slot === 1
              ? add(mul(right, -75), add(mul(up, 14), mul(fwd, -85)))
              : add(mul(right, 75), add(mul(up, -14), mul(fwd, -85)));
          const targetP = add(conv.pos, off);
          m.home = [...conv.pos];
          m.vel = mul(sub(targetP, m.pos), 1 / Math.max(0.01, dt));
          m.pos = targetP;
          m.basis = conv.basis;
        }
      } else {
        for (const m of aliveMembers) {
          m.home = [...conv.pos];
        }
      }
    }
  }

  _triggerHitFeedback({
    surface = 'hull',
    weapon = 'laser',
    crit = false,
    kill = false,
    shieldBroke = false,
    toastText = '',
  } = {}) {
    const cs = this.combatState;
    if (cs) {
      cs.hitmarker = {
        until: this.time + (kill ? 0.28 : 0.18),
        kind: kill ? 'kill' : crit ? 'crit' : surface === 'shield' ? 'shield' : 'hull',
      };
      if (kill || crit) {
        cs.hitstop = Math.min(HITSTOP_MAX, Math.max(cs.hitstop || 0, kill ? 0.026 : 0.016));
      }
      if (toastText) {
        cs.toast = { text: toastText, until: this.time + 1.5 };
      }
    }
    if (shieldBroke) this.audio.playShieldBreak();
    if (kill) this.audio.playKillConfirm();
    else this.audio.playHitTyped(surface, weapon, crit);
  }

  _damageTransport(tr, dmg, fromPlayer, opts = null) {
    if (!tr || !tr.alive) return;
    tr.shieldDelay = 4.0;
    const wasShielded = (tr.shield || 0) > 0;
    let rem = dmg;
    let shieldAbsorbed = 0;
    if (wasShielded) {
      shieldAbsorbed = Math.min(tr.shield, rem);
      tr.shield -= shieldAbsorbed;
      rem -= shieldAbsorbed;
    }
    if (rem > 0) tr.hp -= rem;
    const shieldBroke = wasShielded && (tr.shield || 0) <= 0;
    const kill = tr.hp <= 0;
    if (fromPlayer) {
      const surface = shieldAbsorbed > 0 && rem <= 0 ? 'shield' : 'hull';
      this._triggerHitFeedback({
        surface,
        weapon: opts?.weapon || 'laser',
        crit: !!opts?.crit,
        kill,
        shieldBroke,
        toastText: kill ? 'ТРАНСПОРТ УНИЧТОЖЕН' : (shieldBroke ? 'ЩИТ ПРОБИТ' : ''),
      });
    }
    const conv = this.worldConvoys.find((c) => c.id === tr.convoyId);
    if (conv) conv.engaged = true;
    if (kill) {
      tr.alive = false;
      this._spawnBreakup('ship', tr.pos, tr.vel || [0, 0, 0], tr.basis, tr.scale || 1.0);
      this._spawnDuskExplosion(tr.pos, true);
      if (fromPlayer) {
        this._grantLootCargo(tr.lootGoodId || 'aether_cell', 240, 'ДОБЫЧА С ТРАНСПОРТА');
      }
    }
  }

  _onHullCollision() {
    if (this.gameMode !== 'free' || !this.freeProgress) return;
    const res = rollCollisionCargoLoss(this.freeProgress, 0.30);
    const lost = res && (res.lost || (res.name ? res : null));
    if (lost) {
      saveFreeProgress(this.freeProgress);
      this.ui?.showToast(`СТОЛКНОВЕНИЕ · ПОТЕРЯН ГРУЗ: ${lost.name || lost.id}`, 3.2);
    }
  }

  _getStationCollisionBounds(stObj) {
    if (!stObj) return { radLim: 2250, hLim: 4200 };
    if (stObj.useGangutHub || stObj.glbKey === 'gangutHub') return { radLim: 4400, hLim: 2450 };
    if (stObj.glbKey === 'stationKryon') return { radLim: 4850, hLim: 4450 };
    if (stObj.glbKey === 'stationOuter') return { radLim: 3250, hLim: 4250 };
    if (stObj.glbKey === 'stationIsf') return { radLim: 2250, hLim: 4200 };
    return { radLim: 2250, hLim: 4200 };
  }

  _testVenatorHull(worldPos, extraMargin = 0) {
    const ven = this.sys?.venator;
    if (!ven) return null;
    const vBasis = getVenatorBasis(this.sys);
    const rel = sub(worldPos, ven.pos);
    const lx = dot(rel, vBasis[0]);
    const ly = dot(rel, vBasis[1]);
    const lz = dot(rel, vBasis[2]);

    // venator_destroyer.glb has a baked 12.75 deg yaw & X-centroid offset (+565m) after recentering
    const yaw = 12.75 * (Math.PI / 180);
    const ca = Math.cos(yaw);
    const sa = Math.sin(yaw);
    const vx = lx * ca - lz * sa - 565;
    const vz = lx * sa + lz * ca;
    const vy = ly;

    const zMin = -5080 - extraMargin;
    const zMax = 5320 + extraMargin;
    if (vz <= zMin || vz >= zMax) return null;

    // Wedge half-width: stern (-5080..-2900) widens 680 -> 2500, main wedge (-2900..+5320) tapers 2500 -> 440
    const halfW = (vz < -2900
      ? mix(2500, 680, clamp((-2900 - vz) / 2180, 0, 1))
      : mix(440, 2500, clamp((5320 - vz) / 8220, 0, 1))) + extraMargin;

    // Main hull vertical bounds follow the GLB's deck camber from low stern to raised prow
    const hullYMin = (vz < -2900
      ? -1230
      : mix(-1200, -90, clamp((vz + 2900) / 8220, 0, 1))) - extraMargin;
    const hullYMax = (vz < -2900
      ? mix(-430, 190, clamp((vz + 5080) / 2180, 0, 1))
      : mix(190, 340, clamp((vz + 2900) / 8220, 0, 1))) + extraMargin;
    const inMain = Math.abs(vx) < halfW && vy > hullYMin && vy < hullYMax;

    // Dorsal bridge tower: vx in [-240, +620], vy in [hullYMax..1230], vz in [-2800, -820]
    const twMinX = -240 - extraMargin;
    const twMaxX = 620 + extraMargin;
    const twMaxY = 1230 + extraMargin;
    const twMinZ = -2800 - extraMargin;
    const twMaxZ = -820 + extraMargin;
    const inTower = vx > twMinX && vx < twMaxX && vy >= hullYMax - extraMargin && vy < twMaxY && vz > twMinZ && vz < twMaxZ;

    if (!inMain && !inTower) return null;

    let nx = 0;
    let ny = 0;
    let nz = 0;
    let pen = 10;
    if (inTower && vy >= hullYMax) {
      const px0 = vx - twMinX;
      const px1 = twMaxX - vx;
      const py1 = twMaxY - vy;
      const pz0 = vz - twMinZ;
      const pz1 = twMaxZ - vz;
      const minP = Math.min(px0, px1, py1, pz0, pz1);
      pen = minP;
      if (minP === px0) nx = -1;
      else if (minP === px1) nx = 1;
      else if (minP === py1) ny = 1;
      else if (minP === pz0) nz = -1;
      else nz = 1;
    } else {
      const px = halfW - Math.abs(vx);
      const py0 = vy - hullYMin;
      const py1 = hullYMax - vy;
      const pz0 = vz - zMin;
      const pz1 = zMax - vz;
      const minP = Math.min(px, py0, py1, pz0, pz1);
      pen = minP;
      if (minP === px) nx = vx >= 0 ? 1 : -1;
      else if (minP === py0) ny = -1;
      else if (minP === py1) ny = 1;
      else if (minP === pz0) nz = -1;
      else nz = 1;
    }

    const localN = [nx * ca + nz * sa, ny, -nx * sa + nz * ca];
    const worldN = unit(rotateMat3(vBasis, localN));
    return { worldN, pen };
  }

  _closestPointOnSegment(a, b, p) {
    const ab = sub(b, a);
    const ab2 = dot(ab, ab);
    const t = ab2 > 1e-6 ? clamp(dot(sub(p, a), ab) / ab2, 0, 1) : 0;
    const pt = add(a, mul(ab, t));
    return { pt, t, dist: len(sub(p, pt)) };
  }

  _initSurfaceAmbientTraffic(planet, data) {
    this.ambientTraffic = [];
    const r = rng((planet.seed || 4409) + 5519);
    const isCloud = planet.biome === 'cloud';
    const center = this.airPort ? this.airPort.pos : [this.ship.pos[0], 240, this.ship.pos[2]];
    const count = isCloud ? 12 : 9;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + r() * 0.45;
      const rad = isCloud ? (340 + r() * 880) : (460 + r() * 920);
      const px = center[0] + Math.cos(a) * rad;
      const pz = center[2] + Math.sin(a) * rad;
      const gh = (planet.hasSolidGround === false || !data?.cpuH16)
        ? 110
        : Math.max(0, sampleHeightmap(data.cpuH16, px, pz));
      const py = isCloud ? (160 + r() * 240) : (gh + 125 + r() * 210);
      const kind = i % 3 === 0 ? 'corvette' : 'scout';
      this.ambientTraffic.push({
        mode: 'surface_orbit',
        anchor: [...center],
        kind,
        scale: kind === 'corvette' ? 0.50 : (0.72 + r() * 0.25),
        trailCol: this._ambientPalette(i),
        angle: a,
        orbitRad: rad,
        speed: (i % 2 === 0 ? 1 : -1) * (0.095 + r() * 0.085),
        baseY: py,
        strafeAmp: 42 + r() * 58,
        strafeFreq: 0.72 + r() * 0.62,
        phase: r() * TAU,
        pos: [px, py, pz],
        basis: yawPitchRoll(a, 0, 0),
        trail: [],
        trailTick: 0,
      });
    }
  }

  _stepAmbientTraffic(dt) {
    if (!this.ambientTraffic || !this.ambientTraffic.length) return;
    const t = this.time;
    const invDt = 1 / Math.max(0.008, dt);

    for (const tr of this.ambientTraffic) {
      let nextPos;
      let bank = 0;

      if (tr.mode === 'dock_lane') {
        const laneSpan = 17200;
        tr.tCycle += (tr.speed / laneSpan) * dt * tr.dirSign;
        if (tr.tCycle > 1.0) {
          tr.tCycle = 1.0;
          tr.dirSign = -1;
          tr.trail.length = 0;
        } else if (tr.tCycle < 0.0) {
          tr.tCycle = 0.0;
          tr.dirSign = 1;
          tr.trail.length = 0;
        }
        const distR = mix(4800, 22000, tr.tCycle);
        const sLat = Math.sin(t * tr.strafeFreq + tr.phase) * tr.strafeAmp * smooth(0.05, 0.35, tr.tCycle);
        const sVert = Math.cos(t * tr.strafeFreq * 0.72 + tr.phase) * (tr.strafeAmp * 0.6);
        nextPos = add(
          add(tr.anchor, mul(tr.laneDir, distR)),
          add(mul(tr.laneSide, sLat), mul(tr.laneUp, sVert)),
        );
        bank = Math.cos(t * tr.strafeFreq + tr.phase) * 0.28 * tr.dirSign;
      } else if (tr.mode === 'surface_orbit') {
        tr.angle += tr.speed * dt;
        const strafe = Math.sin(t * tr.strafeFreq + tr.phase) * tr.strafeAmp;
        const rNow = tr.orbitRad + strafe;
        const nx = tr.anchor[0] + Math.cos(tr.angle) * rNow;
        const nz = tr.anchor[2] + Math.sin(tr.angle) * rNow;
        let ny = tr.baseY + Math.sin(t * tr.strafeFreq * 0.8 + tr.phase) * 34;
        if (this.activePlanet?.hasSolidGround !== false && this.planetData?.cpuH16) {
          const minY = Math.max(0, sampleHeightmap(this.planetData.cpuH16, nx, nz)) + 75;
          if (ny < minY) ny = minY;
        }
        nextPos = [nx, ny, nz];
        bank = Math.cos(t * tr.strafeFreq + tr.phase) * 0.36;
      } else {
        tr.angle += tr.speed * dt;
        const strafe = Math.sin(t * tr.strafeFreq + tr.phase) * tr.strafeAmp;
        const rNow = tr.orbitRad + strafe;
        nextPos = [
          tr.anchor[0] + Math.cos(tr.angle) * rNow,
          tr.anchor[1] + tr.heightOff + Math.cos(t * tr.strafeFreq * 0.78 + tr.phase) * (tr.strafeAmp * 0.85),
          tr.anchor[2] + Math.sin(tr.angle) * rNow,
        ];
        bank = Math.cos(t * tr.strafeFreq + tr.phase) * 0.34;
      }

      const move = sub(nextPos, tr.pos);
      const mLen = len(move);
      tr.pos = nextPos;
      if (mLen > 0.05 && mLen * invDt < 1200) {
        tr.basis = rollBasis(lookBasis(mul(move, 1 / mLen), Y_AXIS), bank);
      }

      tr.trailTick += dt;
      if (tr.trailTick >= 0.075) {
        tr.trailTick = 0;
        const backOff = tr.kind === 'corvette' ? -13.5 * tr.scale : -5.5 * tr.scale;
        tr.trail.push(add(tr.pos, mul(tr.basis[2], backOff)));
        if (tr.trail.length > 14) tr.trail.shift();
      }
    }
  }

  // -------------------------------------------------------------------------
  // EVERSPACE 2 Deep-Space Cruise Signal Encounters (Optional [C] Drop-Out!)
  // -------------------------------------------------------------------------
  _stepCruiseSignals(dt) {
    if (this.mode !== 'space' || this.warping || this.entryState !== 'none' || !this.shipAlive) {
      this.pendingCruiseEvent = null;
      return;
    }

    if (this.pendingCruiseEvent) {
      this.pendingCruiseEvent.timer -= dt;
      if (this.pendingCruiseEvent.timer <= 0 || this.ship.cruise < 0.25) {
        this.pendingCruiseEvent = null;
      }
      return;
    }

    // Only propose random cruise signals while cruising in open deep space away from planets/star/station/black hole!
    if (this.ship.cruise < 0.55 || this.sys.isBlackHoleSector) return;
    const sh = this.ship;
    if (this.sys.station && len(sub(sh.pos, this.sys.station.pos)) < 25000) return;
    for (const exSt of (this.sys.extraStations || [])) {
      if (len(sub(sh.pos, exSt.pos)) < 25000) return;
    }
    if (this.sys.abandonedStation && len(sub(sh.pos, this.sys.abandonedStation.pos)) < 25000) return;
    if (this.sys.star && len(sub(sh.pos, this.sys.star.pos)) < this.sys.star.dangerRadius + 25000) return;
    for (const pl of this.sys.planets) {
      if (len(sub(sh.pos, pl.pos)) < pl.atmoRadius + 18000) return;
    }

    this.cruiseEventCooldown -= dt;
    if (this.cruiseEventCooldown <= 0) {
      this.cruiseEventCooldown = 12 + Math.random() * 9;
      const type = CRUISE_EVENT_TYPES[this.cruiseEventCounter % CRUISE_EVENT_TYPES.length];
      this.cruiseEventCounter += 1;
      this.pendingCruiseEvent = { type, timer: 8.0, maxTimer: 8.0 };
      this.audio.playLockReady();
    }
  }

  _dropIntoCruiseEvent() {
    const ev = this.pendingCruiseEvent;
    if (!ev) return;
    this.pendingCruiseEvent = null;
    this.ship.cruiseOn = false;
    this.cruiseTarget = null;
    this.ship.vel = mul(this.ship.flightBasis[2], 140);
    this.audio.playUi('click');

    const sh = this.ship;
    const center = add(sh.pos, mul(sh.flightBasis[2], 780));
    const right = sh.flightBasis[0];
    const up = sh.flightBasis[1];
    const evId = `enc_${Date.now()}`;

    // Clear previous expired encounter entities cleanly
    this.drones = this.drones.filter((d) => !d.encounterId);
    this.npcs = this.npcs.filter((n) => !n.encounterId);
    this.worldConvoys = this.worldConvoys.filter((c) => !c.encounterId);
    this.worldTransports = this.worldTransports.filter((t) => !t.encounterId);

    const enc = { id: evId, kind: ev.type.id, label: ev.type.short, pos: center, resolved: false };

    if (ev.type.id === 'distress_freighter') {
      this.npcs.push({
        alive: true, id: `${evId}_fr`, encounterId: evId,
        name: 'СИГНАЛ SOS · ЛАЙНЕР «ВЕГА»', kind: 'freighter', faction: 'ally',
        scale: 0.95, drifting: true, pos: center, vel: [0, 0, 0],
        basis: yawPitchRoll(0.4, 0.08, 0.12), phase: 0,
      });
      const spawned = [];
      const mix = ['raider', 'interceptor', 'gunship'];
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU;
        const dr = this._spawnDrone(add(center, add(mul(right, Math.cos(a) * 260), mul(up, Math.sin(a) * 140))), center, false, mix[i % mix.length]);
        dr.encounterId = evId;
        spawned.push(dr);
      }
      if (this.gameMode === 'free') this.encounters.linkCruiseEncounter(enc, spawned);
      this.ui.pushRadio('keller', 'ЛАЙНЕР «ВЕГА» · SOS', 'Нас перехватили рейдеры между орбитами! Прикрой нас, пилот — реактор на исходе!', 6.2);
    } else if (ev.type.id === 'derelict_hulk') {
      this.npcs.push({
        alive: true, id: `${evId}_hulk`, encounterId: evId,
        name: 'ДРЕЙФУЮЩИЙ БАРК (ТИШИНА)', kind: 'freighter', faction: 'derelict',
        scale: 1.0, drifting: true, pos: center, vel: [0, 0, 0],
        basis: yawPitchRoll(1.2, -0.16, 0.35), phase: 0,
      });
      this.blackBoxes.push({
        id: `${evId}_bb`, encounterId: evId, isEncounterTarget: true,
        name: 'ЧЁРНЫЙ ЯЩИК БАРКА [V]', pos: add(center, [95, 30, -80]),
        logId: 'log_drift_salvage', scanned: false,
      });
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU;
        this.spaceClouds.push({
          pos: add(center, [Math.cos(a) * 180, (i - 1.5) * 40, Math.sin(a) * 180]),
          radius: 190, col: [0.24, 0.48, 0.62], seed: 40 + i * 17,
        });
      }
      this.ui.pushRadio('ariadne', 'АРИАДНА · НАХОДКА', 'Обнаружен брошенный транспорт без пробоин. У его кормы мигает чёрный ящик — просканируй импульсом [V].', 6.2);
    } else if (ev.type.id === 'patrol_skirmish') {
      for (let i = 0; i < 2; i++) {
        const off = mul(right, (i === 0 ? -1 : 1) * 180);
        this.npcs.push({
          alive: true, id: `${evId}_corv_${i}`, encounterId: evId,
          name: `ПАТРУЛЬ-0${i + 1}`, kind: 'corvette', faction: 'ally', scale: 1.0,
          pos: add(center, off), home: [...center], vel: [0, 0, 0], basis: yawPitchRoll(0, 0, 0),
          angle: i * 3.1, orbitRad: 260, orbitSpd: 0.25, heightOff: 0, phase: i * 1.4, fireCd: 0.6,
        });
      }
      const spawned = [];
      const mix = ['interceptor', 'raider', 'gunship'];
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.5;
        const dr = this._spawnDrone(add(center, [Math.cos(a) * 320, (i - 1) * 85, Math.sin(a) * 320]), center, false, mix[i % mix.length]);
        dr.encounterId = evId;
        spawned.push(dr);
      }
      if (this.gameMode === 'free') this.encounters.linkCruiseEncounter(enc, spawned);
      this.ui.pushRadio('keller', 'ПАТРУЛЬ СЕКТОРА', 'Вышли прямо на рейдеров у пояса! Помоги добить дронов, пилот!', 5.6);
    } else if (ev.type.id === 'convoy_ambush') {
      const basis = lookBasis(sh.flightBasis[2], Y_AXIS);
      const classes = ['gunship', 'interceptor', 'raider'];
      const vOffsets = [[0, 0, 0], add(mul(right, -75), mul(up, 14)), add(mul(right, 75), mul(up, -14))];
      const members = [];
      for (let i = 0; i < 3; i++) {
        const dr = this._spawnDrone(add(center, vOffsets[i]), center, false, classes[i]);
        dr.encounterId = evId;
        dr.isConvoy = true;
        dr.isWaveEnemy = false;
        dr.convoyId = evId;
        dr.convoySlot = i;
        dr.name = `КОНВОЙ · ${dr.name}`;
        dr.basis = basis;
        members.push(dr);
      }
      this.worldConvoys.push({
        id: evId, encounterId: evId, kind: 'fighter_convoy', name: 'ПИРАТСКИЙ КОНВОЙ (3x)',
        routeA: [...center], routeB: add(center, mul(sh.flightBasis[2], 12000)),
        t: 0, dirSign: 1, speed: 120, pos: [...center], basis, engaged: true, members,
      });
      this.ui.pushRadio('keller', 'ТРЕВОГА · КОНВОЙ', 'Перехвачен боевой клин из трёх истребителей! Уничтожь конвой за награду и трофеи!', 5.8);
    } else if (ev.type.id === 'rare_transport') {
      const trBasis = lookBasis(sh.flightBasis[2], Y_AXIS);
      const trObj = {
        alive: true, id: `${evId}_tr`, encounterId: evId, convoyId: evId,
        isRareTransport: true, isConvoy: true,
        name: 'РЕДКИЙ ТРАНСПОРТНИК «ОРИОН-7»', kind: 'freighter', faction: 'neutral',
        scale: 0.95, hp: 420, maxHp: 420, shield: 180, maxShield: 180, shieldDelay: 0,
        lootGoodId: 'aether_cell', scanned: false,
        pos: [...center], vel: mul(sh.flightBasis[2], 70), basis: trBasis,
        routeA: [...center], routeB: add(center, mul(sh.flightBasis[2], 14000)),
        t: 0, dirSign: 1, speed: 70, phase: 0,
      };
      this.npcs.push(trObj);
      this.worldTransports.push(trObj);
      const esc = [];
      for (let i = 0; i < 2; i++) {
        const dr = this._spawnDrone(add(center, mul(right, (i === 0 ? -1 : 1) * 145)), center, false, i === 0 ? 'interceptor' : 'raider');
        dr.encounterId = evId;
        dr.isConvoy = true;
        dr.isWaveEnemy = false;
        dr.convoyId = evId;
        dr.convoySlot = i + 1;
        dr.name = `ОХРАНА · ${dr.name}`;
        dr.basis = trBasis;
        esc.push(dr);
      }
      this.worldConvoys.push({
        id: evId, encounterId: evId, kind: 'rare_transport', name: trObj.name,
        routeA: [...center], routeB: add(center, mul(sh.flightBasis[2], 14000)),
        t: 0, dirSign: 1, speed: 70, pos: [...center], basis: trBasis,
        engaged: false, transport: trObj, members: esc,
      });
      this.ui.pushRadio('ariadne', 'АРИАДНА · ТРАНСПОРТ', 'Редкий грузовой транспортник на маршруте! Просканируй [V] или перехвати конвой ради редкого груза.', 6.0);
    } else {
      // swarm_anomaly
      this.blackBoxes.push({
        id: `${evId}_sw`, encounterId: evId, isEncounterTarget: true,
        name: 'ЯДРО АНОМАЛИИ 11.4С [V]', pos: center,
        logId: 'log_swarm_pulse', scanned: false,
      });
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        this.spaceClouds.push({
          pos: add(center, [Math.cos(a) * 165, (i - 2.5) * 45, Math.sin(a) * 165]),
          radius: 210, col: [0.34, 0.16, 0.52], seed: 88 + i * 13,
        });
      }
      this.swarmGlitch = 0.68;
      this.audio.playSwarmStatic();
      this.ui.pushRadio('varga', 'Д-Р ВАРГА · АНОМАЛИЯ', 'Перед тобой дрейфующий сгусток микрокристаллов! Подойди и сними спектр локатором [V].', 6.2);
    }

    this.activeEncounter = enc;
    this.ui.showToast(`ВЫХОД ИЗ КРУИЗА: ${ev.type.short}`, 2.8);
  }

  _stepActiveEncounter(dt) {
    const enc = this.activeEncounter;
    if (!enc || enc.resolved || this.mode !== 'space') return;
    if (len(sub(this.ship.pos, enc.pos)) > 16000) {
      this.activeEncounter = null;
      return;
    }
    if (enc.kind === 'distress_freighter' || enc.kind === 'patrol_skirmish') {
      const left = this.drones.filter((d) => d.alive && d.encounterId === enc.id).length;
      if (left === 0) {
        const stats = this.getActiveShipStats();
        enc.resolved = true;
        this.ship.shield = stats.maxShield;
        this.ship.armor = stats.maxArmor;
        this.ship.hull = stats.maxHull;
        if (this.gameMode === 'free') this.addCredits(120);
        this.audio.playPickup();
        this.ui.showToast('СОБЫТИЕ ЗАВЕРШЕНО · ЩИТЫ И ОБШИВКА ВОССТАНОВЛЕНЫ!', 3.6);
        this.ui.pushRadio('keller', 'ЭФИР · БЛАГОДАРНОСТЬ', 'Угроза снята! Передаём тебе ремонтный импульс — чистого космоса, пилот.', 5.4);
      }
    } else if (enc.kind === 'convoy_ambush') {
      const left = this.drones.filter((d) => d.alive && d.encounterId === enc.id).length;
      if (left === 0) {
        enc.resolved = true;
        this._grantLootCargo('pirate_decoders', 180, 'КОНВОЙ УНИЧТОЖЕН');
        this.audio.playPickup();
      }
    } else if (enc.kind === 'rare_transport') {
      const tr = this.worldTransports.find((t) => t.encounterId === enc.id);
      if (tr && (!tr.alive || tr.scanned)) {
        enc.resolved = true;
        if (this.gameMode === 'free') this.addCredits(100);
        this.audio.playPickup();
      }
    } else {
      const pendingBb = this.blackBoxes.some((b) => b.encounterId === enc.id && !b.scanned);
      if (!pendingBb) {
        enc.resolved = true;
        this.ui.showToast('АНОМАЛИЯ ИССЛЕДОВАНА · ДАННЫЕ В АРХИВЕ [J]', 3.2);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Living NPC Fleet & Linear 4-Act Story Engine
  // -------------------------------------------------------------------------
  _stepNpcs(dt) {
    if (this.mode === 'surface') {
      if (this.airPort) {
        const ap = this.airPort.pos;
        for (const npc of this.npcs) {
          if (!npc.alive || npc.kind !== 'freighter') continue;
          npc.angle += npc.orbitSpd * dt;
          const anchor = npc.orbitAnchor || ap;
          const nx = anchor[0] + Math.cos(npc.angle) * npc.orbitRad;
          const ny = anchor[1] + npc.heightOff + Math.sin(npc.angle * 1.5 + npc.phase) * 18;
          const nz = anchor[2] + Math.sin(npc.angle) * npc.orbitRad;
          const move = sub([nx, ny, nz], npc.pos);
          npc.vel = mul(move, 1 / Math.max(0.01, dt));
          npc.pos = [nx, ny, nz];
          if (len(move) > 0.01) npc.basis = lookBasis(move, Y_AXIS);
        }
      }
      return;
    }
    const stPos = this.sys.station ? this.sys.station.pos : (this.sys.venator ? this.sys.venator.pos : [0, 0, 0]);

    for (const npc of this.npcs) {
      if (!npc.alive || npc.isRareTransport) continue;
      if (npc.drifting) {
        // Silent derelict Condor rolls almost imperceptibly in zero-G
        const a = 0.75 + Math.sin(this.time * 0.06) * 0.08;
        npc.basis = yawPitchRoll(a, 0.14 + Math.cos(this.time * 0.05) * 0.04, 0.22);
        continue;
      }

      if (npc.kind === 'freighter') {
        npc.angle += npc.orbitSpd * dt;
        const nx = stPos[0] + Math.cos(npc.angle) * npc.orbitRad;
        const ny = stPos[1] + npc.heightOff + Math.sin(npc.angle * 1.5 + npc.phase) * 45;
        const nz = stPos[2] + Math.sin(npc.angle) * npc.orbitRad;
        const move = sub([nx, ny, nz], npc.pos);
        npc.vel = mul(move, 1 / Math.max(0.01, dt));
        npc.pos = [nx, ny, nz];
        if (len(move) > 0.01) npc.basis = lookBasis(move, Y_AXIS);
      } else if (npc.kind === 'corvette') {
        let threat = null;
        let minD = 1850;
        for (const dr of this.drones) {
          if (!dr.alive) continue;
          const d = len(sub(dr.pos, npc.pos));
          if (d < minD) { minD = d; threat = dr; }
        }
        if (!threat && this.boss?.alive && len(sub(this.boss.pos, npc.pos)) < 2400) {
          threat = this.boss;
          minD = len(sub(this.boss.pos, npc.pos));
        }
        let desiredDir;
        if (threat) {
          const toT = unit(sub(threat.pos, npc.pos));
          const side = unit([-toT[2], 0, toT[0]]);
          const w = minD < 280 ? -0.55 : minD > 580 ? 0.85 : 0.25;
          desiredDir = unit(add(mul(toT, w), mul(side, Math.sin(this.time * 0.8 + npc.phase) > 0 ? 0.8 : -0.8)));
          npc.fireCd -= dt;
          if (npc.fireCd <= 0 && minD < 980 && dot(toT, npc.basis[2]) > 0.55) {
            npc.fireCd = 0.72 + Math.random() * 0.45;
            this.projectiles.push({
              alive: true, fromPlayer: false, faction: 'ally',
              pos: add(npc.pos, mul(toT, 16)), vel: mul(toT, 620), damage: 14, life: 1.9,
            });
          }
        } else {
          npc.angle += npc.orbitSpd * dt;
          const target = [
            stPos[0] + Math.cos(npc.angle) * npc.orbitRad,
            stPos[1] + npc.heightOff + Math.sin(this.time * 0.4 + npc.phase) * 85,
            stPos[2] + Math.sin(npc.angle) * npc.orbitRad,
          ];
          desiredDir = unit(sub(target, npc.pos));
        }
        const tv = mul(desiredDir, 122);
        npc.vel = [damp(npc.vel[0], tv[0], 2.8, dt), damp(npc.vel[1], tv[1], 2.8, dt), damp(npc.vel[2], tv[2], 2.8, dt)];
        npc.pos = add(npc.pos, mul(npc.vel, dt));
        if (len(npc.vel) > 1) npc.basis = lookBasis(npc.vel, Y_AXIS);
      } else {
        npc.angle += npc.orbitSpd * dt;
        const strafe = Math.sin(this.time * 1.45 + npc.phase) * (npc.strafeAmp || 70);
        const target = [
          npc.home[0] + Math.cos(npc.angle) * (npc.orbitRad + strafe),
          npc.home[1] + npc.heightOff + Math.cos(this.time * 1.1 + npc.phase) * 58,
          npc.home[2] + Math.sin(npc.angle) * (npc.orbitRad + strafe),
        ];
        const move = sub(target, npc.pos);
        const tv = mul(unit(move), clamp(len(move) * 1.2, 42, 145));
        npc.vel = [damp(npc.vel[0], tv[0], 3.2, dt), damp(npc.vel[1], tv[1], 3.2, dt), damp(npc.vel[2], tv[2], 3.2, dt)];
        npc.pos = add(npc.pos, mul(npc.vel, dt));
        if (len(npc.vel) > 1) npc.basis = rollBasis(lookBasis(npc.vel, Y_AXIS), Math.cos(this.time * 1.45 + npc.phase) * 0.52);
      }
    }

    if (this.boss && this.boss.alive) {
      const b = this.boss;
      b.phase += dt * 0.25;
      const toPlayer = sub(this.ship.pos, b.pos);
      const d = len(toPlayer);
      const orbitDist = b.isFreeBoss ? 680 : 560;
      const orbitTarget = add(b.home, [Math.cos(b.phase) * orbitDist, Math.sin(b.phase * 1.4) * 130, Math.sin(b.phase) * orbitDist]);
      const dir = unit(d < 1900 ? add(mul(unit(toPlayer), 0.35), mul(unit(sub(orbitTarget, b.pos)), 0.65)) : sub(orbitTarget, b.pos));
      const tv = mul(dir, b.speed || 58);
      b.vel = [damp(b.vel[0], tv[0], 1.5, dt), damp(b.vel[1], tv[1], 1.5, dt), damp(b.vel[2], tv[2], 1.5, dt)];
      b.pos = add(b.pos, mul(b.vel, dt));
      if (len(b.vel) > 1) {
        const curQ = basisToQ(b.basis);
        const tgtQ = basisToQ(lookBasis(b.vel, Y_AXIS));
        b.basis = qToBasis(qSlerp(curQ, tgtQ, clamp(dt * 2.2, 0, 1)));
      }
      if (b.isFreeBoss) this.encounters.syncZonePositions(b);
      this.storyHudState.bossPct = clamp((b.hp / b.maxHp) * 100, 0, 100);

      // Shield regeneration & subsystem effects for Multi-Zone Free Mode Bosses
      if (b.isFreeBoss) {
        if (b.maxShield > 0 && b.shield < b.maxShield && (b.shieldRegen || 0) > 0) {
          b.shield = Math.min(b.maxShield, b.shield + b.shieldRegen * dt);
        }
        // Omega: Drone Bay spawns up to 2 escort interceptors every 14s while intact
        if (this.encounters.hasAliveZoneRole(b, 'drone_bay')) {
          b.droneSpawnCd = (b.droneSpawnCd ?? 6) - dt;
          if (b.droneSpawnCd <= 0) {
            b.droneSpawnCd = 14.0;
            const escorts = this.drones.filter((dr) => dr.alive && dr.bossEscort).length;
            if (escorts < 2) {
              const bayZ = b.zones.find((z) => z.alive && z.role === 'drone_bay');
              const sPos = bayZ ? [...bayZ.worldPos] : add(b.pos, [0, -25, 25]);
              const esc = this._spawnDrone(sPos, b.pos, false, 'interceptor');
              if (esc) esc.bossEscort = true;
            }
          }
        }
        // Omega: Jammer Spire emits Swarm glitch & shield surge every 11s while intact
        if (this.encounters.hasAliveZoneRole(b, 'jammer')) {
          b.jammerCd = (b.jammerCd ?? 7.5) - dt;
          if (b.jammerCd <= 0) {
            b.jammerCd = 11.0;
            if (d < 1900) {
              this.swarmGlitch = Math.max(this.swarmGlitch, 0.72);
              this.audio.playSwarmStatic();
            }
            b.shield = Math.min(b.maxShield, b.shield + 75);
          }
        }
      }

      // Proximity Swarm interference near the Omega boss!
      if (d < 850 && (!b.isFreeBoss || b.archetypeId === 'omega')) {
        this.swarmGlitch = Math.max(this.swarmGlitch, (1 - d / 850) * 0.45);
      }

      b.fireCd -= dt;
      if (b.fireCd <= 0 && d < 1700 && this.shipAlive && !this.transitions?.active) {
        b.fireCd = b.fireRate || 1.65;
        const aim = unit(sub(add(this.ship.pos, mul(this.ship.vel, d / 540)), b.pos));
        if (b.isFreeBoss && b.archetypeId === 'bastion') {
          const leftWing = b.zones.find((z) => z.id === 'gunwing_l' && z.alive);
          const rightWing = b.zones.find((z) => z.id === 'gunwing_r' && z.alive);
          const activeWings = [leftWing, rightWing].filter(Boolean);
          if (activeWings.length) {
            for (const w of activeWings) {
              const wAim = unit(sub(add(this.ship.pos, mul(this.ship.vel, d / 540)), w.worldPos));
              this.projectiles.push({
                alive: true, fromPlayer: false, faction: 'enemy',
                pos: [...w.worldPos], vel: mul(wAim, 530), damage: 14, life: 2.8,
              });
            }
          } else {
            this.projectiles.push({
              alive: true, fromPlayer: false, faction: 'enemy',
              pos: add(b.pos, rotateMat3(b.basis, [0, 1, 22])), vel: mul(aim, 500), damage: 11, life: 2.6,
            });
          }
        } else if (b.isFreeBoss && b.archetypeId === 'leviathan') {
          const lanceAlive = this.encounters.hasAliveZoneRole(b, 'lance');
          if (lanceAlive) {
            const lPos = b.zones.find((z) => z.role === 'lance' && z.alive).worldPos;
            const lAim = unit(sub(add(this.ship.pos, mul(this.ship.vel, d / 640)), lPos));
            this.projectiles.push({
              alive: true, fromPlayer: false, faction: 'enemy',
              pos: [...lPos], vel: mul(lAim, 640), damage: 22, life: 3.0,
            });
          }
          for (const s of [-1, 1]) {
            this.projectiles.push({
              alive: true, fromPlayer: false, faction: 'enemy',
              pos: add(b.pos, rotateMat3(b.basis, [s * 20, 2, 16])),
              vel: mul(aim, 500), damage: 12, life: 2.8,
            });
          }
        } else {
          for (const s of [-1, 1]) {
            this.projectiles.push({
              alive: true, fromPlayer: false, faction: 'enemy',
              pos: add(b.pos, rotateMat3(b.basis, [s * 16, 1, 18])),
              vel: mul(aim, 520), damage: 15, life: 2.8,
            });
          }
        }
      }
    }
  }

  _stepStory(dt) {
    if (this.pendingStoryCutscene) {
      this.storyCutsceneDelay -= dt;
      if (this.storyCutsceneDelay <= 0) {
        const next = this.pendingStoryCutscene;
        this.pendingStoryCutscene = null;
        next();
      }
      return;
    }

    // Station docking proximity + auto-repair near ALL orbital docks (primary + extra stations!)
    let closestSt = null;
    let closestStD = 1e9;
    if (this.mode === 'space') {
      const allSt = [
        ...(this.sys.station ? [this.sys.station] : []),
        ...(this.sys.extraStations || []),
      ];
      for (const stObj of allSt) {
        const d = len(sub(stObj.pos, this.ship.pos));
        if (d < closestStD) { closestStD = d; closestSt = stObj; }
      }
    }
    this.nearStationObj = closestSt && this.mode === 'space' && this.entryState === 'none' && !this.warping
      && closestStD < ((closestSt.dockRadius || 6500) + 460) ? closestSt : null;
    this.nearStation = !!this.nearStationObj;
    if (closestSt && this.mode === 'space' && closestStD < (closestSt.dockRadius || 6500)) {
      const stats = this.getActiveShipStats();
      this.ship.armor = Math.min(stats.maxArmor, this.ship.armor + dt * 28);
      this.ship.hull = Math.min(stats.maxHull, this.ship.hull + dt * 28);
    }

    // Atmospheric radio & ghostly 11-second echoes (Story mode only — keep Free Flight ultra-clean!)
    if (this.gameMode === 'story' && this.mode === 'space' && !this.warping && this.entryState === 'none') {
      this.radioTimer -= dt;
      if (this.radioTimer <= 0 && !this.ui.radio) {
        this.radioTimer = 21 + Math.random() * 12;
        const pool = AMBIENT_RADIO[this.sys.id] || AMBIENT_RADIO.ceto;
        const msg = pool[this.radioIdx % pool.length];
        this.radioIdx += 1;
        this.ui.pushRadio(msg.speaker, msg.tag, msg.text, 5.8);
        if (msg.speaker === 'ghost') {
          this.swarmGlitch = Math.max(this.swarmGlitch, 0.36);
          this.audio.playSwarmStatic();
        }
      }
    }

    if (this.gameMode !== 'story') return;

    const stage = this.progress.storyStage;
    if (stage === 'act1_approach' && this.mode === 'space' && this.sys.id === 'ceto') {
      const condor = this.npcs.find((n) => n.id === 'condor_hulk');
      if (condor) {
        const d = len(sub(condor.pos, this.ship.pos));
        this.storyHudState.distStr = formatDist(d);
        if (d < 620) this.swarmGlitch = Math.max(this.swarmGlitch, (1 - d / 620) * 0.35);
      }
    } else if (stage === 'act1_defend' && this.mode === 'space' && this.sys.id === 'ceto') {
      const left = this.drones.filter((dr) => dr.alive && dr.isMissionRaider).length;
      this.storyHudState.kills = Math.max(0, 4 - left);
      if (left === 0) {
        this.progress.storyStage = 'act2_verdant';
        saveProgress(this.progress);
        this.storyCutsceneDelay = 1.2;
        this.pendingStoryCutscene = () => {
          this._playCutscene('act1_station', () => {
            this.waypointId = 'verdant';
            this._enterFlightFromCutscene('АКТ II: ЛЕТИТЕ К ВЕРДАНТУ (2С ЗАХВАТ → [C]) И ВОЙДИТЕ [F]');
          });
        };
      }
    } else if (stage === 'act2_buoys' && this.mode === 'surface') {
      // Flying straight through a hovering aerial buoy ring also syncs it!
      for (const b of this.aeroBuoys) {
        if (!b.scanned && len(this.wrapSurfaceRel(b.pos)) < 82) this._syncAeroBuoy(b);
      }
      const synced = this.aeroBuoys.filter((b) => b.scanned).length;
      this.storyHudState.buoys = synced;
      if (this.aeroBuoys.length === 3 && synced === 3) {
        this.progress.storyStage = 'act3_caldera';
        saveProgress(this.progress);
        this.storyCutsceneDelay = 1.2;
        this.pendingStoryCutscene = () => {
          this._playCutscene('act2_verdant', () => {
            this.waypointId = 'caldera';
            this._enterFlightFromCutscene('АКТ III: ПОДНИМИТЕСЬ НА ОРБИТУ И ЛЕТИТЕ К КАЛЬДЕРЕ');
          });
        };
      }
    } else if (stage === 'act3_buoys' && this.mode === 'surface') {
      for (const b of this.aeroBuoys) {
        if (!b.scanned && len(this.wrapSurfaceRel(b.pos)) < 85) this._syncAeroBuoy(b);
      }
      const synced = this.aeroBuoys.filter((b) => b.scanned).length;
      this.storyHudState.buoys = synced;
      if (this.aeroBuoys.length === 2 && synced === 2) {
        this.progress.storyStage = 'act4_jump';
        saveProgress(this.progress);
        this.storyCutsceneDelay = 1.2;
        this.pendingStoryCutscene = () => {
          this._playCutscene('act3_caldera', () => {
            this._enterFlightFromCutscene('АКТ IV: ВЫЙДИТЕ НА ОРБИТУ, ОТКРОЙТЕ КАРТУ [M] → ПРЫЖОК В КРИОН');
          });
        };
      }
    }
  }

  // -------------------------------------------------------------------------
  // Weapons, Dusk-Sim Missiles, Particles & Multi-Part Breakup
  // -------------------------------------------------------------------------
  _puff(type, pos, size, vel, grow, life, grav = 0) {
    if (this.particles.length >= 1350) this.particles.shift();
    this.particles.push({
      type, pos: [...pos], size, vel: [...vel], grow, age: 0, life, grav, seed: Math.random(),
    });
  }

  _spawnDuskExplosion(pos, big = false, quiet = false) {
    if (!quiet) this.audio.playExplosion(big);
    this._puff(PT.RING, pos, big ? 8 : 5, [0, 0, 0], big ? 76 : 44, big ? 0.85 : 0.55);
    const nFire = big ? 18 : 10;
    for (let i = 0; i < nFire; i++) {
      const a = Math.random() * TAU, el = (Math.random() - 0.35) * 1.4;
      const spd = (big ? 16 : 9) + Math.random() * (big ? 32 : 16);
      this._puff(PT.FIRE, add(pos, [(Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6]),
        (big ? 6 : 3.5) + Math.random() * (big ? 7 : 4),
        [Math.cos(a) * Math.cos(el) * spd, Math.sin(el) * spd + 5, Math.sin(a) * Math.cos(el) * spd],
        big ? 14 : 9, 0.55 + Math.random() * 0.55);
    }
    const nSpark = big ? 20 : 9;
    for (let i = 0; i < nSpark; i++) {
      const a = Math.random() * TAU, el = (Math.random() - 0.3) * 1.8;
      const spd = 28 + Math.random() * 62;
      this._puff(PT.SPARK, pos, 0.8 + Math.random() * 0.9,
        [Math.cos(a) * Math.cos(el) * spd, Math.sin(el) * spd, Math.sin(a) * Math.cos(el) * spd],
        0, 0.55 + Math.random() * 0.65, this.mode === 'surface' ? 32 : 0);
    }
    const nSoot = big ? 10 : 4;
    for (let i = 0; i < nSoot; i++) {
      const a = Math.random() * TAU, spd = 6 + Math.random() * 14;
      this._puff(PT.SOOT, add(pos, [(Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9]),
        (big ? 7 : 4) + Math.random() * 6, [Math.cos(a) * spd, 4 + Math.random() * 10, Math.sin(a) * spd],
        big ? 9 : 5, 1.6 + Math.random() * 1.6);
    }
  }

  _spawnBlasterImpact(pos, normalOrKind = 'ground', kindOpt = null, fxOpts = null) {
    const normal = Array.isArray(normalOrKind) ? normalOrKind : null;
    const kind = Array.isArray(normalOrKind) ? (kindOpt || 'ground') : (normalOrKind || 'ground');

    if (kind === 'water') {
      // Water splash droplets + compact expanding water ripple ring!
      this._spawnSurfaceBlast(pos, true, false);
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * TAU;
        const spd = 6 + Math.random() * 14;
        this._puff(
          PT.SPRAY,
          [pos[0] + Math.cos(a) * 1.4, pos[1] + 0.5, pos[2] + Math.sin(a) * 1.4],
          1.4 + Math.random() * 1.5,
          [Math.cos(a) * spd, 12 + Math.random() * 16, Math.sin(a) * spd],
          3.0,
          0.55 + Math.random() * 0.35,
          28,
        );
      }
      if (!fxOpts?.quiet) this.audio.playHitTyped('hull', fxOpts?.weapon || 'laser', false);
    } else if (kind === 'metal' || kind === 'shield' || kind === 'hull' || kind === 'crit' || kind === 'kill') {
      // Typed ricochet / shield / armor sparks + compact shock ring + progFx quad bursts (zero PT.FIRE!)
      const surface = kind === 'shield' ? 'shield' : kind === 'crit' ? 'crit' : 'hull';
      spawnTypedHitFx({
        pos,
        normal,
        surface,
        crit: kind === 'crit' || !!fxOpts?.crit,
        kill: kind === 'kill' || !!fxOpts?.kill,
        puff: (t, p, sz, v, g, l, gr) => this._puff(t, p, sz, v, g, l, gr),
        fxBursts: this.combatFxBursts,
      });
      if (!fxOpts?.quiet) {
        this.audio.playHitTyped(surface === 'crit' ? 'hull' : surface, fxOpts?.weapon || 'laser', !!(kind === 'crit' || fxOpts?.crit));
      }
    } else {
      // Terrain / rock / tree impact: flying sparks + dust plume + ground flash ring (zero PT.FIRE!)
      this._spawnSurfaceBlast(pos, false, false);
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * TAU;
        const spd = 14 + Math.random() * 28;
        this._puff(
          PT.SPARK,
          pos,
          0.65 + Math.random() * 0.65,
          [Math.cos(a) * spd, 12 + Math.random() * 20, Math.sin(a) * spd],
          0,
          0.38 + Math.random() * 0.34,
          30,
        );
      }
      for (let i = 0; i < 2; i++) {
        const a = Math.random() * TAU;
        this._puff(
          PT.SOOT,
          [pos[0] + Math.cos(a) * 1.6, pos[1] + 1.0, pos[2] + Math.sin(a) * 1.6],
          2.4 + Math.random() * 1.8,
          [Math.cos(a) * 6, 4 + Math.random() * 6, Math.sin(a) * 6],
          4.2,
          0.75 + Math.random() * 0.45,
        );
      }
      if (!fxOpts?.quiet) this.audio.playHitTyped('hull', fxOpts?.weapon || 'laser', false);
    }
  }

  _firePrimary() {
    const sh = this.ship;
    if (sh.overheated || sh.fireCd > 0 || !this.shipAlive) return;
    const stats = this.getActiveShipStats();
    sh.fireCd = stats.fireCooldown;
    sh.heat = clamp(sh.heat + 0.088, 0, 1);
    if (sh.heat >= 0.995) {
      sh.overheated = true;
      this.ui.showToast('ПЕРЕГРЕВ ОРУДИЙ!', 1.2);
    }
    this.muzzleGlow = 0;
    let aimTargetPos = null;
    let aimTargetVel = null;
    if (this.lockedEnemy?.obj?.alive) {
      if (this.lockedEnemy.kind === 'boss' && Array.isArray(this.boss?.zones)) {
        let bestAlign = 0.95;
        for (const z of this.boss.zones) {
          if (!z.alive) continue;
          const zPos = z.worldPos || this.encounters.getZoneWorldPos(this.boss, z);
          const a = dot(unit(sub(zPos, sh.pos)), sh.basis[2]);
          if (a > bestAlign) {
            bestAlign = a;
            aimTargetPos = zPos;
            aimTargetVel = this.boss.vel || [0, 0, 0];
          }
        }
      }
      if (!aimTargetPos) {
        aimTargetPos = this.lockedEnemy.pos;
        aimTargetVel = this.lockedEnemy.vel || [0, 0, 0];
      }
    }
    const aimDir = computeAimVector(sh.basis, sh.pos, this.mouseAim, aimTargetPos, aimTargetVel, 780);
    const boltVel = add(sh.vel, mul(aimDir, 780));
    const muzzles = stats.muzzles || [[-2.15, -0.18, 3.6], [2.15, -0.18, 3.6]];
    const zLead = this.cameraMode === 1 ? 2.1 : 0.0;
    for (const mOff of muzzles) {
      const muzzle = add(sh.pos, rotateMat3(sh.basis, [mOff[0], mOff[1], mOff[2] + zLead]));
      this.projectiles.push({
        alive: true, fromPlayer: true, faction: 'player',
        pos: muzzle, prevPos: [...muzzle], spawnPos: [...muzzle], dist: 0,
        vel: boltVel, damage: stats.damage, life: 1.85,
      });
    }
    if (this.combatState) {
      this.combatState.recoilKick = clamp((this.combatState.recoilKick || 0) + 0.14, 0, 0.35);
    }
    this.audio.playLaser();
  }

  _fireMissile() {
    const sh = this.ship;
    if (this.missilesReady <= 0 || sh.missileCd > 0 || !this.shipAlive) return;
    const stats = this.getActiveShipStats();
    this.missilesReady -= 1;
    sh.missileCd = 0.55;

    const fwd = sh.basis[2];
    let best = null;
    let bestScore = 1e9;
    const consider = (obj, kind, posOverride = null, bonus = 1.0) => {
      if (!obj || !obj.alive) return;
      const pos = posOverride || obj.pos;
      const rel = sub(pos, sh.pos);
      const d = len(rel);
      if (d > 2600 || d < 20) return;
      const align = dot(unit(rel), fwd);
      if (align < 0.62) return;
      const sc = d * (1.22 - align) * bonus;
      if (sc < bestScore) { bestScore = sc; best = { obj, kind }; }
    };
    if (this.mode === 'space' && this.boss?.alive) {
      if (Array.isArray(this.boss.zones)) {
        for (const z of this.boss.zones) {
          if (z.alive) consider(z, 'boss_zone', z.worldPos || this.encounters.getZoneWorldPos(this.boss, z), 0.52);
        }
      }
      consider(this.boss, 'boss', null, 0.72);
    }
    for (const dr of this.drones) {
      const bonus = this.lockedEnemy?.obj === dr ? 0.45 : 0.8;
      consider(dr, 'drone', null, bonus);
    }
    for (const tr of this.worldTransports) {
      const bonus = this.lockedEnemy?.obj === tr ? 0.45 : 0.85;
      consider(tr, 'transport', null, bonus);
    }

    const lockedBonus = !!(this.combatState?.lockReady && best);
    const damageMult = lockedBonus ? 1.20 : 1.0;
    const turnMult = lockedBonus ? 1.45 : 1.0;

    this.missileRailFlip *= -1;
    const startPos = add(sh.pos, rotateMat3(sh.basis, [this.missileRailFlip * 3.15, -0.46, 0.2]));
    const dropVel = add(mul(fwd, Math.max(len(sh.vel), 85) + 22), mul(sh.basis[1], -11));
    this.missiles.push({
      alive: true, pos: startPos, vel: dropVel, basis: sh.basis, speed: len(dropVel),
      age: 0, ignited: false, smokeDist: 0, damage: stats.damage * 3.4 * damageMult,
      turnMult, lockedBonus, target: best, life: 6.2,
    });
    if (lockedBonus) {
      this.audio.playLockReady();
      if (this.combatState) this.combatState.toast = { text: 'ПУСК ПО ЗАХВАТУ', until: this.time + 1.2 };
    }
    this.audio.playMissile();
  }

  _spawnBreakup(kind, pos, vel, basis, scale = 1.0, archetypeId = null, skipPartIndices = null) {
    const parts = kind === 'ship' ? this.renderer.meshes.shipParts
      : kind === 'boss' ? (this.renderer.meshes.bosses[archetypeId || 'bastion']?.parts || this.renderer.meshes.bossParts)
        : kind === 'interceptor' ? (this.renderer.meshes.interceptorParts || this.renderer.meshes.droneParts)
          : kind === 'gunship' ? (this.renderer.meshes.gunshipParts || this.renderer.meshes.droneParts)
            : this.renderer.meshes.droneParts;
    const baseQ = basisToQ(basis);
    for (let i = 0; i < parts.length; i++) {
      if (skipPartIndices && skipPartIndices.has(i)) continue;
      const worldOff = mul(rotateMat3(basis, parts[i].center), scale);
      const jitter = [(Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 2.4];
      const burstSpd = (kind === 'boss' ? 38 : kind === 'ship' ? 24 : 20) + Math.random() * 44;
      this.debris.push({
        alive: true, kind, archetypeId, partIdx: i, pos: add(pos, worldOff),
        vel: add(mul(vel, 0.38), mul(unit(add(worldOff, jitter)), burstSpd)),
        q: [...baseQ], basis,
        angVel: [(Math.random() - 0.5) * 4.2, (Math.random() - 0.5) * 4.2, (Math.random() - 0.5) * 4.2],
        scale, age: 0, life: kind === 'boss' ? 6.0 : kind === 'ship' ? 4.8 : 3.2,
        smokeCd: 0.04 + Math.random() * 0.08,
      });
    }
  }

  _spawnBossPartDebris(boss, partIdx) {
    if (!boss || partIdx === undefined || partIdx === null) return;
    const arch = boss.archetypeId || 'bastion';
    const parts = this.renderer.meshes.bosses[arch]?.parts || this.renderer.meshes.bossParts;
    const part = parts?.[partIdx];
    if (!part) return;
    const scale = boss.scale || 1.35;
    const worldOff = mul(rotateMat3(boss.basis, part.center), scale);
    const outDir = len(worldOff) > 0.5 ? unit(worldOff) : [0, 1, 0];
    this.debris.push({
      alive: true,
      kind: 'boss',
      archetypeId: arch,
      partIdx,
      pos: add(boss.pos, worldOff),
      vel: add(mul(boss.vel || [0, 0, 0], 0.4), mul(outDir, 44 + Math.random() * 24)),
      q: basisToQ(boss.basis),
      basis: boss.basis,
      angVel: [(Math.random() - 0.5) * 3.2, (Math.random() - 0.5) * 3.2, (Math.random() - 0.5) * 3.2],
      scale,
      age: 0,
      life: 5.5,
      smokeCd: 0.05,
    });
  }

  _stepDebris(dt) {
    for (const db of this.debris) {
      if (!db.alive) continue;
      if (db.persistent) continue;
      db.age += dt;
      if (db.age >= db.life) { db.alive = false; continue; }
      if (this.mode === 'surface') db.vel[1] -= 22 * dt;
      db.pos = add(db.pos, mul(db.vel, dt));
      db.q = qRotateLocal(db.q, db.angVel[1] * dt, db.angVel[0] * dt, db.angVel[2] * dt);
      db.basis = qToBasis(db.q);
      db.smokeCd -= dt;
      if (db.smokeCd <= 0 && db.age < db.life * 0.78) {
        db.smokeCd = 0.10 + Math.random() * 0.09;
        this._puff(Math.random() > 0.45 ? PT.SOOT : PT.FIRE, db.pos, db.kind === 'boss' ? 7.5 : 3.2, [0, 3, 0], 4.5, 0.7);
      }
    }
    this.debris = this.debris.filter((d) => d.alive);
  }

  _stepParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) { this.particles.splice(i, 1); continue; }
      const drag = p.type === PT.SPARK || p.type === PT.SCAN || p.type === PT.EMBER ? 0.35 : 2.1;
      const f = Math.exp(-drag * dt);
      p.vel[0] *= f;
      p.vel[2] *= f;
      if (p.grav) p.vel[1] -= p.grav * dt;
      else p.vel[1] = p.vel[1] * f + (p.type === PT.SOOT ? 2.4 * dt : p.type === PT.SMOKE ? 0.6 * dt : 0);
      p.pos[0] += p.vel[0] * dt;
      p.pos[1] += p.vel[1] * dt;
      p.pos[2] += p.vel[2] * dt;
      p.size += p.grow * dt * (p.type === PT.SCAN ? 1.0 : (1 - (p.age / p.life) * 0.55));
    }
  }

  _damageEnemy(dr, dmg, fromPlayer, opts = null) {
    if (!dr || !dr.alive) return;
    dr.shieldDelay = 4.2;
    if (dr.isConvoy && dr.convoyId) {
      const conv = this.worldConvoys.find((c) => c.id === dr.convoyId);
      if (conv) conv.engaged = true;
    }
    const wasShielded = (dr.shield || 0) > 0;
    let rem = dmg;
    let shieldAbsorbed = 0;
    if (wasShielded) {
      shieldAbsorbed = Math.min(dr.shield, rem);
      dr.shield -= shieldAbsorbed;
      rem -= shieldAbsorbed;
    }
    if (rem > 0) dr.hp -= rem;
    const shieldBroke = wasShielded && (dr.shield || 0) <= 0;
    const kill = dr.hp <= 0;
    if (fromPlayer) {
      const surface = shieldAbsorbed > 0 && rem <= 0 ? 'shield' : 'hull';
      this._triggerHitFeedback({
        surface,
        weapon: opts?.weapon || 'laser',
        crit: !!opts?.crit,
        kill,
        shieldBroke,
        toastText: kill ? 'ЦЕЛЬ УНИЧТОЖЕНА' : (shieldBroke ? 'ЩИТ ПРОБИТ' : ''),
      });
    }
    if (kill) {
      dr.alive = false;
      const cls = dr.kind || dr.enemyClass || 'drone';
      const breakupKind = cls === 'interceptor' || cls === 'gunship' ? cls : 'drone';
      if (fromPlayer) {
        spawnTypedHitFx({
          pos: dr.pos,
          surface: 'hull',
          kill: true,
          puff: (t, p, sz, v, g, l, gr) => this._puff(t, p, sz, v, g, l, gr),
          fxBursts: this.combatFxBursts,
        });
      }
      this._spawnBreakup(breakupKind, dr.pos, dr.vel, dr.basis, dr.scale || 1.35);
      this._spawnDuskExplosion(dr.pos, true);
      if (this.gameMode === 'free' && fromPlayer) {
        this.addCredits(dr.isConvoy ? 50 : 35);
        if (dr.isConvoy && dr.convoyId) {
          const conv = this.worldConvoys.find((c) => c.id === dr.convoyId);
          if (conv && conv.kind === 'fighter_convoy' && conv.members.every((m) => !m.alive)) {
            this._grantLootCargo('pirate_decoders', 140, 'ТРОФЕИ КОНВОЯ');
          }
        }
      }
    }
  }

  _hitTestBoss(pos, extraRadius = 0, prevPos = null) {
    const b = this.boss;
    if (!b || !b.alive) return { hit: false, zone: null };
    if (Array.isArray(b.zones)) {
      const bScale = b.scale || 1.0;
      for (const z of b.zones) {
        if (!z.alive) continue;
        const zPos = z.worldPos || this.encounters.getZoneWorldPos(b, z);
        const rad = z.radius * bScale + extraRadius;
        if (prevPos) {
          const seg = segmentSphereHit(prevPos, pos, zPos, rad);
          if (seg.hit) return { hit: true, zone: z, point: seg.point };
        } else if (len(sub(pos, zPos)) < rad) {
          return { hit: true, zone: z, point: pos };
        }
      }
    }
    const hullR = (b.hullRadius || 48) + extraRadius;
    if (prevPos) {
      const seg = segmentSphereHit(prevPos, pos, b.pos, hullR);
      if (seg.hit) return { hit: true, zone: null, point: seg.point };
    } else if (len(sub(pos, b.pos)) < hullR) {
      return { hit: true, zone: null, point: pos };
    }
    return { hit: false, zone: null };
  }

  _damageBossZone(zone, dmg, opts = null) {
    const b = this.boss;
    if (!b || !b.alive || !zone || !zone.alive) return;
    const effDmg = zone.role === 'reactor' ? dmg * 1.5 : dmg;
    zone.hp = Math.max(0, zone.hp - effDmg);
    const kill = zone.hp <= 0;
    this._triggerHitFeedback({
      surface: 'crit',
      weapon: opts?.weapon || 'laser',
      crit: true,
      kill,
      toastText: kill ? 'УЗЕЛ УНИЧТОЖЕН' : '',
    });
    if (kill) {
      const zPos = zone.worldPos || this.encounters.getZoneWorldPos(b, zone);
      this.encounters.onZoneDestroyed(b, zone);
      this._spawnDuskExplosion(zPos, true);
      this._spawnBossPartDebris(b, zone.partIdx);
      this.storyHudState.bossPct = clamp((b.hp / b.maxHp) * 100, 0, 100);
      if (b.hp <= 0) {
        this._handleBossDefeated();
      }
    }
  }

  _handleBossDefeated() {
    const b = this.boss;
    if (!b) return;
    b.alive = false;
    this.flash = 0.85;
    this.swarmGlitch = 0.9;
    const destroyedParts = new Set();
    if (Array.isArray(b.zones)) {
      for (const z of b.zones) {
        if (!z.alive && z.partIdx !== undefined) destroyedParts.add(z.partIdx);
      }
    }
    this._spawnBreakup('boss', b.pos, b.vel, b.basis, b.scale || 1.35, b.archetypeId || 'bastion', destroyedParts);
    this._spawnDuskExplosion(b.pos, true);
    this.audio.playBreakup();

    if (this.gameMode === 'free' || b.isFreeBoss) {
      this.encounters.onBossDefeated(b);
      return;
    }

    this.storyCutsceneDelay = 2.2;
    this.pendingStoryCutscene = () => {
      this._playCutscene('act4_finale', (choice) => {
        const picked = choice === 'sterilize' ? 'sterilize' : choice === 'resonance' ? 'resonance' : 'quarantine';
        this.progress.storyEnding = picked;
        this.progress.storyStage = 'done';
        saveProgress(this.progress);
        const endScene = picked === 'sterilize' ? 'ending_sterilize'
          : picked === 'resonance' ? 'ending_resonance' : 'ending_quarantine';
        this._playCutscene(endScene, () => {
          this._enterFlightFromCutscene('ИСТОРИЯ ЗАВЕРШЕНА · ОТКРЫТ СВОБОДНЫЙ ПОЛЁТ ПО ГАЛАКТИКЕ');
        });
      });
    };
  }

  _damageBoss(dmg, opts = null) {
    const b = this.boss;
    if (!b || !b.alive) return;
    const wasShielded = (b.shield || 0) > 0;
    let rem = dmg;
    let absorbed = 0;
    if (wasShielded) {
      absorbed = Math.min(b.shield, rem);
      b.shield -= absorbed;
      rem -= absorbed;
    }
    if (rem > 0) {
      const mult = b.isFreeBoss ? this.encounters.getHullDamageMultiplier(b) : 1.0;
      b.hp -= rem * mult;
    }
    const shieldBroke = wasShielded && (b.shield || 0) <= 0;
    const kill = b.hp <= 0;
    this._triggerHitFeedback({
      surface: absorbed > 0 && rem <= 0 ? 'shield' : 'hull',
      weapon: opts?.weapon || 'laser',
      crit: !!opts?.crit,
      kill,
      shieldBroke,
      toastText: shieldBroke ? 'ЩИТ БОССА ПРОБИТ' : '',
    });
    this.storyHudState.bossPct = clamp((b.hp / b.maxHp) * 100, 0, 100);
    if (kill) {
      this._handleBossDefeated();
    }
  }

  _damagePlayer(amount, attackerPos = null) {
    if (!this.shipAlive || this.transitions?.active) return;
    const sh = this.ship;
    sh.shieldDelay = 3.2;
    this.damageFlash = clamp(this.damageFlash + 0.55, 0, 1);
    if (attackerPos && this.combatState) {
      this.combatState.incomingAngle = computeIncomingAngle(sh.basis, sh.pos, attackerPos);
      this.combatState.incomingUntil = this.time + 0.45;
    }
    const wasShielded = sh.shield > 0;
    let rem = amount;
    if (sh.shield > 0) { const s = Math.min(sh.shield, rem); sh.shield -= s; rem -= s; }
    if (rem > 0 && sh.armor > 0) { const a = Math.min(sh.armor, rem); sh.armor -= a; rem -= a; }
    if (rem > 0) sh.hull = Math.max(0, sh.hull - rem);
    const shieldBroke = wasShielded && sh.shield <= 0;
    if (shieldBroke) this.audio.playShieldBreak();
    else this.audio.playHitTyped(wasShielded && sh.shield > 0 ? 'shield' : 'hull', 'laser', false);
    if (sh.hull <= 0) {
      this.shipAlive = false;
      this.deathTimer = 2.6;
      this.deathPos = [...sh.pos];
      this.flash = 0.78;
      this.ship.cruiseOn = false;
      this.cruiseTarget = null;
      this.transitions?.cancel?.({ silent: true });
      resetCombatState(this.combatState);
      this.combatFxBursts.length = 0;
      this.ui.clearCombatHud?.();
      this._releaseInputs();
      this._spawnBreakup('ship', sh.pos, sh.vel, sh.basis, 1.0);
      this._spawnDuskExplosion(sh.pos, true);
      this.audio.playBreakup();
    }
  }

  _collectHostileTargets() {
    const out = [];
    const sh = this.ship;
    if (this.boss?.alive && this.mode === 'space') {
      const dBoss = len(sub(this.boss.pos, sh.pos));
      if (dBoss < 12000) {
        out.push({
          kind: 'boss',
          id: `boss_${this.boss.archetypeId || 'core'}`,
          obj: this.boss,
          pos: this.boss.pos,
          vel: this.boss.vel || [0, 0, 0],
          dist: dBoss,
        });
      }
    }
    for (let i = 0; i < this.drones.length; i++) {
      const dr = this.drones[i];
      if (!dr.alive) continue;
      const d = len(sub(dr.pos, sh.pos));
      const maxRange = (dr.isConvoy || dr.isRareTransport) ? 18000 : 8000;
      if (d < maxRange) {
        out.push({
          kind: 'drone',
          id: dr._lockId || (dr._lockId = `dr_${i}_${Math.round(dr.phase * 1000)}`),
          obj: dr,
          pos: dr.pos,
          vel: dr.vel || [0, 0, 0],
          dist: d,
        });
      }
    }
    if (this.mode === 'space') {
      for (const tr of this.worldTransports) {
        if (!tr.alive) continue;
        const d = len(sub(tr.pos, sh.pos));
        if (d < 18000) {
          out.push({
            kind: 'transport',
            id: tr.id,
            obj: tr,
            pos: tr.pos,
            vel: tr.vel || [0, 0, 0],
            dist: d,
          });
        }
      }
    }
    return out;
  }

  _updateLockedEnemy() {
    if (!this.shipAlive || this.warping || this.entryState !== 'none') {
      this.lockedEnemy = null;
      return;
    }
    const targets = this._collectHostileTargets();
    if (!targets.length) {
      this.lockedEnemy = null;
      return;
    }
    // Keep existing locked target stably if still alive & in range
    if (this.lockedEnemy) {
      const existing = targets.find((t) => t.obj === this.lockedEnemy.obj);
      if (existing) {
        this.lockedEnemy = existing;
        return;
      }
    }
    // Auto-lock best enemy (prefer enemies near reticle + closer range!)
    const fwd = this.cam.basis[2];
    let best = null;
    let bestScore = 1e9;
    for (const t of targets) {
      const rel = sub(t.pos, this.cam.pos);
      const align = dot(unit(rel), fwd);
      const angPenalty = 1.65 - align;
      const bossBonus = t.kind === 'boss' ? 0.72 : 1.0;
      const sc = t.dist * angPenalty * bossBonus;
      if (sc < bestScore) { bestScore = sc; best = t; }
    }
    this.lockedEnemy = best;
  }

  cycleLockedEnemy() {
    const targets = this._collectHostileTargets();
    if (!targets.length) {
      this.lockedEnemy = null;
      this.ui.showToast('НЕТ ЦЕЛЕЙ В РАДИУСЕ ЗАХВАТА', 1.5);
      return;
    }
    targets.sort((a, b) => a.dist - b.dist);
    const curIdx = this.lockedEnemy ? targets.findIndex((t) => t.obj === this.lockedEnemy.obj) : -1;
    this.lockedEnemy = targets[(curIdx + 1) % targets.length];
    this.audio.playUi('tab');
  }

  getLockedEnemyInfo() {
    const t = this.lockedEnemy;
    if (!t || !t.obj || !t.obj.alive) return null;
    const allCount = this._collectHostileTargets().length;
    if (t.kind === 'boss') {
      const b = t.obj;
      // Pick closest live vulnerable zone for precision zone readout & lead targeting!
      let activeZone = null;
      let minZd = 1e9;
      if (Array.isArray(b.zones)) {
        for (const z of b.zones) {
          if (!z.alive) continue;
          const zp = z.worldPos || this.encounters.getZoneWorldPos(b, z);
          const zd = len(sub(zp, this.ship.pos));
          if (zd < minZd) { minZd = zd; activeZone = { ...z, worldPos: zp }; }
        }
      }
      return {
        kind: 'boss',
        name: b.name || 'СВЕРХТЯЖЁЛЫЙ БОСС',
        sub: activeZone ? `ЗОНА: ${activeZone.name} (${Math.ceil(activeZone.hp)}/${activeZone.maxHp})` : 'КОРПУС БОССА · УЯЗВИМ',
        pos: activeZone ? activeZone.worldPos : b.pos,
        vel: b.vel || [0, 0, 0],
        dist: len(sub(b.pos, this.ship.pos)),
        hp: Math.max(0, b.hp),
        maxHp: Math.max(1, b.maxHp),
        shield: Math.max(0, b.shield || 0),
        maxShield: Math.max(0, b.maxShield || 0),
        isBoss: true,
        totalEnemies: allCount,
      };
    }
    if (t.kind === 'transport') {
      const tr = t.obj;
      return {
        kind: 'transport',
        name: tr.name || 'РЕДКИЙ ТРАНСПОРТНИК',
        sub: tr.scanned ? 'ГРУЗ ПРОСКАНИРОВАН · УНИЧТОЖИТЬ' : 'РЕДКИЙ ГРУЗ · СКАН [V] ИЛИ ЗАХВАТ',
        pos: tr.pos,
        vel: tr.vel || [0, 0, 0],
        dist: len(sub(tr.pos, this.ship.pos)),
        hp: Math.max(0, tr.hp),
        maxHp: Math.max(1, tr.maxHp),
        shield: Math.max(0, tr.shield || 0),
        maxShield: Math.max(0, tr.maxShield || 0),
        isBoss: false,
        totalEnemies: allCount,
      };
    }
    const dr = t.obj;
    const roleMap = { interceptor: 'БЫСТРЫЙ ПЕРЕХВАТЧИК', gunship: 'ТЯЖЁЛЫЙ ШТУРМОВИК', drone: 'БОЕВОЙ ДРОН' };
    return {
      kind: 'drone',
      name: dr.name || 'ДРОН-РЕЙДЕР',
      sub: dr.isConvoy ? 'КОНВОЙ · БОЕВОЙ КЛИН' : (roleMap[dr.archetype] || (dr.isWaveEnemy ? 'ВОЛНА УГРОЗЫ' : 'ВРАЖЕСКИЙ КОНТАКТ')),
      pos: dr.pos,
      vel: dr.vel || [0, 0, 0],
      dist: len(sub(dr.pos, this.ship.pos)),
      hp: Math.max(0, dr.hp),
      maxHp: Math.max(1, dr.maxHp),
      shield: Math.max(0, dr.shield || 0),
      maxShield: Math.max(0, dr.maxShield || 0),
      isBoss: false,
      totalEnemies: allCount,
    };
  }

  getNearestLeadTarget() {
    const sh = this.ship;
    const fwd = this.cam.basis[2];
    const locked = this.getLockedEnemyInfo();
    if (locked && locked.dist < 2400 && locked.dist > 18) {
      const relL = sub(locked.pos, sh.pos);
      if (dot(unit(relL), fwd) > 0.65) {
        return {
          drone: { pos: locked.pos, vel: locked.vel },
          leadPos: add(locked.pos, mul(locked.vel || [0, 0, 0], clamp(locked.dist / 760, 0, 1.8))),
        };
      }
    }
    let best = null;
    let bestScore = 1e9;
    const candidates = [];
    for (const dr of this.drones) {
      if (dr.alive) candidates.push({ pos: dr.pos, vel: dr.vel, obj: dr, bias: 1.0 });
    }
    if (this.mode === 'space') {
      for (const tr of this.worldTransports) {
        if (tr.alive) candidates.push({ pos: tr.pos, vel: tr.vel, obj: tr, bias: 1.05 });
      }
    }
    if (this.boss?.alive && this.mode === 'space') {
      if (Array.isArray(this.boss.zones)) {
        for (const z of this.boss.zones) {
          if (!z.alive) continue;
          const zPos = z.worldPos || this.encounters.getZoneWorldPos(this.boss, z);
          candidates.push({ pos: zPos, vel: this.boss.vel, obj: { pos: zPos, vel: this.boss.vel, alive: true }, bias: 0.78 });
        }
      }
      candidates.push({ pos: this.boss.pos, vel: this.boss.vel, obj: this.boss, bias: 1.0 });
    }
    for (const c of candidates) {
      const rel = sub(c.pos, sh.pos);
      const d = len(rel);
      if (d > 2200 || d < 18) continue;
      const align = dot(unit(rel), fwd);
      if (align < 0.76) continue;
      const sc = d * (1.25 - align) * c.bias;
      if (sc < bestScore) { bestScore = sc; best = c; }
    }
    if (!best) return null;
    const d = len(sub(best.pos, sh.pos));
    return { drone: best.obj, leadPos: add(best.pos, mul(best.vel || [0, 0, 0], clamp(d / 760, 0, 1.8))) };
  }

  _resolveSpaceCollisions() {
    if (this.entryState !== 'none') return;
    const sh = this.ship;
    const bounce = (normal, pushOut, dmg) => {
      sh.pos = add(sh.pos, mul(normal, pushOut));
      const vn = dot(sh.vel, normal);
      if (vn < 0) sh.vel = add(sh.vel, mul(normal, -vn * 1.45 + 32));
      else sh.vel = add(sh.vel, mul(normal, 26));
      if (sh.bumpCd <= 0) {
        sh.bumpCd = 0.65;
        this._spawnDuskExplosion(add(sh.pos, mul(normal, -3.5)), false, true);
        this._damagePlayer(dmg);
        this._onHullCollision();
      }
    };

    // 1. 15x Orbital Space Stations
    const allStations = [
      ...(this.sys.station ? [this.sys.station] : []),
      ...(this.sys.extraStations || []),
    ];
    for (const stObj of allStations) {
      const st = stObj.pos;
      const dx = sh.pos[0] - st[0], dy = sh.pos[1] - st[1], dz = sh.pos[2] - st[2];
      const rXZ = Math.hypot(dx, dz);
      const { radLim, hLim } = this._getStationCollisionBounds(stObj);
      if (rXZ < radLim && Math.abs(dy) < hLim) {
        const radPen = radLim - rXZ, verPen = hLim - Math.abs(dy);
        if (verPen < radPen) bounce([0, dy >= 0 ? 1 : -1, 0], verPen + 8, 8);
        else bounce(rXZ > 1 ? [dx / rXZ, 0, dz / rXZ] : [1, 0, 0], radPen + 8, 8);
      }
    }

    // 2. 10x Venator Destroyer OBB (Tapered Wedge Hull + Dorsal Bridge Tower)
    if (this.sys.venator) {
      const vHit = this._testVenatorHull(sh.pos, 10);
      if (vHit) {
        bounce(vHit.worldN, vHit.pen + 8, 10);
      }
    }

    // 3. 7-Part Fractured Abandoned Station (System Erebus)
    if (this.sys.abandonedStation?.parts) {
      const ab = this.sys.abandonedStation;
      for (const part of ab.parts) {
        const pPos = add(ab.pos, part.offset);
        const rel = sub(sh.pos, pPos);
        const d = len(rel);
        const minR = (part.radius || 2200) + 10;
        if (d < minR) {
          bounce(d > 0.1 ? mul(rel, 1 / d) : [0, 1, 0], minR - d + 6, 8);
          break;
        }
      }
    }

    for (const npc of this.npcs) {
      if (!npc.alive || npc.kind !== 'freighter') continue;
      const rel = sub(sh.pos, npc.pos);
      const d = len(rel);
      if (d < 52) { bounce(d > 0.1 ? mul(rel, 1 / d) : [0, 1, 0], 54 - d, 5); break; }
    }

    for (const a of this.asteroids) {
      if (!a.alive) continue;
      const rel = sub(sh.pos, a.pos);
      const d = len(rel);
      if (d < a.radius + 7.5) { bounce(d > 0.1 ? mul(rel, 1 / d) : [0, 1, 0], a.radius + 9 - d, 8); break; }
    }

    if (this.boss?.alive) {
      const rel = sub(sh.pos, this.boss.pos);
      const d = len(rel);
      const minR = (this.boss.hullRadius || 48) + 8;
      if (d < minR) {
        bounce(d > 0.1 ? mul(rel, 1 / d) : [0, 1, 0], minR - d + 2, 10);
      }
    }
  }

  _updateGazeLock(dt) {
    if (this.mode !== 'space' || this.warping || this.entryState !== 'none' || !this.shipAlive) {
      this.gazeLockTimer = 0; this.gazeLockProgress = 0; this.gazeCandidateId = null; this.gazeLockedTarget = null;
      return;
    }
    const fwd = this.cam.basis[2];
    let best = null;
    let bestAlign = -1;
    const candidates = [
      ...(this.sys.station ? [{ id: this.sys.station.id, kind: 'station', name: this.sys.station.name, obj: this.sys.station, rad: 3800 }] : []),
      ...(this.sys.extraStations || []).map((stObj) => ({ id: stObj.id, kind: 'station', name: stObj.name, obj: stObj, rad: 3600 })),
      ...(this.sys.venator ? [{ id: this.sys.venator.id, kind: 'venator', name: this.sys.venator.name, obj: { ...this.sys.venator, dockRadius: this.sys.venator.dockRadius || 8500 }, rad: 5600 }] : []),
      ...(this.sys.abandonedStation ? [{ id: this.sys.abandonedStation.id, kind: 'abandonedStation', name: this.sys.abandonedStation.name, obj: this.sys.abandonedStation, rad: 5600 }] : []),
      ...this.sys.planets.map((pl) => ({ id: pl.id, kind: 'planet', name: pl.name, obj: pl, rad: pl.radius })),
    ];
    for (const c of candidates) {
      const rel = sub(c.obj.pos, this.cam.pos);
      const d = len(rel);
      if ((c.kind === 'station' || c.kind === 'venator') && d < c.obj.dockRadius * 1.15) continue;
      if (c.kind === 'abandonedStation' && d < 6800) continue;
      if (c.kind === 'planet' && d < c.obj.atmoRadius * 0.98) continue;
      const align = dot(unit(rel), fwd);
      const angRad = c.kind === 'planet' ? Math.max(0.10, Math.atan2(c.rad * 1.15, Math.max(1, d)) + 0.045) : 0.11;
      if (align >= Math.cos(angRad) && align > bestAlign) { bestAlign = align; best = c; }
    }
    if (best) {
      if (best.id === this.gazeCandidateId) {
        const wasLocked = this.gazeLockTimer >= 2.0;
        this.gazeLockTimer = Math.min(2.0, this.gazeLockTimer + dt);
        this.gazeLockProgress = this.gazeLockTimer / 2.0;
        if (!wasLocked && this.gazeLockTimer >= 2.0) {
          this.gazeLockedTarget = best;
          this.waypointId = best.id;
          this.audio.playLockReady();
        }
      } else {
        this.gazeCandidateId = best.id; this.gazeLockTimer = dt; this.gazeLockProgress = dt / 2.0; this.gazeLockedTarget = null;
      }
    } else {
      this.gazeLockTimer = Math.max(0, this.gazeLockTimer - dt * 2.6);
      this.gazeLockProgress = this.gazeLockTimer / 2.0;
      if (this.gazeLockTimer <= 0.001) { this.gazeCandidateId = null; this.gazeLockedTarget = null; }
    }
  }

  // -------------------------------------------------------------------------
  // Main 6DoF Simulation Step
  // -------------------------------------------------------------------------
  _stepFlight(dt) {
    const sh = this.ship;
    const stats = this.getActiveShipStats();
    if (this.transitions?.active) {
      this.transitions.step(dt);
      if (this.transitions?.type === 'hyperjump_out') {
        const uWarp = clamp(this.transitions.t / Math.max(0.1, this.transitions.duration), 0, 1);
        this.warpCharge = smooth(0, 1, uWarp) * 0.42;
      } else if (!this.warping) {
        this.warpCharge = damp(this.warpCharge, 0, 6.0, dt);
      }
    }
    const transLocked = Boolean(this.transitions?.active && this.transitions.lockedInputs);
    let simDt = dt;
    if (this.combatState) {
      this.combatState.recoilKick = damp(this.combatState.recoilKick || 0, 0, 14.0, dt);
      if (this.combatState.hitstop > 0) {
        this.combatState.hitstop = Math.max(0, this.combatState.hitstop - dt);
        simDt = dt * 0.18;
      }
    }
    stepCombatFxBursts(this.combatFxBursts, dt);

    this._stepNpcs(simDt);
    this._stepAmbientTraffic(simDt);
    this._stepAbandonedWreckage(simDt);
    this._stepWorldConvoys(simDt);
    this._stepDebris(simDt);
    this._stepParticles(simDt);
    this._stepSurfaceBlasts(simDt);
    this._stepVolcanicAtmosphere(simDt);
    this._stepStormWeather(simDt);
    this.ui.stepRadio(dt);
    this.incomingMissileWarn = Math.max(0, this.incomingMissileWarn - dt);
    this.sectorBannerTimer = Math.max(0, this.sectorBannerTimer - dt);

    this.swarmGlitch = damp(this.swarmGlitch, 0, 2.2, dt);
    this.muzzleGlow = damp(this.muzzleGlow, 0, 15.0, dt);
    this.scanCd = Math.max(0, this.scanCd - dt);

    // Auto-rearming Dusk-Sim missile rails!
    if (this.missilesReady < stats.maxMissiles) {
      this.missileRearmTimer += dt;
      if (this.missileRearmTimer >= stats.missileRearmSec) {
        this.missileRearmTimer = 0;
        this.missilesReady += 1;
      }
    }

    if (!this.shipAlive) {
      this.deathTimer -= dt;
      this.audio.updateFlight(0.05, 0, 0, this.atmoBlend, 0, 0);
      if (this.deathTimer <= 0) {
        this.screen = 'dead';
        this.audio.setPaused(true);
        this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
      }
      return;
    }

    sh.fireCd = Math.max(0, sh.fireCd - dt);
    sh.missileCd = Math.max(0, sh.missileCd - dt);
    sh.bumpCd = Math.max(0, (sh.bumpCd || 0) - dt);
    sh.heat = Math.max(0, sh.heat - dt * (sh.overheated ? 0.36 : 0.26) * (stats.coolRate / 2.2));
    if (sh.overheated && sh.heat < 0.25) sh.overheated = false;

    if (sh.shieldDelay > 0) sh.shieldDelay -= dt;
    else if (sh.shield < stats.maxShield) {
      sh.shield = Math.min(stats.maxShield, sh.shield + stats.shieldRegen * dt);
    }

    if (this.fireHeld && !this.warping && !transLocked) this._firePrimary();

    // Snappy, responsive mouse steering curve (light & effortless in both space and planets!)
    const dead = (v) => Math.sign(v) * Math.pow(clamp((Math.abs(v) - 0.04) / 0.96), 1.25);
    const turnX = transLocked ? 0 : dead(this.mouseAim[0]);
    const turnY = transLocked ? 0 : dead(this.mouseAim[1]);
    const manualRoll = transLocked ? 0 : ((this.keys.KeyQ ? 1 : 0) - (this.keys.KeyE ? 1 : 0));

    // Smooth live cockpit flight stick deflection (responds to steering + keys!)
    const stickTargetX = transLocked ? 0 : clamp(this.mouseAim[0] + ((this.keys.KeyD ? 0.45 : 0) - (this.keys.KeyA ? 0.45 : 0)) - manualRoll * 0.55, -1, 1);
    const stickTargetY = transLocked ? 0 : clamp(this.mouseAim[1], -1, 1);
    this.cockpitStick = [
      damp(this.cockpitStick[0], stickTargetX, 11.5, dt),
      damp(this.cockpitStick[1], stickTargetY, 11.5, dt),
    ];

    if (this.orbitExitStabilizeTimer > 0) {
      this.orbitExitStabilizeTimer = Math.max(0, this.orbitExitStabilizeTimer - dt);
    }

    const wantBoost = !transLocked && !!(this.keys.ShiftLeft || this.keys.ShiftRight) && sh.boostEnergy > 0.05;
    if (wantBoost) {
      sh.boost = damp(sh.boost, 1, 8, dt);
      sh.boostEnergy = Math.max(0, sh.boostEnergy - dt * 0.30);
    } else {
      sh.boost = damp(sh.boost, 0, 6, dt);
      sh.boostEnergy = Math.min(1, sh.boostEnergy + dt * 0.24);
    }

    if (this.mode === 'surface' && this.surfFlight && this.planetData) {
      sh.cruise = 0;
      sh.cruiseOn = false;
      this.starAvoiding = false;
      const nSteps = Math.max(1, Math.ceil(dt / 0.017));
      const subDt = dt / nSteps;
      for (let s = 0; s < nSteps; s++) {
        this._stepSurfaceDuskFlight(subDt, turnX, turnY, manualRoll, wantBoost);
      }
    } else {
      this.agcasActive = false;
      this.starAvoiding = false;
      const lockedCruise = this.mode === 'space' && sh.cruiseOn && !!this.cruiseTarget && this.entryState === 'none';
      const turnMult = stats.turnMult || 1.0;

      // Locked Cruise to planet/station: lock steering to autopilot vector until [C] is pressed again!
      // Also disable steering during free-orbit Cruise so mouse controls 360° sightseeing camera cleanly!
      const steerFactor = this.orbitExitStabilizeTimer > 0 ? smooth(1.8, 0.2, this.orbitExitStabilizeTimer) : 1.0;
      if (!lockedCruise && !sh.cruiseOn) {
        sh.q = qRotateLocal(sh.q, turnX * 1.92 * turnMult * steerFactor * dt, turnY * 1.62 * turnMult * steerFactor * dt, manualRoll * 2.15 * dt);
      } else if (!lockedCruise && sh.cruiseOn) {
        // Free Cruise (no target): gentle manual A/D/Q/E trim while mouse orbits 360° camera!
        const keyTurn = transLocked ? 0 : ((this.keys.KeyD ? 0.55 : 0) - (this.keys.KeyA ? 0.55 : 0));
        if (keyTurn || manualRoll) {
          sh.q = qRotateLocal(sh.q, keyTurn * dt, 0, manualRoll * 1.4 * dt);
        }
      }

      // Silky-Smooth Spherical Tangent Star Auto-Avoidance (continuous ramp from safeR+180km, ZERO sudden snaps!)
      let desiredCourseDir = null;
      if (this.mode === 'space' && sh.cruiseOn && this.sys.star && this.entryState === 'none') {
        const star = this.sys.star;
        const safeR = star.dangerRadius + 24000;
        const softZone = safeR + 180000;
        const toStar = sub(star.pos, sh.pos);
        const dStar = len(toStar);
        const refDir = this.cruiseTarget ? unit(sub(this.cruiseTarget.obj.pos, sh.pos)) : sh.flightBasis[2];
        const proj = dot(toStar, refDir);
        const perpVec = sub(mul(refDir, proj), toStar);
        const perpDist = len(perpVec);
        const targetCloser = !!(this.cruiseTarget && len(sub(this.cruiseTarget.obj.pos, sh.pos)) < proj - safeR);

        if (!targetCloser && ((proj > 0 && proj < 1100000 && perpDist < softZone) || (dStar < softZone && proj > -20000))) {
          const proximity = smooth(softZone, safeR * 0.85, Math.min(perpDist, dStar));
          if (proximity > 0.02) {
            this.starAvoiding = proximity > 0.14;
            let rawPerp;
            if (perpDist > 12.0) rawPerp = unit(perpVec);
            else if (this.starAvoidDir) rawPerp = this.starAvoidDir;
            else if (Math.abs(dot(refDir, Y_AXIS)) < 0.9) rawPerp = unit(cross(refDir, Y_AXIS));
            else rawPerp = unit(cross(refDir, X_AXIS));
            if (this.starAvoidDir && dot(this.starAvoidDir, rawPerp) < 0) rawPerp = mul(rawPerp, -1);
            this.starAvoidDir = this.starAvoidDir
              ? unit(lerp3(this.starAvoidDir, rawPerp, 1 - Math.exp(-3.2 * dt)))
              : rawPerp;

            let avoidDir = unit(add(refDir, mul(this.starAvoidDir, proximity * 1.45)));
            if (dStar < safeR + 18000) {
              const outFromStar = dStar > 1 ? unit(sub(sh.pos, star.pos)) : this.starAvoidDir;
              const dOut = dot(avoidDir, outFromStar);
              const minOut = 0.24 * smooth(safeR + 18000, safeR * 0.88, dStar);
              if (dOut < minOut) avoidDir = unit(add(avoidDir, mul(outFromStar, minOut - dOut)));
            }
            desiredCourseDir = unit(avoidDir);
          }
        } else {
          this.starAvoidDir = null;
        }
      } else {
        this.starAvoidDir = null;
      }

      // Guided Locked Cruise: align FIRST, accelerate along exact course, smoothly decelerate with kinematic cap!
      let cruiseAlignGate = 1.0;
      let cruiseApproachCap = 1e9;
      if (lockedCruise) {
        const targetPos = this.cruiseTarget.obj.pos;
        const toT = sub(targetPos, sh.pos);
        const distT = len(toT);
        const isVenatorTgt = this.cruiseTarget.kind === 'venator' || (this.sys.venator && this.cruiseTarget.id === this.sys.venator.id);
        const stopDist = (this.cruiseTarget.kind === 'station' || isVenatorTgt)
          ? ((this.cruiseTarget.obj.dockRadius || (isVenatorTgt ? (this.sys.venator?.dockRadius || 8500) : 6500)) + 260)
          : this.cruiseTarget.kind === 'abandonedStation'
            ? 6800
            : (this.cruiseTarget.obj.atmoRadius - 120);

        if (distT <= stopDist) {
          const arrivedKind = isVenatorTgt ? 'venator' : this.cruiseTarget.kind;
          const arrivedName = this.cruiseTarget.name;
          sh.cruiseOn = false;
          sh.cruise = 0;
          this.cruiseTarget = null;
          this.starAvoiding = false;
          cruiseApproachCap = 140;
          // Smoothly bring velocity down facing the target cleanly with zero overshoot!
          const curSpd = len(sh.vel);
          if (curSpd > 140) sh.vel = mul(unit(sh.vel), 140);
          this.ui.showToast(
            arrivedKind === 'station'
              ? `ПОДЛЁТ К ${arrivedName} · [F] СТЫКОВКА В ДОК`
              : arrivedKind === 'venator'
                ? `ПОДЛЁТ К ${arrivedName}`
                : arrivedKind === 'abandonedStation'
                  ? `ПОДЛЁТ К ${arrivedName} · ИССЛЕДУЙТЕ ОБЛОМКИ`
                  : `ОРБИТА ${arrivedName} · [F] ВХОД В АТМОСФЕРУ`,
            3.2,
          );
        } else {
          const guideDir = desiredCourseDir || unit(toT);
          const curB = qToBasis(sh.q);
          const goalQ = basisToQ(lookBasis(guideDir, curB[1]));
          const alignNow = dot(curB[2], guideDir);
          // Crisp turn-in when misaligned so turning radius is tiny; silky smooth lock once aligned!
          const turnRate = alignNow < 0.96 ? 5.2 : 3.4;
          sh.q = qSlerp(sh.q, goalQ, 1 - Math.exp(-turnRate * dt));
          cruiseAlignGate = smooth(0.84, 0.992, alignNow);
          const remDist = Math.max(0, distT - stopDist);
          const decel = 320000;
          cruiseApproachCap = Math.min(135000, Math.max(150, Math.sqrt(2 * decel * remDist)));
        }
      } else if (desiredCourseDir) {
        const curB = qToBasis(sh.q);
        const avoidQ = basisToQ(lookBasis(desiredCourseDir, curB[1]));
        sh.q = qSlerp(sh.q, avoidQ, 1 - Math.exp(-2.4 * dt));
      }

      const baseBasis = qToBasis(sh.q);
      sh.flightBasis = baseBasis;

      // Graceful S-Curve Banking Sway while cruising!
      const sBank = sh.cruise > 0.05 ? Math.sin(this.time * 0.92) * 0.36 * sh.cruise : 0;
      const targetBank = (lockedCruise || sh.cruiseOn)
        ? sBank
        : (turnX * 0.56 + (this.keys.KeyD ? 0.30 : 0) - (this.keys.KeyA ? 0.30 : 0));
      sh.bank = damp(sh.bank, targetBank, 4.4, dt);
      let spin = 0;
      if (sh.rollTimer < 0.85) {
        sh.rollTimer = Math.min(0.85, sh.rollTimer + dt);
        spin = ease(sh.rollTimer / 0.85) * TAU * sh.rollDir;
      }
      // Add subtle S-curve nose yaw shimmer during Cruise for fluid cinematic feel!
      let visBasis = rollBasis(baseBasis, sh.bank + spin);
      if (sh.cruise > 0.05) {
        const sYaw = Math.cos(this.time * 0.92) * 0.045 * sh.cruise;
        const sPit = Math.sin(this.time * 1.84) * 0.022 * sh.cruise;
        const cy = Math.cos(sYaw), sy = Math.sin(sYaw);
        const cp = Math.cos(sPit), sp = Math.sin(sPit);
        const r = visBasis[0], u = visBasis[1], f = visBasis[2];
        const f2 = unit(add(add(mul(f, cy * cp), mul(r, sy)), mul(u, sp)));
        const r2 = unit(cross(u, f2));
        const u2 = unit(cross(f2, r2));
        visBasis = [r2, u2, f2];
      }
      sh.basis = visBasis;

      // Throttle 0%..100% (NO reverse anywhere — S brings ship cleanly to 0% full stop!)
      if (!lockedCruise && !transLocked) {
        if (this.keys.KeyW) sh.throttle = clamp(sh.throttle + dt * 0.90, 0.0, 1.0);
        if (this.keys.KeyS) sh.throttle = clamp(sh.throttle - dt * 1.18, 0.0, 1.0);
      }

      sh.cruise = damp(sh.cruise, this.mode === 'space' && sh.cruiseOn && this.entryState === 'none' ? 1 : 0, 3.8, dt);

      const speedMult = stats.speedMult || 1.0;
      const baseMax = 250 * speedMult;
      // 10x expanded planetary distances -> top cruise speed 135,000 m/s (strictly gated on sh.cruiseOn!)
      const rawCruise = (this.mode === 'space' && sh.cruiseOn && this.entryState === 'none')
        ? sh.cruise * 135000 * cruiseAlignGate
        : 0;
      const cruiseExtra = Math.min(rawCruise, Math.max(0, cruiseApproachCap - baseMax));
      const boostExtra = sh.boost * 220 * stats.boostMult;
      const forwardSpeed = this.entryState === 'descending'
        ? Math.max(165, sh.throttle * baseMax + boostExtra * 0.5)
        : Math.min(cruiseApproachCap, sh.throttle * baseMax + boostExtra + cruiseExtra);

      const strafe = (lockedCruise || sh.cruiseOn || transLocked) ? 0 : ((this.keys.KeyD ? 1 : 0) - (this.keys.KeyA ? 1 : 0)) * 105 * speedMult;
      const desiredVel = add(mul(sh.flightBasis[2], forwardSpeed), mul(sh.flightBasis[0], strafe));
      const velDamp = lockedCruise ? 7.5 : 5.2;
      sh.vel = [
        damp(sh.vel[0], desiredVel[0], velDamp, dt),
        damp(sh.vel[1], desiredVel[1], velDamp, dt),
        damp(sh.vel[2], desiredVel[2], velDamp, dt),
      ];
      if (lockedCruise) {
        const curSpd = len(sh.vel);
        if (curSpd > cruiseApproachCap && curSpd > 1) {
          sh.vel = mul(unit(sh.vel), cruiseApproachCap);
        }
      }
      const prevPos = [...sh.pos];
      let nextPos = add(prevPos, mul(sh.vel, dt));
      const stepDist = len(sub(nextPos, prevPos));

      if (lockedCruise && this.cruiseTarget && stepDist > 120) {
        const tObj = this.cruiseTarget.obj;
        const isVenatorTgt = this.cruiseTarget.kind === 'venator' || (this.sys.venator && this.cruiseTarget.id === this.sys.venator.id);
        const stopDist = (this.cruiseTarget.kind === 'station' || isVenatorTgt)
          ? ((tObj.dockRadius || (isVenatorTgt ? (this.sys.venator?.dockRadius || 8500) : 6500)) + 260)
          : this.cruiseTarget.kind === 'abandonedStation'
            ? 6800
            : (tObj.atmoRadius - 120);
        const seg = this._closestPointOnSegment(prevPos, nextPos, tObj.pos);
        if (seg.dist <= stopDist) {
          const arrivedKind = isVenatorTgt ? 'venator' : this.cruiseTarget.kind;
          const arrivedName = this.cruiseTarget.name;
          const dirToT = len(sub(tObj.pos, prevPos)) > 1 ? unit(sub(tObj.pos, prevPos)) : sh.flightBasis[2];
          nextPos = sub(tObj.pos, mul(dirToT, stopDist));
          sh.cruiseOn = false;
          sh.cruise = 0;
          this.cruiseTarget = null;
          this.starAvoiding = false;
          if (len(sh.vel) > 140) sh.vel = mul(unit(sh.vel), 140);
          this.ui.showToast(
            arrivedKind === 'station'
              ? `ПОДЛЁТ К ${arrivedName} · [F] СТЫКОВКА В ДОК`
              : arrivedKind === 'venator'
                ? `ПОДЛЁТ К ${arrivedName}`
                : arrivedKind === 'abandonedStation'
                  ? `ПОДЛЁТ К ${arrivedName} · ИССЛЕДУЙТЕ ОБЛОМКИ`
                  : `ОРБИТА ${arrivedName} · [F] ВХОД В АТМОСФЕРУ`,
            3.2,
          );
        }
      }

      // Swept-segment anti-tunneling for 135,000 m/s manual cruise against planets, 15x stations, 10x Venator & abandoned wreck
      if (this.mode === 'space' && this.entryState === 'none' && stepDist > 160) {
        const stepDir = mul(sub(nextPos, prevPos), 1 / stepDist);
        if (sh.cruiseOn) {
          for (const pl of this.sys.planets) {
            if (len(sub(prevPos, pl.pos)) < pl.atmoRadius) continue;
            const seg = this._closestPointOnSegment(prevPos, nextPos, pl.pos);
            const nextDist = len(sub(nextPos, pl.pos));
            if (nextDist < pl.atmoRadius || seg.dist < pl.atmoRadius) {
              const targetShell = Math.max(pl.entryRadius + 220, pl.atmoRadius * 0.90);
              let outDir;
              if (seg.dist < pl.radius + 450) {
                const entryBack = Math.sqrt(Math.max(0, pl.atmoRadius * pl.atmoRadius - seg.dist * seg.dist));
                const entryPt = sub(seg.pt, mul(stepDir, Math.max(0, entryBack * 0.85)));
                outDir = len(sub(entryPt, pl.pos)) > 1 ? unit(sub(entryPt, pl.pos)) : unit(sub(prevPos, pl.pos));
              } else {
                outDir = seg.dist > 1 ? unit(sub(seg.pt, pl.pos)) : unit(sub(prevPos, pl.pos));
              }
              nextPos = add(pl.pos, mul(outDir, targetShell));
              const isManual = !this.cruiseTarget;
              sh.cruiseOn = false;
              sh.cruise = 0;
              this.cruiseTarget = null;
              if (isManual) this.ui.showToast(`ТОРМОЖЕНИЕ В АТМОСФЕРЕ ${pl.name} · НАЖМИТЕ [F] ДЛЯ ВХОДА`, 3.0);
              if (len(sh.vel) > 320) sh.vel = mul(unit(sh.vel), 320);
              break;
            }
          }
        }
        const allSt = [
          ...(this.sys.station ? [this.sys.station] : []),
          ...(this.sys.extraStations || []),
        ];
        for (const stObj of allSt) {
          const { radLim, hLim } = this._getStationCollisionBounds(stObj);
          const seg = this._closestPointOnSegment(prevPos, nextPos, stObj.pos);
          if (seg.dist < Math.hypot(radLim, hLim)) {
            for (let k = 0; k <= 16; k++) {
              const tk = clamp(seg.t - 0.35 + (k / 16) * 0.70, 0, 1);
              const pTest = lerp3(prevPos, nextPos, tk);
              const dx = pTest[0] - stObj.pos[0], dy = pTest[1] - stObj.pos[1], dz = pTest[2] - stObj.pos[2];
              if (Math.hypot(dx, dz) < radLim && Math.abs(dy) < hLim) {
                nextPos = pTest;
                sh.cruiseOn = false;
                sh.cruise = 0;
                this.cruiseTarget = null;
                if (len(sh.vel) > 380) sh.vel = mul(unit(sh.vel), 380);
                break;
              }
            }
          }
        }
        if (this.sys.venator) {
          const seg = this._closestPointOnSegment(prevPos, nextPos, this.sys.venator.pos);
          if (seg.dist < 6600) {
            for (let k = 0; k <= 16; k++) {
              const tk = clamp(seg.t - 0.35 + (k / 16) * 0.70, 0, 1);
              const pTest = lerp3(prevPos, nextPos, tk);
              if (this._testVenatorHull(pTest, 10)) {
                nextPos = pTest;
                sh.cruiseOn = false;
                sh.cruise = 0;
                this.cruiseTarget = null;
                if (len(sh.vel) > 380) sh.vel = mul(unit(sh.vel), 380);
                break;
              }
            }
          }
        }
        if (this.sys.abandonedStation?.parts) {
          const ab = this.sys.abandonedStation;
          for (const part of ab.parts) {
            const pPos = add(ab.pos, part.offset);
            const pRad = (part.radius || 2200) + 10;
            const seg = this._closestPointOnSegment(prevPos, nextPos, pPos);
            if (seg.dist < pRad) {
              const back = Math.max(0, Math.sqrt(Math.max(0, pRad * pRad - seg.dist * seg.dist)) - 25);
              const tHit = clamp(seg.t - back / stepDist, 0, 1);
              nextPos = lerp3(prevPos, nextPos, tHit);
              sh.cruiseOn = false;
              sh.cruise = 0;
              this.cruiseTarget = null;
              if (len(sh.vel) > 380) sh.vel = mul(unit(sh.vel), 380);
              break;
            }
          }
        }
      }
      sh.pos = nextPos;
    }

    // Ion Engine Contrails (1 central trail for Valkyrie, twin trails for Aetherion Mk.II!)
    this.ionTrailTick += dt;
    if (this.ionTrailTick >= 0.032) {
      this.ionTrailTick = 0;
      if (len(sh.vel) > 18) {
        const nozzles = stats.nozzles || [[-1.18, -0.02, -3.55], [1.18, -0.02, -3.55]];
        for (let idx = 0; idx < 2; idx++) {
          const nz = nozzles[idx];
          if (!nz) continue;
          const tail = add(sh.pos, rotateMat3(sh.basis, [nz[0], nz[1], nz[2] - 0.45]));
          this.ionTrails[idx].unshift({ pos: tail, age: 0, life: 0.72 + sh.boost * 0.35 });
          if (this.ionTrails[idx].length > 28) this.ionTrails[idx].pop();
        }
      }
    }
    for (const tr of this.ionTrails) {
      for (let i = tr.length - 1; i >= 0; i--) {
        tr[i].age += dt;
        if (tr[i].age >= tr[i].life) tr.splice(i, 1);
      }
    }

    if (this.mode === 'surface' && this.activePlanet && this.planetData) {
      if (this.activePlanet.hasSolidGround === false) {
        sh.altitude = sh.pos[1];
      } else {
        const groundH = Math.max(0, sampleHeightmap(this.planetData.cpuH16, sh.pos[0], sh.pos[2]));
        const waveH = this.activePlanet.biome === 'storm' ? this.sampleOceanWaveY(sh.pos[0], sh.pos[2], this.time) : 0;
        sh.altitude = sh.pos[1] - Math.max(groundH, waveH);
      }
    } else {
      sh.altitude = 0;
      this.nearAirPort = false;
      this._resolveSpaceCollisions();
    }

    this._updateGazeLock(dt);
    this._updateLockedEnemy();
    if (this.combatState) {
      if (this.mode === 'space' && this.shipAlive && !this.warping && this.entryState === 'none') {
        const lockTargets = [...this.drones, ...this.worldTransports];
        stepMissileLock(
          this.combatState,
          dt,
          sh.pos,
          sh.basis[2],
          lockTargets,
          { boss: this.boss, getZoneWorldPos: (b, z) => this.encounters.getZoneWorldPos(b, z) },
          (prog) => this.audio.playLockTick(prog),
          () => {
            this.audio.playLockReady();
            this.combatState.toast = { text: 'РАКЕТНЫЙ ЗАХВАТ', until: this.time + 1.4 };
          },
        );
      } else {
        this.combatState.lockTargetId = null;
        this.combatState.lockProgress = 0;
        this.combatState.lockReady = false;
        this.combatState.lastLockTickStep = 0;
      }
    }
    this._stepSolarHazard(dt);
    this._stepBlackHoleGravity(dt);
    this._updateAtmosphereTransitions(dt);
    this._stepCruiseSignals(dt);
    this._stepActiveEncounter(dt);
    const prevBoss = this.boss;
    if (this.gameMode === 'free') this.encounters.step(dt);
    if (this.boss && this.boss.alive && this.boss !== prevBoss && this.screen === 'flight' && this.transitions && !this.transitions.active) {
      this.transitions.start('boss_arrival', {
        bossName: this.boss.name,
        bossPos: this.boss.pos,
        duration: 1.80,
        skippable: true,
      });
    }
    this._stepStory(dt);

    const spaceStations = this.mode === 'space'
      ? [...(this.sys.station ? [this.sys.station] : []), ...(this.sys.extraStations || [])]
      : [];
    const stationBounds = this.mode === 'space'
      ? spaceStations.map((stObj) => ({ pos: stObj.pos, ...this._getStationCollisionBounds(stObj) }))
      : [];
    const extraObstacles = [];
    if (this.mode === 'space') {
      if (this.sys.venator) {
        extraObstacles.push({ pos: this.sys.venator.pos, radius: this.sys.venator.radius || 5200 });
      }
      if (this.sys.abandonedStation?.parts) {
        const ab = this.sys.abandonedStation;
        for (const part of ab.parts) {
          extraObstacles.push({ pos: add(ab.pos, part.offset), radius: part.radius || 2200 });
        }
      }
    }

    // Multi-Phase Role-Based Pirate AI (Interceptor, Raider, Gunship + Asteroid/Station Avoidance!)
    for (const dr of this.drones) {
      if (!dr.alive) continue;
      if (dr.isConvoy && dr.convoyId) {
        const conv = this.worldConvoys.find((c) => c.id === dr.convoyId);
        if (conv && !conv.engaged) continue;
      }
      stepDroneAi(dr, {
        dt: simDt,
        time: this.time,
        shipPos: sh.pos,
        shipVel: sh.vel,
        shipFwd: sh.flightBasis[2],
        shipAlive: this.shipAlive,
        mode: this.mode,
        asteroids: this.asteroids,
        stationBounds,
        obstacles: extraObstacles,
        planetData: this.planetData,
        sampleHeightmap: this.mode === 'surface' ? sampleHeightmap : null,
        hasSolidGround: this.activePlanet?.hasSolidGround !== false,
        onTelegraph: (gunship) => {
          this.audio.playAgcasWarn();
          spawnTypedHitFx({
            pos: add(gunship.pos, mul(gunship.basis?.[2] || [0, 0, 1], 8)),
            surface: 'crit',
            puff: (t, p, sz, v, g, l, gr) => this._puff(t, p, sz, v, g, l, gr),
            fxBursts: this.combatFxBursts,
          });
        },
        onFireProjectile: ({ pos, vel, damage, life, drone }) => {
          if (this.transitions?.active) return;
          this.projectiles.push({
            alive: true, fromPlayer: false, faction: 'enemy',
            pos, prevPos: [...pos], originPos: [...drone.pos],
            vel, damage, life,
          });
        },
        onFireMissile: ({ pos, vel, basis, speed, damage, life, drone }) => {
          if (this.transitions?.active) return;
          this.incomingMissileWarn = 2.6;
          this.audio.playAgcasWarn();
          this.missiles.push({
            alive: true, fromEnemy: true,
            pos, originPos: [...drone.pos], vel, basis, speed,
            age: 0, ignited: false, smokeDist: 0, damage,
            target: { obj: sh, kind: 'player' }, life,
          });
        },
      });
    }

    // Physical 3D Dusk-Sim Homing Missiles (Player + Hostile Gunship Missiles!)
    for (const ms of this.missiles) {
      if (!ms.alive) continue;
      ms.age += simDt;
      if (ms.age >= ms.life) { ms.alive = false; this._spawnDuskExplosion(ms.pos, false); continue; }
      let dir = unit(ms.vel);
      if (ms.age >= 0.16) {
        if (!ms.ignited) { ms.ignited = true; this.audio.playMissileIgnition(); }
        const maxSpd = ms.fromEnemy ? 390 : 560;
        ms.speed = Math.min(maxSpd, ms.speed + (ms.fromEnemy ? 240 : 420) * simDt);
        const tgtOk = ms.fromEnemy
          ? (this.shipAlive && this.ship.rollTimer >= 0.85) // Barrel roll [R] breaks enemy missile lock!
          : (ms.target?.obj?.alive && (ms.target.kind !== 'boss_zone' || this.boss?.alive));
        if (tgtOk && ms.target?.obj) {
          const targetPos = ms.target.kind === 'boss_zone'
            ? (ms.target.obj.worldPos || this.encounters.getZoneWorldPos(this.boss, ms.target.obj))
            : ms.target.obj.pos;
          const toT = sub(targetPos, ms.pos);
          const D = len(toT), u = unit(toT);
          const ang = Math.acos(clamp(dot(dir, u), -1, 1));
          const turnBonus = ms.fromEnemy ? 1.0 : (ms.turnMult || 1.0);
          const maxTurn = (ms.fromEnemy ? 1.85 : (D < 120 ? 8.5 : 2.1 + ms.age * 3.0) * turnBonus) * simDt;
          dir = unit(lerp3(dir, u, ang > 1e-4 ? Math.min(1, maxTurn / ang) : 1));
        }
        ms.vel = mul(dir, ms.speed);
        ms.smokeDist += ms.speed * simDt;
        while (ms.smokeDist > 5.8) {
          ms.smokeDist -= 5.8;
          this._puff(PT.SMOKE, add(ms.pos, mul(dir, -2.5 - ms.smokeDist)), 1.2 + Math.random() * 0.7,
            [(Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4], 3.2, 1.6 + Math.random() * 0.8);
        }
      }
      const prevMsPos = [...ms.pos];
      ms.pos = add(ms.pos, mul(ms.vel, simDt));
      ms.basis = lookBasis(dir, Math.abs(dir[1]) > 0.96 ? [0, 0, -1] : Y_AXIS);

      let hit = false;
      if (ms.fromEnemy) {
        if (this.shipAlive && !this.transitions?.active && segmentSphereHit(prevMsPos, ms.pos, sh.pos, 11.5).hit) {
          ms.alive = false;
          this._spawnDuskExplosion(ms.pos, true);
          this._damagePlayer(ms.damage, ms.originPos || prevMsPos);
          hit = true;
        }
        continue;
      }
      if (this.mode === 'space' && this.boss?.alive) {
        const bHit = this._hitTestBoss(ms.pos, 8, prevMsPos);
        if (bHit.hit) {
          ms.alive = false;
          this._spawnDuskExplosion(bHit.point || ms.pos, true);
          if (bHit.zone) this._damageBossZone(bHit.zone, ms.damage, { weapon: 'missile', crit: true });
          else this._damageBoss(ms.damage, { weapon: 'missile' });
          hit = true;
        }
      }
      if (!hit) {
        for (const dr of this.drones) {
          if (!dr.alive) continue;
          if (segmentSphereHit(prevMsPos, ms.pos, dr.pos, 16).hit) {
            ms.alive = false; this._spawnDuskExplosion(ms.pos, true); this._damageEnemy(dr, ms.damage, true, { weapon: 'missile', crit: !!ms.lockedBonus }); hit = true; break;
          }
        }
      }
      if (!hit && this.mode === 'space') {
        for (const tr of this.worldTransports) {
          if (!tr.alive) continue;
          if (segmentSphereHit(prevMsPos, ms.pos, tr.pos, 64).hit) {
            ms.alive = false; this._spawnDuskExplosion(ms.pos, true); this._damageTransport(tr, ms.damage, true, { weapon: 'missile' }); hit = true; break;
          }
        }
      }
      if (!hit && this.mode === 'surface' && this.planetData && this.activePlanet?.hasSolidGround !== false) {
        const rawG = sampleHeightmap(this.planetData.cpuH16, ms.pos[0], ms.pos[2]);
        const gh = Math.max(0, rawG);
        const wh = this.activePlanet?.biome === 'storm' ? this.sampleOceanWaveY(ms.pos[0], ms.pos[2], this.time) : (rawG <= 0.15 ? 0 : -999);
        const impactH = Math.max(gh, wh);
        const hitWater = (this.activePlanet?.biome !== 'volcanic') && (wh >= gh || rawG <= 0.15);
        if (ms.pos[1] <= impactH + 1.8) {
          ms.alive = false;
          const impactPos = [ms.pos[0], impactH + 1.5, ms.pos[2]];
          this._spawnDuskExplosion(impactPos, !hitWater);
          this._spawnSurfaceBlast(impactPos, hitWater, true);
        }
      } else if (!hit && this.mode === 'space') {
        for (const a of this.asteroids) {
          if (!a.alive) continue;
          if (segmentSphereHit(prevMsPos, ms.pos, a.pos, a.radius + 7).hit) {
            ms.alive = false; a.hp -= ms.damage; this._spawnDuskExplosion(ms.pos, true);
            if (a.hp <= 0) a.alive = false;
            hit = true;
            break;
          }
        }
        if (!hit && this.sys.abandonedStation?.parts) {
          const ab = this.sys.abandonedStation;
          for (const part of ab.parts) {
            if (segmentSphereHit(prevMsPos, ms.pos, add(ab.pos, part.offset), (part.radius || 2200) + 6).hit) {
              ms.alive = false;
              this._spawnDuskExplosion(ms.pos, true);
              hit = true;
              break;
            }
          }
        }
      }
    }

    // Swept Plasma Cannon Projectiles (zero tunneling + Terrain, Water, Station, Venator & Freighter impacts!)
    for (const pr of this.projectiles) {
      if (!pr.alive) continue;
      pr.life -= simDt;
      if (pr.life <= 0) { pr.alive = false; continue; }
      const prevPos = pr.prevPos ? [...pr.prevPos] : [...pr.pos];
      pr.prevPos = [...pr.pos];
      pr.pos = add(pr.pos, mul(pr.vel, simDt));
      pr.dist = (pr.dist || 0) + len(sub(pr.pos, prevPos));

      let hit = false;
      if (pr.fromPlayer || pr.faction === 'ally') {
        if (this.mode === 'space' && this.boss?.alive) {
          const bHit = this._hitTestBoss(pr.pos, 4, prevPos);
          if (bHit.hit) {
            pr.alive = false;
            const impactPos = bHit.point || pr.pos;
            this._spawnBlasterImpact(impactPos, bHit.zone ? 'crit' : ((this.boss.shield || 0) > 0 ? 'shield' : 'metal'), null, { quiet: true });
            if (bHit.zone) this._damageBossZone(bHit.zone, pr.damage, { weapon: 'laser' });
            else this._damageBoss(pr.damage, { weapon: 'laser' });
            hit = true;
          }
        }
        if (!hit) {
          for (const dr of this.drones) {
            if (!dr.alive) continue;
            const seg = segmentSphereHit(prevPos, pr.pos, dr.pos, 10.5);
            if (seg.hit) {
              pr.alive = false;
              const impactKind = (dr.shield || 0) > 0 ? 'shield' : 'metal';
              this._spawnBlasterImpact(seg.point, impactKind, null, { quiet: !!pr.fromPlayer });
              this._damageEnemy(dr, pr.damage, pr.fromPlayer, { weapon: 'laser' });
              hit = true;
              break;
            }
          }
        }
        if (!hit && this.mode === 'space') {
          for (const tr of this.worldTransports) {
            if (!tr.alive) continue;
            const seg = segmentSphereHit(prevPos, pr.pos, tr.pos, 58);
            if (seg.hit) {
              pr.alive = false;
              const impactKind = (tr.shield || 0) > 0 ? 'shield' : 'metal';
              this._spawnBlasterImpact(seg.point, impactKind, null, { quiet: !!pr.fromPlayer });
              this._damageTransport(tr, pr.damage, pr.fromPlayer, { weapon: 'laser' });
              hit = true;
              break;
            }
          }
        }
        if (!hit && pr.fromPlayer && this.mode === 'space') {
          for (const a of this.asteroids) {
            if (!a.alive) continue;
            const seg = segmentSphereHit(prevPos, pr.pos, a.pos, a.radius + 4);
            if (seg.hit) {
              pr.alive = false;
              a.hp -= pr.damage;
              this._spawnBlasterImpact(seg.point, 'metal');
              if (a.hp <= 0) { a.alive = false; this._spawnDuskExplosion(a.pos, true); }
              hit = true;
              break;
            }
          }
        }
      } else if (!this.transitions?.active) {
        const seg = segmentSphereHit(prevPos, pr.pos, sh.pos, 6.8);
        if (seg.hit) {
          pr.alive = false;
          this._damagePlayer(pr.damage, pr.originPos || prevPos);
          hit = true;
        }
      }

      // World solid impact physics (terrain/rocks/trees, water/storm ocean, stations, Venator, freighters!)
      if (!hit && this.mode === 'surface') {
        if (this.airPort && len(sub(pr.pos, this.airPort.pos)) < 118) {
          pr.alive = false;
          this._spawnBlasterImpact(pr.pos, 'metal');
          hit = true;
        } else if (this.planetData && this.activePlanet?.hasSolidGround !== false) {
          const samples = [lerp3(prevPos, pr.pos, 0.5), pr.pos];
          for (const pt of samples) {
            const rawG = sampleHeightmap(this.planetData.cpuH16, pt[0], pt[2]);
            const gh = Math.max(0, rawG);
            const wh = this.activePlanet?.biome === 'storm'
              ? this.sampleOceanWaveY(pt[0], pt[2], this.time)
              : (rawG <= 0.15 ? 0 : -999);
            const impactH = Math.max(gh, wh);
            if (pt[1] <= impactH + 1.4) {
              const hitWater = (this.activePlanet?.biome !== 'volcanic') && (wh >= gh || rawG <= 0.15);
              pr.alive = false;
              this._spawnBlasterImpact([pt[0], impactH + 0.8, pt[2]], hitWater ? 'water' : 'ground');
              hit = true;
              break;
            }
          }
        }
      } else if (!hit && this.mode === 'space') {
        for (const stObj of spaceStations) {
          const dx = pr.pos[0] - stObj.pos[0];
          const dy = pr.pos[1] - stObj.pos[1];
          const dz = pr.pos[2] - stObj.pos[2];
          const { radLim, hLim } = this._getStationCollisionBounds(stObj);
          if (Math.hypot(dx, dz) < radLim && Math.abs(dy) < hLim) {
            pr.alive = false;
            this._spawnBlasterImpact(pr.pos, 'metal');
            hit = true;
            break;
          }
        }
        if (!hit && this.sys.venator && this._testVenatorHull(pr.pos, 4)) {
          pr.alive = false;
          this._spawnBlasterImpact(pr.pos, 'metal');
          hit = true;
        }
        if (!hit && this.sys.abandonedStation?.parts) {
          const ab = this.sys.abandonedStation;
          for (const part of ab.parts) {
            if (len(sub(pr.pos, add(ab.pos, part.offset))) < (part.radius || 2200) + 4) {
              pr.alive = false;
              this._spawnBlasterImpact(pr.pos, 'metal');
              hit = true;
              break;
            }
          }
        }
        if (!hit) {
          for (const npc of this.npcs) {
            if (!npc.alive || npc.kind !== 'freighter' || npc.isRareTransport) continue;
            if (len(sub(pr.pos, npc.pos)) < 52) {
              pr.alive = false;
              this._spawnBlasterImpact(pr.pos, 'metal');
              hit = true;
              break;
            }
          }
        }
      }
    }

    this.projectiles = this.projectiles.filter((p) => p.alive);
    this.missiles = this.missiles.filter((m) => m.alive);

    // Speed Dust, EVERSPACE 2 Gravitational Cruise Slipstream Filaments & Re-entry Streaks
    const spd = len(sh.vel);
    const speedNorm = clamp(spd / 260, 0, 1);
    const dir = spd > 5 ? unit(sh.vel) : sh.flightBasis[2];
    const inCruise = this.mode === 'space' && sh.cruise > 0.08;
    const isStormRain = this.mode === 'surface' && this.activePlanet?.biome === 'storm';
    for (const sl of this.speedLines) {
      if (inCruise) {
        // Silky ship-relative gravitational slipstream ribbons flowing steadily around the hull halo!
        if (sl.cruiseZ === undefined) sl.cruiseZ = (Math.random() - 0.2) * 180;
        sl.cruiseZ -= (185 + sh.cruise * 420) * dt;
        if (sl.cruiseZ < -32) sl.cruiseZ += 215;
        const swirl = sl.ringAng + this.time * 0.35 + sl.cruiseZ * 0.008;
        const rOff = sl.ringRad * (0.95 + 0.15 * Math.sin(this.time * 2.0 + sl.ringAng));
        sl.pos = add(sh.pos, add(mul(dir, sl.cruiseZ),
          add(mul(sh.flightBasis[0], Math.cos(swirl) * rOff), mul(sh.flightBasis[1], Math.sin(swirl) * rOff))));
        sl.dir = dir;
        sl.len = 22 + sh.cruise * 44;
        sl.width = sl.warm ? 0.18 : 0.24;
        sl.col = sl.warm ? [1.0, 0.84, 0.44] : [0.36, 0.84, 1.0];
        const zFade = smooth(-28, 12, sl.cruiseZ) * (1 - smooth(135, 182, sl.cruiseZ));
        sl.alpha = clamp(sh.cruise * zFade * (sl.warm ? 0.56 : 0.68), 0, 0.72);
      } else if (isStormRain) {
        sl.cruiseZ = undefined;
        const rainDir = unit([-0.34, -0.92, -0.18]);
        sl.pos = add(sl.pos, mul(rainDir, 155 * dt));
        const anchor = add(sh.pos, mul(dir, 36));
        const rel = sub(sl.pos, anchor);
        if (len(rel) > 88 || sl.pos[1] < sh.pos[1] - 34) {
          sl.pos = add(anchor, [
            (Math.random() - 0.5) * 95,
            18 + Math.random() * 44,
            (Math.random() - 0.5) * 95,
          ]);
        }
        sl.dir = rainDir;
        sl.len = 6.5 + speedNorm * 6.5;
        sl.width = 0.095;
        sl.col = this.stormLightning > 0.25 ? [0.78, 0.90, 1.0] : [0.46, 0.62, 0.78];
        sl.alpha = 0.48;
      } else {
        sl.cruiseZ = undefined;
        const rel = sub(sl.pos, sh.pos);
        if (len(rel) > 190 || dot(rel, dir) < -40) {
          const spread = this.reentryHeat > 0.25 ? 65 : 125;
          sl.pos = add(sh.pos, add(mul(dir, 85 + Math.random() * 85),
            add(mul(sh.flightBasis[0], (Math.random() - 0.5) * spread), mul(sh.flightBasis[1], (Math.random() - 0.5) * spread))));
        }
        sl.dir = dir;
        sl.len = 2.5 + speedNorm * 14 + this.reentryHeat * 24;
        sl.width = this.reentryHeat > 0.2 ? 0.34 : 0.14;
        sl.col = this.reentryHeat > 0.2 ? [1.0, 0.56, 0.16] : [0.76, 0.92, 1.0];
        sl.alpha = clamp((speedNorm - 0.12) * 0.72 + this.reentryHeat * 0.85, 0, 0.92);
      }
    }

    this.audio.updateFlight(speedNorm, sh.boost, sh.cruise, this.atmoBlend, Math.max(this.reentryHeat, this.solarHeat), this.warpAmount, isStormRain ? 1.0 : 0.0);
  }

  _stepHyperdrive(dt) {
    this.warpTimer += dt;
    const t = clamp(this.warpTimer / this.warpDuration, 0, 1);
    const targetName = SYSTEMS[this.warpTargetId].name;
    let phaseLabel = 'ФАЗА 1/3 · ГРАВИТАЦИОННАЯ ЗАРЯДКА';
    if (t < 0.30) {
      this.warpCharge = ease(t / 0.30); this.warpAmount = 0; this.warpExit = 0;
    } else if (t < 0.82) {
      phaseLabel = 'ФАЗА 2/3 · ГИПЕРКОРИДОР АКТИВЕН';
      if (!this.warpBurstPlayed) { this.warpBurstPlayed = true; this.audio.playGravityBurst(); this.flash = 0.78; }
      this.warpCharge = 1.0 - ease(clamp((t - 0.30) / 0.12, 0, 1));
      this.warpAmount = t < 0.38 ? ease((t - 0.30) / 0.08) : 1.0;
      this.warpExit = 0;
      if (!this.warpSwapped && t >= 0.58) {
        this.warpSwapped = true;
        this._loadSystem(this.warpTargetId, true);
        saveProgress(this.progress);
      }
    } else {
      phaseLabel = 'ФАЗА 3/3 · ДЕКОМПРЕССИЯ · ПРИБЫТИЕ';
      const p3 = (t - 0.82) / 0.18;
      if (p3 < 0.16) this.flash = Math.max(this.flash, 0.84);
      this.warpCharge = 0; this.warpAmount = 1.0 - ease(p3); this.warpExit = Math.sin(p3 * Math.PI);
    }
    this.ui.setWarpBanner(true, targetName, t, phaseLabel);
    this.audio.updateFlight(1, 1, 1, 0, 0, Math.max(this.warpAmount, this.warpCharge * 0.55));
    if (t >= 1) {
      this.warping = false; this.warpCharge = 0; this.warpAmount = 0; this.warpExit = 0;
      this.ui.setWarpBanner(false);
      if (this.transitions) {
        const isFirstDiscovery = this.gameMode === 'free' && !this._hasDiscoveredSystem(this.sys.id);
        if (isFirstDiscovery) {
          this._markSystemDiscovered(this.sys.id);
          this.transitions.start('system_discovery', {
            sys: this.sys,
            duration: 1.85,
            skippable: true,
            onComplete: () => {
              this.ui.showToast(`ОТКРЫТ СЕКТОР: ${this.sys.name}`, 3.4);
            },
          });
        } else {
          this.transitions.start('hyperjump_in', {
            sys: this.sys,
            duration: 1.85,
            skippable: true,
            onComplete: () => {
              this.ui.showToast(`ПРИБЫТИЕ: ${this.sys.name}`, 3.4);
            },
          });
        }
      } else {
        this.ui.showToast(`ПРИБЫТИЕ: ${this.sys.name}`, 3.4);
      }
    }
  }

  _updateCamera(dt) {
    const sh = this.ship;
    const menuAnchor = this.sys.station?.pos || this.sys.venator?.pos || this.sys.spawnPos;
    const menuCamPos = () => {
      const ang = this.time * 0.038;
      return [
        menuAnchor[0] + 9400 + Math.sin(ang) * 950,
        menuAnchor[1] + 2850 + Math.cos(ang * 0.7) * 260,
        menuAnchor[2] + 7900,
      ];
    };
    const menuLookTarget = () => add(menuAnchor, [-28000, -800, -6800]);

    if (this.screen === 'intro') {
      // New Cinematic Intro: orbital sweep around 15x Gangut Space Hub emerging from shadow into blazing starlight!
      // Zero planet clipping — glides seamlessly with zero cut directly into the exact Start Menu frame!
      const riseT = ease(clamp(this.introTimer / 3.8, 0, 1));
      const st = menuAnchor;
      const mPos = menuCamPos();
      const mLook = menuLookTarget();

      // Start nestled outside Gangut's dark shadow flank (station silhouette eclipses the star),
      // then arc gracefully upward & outward into bright golden starlight & lens flare!
      const p0 = add(st, [6000, -1600, 1900]);
      const pMid = add(st, [8800, 850, 5800]);
      const omt = 1 - riseT;
      const introPos = [
        omt * omt * p0[0] + 2 * omt * riseT * pMid[0] + riseT * riseT * mPos[0],
        omt * omt * p0[1] + 2 * omt * riseT * pMid[1] + riseT * riseT * mPos[1],
        omt * omt * p0[2] + 2 * omt * riseT * pMid[2] + riseT * riseT * mPos[2],
      ];
      const look0 = add(st, [-5400, 720, -1350]);
      const introLook = lerp3(look0, mLook, ease(clamp((riseT - 0.08) / 0.92, 0, 1)));

      const g = this.introExiting ? ease(clamp(this.introExitT, 0, 1)) : 0;
      this.cam.pos = lerp3(introPos, mPos, g);
      this.cam.basis = lookBasis(sub(lerp3(introLook, mLook, g), this.cam.pos), Y_AXIS);
      this.cam.focal = mix(0.82, 0.78, Math.max(riseT * 0.7, g));
      this.cam.cy = 0.5;
      this.cam.showShip = false;
      this.cam.isCockpit = false;
      return;
    }

    if (this.screen === 'start') {
      this.cam.pos = menuCamPos();
      this.cam.basis = lookBasis(sub(menuLookTarget(), this.cam.pos), Y_AXIS);
      this.cam.focal = 0.78; this.cam.cy = 0.5; this.cam.showShip = false; this.cam.isCockpit = false;
      return;
    }
    if (!this.shipAlive) {
      const a = (2.6 - this.deathTimer) * 0.85, rad = 24 + (2.6 - this.deathTimer) * 8.5;
      this.cam.pos = add(this.deathPos, [Math.cos(a) * rad, 9.5, Math.sin(a) * rad]);
      this.cam.basis = lookBasis(sub(this.deathPos, this.cam.pos), Y_AXIS);
      this.cam.focal = 0.74; this.cam.cy = 0.5; this.cam.showShip = false; this.cam.isCockpit = false;
      return;
    }

    const bhTremor = this.blackHoleWarnStage === 2 ? 0.24 : (this.blackHoleWarnStage === 1 ? 0.08 : 0);
    const shakeAmp = this.reentryHeat * 0.34 + this.solarHeat * 0.30 + this.warpCharge * 0.22 + (this.exitAscentProgress || 0) * 0.16 + bhTremor;
    const shake = shakeAmp > 0.01
      ? [Math.sin(this.time * 47.0) * shakeAmp, Math.cos(this.time * 53.0) * shakeAmp, Math.sin(this.time * 39.0) * shakeAmp * 0.5]
      : [0, 0, 0];
    const upVec = sh.flightBasis[1], fwdVec = sh.flightBasis[2];

    const clampCamFloor = () => {
      if (this.mode === 'surface' && this.planetData) {
        let minCamY = this.activePlanet && this.activePlanet.hasSolidGround === false
          ? 12
          : Math.max(0, sampleHeightmap(this.planetData.cpuH16, this.cam.pos[0], this.cam.pos[2])) + 2.4;
        if (this.activePlanet?.biome === 'storm') {
          minCamY = Math.max(minCamY, this.sampleOceanWaveY(this.cam.pos[0], this.cam.pos[2], this.time) + 8);
        }
        if (this.cam.pos[1] < minCamY) this.cam.pos[1] = minCamY;
      }
    };

    // Subtle inertial pilot head sway inside the 3D Wasp Interdictor cockpit!
    const tgtSway = [
      -this.mouseAim[0] * 0.032 - sh.bank * 0.024,
      -this.mouseAim[1] * 0.022 - sh.boost * 0.016,
      sh.boost * 0.035 + sh.cruise * 0.04,
    ];
    this.cockpitSway = [
      damp(this.cockpitSway[0], tgtSway[0], 7.5, dt),
      damp(this.cockpitSway[1], tgtSway[1], 7.5, dt),
      damp(this.cockpitSway[2], tgtSway[2], 6.5, dt),
    ];

    // 360° Free-Orbit Cruise Camera state damping (smoothly springs back behind tail when Cruise ends!)
    const inCruiseOrbit = this.mode === 'space' && sh.cruiseOn && this.entryState === 'none';
    if (!inCruiseOrbit) {
      this.cruiseCam.targetAzim = 0;
      this.cruiseCam.targetElev = 0.22;
      this.cruiseCam.targetDist = 17.5;
    }
    this.cruiseCam.blend = damp(this.cruiseCam.blend, inCruiseOrbit ? 1 : 0, inCruiseOrbit ? 3.5 : 4.2, dt);
    this.cruiseCam.azim = damp(this.cruiseCam.azim, this.cruiseCam.targetAzim, 7.5, dt);
    this.cruiseCam.elev = damp(this.cruiseCam.elev, this.cruiseCam.targetElev, 7.5, dt);
    this.cruiseCam.dist = damp(this.cruiseCam.dist, this.cruiseCam.targetDist, 7.5, dt);

    if (this.cameraMode === 1) {
      const fovDeg = clamp(this.settings.cockpitFov ?? 82, 60, 110);
      const fovFocal = 0.5 / Math.tan((fovDeg * 0.5) * (Math.PI / 180));
      const seatZ = 1.55 - (fovDeg - 82) * 0.0045 - (this.combatState?.recoilKick || 0) * 0.32;
      this.cam.pos = add(add(sh.pos, rotateMat3(sh.basis, [0, 0.78, seatZ])), mul(shake, 0.20));
      this.cam.basis = sh.basis;
      this.cam.focal = damp(this.cam.focal, fovFocal + this.warpCharge * 0.14, 10.0, dt);
      this.cam.cy = damp(this.cam.cy, 0.48, 7.0, dt);
      this.cam.showShip = false;
      this.cam.isCockpit = true;
    } else if (this.cruiseCam.blend > 0.02) {
      // Smooth 360° Free-Orbit Camera around the S-swaying starfighter during Cruise!
      const b = ease(clamp(this.cruiseCam.blend, 0, 1));
      const ce = Math.cos(this.cruiseCam.elev), se = Math.sin(this.cruiseCam.elev);
      const ca = Math.cos(this.cruiseCam.azim), sa = Math.sin(this.cruiseCam.azim);
      const dOrb = this.cruiseCam.dist;
      const orbLocal = [
        sa * ce * dOrb + Math.sin(this.time * 0.92 - 0.5) * 0.75 * b,
        se * dOrb,
        -ca * ce * dOrb,
      ];
      const baseLocal = this.cameraMode === 2 ? [0, 9.2, -27.5] : [0, 3.65, -14.8];
      const curLocal = lerp3(baseLocal, orbLocal, b);
      this.cam.pos = add(add(sh.pos, rotateMat3(sh.flightBasis, curLocal)), shake);
      // Look through ship toward cosmos when behind tail; focus smoothly on ship center when orbiting 360°!
      const orbitAngleFrac = clamp(Math.abs(Math.sin(this.cruiseCam.azim * 0.5)) * 1.4 + Math.abs(this.cruiseCam.elev - 0.22), 0, 1);
      const lookFwdLead = mix(42, 4, orbitAngleFrac) * b + mix(140, 0, b);
      const lookPt = add(sh.pos, mul(fwdVec, lookFwdLead));
      this.cam.basis = lookBasis(sub(lookPt, this.cam.pos), upVec);
      this.cam.focal = damp(this.cam.focal, 0.72 + this.warpCharge * 0.14, 6.0, dt);
      this.cam.cy = damp(this.cam.cy, mix(0.54, 0.50, b), 6.0, dt);
      this.cam.showShip = true;
      this.cam.isCockpit = false;
    } else if (this.cameraMode === 2) {
      const tgt = [-this.mouseAim[0] * 1.4, 9.2 - this.mouseAim[1] * 0.8, -27.5 - sh.boost * 2.2];
      this.camLocalOff = [
        damp(this.camLocalOff[0], tgt[0], 6.5, dt),
        damp(this.camLocalOff[1], tgt[1], 6.5, dt),
        damp(this.camLocalOff[2], tgt[2], 6.5, dt),
      ];
      this.cam.pos = add(add(sh.pos, rotateMat3(sh.flightBasis, this.camLocalOff)), shake);
      clampCamFloor();
      this.cam.basis = lookBasis(sub(add(sh.pos, mul(fwdVec, 65)), this.cam.pos), upVec);
      this.cam.focal = damp(this.cam.focal, 0.72 + this.warpCharge * 0.14, 7.0, dt);
      this.cam.cy = damp(this.cam.cy, 0.52, 7.0, dt);
      this.cam.showShip = true;
      this.cam.isCockpit = false;
    } else {
      // Smooth EVERSPACE 2 Chase Cam (looks naturally downward along diving nose during cloud breakout!)
      const breakoutTilt = this.landingBreakoutTimer > 0 ? smooth(0, 2.4, this.landingBreakoutTimer) : 0;
      const recoilZ = (this.combatState?.recoilKick || 0) * 1.1;
      const tgt = [-this.mouseAim[0] * 0.95, 3.65 + breakoutTilt * 1.45 - this.mouseAim[1] * 0.42, -14.8 - sh.boost * 1.5 - recoilZ];
      this.camLocalOff = [
        damp(this.camLocalOff[0], tgt[0], 7.0, dt),
        damp(this.camLocalOff[1], tgt[1], 7.0, dt),
        damp(this.camLocalOff[2], tgt[2], 7.0, dt),
      ];
      this.cam.pos = add(add(sh.pos, rotateMat3(sh.flightBasis, this.camLocalOff)), shake);
      clampCamFloor();
      const lookAhead = add(sh.pos, add(mul(fwdVec, 140), [0, -breakoutTilt * 24, 0]));
      this.cam.basis = lookBasis(sub(lookAhead, this.cam.pos), upVec);
      this.cam.focal = damp(this.cam.focal, 0.74 - sh.boost * 0.04 + this.warpCharge * 0.14, 7.0, dt);
      this.cam.cy = damp(this.cam.cy, 0.54, 7.0, dt);
      this.cam.showShip = true;
      this.cam.isCockpit = false;
    }

    if (this.transitions?.applyToCamera(this.cam)) {
      clampCamFloor();
    }
  }

  _renderCurrent() {
    let renderLines = this.speedLines;
    if (this.combatFxBursts?.length) {
      const bursts = [];
      for (let i = 0; i < this.combatFxBursts.length; i++) {
        const b = this.combatFxBursts[i];
        const k = clamp(1 - b.age / Math.max(0.01, b.life), 0, 1);
        if (k <= 0.02) continue;
        const diff = sub(b.a, b.b);
        const l = len(diff);
        if (l < 1e-4) continue;
        bursts.push({
          pos: b.a,
          dir: mul(diff, 1 / l),
          len: l,
          width: b.widthA * k,
          col: b.rgb,
          alpha: b.alpha * k,
        });
      }
      if (bursts.length) renderLines = [...this.speedLines, ...bursts];
    }

    this.renderer.renderScene({
      cam: this.cam, sys: this.sys, time: this.time, mode: this.mode,
      activePlanet: this.activePlanet, planetData: this.planetData,
      atmoBlend: this.atmoBlend, cloudVeil: this.cloudVeil, reentryHeat: this.reentryHeat,
      solarHeat: this.solarHeat,
      spaceFade: this.spaceFade, swarmGlitch: this.swarmGlitch,
      stormLightning: this.stormLightning,
      warpCharge: this.warpCharge, warpAmount: this.warpAmount, warpExit: this.warpExit,
      flash: this.flash, damageFlash: this.damageFlash,
      ship: this.ship, shipAlive: this.shipAlive,
      shipModelId: this.getSelectedShipId(),
      cockpitSway: this.cockpitSway,
      cockpitStick: this.cockpitStick,
      cockpitThrottle: clamp(this.ship.throttle + this.ship.boost * 0.25, 0, 1),
      muzzleGlow: this.muzzleGlow,
      skyPlanets: this.mode === 'surface' ? this.getAlignedSkyPlanets() : [],
      surfaceBlasts: this.mode === 'surface' ? this.surfaceBlasts : [],
      drones: this.drones, npcs: this.npcs, ambientTraffic: this.ambientTraffic, boss: this.boss,
      aeroBuoys: this.aeroBuoys, airPort: this.airPort, blackBoxes: this.blackBoxes,
      asteroids: this.asteroids, spaceClouds: this.spaceClouds, debris: this.debris, abandonedDebris: this.abandonedDebris,
      projectiles: this.projectiles, missiles: this.missiles, particles: this.particles,
      ionTrails: this.ionTrails, speedLines: renderLines,
    });
  }

  _loop(now) {
    const ms = this.lastFrame ? now - this.lastFrame : 16.67;
    this.lastFrame = now;
    const dt = clamp(ms * 0.001, 0.001, 0.06);

    if (this.screen === 'intro') {
      this.time += dt;
      this.introTimer += dt;
      this._stepNpcs(dt);
      this._stepAmbientTraffic(dt);
      const err = this.renderer.assetLoadError;
      const errEl = document.getElementById('introError');
      const retryBtn = document.getElementById('introRetryBtn');
      if (err) {
        if (errEl) {
          errEl.hidden = false;
          errEl.textContent = typeof err === 'string' ? err : (err.message || 'Ошибка загрузки ассетов');
        }
        if (retryBtn) retryBtn.hidden = false;
      } else {
        if (errEl && !errEl.hidden) errEl.hidden = true;
        if (retryBtn && !retryBtn.hidden) retryBtn.hidden = true;
      }
      if (this.renderer.allAssetsReady && this.introTimer >= this.introMinDuration && !this.introExiting) {
        this.introExiting = true;
        this.introExitT = 0;
      }
      if (this.introExiting) {
        this.introExitT += dt / 1.15;
        this.ui.updateIntroExit?.(this.introExitT);
        if (this.introExitT >= 1.0) {
          this.introExiting = false;
          this.screen = 'start';
          this.ui.syncOverlays(this.screen, this.tacticalReturnTo);
        }
      }
      this._updateCamera(dt);
      this._renderCurrent();
    } else if (this.screen === 'start') {
      this.time += dt;
      this._stepNpcs(dt);
      this._stepAmbientTraffic(dt);
      if (this.time > 1.2) this.renderer.stepAdaptive(ms);
      this._updateCamera(dt);
      this._renderCurrent();
    } else if (this.screen === 'map3d') {
      // Tactical Pause with LIVE space/planet shaders (stars, corona, rings keep living!)
      this.time += dt;
      this.map3d.step(dt);
    } else if (this.screen === 'hangar') {
      // Interactive 3D Station Hangar Dock (live space + passing ships + blue energy barrier!)
      this.time += dt;
      this.hangar.step(dt);
    } else if (this.screen === 'cutscene') {
      this.time += dt;
      this.ui.stepCutscene(dt);
    } else if (this.screen === 'flight') {
      this.time += dt;
      this.flash = damp(this.flash, 0, 5.5, dt);
      this.damageFlash = damp(this.damageFlash, 0, 4.5, dt);
      if (this.time > 1.2) this.renderer.stepAdaptive(ms);

      if (this.warping) this._stepHyperdrive(dt);
      else this._stepFlight(dt);

      this._updateCamera(dt);
      this._renderCurrent();
      this.ui.updateFlightHud();
    } else {
      this.ui.updateTelemetry(false);
    }

    requestAnimationFrame((t) => this._loop(t));
  }
}

try {
  new AetherionGame();
} catch (err) {
  console.error(err);
  const box = document.getElementById('errorBox');
  if (box) box.textContent = `Ошибка запуска Aetherion:\n${err.message || err}`;
}
