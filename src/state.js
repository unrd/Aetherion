// ============================================================================
// AETHERION v4 — Narrative Save State, Relationship Alignment & Settings
// Linear Lem-inspired campaign (sandbox cargo/mining/currency stripped!)
// ============================================================================

import { SYSTEMS } from './data.js';
import { clamp } from './math.js';

const SAVE_KEY = 'aetherion_story_v4';
export const FREE_SAVE_KEY = 'aetherion_free_v1';
const SETTINGS_KEY = 'aetherion_settings_v2';
export const CARGO_SLOTS_COUNT = 24;

const LEGACY_GOOD_NAMES = {
  aerogel: 'ОБЛАЧНЫЙ АЭРОГЕЛЬ',
  cinnabar: 'КАНЬОННАЯ КИНОВАРЬ',
  cryoresin: 'АЛЬПИЙСКАЯ СМОЛА',
  stormcore: 'ШТОРМОВОЙ КОНДЕНСАТ',
  aether_cell: 'ЯЧЕЙКИ ЭФИРА',
  titanium_ore: 'ТИТАНОВАЯ РУДА',
  cryo_meds: 'КРИОМЕДИКАМЕНТЫ',
  swarm_shards: 'ОСКОЛКИ РОЯ',
  unmarked_isotopes: 'НЕМАРКИРОВАННЫЕ ИЗОТОПЫ',
  pirate_decoders: 'ПИРАТСКИЕ ДЕКОДЕРЫ',
};

function sanitizeCargoSlot(slot) {
  if (!slot || typeof slot !== 'object' || !slot.id) return null;
  const id = String(slot.id);
  return {
    id,
    name: String(slot.name || LEGACY_GOOD_NAMES[id] || id),
    category: String(slot.category || (slot.contraband ? 'contraband' : 'regular')),
    contraband: !!slot.contraband,
    boughtPrice: Math.max(0, Math.round(Number(slot.boughtPrice) || 0)),
    boughtSys: String(slot.boughtSys || 'aetheris'),
  };
}

function normalizeCargoSlots(rawSlots, legacyCargo) {
  const slots = new Array(CARGO_SLOTS_COUNT).fill(null);
  if (Array.isArray(rawSlots)) {
    const n = Math.min(CARGO_SLOTS_COUNT, rawSlots.length);
    for (let i = 0; i < n; i++) {
      slots[i] = sanitizeCargoSlot(rawSlots[i]);
    }
    return slots;
  }
  if (legacyCargo && typeof legacyCargo === 'object') {
    let idx = 0;
    for (const [id, qtyRaw] of Object.entries(legacyCargo)) {
      const qty = Math.max(0, Math.floor(Number(qtyRaw) || 0));
      for (let k = 0; k < qty && idx < CARGO_SLOTS_COUNT; k++) {
        slots[idx++] = sanitizeCargoSlot({ id });
      }
    }
  }
  return slots;
}

export const VALID_QUALITIES = ['auto', '3', '2', '1', '0', 'hd450', 'hd560', 'hd720'];

export const DEFAULT_SETTINGS = {
  quality: 'auto',      // 'auto' | '3'..'0' | 'hd450' | 'hd560' | 'hd720'
  renderMode: 'bayer4', // 'bayer4' | 'bayer8' | 'yliluoma' | 'knoll'
  paletteId: 'aetherion32', // 'aetherion32' | 'dos24' | 'pico16' | 'amber8'
  telemetry: false,
  volume: 85,
  defaultView: 0,       // 0 = Chase, 1 = Cockpit, 2 = Wide
  cockpitFov: 82,       // 60..110 deg vertical FOV in 3D cockpit view
};

// Playable Starfighter Classes (Free Mode Ship Picker!)
export const PLAYER_SHIPS = {
  aetherion: {
    id: 'aetherion',
    name: 'ЭФИРИОН Mk.II',
    role: 'СБАЛАНСИРОВАННЫЙ РАЗВЕДЧИК',
    desc: 'Усиленные энергощиты, устойчивая броня и надёжный теплоотвод для долгих экспедиций.',
    damage: 30,
    fireCooldown: 0.135,
    coolRate: 2.5,
    maxShield: 135,
    shieldRegen: 19,
    maxArmor: 115,
    maxHull: 125,
    speedMult: 1.0,
    turnMult: 1.0,
    boostMult: 1.15,
    maxMissiles: 8,
    missileRearmSec: 7.5,
    nozzles: [[-1.18, -0.02, -3.55], [1.18, -0.02, -3.55]],
    plumeRadScale: 1.0,
    plumeLenScale: 1.0,
    muzzles: [[-2.15, -0.18, 3.6], [2.15, -0.18, 3.6]],
  },
  valkyrie: {
    id: 'valkyrie',
    name: 'ВАЛЬКИРИЯ X-7',
    role: 'ШТУРМОВОЙ ПЕРЕХВАТЧИК',
    desc: 'Новый тяжёлый перехватчик: повышенная скорость, острая манёвренность, усиленный залп и 10 ракет.',
    damage: 36,
    fireCooldown: 0.115,
    coolRate: 2.75,
    maxShield: 108,
    shieldRegen: 16,
    maxArmor: 96,
    maxHull: 108,
    speedMult: 1.18,
    turnMult: 1.24,
    boostMult: 1.32,
    maxMissiles: 10,
    missileRearmSec: 6.4,
    // Single huge central main turbine bell measured directly from space_fighter.glb!
    nozzles: [[0, -0.135, -4.52]],
    plumeRadScale: 1.56,
    plumeLenScale: 1.22,
    muzzles: [[-3.79, -0.01, 0.32], [3.79, -0.01, 0.32]],
  },
};

export const SHIP_SPEC = PLAYER_SHIPS.aetherion;

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
    const q = String(raw.quality ?? 'auto');
    const rm = String(raw.renderMode ?? 'bayer4');
    const pid = String(raw.paletteId ?? 'aetherion32');
    return {
      quality: VALID_QUALITIES.includes(q) ? q : 'auto',
      renderMode: ['bayer4', 'bayer8', 'yliluoma', 'knoll'].includes(rm) ? rm : 'bayer4',
      paletteId: ['aetherion32', 'dos24', 'pico16', 'amber8'].includes(pid) ? pid : 'aetherion32',
      telemetry: raw.telemetry !== undefined ? !!raw.telemetry : false,
      volume: clamp(Math.round(Number(raw.volume ?? 85) / 5) * 5, 0, 100),
      defaultView: [0, 1, 2].includes(Number(raw.defaultView)) ? Number(raw.defaultView) : 0,
      cockpitFov: clamp(Math.round(Number(raw.cockpitFov ?? 82) / 2) * 2, 60, 110),
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(cfg) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(cfg));
  } catch (_) { /* ignore */ }
}

export function hasSavedGame() {
  try {
    return !!localStorage.getItem(SAVE_KEY);
  } catch (_) {
    return false;
  }
}

export function createFreshProgress() {
  return {
    systemId: 'ceto',
    storyStage: 'act1_approach',
    storyEnding: null,
    trustVarga: 0,
    trustKeller: 0,
    ariadneDrift: 0,
    discoveredLogs: [],
    scannedBoxes: [],
    answeredPrompts: [],
    visitedPlanets: [],
    visitedSystems: ['ceto'],
  };
}

export function loadProgress() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (!raw || typeof raw !== 'object' || !SYSTEMS[raw.systemId]) {
      return createFreshProgress();
    }
    const base = createFreshProgress();
    return {
      ...base,
      ...raw,
      discoveredLogs: Array.isArray(raw.discoveredLogs) ? raw.discoveredLogs : [],
      scannedBoxes: Array.isArray(raw.scannedBoxes) ? raw.scannedBoxes : [],
      answeredPrompts: Array.isArray(raw.answeredPrompts) ? raw.answeredPrompts : [],
      visitedPlanets: Array.isArray(raw.visitedPlanets) ? raw.visitedPlanets : [],
      visitedSystems: Array.isArray(raw.visitedSystems) ? raw.visitedSystems : ['ceto'],
    };
  } catch (_) {
    return createFreshProgress();
  }
}

export function saveProgress(prog) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(prog));
  } catch (_) { /* ignore */ }
}

export function clearProgress() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch (_) { /* ignore */ }
}

export function createFreshFreeProgress() {
  return {
    credits: 0,
    bossesDefeated: 0,
    selectedShip: 'aetherion',
    discoveredSystems: ['aetheris'],
    upgrades: { cooling: 0, shield: 0, thruster: 0 },
    cargo: {},
    cargoSlots: new Array(CARGO_SLOTS_COUNT).fill(null),
  };
}

export function loadFreeProgress() {
  try {
    const raw = JSON.parse(localStorage.getItem(FREE_SAVE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return createFreshFreeProgress();
    const upg = raw.upgrades && typeof raw.upgrades === 'object' ? raw.upgrades : {};
    const shipId = PLAYER_SHIPS[raw.selectedShip] ? raw.selectedShip : 'aetherion';
    const cargo = raw.cargo && typeof raw.cargo === 'object' ? { ...raw.cargo } : {};
    const discRaw = Array.isArray(raw.discoveredSystems) ? raw.discoveredSystems.filter((s) => SYSTEMS[s]) : [];
    const discoveredSystems = discRaw.length ? [...new Set(['aetheris', ...discRaw])] : ['aetheris'];
    return {
      credits: Math.max(0, Math.round(Number(raw.credits) || 0)),
      bossesDefeated: Math.max(0, Math.round(Number(raw.bossesDefeated) || 0)),
      selectedShip: shipId,
      discoveredSystems,
      upgrades: {
        cooling: clamp(Math.round(Number(upg.cooling) || 0), 0, 3),
        shield: clamp(Math.round(Number(upg.shield) || 0), 0, 3),
        thruster: clamp(Math.round(Number(upg.thruster) || 0), 0, 3),
      },
      cargo,
      cargoSlots: normalizeCargoSlots(raw.cargoSlots, cargo),
    };
  } catch (_) {
    return createFreshFreeProgress();
  }
}

export function saveFreeProgress(prog) {
  try {
    const shipId = PLAYER_SHIPS[prog?.selectedShip] ? prog.selectedShip : 'aetherion';
    const cargo = prog?.cargo && typeof prog.cargo === 'object' ? prog.cargo : {};
    const discRaw = Array.isArray(prog?.discoveredSystems) ? prog.discoveredSystems.filter((s) => SYSTEMS[s]) : [];
    const discoveredSystems = discRaw.length ? [...new Set(['aetheris', ...discRaw])] : ['aetheris'];
    const clean = {
      credits: Math.max(0, Math.round(Number(prog?.credits) || 0)),
      bossesDefeated: Math.max(0, Math.round(Number(prog?.bossesDefeated) || 0)),
      selectedShip: shipId,
      discoveredSystems,
      upgrades: {
        cooling: clamp(Math.round(Number(prog?.upgrades?.cooling) || 0), 0, 3),
        shield: clamp(Math.round(Number(prog?.upgrades?.shield) || 0), 0, 3),
        thruster: clamp(Math.round(Number(prog?.upgrades?.thruster) || 0), 0, 3),
      },
      cargo,
      cargoSlots: normalizeCargoSlots(prog?.cargoSlots, cargo),
    };
    localStorage.setItem(FREE_SAVE_KEY, JSON.stringify(clean));
  } catch (_) { /* ignore */ }
}

export function clearFreeProgress() {
  try {
    localStorage.removeItem(FREE_SAVE_KEY);
  } catch (_) { /* ignore */ }
}

export function getShipStats(freeProgress = null) {
  const base = (freeProgress?.selectedShip && PLAYER_SHIPS[freeProgress.selectedShip]) || PLAYER_SHIPS.aetherion;
  const upg = freeProgress?.upgrades || {};
  const coolLv = clamp(Number(upg.cooling) || 0, 0, 3);
  const shieldLv = clamp(Number(upg.shield) || 0, 0, 3);
  const thrustLv = clamp(Number(upg.thruster) || 0, 0, 3);
  return {
    ...base,
    coolRate: base.coolRate * (1 + 0.22 * coolLv),
    damage: Math.round(base.damage * (1 + 0.12 * coolLv)),
    maxShield: base.maxShield + 35 * shieldLv,
    shieldRegen: base.shieldRegen + 5 * shieldLv,
    boostMult: base.boostMult + 0.15 * thrustLv,
    maxMissiles: base.maxMissiles + thrustLv,
  };
}
