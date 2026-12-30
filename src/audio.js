// ============================================================================
// AETHERION — Procedural Web Audio Synthesizer (Zero External Samples)
// Engines, atmospheric re-entry wind/plasma, hyperdrive warp, weapons & UI FX.
// ============================================================================

import { clamp } from './math.js';

export class AetherionAudio {
  constructor() {
    this.ac = null;
    this.muted = true;
    this.volume = 0.85;
    this.paused = false;
    this.noiseBuf = null;
    this.master = null;
    this.worldBus = null;
    this.uiBus = null;
    this.engineOsc1 = null;
    this.engineOsc2 = null;
    this.engineGain = null;
    this.windGain = null;
    this.windFilter = null;
    this._lastPlayAt = Object.create(null);
  }

  _canPlay(key, minIntervalMs = 35) {
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    const prev = this._lastPlayAt[key] || 0;
    if (now - prev < minIntervalMs) return false;
    this._lastPlayAt[key] = now;
    return true;
  }

  _isCombatReady() {
    return !!(this.ac && !this.muted && !this.paused && this.ac.state !== 'suspended');
  }

  _init() {
    if (this.ac) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC({ latencyHint: 'interactive' });
    this.ac = ac;

    this.master = ac.createGain();
    this.master.gain.value = 0;
    this.master.connect(ac.destination);

    this.worldBus = ac.createGain();
    this.worldBus.gain.value = 1;
    this.worldBus.connect(this.master);

    this.uiBus = ac.createGain();
    this.uiBus.gain.value = 0.9;
    this.uiBus.connect(this.master);

    // Reusable 2-second white noise buffer
    const len = ac.sampleRate * 2;
    this.noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
    const ch = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;

    // Continuous dual-oscillator starfighter turbine hum
    const engFilter = ac.createBiquadFilter();
    engFilter.type = 'lowpass';
    engFilter.frequency.value = 420;
    this.engineGain = ac.createGain();
    this.engineGain.gain.value = 0.0;
    engFilter.connect(this.engineGain);
    this.engineGain.connect(this.worldBus);

    this.engineOsc1 = ac.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 54;
    this.engineOsc1.connect(engFilter);
    this.engineOsc1.start();

    this.engineOsc2 = ac.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 108.5;
    this.engineOsc2.connect(engFilter);
    this.engineOsc2.start();
    this.engineFilter = engFilter;

    // Continuous filtered noise for atmospheric wind / re-entry plasma / warp hum
    const windSrc = ac.createBufferSource();
    windSrc.buffer = this.noiseBuf;
    windSrc.loop = true;
    this.windFilter = ac.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 320;
    this.windFilter.Q.value = 1.4;
    this.windGain = ac.createGain();
    this.windGain.gain.value = 0.0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.worldBus);
    windSrc.start();
  }

  setVolume(percent) {
    this.volume = clamp(percent / 100, 0, 1);
    if (this.ac && !this.muted) {
      this.master.gain.setTargetAtTime(this.volume * 0.72, this.ac.currentTime, 0.025);
    }
  }

  setPaused(isPaused) {
    this.paused = isPaused;
    if (!this.ac || this.muted) return;
    const t = this.ac.currentTime;
    this.worldBus.gain.setTargetAtTime(isPaused ? 0.0 : 1.0, t, 0.04);
  }

  toggle(forceState = null) {
    this._init();
    if (!this.ac) return !this.muted;
    const nextMuted = forceState === null ? !this.muted : !forceState;
    this.muted = nextMuted;
    const t = this.ac.currentTime;
    if (!this.muted) {
      this.ac.resume();
      this.master.gain.setTargetAtTime(this.volume * 0.72, t, 0.025);
      this.worldBus.gain.setTargetAtTime(this.paused ? 0.0 : 1.0, t, 0.03);
      this.playUi('click');
    } else {
      this.master.gain.setTargetAtTime(0.0, t, 0.015);
    }
    return !this.muted;
  }

  updateFlight(speedNorm, boost, cruise, atmo, reentryHeat, warp, storm = 0) {
    if (!this.ac || this.muted || this.paused) return;
    const t = this.ac.currentTime;
    const freq = 48 + speedNorm * 44 + boost * 36 + cruise * 55 + warp * 95;
    this.engineOsc1.frequency.setTargetAtTime(freq, t, 0.06);
    this.engineOsc2.frequency.setTargetAtTime(freq * 2.02, t, 0.06);
    this.engineFilter.frequency.setTargetAtTime(280 + speedNorm * 420 + boost * 750 + warp * 1400, t, 0.08);
    this.engineGain.gain.setTargetAtTime(0.065 + speedNorm * 0.06 + boost * 0.07 + warp * 0.09, t, 0.08);

    const windVol = atmo * speedNorm * 0.09 + reentryHeat * 0.24 + warp * 0.16 + storm * 0.11;
    const windHz = 260 + atmo * 340 + reentryHeat * 780 + warp * 920 + storm * 260;
    this.windFilter.frequency.setTargetAtTime(windHz, t, 0.08);
    this.windGain.gain.setTargetAtTime(clamp(windVol, 0, 0.36), t, 0.07);
  }

  _tone(freq0, freq1, dur, vol, type = 'triangle', bus = null, delay = 0) {
    if (!this.ac || this.muted || this.ac.state === 'suspended') return;
    try {
      const ac = this.ac;
      const startAt = ac.currentTime + Math.max(0, Number.isFinite(delay) ? delay : 0);
      const d = Math.max(0.01, Number.isFinite(dur) ? dur : 0.01);
      const f0 = Math.max(20, Number.isFinite(freq0) ? freq0 : 20);
      const f1 = Math.max(20, Number.isFinite(freq1) ? freq1 : 20);
      const v = clamp(Number.isFinite(vol) ? vol : 0.05, 0.001, 0.65);

      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f0, startAt);
      osc.frequency.exponentialRampToValueAtTime(f1, startAt + d);
      g.gain.setValueAtTime(v, startAt);
      g.gain.exponentialRampToValueAtTime(0.0008, startAt + d);
      osc.connect(g);
      g.connect(bus || this.worldBus);
      osc.start(startAt);
      osc.stop(startAt + d + 0.01);
    } catch (_) { /* ignore WebAudio state edge cases */ }
  }

  _noiseBurst(dur, vol, cutoff, q = 1.0, delay = 0) {
    if (!this.ac || this.muted || !this.noiseBuf || this.ac.state === 'suspended') return;
    try {
      const ac = this.ac;
      const startAt = ac.currentTime + Math.max(0, Number.isFinite(delay) ? delay : 0);
      const d = Math.max(0.01, Number.isFinite(dur) ? dur : 0.01);
      const cut = Math.max(20, Number.isFinite(cutoff) ? cutoff : 200);
      const cutEnd = Math.max(20, cut * 0.2);
      const v = clamp(Number.isFinite(vol) ? vol : 0.05, 0.001, 0.65);

      const src = ac.createBufferSource();
      src.buffer = this.noiseBuf;
      const f = ac.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(cut, startAt);
      f.frequency.exponentialRampToValueAtTime(cutEnd, startAt + d);
      f.Q.value = Math.max(0.1, Number.isFinite(q) ? q : 1.0);
      const g = ac.createGain();
      g.gain.setValueAtTime(v, startAt);
      g.gain.exponentialRampToValueAtTime(0.001, startAt + d);
      src.connect(f);
      f.connect(g);
      g.connect(this.worldBus);
      src.start(startAt, Math.random() * 1.2, d);
    } catch (_) { /* ignore WebAudio state edge cases */ }
  }

  playUi(type) {
    if (!this.ac || this.muted || this.ac.state === 'suspended') return;
    if (type === 'hover') this._tone(920, 1140, 0.032, 0.038, 'sine', this.uiBus);
    else if (type === 'click') this._tone(580, 880, 0.065, 0.085, 'triangle', this.uiBus);
    else if (type === 'toggle') this._tone(440, 740, 0.07, 0.08, 'triangle', this.uiBus);
    else if (type === 'tab') this._tone(660, 520, 0.065, 0.07, 'sine', this.uiBus);
    else if (type === 'back') this._tone(520, 320, 0.08, 0.08, 'triangle', this.uiBus);
  }

  playLaser() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended' || !this._canPlay('laser', 28)) return;
    const jitter = 1 + (Math.random() * 2 - 1) * 0.06; // ±6% pitch jitter
    // Crisp plasma punch transient + resonant sawtooth sweep
    this._tone(1060 * jitter, 220 * jitter, 0.042, 0.11, 'triangle');
    this._tone(720 * jitter, 155 * jitter, 0.105, 0.13, 'sawtooth');
    this._noiseBurst(0.048, 0.085, 3200 * jitter, 1.3);
  }

  playMissile() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this._tone(240, 620, 0.24, 0.14, 'sawtooth');
    this._noiseBurst(0.32, 0.16, 1800, 1.5);
  }

  playHitTyped(surface = 'hull', weapon = 'laser', crit = false) {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended' || !this._canPlay('hit', 35)) return;
    const isMissile = weapon === 'missile';
    const jitter = 1 + (Math.random() * 2 - 1) * 0.06;

    if (surface === 'shield') {
      // Crystalline FM-like shield chirp
      this._tone(1380 * jitter, 680 * jitter, 0.085, 0.10, 'sine');
      this._tone(2160 * jitter, 1180 * jitter, 0.065, 0.065, 'triangle');
      this._noiseBurst(0.045, 0.055, 4200, 2.2);
    } else {
      // Punchy metallic hull noise + sub-bass thump
      this._tone((isMissile ? 190 : 275) * jitter, 68, isMissile ? 0.12 : 0.085, isMissile ? 0.16 : 0.13, 'square');
      this._tone(115 * jitter, 42, 0.095, 0.14, 'triangle');
      this._noiseBurst(0.08, 0.12, 1700, 1.1);
    }

    if (crit || surface === 'crit') {
      // Harmonic dual-ping crit confirm
      this._tone(1480 * jitter, 1980 * jitter, 0.075, 0.085, 'sine', this.uiBus);
      this._tone(1980 * jitter, 2460 * jitter, 0.095, 0.075, 'triangle', this.uiBus, 0.032);
    }
  }

  playHit() {
    if (!this.ac || this.muted || this.paused) return;
    this.playHitTyped('hull', 'laser', false);
  }

  playShieldBreak() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended' || !this._canPlay('shieldBreak', 90)) return;
    // Descending electric capacitor discharge + crisp shatter crack
    this._tone(1680, 140, 0.28, 0.15, 'sawtooth');
    this._tone(960, 88, 0.24, 0.11, 'sine', null, 0.02);
    this._noiseBurst(0.18, 0.18, 4400, 2.4);
  }

  playKillConfirm() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended' || !this._canPlay('killConfirm', 75)) return;
    // Crisp punchy boom + tactical confirm chime
    this._tone(160, 38, 0.22, 0.18, 'sawtooth');
    this._noiseBurst(0.16, 0.16, 1500, 1.2);
    this._tone(880, 1320, 0.085, 0.085, 'triangle', this.uiBus, 0.03);
    this._tone(1320, 1760, 0.11, 0.08, 'sine', this.uiBus, 0.09);
  }

  playLockTick(progress = 0) {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended' || !this._canPlay('lockTick', 65)) return;
    const p = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
    const freq = 520 + p * 460;
    this._tone(freq, freq * 1.12, 0.045, 0.065, 'sine', this.uiBus);
  }

  playExplosion(big = false) {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this._tone(big ? 115 : 155, 28, big ? 0.65 : 0.42, big ? 0.28 : 0.2, 'sawtooth');
    this._noiseBurst(big ? 0.72 : 0.44, big ? 0.34 : 0.24, big ? 950 : 1250);
  }

  playPickup() {
    if (!this.ac || this.muted || this.ac.state === 'suspended') return;
    this._tone(540, 860, 0.09, 0.1, 'sine', this.uiBus);
    this._tone(860, 1280, 0.11, 0.09, 'sine', this.uiBus, 0.065);
  }

  playShieldPulse() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this._tone(180, 780, 0.38, 0.18, 'sine');
    this._noiseBurst(0.26, 0.14, 2400);
  }

  playLevelUp() {
    if (!this.ac || this.muted || this.ac.state === 'suspended') return;
    const notes = [440, 554, 659, 880];
    notes.forEach((n, i) => {
      this._tone(n, n * 1.02, 0.16, 0.1, 'triangle', this.uiBus, i * 0.08);
    });
  }

  playHyperdrive() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this._tone(68, 220, 1.35, 0.22, 'sawtooth');
    this._tone(136, 440, 1.35, 0.12, 'triangle');
    this._noiseBurst(1.35, 0.16, 1200, 2.5);
  }

  playGravityBurst() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this._tone(520, 46, 0.85, 0.30, 'sawtooth');
    this._noiseBurst(1.6, 0.28, 2400, 1.6);
  }

  playLockReady() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended' || !this._canPlay('lockReady', 120)) return;
    this._tone(740, 1120, 0.08, 0.09, 'sine', this.uiBus);
    this._tone(1120, 1480, 0.11, 0.085, 'triangle', this.uiBus, 0.07);
  }

  playBreakup() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this.playExplosion(true);
    this._noiseBurst(0.55, 0.26, 780, 1.2, 0.16);
    this._tone(140, 34, 0.55, 0.22, 'square', null, 0.24);
  }

  // Dusk Sim-inspired two-stage missile launch (pylon clunk -> rocket motor ignition roar!)
  playMissileIgnition() {
    if (!this.ac || this.muted || this.paused) return;
    if (this.ac.state === 'suspended') return;
    this._tone(160, 440, 0.22, 0.16, 'sawtooth');
    this._noiseBurst(0.45, 0.22, 2600, 1.8);
  }

  // Retro pixel-art cutscene typewriter voice blip & VHF radio squelch
  playVoiceBlip(pitch = 320) {
    if (!this.ac || this.muted || this.ac.state === 'suspended') return;
    const p = Math.max(20, pitch) * (0.94 + Math.random() * 0.12);
    this._tone(p, p * 0.96, 0.036, 0.045, 'square', this.uiBus);
  }

  playRadioChirp() {
    if (!this.ac || this.muted || this.ac.state === 'suspended') return;
    this._tone(1180, 1480, 0.045, 0.04, 'sine', this.uiBus);
    this._tone(1480, 1020, 0.055, 0.035, 'sine', this.uiBus, 0.048);
  }

  // Deep resonant Lem-style sonar/lidar Pulse Scanner [V]
  playScanPulse() {
    if (!this.ac || this.muted || this.paused || this.ac.state === 'suspended') return;
    this._tone(210, 680, 0.42, 0.14, 'sine', this.uiBus);
    this._tone(540, 320, 0.55, 0.09, 'triangle', this.uiBus, 0.14);
  }

  // Soft Dusk-Sim AGCAS terrain pull-up chime
  playAgcasWarn() {
    if (!this.ac || this.muted || this.paused || this.ac.state === 'suspended') return;
    this._tone(620, 880, 0.09, 0.06, 'sine', this.uiBus);
  }

  // Subtle eerie Swarm electromagnetic static whisper
  playSwarmStatic() {
    if (!this.ac || this.muted || this.paused || this.ac.state === 'suspended') return;
    this._noiseBurst(0.28, 0.075, 1600, 3.2);
    this._tone(96, 84, 0.35, 0.06, 'sawtooth', this.uiBus);
  }

  // Rolling storm thunder & lightning crack
  playThunder() {
    if (!this.ac || this.muted || this.paused || this.ac.state === 'suspended') return;
    this._noiseBurst(0.28, 0.24, 2200, 1.4);
    this._tone(92, 28, 1.45, 0.26, 'sawtooth');
    this._noiseBurst(1.35, 0.22, 480, 0.9, 0.11);
  }
}
