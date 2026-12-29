// ============================================================================
// AETHERION — Dredge-Style 6x4 Slot Grid Inventory & GOF2 Persistent Economy
// Synced with Free Mode progression (credits, upgrades, cargo, cargoSlots)
// ============================================================================

import { clamp } from './math.js';
import { getShipStats, saveFreeProgress } from './state.js';

export const MAX_CARGO_UNITS = 24;
export const ECONOMY_STORAGE_KEY = 'aetherion_economy_v1';

export const TRADE_GOODS = [
  {
    id: 'aerogel',
    name: 'ОБЛАЧНЫЙ АЭРОГЕЛЬ',
    unit: 'Т',
    category: 'industrial',
    contraband: false,
    basePrice: 120,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 24,
    desc: 'Сверхлёгкий теплоизолятор из верхних слоёв Нимбуса.',
  },
  {
    id: 'cinnabar',
    name: 'КАНЬОННАЯ КИНОВАРЬ',
    unit: 'Т',
    category: 'mineral',
    contraband: false,
    basePrice: 185,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 20,
    desc: 'Тяжёлый рудный концентрат со дна красных ущелий Арройо.',
  },
  {
    id: 'cryoresin',
    name: 'АЛЬПИЙСКАЯ СМОЛА',
    unit: 'Т',
    category: 'bio',
    contraband: false,
    basePrice: 240,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 18,
    desc: 'Биополимер высокогорных хвойных массивов Сильвы.',
  },
  {
    id: 'stormcore',
    name: 'ШТОРМОВОЙ КОНДЕНСАТ',
    unit: 'Т',
    category: 'energy',
    contraband: false,
    basePrice: 310,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 16,
    desc: 'Высокоэнергетическая дейтериевая фракция из океана Темпеста.',
  },
  {
    id: 'aether_cell',
    name: 'ЯЧЕЙКИ ЭФИРА',
    unit: 'Т',
    category: 'tech',
    contraband: false,
    basePrice: 420,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 14,
    desc: 'Резонансные кристаллы для модернизации боевых систем истребителя.',
  },
  {
    id: 'titanium_ore',
    name: 'ТИТАНОВАЯ РУДА',
    unit: 'Т',
    category: 'mineral',
    contraband: false,
    basePrice: 160,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 26,
    desc: 'Прочный конструкционный сплав с астероидных поясов Фронтира.',
  },
  {
    id: 'cryo_meds',
    name: 'КРИОМЕДИКАМЕНТЫ',
    unit: 'Т',
    category: 'medical',
    contraband: false,
    basePrice: 280,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 16,
    desc: 'Стерильные биомодули и криостабилизаторы для дальних аванпостов.',
  },
];

export const BLACK_MARKET_GOODS = [
  {
    id: 'swarm_shards',
    name: 'ОСКОЛКИ РОЯ',
    unit: 'Т',
    category: 'contraband',
    contraband: true,
    basePrice: 680,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 6,
    desc: 'Нестабильные кристаллы Роя — запрещены хартией Фронтира.',
  },
  {
    id: 'unmarked_isotopes',
    name: 'НЕМАРКИРОВАННЫЕ ИЗОТОПЫ',
    unit: 'Т',
    category: 'contraband',
    contraband: true,
    basePrice: 540,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 8,
    desc: 'Теневое ядерное топливо без таможенных кодов сектора.',
  },
  {
    id: 'pirate_decoders',
    name: 'ПИРАТСКИЕ ДЕКОДЕРЫ',
    unit: 'Т',
    category: 'contraband',
    contraband: true,
    basePrice: 790,
    minMult: 0.65,
    maxMult: 1.55,
    baseStock: 5,
    desc: 'Взломщики маяков конвоев и криптоключей корпоративных реле.',
  },
];

export const ALL_GOODS = [...TRADE_GOODS, ...BLACK_MARKET_GOODS];

export const PORT_UPGRADES = [
  {
    id: 'cooling',
    name: 'ПЛАЗМООХЛАДИТЕЛЬ',
    maxLevel: 3,
    costs: [350, 750, 1400],
    bonusDesc: '+22% охлаждение и +12% урон пушек за уровень',
  },
  {
    id: 'shield',
    name: 'УСИЛИТЕЛЬ ЩИТА',
    maxLevel: 3,
    costs: [400, 820, 1500],
    bonusDesc: '+35 ёмкость и +5/с регенерация щита за уровень',
  },
  {
    id: 'thruster',
    name: 'ИОННЫЙ ФОРСАЖ',
    maxLevel: 3,
    costs: [380, 780, 1450],
    bonusDesc: '+15% тяга форсажа и +1 ракета на пилон за уровень',
  },
];

const SYSTEM_NAMES_RU = {
  aetheris: 'ЭТЕРИС',
  ceto: 'ЦЕТО',
  kryon: 'КРИОН',
  erebus: 'ЭРЕБ',
  theia: 'ТЕЙЯ',
};

export const SYSTEM_PRICE_PROFILES = {
  aetheris: {
    aerogel: 0.72,
    cinnabar: 1.24,
    cryoresin: 0.92,
    stormcore: 1.12,
    aether_cell: 0.86,
    titanium_ore: 1.32,
    cryo_meds: 0.90,
    swarm_shards: 1.40,
    unmarked_isotopes: 1.30,
    pirate_decoders: 1.22,
  },
  ceto: {
    aerogel: 1.26,
    cinnabar: 0.74,
    cryoresin: 1.28,
    stormcore: 1.04,
    aether_cell: 1.14,
    titanium_ore: 0.94,
    cryo_meds: 0.78,
    swarm_shards: 1.16,
    unmarked_isotopes: 0.82,
    pirate_decoders: 1.28,
  },
  kryon: {
    aerogel: 1.38,
    cinnabar: 0.92,
    cryoresin: 1.22,
    stormcore: 0.80,
    aether_cell: 1.26,
    titanium_ore: 0.70,
    cryo_meds: 1.36,
    swarm_shards: 0.92,
    unmarked_isotopes: 1.08,
    pirate_decoders: 0.76,
  },
  erebus: {
    aerogel: 1.32,
    cinnabar: 1.26,
    cryoresin: 1.18,
    stormcore: 1.22,
    aether_cell: 0.78,
    titanium_ore: 0.86,
    cryo_meds: 1.44,
    swarm_shards: 0.66,
    unmarked_isotopes: 0.88,
    pirate_decoders: 0.72,
  },
  theia: {
    aerogel: 1.18,
    cinnabar: 1.16,
    cryoresin: 1.34,
    stormcore: 0.72,
    aether_cell: 1.30,
    titanium_ore: 1.28,
    cryo_meds: 1.14,
    swarm_shards: 1.32,
    unmarked_isotopes: 0.74,
    pirate_decoders: 1.18,
  },
};

function findGood(goodId) {
  return ALL_GOODS.find((g) => g.id === goodId) || null;
}

function makeSlotItem(good, boughtSys = 'aetheris', boughtPrice = 0) {
  return {
    id: good.id,
    name: good.name,
    category: good.category || (good.contraband ? 'contraband' : 'regular'),
    contraband: !!good.contraband,
    boughtPrice: Math.max(0, Math.round(Number(boughtPrice) || 0)),
    boughtSys: String(boughtSys || 'aetheris'),
  };
}

// ---------------------------------------------------------------------------
// Dredge-Style 6x4 Slot Grid Cargo Synchronization
// ---------------------------------------------------------------------------
export function syncCargoFromSlots(freeProgress) {
  if (!freeProgress) return {};
  const slots = Array.isArray(freeProgress.cargoSlots)
    ? freeProgress.cargoSlots
    : new Array(MAX_CARGO_UNITS).fill(null);
  const nextCargo = {};
  for (let i = 0; i < MAX_CARGO_UNITS; i++) {
    const it = slots[i];
    if (it && it.id) {
      nextCargo[it.id] = (nextCargo[it.id] || 0) + 1;
    }
  }
  freeProgress.cargo = nextCargo;
  return nextCargo;
}

export function ensureCargoSlots(freeProgress) {
  if (!freeProgress) return new Array(MAX_CARGO_UNITS).fill(null);

  if (!Array.isArray(freeProgress.cargoSlots) || freeProgress.cargoSlots.length !== MAX_CARGO_UNITS) {
    const fresh = new Array(MAX_CARGO_UNITS).fill(null);
    if (Array.isArray(freeProgress.cargoSlots)) {
      const n = Math.min(MAX_CARGO_UNITS, freeProgress.cargoSlots.length);
      for (let i = 0; i < n; i++) {
        const s = freeProgress.cargoSlots[i];
        if (s && s.id) {
          const def = findGood(s.id);
          fresh[i] = def ? makeSlotItem(def, s.boughtSys, s.boughtPrice) : { ...s };
        }
      }
    }
    freeProgress.cargoSlots = fresh;
  }

  // Reconcile if external code directly mutated freeProgress.cargo (e.g. freeProgress.cargo = {})
  const slots = freeProgress.cargoSlots;
  if (freeProgress.cargo && typeof freeProgress.cargo === 'object') {
    const slotCounts = {};
    for (let i = 0; i < MAX_CARGO_UNITS; i++) {
      const s = slots[i];
      if (s && s.id) slotCounts[s.id] = (slotCounts[s.id] || 0) + 1;
    }
    const cargoCounts = {};
    for (const [id, qtyRaw] of Object.entries(freeProgress.cargo)) {
      const q = Math.max(0, Math.floor(Number(qtyRaw) || 0));
      if (q > 0) cargoCounts[id] = q;
    }

    const allIds = new Set([...Object.keys(slotCounts), ...Object.keys(cargoCounts)]);
    let diverged = false;
    for (const id of allIds) {
      if ((slotCounts[id] || 0) !== (cargoCounts[id] || 0)) {
        diverged = true;
        break;
      }
    }

    if (diverged) {
      for (const id of allIds) {
        const targetQty = cargoCounts[id] || 0;
        let curQty = slotCounts[id] || 0;
        if (curQty > targetQty) {
          for (let i = MAX_CARGO_UNITS - 1; i >= 0 && curQty > targetQty; i--) {
            if (slots[i] && slots[i].id === id) {
              slots[i] = null;
              curQty--;
            }
          }
        } else if (curQty < targetQty) {
          const def = findGood(id) || { id, name: id.toUpperCase(), category: 'regular', contraband: false };
          for (let i = 0; i < MAX_CARGO_UNITS && curQty < targetQty; i++) {
            if (!slots[i]) {
              slots[i] = makeSlotItem(def, 'aetheris', 0);
              curQty++;
            }
          }
        }
      }
    }
  }

  syncCargoFromSlots(freeProgress);
  return slots;
}

export function getCargoCount(freeProgress) {
  if (!freeProgress) return 0;
  const slots = ensureCargoSlots(freeProgress);
  let total = 0;
  for (let i = 0; i < slots.length; i++) {
    if (slots[i] && slots[i].id) total++;
  }
  return total;
}

export function addCargoItem(freeProgress, goodId, boughtSys = 'space', boughtPrice = 0) {
  if (!freeProgress) return { ok: false, reason: 'Трюм недоступен' };
  const good = findGood(goodId);
  if (!good) return { ok: false, reason: 'Неизвестный груз' };
  const slots = ensureCargoSlots(freeProgress);
  const slotIndex = slots.findIndex((s) => !s);
  if (slotIndex === -1) {
    return { ok: false, reason: `Трюм заполнен (${MAX_CARGO_UNITS}/${MAX_CARGO_UNITS} Т)` };
  }
  const item = makeSlotItem(good, boughtSys, boughtPrice);
  slots[slotIndex] = item;
  syncCargoFromSlots(freeProgress);
  saveFreeProgress(freeProgress);
  return { ok: true, slotIndex, item };
}

export function rollCollisionCargoLoss(freeProgress, chance = 0.30, rngFn = Math.random) {
  if (!freeProgress) return { lost: null, slotIndex: -1 };
  const slots = ensureCargoSlots(freeProgress);
  const occupied = [];
  for (let i = 0; i < slots.length; i++) {
    if (slots[i] && slots[i].id) occupied.push(i);
  }
  if (!occupied.length) return { lost: null, slotIndex: -1 };
  if (rngFn() >= chance) return { lost: null, slotIndex: -1 };

  const pickIdx = Math.min(occupied.length - 1, Math.floor(rngFn() * occupied.length));
  const slotIndex = occupied[pickIdx];
  const lost = slots[slotIndex];
  slots[slotIndex] = null;
  syncCargoFromSlots(freeProgress);
  saveFreeProgress(freeProgress);
  return { lost, slotIndex };
}

// ---------------------------------------------------------------------------
// GOF2-Style Persistent Supply & Demand Economy (localStorage)
// ---------------------------------------------------------------------------
let _econCache = null;

function createFreshSystemEconomy(sysId) {
  const demandMod = {};
  const stock = {};
  const profile = SYSTEM_PRICE_PROFILES[sysId] || SYSTEM_PRICE_PROFILES.aetheris;
  for (const g of ALL_GOODS) {
    demandMod[g.id] = 1.0;
    const prof = profile[g.id] ?? 1.0;
    // Lower local price correlates with higher local supply!
    const stockScale = clamp(1.9 - prof, 0.55, 1.45);
    stock[g.id] = Math.max(2, Math.round(g.baseStock * stockScale));
  }
  return { demandMod, stock };
}

function createFreshEconomyState() {
  const systems = {};
  for (const sysId of Object.keys(SYSTEM_PRICE_PROFILES)) {
    systems[sysId] = createFreshSystemEconomy(sysId);
  }
  return { systems, updatedAt: Date.now() };
}

function saveEconomyState(state) {
  _econCache = state;
  try {
    localStorage.setItem(ECONOMY_STORAGE_KEY, JSON.stringify(state));
  } catch (_) { /* ignore */ }
}

function loadEconomyState() {
  if (_econCache) return _econCache;
  let state = null;
  try {
    const raw = JSON.parse(localStorage.getItem(ECONOMY_STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object' && raw.systems && typeof raw.systems === 'object') {
      state = raw;
    }
  } catch (_) { /* ignore */ }

  if (!state) {
    state = createFreshEconomyState();
    saveEconomyState(state);
    return state;
  }

  // Gentle wall-clock mean reversion toward 1.0 (half-life ~25 minutes)
  const now = Date.now();
  const elapsedMin = Math.max(0, (now - (Number(state.updatedAt) || now)) / 60000);
  const revertKeep = elapsedMin > 0.05 ? Math.exp(-elapsedMin / 25) : 1.0;

  for (const sysId of Object.keys(SYSTEM_PRICE_PROFILES)) {
    if (!state.systems[sysId]) {
      state.systems[sysId] = createFreshSystemEconomy(sysId);
      continue;
    }
    const sysE = state.systems[sysId];
    sysE.demandMod = sysE.demandMod && typeof sysE.demandMod === 'object' ? sysE.demandMod : {};
    sysE.stock = sysE.stock && typeof sysE.stock === 'object' ? sysE.stock : {};
    const fresh = createFreshSystemEconomy(sysId);
    for (const g of ALL_GOODS) {
      const prevMod = Number(sysE.demandMod[g.id]);
      const baseMod = Number.isFinite(prevMod) ? prevMod : 1.0;
      sysE.demandMod[g.id] = clamp(1.0 + (baseMod - 1.0) * revertKeep, 0.65, 1.55);

      const prevStock = Number(sysE.stock[g.id]);
      const baseStock = Number.isFinite(prevStock) ? prevStock : fresh.stock[g.id];
      sysE.stock[g.id] = Math.max(0, Math.round(fresh.stock[g.id] + (baseStock - fresh.stock[g.id]) * revertKeep));
    }
  }
  state.updatedAt = now;
  _econCache = state;
  return state;
}

export function resetEconomyState() {
  const fresh = createFreshEconomyState();
  saveEconomyState(fresh);
  return fresh;
}

function resolveSysId(sysId) {
  return SYSTEM_PRICE_PROFILES[sysId] ? sysId : 'aetheris';
}

function computeGoodPricing(good, sysId, econState) {
  const sid = resolveSysId(sysId);
  const sysE = econState.systems[sid] || createFreshSystemEconomy(sid);
  const profileMult = SYSTEM_PRICE_PROFILES[sid]?.[good.id] ?? 1.0;
  const demandMod = clamp(Number(sysE.demandMod?.[good.id]) || 1.0, 0.65, 1.55);
  const stock = Math.max(0, Math.round(Number(sysE.stock?.[good.id]) ?? good.baseStock));

  const combinedMult = clamp(profileMult * demandMod, 0.45, 2.25);
  const buyPrice = Math.max(20, Math.round((good.basePrice * combinedMult) / 5) * 5);
  const sellPrice = Math.max(15, Math.round((buyPrice * 0.92) / 5) * 5);
  const trend = combinedMult > 1.06 ? 'up' : combinedMult < 0.94 ? 'down' : 'flat';

  return { buyPrice, sellPrice, trend, stock, demandMod, profileMult };
}

export function getDemandTrend(goodId, sysId = 'aetheris') {
  const good = findGood(goodId);
  if (!good) return { trend: 'flat', demandMod: 1.0, stock: 0, buyPrice: 0, sellPrice: 0 };
  const econ = loadEconomyState();
  return computeGoodPricing(good, sysId, econ);
}

export function getDynamicPortPrices(_timeSec = 0, sysId = 'aetheris') {
  const econ = loadEconomyState();
  const prices = {};
  for (const g of ALL_GOODS) {
    prices[g.id] = computeGoodPricing(g, sysId, econ);
  }
  return prices;
}

export function getMarketList(sysId = 'aetheris', includeBlackMarket = false) {
  const econ = loadEconomyState();
  const list = includeBlackMarket ? ALL_GOODS : TRADE_GOODS;
  return list.map((good) => ({
    good,
    ...computeGoodPricing(good, sysId, econ),
  }));
}

export function getBlackMarketList(sysId = 'aetheris') {
  const econ = loadEconomyState();
  return BLACK_MARKET_GOODS.map((good) => ({
    good,
    ...computeGoodPricing(good, sysId, econ),
  }));
}

export function getTradeRumors(sysId = 'aetheris') {
  const econ = loadEconomyState();
  const sid = resolveSysId(sysId);
  const sysIds = Object.keys(SYSTEM_PRICE_PROFILES);
  const spreads = [];

  for (const good of ALL_GOODS) {
    for (const buySid of sysIds) {
      const b = computeGoodPricing(good, buySid, econ);
      for (const sellSid of sysIds) {
        if (buySid === sellSid) continue;
        const s = computeGoodPricing(good, sellSid, econ);
        const profit = s.sellPrice - b.buyPrice;
        if (profit > 15) {
          spreads.push({
            good,
            buySys: buySid,
            buySysName: SYSTEM_NAMES_RU[buySid] || buySid.toUpperCase(),
            sellSys: sellSid,
            sellSysName: SYSTEM_NAMES_RU[sellSid] || sellSid.toUpperCase(),
            buyPrice: b.buyPrice,
            sellPrice: s.sellPrice,
            profit,
            contraband: !!good.contraband,
            isLocalBuy: buySid === sid,
            isLocalSell: sellSid === sid,
          });
        }
      }
    }
  }

  spreads.sort((a, b) => {
    const localBonusA = (a.isLocalBuy || a.isLocalSell) ? 45 : 0;
    const localBonusB = (b.isLocalBuy || b.isLocalSell) ? 45 : 0;
    return (b.profit + localBonusB) - (a.profit + localBonusA);
  });

  const top = [];
  const seenGoods = new Set();
  for (const sp of spreads) {
    if (seenGoods.has(sp.good.id)) continue;
    seenGoods.add(sp.good.id);
    top.push({
      ...sp,
      text: `${sp.good.name}: покупка в ${sp.buySysName} (${sp.buyPrice} КР) → продажа в ${sp.sellSysName} (${sp.sellPrice} КР, +${sp.profit} КР/Т)`,
    });
    if (top.length >= 4) break;
  }
  return top;
}

function parseTradeArgs(arg3, arg4, arg5) {
  // Supports both (freeProgress, goodId, sysId, qty) AND (freeProgress, goodId, timeSec, sysId, qty)
  if (arg3 === undefined || typeof arg3 === 'string') {
    return { sysId: resolveSysId(arg3 || 'aetheris'), rawQty: arg4 };
  }
  return { sysId: resolveSysId(arg4 || 'aetheris'), rawQty: arg5 };
}

function validateQty(rawQty) {
  if (rawQty === undefined) return { ok: true, amount: 1 };
  if (rawQty === null || rawQty === '' || typeof rawQty === 'boolean') {
    return { ok: false, reason: 'invalid_qty' };
  }
  const n = Number(rawQty);
  if (!Number.isFinite(n) || Math.floor(n) <= 0) {
    return { ok: false, reason: 'invalid_qty' };
  }
  return { ok: true, amount: Math.floor(n) };
}

export function buyTradeGood(freeProgress, goodId, timeOrSys = 'aetheris', sysOrQty = undefined, maybeQty = undefined) {
  if (!freeProgress) return { ok: false, reason: 'Торговля доступна в свободном режиме' };
  const good = findGood(goodId);
  if (!good) return { ok: false, reason: 'Неизвестный товар' };

  const { sysId, rawQty } = parseTradeArgs(timeOrSys, sysOrQty, maybeQty);
  const qtyCheck = validateQty(rawQty);
  if (!qtyCheck.ok) return { ok: false, reason: qtyCheck.reason };
  const amount = qtyCheck.amount;
  const slots = ensureCargoSlots(freeProgress);
  const used = getCargoCount(freeProgress);
  if (used + amount > MAX_CARGO_UNITS) {
    return { ok: false, reason: `Трюм заполнен (${used}/${MAX_CARGO_UNITS} Т)` };
  }

  const econ = loadEconomyState();
  const pricing = computeGoodPricing(good, sysId, econ);
  const totalCost = pricing.buyPrice * amount;
  if ((freeProgress.credits || 0) < totalCost) {
    return { ok: false, reason: `Недостаточно кредитов (нужно ${totalCost} КР)` };
  }

  freeProgress.credits -= totalCost;
  let remaining = amount;
  for (let i = 0; i < MAX_CARGO_UNITS && remaining > 0; i++) {
    if (!slots[i]) {
      slots[i] = makeSlotItem(good, sysId, pricing.buyPrice);
      remaining--;
    }
  }
  syncCargoFromSlots(freeProgress);
  saveFreeProgress(freeProgress);

  const sysE = econ.systems[sysId];
  sysE.stock[goodId] = Math.max(0, (sysE.stock[goodId] ?? good.baseStock) - amount);
  sysE.demandMod[goodId] = clamp((sysE.demandMod[goodId] ?? 1.0) + 0.04 * amount, 0.65, 1.55);
  econ.updatedAt = Date.now();
  saveEconomyState(econ);

  return { ok: true, price: totalCost, unitPrice: pricing.buyPrice, good };
}

export function sellTradeGood(freeProgress, goodId, timeOrSys = 'aetheris', sysOrQty = undefined, maybeQty = undefined) {
  if (!freeProgress) return { ok: false, reason: 'Торговля доступна в свободном режиме' };
  const good = findGood(goodId);
  if (!good) return { ok: false, reason: 'Неизвестный товар' };

  const { sysId, rawQty } = parseTradeArgs(timeOrSys, sysOrQty, maybeQty);
  const qtyCheck = validateQty(rawQty);
  if (!qtyCheck.ok) return { ok: false, reason: qtyCheck.reason };
  const slots = ensureCargoSlots(freeProgress);
  const held = slots.reduce((acc, s) => (s && s.id === goodId ? acc + 1 : acc), 0);
  if (held <= 0) return { ok: false, reason: 'Нет товара в трюме' };

  const amount = clamp(qtyCheck.amount, 1, held);
  const econ = loadEconomyState();
  const pricing = computeGoodPricing(good, sysId, econ);
  const revenue = pricing.sellPrice * amount;

  let removed = 0;
  for (let i = MAX_CARGO_UNITS - 1; i >= 0 && removed < amount; i--) {
    if (slots[i] && slots[i].id === goodId) {
      slots[i] = null;
      removed++;
    }
  }
  syncCargoFromSlots(freeProgress);
  freeProgress.credits = (freeProgress.credits || 0) + revenue;
  saveFreeProgress(freeProgress);

  const sysE = econ.systems[sysId];
  sysE.stock[goodId] = Math.min(60, (sysE.stock[goodId] ?? good.baseStock) + amount);
  sysE.demandMod[goodId] = clamp((sysE.demandMod[goodId] ?? 1.0) - 0.035 * amount, 0.65, 1.55);
  econ.updatedAt = Date.now();
  saveEconomyState(econ);

  return { ok: true, revenue, unitPrice: pricing.sellPrice, good };
}

export function sellCargoSlot(freeProgress, slotIndex, sysId = 'aetheris') {
  if (!freeProgress) return { ok: false, reason: 'Трюм недоступен' };
  if (
    slotIndex === null ||
    slotIndex === undefined ||
    slotIndex === '' ||
    typeof slotIndex === 'boolean' ||
    !Number.isInteger(Number(slotIndex))
  ) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const idx = Number(slotIndex);
  if (idx < 0 || idx >= MAX_CARGO_UNITS) {
    return { ok: false, reason: 'invalid_slot' };
  }
  const slots = ensureCargoSlots(freeProgress);
  if (!slots[idx]) {
    return { ok: false, reason: 'Ячейка пуста' };
  }
  const goodId = slots[idx].id;
  const good = findGood(goodId);
  if (!good) return { ok: false, reason: 'Неизвестный товар' };

  const sid = resolveSysId(sysId);
  const econ = loadEconomyState();
  const pricing = computeGoodPricing(good, sid, econ);

  slots[idx] = null;
  syncCargoFromSlots(freeProgress);
  freeProgress.credits = (freeProgress.credits || 0) + pricing.sellPrice;
  saveFreeProgress(freeProgress);

  const sysE = econ.systems[sid];
  sysE.stock[goodId] = Math.min(60, (sysE.stock[goodId] ?? good.baseStock) + 1);
  sysE.demandMod[goodId] = clamp((sysE.demandMod[goodId] ?? 1.0) - 0.035, 0.65, 1.55);
  econ.updatedAt = Date.now();
  saveEconomyState(econ);

  return { ok: true, revenue: pricing.sellPrice, good, slotIndex: idx };
}

// ---------------------------------------------------------------------------
// Repair & Upgrades (Preserved)
// ---------------------------------------------------------------------------
export function getRepairRearmCost(ship, missilesReady, freeProgress) {
  const stats = getShipStats(freeProgress);
  const armorMissing = Math.max(0, stats.maxArmor - (ship?.armor ?? stats.maxArmor));
  const hullMissing = Math.max(0, stats.maxHull - (ship?.hull ?? stats.maxHull));
  const missilesMissing = Math.max(0, stats.maxMissiles - (missilesReady ?? stats.maxMissiles));
  return Math.round(armorMissing * 0.6 + hullMissing * 0.9 + missilesMissing * 18);
}

export function repairAndRearmShip(app) {
  if (!app || !app.ship) return { ok: false, reason: 'Корабль недоступен' };
  const stats = app.getActiveShipStats();
  const cost = getRepairRearmCost(app.ship, app.missilesReady, app.freeProgress);
  if (cost <= 0 && app.ship.shield >= stats.maxShield) {
    return { ok: false, reason: 'Корпус и боекомплект уже на 100%' };
  }
  const credits = app.freeProgress?.credits || 0;
  if (cost > 0 && credits < cost) {
    return { ok: false, reason: `Недостаточно кредитов (нужно ${cost} КР)` };
  }
  if (cost > 0 && app.freeProgress) {
    app.freeProgress.credits -= cost;
    saveFreeProgress(app.freeProgress);
  }
  app.ship.shield = stats.maxShield;
  app.ship.armor = stats.maxArmor;
  app.ship.hull = stats.maxHull;
  app.missilesReady = stats.maxMissiles;
  app.missileRearmTimer = 0;
  return { ok: true, cost };
}

export function buyPortUpgrade(app, upgradeId) {
  if (!app || !app.freeProgress) return { ok: false, reason: 'Улучшения доступны в свободном режиме' };
  const def = PORT_UPGRADES.find((u) => u.id === upgradeId);
  if (!def) return { ok: false, reason: 'Неизвестный модуль' };
  const curLv = clamp(Number(app.freeProgress.upgrades?.[upgradeId]) || 0, 0, def.maxLevel);
  if (curLv >= def.maxLevel) return { ok: false, reason: 'Достигнут максимальный уровень' };
  const cost = def.costs[curLv];
  if ((app.freeProgress.credits || 0) < cost) {
    return { ok: false, reason: `Недостаточно кредитов (нужно ${cost} КР)` };
  }
  app.freeProgress.credits -= cost;
  app.freeProgress.upgrades[upgradeId] = curLv + 1;
  saveFreeProgress(app.freeProgress);

  const stats = app.getActiveShipStats();
  app.ship.shield = Math.min(stats.maxShield, app.ship.shield + 35);
  app.missilesReady = Math.min(stats.maxMissiles, app.missilesReady + (upgradeId === 'thruster' ? 1 : 0));
  return { ok: true, newLevel: curLv + 1, cost, def };
}
