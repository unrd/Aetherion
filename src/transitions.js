// ============================================================================
// AETHERION — Unified In-Engine Camera Transitions & Free-Mode Cutscene Director
//  - Non-blocking, smooth non-linear camera & basis interpolation
//  - 100% Cyrillic letterbox captions & skippable beats
//  - Guaranteed try/finally DOM, input & HUD restoration invariant
// ============================================================================

import {
  add, basisToQ, clamp, dot, ease, ID_MAT3, len, lerp3, lookBasis, mix, mul,
  qSlerp, qToBasis, rotateMat3, smooth, sub, unit, X_AXIS, Y_AXIS,
} from './math.js';

export const TRANSITION_TYPES = Object.freeze([
  'idle',
  'dock_approach',
  'dock_exit',
  'hyperjump_out',
  'hyperjump_in',
  'atmo_entry',
  'atmo_exit',
  'boss_arrival',
  'system_discovery',
  'air_port_approach',
]);

const SKIP_HINT_TEXT = '[ПРОБЕЛ / ESC] — ПРОПУСТИТЬ';

function safeLookBasis(forward, up = Y_AXIS) {
  const f = len(forward) > 1e-4 ? unit(forward) : [0, 0, 1];
  let u = len(up) > 1e-4 ? unit(up) : Y_AXIS;
  if (Math.abs(dot(f, u)) > 0.985) {
    u = Math.abs(f[0]) < 0.8 ? X_AXIS : [0, 0, 1];
  }
  return lookBasis(f, u);
}

function quadBezier(p0, p1, p2, t) {
  const omt = 1 - t;
  const a = omt * omt;
  const b = 2 * omt * t;
  const c = t * t;
  return [
    a * p0[0] + b * p1[0] + c * p2[0],
    a * p0[1] + b * p1[1] + c * p2[1],
    a * p0[2] + b * p1[2] + c * p2[2],
  ];
}

function getSystemCaptionDefaults(app, meta) {
  const sys = meta?.sys || app?.sys;
  return {
    sysName: meta?.sysName || sys?.name || 'НЕИЗВЕСТНЫЙ СЕКТОР',
    sysSub: meta?.sysSub || sys?.subtitle || 'ГЛУБОКИЙ КОСМОС',
  };
}

export class TransitionDirector {
  constructor(app = null) {
    this.app = app;
    this.active = false;
    this.type = 'idle';
    this.t = 0;
    this.duration = 0;
    this.skippable = false;
    this.fadeAlpha = 0;
    this.letterbox = 0;
    this.captionTitle = '';
    this.captionSub = '';
    this.camPos = null;
    this.camBasis = null;
    this.lockedInputs = false;
    this.camCutsceneBlend = 0;
    this.onComplete = null;
    this.onCancel = null;
    this.meta = {};
    this._startCamPos = [0, 0, 0];
    this._startCamBasis = ID_MAT3;
    this._startCamQ = basisToQ(ID_MAT3);
    this._lastSyncFade = false;
  }

  _resetState() {
    this.active = false;
    this.type = 'idle';
    this.t = 0;
    this.duration = 0;
    this.skippable = false;
    this.fadeAlpha = 0;
    this.letterbox = 0;
    this.captionTitle = '';
    this.captionSub = '';
    this.camPos = null;
    this.camBasis = null;
    this.lockedInputs = false;
    this.camCutsceneBlend = 0;
    this.onComplete = null;
    this.onCancel = null;
    this.meta = {};
    this._lastSyncFade = false;
  }

  _hideHangarFade() {
    if (typeof document === 'undefined') return;
    const fadeEl = document.getElementById('hangarFade');
    if (fadeEl) {
      fadeEl.style.opacity = '0';
      fadeEl.hidden = true;
    }
  }

  _hideCutsceneBars() {
    if (typeof document === 'undefined') return;
    const barEl = document.getElementById('cutsceneBarOverlay');
    if (barEl) {
      barEl.hidden = true;
      barEl.style.setProperty('--letterbox', '0');
    }
  }

  _syncDom() {
    if (typeof document === 'undefined') return;
    const app = this.app;
    const hangarOwnsFade = Boolean(app?.hangar?.active && app?.screen === 'hangar');
    if (!hangarOwnsFade) {
      const fadeEl = document.getElementById('hangarFade');
      if (fadeEl) {
        const a = clamp(this.fadeAlpha, 0, 1);
        fadeEl.hidden = a <= 0.005;
        fadeEl.style.opacity = a.toFixed(3);
      }
    }

    const barEl = document.getElementById('cutsceneBarOverlay');
    if (barEl) {
      const showBars = this.active && (this.letterbox > 0.005 || Boolean(this.captionTitle));
      barEl.hidden = !showBars;
      barEl.style.setProperty('--letterbox', clamp(this.letterbox, 0, 1).toFixed(3));
      const titleEl = document.getElementById('cutsceneBarTitle');
      const subEl = document.getElementById('cutsceneBarSub');
      const hintEl = document.getElementById('cutsceneBarHint');
      if (titleEl) titleEl.textContent = this.captionTitle || '';
      if (subEl) subEl.textContent = this.captionSub || '';
      if (hintEl) {
        hintEl.textContent = this.skippable ? SKIP_HINT_TEXT : '';
        hintEl.hidden = !this.skippable;
      }
    }
  }

  syncDomCleanup(
    ui = this.app?.ui,
    screen = 'flight',
    tacticalReturnTo = this.app?.tacticalReturnTo,
    clearKeysFn = null,
  ) {
    this._hideHangarFade();
    this._hideCutsceneBars();

    if (typeof clearKeysFn === 'function') {
      clearKeysFn();
    } else if (typeof this.app?._releaseInputs === 'function') {
      this.app._releaseInputs();
    } else if (this.app?.keys) {
      this.app.keys = {};
      if ('fireHeld' in this.app) this.app.fireHeld = false;
      if ('mouseAim' in this.app) this.app.mouseAim = [0, 0];
    }

    if (ui && typeof ui.syncOverlays === 'function') {
      ui.syncOverlays(screen || 'flight', tacticalReturnTo);
    }
  }

  start(type, meta = {}) {
    if (!TRANSITION_TYPES.includes(type) || type === 'idle') {
      this.cancel({ silent: true });
      return false;
    }

    if (this.active) {
      this.cancel({ silent: true, skipDomReset: true });
    }

    const app = this.app;
    const shipPos = app?.ship?.pos || [0, 0, 0];
    const shipBasis = app?.ship?.flightBasis || app?.ship?.basis || ID_MAT3;
    const camPosNow = app?.cam?.pos && app.cam.pos.every(Number.isFinite) ? [...app.cam.pos] : add(shipPos, rotateMat3(shipBasis, [0, 3.65, -14.8]));
    const camBasisNow = app?.cam?.basis && app.cam.basis.length === 3 ? app.cam.basis.map((v) => [...v]) : shipBasis.map((v) => [...v]);

    this._startCamPos = camPosNow;
    this._startCamBasis = camBasisNow;
    this._startCamQ = basisToQ(camBasisNow);

    this.active = true;
    this.type = type;
    this.t = 0;
    this.meta = { ...meta };
    this.onComplete = typeof meta.onComplete === 'function' ? meta.onComplete : null;
    this.onCancel = typeof meta.onCancel === 'function' ? meta.onCancel : null;

    const { sysName, sysSub } = getSystemCaptionDefaults(app, meta);

    switch (type) {
      case 'dock_approach':
        this.duration = Math.max(0.2, Number(meta.duration) || 0.95);
        this.skippable = false;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || 'СТЫКОВКА В ДОК';
        this.captionSub = meta.captionSub || meta.stationObj?.name || app?.sys?.station?.name || 'ОРБИТАЛЬНАЯ СТАНЦИЯ';
        break;
      case 'dock_exit':
        this.duration = Math.max(0.2, Number(meta.duration) || 1.15);
        this.skippable = false;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || 'ВЫХОД ИЗ ДОКА';
        this.captionSub = meta.captionSub || (meta.stationObj?.name ? `${meta.stationObj.name} · СВОБОДНЫЙ ПОЛЁТ` : 'СВОБОДНЫЙ ПОЛЁТ');
        break;
      case 'hyperjump_out':
        this.duration = Math.max(0.2, Number(meta.duration) || 1.30);
        this.skippable = false;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || 'ГРАВИТАЦИОННЫЙ ПРЫЖОК';
        this.captionSub = meta.captionSub || (meta.targetName ? `КУРС → ${meta.targetName}` : 'РАЗГОН ГИПЕРДВИГАТЕЛЯ');
        break;
      case 'hyperjump_in':
        this.duration = Math.max(0.2, Number(meta.duration) || 2.20);
        this.skippable = meta.skippable ?? true;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || sysName;
        this.captionSub = meta.captionSub || sysSub;
        break;
      case 'atmo_entry':
        this.duration = Math.max(0.2, Number(meta.duration) || 1.25);
        this.skippable = false;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || 'ВХОД В АТМОСФЕРУ';
        this.captionSub = meta.captionSub || meta.planetName || app?.activePlanet?.name || 'СНИЖЕНИЕ К ПОВЕРХНОСТИ';
        break;
      case 'atmo_exit':
        this.duration = Math.max(0.2, Number(meta.duration) || 1.20);
        this.skippable = false;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || 'ВЫХОД НА ОРБИТУ';
        this.captionSub = meta.captionSub || meta.planetName || sysName;
        break;
      case 'boss_arrival':
        this.duration = Math.max(0.2, Number(meta.duration) || 1.80);
        this.skippable = meta.skippable ?? true;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || meta.bossName || app?.boss?.name || 'СВЕРХТЯЖЁЛЫЙ КОРАБЛЬ';
        this.captionSub = meta.captionSub || 'БОЕВАЯ ТРЕВОГА · ОБНАРУЖЕН ФЛАГМАН';
        break;
      case 'system_discovery':
        this.duration = Math.max(0.2, Number(meta.duration) || 2.00);
        this.skippable = meta.skippable ?? true;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || sysName;
        this.captionSub = meta.captionSub || sysSub;
        break;
      case 'air_port_approach':
        this.duration = Math.max(0.2, Number(meta.duration) || 1.10);
        this.skippable = false;
        this.lockedInputs = true;
        this.captionTitle = meta.captionTitle || 'ВОЗДУШНЫЙ ПОРТ «АЭРОС»';
        this.captionSub = meta.captionSub || 'СТЫКОВКА В ОБЛАЧНОМ СЛОЕ';
        break;
      default:
        break;
    }

    this._evaluate(0);
    this._syncDom();
    return true;
  }

  _evaluate(u) {
    const app = this.app;
    const shipPos = app?.ship?.pos || [0, 0, 0];
    const shipBasis = app?.ship?.flightBasis || app?.ship?.basis || ID_MAT3;
    const chasePos = add(shipPos, rotateMat3(shipBasis, [0, 3.65, -14.8]));
    const chaseLook = add(shipPos, mul(shipBasis[2], 140));
    const chaseBasis = safeLookBasis(sub(chaseLook, chasePos), shipBasis[1]);
    const chaseQ = basisToQ(chaseBasis);

    if (this.type === 'dock_approach') {
      const stPos = this.meta.stationObj?.pos || app?.sys?.station?.pos || add(shipPos, mul(shipBasis[2], 1200));
      const toSt = sub(stPos, shipPos);
      const stDir = len(toSt) > 1 ? unit(toSt) : shipBasis[2];
      const d = len(toSt);
      const endPos = d > 950 ? add(shipPos, mul(stDir, Math.min(d * 0.42, 680))) : add(shipPos, rotateMat3(shipBasis, [4.5, 2.5, 28]));
      const ctrlPos = add(lerp3(this._startCamPos, endPos, 0.5), rotateMat3(shipBasis, [16, 8, 0]));
      const camU = ease(u);
      this.camPos = quadBezier(this._startCamPos, ctrlPos, endPos, camU);
      const targetQ = basisToQ(safeLookBasis(sub(stPos, endPos), Y_AXIS));
      this.camBasis = qToBasis(qSlerp(this._startCamQ, targetQ, camU));
      this.camCutsceneBlend = ease(clamp(u / 0.32, 0, 1));
      this.letterbox = smooth(0.0, 0.28, u) * 0.65;
      this.fadeAlpha = u > 0.65 ? ease(clamp((u - 0.65) / 0.35, 0, 1)) : 0;
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'dock_exit') {
      const sternStart = add(shipPos, rotateMat3(shipBasis, [3.6, 1.35, -8.8]));
      const sternCtrl = add(shipPos, rotateMat3(shipBasis, [2.2, 2.8, -12.8]));
      const blendOut = ease(clamp((u - 0.10) / 0.90, 0, 1));
      this.camPos = quadBezier(sternStart, sternCtrl, chasePos, blendOut);
      const sternLook = add(shipPos, mul(shipBasis[2], 32));
      const sternQ = basisToQ(safeLookBasis(sub(sternLook, sternStart), shipBasis[1]));
      this.camBasis = qToBasis(qSlerp(sternQ, chaseQ, blendOut));
      this.camCutsceneBlend = 1.0 - ease(clamp((u - 0.15) / 0.85, 0, 1));
      const initFade = this.meta.initialFade ?? 1.0;
      this.fadeAlpha = initFade * (1.0 - ease(clamp(u / 0.48, 0, 1)));
      this.letterbox = smooth(0.0, 0.14, u) * (1.0 - smooth(0.58, 1.0, u)) * 0.58;
      this.lockedInputs = u < 0.62;
      return;
    }

    if (this.type === 'hyperjump_out') {
      const endPos = add(shipPos, rotateMat3(shipBasis, [-4.8, 2.4, -22.5]));
      const ctrlPos = add(shipPos, rotateMat3(shipBasis, [-6.5, 4.2, -16.5]));
      const camU = ease(u);
      this.camPos = quadBezier(this._startCamPos, ctrlPos, endPos, camU);
      const lookEnd = add(shipPos, mul(shipBasis[2], 180));
      const endQ = basisToQ(safeLookBasis(sub(lookEnd, endPos), shipBasis[1]));
      this.camBasis = qToBasis(qSlerp(this._startCamQ, endQ, camU));
      this.camCutsceneBlend = ease(clamp(u / 0.38, 0, 1));
      this.letterbox = smooth(0.0, 0.25, u) * 0.82;
      this.fadeAlpha = 0;
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'hyperjump_in') {
      const startOff = add(shipPos, rotateMat3(shipBasis, [-13.0, 4.8, 22.0]));
      const midOff = add(shipPos, rotateMat3(shipBasis, [-15.5, 6.4, -3.5]));
      const arcU = ease(u);
      this.camPos = quadBezier(startOff, midOff, chasePos, arcU);
      const focusPt = add(shipPos, mul(shipBasis[2], mix(8, 140, arcU)));
      const arcBasis = safeLookBasis(sub(focusPt, this.camPos), shipBasis[1]);
      this.camBasis = qToBasis(qSlerp(basisToQ(arcBasis), chaseQ, smooth(0.55, 1.0, u)));
      this.camCutsceneBlend = 1.0 - ease(clamp((u - 0.45) / 0.55, 0, 1));
      this.fadeAlpha = 0;
      this.letterbox = smooth(0.0, 0.16, u) * (1.0 - smooth(0.74, 1.0, u)) * 0.90;
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'atmo_entry') {
      const startOff = add(shipPos, rotateMat3(shipBasis, [-7.5, 6.6, -13.5]));
      const midOff = add(shipPos, rotateMat3(shipBasis, [-3.8, 5.8, -16.0]));
      const arcU = ease(u);
      this.camPos = quadBezier(startOff, midOff, chasePos, arcU);
      const diveLook = add(shipPos, add(mul(shipBasis[2], 110), mul(shipBasis[1], -12 * (1 - arcU))));
      this.camBasis = safeLookBasis(sub(diveLook, this.camPos), shipBasis[1]);
      this.camCutsceneBlend = 1.0 - ease(clamp((u - 0.35) / 0.65, 0, 1));
      this.fadeAlpha = 0;
      this.letterbox = smooth(0.0, 0.18, u) * (1.0 - smooth(0.68, 1.0, u)) * 0.72;
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'atmo_exit') {
      const startOff = add(shipPos, rotateMat3(shipBasis, [5.4, -2.4, -11.0]));
      const midOff = add(shipPos, rotateMat3(shipBasis, [3.2, 1.4, -14.5]));
      const arcU = ease(u);
      this.camPos = quadBezier(startOff, midOff, chasePos, arcU);
      const exitLook = add(shipPos, add(mul(shipBasis[2], 125), mul(shipBasis[1], 10 * (1 - arcU))));
      this.camBasis = safeLookBasis(sub(exitLook, this.camPos), shipBasis[1]);
      this.camCutsceneBlend = 1.0 - ease(clamp((u - 0.30) / 0.70, 0, 1));
      this.fadeAlpha = 0;
      this.letterbox = smooth(0.0, 0.18, u) * (1.0 - smooth(0.68, 1.0, u)) * 0.68;
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'boss_arrival') {
      const bossPos = this.meta.bossPos || app?.boss?.pos || add(shipPos, mul(shipBasis[2], 1100));
      const toBoss = sub(bossPos, shipPos);
      const dirB = len(toBoss) > 1 ? unit(toBoss) : shipBasis[2];
      const sideB = len(toBoss) > 1 ? safeLookBasis(dirB, Y_AXIS)[0] : shipBasis[0];
      const vantagePos = add(shipPos, add(mul(dirB, 28), add(mul(sideB, 22), [0, 8.5, 0])));
      const midOut = add(shipPos, add(mul(sideB, 14), [0, 6.5, 0]));
      if (u < 0.68) {
        const k = ease(u / 0.68);
        this.camPos = quadBezier(chasePos, midOut, vantagePos, k);
        const targetQ = basisToQ(safeLookBasis(sub(bossPos, this.camPos), Y_AXIS));
        this.camBasis = qToBasis(qSlerp(chaseQ, targetQ, smooth(0.0, 0.32, u)));
      } else {
        const k = ease((u - 0.68) / 0.32);
        this.camPos = lerp3(vantagePos, chasePos, k);
        const lookQ = basisToQ(safeLookBasis(sub(bossPos, vantagePos), Y_AXIS));
        this.camBasis = qToBasis(qSlerp(lookQ, chaseQ, k));
      }
      this.camCutsceneBlend = smooth(0.0, 0.22, u) * (1.0 - smooth(0.70, 1.0, u));
      this.fadeAlpha = 0;
      this.letterbox = smooth(0.0, 0.15, u) * (1.0 - smooth(0.78, 1.0, u));
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'system_discovery') {
      const targetLook = this.meta.lookTarget
        || app?.sys?.blackHole?.pos
        || app?.sys?.star?.pos
        || app?.sys?.planets?.[0]?.pos
        || [0, 0, 0];
      const ang = mix(-0.95, 0.65, ease(u));
      const rad = mix(22, 16, u);
      const orbitPos = add(shipPos, [Math.sin(ang) * rad, mix(6.8, 4.2, u), Math.cos(ang) * rad]);
      this.camPos = lerp3(orbitPos, chasePos, smooth(0.72, 1.0, u));
      const vistaQ = basisToQ(safeLookBasis(sub(targetLook, orbitPos), Y_AXIS));
      this.camBasis = qToBasis(qSlerp(vistaQ, chaseQ, smooth(0.72, 1.0, u)));
      this.camCutsceneBlend = smooth(0.0, 0.20, u) * (1.0 - smooth(0.72, 1.0, u));
      this.fadeAlpha = 0;
      this.letterbox = smooth(0.0, 0.16, u) * (1.0 - smooth(0.76, 1.0, u));
      this.lockedInputs = true;
      return;
    }

    if (this.type === 'air_port_approach') {
      const portPos = this.meta.airPort?.pos || app?.airPort?.pos || add(shipPos, mul(shipBasis[2], 240));
      const endPos = add(shipPos, add(rotateMat3(shipBasis, [18, 12, -24]), [0, 4, 0]));
      const ctrlPos = add(lerp3(this._startCamPos, endPos, 0.5), [0, 10, 0]);
      const camU = ease(u);
      this.camPos = quadBezier(this._startCamPos, ctrlPos, endPos, camU);
      const targetQ = basisToQ(safeLookBasis(sub(portPos, this.camPos), Y_AXIS));
      this.camBasis = qToBasis(qSlerp(this._startCamQ, targetQ, camU));
      this.camCutsceneBlend = ease(clamp(u / 0.38, 0, 1));
      this.letterbox = smooth(0.0, 0.24, u) * 0.72;
      this.fadeAlpha = u > 0.62 ? ease(clamp((u - 0.62) / 0.38, 0, 1)) : 0;
      this.lockedInputs = true;
    }
  }

  step(dt) {
    if (!this.active) return false;
    const safeDt = clamp(Number(dt) || 0, 0, 0.25);
    this.t += safeDt;
    const u = clamp(this.t / Math.max(0.05, this.duration), 0, 1);
    this._evaluate(u);
    this._syncDom();
    if (u >= 1) {
      this.finish({ skipped: false });
      return false;
    }
    return true;
  }

  applyToCamera(cam) {
    if (!this.active || !cam || this.camCutsceneBlend <= 0.001 || !this.camPos || !this.camBasis) {
      return false;
    }
    const b = clamp(this.camCutsceneBlend, 0, 1);
    const curPos = cam.pos && cam.pos.every(Number.isFinite) ? cam.pos : this.camPos;
    const curQ = cam.basis && cam.basis.length === 3 ? basisToQ(cam.basis) : basisToQ(this.camBasis);
    const tgtQ = basisToQ(this.camBasis);
    cam.pos = lerp3(curPos, this.camPos, b);
    cam.basis = qToBasis(qSlerp(curQ, tgtQ, b));
    cam.showShip = true;
    cam.isCockpit = false;
    return true;
  }

  finish(result = { skipped: false }) {
    const app = this.app;
    const cb = this.onComplete;
    const wasType = this.type;
    const meta = this.meta;
    try {
      this._resetState();
      if (typeof cb === 'function') {
        cb({ ...meta, skipped: Boolean(result?.skipped), type: wasType });
      }
    } finally {
      this._resetState();
      const targetScreen = (app?.screen && app.screen !== 'cutscene') ? app.screen : 'flight';
      const hangarOwnsCurtain = Boolean(app?.hangar?.active || app?.hangar?._opening);
      if (targetScreen === 'flight' && !hangarOwnsCurtain) {
        if (app) app.screen = 'flight';
        this.syncDomCleanup(app?.ui, 'flight', app?.tacticalReturnTo, () => app?._releaseInputs?.());
      } else {
        this._hideCutsceneBars();
        if (!hangarOwnsCurtain) {
          this._hideHangarFade();
        }
        app?._releaseInputs?.();
        app?.ui?.syncOverlays?.(targetScreen, app?.tacticalReturnTo);
      }
    }
  }

  skip() {
    if (!this.active || !this.skippable) return false;
    this.finish({ skipped: true });
    return true;
  }

  cancel(opts = {}) {
    const app = this.app;
    const cb = opts?.silent ? null : this.onCancel;
    const wasType = this.type;
    const meta = this.meta;
    try {
      this._resetState();
      if (typeof cb === 'function') {
        cb({ ...meta, cancelled: true, type: wasType });
      }
    } finally {
      this._resetState();
      if (!opts?.skipDomReset) {
        const curScreen = app?.screen;
        const targetScreen = (curScreen && curScreen !== 'cutscene') ? curScreen : 'flight';
        this.syncDomCleanup(app?.ui, targetScreen, app?.tacticalReturnTo, () => app?._releaseInputs?.());
      }
    }
  }
}
