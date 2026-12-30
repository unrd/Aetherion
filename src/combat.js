// ============================================================================
// AETHERION — Combat Simulation, Micro-Gimbal Aim, Swept Hitbox, Lock & AI
// Pure vanilla ES module (zero dependencies, NaN-guarded 6DoF math).
// ============================================================================

import {
  add, clamp, cross, damp, dot, ease, len, lookBasis, mul, rollBasis, sub, TAU, unit, Y_AXIS,
} from './math.js';

export const GIMBAL_MAX_RAD = 0.052; // ~3.0 deg micro-gimbal cone clamp
export const LOCK_CONE_COS = 0.961;  // cos(16 deg) missile lock cone
export const LOCK_FILL_TIME = 0.60;  // seconds to full lock inside cone
export const LOCK_DECAY_RATE = 1.8;  // progress/sec decay outside cone
export const HITSTOP_MAX = 0.028;    // max hitstop seconds on player kill/crit

export const COMBAT_PT = {
  SPARK: 3,
  RING: 4,
};

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length >= 3
    && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function safeVec3(v, fallback = [0, 0, 0]) {
  return isFiniteVec3(v) ? [v[0], v[1], v[2]] : [...fallback];
}

function safeUnit(v, fallback = [0, 0, 1]) {
  if (!isFiniteVec3(v)) return [...fallback];
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(l) || l < 1e-6) return [...fallback];
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function createCombatState() {
  return {
    lockTargetId: null,
    lockProgress: 0,
    lockReady: false,
    lastLockTickStep: 0,
    hitstop: 0,
    recoilKick: 0,
    hitmarker: { until: 0, kind: 'hull' },
    incomingAngle: null,
    incomingUntil: 0,
    toast: { text: '', until: 0 },
  };
}

export function resetCombatState(cs) {
  if (!cs) return createCombatState();
  cs.lockTargetId = null;
  cs.lockProgress = 0;
  cs.lockReady = false;
  cs.lastLockTickStep = 0;
  cs.hitstop = 0;
  cs.recoilKick = 0;
  if (!cs.hitmarker) cs.hitmarker = { until: 0, kind: 'hull' };
  else {
    cs.hitmarker.until = 0;
    cs.hitmarker.kind = 'hull';
  }
  cs.incomingAngle = null;
  cs.incomingUntil = 0;
  if (!cs.toast) cs.toast = { text: '', until: 0 };
  else {
    cs.toast.text = '';
    cs.toast.until = 0;
  }
  if (Array.isArray(cs.fxBursts)) cs.fxBursts.length = 0;
  return cs;
}

/**
 * Clamp direction `desired` within `maxRad` radians of unit vector `baseFwd`.
 */
export function clampDirectionCone(baseFwd, desired, maxRad = GIMBAL_MAX_RAD) {
  const fwd = safeUnit(baseFwd, [0, 0, 1]);
  const dir = safeUnit(desired, fwd);
  const c = clamp(dot(fwd, dir), -1, 1);
  const ang = Math.acos(c);
  if (ang <= maxRad || ang < 1e-6) return dir;
  const perp = sub(dir, mul(fwd, c));
  const pLen = len(perp);
  if (!Number.isFinite(pLen) || pLen < 1e-6) return fwd;
  const uPerp = mul(perp, 1 / pLen);
  return safeUnit(add(mul(fwd, Math.cos(maxRad)), mul(uPerp, Math.sin(maxRad))), fwd);
}

/**
 * Micro-gimbal aim assist clamped to GIMBAL_MAX_RAD (~3 deg).
 * Combines virtual cursor ray (mouseAim) + linear target lead prediction
 * when a hostile target is within the assist cone.
 */
export function computeAimVector(shipBasis, shipPos, mouseAim = [0, 0], targetPos = null, targetVel = null, projSpeed = 780) {
  const right = safeUnit(shipBasis?.[0], [1, 0, 0]);
  const up = safeUnit(shipBasis?.[1], [0, 1, 0]);
  const fwd = safeUnit(shipBasis?.[2], [0, 0, 1]);
  const origin = safeVec3(shipPos, [0, 0, 0]);

  const mx = clamp(Number.isFinite(mouseAim?.[0]) ? mouseAim[0] : 0, -1, 1);
  const my = clamp(Number.isFinite(mouseAim?.[1]) ? mouseAim[1] : 0, -1, 1);

  // Subtle virtual cursor pull (~2.0 deg max at screen edge)
  const cursorDeflect = 0.036;
  const cursorDir = safeUnit(
    add(fwd, add(mul(right, mx * cursorDeflect), mul(up, my * cursorDeflect))),
    fwd,
  );

  let desired = cursorDir;

  if (isFiniteVec3(targetPos)) {
    const rel = sub(targetPos, origin);
    const d = len(rel);
    if (Number.isFinite(d) && d > 12 && d < 4200) {
      const spd = Math.max(120, Number.isFinite(projSpeed) ? projSpeed : 780);
      const tFlight = clamp(d / spd, 0, 2.2);
      const vel = safeVec3(targetVel, [0, 0, 0]);
      const leadPos = add(targetPos, mul(vel, tFlight));
      const leadDir = safeUnit(sub(leadPos, origin), cursorDir);
      const align = dot(leadDir, cursorDir);

      // Assist cone: ~18 deg outer taper, strong lock inside ~8 deg
      if (align >= 0.95) {
        const w = clamp((align - 0.95) / 0.042, 0.25, 1.0);
        desired = safeUnit(add(mul(cursorDir, 1 - w), mul(leadDir, w)), cursorDir);
      }
    }
  }

  return clampDirectionCone(fwd, desired, GIMBAL_MAX_RAD);
}

/**
 * Closest point on segment AB to point P (for swept projectile collision).
 */
export function closestPointOnSegment(a, b, p) {
  const ax = a[0], ay = a[1], az = a[2];
  const abx = b[0] - ax;
  const aby = b[1] - ay;
  const abz = b[2] - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  if (!Number.isFinite(abLenSq) || abLenSq <= 1e-9) {
    return [ax, ay, az];
  }
  const apx = p[0] - ax;
  const apy = p[1] - ay;
  const apz = p[2] - az;
  const t = clamp((apx * abx + apy * aby + apz * abz) / abLenSq, 0, 1);
  return [ax + abx * t, ay + aby * t, az + abz * t];
}

export function segmentSphereHit(a, b, center, radius) {
  const pt = closestPointOnSegment(a, b, center);
  const dx = pt[0] - center[0];
  const dy = pt[1] - center[1];
  const dz = pt[2] - center[2];
  const d = Math.hypot(dx, dy, dz);
  return {
    hit: Number.isFinite(d) && d <= radius,
    point: pt,
    dist: d,
  };
}

/**
 * Missile lock controller:
 * - Accumulates lockProgress (+dt / 0.60s) when a valid target is inside 16 deg cone (cos >= 0.961).
 * - Decays (-1.8 * dt) when no target is in the cone.
 * - Fires onTick(progress) at discrete progress steps and onReady() once on transition to lockReady = true.
 */
export function stepMissileLock(cs, dt, shipPos, shipFwd, enemies = [], bossInfo = null, onTick = null, onReady = null) {
  if (!cs) return null;
  const stepDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  const origin = safeVec3(shipPos, [0, 0, 0]);
  const fwd = safeUnit(shipFwd, [0, 0, 1]);

  let best = null;
  let bestScore = Infinity;

  const consider = (obj, kind, id, posOverride = null, bias = 1.0) => {
    if (!obj || !obj.alive) return;
    const tPos = posOverride || obj.pos;
    if (!isFiniteVec3(tPos)) return;
    const rel = sub(tPos, origin);
    const d = len(rel);
    if (!Number.isFinite(d) || d < 20 || d > 2600) return;
    const dir = safeUnit(rel, fwd);
    const align = dot(dir, fwd);
    if (align < LOCK_CONE_COS) return;
    const sticky = cs.lockTargetId === id ? 0.62 : 1.0;
    const score = d * (1.16 - align) * bias * sticky;
    if (score < bestScore) {
      bestScore = score;
      best = { obj, kind, id, pos: tPos, dist: d, align };
    }
  };

  const boss = bossInfo?.boss !== undefined ? bossInfo.boss : bossInfo;
  const getZoneWorldPos = bossInfo?.getZoneWorldPos;
  if (boss && boss.alive) {
    if (Array.isArray(boss.zones)) {
      for (let i = 0; i < boss.zones.length; i++) {
        const z = boss.zones[i];
        if (!z?.alive) continue;
        const zPos = z.worldPos || (typeof getZoneWorldPos === 'function' ? getZoneWorldPos(boss, z) : null);
        const zid = z.id || `boss_zone_${z.role || i}_${i}`;
        consider(z, 'boss_zone', zid, zPos, 0.56);
      }
    }
    const bid = boss.id || `boss_${boss.archetypeId || 'core'}`;
    consider(boss, 'boss', bid, boss.pos, 0.78);
  }

  if (Array.isArray(enemies)) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || !e.alive) continue;
      const eid = e.id || e._lockId || (e._lockId = `enemy_${i}_${Math.round((e.phase || 0) * 1000)}`);
      consider(e, e.isTransport ? 'transport' : 'drone', eid, e.pos, 0.85);
    }
  }

  if (best) {
    if (cs.lockTargetId !== best.id) {
      cs.lockTargetId = best.id;
      cs.lockProgress = 0;
      cs.lockReady = false;
      cs.lastLockTickStep = 0;
    }

    const wasReady = !!cs.lockReady;
    cs.lockProgress = clamp(cs.lockProgress + stepDt / LOCK_FILL_TIME, 0, 1);

    const tickStep = Math.floor(cs.lockProgress * 4);
    if (tickStep > cs.lastLockTickStep && cs.lockProgress < 1) {
      cs.lastLockTickStep = tickStep;
      if (typeof onTick === 'function') onTick(cs.lockProgress);
    }

    if (cs.lockProgress >= 1) {
      cs.lockReady = true;
      cs.lastLockTickStep = 4;
      if (!wasReady && typeof onReady === 'function') onReady();
    } else {
      cs.lockReady = false;
    }
  } else {
    cs.lockProgress = Math.max(0, cs.lockProgress - LOCK_DECAY_RATE * stepDt);
    cs.lockReady = false;
    cs.lastLockTickStep = Math.floor(cs.lockProgress * 4);
    if (cs.lockProgress <= 0.0001) {
      cs.lockProgress = 0;
      cs.lockTargetId = null;
    }
  }

  return {
    targetId: cs.lockTargetId,
    targetObj: best ? best.obj : null,
    targetKind: best ? best.kind : null,
    lockProgress: cs.lockProgress,
    lockReady: cs.lockReady,
  };
}

/**
 * Compute screen-relative incoming attack angle (radians: 0 = front, +PI/2 = right, PI = behind).
 */
export function computeIncomingAngle(shipBasis, shipPos, attackerPos) {
  if (!shipBasis || !isFiniteVec3(shipPos) || !isFiniteVec3(attackerPos)) return 0;
  const rel = safeUnit(sub(attackerPos, shipPos), shipBasis[2] || [0, 0, 1]);
  const right = safeUnit(shipBasis[0], [1, 0, 0]);
  const fwd = safeUnit(shipBasis[2], [0, 0, 1]);
  const x = dot(rel, right);
  const y = dot(rel, fwd);
  return Math.atan2(x, y);
}

/**
 * Multi-phase role-based enemy drone AI (`interceptor`, `raider`, `gunship`)
 * with obstacle avoidance (individual asteroids, stations, extra hulls — never belt.radius).
 */
export function stepDroneAi(dr, ctx = {}) {
  if (!dr || !dr.alive) return;

  const dt = clamp(Number.isFinite(ctx.dt) ? ctx.dt : 0.016, 0.0001, 0.1);
  const time = Number.isFinite(ctx.time) ? ctx.time : 0;
  const shipPos = safeVec3(ctx.shipPos, [0, 0, 0]);
  const shipVel = safeVec3(ctx.shipVel, [0, 0, 0]);
  const shipFwd = safeUnit(ctx.shipFwd, [0, 0, 1]);
  const shipAlive = ctx.shipAlive !== false;
  const mode = ctx.mode === 'surface' ? 'surface' : 'space';

  dr.pos = safeVec3(dr.pos, [0, 0, 0]);
  dr.vel = safeVec3(dr.vel, [0, 0, 0]);
  dr.home = safeVec3(dr.home, dr.pos);
  if (!Number.isFinite(dr.phase)) dr.phase = 0;

  // Lazy-initialize multi-phase AI fields if not set on legacy/story spawns
  const role = dr.role || dr.kind || dr.enemyClass || 'raider';
  dr.role = role;
  if (!Number.isFinite(dr.squadSlot)) dr.squadSlot = 0;
  if (!dr.flankSign) dr.flankSign = dr.squadSlot % 2 === 0 ? 1 : -1;
  if (!dr.aiPhase) dr.aiPhase = 'approach';
  if (!Number.isFinite(dr.aiPhaseTimer)) dr.aiPhaseTimer = 1.4 + (dr.squadSlot % 4) * 0.35;
  if (!Number.isFinite(dr.telegraphTimer)) dr.telegraphTimer = 0;

  // Shield regeneration after 4.2s without taking hits
  if ((dr.shieldDelay || 0) > 0) dr.shieldDelay = Math.max(0, dr.shieldDelay - dt);
  else if ((dr.maxShield || 0) > 0 && (dr.shield || 0) < dr.maxShield) {
    dr.shield = Math.min(dr.maxShield, (dr.shield || 0) + (dr.shieldRegen || 9) * dt);
  }

  dr.evadeCd = Math.max(0, (dr.evadeCd || 0) - dt);
  dr.evadeTimer = Math.max(0, (dr.evadeTimer || 0) - dt);
  dr.flankTimer = (dr.flankTimer ?? 2.5) - dt;
  if (dr.flankTimer <= 0) {
    dr.flankTimer = 2.0 + Math.random() * 2.4;
    dr.flankSign = -(dr.flankSign || 1);
  }

  const toShip = sub(shipPos, dr.pos);
  const d = len(toShip);
  const dir = safeUnit(toShip, [0, 0, 1]);
  let rawSide = [-dir[2], 0, dir[0]];
  if (Math.hypot(rawSide[0], rawSide[1], rawSide[2]) < 1e-4) rawSide = [1, 0, 0];
  const side = safeUnit(rawSide, [1, 0, 0]);
  const upOrtho = safeUnit(cross(dir, side), [0, 1, 0]);

  let desiredDir = dir;
  let speedBoost = 1.0;

  if (d < 1950) {
    // Reactive evasive barrel-roll when player crosshair sits directly on this enemy
    const playerAimDot = dot(shipFwd, mul(dir, -1));
    if (
      dr.aiPhase !== 'evade'
      && dr.aiPhase !== 'missile_setup'
      && d < 1100
      && playerAimDot > 0.96
      && dr.evadeCd <= 0
      && (ctx.forceEvade || Math.random() < (dr.evasive || 0.45) * dt * 4.5)
    ) {
      dr.aiPhase = 'evade';
      dr.aiPhaseTimer = role === 'interceptor' ? 0.95 : 0.78;
      dr.evadeTimer = dr.aiPhaseTimer;
      dr.evadeCd = role === 'interceptor' ? 2.4 : 3.4;
      dr.evadeDir = Math.random() > 0.5 ? 1 : -1;
      dr.telegraphTimer = 0;
    }

    dr.aiPhaseTimer -= dt;

    if (dr.aiPhase === 'evade') {
      const eDir = dr.evadeDir || 1;
      const swirl = Math.sin(time * 8.5 + dr.phase) * 0.42;
      desiredDir = safeUnit(
        add(add(mul(side, eDir * 1.35), mul(upOrtho, 0.55 * eDir + swirl)), mul(dir, 0.22)),
        side,
      );
      speedBoost = role === 'interceptor' ? 1.52 : 1.38;
      if (dr.aiPhaseTimer <= 0 || dr.evadeTimer <= 0) {
        dr.evadeTimer = 0;
        dr.aiPhase = role === 'interceptor' ? 'attack_run' : 'flank_orbit';
        dr.aiPhaseTimer = role === 'interceptor' ? 2.1 : 2.8;
      }
    } else if (role === 'interceptor') {
      if (dr.aiPhase === 'approach') {
        desiredDir = safeUnit(add(mul(dir, 0.94), mul(side, dr.flankSign * 0.28)), dir);
        speedBoost = 1.24;
        if (d < 780 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = 'attack_run';
          dr.aiPhaseTimer = 2.0 + Math.random() * 0.6;
        }
      } else if (dr.aiPhase === 'attack_run') {
        const weave = Math.sin(time * 2.4 + dr.phase) * 0.26;
        desiredDir = safeUnit(
          add(add(mul(dir, 0.88), mul(side, dr.flankSign * 0.36)), mul(upOrtho, weave)),
          dir,
        );
        speedBoost = 1.22;
        if (d < 190 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = 'break_off';
          dr.aiPhaseTimer = 1.45 + Math.random() * 0.5;
          dr.flankSign = -(dr.flankSign || 1);
        }
      } else if (dr.aiPhase === 'break_off') {
        desiredDir = safeUnit(
          add(add(mul(dir, -0.58), mul(side, dr.flankSign * 0.92)), mul(upOrtho, 0.34 * Math.cos(dr.phase + time))),
          side,
        );
        speedBoost = 1.34;
        if (d > 540 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = d > 900 ? 'approach' : 'attack_run';
          dr.aiPhaseTimer = 2.0 + Math.random() * 0.6;
        }
      } else {
        dr.aiPhase = 'attack_run';
        dr.aiPhaseTimer = 2.0;
      }
    } else if (role === 'gunship') {
      if (dr.hasMissiles && dr.aiPhase !== 'missile_setup') {
        dr.missileCd = (dr.missileCd ?? 5.5) - dt;
      }

      if (dr.aiPhase === 'missile_setup') {
        // Hold steady firing solution while telegraphing heavy missile launch
        desiredDir = safeUnit(add(mul(dir, 0.78), mul(side, dr.flankSign * 0.32)), dir);
        speedBoost = 0.62;
        dr.telegraphTimer = Math.max(0, dr.telegraphTimer - dt);
        if (dr.telegraphTimer <= 0) {
          if (shipAlive && d > 280 && d < 1500 && typeof ctx.onFireMissile === 'function') {
            ctx.onFireMissile({
              pos: add(dr.pos, mul(dir, 8)),
              vel: mul(dir, 145),
              basis: dr.basis,
              speed: 145,
              damage: 28,
              life: 5.2,
              drone: dr,
            });
          }
          dr.missileCd = 7.5 + Math.random() * 3.5;
          dr.telegraphTimer = 0;
          dr.aiPhase = d < 420 ? 'break_off' : 'flank_orbit';
          dr.aiPhaseTimer = d < 420 ? 1.5 : 3.0;
        }
      } else if (dr.aiPhase === 'approach') {
        desiredDir = safeUnit(add(mul(dir, 0.90), mul(side, dr.flankSign * 0.25)), dir);
        speedBoost = 1.05;
        if (d < 860 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = 'flank_orbit';
          dr.aiPhaseTimer = 2.8 + Math.random() * 1.0;
        }
      } else if (dr.aiPhase === 'break_off') {
        desiredDir = safeUnit(
          add(add(mul(dir, -0.76), mul(side, dr.flankSign * 0.78)), mul(upOrtho, 0.22)),
          side,
        );
        speedBoost = 1.15;
        if (d > 520 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = 'flank_orbit';
          dr.aiPhaseTimer = 2.8;
        }
      } else {
        // Stand-off heavy artillery arc (450..900m)
        const orbitW = d < 450 ? -0.72 : d > 900 ? 0.88 : 0.14;
        const vertW = Math.sin(time * 0.95 + dr.phase) * 0.28;
        desiredDir = safeUnit(
          add(add(mul(dir, orbitW), mul(side, dr.flankSign * 0.84)), mul(upOrtho, vertW)),
          side,
        );
        speedBoost = 0.94;

        if (d < 340) {
          dr.aiPhase = 'break_off';
          dr.aiPhaseTimer = 1.5;
        } else if (dr.hasMissiles && shipAlive && (dr.missileCd ?? 5.5) <= 0 && d > 350 && d < 1450) {
          dr.aiPhase = 'missile_setup';
          dr.telegraphTimer = 0.75;
          dr.aiPhaseTimer = 0.95;
          if (typeof ctx.onTelegraph === 'function') ctx.onTelegraph(dr);
        } else if (dr.aiPhaseTimer <= 0) {
          dr.flankSign = -(dr.flankSign || 1);
          dr.aiPhaseTimer = 2.8 + Math.random() * 1.2;
        }
      }
    } else {
      // Role: 'raider' — paired flanking orbits + periodic commit attack runs
      if (dr.aiPhase === 'approach') {
        const slotBias = (dr.squadSlot % 3) * 0.14;
        desiredDir = safeUnit(add(mul(dir, 0.88), mul(side, dr.flankSign * (0.38 + slotBias))), dir);
        speedBoost = 1.08;
        if (d < 640 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = 'flank_orbit';
          dr.aiPhaseTimer = 2.4 + Math.random() * 1.2;
        }
      } else if (dr.aiPhase === 'attack_run') {
        const vertW = Math.sin(time * 1.6 + dr.phase) * 0.32;
        desiredDir = safeUnit(
          add(add(mul(dir, 0.72), mul(side, dr.flankSign * 0.62)), mul(upOrtho, vertW)),
          dir,
        );
        speedBoost = 1.15;
        if (d < 230 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = d < 260 ? 'break_off' : 'flank_orbit';
          dr.aiPhaseTimer = d < 260 ? 1.3 : 2.5;
        }
      } else if (dr.aiPhase === 'break_off') {
        desiredDir = safeUnit(add(mul(dir, -0.54), mul(side, dr.flankSign * 0.88)), side);
        speedBoost = 1.18;
        if (d > 440 || dr.aiPhaseTimer <= 0) {
          dr.aiPhase = 'flank_orbit';
          dr.aiPhaseTimer = 2.4;
        }
      } else {
        // 'flank_orbit'
        const orbitW = d < 280 ? -0.68 : d > 640 ? 0.88 : 0.20;
        const vertW = Math.sin(time * 1.35 + dr.phase + dr.squadSlot * 0.8) * 0.42;
        desiredDir = safeUnit(
          add(add(mul(dir, orbitW), mul(side, dr.flankSign * 0.94)), mul(upOrtho, vertW)),
          side,
        );
        speedBoost = 1.0;
        if (dr.aiPhaseTimer <= 0) {
          if (d > 340 && d < 920) {
            dr.aiPhase = 'attack_run';
            dr.aiPhaseTimer = 1.65 + Math.random() * 0.6;
          } else {
            dr.flankSign = -(dr.flankSign || 1);
            dr.aiPhaseTimer = 2.2 + Math.random() * 1.2;
          }
        }
      }
    }

    // Predictive lead blaster fire
    dr.fireCd = (dr.fireCd ?? 0.8) - dt;
    const pSpd = Math.max(120, dr.projSpeed || 540);
    const leadPos = add(shipPos, mul(shipVel, clamp(d / pSpd, 0, 1.45) * 0.78));
    const aimDir = safeUnit(sub(leadPos, dr.pos), dir);
    const fwdDot = dr.basis?.[2] ? dot(aimDir, dr.basis[2]) : 1.0;
    if (
      dr.fireCd <= 0
      && d < 1250
      && fwdDot > 0.48
      && dr.aiPhase !== 'evade'
      && dr.aiPhase !== 'missile_setup'
      && typeof ctx.onFireProjectile === 'function'
    ) {
      dr.fireCd = (dr.fireRate || 0.96) + Math.random() * 0.45;
      const burst = role === 'gunship' ? [-1, 1] : [0];
      for (const s of burst) {
        const muzzle = s === 0
          ? add(dr.pos, mul(aimDir, 5))
          : add(dr.pos, mul(dr.basis?.[0] || side, s * 3.5));
        const mPos = s === 0 ? muzzle : add(muzzle, mul(dr.basis?.[2] || aimDir, 5));
        ctx.onFireProjectile({
          pos: mPos,
          vel: mul(aimDir, pSpd),
          damage: dr.projDamage || 13,
          life: 2.5,
          drone: dr,
        });
      }
    }
  } else {
    dr.aiPhase = 'approach';
    dr.telegraphTimer = 0;
    const slotAng = (dr.squadSlot || 0) * 0.85;
    const patrol = add(dr.home, [
      Math.cos(time * 0.35 + dr.phase + slotAng) * 320,
      Math.sin(time * 0.5 + dr.phase) * 80,
      Math.sin(time * 0.35 + dr.phase + slotAng) * 320,
    ]);
    desiredDir = safeUnit(sub(patrol, dr.pos), dir);
  }

  // Space-mode repulsive obstacle avoidance (individual asteroids, stations, extra hulls)
  if (mode === 'space') {
    let avoidX = 0, avoidY = 0, avoidZ = 0;
    const addRepulsion = (obsPos, safeRadius, weight) => {
      if (!isFiniteVec3(obsPos)) return;
      const dx = dr.pos[0] - obsPos[0];
      const dy = dr.pos[1] - obsPos[1];
      const dz = dr.pos[2] - obsPos[2];
      const distObs = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(distObs) || distObs >= safeRadius) return;
      let px, py, pz;
      if (distObs > 0.5) {
        px = dx / distObs;
        py = dy / distObs;
        pz = dz / distObs;
      } else {
        px = side[0];
        py = side[1];
        pz = side[2];
      }
      const strength = clamp((safeRadius - distObs) / Math.max(1, safeRadius), 0, 1) * weight;
      avoidX += px * strength;
      avoidY += py * strength;
      avoidZ += pz * strength;
    };

    if (Array.isArray(ctx.asteroids)) {
      for (let i = 0; i < ctx.asteroids.length; i++) {
        const a = ctx.asteroids[i];
        if (!a || !a.alive) continue;
        addRepulsion(a.pos, (a.radius || 24) + 45, 2.6);
      }
    }

    if (Array.isArray(ctx.stationBounds)) {
      for (let i = 0; i < ctx.stationBounds.length; i++) {
        const st = ctx.stationBounds[i];
        if (!st) continue;
        const safeR = Math.max(st.radLim || 2250, st.hLim || 4200) + 120;
        addRepulsion(st.pos, safeR, 3.4);
      }
    }

    if (Array.isArray(ctx.obstacles)) {
      for (let i = 0; i < ctx.obstacles.length; i++) {
        const obs = ctx.obstacles[i];
        if (!obs) continue;
        addRepulsion(obs.pos, (obs.radius || 600) + 120, 3.0);
      }
    }

    if (Math.abs(avoidX) + Math.abs(avoidY) + Math.abs(avoidZ) > 1e-4) {
      desiredDir = safeUnit(add(desiredDir, [avoidX, avoidY, avoidZ]), desiredDir);
    }
  }

  const targetVel = mul(desiredDir, (dr.speed || 120) * speedBoost);
  dr.vel = [
    damp(dr.vel[0], targetVel[0], 3.4, dt),
    damp(dr.vel[1], targetVel[1], 3.4, dt),
    damp(dr.vel[2], targetVel[2], 3.4, dt),
  ];
  dr.pos = add(dr.pos, mul(dr.vel, dt));

  if (mode === 'surface' && ctx.planetData && typeof ctx.sampleHeightmap === 'function') {
    const minDrY = ctx.hasSolidGround === false
      ? 45
      : Math.max(0, ctx.sampleHeightmap(ctx.planetData.cpuH16, dr.pos[0], dr.pos[2])) + 55;
    if (dr.pos[1] < minDrY) dr.pos[1] = minDrY;
  }

  const fwdVel = len(dr.vel) > 1 ? safeUnit(dr.vel, desiredDir) : desiredDir;
  const upRef = Math.abs(fwdVel[1]) > 0.96 ? [0, 0, 1] : Y_AXIS;
  const baseDrBasis = lookBasis(fwdVel, upRef);
  const evadeRoll = dr.aiPhase === 'evade' && dr.evadeTimer > 0
    ? ease(1 - clamp(dr.evadeTimer / 0.85, 0, 1)) * TAU * (dr.evadeDir || 1)
    : 0;
  dr.basis = evadeRoll ? rollBasis(baseDrBasis, evadeRoll) : baseDrBasis;
}

/**
 * Typed visual hit FX (ONLY PT.SPARK = 3, PT.RING = 4, and progFx RGB+alpha quads).
 * NEVER emits PT.FIRE (1), PT.SPRAY (7), or PT.ASH (8).
 */
export function spawnTypedHitFx({
  pos,
  normal = null,
  surface = 'hull',
  crit = false,
  kill = false,
  puff = null,
  fxBursts = null,
  pushFxQuad = null,
  camRight = [1, 0, 0],
  camUp = [0, 1, 0],
} = {}) {
  if (!isFiniteVec3(pos)) return;
  const norm = isFiniteVec3(normal) ? safeUnit(normal, [0, 1, 0]) : null;
  const isShield = surface === 'shield';
  const rgb = isShield
    ? [0.34, 0.88, 1.0]
    : crit
      ? [1.0, 0.94, 0.56]
      : kill
        ? [1.0, 0.72, 0.28]
        : [1.0, 0.82, 0.44];

  if (typeof puff === 'function') {
    const ringSize = kill ? 5.0 : crit ? 3.2 : isShield ? 2.6 : 1.9;
    const ringGrow = kill ? 42 : crit ? 24 : isShield ? 20 : 14;
    const ringLife = kill ? 0.36 : crit ? 0.28 : 0.22;
    puff(COMBAT_PT.RING, pos, ringSize, [0, 0, 0], ringGrow, ringLife, 0);

    const nSpark = kill ? 14 : crit ? 11 : isShield ? 9 : 8;
    for (let i = 0; i < nSpark; i++) {
      const a = (i / nSpark) * TAU + Math.random() * 0.4;
      const el = (Math.random() - 0.5) * 2.1;
      const spd = (kill ? 38 : isShield ? 30 : 22) + Math.random() * (kill ? 58 : 44);
      let vx = Math.cos(a) * Math.cos(el) * spd;
      let vy = Math.sin(el) * spd;
      let vz = Math.sin(a) * Math.cos(el) * spd;
      if (norm) {
        const dDot = vx * norm[0] + vy * norm[1] + vz * norm[2];
        if (dDot < 0) {
          vx -= norm[0] * dDot * 1.4;
          vy -= norm[1] * dDot * 1.4;
          vz -= norm[2] * dDot * 1.4;
        }
      }
      puff(
        COMBAT_PT.SPARK,
        pos,
        (crit || kill ? 0.85 : 0.7) + Math.random() * 0.7,
        [vx, vy, vz],
        0,
        0.28 + Math.random() * 0.32,
        0,
      );
    }
  }

  // Emit short-lived additive RGB+alpha quad streaks via fxBursts or direct pushFxQuad
  const nRays = kill ? 6 : crit ? 4 : isShield ? 4 : 3;
  const rayLen = kill ? 14 : crit ? 9.5 : isShield ? 7.5 : 5.5;
  const widthA = kill ? 0.85 : isShield ? 0.58 : 0.48;
  const life = kill ? 0.24 : 0.16;

  for (let i = 0; i < nRays; i++) {
    const a = (i / nRays) * TAU + Math.random() * 0.6;
    const el = (Math.random() - 0.5) * 1.6;
    const dir = [Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)];
    const bPos = add(pos, mul(dir, rayLen * (0.65 + Math.random() * 0.55)));
    if (Array.isArray(fxBursts)) {
      if (fxBursts.length >= 120) fxBursts.shift();
      fxBursts.push({
        a: [...pos],
        b: bPos,
        widthA,
        widthB: widthA * 0.18,
        rgb,
        alpha: isShield ? 0.88 : 0.92,
        age: 0,
        life,
      });
    }
    if (typeof pushFxQuad === 'function') {
      pushFxQuad(pos, bPos, widthA, widthA * 0.18, rgb, isShield ? 0.88 : 0.92, 0.0, camRight, camUp);
    }
  }
}

export function stepCombatFxBursts(fxBursts, dt) {
  if (!Array.isArray(fxBursts) || !fxBursts.length) return;
  const stepDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  for (let i = fxBursts.length - 1; i >= 0; i--) {
    const b = fxBursts[i];
    b.age += stepDt;
    if (b.age >= b.life) fxBursts.splice(i, 1);
  }
}

export function renderCombatFxBursts(fxBursts, camPos, camRight, camUp, pushFxQuad) {
  if (!Array.isArray(fxBursts) || !fxBursts.length || typeof pushFxQuad !== 'function') return;
  for (let i = 0; i < fxBursts.length; i++) {
    const b = fxBursts[i];
    const k = clamp(1 - b.age / Math.max(0.01, b.life), 0, 1);
    if (k <= 0.02) continue;
    const relA = sub(b.a, camPos);
    const relB = sub(b.b, camPos);
    pushFxQuad(relA, relB, b.widthA * k, b.widthB * k, b.rgb, b.alpha * k, 0.0, camRight, camUp);
  }
}
