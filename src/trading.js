// ============================================================================
// AETHERION — Airborne Trading Port («ПОРТ «АЭРОС») Economy, Cargo & Upgrades
// Synced with Free Mode progression (credits, upgrades, cargo) in state.js
// ============================================================================

import { clamp } from './math.js';
import { getShipStats, saveFreeProgress } from './state.js';

export const MAX_CARGO_UNITS = 24;

export const TRADE_GOODS = [
  {
    id: 'aerogel',
    name: 'ОБЛАЧНЫЙ АЭРОГЕЛЬ',
    unit: 'Т',
    basePrice: 120,
    minMult: 0.72,
    maxMult: 1.38,
    desc: 'Сверхлёгкий теплоизолятор из верхних слоёв Нимбуса.',
  },
  {
    id: 'cinnabar',
    name: 'КАНЬОННАЯ КИНОВАРЬ',
    unit: 'Т',
    basePrice: 185,
    minMult: 0.75,
    maxMult: 1.42,
    desc: 'Тяжёлый рудный концентрат со дна красных ущелий Арройо.',
  },
  {
    id: 'cryoresin',
    name: 'АЛЬПИЙСКАЯ СМОЛА',
    unit: 'Т',
    basePrice: 240,
    minMult: 0.78,
    maxMult: 1.45,
    desc: 'Биополимер высокогорных хвойных массивов Сильвы.',
  },
  {
    id: 'stormcore',
    name: 'ШТОРМОВОЙ КОНДЕНСАТ',
    unit: 'Т',
    basePrice: 310,
    minMult: 0.76,
    maxMult: 1.48,
    desc: 'Высокоэнергетическая дейтериевая фракция из океана Темпеста.',
  },
  {
    id: 'aether_cell',
    name: 'ЯЧЕЙКИ ЭФИРА',
    unit: 'Т',
    basePrice: 420,
    minMult: 0.80,
    maxMult: 1.50,
    desc: 'Резонансные кристаллы для модернизации боевых систем истребителя.',
  },
];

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

export function getCargoCount(freeProgress) {
  const cargo = freeProgress?.cargo || {};
  let total = 0;
  for (const g of TRADE_GOODS) {
    total += Math.max(0, Math.floor(Number(cargo[g.id]) || 0));
  }
  return total;
}

export function getDynamicPortPrices(timeSec = 0, sysId = 'aetheris') {
  const phaseShift = sysId === 'kryon' ? 1.7 : sysId === 'ceto' ? 0.6 : 0.0;
  const bucket = Math.floor(timeSec / 30);
  const prices = {};
  TRADE_GOODS.forEach((g, idx) => {
    const wave = 0.5 + 0.5 * Math.sin(bucket * 0.85 + idx * 1.43 + phaseShift);
    const mult = g.minMult + (g.maxMult - g.minMult) * wave;
    const buyPrice = Math.max(20, Math.round((g.basePrice * mult) / 5) * 5);
    const sellPrice = Math.max(15, Math.round((buyPrice * 0.92) / 5) * 5);
    prices[g.id] = { buyPrice, sellPrice, trend: wave > 0.55 ? 'up' : wave < 0.45 ? 'down' : 'flat' };
  });
  return prices;
}

export function buyTradeGood(freeProgress, goodId, timeSec = 0, sysId = 'aetheris', qty = 1) {
  if (!freeProgress) return { ok: false, reason: 'Торговля доступна в свободном режиме' };
  const good = TRADE_GOODS.find((g) => g.id === goodId);
  if (!good) return { ok: false, reason: 'Неизвестный товар' };
  const amount = Math.max(1, Math.floor(qty));
  const used = getCargoCount(freeProgress);
  if (used + amount > MAX_CARGO_UNITS) {
    return { ok: false, reason: `Трюм заполнен (${used}/${MAX_CARGO_UNITS} Т)` };
  }
  const { buyPrice } = getDynamicPortPrices(timeSec, sysId)[goodId];
  const totalCost = buyPrice * amount;
  if ((freeProgress.credits || 0) < totalCost) {
    return { ok: false, reason: `Недостаточно кредитов (нужно ${totalCost} КР)` };
  }
  freeProgress.credits -= totalCost;
  freeProgress.cargo = freeProgress.cargo || {};
  freeProgress.cargo[goodId] = (freeProgress.cargo[goodId] || 0) + amount;
  saveFreeProgress(freeProgress);
  return { ok: true, price: totalCost, good };
}

export function sellTradeGood(freeProgress, goodId, timeSec = 0, sysId = 'aetheris', qty = 1) {
  if (!freeProgress) return { ok: false, reason: 'Торговля доступна в свободном режиме' };
  const good = TRADE_GOODS.find((g) => g.id === goodId);
  if (!good) return { ok: false, reason: 'Неизвестный товар' };
  const held = Math.max(0, Math.floor(Number(freeProgress.cargo?.[goodId]) || 0));
  if (held <= 0) return { ok: false, reason: 'Нет товара в трюме' };
  const amount = clamp(Math.floor(qty), 1, held);
  const { sellPrice } = getDynamicPortPrices(timeSec, sysId)[goodId];
  const revenue = sellPrice * amount;
  freeProgress.cargo[goodId] = held - amount;
  if (freeProgress.cargo[goodId] <= 0) delete freeProgress.cargo[goodId];
  freeProgress.credits = (freeProgress.credits || 0) + revenue;
  saveFreeProgress(freeProgress);
  return { ok: true, revenue, good };
}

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
