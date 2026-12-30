// ============================================================================
// AETHERION — Interactive 3D Station Hangar Dock (sci_fi_hangar.glb)
//  - Mandatory cinematic docking approach (bay view looking out into live space
//    through the shimmering blue energy barrier as your ship glides nose-in,
//    fades to black, then opens inside the 3D hangar!)
//  - 360° smooth orbit camera around parked ship on central circular turntable
//  - Live star system cosmos + strafing ambient NPC traffic outside the portal
//  - Live ship switcher (Aetherion Mk.II / Valkyrie X-7), Repair/Rearm, Trade & Upgrades
//  - Cinematic launch animation flying back out through the blue energy barrier!
// ============================================================================

import {
  add, clamp, cross, damp, ease, len, lerp3, lookBasis, mix, mul,
  rollBasis, rotateMat3, sub, TAU, unit, X_AXIS, Y_AXIS, yawPitchRoll,
} from './math.js';
import { PLAYER_SHIPS, saveFreeProgress } from './state.js';
import {
  BLACK_MARKET_GOODS, ensureCargoSlots, getBlackMarketList, getCargoCount,
  getMarketList, getRepairRearmCost, getTradeRumors, MAX_CARGO_UNITS,
  PORT_UPGRADES, sellCargoSlot,
} from './trading.js';

const CARGO_SHORT_NAMES = {
  aerogel: 'АЭРОГ.',
  cinnabar: 'КИНОВ.',
  cryoresin: 'СМОЛА',
  stormcore: 'КОНД.',
  aether_cell: 'ЭФИР',
  titanium_ore: 'ТИТАН',
  cryo_meds: 'МЕД.',
  swarm_shards: 'РОЙ',
  unmarked_isotopes: 'ИЗОТ.',
  pirate_decoders: 'ДЕКОД.',
};

function renderCargoGridHtml(freeProgress, sellable = false) {
  const slots = ensureCargoSlots(freeProgress);
  const used = slots.reduce((n, s) => (s ? n + 1 : n), 0);
  const cells = slots.map((slot, idx) => {
    if (!slot) {
      return `<div class="cargo-cell" data-slot-idx="${idx}" title="Пустая ячейка"><span>·</span></div>`;
    }
    const short = CARGO_SHORT_NAMES[slot.id] || slot.name.slice(0, 6);
    const cls = `cargo-cell occupied ${slot.contraband ? 'contraband' : ''} ${sellable ? 'sellable' : ''}`;
    const tip = sellable
      ? `${slot.name} — нажмите, чтобы продать`
      : `${slot.name}${slot.contraband ? ' (Контрабанда)' : ''}`;
    return `
      <button type="button" class="${cls}" data-cargo-slot="${idx}" title="${tip}" ${sellable ? '' : 'disabled'}>
        ${slot.contraband ? '<span class="cargo-cell-badge">▲</span>' : ''}
        <span class="cargo-cell-code">${short}</span>
        <span class="cargo-cell-tag">${slot.contraband ? 'КОНТР' : '1 Т'}</span>
      </button>
    `;
  }).join('');

  return `
    <div class="cargo-grid-wrap">
      <div class="cargo-grid-head">
        <span>СЕТКА ТРЮМА (6×4)</span>
        <span>${used}/${MAX_CARGO_UNITS} ЯЧЕЕК</span>
      </div>
      <div class="cargo-grid">${cells}</div>
    </div>
  `;
}

const $ = (id) => document.getElementById(id);

const HANGAR_SCALE = 12.0;
// Pad top surface measured in sci_fi_hangar.glb is at raw y = -0.614 -> shift model up so pad top = y 0!
const HANGAR_Y_OFFSET = 0.614 * HANGAR_SCALE; // +7.368m

export class StationHangarController {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.phase = 'closed'; // 'closed' | 'docking' | 'hangar' | 'launching'
    this.timer = 0;
    this.fadeAlpha = 0;
    this.tab = 'ship'; // 'ship' | 'upgrades' | 'trade'

    // World anchor oriented so the open bay portal (-Z) looks right across the live star system!
    this.anchorPos = [0, 0, 0];
    this.hangarBasis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    this.hangarPos = [0, HANGAR_Y_OFFSET, 0];

    // Interactive 360° turntable camera inside bay
    this.azim = 0.22;
    this.targetAzim = 0.22;
    this.elev = 0.22;
    this.targetElev = 0.22;
    this.dist = 12.2;
    this.targetDist = 12.2;
    this.dragging = false;
    this.lastPtr = [0, 0];

    // Ambient passing space traffic cruising & strafing outside the bay portal
    this.traffic = [];
    this.dockedStation = null;
    this.bayMotes = [];
    this.barTipText = '';
    this.barContractNote = '';
    this.onLaunchComplete = null;
    this.lastShipLocalPos = [0, 1.05, 0];
    this.lastCamLocalPos = [0, 5.2, 10.8];
    this._fadeInOnDocking = false;
    this._opening = false;
    this._bound = false;
  }

  bindDom() {
    if (this._bound) return;
    const ov = $('hangarOverlay');
    if (!ov) return;
    this._bound = true;

    ov.addEventListener('contextmenu', (e) => e.preventDefault());

    ov.addEventListener('pointerdown', (e) => {
      if (!this.active || this.phase !== 'hangar') return;
      if (e.target.closest?.('.hangar-panel,button,es-button')) return;
      this.dragging = true;
      this.lastPtr = [e.clientX, e.clientY];
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.active || this.phase !== 'hangar' || !this.dragging) return;
      const dx = e.clientX - this.lastPtr[0];
      const dy = e.clientY - this.lastPtr[1];
      this.lastPtr = [e.clientX, e.clientY];
      this.targetAzim += dx * 0.0068;
      this.targetElev = clamp(this.targetElev + dy * 0.0046, 0.06, 0.62);
    });

    window.addEventListener('pointerup', () => {
      this.dragging = false;
    });

    ov.addEventListener('wheel', (e) => {
      if (!this.active || this.phase !== 'hangar') return;
      if (e.target.closest?.('.hangar-panel')) return;
      e.preventDefault();
      const delta = clamp(e.deltaY * 0.014, -3.5, 3.5);
      this.targetDist = clamp(this.targetDist + delta, 9.5, 22.0);
    }, { passive: false });

    for (const btn of ov.querySelectorAll('[data-hangar-tab]')) {
      btn.addEventListener('click', () => {
        if (window.ESUI) window.ESUI.playSound('tab');
        this.tab = btn.dataset.hangarTab;
        this.renderUi();
      });
    }

    $('hangarBtnLaunch')?.addEventListener('click', () => this.launch());
  }

  // Convert hangar-local [x, y, z] (pad top center = [0, 0, 0], portal at -Z) to world coords
  _localToWorld(lp) {
    return add(this.anchorPos, rotateMat3(this.hangarBasis, lp));
  }

  // Compose a world basis from a local basis inside the hangar
  _localBasisToWorld(lb) {
    return [
      rotateMat3(this.hangarBasis, lb[0]),
      rotateMat3(this.hangarBasis, lb[1]),
      rotateMat3(this.hangarBasis, lb[2]),
    ];
  }

  _initTraffic() {
    this.traffic = [
      { kind: 'scout', scale: 1.0, laneZ: -118, yBase: 14, dir: 1, speed: 34, x: -165, span: 240, phase: 0.4, strafeAmp: 11, strafeFreq: 1.15 },
      { kind: 'corvette', scale: 1.0, laneZ: -168, yBase: -10, dir: -1, speed: 28, x: 140, span: 270, phase: 1.9, strafeAmp: 14, strafeFreq: 0.78 },
      { kind: 'scout', scale: 0.95, laneZ: -142, yBase: 26, dir: -1, speed: 42, x: 40, span: 255, phase: 3.2, strafeAmp: 13, strafeFreq: 1.35 },
      { kind: 'freighter', scale: 0.62, laneZ: -285, yBase: 22, dir: 1, speed: 15, x: -240, span: 380, phase: 0.8, strafeAmp: 6, strafeFreq: 0.35 },
      { kind: 'corvette', scale: 0.95, laneZ: -205, yBase: -22, dir: 1, speed: 31, x: -70, span: 295, phase: 4.5, strafeAmp: 12, strafeFreq: 0.92 },
    ];
    this.bayMotes = [];
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * TAU;
      const r = 6.5 + (i % 5) * 4.2;
      this.bayMotes.push({
        baseX: Math.cos(a) * r,
        baseY: 1.4 + (i % 7) * 1.95,
        baseZ: -18 + (i % 9) * 4.4,
        phase: i * 1.37,
        col: i % 3 === 0 ? [1.0, 0.78, 0.38] : [0.36, 0.88, 1.0],
        size: 0.16 + (i % 3) * 0.08,
      });
    }
  }

  _buildHangarBeacons() {
    const t = this.app.time;
    const out = [];
    const push = (lx, ly, lz, size, col, pulse) => {
      out.push({ pos: this._localToWorld([lx, ly, lz]), size, col, pulse });
    };
    // Circular turntable perimeter cyan/gold guide diodes
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU;
      const r = 10.6;
      const warm = i % 4 === 0;
      push(Math.cos(a) * r, 0.25, Math.sin(a) * r, warm ? 0.56 : 0.42, warm ? [1.0, 0.72, 0.28] : [0.30, 0.88, 1.0], 0.15 + i * 0.09);
    }
    // Outer bay ring amber caution strobes
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.39;
      push(Math.cos(a) * 18.8, 0.6, Math.sin(a) * 18.8, 0.65, [1.0, 0.56, 0.18], -(0.12 + i * 0.12));
    }
    // Overhead industrial floodlight glares & portal doorway frame beacons
    for (const sx of [-12.5, 12.5]) {
      for (const sz of [-22, -6, 10]) {
        push(sx, 14.8, sz, 1.35, [0.88, 0.96, 1.0], 0.12 + sz * 0.03);
      }
      // Warm amber side wall maintenance strip accents
      push(sx * 1.48, 4.4, -14, 1.10, [1.0, 0.64, 0.22], 0.32);
      push(sx * 1.48, 4.4, 2, 1.10, [1.0, 0.64, 0.22], 0.64);
    }
    // Glowing blue portal docking threshold markers
    for (const sx of [-16.5, -8.5, 8.5, 16.5]) {
      push(sx, 0.5, -36.5, 0.95, [0.28, 0.82, 1.0], -(0.2 + Math.abs(sx) * 0.04));
    }
    // Gently floating lit atmospheric dust motes inside the hangar volume!
    for (const m of this.bayMotes) {
      const x = m.baseX + Math.sin(t * 0.45 + m.phase) * 1.4;
      const y = m.baseY + Math.cos(t * 0.35 + m.phase * 1.3) * 0.8;
      const z = m.baseZ + Math.sin(t * 0.28 + m.phase * 0.7) * 1.6;
      push(x, y, z, m.size, m.col, 0.2 + m.phase * 0.15);
    }
    return out;
  }

  async open(skipApproach = false, stationObj = null, options = {}) {
    if (typeof skipApproach === 'object' && skipApproach !== null) {
      options = stationObj && typeof stationObj === 'object' ? stationObj : {};
      stationObj = skipApproach;
      skipApproach = false;
    }
    const app = this.app;
    if (this.active || this._opening) return true;
    const stObj = stationObj || app.sys.station;
    if (!stObj || app.mode !== 'space' || app.warping || app.entryState !== 'none' || !app.shipAlive) return false;

    this._opening = true;
    try {
      this.dockedStation = stObj;
      this.bindDom();

      // Ensure the 3D hangar GLB is decoded before showing the docking view
      if (!app.renderer.glb.hangar) {
        app.ui.showToast('СИНХРОНИЗАЦИЯ С ДОКОМ СТАНЦИИ...', 1.8);
        await app.renderer.ensureHangarLoaded();
        if (!app.shipAlive || app.mode !== 'space' || app.warping || app.entryState !== 'none' || app.screen === 'dead' || app.screen === 'start') {
          this.fadeAlpha = 0;
          this._syncFadeEl();
          app.transitions?.syncDomCleanup?.(app.ui, app.screen || 'flight', app.tacticalReturnTo, () => app._releaseInputs?.());
          return false;
        }
      }

      if (!options?.fromTransition && app.transitions?.active) {
        app.transitions.cancel({ silent: true, skipDomReset: true });
      }

      app._releaseInputs();
      app.exitPointerLock?.();
      app.ship.cruiseOn = false;
      app.ship.cruise = 0;
      app.cruiseTarget = null;
      app.starAvoiding = false;
      app.pendingCruiseEvent = null;

      // Anchor hangar right at station coordinates, oriented so portal (-Z) gazes across the live star & planet vista!
      const stPos = stObj.pos;
      const vistaTarget = app.sys.planets[0]?.pos || [0, 0, 0];
      // Blend direction toward planet 0 & star so real live planets + star glow visibly outside the bay!
      const toPlanet = unit(sub(vistaTarget, stPos));
      const toStar = app.sys.star ? unit(sub(app.sys.star.pos, stPos)) : toPlanet;
      const portalDir = unit([
        toPlanet[0] * 0.58 + toStar[0] * 0.42,
        0.03,
        toPlanet[2] * 0.58 + toStar[2] * 0.42,
      ]);
      // Because open portal is at LOCAL -Z, hangarBasis[2] (+Z) points OPPOSITE to portalDir!
      const backDir = mul(portalDir, -1);
      this.hangarBasis = lookBasis(backDir, Y_AXIS);
      this.anchorPos = add(stPos, mul(portalDir, 220));
      this.hangarPos = this._localToWorld([0, HANGAR_Y_OFFSET, 0]);

      this._initTraffic();

      this.active = true;
      this.timer = 0;
      this.dragging = false;
      this.tab = 'ship';
      this.azim = 0.22;
      this.targetAzim = 0.22;
      this.elev = 0.22;
      this.targetElev = 0.22;
      this.dist = 12.2;
      this.targetDist = 12.2;

      // Auto-recharge shields on docking!
      const stats = app.getActiveShipStats();
      app.ship.shield = stats.maxShield;
      app.reentryHeat = 0;
      app.solarHeat = 0;

      const padY = app.getSelectedShipId() === 'valkyrie' ? 1.18 : 1.05;
      if (skipApproach) {
        this.phase = 'hangar';
        this._fadeInOnDocking = false;
        this.fadeAlpha = 0;
        this.lastShipLocalPos = [0, padY, 0];
      } else {
        this.phase = 'docking';
        this._fadeInOnDocking = Boolean(options?.fromTransition);
        this.fadeAlpha = this._fadeInOnDocking ? 1.0 : 0;
        this.lastShipLocalPos = [0, padY + 4.5, -110.0];
      }

      app.screen = 'hangar';
      app.audio.setPaused(true);
      app.audio.playPickup();
      app.ui.syncOverlays(app.screen, app.tacticalReturnTo);
      this._syncFadeEl();
      this._syncPanelVisibility();
      this.renderUi();
      return true;
    } finally {
      this._opening = false;
    }
  }

  launch() {
    if (!this.active || this.phase !== 'hangar') return;
    if (window.ESUI) window.ESUI.playSound('click');
    this.phase = 'launching';
    this.timer = 0;
    this.dragging = false;
    this._syncPanelVisibility();
    this.app.audio.playMissileIgnition?.();
  }

  _finishLaunch() {
    if (!this.active) return;
    const app = this.app;
    this.active = false;
    this.phase = 'closed';
    this.dragging = false;
    this._fadeInOnDocking = false;

    const exitDir = mul(this.hangarBasis[2], -1);
    const st = this.dockedStation || app.sys.station;
    const safeDist = Math.max((st?.dockRadius || 6500) + 1200, 8200);
    if (st) {
      app.ship.pos = add(st.pos, mul(exitDir, safeDist));
    }
    app._orientShipToward(exitDir, Y_AXIS);
    app.ship.vel = mul(exitDir, 160);
    app.ship.throttle = 0.55;
    app.ship.cruiseOn = false;
    app.ship.cruise = 0;
    app.camLocalOff = [0, 3.65, -14.8];

    app.screen = 'flight';
    app.lastFrame = 0;
    app.audio.setPaused(false);

    if (typeof this.onLaunchComplete === 'function') {
      this.onLaunchComplete({ stationObj: st, exitDir });
      return;
    }

    if (app.transitions && typeof app.transitions.start === 'function') {
      this.fadeAlpha = 0;
      app.ui.syncOverlays(app.screen, app.tacticalReturnTo);
      app.transitions.start('dock_exit', {
        stationObj: st,
        exitDir,
        initialFade: 1.0,
      });
      return;
    }

    this.fadeAlpha = 0;
    this._syncFadeEl();
    app.ui.syncOverlays(app.screen, app.tacticalReturnTo);
    app.ui.showToast(`ОТСТЫКОВКА · ${(st && st.name) || 'ДОК'}`, 2.4);
  }

  closeImmediate() {
    if (!this.active) return;
    const app = this.app;
    this.active = false;
    this.phase = 'closed';
    this.fadeAlpha = 0;
    this.dragging = false;
    this._fadeInOnDocking = false;
    this._syncFadeEl();

    // Place ship cleanly outside the station flying forward along the bay exit direction!
    const exitDir = mul(this.hangarBasis[2], -1);
    const st = this.dockedStation || app.sys.station;
    const safeDist = Math.max((st?.dockRadius || 6500) + 1200, 8200);
    if (st) {
      app.ship.pos = add(st.pos, mul(exitDir, safeDist));
    }
    app._orientShipToward(exitDir, Y_AXIS);
    app.ship.vel = mul(exitDir, 150);
    app.ship.throttle = 0.55;
    app.ship.cruiseOn = false;
    app.ship.cruise = 0;
    app.camLocalOff = [0, 3.65, -14.8];

    app.screen = 'flight';
    app.lastFrame = 0;
    app.audio.setPaused(false);
    app.ui.syncOverlays(app.screen, app.tacticalReturnTo);
    app.ui.showToast(`ОТСТЫКОВКА · ${(st && st.name) || 'ДОК'}`, 2.4);
  }

  _syncFadeEl() {
    const f = $('hangarFade');
    if (!f) return;
    f.hidden = this.fadeAlpha <= 0.005;
    f.style.opacity = clamp(this.fadeAlpha, 0, 1).toFixed(3);
  }

  _syncPanelVisibility() {
    const panel = $('hangarPanel');
    const hint = $('hangarOrbitHint');
    const banner = $('hangarCineBanner');
    const inInteractive = this.phase === 'hangar';
    if (panel) panel.hidden = !inInteractive;
    if (hint) hint.hidden = !inInteractive;
    if (banner) {
      banner.hidden = inInteractive;
      if (!inInteractive) {
        const stNm = (this.dockedStation || this.app.sys.station)?.name || 'СТАНЦИЯ';
        banner.textContent = this.phase === 'docking'
          ? `ЗАХОД НА ПОСАДКУ · ${stNm}`
          : `ВЫЛЕТ ИЗ ДОКА · ${stNm}`;
      }
    }
  }

  _stepTraffic(dt) {
    const t = this.app.time;
    const out = [];
    for (const tr of this.traffic) {
      tr.x += tr.dir * tr.speed * dt;
      if (tr.dir > 0 && tr.x > tr.span) tr.x = -tr.span;
      else if (tr.dir < 0 && tr.x < -tr.span) tr.x = tr.span;

      const sy = Math.sin(t * tr.strafeFreq + tr.phase) * tr.strafeAmp;
      const sz = Math.cos(t * tr.strafeFreq * 0.72 + tr.phase) * (tr.strafeAmp * 0.85);
      const vx = tr.dir * tr.speed;
      const vy = Math.cos(t * tr.strafeFreq + tr.phase) * tr.strafeAmp * tr.strafeFreq;
      const vz = -Math.sin(t * tr.strafeFreq * 0.72 + tr.phase) * (tr.strafeAmp * 0.85) * tr.strafeFreq * 0.72;
      const localVel = unit([vx, vy, vz]);
      const bank = Math.sin(t * tr.strafeFreq + tr.phase) * 0.34 * tr.dir;
      const localBasis = rollBasis(lookBasis(localVel, Y_AXIS), bank);

      out.push({
        kind: tr.kind,
        scale: tr.scale,
        pos: this._localToWorld([tr.x, tr.yBase + sy, tr.laneZ + sz]),
        basis: this._localBasisToWorld(localBasis),
      });
    }
    return out;
  }

  step(dt) {
    if (!this.active) return;
    const app = this.app;
    this.timer += dt;
    const trafficState = this._stepTraffic(dt);

    const padY = app.getSelectedShipId() === 'valkyrie' ? 1.18 : 1.05;

    // Default bay camera & ship state (strictly inside verified GLB bay interior)
    let camLocalPos = [0, 5.2, 10.8];
    let camLocalLook = [0, 2.0, -32.0];
    let shipLocalPos = [0, padY, 0];
    let shipLocalBasis = yawPitchRoll(Math.PI, 0, 0); // Nose pointing straight out toward open portal (-Z)!
    let shipThrust = 0.0;
    const showShip = true;

    if (this.phase === 'docking') {
      // Smooth non-clipping Docking Approach (~3.2s):
      // Ship enters from outside the -57.84m barrier (z = -110.0) cleanly onto the central turntable (z = 0.0),
      // descending monotonically from padY + 4.5 down to padY (never < padY, never past z = +2.0)!
      const total = 3.2;
      const u = clamp(this.timer / total, 0, 1);

      camLocalPos = [
        clamp(Math.sin(u * 1.2) * 1.6, -14.5, 14.5),
        clamp(mix(6.2, 4.8, u), 1.6, 11.8),
        clamp(mix(10.8, 10.2, u), -26.0, 11.0),
      ];
      camLocalLook = [0, mix(2.4, 1.8, u), mix(-38.0, -8.0, ease(u))];

      const flyU = ease(clamp(u / 0.86, 0, 1));
      const descU = 1.0 - Math.pow(1.0 - flyU, 2.2);
      const shipZ = clamp(mix(-110.0, 0.0, flyU), -110.0, 2.0);
      const shipY = clamp(mix(padY + 4.5, padY, descU), padY, 7.5);
      const shipX = clamp(Math.sin(flyU * Math.PI) * -1.4, -2.5, 2.5);
      const settlePitch = mix(0.03, 0.0, ease(clamp((u - 0.55) / 0.35, 0, 1)));
      const bankSway = Math.sin(flyU * Math.PI) * 0.06;
      shipLocalPos = [shipX, shipY, shipZ];
      // Nose points INWARD along +Z toward the turntable pad during landing approach
      shipLocalBasis = yawPitchRoll(0, settlePitch, bankSway);
      shipThrust = clamp(1.05 - flyU * 0.92, 0.08, 1.05);

      if (this._fadeInOnDocking && u < 0.16) {
        this.fadeAlpha = 1.0 - ease(u / 0.16);
      } else if (u > 0.72) {
        this.fadeAlpha = ease((u - 0.72) / 0.28);
      } else {
        this.fadeAlpha = 0;
      }
      this._syncFadeEl();

      if (u >= 1.0) {
        this.phase = 'hangar';
        this.timer = 0;
        this._fadeInOnDocking = false;
        this.fadeAlpha = 1.0;
        this._syncFadeEl();
        this._syncPanelVisibility();
        this.renderUi();
      }
    } else if (this.phase === 'hangar') {
      // Smoothly lift black fade curtain into the lit 3D Hangar!
      if (this.fadeAlpha > 0) {
        this.fadeAlpha = Math.max(0, 1.0 - ease(clamp(this.timer / 0.45, 0, 1)));
        this._syncFadeEl();
      }

      // Smooth 360° orbit camera clamped strictly inside verified sci_fi_hangar.glb bay bounds
      this.azim = damp(this.azim, this.targetAzim, 9.5, dt);
      this.elev = damp(this.elev, this.targetElev, 9.5, dt);
      this.dist = damp(this.dist, this.targetDist, 9.5, dt);

      const ce = Math.cos(this.elev), se = Math.sin(this.elev);
      const pivot = [0, 2.1, 0];
      camLocalPos = [
        clamp(pivot[0] + Math.sin(this.azim) * ce * this.dist, -14.5, 14.5),
        clamp(pivot[1] + se * this.dist, 1.6, 11.8),
        clamp(pivot[2] + Math.cos(this.azim) * ce * this.dist, -26.0, 11.0),
      ];
      camLocalLook = [0, 2.0, -4.5];

      shipLocalPos = [0, padY, 0];
      shipLocalBasis = yawPitchRoll(Math.PI + 0.12, 0.02, 0);
      shipThrust = 0.0;
    } else if (this.phase === 'launching') {
      // Cinematic Launch-Out (~1.95s): engines ignite, ship lifts off pad & accelerates forward toward portal,
      // cross-fades on u in [0.68, 1.0], and hands off smoothly to TransitionDirector ('dock_exit')!
      const total = 1.95;
      const u = clamp(this.timer / total, 0, 1);

      camLocalPos = [
        clamp(mix(Math.sin(this.azim) * 9.5, 4.2, ease(clamp(u * 1.8, 0, 1))), -14.5, 14.5),
        clamp(5.8, 1.6, 11.8),
        clamp(10.8, -26.0, 11.0),
      ];
      camLocalLook = [0, 2.2, mix(-12.0, -38.0, clamp(u * 1.2, 0, 1))];

      const liftU = ease(clamp(u / 0.42, 0, 1));
      const dashU = u > 0.24 ? Math.pow(clamp((u - 0.24) / 0.76, 0, 1), 1.9) : 0;
      shipLocalPos = [
        0,
        clamp(mix(padY, padY + 2.2, liftU), padY, 7.5),
        mix(0, -22.0, dashU),
      ];
      shipLocalBasis = yawPitchRoll(Math.PI, mix(0.02, 0.05, liftU), 0);
      shipThrust = clamp(0.25 + liftU * 0.75 + dashU * 0.85, 0.2, 1.65);

      this.fadeAlpha = u >= 0.68 ? ease(clamp((u - 0.68) / 0.32, 0, 1)) : 0;
      this._syncFadeEl();

      if (u >= 1.0) {
        this._finishLaunch();
        return;
      }
    }

    shipLocalPos[1] = Math.max(padY, shipLocalPos[1]);
    this.lastShipLocalPos = [...shipLocalPos];
    this.lastCamLocalPos = [...camLocalPos];

    // Apply world-space camera & render live 3D hangar + live system space + traffic + blue barrier!
    const worldCamPos = this._localToWorld(camLocalPos);
    const worldCamLook = this._localToWorld(camLocalLook);
    app.cam.pos = worldCamPos;
    app.cam.basis = lookBasis(sub(worldCamLook, worldCamPos), Y_AXIS);
    app.cam.focal = 0.68;
    app.cam.cy = 0.50;
    app.cam.showShip = false;
    app.cam.isCockpit = false;

    app.renderer.renderScene({
      cam: app.cam,
      sys: app.sys,
      time: app.time,
      mode: 'space',
      activePlanet: null,
      planetData: null,
      atmoBlend: 0,
      cloudVeil: 0,
      reentryHeat: 0,
      solarHeat: 0,
      spaceFade: 0,
      swarmGlitch: 0,
      stormLightning: 0,
      warpCharge: 0,
      warpAmount: 0,
      warpExit: 0,
      flash: 0,
      damageFlash: 0,
      ship: app.ship,
      shipAlive: true,
      shipModelId: app.getSelectedShipId(),
      hangarState: {
        active: true,
        hangarPos: this.hangarPos,
        hangarBasis: this.hangarBasis,
        hangarScale: HANGAR_SCALE,
        shipPos: this._localToWorld(shipLocalPos),
        shipBasis: this._localBasisToWorld(shipLocalBasis),
        shipThrust,
        showShip,
        traffic: trafficState,
        beacons: this._buildHangarBeacons(),
      },
      drones: [],
      npcs: [],
      boss: null,
      aeroBuoys: [],
      airPort: null,
      blackBoxes: [],
      asteroids: [],
      spaceClouds: [],
      debris: [],
      projectiles: [],
      missiles: [],
      particles: [],
      ionTrails: [[], []],
      speedLines: [],
    });
  }

  _bindCargoGridSell(container, fp, sysId) {
    for (const cell of container.querySelectorAll('.cargo-cell.sellable[data-cargo-slot]')) {
      cell.addEventListener('click', () => {
        const idx = Number(cell.dataset.cargoSlot);
        const res = sellCargoSlot(fp, idx, sysId);
        if (res.ok) {
          this.app.audio.playPickup();
          this.app.ui.showToast(`ПРОДАНО: ${res.good.name} (+${res.revenue} КР)`, 2.0);
          this.renderUi();
        }
      });
    }
  }

  renderUi() {
    const app = this.app;
    const ov = $('hangarOverlay');
    if (!ov) return;
    const fp = app.freeProgress || { credits: 0, upgrades: {}, cargo: {} };
    ensureCargoSlots(fp);
    const stats = app.getActiveShipStats();
    const credits = fp.credits || 0;
    const cargoUsed = getCargoCount(fp);
    const selShip = app.getSelectedShipId();
    const sysId = app.sys?.id || 'aetheris';

    const stName = $('hangarStationName');
    const sysName = $('hangarSystemSub');
    if (stName) stName.textContent = (this.dockedStation || app.sys.station)?.name || 'ОРБИТАЛЬНЫЙ ДОК';
    if (sysName) sysName.textContent = `${app.sys.name} · ОРБИТАЛЬНЫЙ ДОК`;

    const credEl = $('hangarCredits');
    const cargoEl = $('hangarCargo');
    if (credEl) credEl.textContent = `${credits} КР`;
    if (cargoEl) cargoEl.textContent = `ТРЮМ ${cargoUsed}/${MAX_CARGO_UNITS} Т`;

    for (const btn of ov.querySelectorAll('[data-hangar-tab]')) {
      btn.classList.toggle('active', btn.dataset.hangarTab === this.tab);
    }

    const body = $('hangarTabBody');
    if (!body) return;

    if (this.tab === 'ship') {
      const repairCost = getRepairRearmCost(app.ship, app.missilesReady, fp);
      const sh = app.ship;
      const needsService = repairCost > 0 || sh.shield < stats.maxShield;
      const shipsHtml = Object.values(PLAYER_SHIPS).map((s) => {
        const active = s.id === selShip;
        return `
          <button type="button" class="h-ship-opt ${active ? 'active' : ''}" data-dock-ship="${s.id}">
            <div class="h-ship-title">${s.name}</div>
            <div class="h-ship-role">${s.role}</div>
            <div class="h-ship-desc">${s.desc}</div>
            <div class="h-ship-metrics">
              <span>ЩИТ ${s.maxShield}</span>
              <span>КОРП ${s.maxHull}</span>
              <span>УРОН ${s.damage}</span>
              <span>РАКЕТ ${s.maxMissiles}</span>
            </div>
          </button>
        `;
      }).join('');

      body.innerHTML = `
        <div class="h-sec-title">ВЫБОР КОРАБЛЯ НА ПЛАТФОРМЕ</div>
        <div class="h-ship-list">${shipsHtml}</div>
        <div class="h-sec-title" style="margin-top:10px">СОСТОЯНИЕ И БОЕКОМПЛЕКТ</div>
        <div class="h-status-box">
          <div>ЩИТЫ <b style="color:var(--es-cyan)">${Math.round(sh.shield)}/${stats.maxShield}</b> · БРОНЯ <b style="color:var(--es-gold)">${Math.round(sh.armor)}/${stats.maxArmor}</b></div>
          <div>КОРПУС <b style="color:var(--es-danger)">${Math.round(sh.hull)}/${stats.maxHull}</b> · РАКЕТЫ <b style="color:var(--es-gold-bright)">${app.missilesReady}/${stats.maxMissiles}</b></div>
        </div>
        <button type="button" class="h-action-btn" id="hangarBtnRepair" ${needsService && credits >= repairCost ? '' : 'disabled'}>
          ${needsService ? `ОБСЛУЖИТЬ И ПОПОЛНИТЬ РАКЕТЫ (${repairCost} КР)` : 'КОРАБЛЬ ПОЛНОСТЬЮ ИСПРАВЕН (100%)'}
        </button>
        <div class="h-sec-title" style="margin-top:6px">ГРУЗОВОЙ ОТСЕК (1 ПРЕДМЕТ = 1 ЯЧЕЙКА)</div>
        ${renderCargoGridHtml(fp, false)}
      `;

      for (const b of body.querySelectorAll('[data-dock-ship]')) {
        b.addEventListener('click', () => {
          app.selectShip(b.dataset.dockShip);
          const ns = app.getActiveShipStats();
          app.ship.shield = ns.maxShield;
          app.ship.armor = Math.min(ns.maxArmor, Math.max(app.ship.armor, ns.maxArmor * 0.9));
          app.ship.hull = Math.min(ns.maxHull, Math.max(app.ship.hull, ns.maxHull * 0.9));
          app.missilesReady = Math.min(app.missilesReady, ns.maxMissiles);
          this.renderUi();
        });
      }
      $('hangarBtnRepair')?.addEventListener('click', () => {
        app.repairAtAirPort();
        this.renderUi();
      });
    } else if (this.tab === 'upgrades') {
      body.innerHTML = `
        <div class="h-sec-title">МОДЕРНИЗАЦИЯ УЗЛОВ КОРАБЛЯ</div>
        <div class="h-rows">
          ${PORT_UPGRADES.map((u) => {
            const lv = clamp(Number(fp.upgrades?.[u.id]) || 0, 0, u.maxLevel);
            const maxed = lv >= u.maxLevel;
            const cost = maxed ? 0 : u.costs[lv];
            const canBuy = !maxed && credits >= cost;
            return `
              <div class="h-row">
                <div>
                  <div class="h-row-title">${u.name} · УР.${lv}/${u.maxLevel}</div>
                  <div class="h-row-sub">${u.bonusDesc}</div>
                </div>
                <button type="button" class="h-mini-btn" data-dock-upg="${u.id}" ${canBuy ? '' : 'disabled'}>
                  ${maxed ? 'МАКС.' : `${cost} КР`}
                </button>
              </div>
            `;
          }).join('')}
        </div>
      `;
      for (const b of body.querySelectorAll('[data-dock-upg]')) {
        b.addEventListener('click', () => {
          app.buyPortUpgrade(b.dataset.dockUpg);
          this.renderUi();
        });
      }
    } else if (this.tab === 'blackmarket') {
      const bmList = getBlackMarketList(sysId);
      body.innerHTML = `
        <div class="h-sec-title">ЧЁРНЫЙ РЫНОК · ТЕНЕВЫЕ СДЕЛКИ</div>
        <div class="h-rows">
          ${bmList.map(({ good, buyPrice, sellPrice, trend, stock }) => {
            const held = Math.max(0, Math.floor(Number(fp.cargo?.[good.id]) || 0));
            const canBuy = credits >= buyPrice && cargoUsed < MAX_CARGO_UNITS && stock > 0;
            const canSell = held > 0;
            const arrow = trend === 'up' ? '▲' : trend === 'down' ? '▼' : '•';
            return `
              <div class="h-row">
                <div>
                  <div class="h-row-title">${good.name} <span class="bm-tag">КОНТР.</span> · ${held} ${good.unit}</div>
                  <div class="h-row-sub">ПОК ${buyPrice} КР ${arrow} · ПРОД ${sellPrice} КР · ЗАПАС ${stock}</div>
                </div>
                <div class="h-btn-pair">
                  <button type="button" class="h-mini-btn" data-dock-buy="${good.id}" ${canBuy ? '' : 'disabled'}>+1</button>
                  <button type="button" class="h-mini-btn sell" data-dock-sell="${good.id}" ${canSell ? '' : 'disabled'}>-1</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        ${renderCargoGridHtml(fp, true)}
      `;
      for (const b of body.querySelectorAll('[data-dock-buy]')) {
        b.addEventListener('click', () => { app.buyTradeGood(b.dataset.dockBuy); this.renderUi(); });
      }
      for (const b of body.querySelectorAll('[data-dock-sell]')) {
        b.addEventListener('click', () => { app.sellTradeGood(b.dataset.dockSell); this.renderUi(); });
      }
      this._bindCargoGridSell(body, fp, sysId);
    } else if (this.tab === 'bar') {
      const rumors = getTradeRumors(sysId);
      const bestRumor = rumors[0];
      body.innerHTML = `
        <div class="h-sec-title">БАР · ТОРГОВЫЕ СЛУХИ И РАЗВЕДКА</div>
        <div class="bar-card">
          <div class="bar-card-title">АКТУАЛЬНЫЕ КОТИРОВКИ ГАЛАКТИКИ</div>
          <div class="bar-card-body">
            ${rumors.length
              ? rumors.map((r) => `<div>• ${r.text}</div>`).join('')
              : '<div>Рынок сектора стабилен — проверяйте котировки в соседних системах.</div>'}
          </div>
        </div>
        <div class="bar-card intel">
          <div class="bar-card-title">РАЗВЕДДАННЫЕ СЕКТОРА</div>
          <div class="bar-card-body">
            <div>• Сектор <b>ЭРЕБ</b>: заброшенная станция «Эреб-7» (7 дрейфующих фрагментов, обломки и редкие контейнеры).</div>
            <div>• Торговые трассы: редкие грузовые транспортники (добыча через скан [V] или перехват) и пиратские конвои из 3 истребителей.</div>
          </div>
        </div>
        <div class="bar-card broker">
          <div class="bar-card-title">БАРМЕН И ТЕНЕВОЙ БРОКЕР</div>
          <div class="bar-card-body">
            ${this.barTipText ? `<div style="color:var(--es-gold-bright);margin-bottom:4px">${this.barTipText}</div>` : ''}
            ${this.barContractNote ? `<div style="color:var(--es-cyan);margin-bottom:4px">${this.barContractNote}</div>` : ''}
            За скромную плату бармен сверит каналы спроса, а брокер выдаст ориентировку на конвои и руины Эреба.
          </div>
          <div class="bar-actions">
            <button type="button" class="h-mini-btn" id="hangarBarTipBtn" ${credits >= 30 ? '' : 'disabled'}>СВЕЖАЯ НАВОДКА (30 КР)</button>
            <button type="button" class="h-mini-btn sell" id="hangarBarIntelBtn">ОРИЕНТИРОВКА «ЭРЕБ-7»</button>
          </div>
        </div>
      `;
      $('hangarBarTipBtn')?.addEventListener('click', () => {
        if ((fp.credits || 0) < 30) return;
        fp.credits -= 30;
        saveFreeProgress(fp);
        const fresh = getTradeRumors(sysId);
        const pick = fresh[0] || bestRumor;
        this.barTipText = pick
          ? `НАВОДКА БРОКЕРА: ${pick.text}`
          : 'НАВОДКА БРОКЕРА: скупайте дешёвый аэрогель в Этерисе и везите в Крион.';
        app.audio.playPickup();
        app.ui.showToast('СЛУХ ОБНОВЛЁН (-30 КР)', 2.2);
        this.renderUi();
      });
      $('hangarBarIntelBtn')?.addEventListener('click', () => {
        this.barContractNote = 'КООРДИНАТЫ ЗАПИСАНЫ: система Эреб → станция «Эреб-7» (проверьте 3D-карту [M]), также следите за конвоями из 3 истребителей.';
        app.audio.playUi?.('tab');
        app.ui.showToast('ДАННЫЕ ПО СЕКТОРУ ЭРЕБ ОБНОВЛЕНЫ', 2.4);
        this.renderUi();
      });
    } else {
      const market = getMarketList(sysId, false);
      body.innerHTML = `
        <div class="h-sec-title">КОТИРОВКИ ТОРГОВОГО ТЕРМИНАЛА</div>
        <div class="h-rows">
          ${market.map(({ good, buyPrice, sellPrice, trend, stock }) => {
            const held = Math.max(0, Math.floor(Number(fp.cargo?.[good.id]) || 0));
            const canBuy = credits >= buyPrice && cargoUsed < MAX_CARGO_UNITS && stock > 0;
            const canSell = held > 0;
            const arrow = trend === 'up' ? '▲' : trend === 'down' ? '▼' : '•';
            return `
              <div class="h-row">
                <div>
                  <div class="h-row-title">${good.name} · ${held} ${good.unit}</div>
                  <div class="h-row-sub">ПОК ${buyPrice} КР ${arrow} · ПРОД ${sellPrice} КР · ЗАПАС ${stock}</div>
                </div>
                <div class="h-btn-pair">
                  <button type="button" class="h-mini-btn" data-dock-buy="${good.id}" ${canBuy ? '' : 'disabled'}>+1</button>
                  <button type="button" class="h-mini-btn sell" data-dock-sell="${good.id}" ${canSell ? '' : 'disabled'}>-1</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        ${renderCargoGridHtml(fp, true)}
      `;
      for (const b of body.querySelectorAll('[data-dock-buy]')) {
        b.addEventListener('click', () => { app.buyTradeGood(b.dataset.dockBuy); this.renderUi(); });
      }
      for (const b of body.querySelectorAll('[data-dock-sell]')) {
        b.addEventListener('click', () => { app.sellTradeGood(b.dataset.dockSell); this.renderUi(); });
      }
      this._bindCargoGridSell(body, fp, sysId);
    }
  }
}
