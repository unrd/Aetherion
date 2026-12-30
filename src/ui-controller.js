// ============================================================================
// AETHERION v4 — Minimalist EVERSPACE 2 Story UI, External-Image Cutscene
// Player (with sleek placeholders), In-Flight Branching Radio Dialogues & Archive
// ============================================================================

import { QUALITY_NAMES, QUALITY_PRESETS, SYSTEMS } from './data.js';
import { pixelIcon } from './icons.js';
import { PLAYER_SHIPS, saveFreeProgress, SHIP_SPEC } from './state.js';
import { ARCHIVE_LOGS, CHARACTERS, CUTSCENES, SCENE_META, STORY_STAGES } from './story.js';
import {
  ensureCargoSlots, getBlackMarketList, getCargoCount, getMarketList,
  getRepairRearmCost, getTradeRumors, MAX_CARGO_UNITS, PORT_UPGRADES,
  sellCargoSlot,
} from './trading.js';
import { clamp, dot, formatDist, len, sub } from './math.js';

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

function renderPortCargoGridHtml(freeProgress, sellable = true) {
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

const AVATAR_RU_LABELS = {
  roan: 'РОАН',
  ariadne: 'АРИАДНА',
  varga: 'ВАРГА',
  keller: 'КЕЛЛЕР',
  ghost: 'ЭХО 11.4С',
};

function applyAvatarPlaceholder(imgEl, phEl, speakerId, ch) {
  if (!imgEl || !phEl) return;
  imgEl.hidden = true;
  imgEl.removeAttribute('src');
  phEl.hidden = false;
  const sp = phEl.querySelector('span');
  if (sp) sp.textContent = AVATAR_RU_LABELS[speakerId] || 'АРИАДНА';
  const glyph = phEl.querySelector('b');
  if (glyph && ch?.color) glyph.style.color = ch.color;
}

// Loads an external .jpg (auto-falling back to .png) and reveals styled placeholder if missing
function bindExternalImage(imgEl, phEl, jpgPath, fallbackLabel = '') {
  if (!imgEl || !phEl) return;
  if (fallbackLabel) {
    const sp = phEl.querySelector('span');
    if (sp) sp.textContent = fallbackLabel;
  }
  if (imgEl.dataset.boundPath === jpgPath) return;
  imgEl.dataset.boundPath = jpgPath;
  imgEl.hidden = true;
  phEl.hidden = false;

  let triedPng = false;
  imgEl.onload = () => {
    imgEl.hidden = false;
    phEl.hidden = true;
  };
  imgEl.onerror = () => {
    if (!triedPng && jpgPath.endsWith('.jpg')) {
      triedPng = true;
      imgEl.src = jpgPath.replace(/\.jpg$/, '.png');
    } else {
      imgEl.hidden = true;
      phEl.hidden = false;
    }
  };
  imgEl.src = jpgPath;
}

export class AetherionUI {
  constructor(app) {
    this.app = app;
    this.toastTimer = 0;
    this.selectedMapId = null;
    this.selectedJumpSysId = null;
    this.lastTelemetryAt = 0;
    this.cs = null;
    this.radio = null;
    this.activePrompt = null;
    this.portTab = 'trade';
    this.portBarTipText = '';
    this.portBarIntelNote = '';
    this._mountPixelIcons();
    this._bindEvents();
  }

  _mountPixelIcons() {
    const set = (id, ico, sz = 16) => { const el = $(id); if (el) el.innerHTML = pixelIcon(ico, sz); };
    set('hudShieldIcon', 'shield', 18);
    set('hudArchiveIcon', 'archive', 14);
    set('slotGunsIcon', 'crosshair', 18);
    set('slotCruiseIcon', 'cruise', 18);
    set('slotScanIcon', 'radar', 18);
    set('slotMissilesIcon', 'missile', 18);
    set('lockedEdgeArrow', 'arrowUp', 20);
  }

  _bindEvents() {
    const app = this.app;

    $('btnContinue').addEventListener('click', () => app.continueGame());
    $('btnStartStory').addEventListener('click', () => app.startNewStory());
    $('btnFreeFlight').addEventListener('click', () => app.startFreeFlight());
    $('btnStartSettings').addEventListener('click', () => app.openTactical('settings', 'start'));
    $('btnStartControls').addEventListener('click', () => app.openTactical('settings', 'start'));
    $('btnStartSound').addEventListener('click', () => app.toggleSound());

    for (const card of document.querySelectorAll('[data-ship-id]')) {
      card.addEventListener('click', () => app.selectShip(card.dataset.shipId));
    }

    $('hudArchiveBtn').addEventListener('click', () => app.openTactical('archive', 'flight'));

    $('csFrameBtn').addEventListener('click', () => this.advanceCutscene());
    $('csNextBtn').addEventListener('click', () => this.advanceCutscene());
    $('csSkipBtn').addEventListener('click', () => this.skipCutscene());

    $('tacCloseBtn').onclick = () => app.closeTactical();
    $('tacResetSettingsBtn').onclick = () => {
      if (window.ESUI) window.ESUI.playSound('toggle');
      app.resetSettings();
    };
    $('tacMainMenuBtn').onclick = () => app.returnToStart();
    $('btnHyperjump').addEventListener('click', () => app.triggerHyperjump(this.selectedJumpSysId));
    $('btnRespawn').addEventListener('click', () => app.respawnAtStation());
    $('portCloseBtn').addEventListener('click', () => app.closeAirPort({ animate: true }));
    $('btnPortRepair').addEventListener('click', () => {
      app.repairAtAirPort();
      this.renderAirPort();
    });
    for (const btn of document.querySelectorAll('#portTabs [data-port-tab]')) {
      btn.addEventListener('click', () => {
        if (window.ESUI) window.ESUI.playSound('tab');
        this.portTab = btn.dataset.portTab || 'trade';
        this.renderAirPort();
      });
    }

    $('tacTabs').addEventListener('es-change', (e) => {
      if (e.detail.value === 'map') this.renderSystemMap();
      else if (e.detail.value === 'archive') this.renderArchive();
      else if (e.detail.value === 'settings') this.updateTelemetry(true);
    });

    $('optQuality').addEventListener('es-change', (e) => app.setQuality(e.detail.value));
    $('optRenderMode').addEventListener('es-change', (e) => app.setRenderMode(e.detail.value));
    $('optPalette').addEventListener('es-change', (e) => app.setPalette(e.detail.value));
    $('optTelemetry').addEventListener('es-change', (e) => app.setTelemetryVisible(e.detail.checked));
    $('optSound').addEventListener('es-change', (e) => app.toggleSound(e.detail.checked));
    $('optVolume').addEventListener('es-input', (e) => app.setVolume(e.detail.value, false));
    $('optVolume').addEventListener('es-change', (e) => app.setVolume(e.detail.value, true));
    $('optCamera').addEventListener('es-change', (e) => app.setDefaultCamera(Number(e.detail.value)));
    $('optCockpitFov')?.addEventListener('es-input', (e) => app.setCockpitFov(Number(e.detail.value), false));
    $('optCockpitFov')?.addEventListener('es-change', (e) => app.setCockpitFov(Number(e.detail.value), true));
  }

  syncOverlays(screen, tacticalReturnTo) {
    const introEl = $('introOverlay');
    if (introEl) {
      introEl.hidden = screen !== 'intro';
      if (screen === 'intro') introEl.style.opacity = '1';
    }
    const mapEl = $('map3dOverlay');
    if (mapEl) {
      mapEl.hidden = screen !== 'map3d';
      if (screen === 'map3d' && $('map3dTitle')) {
        $('map3dTitle').textContent = `3D-КАРТА · ${this.app.sys?.name || 'СИСТЕМА'}`;
      }
    }
    const hangarEl = $('hangarOverlay');
    if (hangarEl) hangarEl.hidden = screen !== 'hangar';
    $('startOverlay').open = screen === 'start';
    $('tacticalOverlay').open = screen === 'tactical';
    const portOv = $('portOverlay');
    if (portOv) {
      if (screen === 'port' && !portOv.open) this.portTab = 'trade';
      portOv.open = screen === 'port';
    }
    $('deathOverlay').open = screen === 'dead';
    $('cutsceneOverlay').hidden = screen !== 'cutscene';
    $('flightHud').hidden = screen !== 'flight';
    if (screen !== 'flight') this.clearCombatHud();
    if (screen !== 'flight' || !this.app?.transitions?.active) {
      this.syncCutsceneBar(this.app?.transitions || null);
    }

    $('btnContinue').hidden = true;
    $('btnContinue').removeAttribute('active');
    const btnStory = $('btnStartStory');
    btnStory.setAttribute('disabled', '');
    btnStory.setAttribute('aria-disabled', 'true');
    btnStory.setAttribute('badge', 'СКОРО');
    btnStory.removeAttribute('active');
    $('btnFreeFlight').setAttribute('active', '');

    $('tacCloseLabel').textContent = tacticalReturnTo === 'start' ? 'НАЗАД В МЕНЮ' : 'ВЕРНУТЬСЯ В ПОЛЁТ';
    $('tacMainMenuBtn').hidden = tacticalReturnTo === 'start';
  }

  updateIntroProgress(frac, label) {
    const fill = $('introProgFill');
    const lbl = $('introProgLabel');
    const pct = Math.round(clamp(frac || 0, 0, 1) * 100);
    if (fill) fill.style.width = `${pct}%`;
    if (lbl) {
      lbl.textContent = pct >= 100
        ? 'ГОТОВО · КЛИК / SPACE — ПРОДОЛЖИТЬ'
        : `${label || 'ЗАГРУЗКА СИСТЕМ'} · ${pct}%`;
    }
  }

  updateIntroExit(t) {
    const introEl = $('introOverlay');
    if (introEl) {
      introEl.style.opacity = String(clamp(1 - t * 1.35, 0, 1).toFixed(3));
    }
  }

  syncShipPickerUI(shipId) {
    const def = PLAYER_SHIPS[shipId] || PLAYER_SHIPS.aetherion;
    for (const card of document.querySelectorAll('[data-ship-id]')) {
      card.classList.toggle('active', card.dataset.shipId === def.id);
    }
    const desc = $('shipPickerDesc');
    if (desc) desc.textContent = def.desc;
  }

  syncSettingsUI(cfg, muted) {
    $('optQuality').value = cfg.quality;
    const rm = cfg.renderMode || 'bayer4';
    const pid = cfg.paletteId || 'aetherion32';
    if ($('optRenderMode')) $('optRenderMode').value = rm;
    if ($('optPalette')) {
      $('optPalette').value = pid;
      $('optPalette').hidden = !(rm === 'yliluoma' || rm === 'knoll');
    }
    $('optTelemetry').checked = !!cfg.telemetry;
    $('optSound').checked = !muted;
    $('optVolume').value = cfg.volume;
    $('optCamera').value = String(cfg.defaultView);
    if ($('optCockpitFov')) $('optCockpitFov').value = cfg.cockpitFov ?? 82;
    $('hudTelemetry').hidden = !cfg.telemetry;

    const qPreset = QUALITY_PRESETS[cfg.quality] || QUALITY_PRESETS.auto;
    const qBadge = qPreset.label;
    const rmBadge = rm === 'bayer4' ? '' : ` · ${rm.toUpperCase()}`;
    $('btnStartSettings').setAttribute('badge', qBadge);
    $('startQualityBadge').textContent = `КАЧЕСТВО: ${qBadge}${rmBadge}`;

    const sLabel = muted ? 'ЗВУК: ВЫКЛ' : 'ЗВУК: ВКЛ';
    const sb = $('btnStartSound');
    if (sb && sb._label) sb._label.textContent = sLabel;
  }

  syncCutsceneBar(transitions) {
    const app = this.app;
    const hangarOwnsFade = Boolean(app?.hangar?.active && app?.screen === 'hangar');
    if (!hangarOwnsFade) {
      const fadeEl = $('hangarFade');
      if (fadeEl) {
        const a = transitions?.active ? clamp(transitions.fadeAlpha || 0, 0, 1) : 0;
        fadeEl.hidden = a <= 0.005;
        fadeEl.style.opacity = a.toFixed(3);
      }
    }

    const barEl = $('cutsceneBarOverlay');
    if (!barEl) return;
    const active = Boolean(transitions?.active && app?.screen === 'flight' && ((transitions.letterbox || 0) > 0.005 || transitions.captionTitle));
    barEl.hidden = !active;
    if (!active) {
      barEl.style.setProperty('--letterbox', '0');
      return;
    }
    barEl.style.setProperty('--letterbox', clamp(transitions.letterbox || 0, 0, 1).toFixed(3));
    const titleEl = $('cutsceneBarTitle');
    const subEl = $('cutsceneBarSub');
    const hintEl = $('cutsceneBarHint');
    if (titleEl) titleEl.textContent = transitions.captionTitle || '';
    if (subEl) subEl.textContent = transitions.captionSub || '';
    if (hintEl) {
      hintEl.hidden = !transitions.skippable;
      if (transitions.skippable) hintEl.textContent = '[ПРОБЕЛ / ESC] — ПРОПУСТИТЬ';
    }
  }

  clearCombatHud() {
    const hm = $('hitmarker');
    if (hm) hm.setAttribute('class', '');
    const lp = $('lockProgressArc');
    if (lp) lp.classList.remove('active');
    const lb = $('missileLockBadge');
    if (lb) lb.hidden = true;
    const da = $('damageArc');
    if (da) da.classList.remove('active');
    const ct = $('combatToast');
    if (ct) {
      ct.classList.remove('show');
      ct.hidden = true;
    }
  }

  _syncCombatHud(app) {
    const cs = app.combatState;
    if (!cs || !app.shipAlive || app.warping || app.entryState !== 'none') {
      this.clearCombatHud();
      return;
    }
    const now = app.time || 0;

    // 1. Reticle Hitmarker (.shield | .hull | .crit | .kill)
    const hm = $('hitmarker');
    if (hm) {
      const hmActive = (cs.hitmarker?.until || 0) > now;
      if (hmActive) {
        const kind = cs.hitmarker.kind || 'hull';
        hm.setAttribute('class', `active ${kind}`);
      } else {
        hm.setAttribute('class', '');
      }
    }

    // 2. Missile Lock-On Progress Ring & ЗАХВАТ Badge
    const lockProg = app.mode === 'space' ? clamp(cs.lockProgress || 0, 0, 1) : 0;
    const lpArc = $('lockProgressArc');
    const lpRing = $('missileLockRing');
    const lpBadge = $('missileLockBadge');
    if (lpArc && lpRing) {
      lpArc.classList.toggle('active', lockProg > 0.02);
      lpRing.setAttribute('stroke-dashoffset', String((289 * (1 - lockProg)).toFixed(1)));
      lpRing.setAttribute('stroke', cs.lockReady ? '#ffe87a' : '#72d6e8');
    }
    if (lpBadge) {
      lpBadge.hidden = !(app.mode === 'space' && cs.lockReady);
    }

    // 3. Directional Incoming Damage Arc
    const da = $('damageArc');
    if (da) {
      const dmgActive = (cs.incomingUntil || 0) > now && Number.isFinite(cs.incomingAngle);
      da.classList.toggle('active', dmgActive);
      if (dmgActive) {
        da.style.transform = `translate(-50%, -50%) rotate(${cs.incomingAngle.toFixed(3)}rad)`;
      }
    }

    // 4. Short Combat Event Callout (100% Cyrillic)
    const ct = $('combatToast');
    if (ct) {
      const toastActive = (cs.toast?.until || 0) > now && !!cs.toast?.text;
      ct.hidden = !toastActive;
      ct.classList.toggle('show', toastActive);
      if (toastActive && ct.textContent !== cs.toast.text) {
        ct.textContent = cs.toast.text;
      }
    }
  }

  showToast(text, duration = 2.8) {
    const el = $('hudToast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), duration * 1000);
  }

  setAlert(text) {
    const el = $('hudAlert');
    if (!text) el.hidden = true;
    else { el.hidden = false; el.textContent = text; }
  }

  setWarpBanner(visible, targetName = '', progress = 0, phaseLabel = '') {
    const el = $('warpBanner');
    el.hidden = !visible;
    if (visible) {
      $('warpTitle').textContent = phaseLabel || 'ГРАВИТАЦИОННЫЙ ПРЫЖОК';
      $('warpSub').textContent = `ЦЕЛЬ → ${targetName} · ${Math.round(clamp(progress, 0, 1) * 100)}%`;
      $('warpFill').style.width = `${Math.round(clamp(progress, 0, 1) * 100)}%`;
    }
  }

  updateTelemetry(force = false) {
    const now = performance.now();
    if (!force && now - this.lastTelemetryAt < 220) return;
    this.lastTelemetryAt = now;

    const r = this.app.renderer;
    const cfg = this.app.settings;
    const res = `${r.W}×${r.H}`;
    const fps = clamp(Math.round(r.fps), 1, 240);
    const preset = QUALITY_PRESETS[cfg.quality] || QUALITY_PRESETS.auto;
    const qFill = cfg.quality === 'auto' ? (4 - r.Q) : clamp(preset.fill, 1, 4);
    const shortQ = cfg.quality === 'auto' ? `АВТО · Q=${r.Q}` : preset.label;
    const fullQ = cfg.quality === 'auto' ? `АВТО → ${r.H}P` : `${preset.label} · ${r.H}P`;

    $('hudRes').textContent = res;
    $('hudQ').textContent = shortQ;
    $('hudFps').textContent = `${fps} FPS`;

    $('statRes').setAttribute('value', res);
    $('statRes').setAttribute('filled', String(qFill));
    $('statMode').setAttribute('value', fullQ);
    $('statMode').setAttribute('filled', String(qFill));
    $('statFps').setAttribute('value', `${fps} FPS`);
    $('statFps').setAttribute('filled', String(clamp(Math.round(fps / 10), 1, 6)));
  }

  // -------------------------------------------------------------------------
  // Cinematic External-Image Cutscene Player (Branching Dialogues!)
  // -------------------------------------------------------------------------
  startCutscene(sceneId, onComplete) {
    const def = CUTSCENES[sceneId];
    if (!def) { if (onComplete) onComplete(null); return; }
    const meta = SCENE_META[def.scene] || SCENE_META.scene_01_carrier;

    this.cs = {
      def,
      lines: [...def.lines],
      lineIdx: 0,
      charPos: 0,
      blipAcc: 0,
      doneLine: false,
      lastChoiceId: null,
      onComplete,
    };

    $('csTitle').textContent = def.chapter;
    const ph = $('csPlaceholder');
    ph.style.setProperty('--cs-tint-a', meta.tint[0]);
    ph.style.setProperty('--cs-tint-b', meta.tint[1]);
    $('csPhTitle').textContent = meta.code;
    $('csPhFile').textContent = meta.path;
    bindExternalImage($('csImg'), ph, meta.path);

    this._applyCutsceneLine();
  }

  _applyCutsceneLine() {
    if (!this.cs) return;
    const line = this.cs.lines[this.cs.lineIdx];
    const ch = CHARACTERS[line.speaker] || CHARACTERS.roan;
    this.cs.charPos = 0;
    this.cs.doneLine = false;

    $('csProgress').textContent = `${this.cs.lineIdx + 1} / ${this.cs.lines.length}`;
    $('csSpeaker').textContent = `${ch.name} · ${ch.role}`;
    $('csSpeaker').style.color = ch.color;
    $('csText').textContent = '';
    $('csChoices').hidden = true;
    $('csChoices').innerHTML = '';
    $('csNextBtn').hidden = false;

    applyAvatarPlaceholder($('csAvatarImg'), $('csAvatarPh'), line.speaker, ch);
  }

  stepCutscene(dt) {
    if (!this.cs || this.cs.doneLine) return;
    const line = this.cs.lines[this.cs.lineIdx];
    const ch = CHARACTERS[line.speaker] || CHARACTERS.roan;
    const prev = Math.floor(this.cs.charPos);
    this.cs.charPos = Math.min(line.text.length, this.cs.charPos + dt * 46);
    const cur = Math.floor(this.cs.charPos);
    if (cur > prev) {
      $('csText').textContent = line.text.slice(0, cur);
      this.cs.blipAcc += cur - prev;
      if (this.cs.blipAcc >= 3) {
        this.cs.blipAcc = 0;
        this.app.audio.playVoiceBlip(ch.pitch);
      }
    }
    if (cur >= line.text.length) {
      this.cs.doneLine = true;
      this._maybeShowCutsceneChoices(line);
    }
  }

  _maybeShowCutsceneChoices(line) {
    if (!line.choices?.length) return;
    const box = $('csChoices');
    box.hidden = false;
    $('csNextBtn').hidden = true;
    box.innerHTML = line.choices.map((c, idx) => `
      <button type="button" class="cs-choice-btn" data-choice-idx="${idx}">
        <span class="cs-choice-lbl">[${idx + 1}] ${c.label}</span>
        <span class="cs-choice-sub">${c.sub || ''}</span>
      </button>
    `).join('');

    for (const btn of box.querySelectorAll('[data-choice-idx]')) {
      btn.addEventListener('click', () => this.selectCutsceneChoice(Number(btn.dataset.choiceIdx)));
    }
  }

  selectCutsceneChoice(idx) {
    if (!this.cs) return;
    const line = this.cs.lines[this.cs.lineIdx];
    if (!line.choices?.length || !line.choices[idx]) return;
    const choice = line.choices[idx];
    if (window.ESUI) window.ESUI.playSound('click');

    // Apply relationship / alignment delta
    if (choice.effect) this.app.applyDialogueEffect(choice.effect);
    this.cs.lastChoiceId = choice.id;

    // If this dialogue choice has a direct follow-up reply line, inject it cleanly!
    if (choice.reply) {
      this.cs.lines.splice(this.cs.lineIdx + 1, 0, choice.reply);
      this.cs.lineIdx += 1;
      this._applyCutsceneLine();
    } else {
      this.cs.lineIdx += 1;
      if (this.cs.lineIdx >= this.cs.lines.length) {
        const cb = this.cs.onComplete;
        const picked = this.cs.lastChoiceId;
        this.cs = null;
        if (cb) cb(picked);
      } else {
        this._applyCutsceneLine();
      }
    }
  }

  advanceCutscene() {
    if (!this.cs) return;
    const line = this.cs.lines[this.cs.lineIdx];
    if (!this.cs.doneLine) {
      this.cs.charPos = line.text.length;
      this.cs.doneLine = true;
      $('csText').textContent = line.text;
      this._maybeShowCutsceneChoices(line);
      return;
    }
    if (line.choices?.length) return;
    this.cs.lineIdx += 1;
    if (this.cs.lineIdx >= this.cs.lines.length) {
      const cb = this.cs.onComplete;
      const picked = this.cs.lastChoiceId;
      this.cs = null;
      if (cb) cb(picked);
    } else {
      this._applyCutsceneLine();
    }
  }

  skipCutscene() {
    if (!this.cs) return;
    const choiceIdx = this.cs.lines.findIndex((l, i) => i >= this.cs.lineIdx && l.choices?.length);
    if (choiceIdx >= 0) {
      this.cs.lineIdx = choiceIdx;
      this._applyCutsceneLine();
      const line = this.cs.lines[choiceIdx];
      this.cs.charPos = line.text.length;
      this.cs.doneLine = true;
      $('csText').textContent = line.text;
      this._maybeShowCutsceneChoices(line);
      return;
    }
    const cb = this.cs.onComplete;
    const picked = this.cs.lastChoiceId;
    this.cs = null;
    if (cb) cb(picked);
  }

  // -------------------------------------------------------------------------
  // In-Flight VHF Radio Comms & Live Branching Dialogue Choices [1][2]
  // -------------------------------------------------------------------------
  pushRadio(speakerId, tag, text, duration = 5.6) {
    if (this.activePrompt) return; // Don't overwrite an unanswered branching question!
    const ch = CHARACTERS[speakerId] || CHARACTERS.ariadne;
    this.radio = { speakerId, age: 0, duration };
    $('radioTag').textContent = tag || ch.name;
    $('radioTag').style.color = ch.color;
    $('radioText').textContent = text;
    $('radioFeed').style.borderLeftColor = ch.color;
    $('radioChoices').hidden = true;
    $('radioChoices').innerHTML = '';
    applyAvatarPlaceholder($('radioAvatarImg'), $('radioAvatarPh'), speakerId, ch);
    $('radioFeed').classList.add('show');
    this.app.audio.playRadioChirp();
  }

  showInflightPrompt(promptDef) {
    const ch = CHARACTERS[promptDef.speaker] || CHARACTERS.ariadne;
    this.activePrompt = promptDef;
    this.radio = { speakerId: promptDef.speaker, age: 0, duration: 28 };
    $('radioTag').textContent = promptDef.tag || ch.name;
    $('radioTag').style.color = ch.color;
    $('radioText').textContent = promptDef.text;
    $('radioFeed').style.borderLeftColor = '#f3c95b';
    applyAvatarPlaceholder($('radioAvatarImg'), $('radioAvatarPh'), promptDef.speaker, ch);

    const box = $('radioChoices');
    box.hidden = false;
    box.innerHTML = promptDef.options.map((opt, i) => `
      <button type="button" class="radio-opt" data-opt-idx="${i}">
        <es-keycap>${opt.key}</es-keycap>
        <span>${opt.label}</span>
      </button>
    `).join('');
    for (const b of box.querySelectorAll('[data-opt-idx]')) {
      b.addEventListener('click', () => this.answerInflightPrompt(Number(b.dataset.optIdx)));
    }
    $('radioFeed').classList.add('show');
    this.app.audio.playRadioChirp();
  }

  answerInflightPrompt(idx) {
    if (!this.activePrompt) return false;
    const opt = this.activePrompt.options[idx];
    if (!opt) return false;
    const promptId = this.activePrompt.id;
    this.activePrompt = null;
    $('radioChoices').hidden = true;
    $('radioChoices').innerHTML = '';
    if (window.ESUI) window.ESUI.playSound('click');
    if (opt.effect) this.app.applyDialogueEffect(opt.effect);
    this.app.markPromptAnswered(promptId);
    if (opt.reply) {
      this.pushRadio(opt.reply.speaker, opt.reply.tag, opt.reply.text, 5.4);
    } else {
      $('radioFeed').classList.remove('show');
      this.radio = null;
    }
    return true;
  }

  stepRadio(dt) {
    if (!this.radio) return;
    this.radio.age += dt;
    if (this.radio.age >= this.radio.duration) {
      this.activePrompt = null;
      $('radioChoices').hidden = true;
      $('radioFeed').classList.remove('show');
      this.radio = null;
    }
  }

  // -------------------------------------------------------------------------
  // Expanded 55 KM System Map & Condor Archive Tabs
  // -------------------------------------------------------------------------
  renderSystemMap() {
    const app = this.app;
    const sys = app.sys;
    const svg = $('systemMapSvg');
    $('tacHeaderTitle').textContent = sys.name;
    $('tacHeaderSub').textContent = `${sys.subtitle} · ${sys.threat}`;

    // Heliocentric 115 KM Orbital System Map (Central Star + Real Planet Orbits + Compass!)
    const cx = 320, cy = 200, scale = 174 / 112000;
    const toMap = (p) => [cx + p[0] * scale, cy - p[2] * scale];
    const star = sys.star;
    const starCol = star ? `rgb(${star.color.map((c) => Math.round(c * 255)).join(',')})` : '#f3c95b';
    const dangerR = star ? star.dangerRadius * scale : 18;

    let orbitSvg = '';
    for (const pl of sys.planets) {
      const rPx = Math.hypot(pl.pos[0], pl.pos[2]) * scale;
      orbitSvg += `<circle cx="${cx}" cy="${cy}" r="${rPx.toFixed(1)}" fill="none" stroke="rgba(176,218,236,0.16)" stroke-dasharray="4 6"/>`;
    }

    let html = `
      <defs>
        <radialGradient id="sunG" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#fff8e0"/>
          <stop offset="48%" stop-color="${starCol}" stop-opacity="0.82"/>
          <stop offset="100%" stop-color="${starCol}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <line x1="20" y1="${cy}" x2="620" y2="${cy}" stroke="rgba(176,218,236,0.08)"/>
      <line x1="${cx}" y1="12" x2="${cx}" y2="388" stroke="rgba(176,218,236,0.08)"/>
      <text x="${cx - 5}" y="22" fill="rgba(176,218,236,0.45)" font-size="9" font-family="VCR OSD Mono">С</text>
      <text x="${cx - 5}" y="392" fill="rgba(176,218,236,0.45)" font-size="9" font-family="VCR OSD Mono">Ю</text>
      <text x="606" y="${cy - 6}" fill="rgba(176,218,236,0.45)" font-size="9" font-family="VCR OSD Mono">В</text>
      <text x="24" y="${cy - 6}" fill="rgba(176,218,236,0.45)" font-size="9" font-family="VCR OSD Mono">З</text>
      ${orbitSvg}
      <circle cx="${cx}" cy="${cy}" r="${dangerR.toFixed(1)}" fill="rgba(240,101,67,0.10)" stroke="rgba(240,101,67,0.55)" stroke-dasharray="2 3"/>
      <circle cx="${cx}" cy="${cy}" r="18" fill="url(#sunG)"/>
      <circle cx="${cx}" cy="${cy}" r="6" fill="#fffbe8" stroke="${starCol}" stroke-width="1.5"/>
      <text x="${cx + 12}" y="${cy + 18}" fill="#ffcf72" font-size="8.5" font-family="VCR OSD Mono">${star ? star.name : 'ЗВЕЗДА'}</text>
    `;

    const targets = [];
    if (sys.station) {
      const [sx, sy] = toMap(sys.station.pos);
      targets.push({ id: sys.station.id, kind: 'station', name: sys.station.name, obj: sys.station });
      html += `
        <g class="map-node" data-map-id="${sys.station.id}">
          <polygon points="${sx},${sy - 8} ${sx + 8},${sy} ${sx},${sy + 8} ${sx - 8},${sy}" fill="rgba(114,214,232,0.22)" stroke="#72d6e8" stroke-width="1.5"/>
          <text x="${sx + 12}" y="${sy + 4}" fill="#72d6e8" font-size="10" font-family="VCR OSD Mono">${sys.station.name}</text>
        </g>
      `;
    }

    // Unscanned Black-Box weak signal pings
    for (const bb of app.blackBoxes) {
      if (bb.scanned) continue;
      const [bx, by] = toMap(bb.pos);
      html += `
        <g>
          <circle cx="${bx}" cy="${by}" r="5" fill="none" stroke="#d9a4ff" stroke-dasharray="2 2"/>
          <text x="${bx + 9}" y="${by + 3}" fill="#d9a4ff" font-size="8.5" font-family="VCR OSD Mono">СИГНАЛ</text>
        </g>
      `;
    }

    for (const pl of sys.planets) {
      const [px, py] = toMap(pl.pos);
      const col = `rgb(${pl.atmoColor.map((c) => Math.round(c * 255)).join(',')})`;
      targets.push({ id: pl.id, kind: 'planet', name: pl.name, obj: pl });
      const selected = (this.selectedMapId || app.waypointId) === pl.id;
      html += `
        <g class="map-node" data-map-id="${pl.id}">
          ${pl.hasRings ? `<ellipse cx="${px}" cy="${py}" rx="20" ry="6" fill="none" stroke="${col}" stroke-opacity="0.65" transform="rotate(-18 ${px} ${py})"/>` : ''}
          <circle cx="${px}" cy="${py}" r="11" fill="${col}" fill-opacity="0.35" stroke="${selected ? '#ffe28a' : col}" stroke-width="${selected ? 2.4 : 1.5}"/>
          <text x="${px + 16}" y="${py - 2}" fill="#edf5f8" font-size="11" font-family="VCR OSD Mono">${pl.name}</text>
          <text x="${px + 16}" y="${py + 10}" fill="rgba(196,218,228,0.65)" font-size="9" font-family="VCR OSD Mono">${pl.type}</text>
        </g>
      `;
    }

    const shipWorld = app.mode === 'surface' && app.activePlanet ? app.activePlanet.pos : app.ship.pos;
    const [ux, uy] = toMap(shipWorld);
    html += `<polygon points="${ux},${uy - 7} ${ux + 6},${uy + 6} ${ux - 6},${uy + 6}" fill="#f3c95b" stroke="#060d14" stroke-width="1"/>`;
    svg.innerHTML = html;

    if (!this.selectedMapId || !targets.some((t) => t.id === this.selectedMapId)) {
      this.selectedMapId = app.waypointId || sys.planets[0]?.id || targets[0]?.id || null;
    }
    for (const node of svg.querySelectorAll('[data-map-id]')) {
      node.addEventListener('click', () => {
        if (window.ESUI) window.ESUI.playSound('click');
        this.selectedMapId = node.dataset.mapId;
        this.renderSystemMap();
      });
    }

    const sel = targets.find((t) => t.id === this.selectedMapId) || targets[0];
    const infoEl = $('mapTargetInfo');
    if (sel && sel.kind === 'planet') {
      const pl = sel.obj;
      const d = app.mode === 'surface' && app.activePlanet?.id === pl.id ? 0 : Math.max(0, len(sub(pl.pos, app.ship.pos)) - pl.radius);
      infoEl.innerHTML = `
        <div style="font-size:15px;color:var(--es-gold)">${pl.name} · ${pl.type}</div>
        <div>${pl.desc}</div>
        <div>ДИСТАНЦИЯ: <span style="color:var(--es-cyan)">${d === 0 ? 'В АТМОСФЕРЕ' : formatDist(d)}</span></div>
        <es-button id="btnSetCourse" variant="primary" block>УСТАНОВИТЬ МАЯК КУРСА</es-button>
      `;
    } else if (sel) {
      const st = sel.obj;
      const d = app.mode === 'space' ? len(sub(st.pos, app.ship.pos)) : len(sub(st.pos, app.activePlanet.pos));
      infoEl.innerHTML = `
        <div style="font-size:15px;color:var(--es-cyan)">${st.name}</div>
        <div>${st.subtitle}. Ремонт корпуса и перезагрузка щитов автоматически активируются при подлёте к докам.</div>
        <div>ДИСТАНЦИЯ: <span style="color:var(--es-gold)">${formatDist(d)}</span></div>
        <es-button id="btnSetCourse" variant="primary" block>УСТАНОВИТЬ МАЯК КУРСА</es-button>
      `;
    } else {
      infoEl.innerHTML = `<div style="font-size:14px;color:var(--es-gold)">${sys.name}</div><div>${sys.subtitle}</div>`;
    }
    const courseBtn = $('btnSetCourse');
    if (courseBtn && sel) {
      courseBtn.addEventListener('click', () => {
        app.waypointId = sel.id;
        this.showToast(`КУРС ПРОЛОЖЕН: ${sel.name}`);
        app.closeTactical();
      });
    }

    const sysOrder = [
      { id: 'aetheris', label: 'ЭТЕРИС' },
      { id: 'ceto', label: 'ЦЕТО' },
      { id: 'kryon', label: 'КРИОН' },
      { id: 'erebus', label: 'ЭРЕБ' },
      { id: 'theia', label: 'ТЕЙЯ' },
    ];
    if (!this.selectedJumpSysId || this.selectedJumpSysId === sys.id || !SYSTEMS[this.selectedJumpSysId]) {
      this.selectedJumpSysId = (sysOrder.find((s) => s.id !== sys.id) || sysOrder[0]).id;
    }
    const sysBtnsEl = $('warpSystemBtns');
    if (sysBtnsEl) {
      sysBtnsEl.innerHTML = sysOrder.map((s) => {
        const isCur = s.id === sys.id;
        const isSel = s.id === this.selectedJumpSysId;
        return `<button type="button" class="warp-sys-btn ${isCur ? 'current' : ''} ${isSel ? 'selected' : ''}" data-jump-sys="${s.id}" ${isCur ? 'disabled' : ''}>${s.label}</button>`;
      }).join('');
      for (const btn of sysBtnsEl.querySelectorAll('[data-jump-sys]')) {
        btn.addEventListener('click', () => {
          const target = btn.dataset.jumpSys;
          if (!target || target === sys.id) return;
          if (window.ESUI) window.ESUI.playSound('click');
          this.selectedJumpSysId = target;
          this.renderSystemMap();
        });
      }
    }

    const other = SYSTEMS[this.selectedJumpSysId] || SYSTEMS.ceto;
    const canJump = app.mode === 'space' && !app.warping && app.entryState === 'none';
    $('warpTargetDesc').innerHTML = `
      ЦЕЛЬ ПРЫЖКА: <span style="color:var(--es-gold)">${other.name}</span><br>
      ${other.subtitle}<br>
      ${canJump ? 'Гравитационный гипердвигатель готов к активации.' : '<span style="color:var(--es-danger)">Выйдите в открытый космос (высота > 1150 м), чтобы активировать прыжок.</span>'}
    `;
    const jumpBtn = $('btnHyperjump');
    if (canJump) jumpBtn.removeAttribute('disabled');
    else jumpBtn.setAttribute('disabled', '');
    if (jumpBtn._label) jumpBtn._label.textContent = `ГРАВИ-ПРЫЖОК → ${other.name}`;
  }

  _bindPortCargoGridSell(container, fp, sysId) {
    if (!container) return;
    for (const cell of container.querySelectorAll('.cargo-cell.sellable[data-cargo-slot]')) {
      cell.addEventListener('click', () => {
        const idx = Number(cell.dataset.cargoSlot);
        const res = sellCargoSlot(fp, idx, sysId);
        if (res.ok) {
          this.app.audio.playPickup();
          this.showToast(`ПРОДАНО: ${res.good.name} (+${res.revenue} КР)`, 2.0);
          this.renderAirPort();
        }
      });
    }
  }

  renderAirPort() {
    const app = this.app;
    const fp = app.freeProgress || { credits: 0, upgrades: {}, cargo: {} };
    ensureCargoSlots(fp);
    const stats = app.getActiveShipStats();
    const credits = fp.credits || 0;
    const cargoUsed = getCargoCount(fp);
    const sysId = app.sys?.id || 'aetheris';
    const market = getMarketList(sysId, false);

    $('portCreditsBadge').textContent = `БАЛАНС: ${credits} КР`;
    $('portCargoBadge').textContent = `ТРЮМ: ${cargoUsed}/${MAX_CARGO_UNITS} Т`;

    for (const btn of document.querySelectorAll('#portTabs [data-port-tab]')) {
      btn.classList.toggle('active', btn.dataset.portTab === this.portTab);
    }
    const pTrade = $('portPanelTrade');
    const pBm = $('portPanelBlackMarket');
    const pBar = $('portPanelBar');
    if (pTrade) pTrade.hidden = this.portTab !== 'trade';
    if (pBm) pBm.hidden = this.portTab !== 'blackmarket';
    if (pBar) pBar.hidden = this.portTab !== 'bar';

    const goodsEl = $('portGoodsList');
    if (goodsEl) {
      goodsEl.innerHTML = market.map(({ good, buyPrice, sellPrice, trend, stock }) => {
        const held = Math.max(0, Math.floor(Number(fp.cargo?.[good.id]) || 0));
        const canBuy = credits >= buyPrice && cargoUsed < MAX_CARGO_UNITS && stock > 0;
        const canSell = held > 0;
        const arrow = trend === 'up' ? '▲' : trend === 'down' ? '▼' : '•';
        return `
          <div class="port-row">
            <div>
              <div class="port-row-title">${good.name} · В ТРЮМЕ: ${held} ${good.unit}</div>
              <div class="port-row-sub">${good.desc}</div>
              <div class="port-row-prices">
                <span>ПОКУПКА: ${buyPrice} КР ${arrow}</span>
                <span>ПРОДАЖА: ${sellPrice} КР</span>
                <span>ЗАПАС: ${stock}</span>
              </div>
            </div>
            <div class="port-row-actions">
              <button type="button" class="port-btn port-buy-btn" data-good-id="${good.id}" ${canBuy ? '' : 'disabled'}>+1 КУПИТЬ</button>
              <button type="button" class="port-btn sell port-sell-btn" data-good-id="${good.id}" ${canSell ? '' : 'disabled'}>-1 ПРОДАТЬ</button>
            </div>
          </div>
        `;
      }).join('');

      for (const b of goodsEl.querySelectorAll('.port-buy-btn')) {
        b.addEventListener('click', () => {
          app.buyTradeGood(b.dataset.goodId);
          this.renderAirPort();
        });
      }
      for (const b of goodsEl.querySelectorAll('.port-sell-btn')) {
        b.addEventListener('click', () => {
          app.sellTradeGood(b.dataset.goodId);
          this.renderAirPort();
        });
      }
    }

    const tradeGridEl = $('portCargoGridTrade');
    if (tradeGridEl) {
      tradeGridEl.innerHTML = renderPortCargoGridHtml(fp, true);
      this._bindPortCargoGridSell(tradeGridEl, fp, sysId);
    }

    const bmEl = $('portBlackMarketList');
    if (bmEl) {
      const bmList = getBlackMarketList(sysId);
      bmEl.innerHTML = bmList.map(({ good, buyPrice, sellPrice, trend, stock }) => {
        const held = Math.max(0, Math.floor(Number(fp.cargo?.[good.id]) || 0));
        const canBuy = credits >= buyPrice && cargoUsed < MAX_CARGO_UNITS && stock > 0;
        const canSell = held > 0;
        const arrow = trend === 'up' ? '▲' : trend === 'down' ? '▼' : '•';
        return `
          <div class="port-row">
            <div>
              <div class="port-row-title">${good.name} <span class="bm-tag">КОНТР.</span> · ${held} ${good.unit}</div>
              <div class="port-row-sub">${good.desc}</div>
              <div class="port-row-prices">
                <span>ПОКУПКА: ${buyPrice} КР ${arrow}</span>
                <span>ПРОДАЖА: ${sellPrice} КР</span>
                <span>ЗАПАС: ${stock}</span>
              </div>
            </div>
            <div class="port-row-actions">
              <button type="button" class="port-btn port-bm-buy-btn" data-good-id="${good.id}" ${canBuy ? '' : 'disabled'}>+1 КУПИТЬ</button>
              <button type="button" class="port-btn sell port-bm-sell-btn" data-good-id="${good.id}" ${canSell ? '' : 'disabled'}>-1 ПРОДАТЬ</button>
            </div>
          </div>
        `;
      }).join('');

      for (const b of bmEl.querySelectorAll('.port-bm-buy-btn')) {
        b.addEventListener('click', () => {
          app.buyTradeGood(b.dataset.goodId);
          this.renderAirPort();
        });
      }
      for (const b of bmEl.querySelectorAll('.port-bm-sell-btn')) {
        b.addEventListener('click', () => {
          app.sellTradeGood(b.dataset.goodId);
          this.renderAirPort();
        });
      }
    }

    const bmGridEl = $('portCargoGridBm');
    if (bmGridEl) {
      bmGridEl.innerHTML = renderPortCargoGridHtml(fp, true);
      this._bindPortCargoGridSell(bmGridEl, fp, sysId);
    }

    const rumorsEl = $('portBarRumors');
    if (rumorsEl) {
      const rumors = getTradeRumors(sysId);
      rumorsEl.innerHTML = `
        <div class="bar-card">
          <div class="bar-card-title">ТОРГОВЫЕ СЛУХИ СЕКТОРОВ</div>
          <div class="bar-card-body">
            ${rumors.length
              ? rumors.map((r) => `<div>• ${r.text}</div>`).join('')
              : '<div>Цены на бирже выровнялись — проверьте соседние системы.</div>'}
          </div>
        </div>
      `;
    }

    const intelEl = $('portBarIntel');
    if (intelEl) {
      const rumors = getTradeRumors(sysId);
      const best = rumors[0];
      intelEl.innerHTML = `
        <div class="bar-card intel">
          <div class="bar-card-title">РАЗВЕДДАННЫЕ ФРОНТИРА</div>
          <div class="bar-card-body">
            <div>• Сектор <b>ЭРЕБ</b>: заброшенная станция «Эреб-7» (7 обломков и дрейфующие грузы).</div>
            <div>• На орбитальных трассах замечены редкие грузовые транспортники и конвои из 3 истребителей.</div>
          </div>
        </div>
        <div class="bar-card broker">
          <div class="bar-card-title">БАРМЕН И БРОКЕР ПОРТА</div>
          <div class="bar-card-body">
            ${this.portBarTipText ? `<div style="color:var(--es-gold-bright);margin-bottom:4px">${this.portBarTipText}</div>` : ''}
            ${this.portBarIntelNote ? `<div style="color:var(--es-cyan);margin-bottom:4px">${this.portBarIntelNote}</div>` : ''}
            Свежие каналы спроса и координаты опасных секторов для перехвата.
          </div>
          <div class="bar-actions">
            <button type="button" class="port-btn" id="portBarTipBtn" ${credits >= 30 ? '' : 'disabled'}>СВЕЖАЯ НАВОДКА (30 КР)</button>
            <button type="button" class="port-btn sell" id="portBarIntelBtn">СЕКТОР «ЭРЕБ»</button>
          </div>
        </div>
      `;
      $('portBarTipBtn')?.addEventListener('click', () => {
        if ((fp.credits || 0) < 30) return;
        fp.credits -= 30;
        saveFreeProgress(fp);
        const fresh = getTradeRumors(sysId);
        const pick = fresh[0] || best;
        this.portBarTipText = pick
          ? `НАВОДКА БРОКЕРА: ${pick.text}`
          : 'НАВОДКА БРОКЕРА: везите облачный аэрогель с Нимбуса в систему Крион.';
        app.audio.playPickup();
        this.showToast('НАВОДКА ПОЛУЧЕНА (-30 КР)', 2.2);
        this.renderAirPort();
      });
      $('portBarIntelBtn')?.addEventListener('click', () => {
        this.portBarIntelNote = 'МАРШРУТ ЗАПИСАН: используйте 3D-карту [M] для прыжка в систему Эреб к руинам «Эреб-7».';
        app.audio.playUi?.('tab');
        this.showToast('ОРИЕНТИРОВКА НА «ЭРЕБ-7» СОХРАНЕНА', 2.2);
        this.renderAirPort();
      });
    }

    const repairCost = getRepairRearmCost(app.ship, app.missilesReady, fp);
    const sh = app.ship;
    $('portShipStatus').innerHTML = `
      ЩИТЫ: <span style="color:var(--es-cyan)">${Math.round(sh.shield)}/${stats.maxShield}</span> ·
      БРОНЯ: <span style="color:var(--es-gold)">${Math.round(sh.armor)}/${stats.maxArmor}</span> ·
      КОРПУС: <span style="color:var(--es-danger)">${Math.round(sh.hull)}/${stats.maxHull}</span><br>
      РАКЕТЫ: <span style="color:var(--es-gold-bright)">${app.missilesReady}/${stats.maxMissiles}</span> ·
      СТОИМОСТЬ ОБСЛУЖИВАНИЯ: <span style="color:var(--es-cyan)">${repairCost} КР</span>
    `;
    const repairBtn = $('btnPortRepair');
    const needsService = repairCost > 0 || sh.shield < stats.maxShield;
    if (needsService && credits >= repairCost) repairBtn.removeAttribute('disabled');
    else repairBtn.setAttribute('disabled', '');
    if (repairBtn._label) {
      repairBtn._label.textContent = needsService
        ? `ПОЧИНИТЬ И ПОПОЛНИТЬ РАКЕТЫ (${repairCost} КР)`
        : 'КОРАБЛЬ И БОЕКОМПЛЕКТ НА 100%';
    }

    const upgEl = $('portUpgradesList');
    if (upgEl) {
      upgEl.innerHTML = PORT_UPGRADES.map((u) => {
        const lv = clamp(Number(fp.upgrades?.[u.id]) || 0, 0, u.maxLevel);
        const maxed = lv >= u.maxLevel;
        const cost = maxed ? 0 : u.costs[lv];
        const canBuy = !maxed && credits >= cost;
        return `
          <div class="port-row">
            <div>
              <div class="port-row-title">${u.name} · УР. ${lv}/${u.maxLevel}</div>
              <div class="port-row-sub">${u.bonusDesc}</div>
            </div>
            <div class="port-row-actions">
              <button type="button" class="port-btn port-upg-btn" data-upg-id="${u.id}" ${canBuy ? '' : 'disabled'}>
                ${maxed ? 'МАКС.' : `УЛУЧШИТЬ · ${cost} КР`}
              </button>
            </div>
          </div>
        `;
      }).join('');

      for (const b of upgEl.querySelectorAll('.port-upg-btn')) {
        b.addEventListener('click', () => {
          app.buyPortUpgrade(b.dataset.upgId);
          this.renderAirPort();
        });
      }
    }
  }

  renderArchive() {
    const prog = this.app.progress;
    const stageDef = STORY_STAGES[prog.storyStage] || STORY_STAGES.done;
    $('archiveStageSummary').innerHTML = `
      <div style="color:var(--es-gold);margin-bottom:6px">${stageDef.title}</div>
      <div>${stageDef.objective(this.app.storyHudState)}</div>
    `;
    $('crewTrustCards').innerHTML = `
      <es-stat-card label="ДОВЕРИЕ · Д-Р ВАРГА" value="${prog.trustVarga}" accent="green" segments="4" filled="${clamp(prog.trustVarga + 1, 1, 4)}"></es-stat-card>
      <es-stat-card label="ДОВЕРИЕ · КОМ. КЕЛЛЕР" value="${prog.trustKeller}" accent="gold" segments="4" filled="${clamp(prog.trustKeller + 1, 1, 4)}"></es-stat-card>
      <es-stat-card label="РЕЗОНАНС · АРИАДНА" value="${prog.ariadneDrift}" accent="cyan" segments="4" filled="${clamp(prog.ariadneDrift + 1, 1, 4)}"></es-stat-card>
    `;

    const logsBox = $('archiveLogsList');
    if (!prog.discoveredLogs.length) {
      logsBox.innerHTML = `<div style="font-size:12px;color:var(--es-text-muted);line-height:1.5">Записей пока нет. Просканируйте корпус «Кондора» импульсным локатором [V] или найдите слабые радиомаяки чёрных ящиков в глубоком космосе.</div>`;
    } else {
      logsBox.innerHTML = prog.discoveredLogs.map((id) => {
        const log = ARCHIVE_LOGS[id];
        if (!log) return '';
        return `
          <div class="ae-log-card">
            <div class="ae-log-title">${log.title}</div>
            <div class="ae-log-author">${log.author}</div>
            <div class="ae-log-body">${log.body}</div>
          </div>
        `;
      }).join('');
    }
  }

  // -------------------------------------------------------------------------
  // Live Flight HUD Update
  // -------------------------------------------------------------------------
  updateFlightHud() {
    const app = this.app;
    const sh = app.ship;
    const prog = app.progress;
    const stats = app.getActiveShipStats ? app.getActiveShipStats() : SHIP_SPEC;

    $('barShield').style.width = `${clamp((sh.shield / stats.maxShield) * 100, 0, 100)}%`;
    $('barArmor').style.width = `${clamp((sh.armor / stats.maxArmor) * 100, 0, 100)}%`;
    $('barHull').style.width = `${clamp((sh.hull / stats.maxHull) * 100, 0, 100)}%`;

    // Ultra-Clean Minimalist Space HUD: hide cluttered archive pill & walls of mission text!
    const archBtn = $('hudArchiveBtn');
    if (archBtn) archBtn.hidden = true;
    const totalLogs = Object.keys(ARCHIVE_LOGS).length;
    $('hudArchiveCount').textContent = `${prog.discoveredLogs.length}/${totalLogs}`;

    const missionBox = $('hudMissionBox');
    const waveMeter = $('waveMeter');
    if (app.gameMode === 'free') {
      const enc = app.encounters;
      const cleared = enc ? enc.wavesCleared : 0;
      const perBoss = enc ? enc.wavesPerBoss : 3;
      const inCombatWave = app.mode === 'space' && ((enc && enc.waveActive) || (app.boss && app.boss.alive));
      if (missionBox) missionBox.hidden = !inCombatWave;
      $('hudMissionTitle').hidden = true;
      $('hudMissionObj').hidden = true;
      waveMeter.hidden = !inCombatWave;
      $('waveMeterLabel').textContent = `ВОЛНЫ ${cleared}/${perBoss}`;
      $('hudCredits').textContent = '';
      const pips = $('waveMeterPips')?.querySelectorAll('i') || [];
      pips.forEach((pip, idx) => pip.classList.toggle('done', idx < cleared));
    } else {
      if (missionBox) missionBox.hidden = false;
      $('hudMissionTitle').hidden = false;
      $('hudMissionObj').hidden = false;
      waveMeter.hidden = true;
      const stageDef = STORY_STAGES[prog.storyStage] || STORY_STAGES.done;
      $('hudMissionTitle').textContent = stageDef.title;
      $('hudMissionObj').textContent = stageDef.objective(app.storyHudState);
    }

    const bBox = $('bossBarBox');
    if (app.boss && app.boss.alive && app.mode === 'space' && !app.warping) {
      bBox.hidden = false;
      $('bossBarName').textContent = app.boss.name || 'СВЕРХТЯЖЁЛЫЙ КОРАБЛЬ';
      const pct = clamp((app.boss.hp / app.boss.maxHp) * 100, 0, 100);
      $('bossBarFill').style.width = `${pct.toFixed(1)}%`;
      $('bossBarPct').textContent = `${Math.ceil(pct)}%`;

      const sTrack = $('bossShieldTrack');
      if (app.boss.maxShield > 0) {
        sTrack.hidden = false;
        const sPct = clamp(((app.boss.shield || 0) / app.boss.maxShield) * 100, 0, 100);
        $('bossShieldFill').style.width = `${sPct.toFixed(1)}%`;
      } else {
        sTrack.hidden = true;
      }

      const zStrip = $('bossZonesStrip');
      if (Array.isArray(app.boss.zones) && app.boss.zones.length) {
        zStrip.hidden = false;
        zStrip.innerHTML = app.boss.zones.map((z) => {
          const zPct = z.alive ? Math.ceil(clamp((z.hp / z.maxHp) * 100, 0, 100)) : 0;
          return `<span class="boss-zone-chip ${z.alive ? '' : 'dead'}">${z.short || z.name}: ${z.alive ? `${zPct}%` : 'РАЗРУШЕНА'}</span>`;
        }).join('');
      } else {
        zStrip.hidden = true;
        zStrip.innerHTML = '';
      }
    } else {
      bBox.hidden = true;
    }

    $('arcHeat').setAttribute('stroke-dashoffset', String((60 * (1 - clamp(sh.heat, 0, 1))).toFixed(1)));
    $('arcBoost').setAttribute('stroke-dashoffset', String((60 * (1 - clamp(sh.boostEnergy, 0, 1))).toFixed(1)));

    // Virtual steering cursor & vector tether
    const vw = window.innerWidth, vh = window.innerHeight;
    const cx = vw * 0.5, cy = vh * 0.5;
    const ax = app.mouseAim[0], ay = app.mouseAim[1];
    const mx = cx + ax * (vw * 0.5), my = cy - ay * (vh * 0.5);
    const mag = Math.hypot(ax, ay);
    const showSteer = app.shipAlive && !app.warping && !(app.mode === 'space' && sh.cruiseOn) && mag > 0.04;
    const sLine = $('steerLine'), sDot = $('steerDot');
    if (showSteer) {
      sLine.setAttribute('x1', cx.toFixed(1)); sLine.setAttribute('y1', cy.toFixed(1));
      sLine.setAttribute('x2', mx.toFixed(1)); sLine.setAttribute('y2', my.toFixed(1));
      sLine.setAttribute('opacity', String(clamp((mag - 0.04) * 1.4, 0.12, 0.55).toFixed(2)));
      sDot.setAttribute('transform', `translate(${mx.toFixed(1)} ${my.toFixed(1)})`);
      sDot.setAttribute('opacity', '0.92');
    } else {
      sLine.setAttribute('opacity', '0');
      sDot.setAttribute('opacity', '0');
    }

    // Throttle micro-bar (0%..100% ONLY — zero reverse!)
    const th = clamp(sh.throttle, 0.0, 1.0);
    const tFill = $('throttleFill');
    tFill.style.bottom = '0%';
    tFill.style.height = `${Math.round(th * 100)}%`;
    tFill.style.background = sh.boost > 0.2 || sh.cruise > 0.2 ? 'var(--es-gold-bright)' : (th < 0.02 ? 'var(--es-cyan)' : 'var(--es-green)');
    $('throttleVal').textContent = sh.cruise > 0.2 ? 'КРЗ' : (th < 0.01 ? 'СТОП' : `${Math.round(th * 100)}%`);

    // Auto-Locked Enemy Central HUD (directly above reticle) + Off-Screen Directional Edge Marker!
    const lockedEnemy = app.shipAlive && !app.warping && app.entryState === 'none'
      ? app.getLockedEnemyInfo?.() : null;
    const tHud = $('targetHud');
    const edgeEl = $('lockedEdgeIndicator');
    if (lockedEnemy) {
      tHud.hidden = false;
      tHud.classList.toggle('is-boss', !!lockedEnemy.isBoss);
      $('targetHudIcon').innerHTML = pixelIcon(lockedEnemy.isBoss ? 'boss' : 'crosshair', 14);
      $('targetHudName').textContent = lockedEnemy.name;
      $('targetHudDist').textContent = formatDist(lockedEnemy.dist);
      $('targetHudSub').textContent = lockedEnemy.sub;

      const hpPct = clamp((lockedEnemy.hp / lockedEnemy.maxHp) * 100, 0, 100);
      $('targetHpFill').style.width = `${hpPct.toFixed(1)}%`;
      const shTrack = $('targetShieldTrack');
      if (lockedEnemy.maxShield > 0) {
        shTrack.hidden = false;
        $('targetShieldFill').style.width = `${clamp((lockedEnemy.shield / lockedEnemy.maxShield) * 100, 0, 100).toFixed(1)}%`;
        $('targetHpText').textContent = `ЩИТ ${Math.ceil(lockedEnemy.shield)} · КОРП ${Math.ceil(lockedEnemy.hp)}/${Math.round(lockedEnemy.maxHp)}`;
      } else {
        shTrack.hidden = true;
        $('targetHpText').textContent = `ПРОЧНОСТЬ ${Math.ceil(lockedEnemy.hp)} / ${Math.round(lockedEnemy.maxHp)}`;
      }
      $('targetCycleHint').hidden = (lockedEnemy.totalEnemies || 0) <= 1;

      // Off-Screen Edge Indicator (left / right / top / bottom chevron pointing toward locked target!)
      const eRel = sub(lockedEnemy.pos, app.cam.pos);
      const vx = dot(eRel, app.cam.basis[0]);
      const vy = dot(eRel, app.cam.basis[1]);
      const proj = app.renderer.projectToScreen(eRel, app.cam, vw, vh);
      const onScreen = proj.visible && proj.x > 34 && proj.x < vw - 34 && proj.y > 34 && proj.y < vh - 34;
      if (!onScreen) {
        let dx = vx;
        let dy = -vy;
        if (Math.hypot(dx, dy) < 1e-4) { dx = 1; dy = 0; }
        const inv = 1 / Math.hypot(dx, dy);
        dx *= inv;
        dy *= inv;
        const padX = 48;
        const padY = 44;
        const halfW = vw * 0.5 - padX;
        const halfH = vh * 0.5 - padY;
        const scaleEdge = Math.min(
          Math.abs(dx) > 1e-4 ? halfW / Math.abs(dx) : 1e9,
          Math.abs(dy) > 1e-4 ? halfH / Math.abs(dy) : 1e9
        );
        const ex = clamp(vw * 0.5 + dx * scaleEdge, padX, vw - padX);
        const ey = clamp(vh * 0.5 + dy * scaleEdge, padY, vh - padY);
        const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
        edgeEl.hidden = false;
        edgeEl.classList.toggle('is-boss', !!lockedEnemy.isBoss);
        edgeEl.style.left = `${ex.toFixed(1)}px`;
        edgeEl.style.top = `${ey.toFixed(1)}px`;
        $('lockedEdgeArrow').style.transform = `rotate(${deg.toFixed(1)}deg)`;
        $('lockedEdgeLabel').textContent = `${lockedEnemy.isBoss ? 'БОСС' : 'ЦЕЛЬ'} · ${formatDist(lockedEnemy.dist)}`;
      } else {
        edgeEl.hidden = true;
      }
    } else {
      tHud.hidden = true;
      edgeEl.hidden = true;
    }

    // Predictive lead pip
    const lLine = $('leadLine'), lPip = $('leadPip');
    const lead = app.shipAlive && !app.warping ? app.getNearestLeadTarget() : null;
    if (lead) {
      const drRel = sub(lead.drone.pos, app.cam.pos);
      const ldRel = sub(lead.leadPos, app.cam.pos);
      const pDr = app.renderer.projectToScreen(drRel, app.cam, vw, vh);
      const pLd = app.renderer.projectToScreen(ldRel, app.cam, vw, vh);
      if (pDr.visible && pLd.visible && pLd.x > 16 && pLd.x < vw - 16 && pLd.y > 16 && pLd.y < vh - 16) {
        lLine.setAttribute('x1', pDr.x.toFixed(1)); lLine.setAttribute('y1', pDr.y.toFixed(1));
        lLine.setAttribute('x2', pLd.x.toFixed(1)); lLine.setAttribute('y2', pLd.y.toFixed(1));
        lLine.setAttribute('opacity', '0.68');
        lPip.setAttribute('transform', `translate(${pLd.x.toFixed(1)} ${pLd.y.toFixed(1)})`);
        lPip.setAttribute('opacity', '0.96');
      } else { lLine.setAttribute('opacity', '0'); lPip.setAttribute('opacity', '0'); }
    } else { lLine.setAttribute('opacity', '0'); lPip.setAttribute('opacity', '0'); }

    // 2s Gaze lock ring + [C] prompt
    const lockP = app.shipAlive && app.mode === 'space' && !app.warping && app.entryState === 'none'
      ? clamp(app.gazeLockProgress || 0, 0, 1) : 0;
    const lockRing = $('lockRing');
    lockRing.setAttribute('opacity', lockP > 0.02 ? '0.95' : '0');
    lockRing.setAttribute('stroke-dashoffset', String((151 * (1 - lockP)).toFixed(1)));
    lockRing.setAttribute('stroke', lockP >= 0.99 ? '#ffe58f' : '#72d6e8');

    const promptEl = $('cruisePrompt');
    if (app.shipAlive && app.mode === 'space' && !app.warping && app.entryState === 'none' && !sh.cruiseOn && app.gazeLockedTarget && !(app.transitions?.active && app.transitions.lockedInputs)) {
      promptEl.hidden = false;
      $('cruisePromptText').textContent = `КРУИЗ → ${app.gazeLockedTarget.name}`;
    } else {
      promptEl.hidden = true;
    }

    // Re-entry / Solar Corona hull temperature strip, AGCAS badge & EVERSPACE 2 Cruise Signal Banner
    const heatDisp = Math.max(app.reentryHeat, app.solarHeat || 0);
    const rBox = $('reentryBox');
    if (heatDisp > 0.06 && app.shipAlive) {
      rBox.hidden = false;
      $('reentryTemp').textContent = `${Math.round(280 + heatDisp * 1420)}°C`;
      $('reentryFill').style.width = `${Math.round(clamp(heatDisp, 0, 1) * 100)}%`;
    } else {
      rBox.hidden = true;
    }
    $('agcasBadge').hidden = !(app.mode === 'surface' && app.agcasActive && app.shipAlive);

    const ceBox = $('cruiseEventBanner');
    if (app.pendingCruiseEvent && app.mode === 'space' && app.shipAlive && !app.warping) {
      ceBox.hidden = false;
      ceBox.classList.toggle('danger', app.pendingCruiseEvent.type.tone === 'danger');
      $('ceTitle').textContent = app.pendingCruiseEvent.type.alert;
      $('ceSub').textContent = `ВЫЙТИ В ТОЧКУ СОБЫТИЯ (${Math.ceil(app.pendingCruiseEvent.timer)}С)`;
      $('ceFill').style.width = `${Math.round(clamp(app.pendingCruiseEvent.timer / app.pendingCruiseEvent.maxTimer, 0, 1) * 100)}%`;
    } else {
      ceBox.hidden = true;
    }

    // Hide legacy 2D SVG cockpit overlay whenever the real 3D Wasp GLB cockpit is active!
    const has3dCockpit = !!app.renderer.glb?.cockpitWasp;
    $('cockpitFrame').classList.toggle('on', app.cameraMode === 1 && app.shipAlive && !has3dCockpit);

    const spd = Math.round(len(sh.vel));
    $('hudSpeed').textContent = `${String(spd).padStart(3, '0')} М/С`;
    $('hudCamName').textContent = ['СЗАДИ', 'КАБИНА', 'СВОБОДНЫЙ'][app.cameraMode];
    const zoneEl = $('hudZonePill');
    const showZone = (app.sectorBannerTimer || 0) > 0;
    zoneEl.hidden = !showZone;
    if (app.mode === 'surface' && app.activePlanet) {
      zoneEl.innerHTML = `<b>${app.activePlanet.name}</b> · ${app.activePlanet.type}`;
      $('hudAlt').textContent = `ВЫС ${Math.max(0, Math.round(sh.altitude))} М`;
    } else {
      zoneEl.innerHTML = `<b>${app.sys.name}</b>`;
      $('hudAlt').textContent = app.entryState === 'descending' ? 'АТМОСФЕРА' : (sh.cruise > 0.2 ? 'КРУИЗ' : 'КОСМОС');
    }

    // Minimalist contextual alerts (critical flight/combat events ONLY — zero spam!)
    if (!app.shipAlive) {
      this.setAlert('КОРПУС РАЗРУШЕН');
    } else if ((app.incomingMissileWarn || 0) > 0) {
      this.setAlert('РАКЕТНАЯ АТАКА · БОЧКА [R]');
    } else if (app.mode === 'space' && app.blackHoleWarn && app.sys.blackHole) {
      this.setAlert(
        app.blackHoleWarnStage >= 2
          ? 'ИИ · КРИТИЧЕСКОЕ ПРИТЯЖЕНИЕ «ТЕЙИ» — АВТОРАЗВОРОТ'
          : 'ИИ · ВЫСОКАЯ УГРОЗА ПРИТЯЖЕНИЯ — ОТДАЛИТЕСЬ',
      );
    } else if (app.mode === 'space' && (app.solarHeat || 0) > 0.14 && app.sys.star) {
      this.setAlert(`ОПАСНОСТЬ: КОРОНА ${app.sys.star.name}`);
    } else if (app.mode === 'space' && app.starAvoiding && app.sys.star) {
      this.setAlert(`ОБЛЁТ ${app.sys.star.name}`);
    } else if (app.gameMode === 'free' && app.mode === 'space' && app.encounters?.bossWarningTimer > 0) {
      this.setAlert(`БОСС СЕКТОРА · ${Math.ceil(app.encounters.bossWarningTimer)}С`);
    } else if (app.entryState === 'descending' && app.entryPhaseText) {
      this.setAlert(app.entryPhaseText);
    } else if (app.mode === 'space' && app.nearStation && app.nearStationObj && app.entryState === 'none') {
      this.setAlert(`[F] СТЫКОВКА В ДОК · ${app.nearStationObj.name}`);
    } else if (app.mode === 'space' && app.orbitalCandidatePlanet) {
      this.setAlert(`[F] ВОЙТИ В АТМОСФЕРУ · ${app.orbitalCandidatePlanet.name}`);
    } else if (app.mode === 'surface' && app.nearAirPort && app.airPort) {
      this.setAlert(`[F] ПОРТ «АЭРОС»`);
    } else if (app.mode === 'surface' && app.exitPhaseText) {
      this.setAlert(app.exitPhaseText);
    } else if (app.mode === 'space' && sh.cruiseOn) {
      const tgt = app.cruiseTarget ? `КРУИЗ → ${app.cruiseTarget.name}` : 'КРУИЗ';
      this.setAlert(`${tgt} · МЫШЬ 360° · [C] СТОП`);
    } else {
      this.setAlert('');
    }

    this._syncCombatHud(app);
    this.syncCutsceneBar(app.transitions);
    this._render3dMarkers();
    this.updateTelemetry(false);
  }

  _render3dMarkers() {
    const app = this.app;
    const layer = $('markersLayer');
    const vw = window.innerWidth, vh = window.innerHeight;
    const markers = [];
    const lockedId = app.gazeLockedTarget?.id || app.cruiseTarget?.id || null;

    if (app.mode === 'space' && !app.warping && app.entryState === 'none') {
      // Physical Central Star hazard marker
      if (app.sys.star) {
        const starRel = sub(app.sys.star.pos, app.cam.pos);
        const starDist = Math.max(0, len(starRel) - app.sys.star.radius);
        const sp = app.renderer.projectToScreen(starRel, app.cam, vw, vh);
        if (sp.visible && sp.x > 24 && sp.x < vw - 24 && sp.y > 24 && sp.y < vh - 24) {
          markers.push({
            cls: 'star', x: sp.x, y: sp.y,
            label: `${app.sys.star.name} · ${formatDist(starDist)}`,
          });
        }
      }

      // Supermassive Black Hole & Venator Flagship markers in Theia sector
      if (app.sys.blackHole) {
        const bhRel = sub(app.sys.blackHole.pos, app.cam.pos);
        const bhP = app.renderer.projectToScreen(bhRel, app.cam, vw, vh);
        if (bhP.visible && bhP.x > 24 && bhP.x < vw - 24 && bhP.y > 24 && bhP.y < vh - 24) {
          markers.push({
            cls: 'star blackhole', x: bhP.x, y: bhP.y,
            label: `${app.sys.blackHole.name} · ${formatDist(len(bhRel))}`,
          });
        }
      }
      if (app.sys.venator) {
        const vRel = sub(app.sys.venator.pos, app.cam.pos);
        const vP = app.renderer.projectToScreen(vRel, app.cam, vw, vh);
        if (vP.visible && vP.x > 20 && vP.x < vw - 20 && vP.y > 20 && vP.y < vh - 20) {
          markers.push({
            cls: `station ${app.waypointId === app.sys.venator.id ? 'waypoint' : ''} ${lockedId === app.sys.venator.id ? 'locked' : ''}`,
            x: vP.x, y: vP.y, label: `${app.sys.venator.name} · ${formatDist(len(vRel))}`,
          });
        }
      }

      const allStations = [
        ...(app.sys.station ? [app.sys.station] : []),
        ...(app.sys.extraStations || []),
      ];
      for (const stObj of allStations) {
        const stRel = sub(stObj.pos, app.cam.pos);
        const stP = app.renderer.projectToScreen(stRel, app.cam, vw, vh);
        if (stP.visible && stP.x > 20 && stP.x < vw - 20 && stP.y > 20 && stP.y < vh - 20) {
          markers.push({
            cls: `station ${app.waypointId === stObj.id ? 'waypoint' : ''} ${lockedId === stObj.id ? 'locked' : ''}`,
            x: stP.x, y: stP.y, label: `${stObj.name} · ${formatDist(len(stRel))}`,
          });
        }
      }

      if (app.sys.abandonedStation) {
        const ab = app.sys.abandonedStation;
        const abRel = sub(ab.pos, app.cam.pos);
        const abP = app.renderer.projectToScreen(abRel, app.cam, vw, vh);
        if (abP.visible && abP.x > 20 && abP.x < vw - 20 && abP.y > 20 && abP.y < vh - 20) {
          markers.push({
            cls: `signal ${app.waypointId === ab.id ? 'waypoint' : ''} ${lockedId === ab.id ? 'locked' : ''}`,
            x: abP.x, y: abP.y, label: `${ab.name} · ${formatDist(len(abRel))}`,
          });
        }
      }

      for (const pl of app.sys.planets) {
        const rel = sub(pl.pos, app.cam.pos);
        const surfDist = Math.max(0, len(rel) - pl.radius);
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({
            cls: `planet ${app.waypointId === pl.id ? 'waypoint' : ''} ${lockedId === pl.id ? 'locked' : ''}`,
            x: p.x, y: p.y, label: `${pl.name} · ${formatDist(surfDist)}`,
          });
        }
      }

      for (const npc of app.npcs) {
        if (!npc.alive || !npc.isStoryTarget) continue;
        const rel = sub(npc.pos, app.cam.pos);
        const d = len(rel);
        if (d > 28000) continue;
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({
            cls: 'objective',
            x: p.x, y: p.y, label: `${npc.name} · ${formatDist(d)}`,
          });
        }
      }

      // Weak deep-space Black Box signals (only within 8km so cosmos stays spacious!)
      for (const bb of app.blackBoxes) {
        if (bb.scanned) continue;
        const rel = sub(bb.pos, app.cam.pos);
        const d = len(rel);
        if (d > 8000) continue;
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({ cls: 'signal', x: p.x, y: p.y, label: `СИГНАЛ · ${formatDist(d)}` });
        }
      }

      for (const tr of (app.worldTransports || [])) {
        if (!tr.alive) continue;
        const rel = sub(tr.pos, app.cam.pos);
        const d = len(rel);
        if (d > 18000) continue;
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          const isLocked = app.lockedEnemy?.obj === tr;
          markers.push({
            cls: isLocked ? 'enemy locked' : 'signal',
            x: p.x, y: p.y,
            label: `${tr.name} · ${formatDist(d)}`,
            hp: clamp(tr.hp / tr.maxHp, 0, 1),
          });
        }
      }

      if (app.gameMode === 'free' && app.encounters?.combatZonePos && !app.boss?.alive) {
        const czRel = sub(app.encounters.combatZonePos, app.cam.pos);
        const czDist = len(czRel);
        if (czDist > 650) {
          const czP = app.renderer.projectToScreen(czRel, app.cam, vw, vh);
          if (czP.visible && czP.x > 20 && czP.x < vw - 20 && czP.y > 20 && czP.y < vh - 20) {
            markers.push({
              cls: 'objective', x: czP.x, y: czP.y,
              label: `БОЕВАЯ ЗОНА · ${formatDist(czDist)}`,
            });
          }
        }
      }

      if (app.boss && app.boss.alive) {
        const rel = sub(app.boss.pos, app.cam.pos);
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({
            cls: 'enemy objective', x: p.x, y: p.y,
            label: `${app.boss.name} · ${formatDist(len(rel))}`,
            hp: clamp(app.boss.hp / app.boss.maxHp, 0, 1),
          });
        }
        if (Array.isArray(app.boss.zones)) {
          for (const z of app.boss.zones) {
            if (!z.alive) continue;
            const zPos = z.worldPos || app.encounters?.getZoneWorldPos(app.boss, z);
            if (!zPos) continue;
            const zRel = sub(zPos, app.cam.pos);
            const zd = len(zRel);
            if (zd > 3600) continue;
            const zp = app.renderer.projectToScreen(zRel, app.cam, vw, vh);
            if (zp.visible && zp.x > 20 && zp.x < vw - 20 && zp.y > 20 && zp.y < vh - 20) {
              markers.push({
                cls: 'boss-zone', x: zp.x, y: zp.y,
                label: `${z.short || z.name}`,
                hp: clamp(z.hp / z.maxHp, 0, 1),
              });
            }
          }
        }
      }
    } else if (app.mode === 'surface') {
      // Airborne Trading Port («ПОРТ «АЭРОС»») & orbiting shuttle on Nimbus
      if (app.airPort) {
        const rel = app.wrapSurfaceRel(app.airPort.pos);
        const d = len(rel);
        const p = app.renderer.projectToScreen([rel[0], rel[1] + 55, rel[2]], app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({ cls: 'station objective', x: p.x, y: p.y, label: `ПОРТ «АЭРОС» · ${Math.round(d)} М` });
        }
      }
      for (const npc of app.npcs) {
        if (!npc.alive || !npc.isStoryTarget) continue;
        const rel = app.wrapSurfaceRel(npc.pos);
        const d = len(rel);
        if (d > 2800) continue;
        const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({ cls: 'ally', x: p.x, y: p.y, label: `${npc.name} · ${Math.round(d)} М` });
        }
      }
      // Suspended Aerial Telemetry Buoys in planetary sky!
      for (const b of app.aeroBuoys) {
        if (b.scanned) continue;
        const rel = app.wrapSurfaceRel(b.pos);
        const d = len(rel);
        const p = app.renderer.projectToScreen([rel[0], rel[1] + 24, rel[2]], app.cam, vw, vh);
        if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
          markers.push({ cls: 'objective', x: p.x, y: p.y, label: `${b.name} · ${Math.round(d)} М` });
        }
      }
    }

    for (const dr of app.drones) {
      if (!dr.alive) continue;
      const rel = sub(dr.pos, app.cam.pos);
      const d = len(rel);
      const maxRange = (dr.isConvoy || dr.isTransport || dr.kind === 'freighter') ? 18000 : 8000;
      if (d > maxRange) continue;
      const p = app.renderer.projectToScreen(rel, app.cam, vw, vh);
      if (p.visible && p.x > 20 && p.x < vw - 20 && p.y > 20 && p.y < vh - 20) {
        const isLocked = app.lockedEnemy?.obj === dr;
        markers.push({
          cls: isLocked ? 'enemy locked' : (dr.isTransport && dr.faction !== 'enemy' ? 'signal' : 'enemy'),
          x: p.x, y: p.y,
          label: `${dr.name || 'ДРОН'} · ${formatDist(d)}`,
          hp: clamp(dr.hp / dr.maxHp, 0, 1),
        });
      }
    }

    layer.innerHTML = markers.map((m) => `
      <div class="ae-marker ${m.cls}" style="left:${m.x.toFixed(1)}px;top:${m.y.toFixed(1)}px">
        <div class="ae-diamond"></div>
        ${m.hp !== undefined ? `<div class="ae-hp-mini"><i style="width:${Math.round(m.hp * 100)}%"></i></div>` : ''}
        <div class="ae-marker-lbl">${m.label}</div>
      </div>
    `).join('');
  }
}
