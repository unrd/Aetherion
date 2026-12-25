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

  _tone(freq0, freq1, dur, vol, type = 'triangle', bus = null) {
    if (!this.ac || this.muted) return;
    const ac = this.ac, t = ac.currentTime;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq1), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    osc.connect(g);
    g.connect(bus || this.worldBus);
    osc.start(t);
    osc.stop(t + dur + 0.01);
  }

  _noiseBurst(dur, vol, cutoff, q = 1.0) {
    if (!this.ac || this.muted || !this.noiseBuf) return;
    const ac = this.ac, t = ac.currentTime;
    const src = ac.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ac.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(cutoff, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(80, cutoff * 0.2), t + dur);
    f.Q.value = q;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.worldBus);
    src.start(t, Math.random() * 1.2, dur);
  }

  playUi(type) {
    if (!this.ac || this.muted) return;
    if (type === 'hover') this._tone(920, 1140, 0.032, 0.038, 'sine', this.uiBus);
    else if (type === 'click') this._tone(580, 880, 0.065, 0.085, 'triangle', this.uiBus);
    else if (type === 'toggle') this._tone(440, 740, 0.07, 0.08, 'triangle', this.uiBus);
    else if (type === 'tab') this._tone(660, 520, 0.065, 0.07, 'sine', this.uiBus);
    else if (type === 'back') this._tone(520, 320, 0.08, 0.08, 'triangle', this.uiBus);
  }

  playLaser() {
    this._tone(690 + Math.random() * 90, 165, 0.11, 0.14, 'sawtooth');
    this._noiseBurst(0.055, 0.08, 2800);
  }

  playMissile() {
    this._tone(240, 620, 0.24, 0.14, 'sawtooth');
    this._noiseBurst(0.32, 0.16, 1800, 1.5);
  }

  playHit() {
    this._tone(260, 95, 0.08, 0.12, 'square');
    this._noiseBurst(0.08, 0.11, 1400);
  }

  playExplosion(big = false) {
    this._tone(big ? 115 : 155, 28, big ? 0.65 : 0.42, big ? 0.28 : 0.2, 'sawtooth');
    this._noiseBurst(big ? 0.72 : 0.44, big ? 0.34 : 0.24, big ? 950 : 1250);
  }

  playPickup() {
    this._tone(540, 860, 0.09, 0.1, 'sine', this.uiBus);
    setTimeout(() => this._tone(860, 1280, 0.11, 0.09, 'sine', this.uiBus), 65);
  }

  playShieldPulse() {
    this._tone(180, 780, 0.38, 0.18, 'sine');
    this._noiseBurst(0.26, 0.14, 2400);
  }

  playLevelUp() {
    const notes = [440, 554, 659, 880];
    notes.forEach((n, i) => {
      setTimeout(() => this._tone(n, n * 1.02, 0.16, 0.1, 'triangle', this.uiBus), i * 80);
    });
  }

  playHyperdrive() {
    this._tone(68, 220, 1.35, 0.22, 'sawtooth');
    this._tone(136, 440, 1.35, 0.12, 'triangle');
    this._noiseBurst(1.35, 0.16, 1200, 2.5);
  }

  playGravityBurst() {
    this._tone(520, 46, 0.85, 0.30, 'sawtooth');
    this._noiseBurst(1.6, 0.28, 2400, 1.6);
  }

  playLockReady() {
    this._tone(740, 1120, 0.08, 0.09, 'sine', this.uiBus);
    setTimeout(() => this._tone(1120, 1480, 0.11, 0.085, 'triangle', this.uiBus), 70);
  }

  playBreakup() {
    this.playExplosion(true);
    setTimeout(() => this._noiseBurst(0.55, 0.26, 780, 1.2), 160);
    setTimeout(() => this._tone(140, 34, 0.55, 0.22, 'square'), 240);
  }

  // Dusk Sim-inspired two-stage missile launch (pylon clunk -> rocket motor ignition roar!)
  playMissileIgnition() {
    this._tone(160, 440, 0.22, 0.16, 'sawtooth');
    this._noiseBurst(0.45, 0.22, 2600, 1.8);
  }

  // Retro pixel-art cutscene typewriter voice blip & VHF radio squelch
  playVoiceBlip(pitch = 320) {
    if (!this.ac || this.muted) return;
    const p = pitch * (0.94 + Math.random() * 0.12);
    this._tone(p, p * 0.96, 0.036, 0.045, 'square', this.uiBus);
  }

  playRadioChirp() {
    if (!this.ac || this.muted) return;
    this._tone(1180, 1480, 0.045, 0.04, 'sine', this.uiBus);
    setTimeout(() => this._tone(1480, 1020, 0.055, 0.035, 'sine', this.uiBus), 48);
  }

  // Deep resonant Lem-style sonar/lidar Pulse Scanner [V]
  playScanPulse() {
    if (!this.ac || this.muted) return;
    this._tone(210, 680, 0.42, 0.14, 'sine', this.uiBus);
    setTimeout(() => this._tone(540, 320, 0.55, 0.09, 'triangle', this.uiBus), 140);
  }

  // Soft Dusk-Sim AGCAS terrain pull-up chime
  playAgcasWarn() {
    if (!this.ac || this.muted) return;
    this._tone(620, 880, 0.09, 0.06, 'sine', this.uiBus);
  }

  // Subtle eerie Swarm electromagnetic static whisper
  playSwarmStatic() {
    if (!this.ac || this.muted) return;
    this._noiseBurst(0.28, 0.075, 1600, 3.2);
    this._tone(96, 84, 0.35, 0.06, 'sawtooth', this.uiBus);
  }

  // Rolling storm thunder & lightning crack
  playThunder() {
    if (!this.ac || this.muted || this.paused) return;
    this._noiseBurst(0.28, 0.24, 2200, 1.4);
    this._tone(92, 28, 1.45, 0.26, 'sawtooth');
    setTimeout(() => {
      if (!this.muted && !this.paused) this._noiseBurst(1.35, 0.22, 480, 0.9);
    }, 110);
  }
}
