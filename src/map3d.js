// ============================================================================
// AETHERION — Seamless 4-Level GTA-V Style 3D Tactical & Galactic Map ([M])
//  - Ease-in-out camera departure & return (with mid-flight reversal!)
//  - Tactical pause with live 3D space/planet rendering (stars, corona, rings)
//  - Logarithmic 4-level scroll zoom: Surface (L0) <-> Orbit/Inspect (L1)
//    <-> Heliocentric System (L2) <-> 3D Interstellar Galaxy (L3)
//  - Exact near-plane clipped 3D->2D SVG orbits, danger corona & curved routes
//  - Right glass contextual card: Plot Course, Close Inspect, Cruise, Hyperjump
// ============================================================================

import { SYSTEMS, UNCHARTED_SYSTEMS } from './data.js';
import { pixelIcon } from './icons.js';
import { MapPreviewRenderer } from './map-preview.js';
import {
  add, basisToQ, clamp, cross, damp, dot, ease, formatDist, len, lerp3,
  lookBasis, ma, mix, mul, qSlerp, qToBasis, sub, TAU, unit, X_AXIS, Y_AXIS,
} from './math.js';

const $ = (id) => document.getElementById(id);

const LEVEL_RANGES = {
  SURFACE_MAX: 15000,
  ORBIT_MAX: 140000,
  SYSTEM_MAX: 4200000,
  GALAXY_MIN: 4500000,
  GALAXY_MAX: 90000000,
};

export class Map3DController {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.phase = 'closed'; // 'closed' | 'opening' | 'open' | 'closing'
    this.trans = 0;        // 0 = flight cam, 1 = map cam
    this.openDuration = 0.95;
    this.closeDuration = 0.72;
    this.originMode = 'space';
    this.flightCam = null;
    this.pendingAction = null;

    // Orbit camera state
    this.previewSysId = app.sys?.id || 'aetheris';
    this.focus = [0, 0, 0];
    this.targetFocus = [0, 0, 0];
    this.dist = 2850000;
    this.targetDist = 2850000;
    this.azim = 0.55;
    this.targetAzim = 0.55;
    this.elev = 0.78; // ~45 deg
    this.targetElev = 0.78;
    this.galaxyMode = 0;
    this.mapCloudVeil = 0;
    this.focusObjId = null;
    this.selected = null; // { kind, id, name, obj, pos }
    this.level = 2;

    // Pointer interaction state
    this.dragMode = null; // 'orbit' | 'pan'
    this.lastPtr = [0, 0];
    this.dragMoved = 0;
    this.panKeys = {};
    this._bound = false;
    this._lastClickId = null;
    this._lastClickAt = 0;
    this._lastInspectAt = 0;
    this._nodeEls = new Map();
    this.previewRenderer = null;
    this.onTriggerHyperjump = null;
    this.onTriggerCruise = null;
  }

  bindDom() {
    if (this._bound) return;
    const overlay = $('map3dOverlay');
    if (!overlay) return;
    this._bound = true;

    const pvCanvas = $('map3dPreviewCanvas');
    if (pvCanvas && !this.previewRenderer) {
      this.previewRenderer = new MapPreviewRenderer(pvCanvas);
    }

    overlay.addEventListener('contextmenu', (e) => e.preventDefault());

    overlay.addEventListener('wheel', (e) => {
      if (!this.active) return;
      if (e.target.closest?.('#map3dCard')) return;
      e.preventDefault();
      const steps = clamp(e.deltaY / 100, -3.5, 3.5);
      const factor = Math.pow(1.18, steps);
      this._zoomBy(factor);
    }, { passive: false });

    overlay.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (e.target.closest?.('button,es-button,.map3d-card,.map3d-top-actions,.map3d-scale-bar,.map3d-sys-tabs,.map3d-node')) return;
      this.dragMoved = 0;
      this.lastPtr = [e.clientX, e.clientY];
      if (e.button === 1) this.dragMode = 'pan';
      else if (e.button === 2 || e.button === 0) this.dragMode = 'orbit';
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.active || !this.dragMode) return;
      const dx = e.clientX - this.lastPtr[0];
      const dy = e.clientY - this.lastPtr[1];
      this.lastPtr = [e.clientX, e.clientY];
      this.dragMoved += Math.hypot(dx, dy);

      if (this.dragMode === 'orbit') {
        this.targetAzim += dx * 0.0062;
        this.targetElev = clamp(this.targetElev + dy * 0.0052, -0.26, 1.48);
      } else if (this.dragMode === 'pan') {
        this._panScreen(dx, dy);
      }
    });

    window.addEventListener('pointerup', () => {
      this.dragMode = null;
    });

    // Scale bar level buttons
    for (const btn of overlay.querySelectorAll('[data-map-level]')) {
      btn.addEventListener('click', () => {
        const lv = Number(btn.dataset.mapLevel);
        this.jumpToLevel(lv);
      });
    }

    // Star system switcher tabs (live 3D preview of any star system!)
    for (const btn of overlay.querySelectorAll('[data-preview-sys]')) {
      btn.addEventListener('click', () => {
        const sId = btn.dataset.previewSys;
        if (sId && SYSTEMS[sId]) this.previewSystem(sId);
      });
    }

    $('map3dBtnShip')?.addEventListener('click', () => this.focusMyShip());
    $('map3dBtnArchive')?.addEventListener('click', () => {
      this.closeImmediate();
      this.app.openTactical('archive', 'flight');
    });
    $('map3dBtnSettings')?.addEventListener('click', () => {
      this.closeImmediate();
      this.app.openTactical('settings', 'flight');
    });
    $('map3dBtnClose')?.addEventListener('click', () => this.close());

    // Action card buttons
    $('map3dActCourse')?.addEventListener('click', () => this._actPlotCourse());
    $('map3dActInspect')?.addEventListener('click', () => this._actCloseInspect());
    $('map3dActCruise')?.addEventListener('click', () => this._actCruiseToTarget());
    $('map3dActJump')?.addEventListener('click', () => this._actHyperjump());
    $('map3dCardClose')?.addEventListener('click', () => {
      this.selected = null;
      this._syncCard();
    });
  }

  open() {
    const app = this.app;
    if (app.warping || app.entryState === 'descending' || !app.shipAlive || app.transitions?.active) {
      app.ui.showToast('КАРТА НЕДОСТУПНА ВО ВРЕМЯ МАНЁВРА', 2.2);
      return false;
    }
    this.bindDom();

    // Smooth mid-flight reversal if currently closing!
    if (this.active && this.phase === 'closing') {
      this.phase = 'opening';
      this.pendingAction = null;
      return true;
    }
    if (this.active) return true;

    app._releaseInputs();
    app.exitPointerLock?.();
    this.originMode = app.mode;
    this.previewSysId = app.sys.id;
    this.active = true;
    this.phase = 'opening';
    this.trans = 0;
    this.pendingAction = null;
    this.panKeys = {};
    this.galaxyMode = 0;
    this.mapCloudVeil = 0;

    // Snapshot exact flight camera for buttery GTA V ease-in-out interpolation
    this.flightCam = {
      pos: [...app.cam.pos],
      q: basisToQ(app.cam.basis),
      basis: app.cam.basis.map((c) => [...c]),
      focal: app.cam.focal,
      cy: app.cam.cy,
      showShip: app.cam.showShip,
      isCockpit: !!app.cam.isCockpit,
    };

    const shipYaw = Math.atan2(app.ship.flightBasis[2][0], app.ship.flightBasis[2][2]);

    if (this.originMode === 'surface') {
      // Level 0 — Surface Map vertically above the ship (~3.2 km, ~55° pitch)
      this.level = 0;
      this.focus = [...app.ship.pos];
      this.targetFocus = [...app.ship.pos];
      this.dist = 3200;
      this.targetDist = 3200;
      this.azim = shipYaw + Math.PI;
      this.targetAzim = this.azim;
      this.elev = 0.96; // ~55°
      this.targetElev = 0.96;
      this.focusObjId = app.activePlanet?.id || 'ship';
    } else {
      // Level 2 — Heliocentric System Overview (~45° pitch above expanded 10x orbital plane)
      this.level = 2;
      const sysCenter = lerp3(app.ship.pos, [0, 0, 0], 0.65);
      this.focus = [...sysCenter];
      this.targetFocus = [...sysCenter];
      const initD = app.sys.isBlackHoleSector ? 350000 : 2850000;
      this.dist = initD;
      this.targetDist = initD;
      this.azim = shipYaw + Math.PI * 0.82;
      this.targetAzim = this.azim;
      this.elev = app.sys.isBlackHoleSector ? 0.56 : 0.78;
      this.targetElev = this.elev;
      this.focusObjId = app.sys.star?.id || app.sys.blackHole?.id || 'star';
    }

    // Pre-select current waypoint or nearest planet / abandoned station / black hole so right card is immediately helpful
    this.selected = this._findObjectById(app.waypointId)
      || this._findObjectById(app.sys.planets[0]?.id)
      || this._findObjectById(app.sys.abandonedStation?.id)
      || this._findObjectById(app.sys.blackHole?.id)
      || null;
    app.screen = 'map3d';
    app.audio.setPaused(true);
    app.ui.syncOverlays(app.screen, app.tacticalReturnTo);
    this._syncSystemTabs();
    this._syncCard();
    return true;
  }

  _getViewSys() {
    return SYSTEMS[this.previewSysId] || this.app.sys;
  }

  _isCurrentSys() {
    return this.previewSysId === this.app.sys.id;
  }

  previewSystem(sysId) {
    if (!SYSTEMS[sysId]) return;
    if (window.ESUI) window.ESUI.playSound('tab');
    const prevSys = this.previewSysId;
    this.previewSysId = sysId;
    const vs = this._getViewSys();
    this.app.renderer.ensureSystemAssets?.(vs);
    this.galaxyMode = 0;
    this.level = 2;
    this.focusObjId = vs.star?.id || vs.blackHole?.id || 'star';
    this.targetFocus = [0, 0, 0];
    if (prevSys !== sysId || this.dist > LEVEL_RANGES.GALAXY_MIN || this.dist <= LEVEL_RANGES.SURFACE_MAX) {
      this.focus = [0, 0, 0];
    }
    this.targetDist = vs.isBlackHoleSector ? 350000 : 2850000;
    this.targetElev = vs.isBlackHoleSector ? 0.56 : 0.78;
    this.selected = this._findObjectById(vs.planets[0]?.id)
      || this._findObjectById(vs.abandonedStation?.id)
      || this._findObjectById(vs.blackHole?.id)
      || this._findObjectById(`sys_${sysId}`);
    this._syncSystemTabs();
    this._syncCard();
  }

  _syncSystemTabs() {
    const vs = this._getViewSys();
    const isCur = this._isCurrentSys();
    const titleEl = $('map3dTitle');
    if (titleEl) {
      titleEl.textContent = isCur ? `3D-КАРТА · ${vs.name}` : `3D-ОБЗОР · ${vs.name} (ДРУГАЯ СИСТЕМА)`;
    }
    const subEl = $('map3dSubtitle');
    if (subEl) {
      subEl.textContent = isCur
        ? 'ТАКТИЧЕСКАЯ ПАУЗА · СИМУЛЯЦИЯ НА УДЕРЖАНИИ'
        : `ПРЕДПРОСМОТР СИСТЕМЫ · ГИПЕРПРЫЖОК ДОСТУПЕН ИЗ КАРТОЧКИ`;
    }
    const tabs = $('map3dSysTabs');
    if (tabs) {
      for (const btn of tabs.querySelectorAll('[data-preview-sys]')) {
        const sId = btn.dataset.previewSys;
        btn.classList.toggle('active', sId === this.previewSysId);
        btn.classList.toggle('current', sId === this.app.sys.id);
      }
    }
  }

  close(onClosedAction = null) {
    if (!this.active) return;
    if (onClosedAction) this.pendingAction = onClosedAction;
    if (this.phase === 'closing') return;
    this.phase = 'closing';
    this.panKeys = {};
    this.dragMode = null;
    if (window.ESUI) window.ESUI.playSound('back');
  }

  closeImmediate() {
    if (!this.active) return;
    const app = this.app;
    this.active = false;
    this.phase = 'closed';
    this.trans = 0;
    this.galaxyMode = 0;
    this.mapCloudVeil = 0;
    this.panKeys = {};
    this.dragMode = null;
    this._clearMarkerNodes();
    if (this.flightCam) {
      app.cam.pos = [...this.flightCam.pos];
      app.cam.basis = this.flightCam.basis.map((c) => [...c]);
      app.cam.focal = this.flightCam.focal;
      app.cam.cy = this.flightCam.cy;
      app.cam.showShip = this.flightCam.showShip;
      app.cam.isCockpit = this.flightCam.isCockpit;
    }
    app.screen = 'flight';
    app.ui.syncOverlays(app.screen, app.tacticalReturnTo);
  }

  handleKeyDown(e) {
    if (!this.active) return false;
    const k = e.code;
    if (!e.repeat) {
      if (k === 'KeyM' || k === 'Tab' || k === 'Escape') {
        e.preventDefault();
        this.close();
        return true;
      }
      if (k === 'Space') {
        e.preventDefault();
        this.focusMyShip();
        return true;
      }
      if (k === 'KeyJ') {
        e.preventDefault();
        this.closeImmediate();
        this.app.openTactical('archive', 'flight');
        return true;
      }
      if (k === 'KeyP') {
        e.preventDefault();
        this.closeImmediate();
        this.app.openTactical('settings', 'flight');
        return true;
      }
      if (k === 'Equal' || k === 'NumpadAdd') { e.preventDefault(); this._zoomBy(1 / 1.24); return true; }
      if (k === 'Minus' || k === 'NumpadSubtract') { e.preventDefault(); this._zoomBy(1.24); return true; }
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) {
      this.panKeys[k] = true;
      return true;
    }
    return false;
  }

  handleKeyUp(e) {
    delete this.panKeys[e.code];
  }

  _minDistForFocus() {
    const vs = this._getViewSys();
    if (this.originMode === 'surface' && this._isCurrentSys() && this.level === 0) return 1500;
    if (this.focusObjId === 'ship') return 180;
    if (vs.station && this.focusObjId === vs.station.id) return 16000;
    if (vs.extraStations?.some((s) => s.id === this.focusObjId)) return 16000;
    if (vs.abandonedStation && this.focusObjId === vs.abandonedStation.id) return 16000;
    if (vs.blackHole && this.focusObjId === vs.blackHole.id) return 62000;
    if (vs.venator && this.focusObjId === vs.venator.id) return 16000;
    const pl = vs.planets.find((p) => p.id === this.focusObjId);
    if (pl) return Math.max(pl.radius * 2.1, 8800);
    return 18000;
  }

  _zoomBy(factor) {
    const prev = this.targetDist;
    const isCur = this._isCurrentSys();
    const vs = this._getViewSys();
    const minD = this.originMode === 'surface' && isCur && (this.focusObjId === this.app.activePlanet?.id || this.focusObjId === 'ship')
      ? 1500
      : this._minDistForFocus();
    let next = clamp(prev * factor, minD, LEVEL_RANGES.GALAXY_MAX);

    // Seamless handoff between Surface (L0) and Space Orbit (L1) around active planet
    if (this.originMode === 'surface' && isCur && this.app.activePlanet) {
      if (prev <= LEVEL_RANGES.SURFACE_MAX && next > LEVEL_RANGES.SURFACE_MAX) {
        this.targetFocus = [...this.app.activePlanet.pos];
        this.focus = [...this.app.activePlanet.pos];
        this.focusObjId = this.app.activePlanet.id;
        next = Math.max(next, 21000);
      } else if (prev > LEVEL_RANGES.SURFACE_MAX && next <= LEVEL_RANGES.SURFACE_MAX) {
        if (this.focusObjId === this.app.activePlanet.id || this.focusObjId === 'ship') {
          this.targetFocus = [...this.app.ship.pos];
          this.focus = [...this.app.ship.pos];
          this.focusObjId = this.app.activePlanet.id;
          next = Math.min(next, 12500);
        } else {
          next = Math.max(next, 16000);
        }
      }
    }

    // Seamless handoff into Level 3 Galaxy view AND diving into ANY focused star system!
    const viewSysPos = vs.galaxyPos || [0, 0, 0];
    if (prev <= LEVEL_RANGES.GALAXY_MIN && next > LEVEL_RANGES.GALAXY_MIN) {
      this.targetFocus = [0, 0, 0]; // Center galaxy view around Supermassive Black Hole «Тейя»!
      this.focus = [...viewSysPos];
      this.focusObjId = `sys_${vs.id}`;
      next = Math.max(next, 24000000);
    } else if (prev > LEVEL_RANGES.GALAXY_MIN && next <= LEVEL_RANGES.GALAXY_MIN) {
      const targetSysId = this.focusObjId?.startsWith('sys_') ? this.focusObjId.slice(4) : this.previewSysId;
      if (SYSTEMS[targetSysId]) {
        this.previewSysId = targetSysId;
        const nextVs = this._getViewSys();
        this.app.renderer.ensureSystemAssets?.(nextVs);
        this.targetFocus = [0, 0, 0];
        this.focus = [0, 0, 0];
        this.focusObjId = nextVs.star?.id || nextVs.blackHole?.id || 'star';
        this._syncSystemTabs();
        this._syncCard();
        next = Math.min(next, nextVs.isBlackHoleSector ? 350000 : 3250000);
      } else {
        next = Math.max(next, LEVEL_RANGES.GALAXY_MIN + 250000);
      }
    }

    this.targetDist = next;
  }

  jumpToLevel(lv) {
    const app = this.app;
    const vs = this._getViewSys();
    if (window.ESUI) window.ESUI.playSound('tab');
    if (lv === 0) {
      if (this.originMode !== 'surface') {
        app.ui.showToast('УРОВЕНЬ ПОВЕРХНОСТИ ДОСТУПЕН ТОЛЬКО В АТМОСФЕРЕ ПЛАНЕТЫ', 2.2);
        return;
      }
      this.previewSysId = app.sys.id;
      this.focusObjId = app.activePlanet?.id || 'ship';
      this.targetFocus = [...app.ship.pos];
      this.focus = [...app.ship.pos];
      this.targetDist = 3400;
      this.targetElev = 0.96;
      this._syncSystemTabs();
    } else if (lv === 1) {
      const target = (this.selected && this.selected.kind !== 'system' && this.selected.kind !== 'uncharted')
        ? this.selected
        : (this.originMode === 'surface' && this._isCurrentSys() && app.activePlanet
          ? this._findObjectById(app.activePlanet.id)
          : (this._findObjectById(vs.planets[0]?.id) || this._findObjectById(vs.abandonedStation?.id) || this._findObjectById(vs.blackHole?.id)));
      if (target) {
        this._focusAndInspect(target);
      } else {
        this.focusMyShip();
      }
    } else if (lv === 2) {
      this.focusObjId = vs.star?.id || vs.blackHole?.id || 'star';
      this.targetFocus = [0, 0, 0];
      if (this.dist > LEVEL_RANGES.GALAXY_MIN || this.level === 0) this.focus = [0, 0, 0];
      this.targetDist = vs.isBlackHoleSector ? 350000 : 2850000;
      this.targetElev = vs.isBlackHoleSector ? 0.56 : 0.78;
    } else if (lv === 3) {
      this.focusObjId = 'sys_theia';
      this.targetFocus = [0, 0, 0];
      this.focus = [0, 0, 0];
      this.targetDist = 36000000;
      this.targetElev = 0.72;
    }
  }

  focusMyShip() {
    const app = this.app;
    if (window.ESUI) window.ESUI.playSound('tab');
    const switchedSys = this.previewSysId !== app.sys.id;
    this.previewSysId = app.sys.id;
    if (this.originMode === 'surface') {
      this.focusObjId = 'ship';
      this.targetFocus = [...app.ship.pos];
      if (this.level !== 0 || switchedSys) this.focus = [...app.ship.pos];
      this.targetDist = 2800;
      this.targetElev = 0.92;
    } else {
      const wasGal = this.targetDist > LEVEL_RANGES.GALAXY_MIN;
      this.focusObjId = 'ship';
      this.targetFocus = [...app.ship.pos];
      if (wasGal || switchedSys) this.focus = [...app.ship.pos];
      this.targetDist = 2400;
      this.targetElev = 0.45;
      this.selected = {
        kind: 'ship', id: 'ship', name: 'ВАШ ИСТРЕБИТЕЛЬ',
        sub: app.getActiveShipStats().name, pos: app.ship.pos, obj: app.ship,
      };
    }
    this._syncSystemTabs();
    this._syncCard();
  }

  _ensurePreviewGlb(item) {
    if (!item || !this.app.renderer?.ensureLazyGlb) return;
    if (item.kind === 'station') {
      const k = item.obj?.glbKey || (item.obj?.useGangutHub ? 'gangutHub' : null);
      if (k && k !== 'gangutHub') this.app.renderer.ensureLazyGlb(k);
    } else if (item.kind === 'abandonedStation') {
      this.app.renderer.ensureLazyGlb('stationOuter');
    } else if (item.kind === 'airport') {
      this.app.renderer.ensureLazyGlb('stationNimbus');
    } else if (item.kind === 'venator') {
      this.app.renderer.ensureLazyGlb('venatorDestroyer');
    } else if (item.kind === 'blackhole') {
      this.app.renderer.ensureLazyGlb('theiaBlackHole');
    }
  }

  _focusAndInspect(item) {
    if (!item) return;
    const wasGal = this.targetDist > LEVEL_RANGES.GALAXY_MIN;
    const wasSurf = this.originMode === 'surface' && this._isCurrentSys() && this.targetDist <= LEVEL_RANGES.SURFACE_MAX;
    this.selected = item;
    this._ensurePreviewGlb(item);
    if (item.kind === 'uncharted') {
      this.focusObjId = item.id;
      this.targetFocus = [...item.pos];
      this._syncCard();
      return;
    }
    if (item.kind === 'system') {
      // Double-click or Inspect on a star system in Galaxy View opens a LIVE 3D preview of that system!
      this.previewSystem(item.sysId);
      return;
    }
    this.focusObjId = item.id;
    this.targetFocus = [...item.pos];
    if (wasGal || wasSurf) this.focus = [...item.pos];
    if (item.kind === 'planet') {
      this.targetDist = Math.max(item.obj.radius * 3.8, 18500);
      this.targetElev = 0.32;
    } else if (item.kind === 'station' || item.kind === 'abandonedStation') {
      this.targetDist = 24000;
      this.targetElev = 0.36;
    } else if (item.kind === 'blackhole') {
      this.targetDist = 140000;
      this.targetElev = 0.30;
    } else if (item.kind === 'venator') {
      this.targetDist = 26000;
      this.targetElev = 0.32;
    } else if (item.kind === 'ship') {
      this.targetDist = 420;
      this.targetElev = 0.32;
    } else if (item.kind === 'star') {
      this.targetDist = Math.max(item.obj.dangerRadius * 2.1, 240000);
      this.targetElev = 0.40;
    } else {
      this.targetDist = 22000;
      this.targetElev = 0.42;
    }
    this._syncCard();
  }

  // Exact camera-basis-aligned XZ pan axes (Fixes inverted A/D: cross(Y, fwd) = [-cos(azim), 0, +sin(azim)]!)
  _getPanAxes() {
    const ca = Math.cos(this.azim), sa = Math.sin(this.azim);
    return {
      right: [-ca, 0, sa],
      fwd: [-sa, 0, -ca],
    };
  }

  _panScreen(dx, dy) {
    const panSpeed = this.dist * 0.0014;
    const { right, fwd } = this._getPanAxes();
    this.focusObjId = null;
    this.targetFocus = add(
      this.targetFocus,
      add(mul(right, -dx * panSpeed), mul(fwd, dy * panSpeed)),
    );
    this._clampPanFocus();
  }

  _clampPanFocus() {
    if (this.level === 3) {
      const r = len(this.targetFocus);
      if (r > 29000000) this.targetFocus = mul(unit(this.targetFocus), 29000000);
    } else if (this.level === 0) {
      const rel = sub(this.targetFocus, this.app.ship.pos);
      const r = Math.hypot(rel[0], rel[2]);
      if (r > 6000) {
        const s = 6000 / r;
        this.targetFocus = [this.app.ship.pos[0] + rel[0] * s, this.app.ship.pos[1], this.app.ship.pos[2] + rel[2] * s];
      }
    } else {
      const r = Math.hypot(this.targetFocus[0], this.targetFocus[2]);
      if (r > 2800000) {
        const s = 2800000 / r;
        this.targetFocus = [this.targetFocus[0] * s, clamp(this.targetFocus[1], -240000, 240000), this.targetFocus[2] * s];
      }
    }
  }

  _findObjectById(id) {
    if (!id) return null;
    const app = this.app;
    const sys = this._getViewSys();
    const isCur = this._isCurrentSys();
    if (id === 'ship' && isCur) {
      const shipWorld = this.originMode === 'surface' && this.level !== 0 && app.activePlanet ? app.activePlanet.pos : app.ship.pos;
      return { kind: 'ship', id: 'ship', name: 'ВАШ КОРАБЛЬ', sub: app.getActiveShipStats().name, pos: shipWorld, obj: app.ship };
    }
    if (sys.star && id === sys.star.id) {
      return { kind: 'star', id: sys.star.id, name: sys.star.name, sub: sys.star.subtitle, pos: sys.star.pos, obj: sys.star };
    }
    if (sys.blackHole && id === sys.blackHole.id) {
      return { kind: 'blackhole', id: sys.blackHole.id, name: sys.blackHole.name, sub: sys.blackHole.subtitle, pos: sys.blackHole.pos, obj: sys.blackHole };
    }
    if (sys.venator && id === sys.venator.id) {
      return { kind: 'venator', id: sys.venator.id, name: sys.venator.name, sub: sys.venator.subtitle, pos: sys.venator.pos, obj: sys.venator };
    }
    if (sys.station && id === sys.station.id) {
      return { kind: 'station', id: sys.station.id, name: sys.station.name, sub: sys.station.subtitle, pos: sys.station.pos, obj: sys.station };
    }
    const exSt = (sys.extraStations || []).find((s) => s.id === id);
    if (exSt) {
      return { kind: 'station', id: exSt.id, name: exSt.name, sub: exSt.subtitle, pos: exSt.pos, obj: exSt };
    }
    if (sys.abandonedStation && id === sys.abandonedStation.id) {
      return {
        kind: 'abandonedStation',
        id: sys.abandonedStation.id,
        name: sys.abandonedStation.name,
        sub: sys.abandonedStation.subtitle,
        pos: sys.abandonedStation.pos,
        obj: { ...sys.abandonedStation, glbKey: 'abandonedStationParts' },
      };
    }
    const pl = sys.planets.find((p) => p.id === id);
    if (pl) {
      return { kind: 'planet', id: pl.id, name: pl.name, sub: pl.type, pos: pl.pos, obj: pl };
    }
    if (isCur) {
      const bb = app.blackBoxes.find((b) => b.id === id);
      if (bb) {
        return { kind: 'signal', id: bb.id, name: bb.name, sub: 'ЧЁРНЫЙ ЯЩИК · СИГНАЛ [V]', pos: bb.pos, obj: bb };
      }
      if (app.airPort && id === app.airPort.id) {
        return { kind: 'airport', id: app.airPort.id, name: app.airPort.name, sub: 'ВОЗДУШНЫЙ ПОРТ', pos: app.airPort.pos, obj: app.airPort };
      }
      const buoy = app.aeroBuoys.find((b) => b.id === id);
      if (buoy) {
        return { kind: 'buoy', id: buoy.id, name: buoy.name, sub: 'АЭРОЗОНД', pos: buoy.pos, obj: buoy };
      }
    }
    if (id.startsWith('sys_')) {
      const sId = id.slice(4);
      const s = SYSTEMS[sId];
      if (s) return { kind: 'system', id, sysId: sId, name: s.name, sub: s.subtitle, pos: s.galaxyPos || [0, 0, 0], obj: s };
    }
    if (id.startsWith('unch_')) {
      const uId = id.slice(5);
      const u = UNCHARTED_SYSTEMS.find((x) => x.id === uId);
      if (u) return { kind: 'uncharted', id, name: u.name, sub: 'НЕИЗВЕДАННЫЙ СЕКТОР', pos: u.galaxyPos, obj: u };
    }
    return null;
  }

  step(dt) {
    if (!this.active) return;
    const app = this.app;

    // 1. GTA V ease-in-out open / close transition
    if (this.phase === 'opening') {
      this.trans = Math.min(1, this.trans + dt / this.openDuration);
      if (this.trans >= 1) this.phase = 'open';
    } else if (this.phase === 'closing') {
      this.trans = Math.max(0, this.trans - dt / this.closeDuration);
      if (this.trans <= 0) {
        const act = this.pendingAction;
        this.pendingAction = null;
        this.closeImmediate();
        app.audio.setPaused(false);
        app.lastFrame = 0;
        if (act) act();
        return;
      }
    }

    // 2. WASD / Arrow smooth panning (exact camera-aligned screen-right & screen-forward!)
    const panR = (this.panKeys.KeyD || this.panKeys.ArrowRight ? 1 : 0) - (this.panKeys.KeyA || this.panKeys.ArrowLeft ? 1 : 0);
    const panF = (this.panKeys.KeyW || this.panKeys.ArrowUp ? 1 : 0) - (this.panKeys.KeyS || this.panKeys.ArrowDown ? 1 : 0);
    if (panR !== 0 || panF !== 0) {
      const spd = this.dist * 0.95 * dt;
      const { right, fwd } = this._getPanAxes();
      this.focusObjId = null;
      this.targetFocus = add(this.targetFocus, add(mul(right, panR * spd), mul(fwd, panF * spd)));
      this._clampPanFocus();
    }

    // 3. Smooth damping of orbit camera
    this.dist = damp(this.dist, this.targetDist, 9.5, dt);
    this.azim = damp(this.azim, this.targetAzim, 12.0, dt);
    this.elev = damp(this.elev, this.targetElev, 12.0, dt);
    this.focus = [
      damp(this.focus[0], this.targetFocus[0], 9.0, dt),
      damp(this.focus[1], this.targetFocus[1], 9.0, dt),
      damp(this.focus[2], this.targetFocus[2], 9.0, dt),
    ];

    // 4. Determine active zoom level (0 = Surface, 1 = Orbit, 2 = System, 3 = Galaxy)
    const isCur = this._isCurrentSys();
    const viewSys = this._getViewSys();
    const inSurface = this.originMode === 'surface' && isCur && this.dist <= LEVEL_RANGES.SURFACE_MAX;
    const targetGal = this.dist > LEVEL_RANGES.GALAXY_MIN ? 1 : 0;
    this.galaxyMode = damp(this.galaxyMode, targetGal, 5.5, dt);

    if (inSurface) this.level = 0;
    else if (this.dist > LEVEL_RANGES.GALAXY_MIN) this.level = 3;
    else if (this.dist > LEVEL_RANGES.ORBIT_MAX) this.level = 2;
    else this.level = 1;

    // Smooth cloud veil pulse only right around the Surface <-> Orbit handoff boundary
    let targetVeil = 0;
    if (this.originMode === 'surface' && isCur) {
      const dBound = Math.abs(this.dist - LEVEL_RANGES.SURFACE_MAX);
      if (dBound < 3800) targetVeil = (1 - dBound / 3800) * 0.86;
    }
    this.mapCloudVeil = damp(this.mapCloudVeil, targetVeil, 7.0, dt);

    // 5. Compute orbit camera pose & blend smoothly with flightCam during open/close!
    const ce = Math.cos(this.elev), se = Math.sin(this.elev);
    const ca = Math.cos(this.azim), sa = Math.sin(this.azim);
    const orbitPos = [
      this.focus[0] + sa * ce * this.dist,
      this.focus[1] + se * this.dist,
      this.focus[2] + ca * ce * this.dist,
    ];
    const orbitBasis = lookBasis(sub(this.focus, orbitPos), Y_AXIS);
    const orbitQ = basisToQ(orbitBasis);

    const t = ease(this.trans);
    const sameRenderMode = isCur && ((inSurface && this.originMode === 'surface') || (!inSurface && this.originMode === 'space'));
    if (this.flightCam && sameRenderMode && t < 0.999) {
      app.cam.pos = lerp3(this.flightCam.pos, orbitPos, t);
      app.cam.basis = qToBasis(qSlerp(this.flightCam.q, orbitQ, t));
      app.cam.focal = mix(this.flightCam.focal, 0.78, t);
      app.cam.cy = mix(this.flightCam.cy, 0.5, t);
    } else {
      app.cam.pos = orbitPos;
      app.cam.basis = orbitBasis;
      app.cam.focal = 0.78;
      app.cam.cy = 0.5;
    }
    app.cam.isCockpit = false;
    app.cam.showShip = isCur && (inSurface || (this.level <= 1 && this.dist < 18000)) && this.galaxyMode < 0.35;

    // Fade overlay UI smoothly with GTA transition
    const ov = $('map3dOverlay');
    if (ov) ov.style.opacity = String(clamp(t * 1.25, 0, 1).toFixed(3));

    // Render live 3D scene of the ACTIVE or PREVIEWED star system!
    app.renderer.renderScene({
      cam: app.cam,
      sys: viewSys,
      time: app.time,
      mode: inSurface ? 'surface' : 'space',
      activePlanet: inSurface ? app.activePlanet : null,
      planetData: inSurface ? app.planetData : null,
      atmoBlend: 0,
      cloudVeil: this.mapCloudVeil,
      reentryHeat: 0,
      solarHeat: 0,
      spaceFade: inSurface ? clamp((this.dist - 6000) / 9000, 0, 1) : 0,
      swarmGlitch: 0,
      stormLightning: inSurface ? app.stormLightning : 0,
      warpCharge: 0,
      warpAmount: 0,
      warpExit: 0,
      flash: 0,
      damageFlash: 0,
      ship: app.ship,
      shipAlive: app.shipAlive,
      shipModelId: app.getSelectedShipId(),
      isMap3d: true,
      galaxyMode: this.galaxyMode,
      skyPlanets: inSurface ? app.getAlignedSkyPlanets() : [],
      surfaceBlasts: [],
      drones: isCur && (inSurface || this.level <= 1) ? app.drones : [],
      npcs: isCur && this.level <= 1 ? app.npcs : [],
      boss: isCur && this.level <= 2 ? app.boss : null,
      aeroBuoys: inSurface ? app.aeroBuoys : [],
      airPort: inSurface ? app.airPort : null,
      blackBoxes: isCur && this.level <= 2 ? app.blackBoxes : [],
      asteroids: isCur && this.level <= 1 ? app.asteroids : [],
      spaceClouds: isCur && this.level <= 1 ? app.spaceClouds : [],
      abandonedDebris: isCur && this.level <= 1 ? app.abandonedDebris : [],
      debris: [],
      projectiles: [],
      missiles: [],
      particles: [],
      ionTrails: [[], []],
      speedLines: [],
    });

    this._renderOverlayVectorAndMarkers(inSurface);
    this._syncScaleHud();
    if (this.selected && this.previewRenderer) {
      this.previewRenderer.render(this.selected, app, app.time);
    }
  }

  // Exact near-plane frustum segment clipping (z <= 0.5) so 3D lines NEVER streak backwards!
  _projectClippedSegment(pA, pB, vw, vh) {
    const cam = this.app.cam;
    const rA = sub(pA, cam.pos);
    const rB = sub(pB, cam.pos);
    let ax = dot(rA, cam.basis[0]), ay = dot(rA, cam.basis[1]), az = dot(rA, cam.basis[2]);
    let bx = dot(rB, cam.basis[0]), by = dot(rB, cam.basis[1]), bz = dot(rB, cam.basis[2]);
    const nearZ = 0.5;
    if (az <= nearZ && bz <= nearZ) return null;
    if (az < nearZ) {
      const f = (nearZ - az) / (bz - az);
      ax += (bx - ax) * f; ay += (by - ay) * f; az = nearZ;
    } else if (bz < nearZ) {
      const f = (nearZ - bz) / (az - bz);
      bx += (ax - bx) * f; by += (ay - by) * f; bz = nearZ;
    }
    const kA = (vh * cam.focal) / az;
    const kB = (vh * cam.focal) / bz;
    return [
      vw * 0.5 + ax * kA, vh * cam.cy - ay * kA,
      vw * 0.5 + bx * kB, vh * cam.cy - by * kB,
    ];
  }

  _polylinePath(pts, closed, vw, vh) {
    const segs = [];
    const n = pts.length;
    const count = closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const s = this._projectClippedSegment(pts[i], pts[(i + 1) % n], vw, vh);
      if (!s) continue;
      if (Math.abs(s[0]) > vw * 4 && Math.abs(s[2]) > vw * 4) continue;
      if (Math.abs(s[1]) > vh * 4 && Math.abs(s[3]) > vh * 4) continue;
      segs.push(`M${s[0].toFixed(1)},${s[1].toFixed(1)}L${s[2].toFixed(1)},${s[3].toFixed(1)}`);
    }
    return segs.join('');
  }

  // Build curved 3D waypoint trajectory that smoothly bows around Star dangerRadius if obstructed!
  _buildCoursePoints(startPos, endPos) {
    const star = this.app.sys.star;
    if (!star) return [startPos, endPos];
    const safeR = star.dangerRadius + 24000;
    const ab = sub(endPos, startPos);
    const abLen = len(ab);
    if (abLen < 10) return [startPos, endPos];
    const dir = mul(ab, 1 / abLen);
    const toStar = sub(star.pos, startPos);
    const proj = clamp(dot(toStar, dir), 0, abLen);
    const closest = add(startPos, mul(dir, proj));
    const offset = sub(closest, star.pos);
    const dOff = len(offset);

    if (dOff >= safeR || proj <= 10 || proj >= abLen - 10) {
      return [startPos, endPos];
    }

    // Star intersects straight line: bend cleanly into a smooth 3D quadratic Bezier arc!
    let outDir = dOff > 1 ? unit(offset) : unit(cross(dir, Y_AXIS));
    if (len(outDir) < 0.1) outDir = X_AXIS;
    const ctrl = add(star.pos, mul(outDir, safeR * 1.48));
    const pts = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      pts.push([
        omt * omt * startPos[0] + 2 * omt * t * ctrl[0] + t * t * endPos[0],
        omt * omt * startPos[1] + 2 * omt * t * ctrl[1] + t * t * endPos[1],
        omt * omt * startPos[2] + 2 * omt * t * ctrl[2] + t * t * endPos[2],
      ]);
    }
    return pts;
  }

  _renderOverlayVectorAndMarkers(inSurface) {
    const app = this.app;
    const sys = this._getViewSys();
    const isCur = this._isCurrentSys();
    const svg = $('map3dSvg');
    const markersEl = $('map3dMarkers');
    if (!svg || !markersEl) return;

    const vw = window.innerWidth, vh = window.innerHeight;
    svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    const paths = [];
    const nodes = [];

    const projPt = (worldPos) => app.renderer.projectToScreen(sub(worldPos, app.cam.pos), app.cam, vw, vh);

    if (this.galaxyMode > 0.45) {
      // -------------------------------------------------------------------
      // LEVEL 3: 3D INTERSTELLAR GALAXY MAP (Central Black Hole + 10x Circular Orbits + 21 Uncharted (?) Systems!)
      // -------------------------------------------------------------------
      const sysList = Object.values(SYSTEMS);

      // 1. Huge circular galactic orbits around Central Black Hole «Тейя» [0, 0, 0]
      for (const s of sysList) {
        if (!s.galacticOrbitR) continue;
        const rG = s.galacticOrbitR;
        const gy = (s.galaxyPos && s.galaxyPos[1]) || 0;
        const pts = [];
        for (let i = 0; i < 72; i++) {
          const a = (i / 72) * TAU;
          pts.push([Math.cos(a) * rG, gy, Math.sin(a) * rG]);
        }
        const oPath = this._polylinePath(pts, true, vw, vh);
        if (oPath) {
          paths.push(`<path d="${oPath}" fill="none" stroke="rgba(243,201,91,0.16)" stroke-width="1.0" stroke-dasharray="4 8"/>`);
        }
      }

      // 2. Interstellar hyperjump corridors ONLY between charted playable sectors
      const drawn = new Set();
      for (const s of sysList) {
        const pA = s.galaxyPos || [0, 0, 0];
        for (const linkId of (s.links || [])) {
          const key = [s.id, linkId].sort().join(':');
          if (drawn.has(key)) continue;
          drawn.add(key);
          const other = SYSTEMS[linkId];
          if (!other) continue;
          const pB = other.galaxyPos || [0, 0, 0];
          const isFromCur = s.id === app.sys.id || linkId === app.sys.id;
          const isBhLink = s.isBlackHoleSector || other.isBlackHoleSector;
          const dPath = this._polylinePath([pA, pB], false, vw, vh);
          if (dPath) {
            const stroke = isBhLink
              ? (isFromCur ? 'rgba(255,176,66,0.72)' : 'rgba(255,164,58,0.30)')
              : (isFromCur ? 'rgba(114,214,232,0.68)' : 'rgba(170,210,235,0.28)');
            paths.push(`<path d="${dPath}" fill="none" stroke="${stroke}" stroke-width="${isFromCur ? 1.8 : 1.1}" stroke-dasharray="6 6"/>`);
          }
        }
      }

      // 3. Playable Charted Star Systems + Central Supermassive Black Hole «Тейя»
      for (const s of sysList) {
        const pos = s.galaxyPos || [0, 0, 0];
        const p = projPt(pos);
        if (!p.visible || p.x < -40 || p.x > vw + 40 || p.y < -40 || p.y > vh + 40) continue;
        const isCurSys = s.id === app.sys.id;
        const isSel = this.selected?.id === `sys_${s.id}`;
        const starCol = s.isBlackHoleSector
          ? '#ff9d2e'
          : (s.star ? `rgb(${s.star.color.map((c) => Math.round(c * 255)).join(',')})` : '#f3c95b');
        nodes.push({
          id: `sys_${s.id}`,
          kind: 'system',
          cls: `system ${s.isBlackHoleSector ? 'blackhole' : ''} ${isCurSys ? 'current' : ''} ${isSel ? 'selected' : ''}`,
          x: p.x,
          y: p.y,
          color: starCol,
          title: s.name,
          sub: isCurSys
            ? 'ТЕКУЩИЙ СЕКТОР'
            : (s.isBlackHoleSector
              ? 'СВЕРХМАССИВНАЯ ЧЁРНАЯ ДЫРА'
              : (s.abandonedStation ? 'ЗАБРОШЕННЫЙ СЕКТОР · РУИНЫ' : `${s.planets.length} ОРБИТ · ${s.threat}`)),
        });
      }

      // 4. 21 Static Uncharted Galactic Systems (Black Circle (?) — zero routes, pure galactic scale!)
      for (const u of UNCHARTED_SYSTEMS) {
        const p = projPt(u.galaxyPos);
        if (!p.visible || p.x < -30 || p.x > vw + 30 || p.y < -30 || p.y > vh + 30) continue;
        const isSel = this.selected?.id === `unch_${u.id}`;
        nodes.push({
          id: `unch_${u.id}`,
          kind: 'uncharted',
          cls: `uncharted ${isSel ? 'selected' : ''}`,
          x: p.x,
          y: p.y,
          dotText: '?',
          title: u.name,
          sub: '',
        });
      }
    } else if (inSurface) {
      // -------------------------------------------------------------------
      // LEVEL 0: LIVE 3D PLANET SURFACE MAP
      // -------------------------------------------------------------------
      // Subtle local 1km radar ring around player ship on planet surface
      const ringPts = [];
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * TAU;
        ringPts.push([app.ship.pos[0] + Math.cos(a) * 1100, app.ship.pos[1], app.ship.pos[2] + Math.sin(a) * 1100]);
      }
      const rPath = this._polylinePath(ringPts, true, vw, vh);
      if (rPath) {
        paths.push(`<path d="${rPath}" fill="none" stroke="rgba(114,214,232,0.34)" stroke-width="1.2" stroke-dasharray="4 6"/>`);
      }

      const sp = projPt(app.ship.pos);
      if (sp.visible) {
        nodes.push({
          id: 'ship', kind: 'ship', cls: 'ship selected',
          x: sp.x, y: sp.y, title: 'ВЫ', sub: `ВЫС ${Math.max(0, Math.round(app.ship.altitude))} М`,
        });
      }
      if (app.airPort) {
        const rel = app.wrapSurfaceRel(app.airPort.pos);
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible) {
          nodes.push({
            id: app.airPort.id, kind: 'airport', cls: 'station',
            x: p.x, y: p.y, title: app.airPort.name, sub: formatDist(len(rel)),
          });
        }
      }
      for (const b of app.aeroBuoys) {
        const rel = app.wrapSurfaceRel(b.pos);
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible) {
          nodes.push({
            id: b.id, kind: 'buoy', cls: b.scanned ? 'ally' : 'signal',
            x: p.x, y: p.y, title: b.name, sub: b.scanned ? 'СНЯТО' : formatDist(len(rel)),
          });
        }
      }
    } else {
      // -------------------------------------------------------------------
      // LEVELS 1 & 2: ORBITAL CLOSE INSPECT + FULL HELIOCENTRIC SYSTEM VIEW
      // -------------------------------------------------------------------
      const star = sys.star;
      const orbitOpacity = this.level === 2 ? 0.30 : 0.14;

      // 1. Planet 3D orbital circles
      for (const pl of sys.planets) {
        const rOrbit = Math.hypot(pl.pos[0], pl.pos[2]);
        const py = pl.pos[1];
        const pts = [];
        for (let i = 0; i < 64; i++) {
          const a = (i / 64) * TAU;
          pts.push([Math.cos(a) * rOrbit, py, Math.sin(a) * rOrbit]);
        }
        const dPath = this._polylinePath(pts, true, vw, vh);
        const isSel = this.selected?.id === pl.id;
        if (dPath) {
          paths.push(`<path d="${dPath}" fill="none" stroke="${isSel ? 'rgba(243,201,91,0.58)' : `rgba(176,218,236,${orbitOpacity})`}" stroke-width="${isSel ? 1.4 : 1.0}"/>`);
        }
      }

      // 2. Red dashed Star lethal corona OR Black Hole 2-tier Gravity Boundary (75 СВ.Л. warn / 48 СВ.Л. auto-turnback!)
      const hazardCenter = star || sys.blackHole;
      if (hazardCenter) {
        if (sys.blackHole && sys.blackHole.warnRadius) {
          const wPts = [];
          for (let i = 0; i < 64; i++) {
            const a = (i / 64) * TAU;
            wPts.push([hazardCenter.pos[0] + Math.cos(a) * sys.blackHole.warnRadius, hazardCenter.pos[1], hazardCenter.pos[2] + Math.sin(a) * sys.blackHole.warnRadius]);
          }
          const wPath = this._polylinePath(wPts, true, vw, vh);
          if (wPath) {
            paths.push(`<path d="${wPath}" fill="none" stroke="rgba(255,190,72,0.52)" stroke-width="1.2" stroke-dasharray="8 6"/>`);
          }
        }
        const dPts = [];
        for (let i = 0; i < 64; i++) {
          const a = (i / 64) * TAU;
          dPts.push([hazardCenter.pos[0] + Math.cos(a) * hazardCenter.dangerRadius, hazardCenter.pos[1], hazardCenter.pos[2] + Math.sin(a) * hazardCenter.dangerRadius]);
        }
        const dPath = this._polylinePath(dPts, true, vw, vh);
        if (dPath) {
          paths.push(`<path d="${dPath}" fill="none" stroke="rgba(240,101,67,0.82)" stroke-width="1.4" stroke-dasharray="6 5"/>`);
        }
      }

      // 3. Plotted 3D Course trajectory (current system only!)
      const wpObj = isCur ? this._findObjectById(app.waypointId) : null;
      if (wpObj && wpObj.pos && wpObj.kind !== 'system') {
        const shipWorld = this.originMode === 'surface' && app.activePlanet ? app.activePlanet.pos : app.ship.pos;
        const coursePts = this._buildCoursePoints(shipWorld, wpObj.pos);
        const cPath = this._polylinePath(coursePts, false, vw, vh);
        if (cPath) {
          paths.push(`<path d="${cPath}" fill="none" stroke="rgba(243,201,91,0.92)" stroke-width="1.8" stroke-dasharray="7 5"/>`);
        }
      }

      // 4. Decluttered 3D Markers (shows previewed system's planets, star & station!)
      const dimOthers = this.level === 1 && this.focusObjId;
      const pushNode = (id, kind, cls, pos, title, subText = '', color = '') => {
        const p = projPt(pos);
        if (!p.visible || p.x < -30 || p.x > vw + 30 || p.y < -30 || p.y > vh + 30) return;
        const isSel = this.selected?.id === id;
        const isWp = isCur && app.waypointId === id;
        const dimmed = dimOthers && this.focusObjId !== id && !isSel && !isWp;
        nodes.push({
          id, kind,
          cls: `${cls} ${isSel ? 'selected' : ''} ${isWp ? 'waypoint' : ''} ${dimmed ? 'dimmed' : ''}`,
          x: p.x, y: p.y, title, sub: subText, color,
        });
      };

      if (star) {
        pushNode(star.id, 'star', 'star', star.pos, star.name, 'ОПАСНАЯ КОРОНА');
      }
      if (sys.blackHole) {
        pushNode(sys.blackHole.id, 'blackhole', 'system blackhole', sys.blackHole.pos, sys.blackHole.name,
          isCur ? formatDist(len(sub(sys.blackHole.pos, app.ship.pos))) : 'ГРАВИ-ПРЕДЕЛ 48 СВ.Л.');
      }
      if (sys.venator) {
        pushNode(sys.venator.id, 'venator', 'station', sys.venator.pos, sys.venator.name,
          isCur ? formatDist(len(sub(sys.venator.pos, app.ship.pos))) : 'НАБЛЮДАТЕЛЬНЫЙ КРЕЙСЕР');
      }
      if (sys.station) {
        pushNode(sys.station.id, 'station', 'station', sys.station.pos, sys.station.name,
          isCur ? formatDist(len(sub(sys.station.pos, app.ship.pos))) : 'ОРБИТАЛЬНЫЙ ДОК');
      }
      for (const exSt of (sys.extraStations || [])) {
        pushNode(exSt.id, 'station', 'station', exSt.pos, exSt.name,
          isCur ? formatDist(len(sub(exSt.pos, app.ship.pos))) : 'ОРБИТАЛЬНЫЙ РЕЛЕ');
      }
      if (sys.abandonedStation) {
        const ab = sys.abandonedStation;
        pushNode(ab.id, 'abandonedStation', 'signal', ab.pos, ab.name,
          isCur ? formatDist(len(sub(ab.pos, app.ship.pos))) : 'РУИНЫ СТАНЦИИ');
      }
      for (const pl of sys.planets) {
        const d = !isCur
          ? pl.sectorTag || pl.type
          : (this.originMode === 'surface' && app.activePlanet?.id === pl.id
            ? 'В АТМОСФЕРЕ'
            : formatDist(Math.max(0, len(sub(pl.pos, app.ship.pos)) - pl.radius)));
        pushNode(pl.id, 'planet', 'planet', pl.pos, pl.name, d);
      }
      if (isCur) {
        for (const bb of app.blackBoxes) {
          if (bb.scanned) continue;
          pushNode(bb.id, 'signal', 'signal', bb.pos, 'СИГНАЛ', formatDist(len(sub(bb.pos, app.ship.pos))));
        }
        const shipWorld = this.originMode === 'surface' && app.activePlanet ? app.activePlanet.pos : app.ship.pos;
        pushNode('ship', 'ship', 'ship', shipWorld, 'ВАШ КОРАБЛЬ', this.originMode === 'surface' ? 'НА ПЛАНЕТЕ' : 'В КОСМОСЕ');
      }
    }

    svg.innerHTML = paths.join('');

    // Persistent DOM Node Pooling (NEVER destroys buttons at 60 Hz -> 1-click & double-click ALWAYS land!)
    this._reconcileMarkerNodes(markersEl, nodes);
  }

  _clearMarkerNodes() {
    const markersEl = $('map3dMarkers');
    if (markersEl) markersEl.innerHTML = '';
    this._nodeEls.clear();
  }

  _handleNodeClick(id, isNativeDblClick = false) {
    const item = this._findObjectById(id);
    if (!item) return;
    const now = performance.now();
    if (isNativeDblClick) {
      if (now - this._lastInspectAt < 220) return;
      this._lastInspectAt = now;
      if (window.ESUI) window.ESUI.playSound('tab');
      this._focusAndInspect(item);
      return;
    }
    const isDouble = this._lastClickId === id && (now - this._lastClickAt) < 420;
    this._lastClickId = id;
    this._lastClickAt = now;
    if (window.ESUI) window.ESUI.playSound('click');
    this.selected = item;
    if (isDouble) {
      this._lastInspectAt = now;
      this._focusAndInspect(item);
    } else {
      this.focusObjId = item.id;
      this.targetFocus = [...item.pos];
      this._syncCard();
    }
  }

  _reconcileMarkerNodes(markersEl, nodes) {
    const activeIds = new Set();
    for (const n of nodes) activeIds.add(n.id);

    // Remove obsolete buttons cleanly
    for (const [id, rec] of this._nodeEls.entries()) {
      if (!activeIds.has(id)) {
        rec.btn.remove();
        this._nodeEls.delete(id);
      }
    }

    // Create or smoothly update persistent marker buttons in place!
    for (const n of nodes) {
      let rec = this._nodeEls.get(n.id);
      if (!rec) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.nodeId = n.id;
        const dotEl = document.createElement('span');
        dotEl.className = 'map3d-dot';
        const lblEl = document.createElement('span');
        lblEl.className = 'map3d-lbl';
        const subEl = document.createElement('span');
        subEl.className = 'map3d-sub';
        btn.append(dotEl, lblEl, subEl);
        btn.addEventListener('pointerdown', (e) => e.stopPropagation());
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._handleNodeClick(n.id, false);
        });
        btn.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this._handleNodeClick(n.id, true);
        });
        markersEl.appendChild(btn);
        rec = { btn, dotEl, lblEl, subEl, lastCls: '', lastTitle: '', lastSub: '', lastDot: '', lastCol: '' };
        this._nodeEls.set(n.id, rec);
      }

      const fullCls = `map3d-node ${n.cls}`;
      if (rec.lastCls !== fullCls) {
        rec.btn.className = fullCls;
        rec.lastCls = fullCls;
      }
      rec.btn.style.left = `${n.x.toFixed(1)}px`;
      rec.btn.style.top = `${n.y.toFixed(1)}px`;
      const col = n.color || '';
      if (rec.lastCol !== col) {
        if (col) rec.btn.style.setProperty('--node-col', col);
        else rec.btn.style.removeProperty('--node-col');
        rec.lastCol = col;
      }
      const dotTxt = n.dotText || '';
      if (rec.lastDot !== dotTxt) {
        rec.dotEl.textContent = dotTxt;
        rec.lastDot = dotTxt;
      }
      if (rec.lastTitle !== n.title) {
        rec.lblEl.textContent = n.title;
        rec.lastTitle = n.title;
      }
      const subTxt = n.sub || '';
      if (rec.lastSub !== subTxt) {
        rec.subEl.textContent = subTxt;
        rec.subEl.hidden = !subTxt;
        rec.lastSub = subTxt;
      }
    }
  }

  _syncScaleHud() {
    const distEl = $('map3dDist');
    if (distEl) {
      if (this.level === 3) {
        distEl.textContent = `${Math.round(this.dist / 1000)} СВ.Л.`;
      } else {
        distEl.textContent = formatDist(this.dist);
      }
    }
    const overlay = $('map3dOverlay');
    if (!overlay) return;
    for (const btn of overlay.querySelectorAll('[data-map-level]')) {
      const lv = Number(btn.dataset.mapLevel);
      btn.classList.toggle('active', lv === this.level);
      btn.disabled = lv === 0 && (this.originMode !== 'surface' || !this._isCurrentSys());
    }
  }

  _syncCard() {
    const card = $('map3dCard');
    if (!card) return;
    const sel = this.selected;
    if (!sel) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const app = this.app;
    const isCur = this._isCurrentSys();
    const viewSys = this._getViewSys();
    const inSpace = this.originMode === 'space';
    this._ensurePreviewGlb(sel);

    $('map3dCardTitle').textContent = sel.name;
    $('map3dCardType').textContent = sel.sub || '';

    const tagMap = {
      planet: '3D-ПЛАНЕТА · ВРАЩЕНИЕ',
      star: '3D-ЗВЕЗДА · СПЕКТР',
      blackhole: '3D-СИНГУЛЯРНОСТЬ · ГОРИЗОНТ',
      station: '3D-СТАНЦИЯ · ГОЛОСКАН',
      abandonedStation: '3D-РУИНЫ · 7 ФРАГМЕНТОВ',
      airport: '3D-ПОРТ · ГОЛОСКАН',
      venator: '3D-КРЕЙСЕР · ГОЛОСКАН',
      ship: '3D-ИСТРЕБИТЕЛЬ · ТЕЛЕМЕТРИЯ',
      system: sel.obj?.isBlackHoleSector ? '3D-СИНГУЛЯРНОСТЬ · ЯДРО' : '3D-ЗВЕЗДА · СЕКТОР',
      uncharted: 'СЕКТОР НЕ ИЗВЕДАН',
      signal: 'РАДИОСИГНАЛ · СКАНЕР',
    };
    const pvTag = $('map3dPreviewTag');
    if (pvTag) pvTag.textContent = tagMap[sel.kind] || '3D-СЕНСОР';

    let desc = '';
    let distStr = '';
    let lore = sel.obj?.lore || '';
    if (sel.kind === 'planet') {
      const pl = sel.obj;
      desc = pl.desc || '';
      if (!isCur) {
        distStr = `${viewSys.name} · ОРБИТА ${formatDist(pl.orbitR || len(pl.pos))}`;
      } else {
        const d = this.originMode === 'surface' && app.activePlanet?.id === pl.id
          ? 'В АТМОСФЕРЕ'
          : formatDist(Math.max(0, len(sub(pl.pos, app.ship.pos)) - pl.radius));
        distStr = `ДИСТАНЦИЯ: ${d}`;
      }
    } else if (sel.kind === 'station') {
      desc = `${sel.obj.subtitle}. 3D-док станции: смена корабля, ремонт, торговля и модули.`;
      distStr = isCur ? `ДИСТАНЦИЯ: ${formatDist(len(sub(sel.pos, app.ship.pos)))}` : `${viewSys.name} · ОРБИТАЛЬНЫЙ ДОК`;
    } else if (sel.kind === 'abandonedStation') {
      desc = `${sel.obj.subtitle}. Стыковочные узлы обесточены — докование невозможно, возможен подлёт и осмотр руин.`;
      distStr = isCur ? `ДИСТАНЦИЯ: ${formatDist(len(sub(sel.pos, app.ship.pos)))}` : `${viewSys.name} · ЗАБРОШЕННАЯ СТАНЦИЯ`;
    } else if (sel.kind === 'star') {
      desc = `${sel.obj.subtitle}. Радиус опасной короны: ${formatDist(sel.obj.dangerRadius)}.`;
      distStr = isCur
        ? `ДИСТАНЦИЯ: ${formatDist(Math.max(0, len(sub(sel.pos, app.ship.pos)) - sel.obj.radius))}`
        : `${viewSys.name} · ЦЕНТРАЛЬНАЯ ЗВЕЗДА`;
    } else if (sel.kind === 'blackhole') {
      desc = `${sel.obj.subtitle}. Зона предупреждения: 75 СВ.Л.; на 48 СВ.Л. ИИ перехватит управление для безопасного отворота.`;
      distStr = isCur
        ? `ДИСТАНЦИЯ: ${formatDist(len(sub(sel.pos, app.ship.pos)))}`
        : 'ГАЛАКТИЧЕСКОЕ ЯДРО · СИНГУЛЯРНОСТЬ';
    } else if (sel.kind === 'venator') {
      desc = `${sel.obj.subtitle}. Охраняет наблюдательный рубеж перед горизонтом событий «Тейи».`;
      distStr = isCur ? `ДИСТАНЦИЯ: ${formatDist(len(sub(sel.pos, app.ship.pos)))}` : 'КРЕЙСЕР НАБЛЮДЕНИЯ';
    } else if (sel.kind === 'uncharted') {
      desc = 'Неизведанный дальний сектор за пределами навигационной сети. Гипермаршруты и маяки отсутствуют.';
      lore = 'Сигналы дальней разведки обрываются на границе этого рукава — ни один автоматический зонд не вернул телеметрию.';
      distStr = 'НЕИЗВЕДАНО · МАРШРУТОВ НЕТ';
    } else if (sel.kind === 'system') {
      const s = sel.obj;
      const isCurSys = s.id === app.sys.id;
      desc = s.isBlackHoleSector
        ? `${s.subtitle} · Угроза: ${s.threat}. Гравитационная аномалия в центре галактики.`
        : `${s.subtitle} · Угроза: ${s.threat} · Планет: ${s.planets.length}.`;
      lore = s.blackHole?.lore || s.star?.lore || '';
      distStr = isCurSys ? 'ТЕКУЩИЙ СЕКТОР' : `ГИПЕРМАРШРУТ · ${Math.round(len(sub(s.galaxyPos || [0, 0, 0], app.sys.galaxyPos || [0, 0, 0])) / 1000)} СВ.Л.`;
    } else if (sel.kind === 'signal') {
      desc = 'Слабый радиомаяк чёрного ящика. Сблизьтесь и активируйте импульсный сканер [V].';
      lore = 'Бортовой самописец продолжает повторять зашифрованный пакет телеметрии каждые 11,4 секунды.';
      distStr = `ДИСТАНЦИЯ: ${formatDist(len(sub(sel.pos, app.ship.pos)))}`;
    } else {
      const st = app.getActiveShipStats();
      desc = `${st.name} · ${st.role}. ${st.desc}`;
      distStr = this.originMode === 'surface' ? `ВЫСОТА: ${Math.max(0, Math.round(app.ship.altitude))} М` : 'ОТКРЫТЫЙ КОСМОС';
    }

    $('map3dCardDesc').textContent = desc;
    $('map3dCardDist').textContent = distStr;
    const loreEl = $('map3dCardLore');
    if (loreEl) {
      loreEl.textContent = lore;
      loreEl.hidden = !lore;
    }
    if (this.previewRenderer) {
      this.previewRenderer.render(sel, app, app.time);
    }

    const btnCourse = $('map3dActCourse');
    const btnInspect = $('map3dActInspect');
    const btnCruise = $('map3dActCruise');
    const btnJump = $('map3dActJump');
    const hintEl = $('map3dCardHint');
    hintEl.textContent = '';

    const isUncharted = sel.kind === 'uncharted';
    const isSystemTarget = sel.kind === 'system';
    const isOtherSystemNode = isSystemTarget && sel.sysId !== app.sys.id;
    const isPreviewingOtherSys = !isCur;
    const isNavigableLocal = isCur && (sel.kind === 'planet' || sel.kind === 'station' || sel.kind === 'abandonedStation' || sel.kind === 'signal' || sel.kind === 'venator');

    btnCourse.hidden = isUncharted || !isNavigableLocal;
    if (isNavigableLocal) {
      const isWp = app.waypointId === sel.id;
      btnCourse.textContent = isWp ? 'СНЯТЬ КУРС' : 'ПРОЛОЖИТЬ КУРС';
    }

    btnInspect.hidden = isUncharted;
    btnInspect.textContent = isSystemTarget ? 'ОСМОТРЕТЬ СИСТЕМУ В 3D' : 'ОСМОТР ВБЛИЗИ';

    btnCruise.hidden = isUncharted || !(isCur && (sel.kind === 'planet' || sel.kind === 'station' || sel.kind === 'abandonedStation' || sel.kind === 'venator'));
    if (!btnCruise.hidden) {
      btnCruise.disabled = !inSpace;
      if (!inSpace) hintEl.textContent = 'Выйдите на орбиту для круиза';
    }

    const showJump = !isUncharted && (isOtherSystemNode || isPreviewingOtherSys);
    btnJump.hidden = !showJump;
    if (showJump) {
      const targetS = isOtherSystemNode ? SYSTEMS[sel.sysId] : viewSys;
      btnJump.textContent = `ГРАВИ-ПРЫЖОК → ${targetS?.name || 'СИСТЕМА'}`;
      btnJump.disabled = !inSpace;
      if (!inSpace) hintEl.textContent = 'Для прыжка выйдите на орбиту';
    }
    if (isUncharted) {
      hintEl.textContent = 'Маршруты к этому сектору не проложены';
    }
  }

  _actPlotCourse() {
    const sel = this.selected;
    if (!sel) return;
    if (window.ESUI) window.ESUI.playSound('click');
    if (this.app.waypointId === sel.id) {
      this.app.waypointId = null;
      this.app.ui.showToast('МАЯК КУРСА СНЯТ', 1.8);
    } else {
      this.app.waypointId = sel.id;
      this.app.ui.showToast(`КУРС ПРОЛОЖЕН → ${sel.name}`, 2.2);
    }
    this._syncCard();
  }

  _actCloseInspect() {
    if (!this.selected) return;
    if (window.ESUI) window.ESUI.playSound('tab');
    this._focusAndInspect(this.selected);
  }

  _actCruiseToTarget() {
    const sel = this.selected;
    if (!sel || this.originMode !== 'space') return;
    if (sel.kind !== 'planet' && sel.kind !== 'station' && sel.kind !== 'abandonedStation' && sel.kind !== 'venator') return;
    const app = this.app;
    if (window.ESUI) window.ESUI.playSound('click');
    app.waypointId = sel.id;
    const cruiseGoal = {
      id: sel.id,
      kind: sel.kind,
      name: sel.name,
      obj: sel.kind === 'venator'
        ? { ...sel.obj, dockRadius: sel.obj.dockRadius || 8500 }
        : (sel.kind === 'abandonedStation' ? { ...sel.obj, dockRadius: 6800, isAbandoned: true } : sel.obj),
      rad: sel.kind === 'planet' ? sel.obj.radius : 4200,
    };
    const triggerCruise = () => {
      if (typeof this.onTriggerCruise === 'function') {
        this.onTriggerCruise(cruiseGoal);
      } else {
        app.engageLockedCruise(cruiseGoal);
      }
    };
    if (!this._isCurrentSys() || this.galaxyMode > 0.35) {
      this.closeImmediate();
      app.audio.setPaused(false);
      app.lastFrame = 0;
      triggerCruise();
      return;
    }
    this.close(triggerCruise);
  }

  _actHyperjump() {
    const sel = this.selected;
    const targetSysId = (sel && sel.kind === 'system' && sel.sysId !== this.app.sys.id)
      ? sel.sysId
      : (!this._isCurrentSys() ? this.previewSysId : null);
    if (!targetSysId || targetSysId === this.app.sys.id || this.originMode !== 'space') return;
    const app = this.app;
    if (window.ESUI) window.ESUI.playSound('click');

    const invokeHyperjump = () => {
      if (typeof this.onTriggerHyperjump === 'function') {
        this.onTriggerHyperjump(targetSysId);
      } else if (app.transitions && typeof app.transitions.start === 'function' && !app.transitions.active) {
        const targetName = SYSTEMS[targetSysId]?.name || targetSysId;
        app.transitions.start('hyperjump_out', {
          targetSysId,
          targetName,
          onComplete: ({ skipped }) => {
            if (!skipped && typeof app.triggerHyperjump === 'function') {
              app.triggerHyperjump(targetSysId, { fromTransition: true });
            }
          },
        });
      } else {
        app.triggerHyperjump(targetSysId);
      }
    };

    if (!this._isCurrentSys() || this.galaxyMode > 0.35 || typeof this.onTriggerHyperjump === 'function') {
      this.closeImmediate();
      app.audio.setPaused(false);
      app.lastFrame = 0;
      invokeHyperjump();
      return;
    }

    this.close(invokeHyperjump);
  }
}
