// ============================================================================
// AETHERION — EVERSPACE 2-Style Free Mode Wave Counter & Multi-Zone Bosses
// ============================================================================

import { BOSS_ARCHETYPES, WAVE_CONFIG } from './data.js';
import { add, clamp, len, lookBasis, mul, rotateMat3, sub, TAU, unit, Y_AXIS, yawPitchRoll } from './math.js';

export { BOSS_ARCHETYPES };

export const ENEMY_CLASSES = {
  raider: {
    id: 'raider',
    role: 'raider',
    name: 'РЕЙДЕР',
    hp: 96,
    shield: 48,
    shieldRegen: 9,
    speed: 124,
    scale: 1.35,
    fireRate: 0.96,
    damage: 13,
    projSpeed: 540,
    evasive: 0.58,
    missiles: false,
  },
  interceptor: {
    id: 'interceptor',
    role: 'interceptor',
    name: 'ПЕРЕХВАТЧИК',
    hp: 78,
    shield: 40,
    shieldRegen: 11,
    speed: 168,
    scale: 1.25,
    fireRate: 0.72,
    damage: 11,
    projSpeed: 610,
    evasive: 0.94,
    missiles: false,
  },
  gunship: {
    id: 'gunship',
    role: 'gunship',
    name: 'КАНОНЕРКА',
    hp: 175,
    shield: 115,
    shieldRegen: 14,
    speed: 92,
    scale: 1.65,
    fireRate: 1.28,
    damage: 18,
    projSpeed: 500,
    evasive: 0.25,
    missiles: true,
  },
};

export class FreeEncounterManager {
  constructor(app) {
    this.app = app;
    this.wavesPerBoss = WAVE_CONFIG.wavesPerBoss;
    this.wavesCleared = 0;
    this.waveActive = false;
    this.wavePaused = false;
    this.interWaveTimer = 0;
    this.bossWarningTimer = 0;
    this.pendingArchetypeId = null;
    this.combatZonePos = null;
    this.bossCycle = 0;
  }

  resetForSystem(sys) {
    this.wavesCleared = 0;
    this.waveActive = false;
    this.wavePaused = false;
    this.interWaveTimer = 0;
    this.bossWarningTimer = 0;
    this.pendingArchetypeId = null;

    if (!sys || !sys.station || sys.isBlackHoleSector) {
      this.combatZonePos = null;
      return;
    }

    // Pick initial Combat Patrol Zone: nearest asteroid belt if reasonably close,
    // otherwise ~27 км ahead-port of the 15x sector station (and spawn Wave 1 around player lane).
    const st = sys.station.pos;
    let patrolPos = [st[0] - 27000, st[1] + 2400, st[2] + 24000];
    let bestBeltD = Infinity;
    for (const belt of sys.belts || []) {
      const d = len(sub(belt.pos, sys.spawnPos));
      if (d < bestBeltD) {
        bestBeltD = d;
        if (d < 45000) patrolPos = [...belt.pos];
      }
    }
    this.combatZonePos = patrolPos;

    // Spawn Wave 1 immediately in Free Mode so combat patrol is active on arrival
    if (this.app.gameMode === 'free' && this.app.mode === 'space') {
      const anchor = add(sys.spawnPos, [2400, 300, 2000]);
      this.combatZonePos = anchor;
      this.spawnWave(1, anchor);
    }
  }

  pickBossArchetype(sysId, _bossesDefeated = 0) {
    const cycle = this.bossCycle;
    const rotations = {
      aetheris: ['leviathan', 'bastion', 'omega'],
      kryon: ['omega', 'bastion', 'leviathan'],
      ceto: ['bastion', 'omega', 'leviathan'],
    };
    const order = rotations[sysId] || rotations.ceto;
    return order[((cycle % order.length) + order.length) % order.length];
  }

  onEnterSurface() {
    if (this.app.gameMode !== 'free') return;
    if (this.waveActive) {
      this.wavePaused = true;
      this.waveActive = false;
    }
  }

  onExitSurface(app = this.app) {
    if (!app || app.gameMode !== 'free') return;
    if (app.boss && app.boss.alive) {
      const fwd = app.ship.flightBasis[2];
      const spawnPos = add(app.ship.pos, mul(fwd, 1100));
      app.boss.pos = [...spawnPos];
      app.boss.home = [...spawnPos];
      app.boss.vel = [0, 0, 0];
      const toPlayer = sub(app.ship.pos, spawnPos);
      app.boss.basis = len(toPlayer) > 1 ? lookBasis(unit(toPlayer), Y_AXIS) : app.boss.basis;
      this.syncZonePositions(app.boss);
      this.combatZonePos = [...spawnPos];
      this.waveActive = false;
      this.wavePaused = false;
      return;
    }

    if (app.boss && !app.boss.alive) {
      app.boss = null;
    }

    this.waveActive = false;
    const wasPaused = this.wavePaused;
    this.wavePaused = false;

    if (this.wavesCleared < this.wavesPerBoss && this.bossWarningTimer <= 0) {
      if (wasPaused || this.interWaveTimer <= 0) {
        this.interWaveTimer = WAVE_CONFIG.interWaveDelay;
      }
      this.combatZonePos = [...app.ship.pos];
    }
  }

  assignUnitAiFields(dr, roleOverride = null, squadSlot = 0, _totalInSquad = 1) {
    if (!dr) return dr;
    const role = roleOverride || dr.role || dr.kind || dr.enemyClass || 'raider';
    dr.role = role;
    dr.squadSlot = squadSlot;
    dr.flankSign = squadSlot % 2 === 0 ? 1 : -1;
    dr.aiPhase = role === 'gunship'
      ? 'approach'
      : (squadSlot % 2 === 0 ? 'approach' : 'flank_orbit');
    dr.aiPhaseTimer = role === 'gunship'
      ? 2.4 + squadSlot * 0.35
      : (1.5 + squadSlot * 0.38);
    dr.telegraphTimer = 0;
    dr.evadeTimer = dr.evadeTimer || 0;
    dr.evadeCd = dr.evadeCd || 0;
    if (role === 'gunship' && dr.hasMissiles === undefined) dr.hasMissiles = true;
    return dr;
  }

  _waveMix(waveNum) {
    const total = WAVE_CONFIG.baseEnemies + Math.min(2, Math.max(0, waveNum - 1));
    const cycleVariant = ((this.bossCycle || 0) + Math.max(0, waveNum - 1)) % 2;
    let pattern;
    if (waveNum <= 1) {
      pattern = cycleVariant === 0
        ? ['raider', 'interceptor', 'gunship']
        : ['interceptor', 'raider', 'gunship'];
    } else if (waveNum === 2) {
      pattern = cycleVariant === 0
        ? ['interceptor', 'interceptor', 'raider', 'gunship']
        : ['raider', 'raider', 'gunship', 'interceptor'];
    } else {
      pattern = cycleVariant === 0
        ? ['gunship', 'interceptor', 'raider', 'gunship', 'interceptor']
        : ['interceptor', 'interceptor', 'raider', 'raider', 'gunship'];
    }
    const mix = [];
    for (let i = 0; i < total; i++) {
      mix.push(pattern[i % pattern.length]);
    }
    return mix;
  }

  spawnWave(waveNum, centerPos = null) {
    const app = this.app;
    if (app.gameMode !== 'free' || app.mode !== 'space') return;
    if (app.boss && app.boss.alive) return;

    const anchor = centerPos ? [...centerPos] : [...app.ship.pos];
    this.combatZonePos = anchor;
    const classes = this._waveMix(waveNum);
    const [rMin, rMax] = WAVE_CONFIG.spawnRadius;

    for (let i = 0; i < classes.length; i++) {
      const clsId = classes[i];
      const ang = (i / classes.length) * TAU + Math.random() * 0.45;
      const dist = rMin + Math.random() * (rMax - rMin);
      const yOff = (i % 2 === 0 ? 1 : -1) * (50 + Math.random() * 90);
      const pos = [
        anchor[0] + Math.cos(ang) * dist,
        anchor[1] + yOff,
        anchor[2] + Math.sin(ang) * dist,
      ];
      const dr = app._spawnDrone(pos, anchor, false, clsId);
      if (dr) {
        dr.isWaveEnemy = true;
        this.assignUnitAiFields(dr, clsId, i, classes.length);
      }
    }

    this.waveActive = true;
    this.interWaveTimer = 0;
  }

  linkCruiseEncounter(enc, drones) {
    if (!enc || !Array.isArray(drones) || !drones.length) return;
    if (this.app.gameMode !== 'free') return;
    for (let i = 0; i < drones.length; i++) {
      const dr = drones[i];
      if (!dr) continue;
      dr.isWaveEnemy = true;
      this.assignUnitAiFields(dr, dr.role || dr.kind || dr.enemyClass, i, drones.length);
    }
    this.combatZonePos = [...enc.pos];
    if (!this.app.boss?.alive && this.bossWarningTimer <= 0) {
      this.waveActive = true;
      this.interWaveTimer = 0;
    }
  }

  createBossInstance(archetypeId, spawnPos) {
    const def = BOSS_ARCHETYPES[archetypeId] || BOSS_ARCHETYPES.bastion;
    const toPlayer = sub(this.app.ship.pos, spawnPos);
    const basis = len(toPlayer) > 1 ? lookBasis(unit(toPlayer), Y_AXIS) : yawPitchRoll(Math.PI, 0, 0);

    const boss = {
      alive: true,
      isFreeBoss: true,
      archetypeId: def.id,
      name: def.name,
      scale: def.scale,
      hullRadius: def.hullRadius,
      hp: def.maxHp,
      maxHp: def.maxHp,
      shield: def.maxShield,
      maxShield: def.maxShield,
      shieldRegen: def.shieldRegen,
      baseSpeed: def.speed,
      speed: def.speed,
      baseFireRate: def.fireRate,
      fireRate: def.fireRate,
      pos: [...spawnPos],
      home: [...spawnPos],
      vel: [0, 0, 0],
      basis,
      phase: 0,
      fireCd: 1.5,
      droneSpawnCd: 6.0,
      jammerCd: 7.5,
      zones: def.zones.map((z) => ({
        ...z,
        hp: z.maxHp,
        alive: true,
        localOffset: [...z.localOffset],
        worldPos: add(spawnPos, mul(rotateMat3(basis, z.localOffset), def.scale)),
      })),
    };
    return boss;
  }

  getZoneWorldPos(boss, zone) {
    if (!boss || !zone) return [0, 0, 0];
    return add(boss.pos, mul(rotateMat3(boss.basis, zone.localOffset), boss.scale || 1));
  }

  syncZonePositions(boss) {
    if (!boss || !Array.isArray(boss.zones)) return;
    for (const z of boss.zones) {
      z.worldPos = this.getZoneWorldPos(boss, z);
    }
  }

  hasAliveZoneRole(boss, role) {
    return Boolean(boss?.zones?.some((z) => z.alive && z.role === role));
  }

  getHullDamageMultiplier(boss) {
    if (!boss?.zones) return 1.0;
    if (boss.archetypeId === 'bastion' && this.hasAliveZoneRole(boss, 'shield_gen')) return 0.5;
    if (boss.archetypeId === 'leviathan' && this.hasAliveZoneRole(boss, 'citadel')) return 0.45;
    return 1.0;
  }

  onZoneDestroyed(boss, zone) {
    if (!boss || !zone || !zone.alive) return;
    zone.alive = false;
    zone.hp = 0;

    if (zone.role === 'shield_gen') {
      boss.shield = 0;
      boss.shieldRegen = 0;
      boss.hp = Math.max(0, boss.hp - 180);
    } else if (zone.role === 'gunwing') {
      const aliveGunwings = boss.zones.filter((z) => z.alive && z.role === 'gunwing').length;
      const mult = aliveGunwings === 1 ? 1 / 0.6 : 1 / 0.36;
      boss.fireRate = boss.baseFireRate * mult;
    } else if (zone.role === 'engines') {
      boss.speed = boss.baseSpeed * 0.5;
    } else if (zone.role === 'reactor') {
      boss.hp = Math.max(0, boss.hp - 160);
    }

    this.app.addCredits(200);
    this.app.ui.showToast(`ЗОНА УНИЧТОЖЕНА: ${zone.name} · +200 КР`, 3.2);
    this.app.ui.pushRadio(
      'ariadne',
      'АРИАДНА · ТАКТИКА',
      `Подсистема «${zone.name}» выведена из строя! Продолжайте огонь по уязвимым узлам или корпусу.`,
      4.8,
    );
  }

  onBossDefeated(boss) {
    const app = this.app;
    const stats = app.getActiveShipStats();
    app.freeProgress.bossesDefeated = (app.freeProgress.bossesDefeated || 0) + 1;
    app.addCredits(800);

    app.ship.shield = stats.maxShield;
    app.ship.armor = stats.maxArmor;
    app.ship.hull = stats.maxHull;
    app.missilesReady = stats.maxMissiles;

    this.wavesCleared = 0;
    this.waveActive = false;
    this.bossWarningTimer = 0;
    this.interWaveTimer = 4.5;
    this.bossCycle += 1;

    app.audio.playPickup();
    app.ui.showToast(`${boss.name} УНИЧТОЖЕН! +800 КР · КОРПУС И РАКЕТЫ ВОССТАНОВЛЕНЫ`, 4.4);
    app.ui.pushRadio(
      'keller',
      'ЭФИР · ПОБЕДА',
      'Сверхтяжёлый корабль уничтожен! Ремонтный импульс и боекомплект загружены. Сектор готов к новому патрулю.',
      5.6,
    );
  }

  _spawnBossNow() {
    const app = this.app;
    const sh = app.ship;
    const archId = this.pendingArchetypeId || this.pickBossArchetype(app.sys.id, app.freeProgress?.bossesDefeated || 0);
    this.pendingArchetypeId = null;

    const fwd = sh.flightBasis[2];
    const spawnPos = add(sh.pos, mul(fwd, 1100));
    const boss = this.createBossInstance(archId, spawnPos);
    app.boss = boss;
    this.combatZonePos = [...spawnPos];

    app.flash = Math.max(app.flash, 0.45);
    app.swarmGlitch = Math.max(app.swarmGlitch, 0.55);
    app.audio.playSwarmStatic();
    app.ui.showToast(`ВНИМАНИЕ: ${boss.name}`, 3.8);
    app.ui.pushRadio(
      'ariadne',
      'ТРЕВОГА · КАПИТАЛЬНЫЙ КОРАБЛЬ',
      `Зафиксирован ${boss.name}! Разрушайте отдельные подсистемы для снятия щитов и ослабления вооружения.`,
      6.2,
    );
  }

  step(dt) {
    const app = this.app;
    if (app.gameMode !== 'free' || app.mode !== 'space' || app.warping || !app.shipAlive) return;

    if (app.boss && app.boss.alive) {
      this.syncZonePositions(app.boss);
      return;
    }

    if (this.bossWarningTimer > 0) {
      this.bossWarningTimer -= dt;
      if (this.bossWarningTimer <= 0) {
        this.bossWarningTimer = 0;
        this._spawnBossNow();
      }
      return;
    }

    if (this.interWaveTimer > 0) {
      this.interWaveTimer -= dt;
      if (this.interWaveTimer <= 0) {
        this.interWaveTimer = 0;
        this.spawnWave(this.wavesCleared + 1, app.ship.pos);
      }
      return;
    }

    if (this.waveActive) {
      const aliveWave = app.drones.filter((dr) => dr.alive && dr.isWaveEnemy).length;
      if (aliveWave === 0) {
        this.waveActive = false;
        this.wavesCleared = Math.min(this.wavesPerBoss, this.wavesCleared + 1);
        app.addCredits(150);
        app.audio.playPickup();
        app.ui.showToast(`ВОЛНА ${this.wavesCleared}/${this.wavesPerBoss} ЗАЧИЩЕНА · +150 КР`, 2.8);

        if (this.wavesCleared >= this.wavesPerBoss) {
          this.pendingArchetypeId = this.pickBossArchetype(app.sys.id, app.freeProgress?.bossesDefeated || 0);
          this.bossWarningTimer = 2.5;
          app.audio.playLockReady();
          app.ui.showToast('ОБНАРУЖЕН СВЕРХТЯЖЁЛЫЙ КОРАБЛЬ', 2.8);
        } else {
          this.interWaveTimer = WAVE_CONFIG.interWaveDelay;
        }
      }
    }
  }
}
