#!/usr/bin/env node
// ============================================================================
// AETHERION Zero-Dependency Automated Verification Harness
// Pure Node.js v26 ES module (built-in http, fs, path, net, child_process, WebSocket)
// Usage: node tests/verify_aetherion.mjs [--stage=smoke|m1|m2|m3|m4|m5|full]
// ============================================================================

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_DIR = path.resolve(__dirname, '..');

const DEFAULT_OUT_DIR = 'C:\\Users\\SG\\.gemini\\antigravity\\scratch\\teamwork_tmp\\8ef19d5d-9847-4d64-9cf5-0d3089a2a68f';
const VALID_STAGES = new Set(['smoke', 'm1', 'm2', 'm3', 'm4', 'm5', 'full']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function parseArgs(argv) {
  const opts = {
    stage: 'full',
    port: 4173,
    outDir: process.env.AETHERION_OUT_DIR || DEFAULT_OUT_DIR,
    screenshots: true,
    timeoutMs: 90000,
    browser: 'auto',
  };
  for (const arg of argv) {
    if (arg.startsWith('--stage=')) opts.stage = arg.slice(8).trim().toLowerCase();
    else if (arg.startsWith('--port=')) opts.port = Number(arg.slice(7)) || 4173;
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10);
    else if (arg === '--no-screenshots') opts.screenshots = false;
    else if (arg.startsWith('--timeout=')) opts.timeoutMs = Number(arg.slice(10)) || 90000;
    else if (arg.startsWith('--browser=')) opts.browser = arg.slice(10).toLowerCase();
  }
  if (!VALID_STAGES.has(opts.stage)) {
    throw new Error(`Invalid --stage="${opts.stage}". Expected one of: ${[...VALID_STAGES].join(', ')}`);
  }
  return opts;
}

function findBrowserExecutable(pref = 'auto') {
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const edgeAlt = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
  const candidates = pref === 'chrome'
    ? [chromePath, edgePath, edgeAlt]
    : pref === 'edge'
      ? [edgePath, edgeAlt, chromePath]
      : [edgePath, chromePath, edgeAlt];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`No headless browser found. Checked:\n${candidates.join('\n')}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function isServerAlive(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/aetherion.html`, {
      method: 'GET',
      signal: AbortSignal.timeout(1200),
    });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

function startStaticServer(rootDir, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        let relPath = decodeURIComponent(reqUrl.pathname);
        if (relPath === '/') relPath = '/aetherion.html';
        const resolved = path.resolve(rootDir, '.' + relPath);
        if (!resolved.startsWith(path.resolve(rootDir))) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        fs.stat(resolved, (err, st) => {
          if (err || !st.isFile()) {
            if (!reqUrl.pathname.endsWith('/favicon.ico')) {
              console.warn(`[HTTP 404] ${reqUrl.pathname}`);
            }
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
            return;
          }
          const ext = path.extname(resolved).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': st.size,
            'Cache-Control': 'no-store',
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(resolved).pipe(res);
        });
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(String(e));
      }
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function waitForJsonList(cdpPort, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for CDP target on port ${cdpPort}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(err?.error || new Error('CDP WebSocket error')));
      ws.addEventListener('close', () => {
        for (const [, p] of this.pending) {
          p.reject(new Error('CDP connection closed'));
        }
        this.pending.clear();
      });
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString('utf8'));
        if (msg.id !== undefined) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message} (${msg.error.code})`));
            else entry.resolve(msg.result);
          }
        } else if (msg.method) {
          const cbs = this.listeners.get(msg.method);
          if (cbs) {
            for (const cb of cbs) cb(msg.params);
          }
        }
      });
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP socket not open for ${method}`));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = true, returnByValue = true } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime evaluation error';
      throw new Error(`Page eval exception: ${desc}`);
    }
    return res.result?.value;
  }

  async waitFor(fnExpr, timeoutMs = 15000, pollMs = 120) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await this.evaluate(`Boolean((${fnExpr})())`);
      if (val) return true;
      await new Promise((r) => setTimeout(r, pollMs));
    }
    throw new Error(`waitFor timed out after ${timeoutMs}ms: ${fnExpr}`);
  }

  async waitFrames(count = 6) {
    await this.evaluate(`new Promise((resolve) => {
      let left = ${Math.max(1, count)};
      const tick = () => (--left <= 0 ? resolve(true) : requestAnimationFrame(tick));
      requestAnimationFrame(tick);
    })`);
  }

  async keyTap(code, key = '', vk = 0) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      code,
      key: key || code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
    await new Promise((r) => setTimeout(r, 40));
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      code,
      key: key || code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
  }

  async clickSelector(selector) {
    const pt = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!pt || pt.w === 0 || pt.h === 0) {
      throw new Error(`Cannot click "${selector}": element missing or zero-size`);
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  }

  async screenshot(outPath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  }

  close() {
    this._closing = true;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

class CheckRunner {
  constructor(cdp, opts) {
    this.cdp = cdp;
    this.opts = opts;
    this.results = [];
    this.consoleErrors = [];
    this.pageErrors = [];
    this.screenshots = [];
  }

  record(stage, name, passed, detail = '') {
    this.results.push({ stage, name, passed: !!passed, detail });
    const tag = passed ? 'PASS' : 'FAIL';
    console.log(`[${tag}] [${stage.toUpperCase()}] ${name}${detail ? ` — ${detail}` : ''}`);
  }

  assert(stage, name, cond, detail = '') {
    this.record(stage, name, Boolean(cond), detail);
    return Boolean(cond);
  }

  async snap(name) {
    if (!this.opts.screenshots) return null;
    fs.mkdirSync(this.opts.outDir, { recursive: true });
    const file = path.join(this.opts.outDir, name);
    await this.cdp.waitFrames(3);
    await this.cdp.screenshot(file);
    this.screenshots.push(file);
    return file;
  }

  assertNoRuntimeErrors(stage) {
    const errText = [];
    if (this.consoleErrors.length) errText.push(`console.error(${this.consoleErrors.length}): ${this.consoleErrors[0]}`);
    if (this.pageErrors.length) errText.push(`pageerror(${this.pageErrors.length}): ${this.pageErrors[0]}`);
    this.assert(stage, 'Zero console/runtime errors', errText.length === 0, errText.join(' | ') || 'clean');
  }

  async runSmoke() {
    const stage = 'smoke';
    console.log('[smoke] Navigating to aetherion.html...');
    await this.cdp.send('Page.navigate', { url: `http://127.0.0.1:${this.opts.port}/aetherion.html` });
    console.log('[smoke] Waiting for window.AETHERION...');
    await this.cdp.waitFor(() => Boolean(window.AETHERION && window.AETHERION.renderer && window.AETHERION.renderer.gl), 20000);
    console.log('[smoke] Waiting for initial frames...');
    await this.cdp.waitFrames(8);

    const state = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      const r = app.renderer;
      const gl = r.gl;
      const progs = ['progSpace', 'progPlanet', 'progMesh', 'progSpaceCloud', 'progPlume', 'progPart', 'progFx', 'progPost'];
      const missingProgs = progs.filter((p) => !r[p] || !r[p].p);
      const errBoxText = document.getElementById('errorBox')?.textContent?.trim() || '';
      const canvas = document.getElementById('view');
      const rect = canvas.getBoundingClientRect();
      return {
        screen: app.screen,
        glVersion: gl.getParameter(gl.VERSION),
        glError: gl.getError(),
        fbW: r.W,
        fbH: r.H,
        canvasW: rect.width,
        canvasH: rect.height,
        missingProgs,
        errBoxText,
        lang: document.documentElement.lang,
        title: document.title,
      };
    })()`);

    this.assert(stage, 'WebGL 2 context & ~340p internal FBO initialized',
      state.glVersion && state.glVersion.includes('WebGL 2') && state.fbH >= 180 && state.fbH <= 360 && state.canvasW > 0,
      `${state.glVersion} | internal ${state.fbW}x${state.fbH} | canvas ${state.canvasW}x${state.canvasH}`);
    this.assert(stage, 'All 8 WebGL shader programs compiled & linked',
      state.missingProgs.length === 0 && state.glError === 0,
      state.missingProgs.length ? `missing: ${state.missingProgs.join(',')}` : `glError=${state.glError}`);
    this.assert(stage, 'Error box is empty', !state.errBoxText, state.errBoxText || 'empty');
    this.assertNoRuntimeErrors(stage);
    await this.snap('00_smoke_start.png');
  }

  async runM1() {
    const stage = 'm1';

    // 1. R1: Campaign lock + «СКОРО» badge + Enter launches Free Flight
    const r1Dom = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      app.returnToStart();
      const btnCont = document.getElementById('btnContinue');
      const btnStory = document.getElementById('btnStartStory');
      const btnFree = document.getElementById('btnFreeFlight');
      return {
        contHidden: !!btnCont?.hidden,
        storyDisabled: !!btnStory?.disabled || btnStory?.hasAttribute('disabled'),
        storyAriaDisabled: btnStory?.getAttribute('aria-disabled'),
        storyBadge: btnStory?.getAttribute('badge') || '',
        storyText: btnStory?.textContent?.trim() || '',
        freeText: btnFree?.textContent?.trim() || '',
      };
    })()`);

    this.assert(stage, 'R1: Campaign button locked with «СКОРО» & #btnContinue hidden',
      r1Dom.contHidden && r1Dom.storyDisabled && r1Dom.storyBadge.includes('СКОРО'),
      `contHidden=${r1Dom.contHidden}, disabled=${r1Dom.storyDisabled}, badge="${r1Dom.storyBadge}"`);

    // Clicking disabled campaign button must NOT launch story
    await this.cdp.clickSelector('#btnStartStory');
    await this.cdp.waitFrames(4);
    const afterStoryClick = await this.cdp.evaluate(`({ screen: window.AETHERION.screen, gameMode: window.AETHERION.gameMode })`);
    this.assert(stage, 'R1: Clicking campaign button does not start campaign',
      afterStoryClick.screen === 'start',
      `screen=${afterStoryClick.screen}, gameMode=${afterStoryClick.gameMode}`);

    // Direct method guard check + Enter launches Free Flight
    const methodGuard = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      app.startNewStory();
      const s1 = app.screen;
      app.continueGame();
      const s2 = app.screen;
      return { s1, s2 };
    })()`);
    this.assert(stage, 'R1: startNewStory() & continueGame() remain locked',
      methodGuard.s1 === 'start' && methodGuard.s2 === 'start',
      `after startNewStory=${methodGuard.s1}, after continueGame=${methodGuard.s2}`);

    await this.cdp.keyTap('Enter', 'Enter', 13);
    await this.cdp.waitFrames(5);
    const afterEnter = await this.cdp.evaluate(`({ screen: window.AETHERION.screen, gameMode: window.AETHERION.gameMode })`);
    this.assert(stage, 'R1: Enter from start menu launches Free Flight',
      afterEnter.screen === 'flight' && afterEnter.gameMode === 'free',
      `screen=${afterEnter.screen}, gameMode=${afterEnter.gameMode}`);

    await this.snap('01_m1_free_flight_space.png');

    // 2. R5: Cruise auto-avoidance around central Star
    const starAvoidResult = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const star = app.sys.star;
      const safeR = star.dangerRadius + 2400;
      const startPos = [0, 200, -(star.dangerRadius + 18000)];
      app.mode = 'space';
      app.entryState = 'none';
      app.warping = false;
      app.shipAlive = true;
      app.ship.pos = [...startPos];
      app.ship.vel = [0, 0, 250];
      app._orientShipToward([0, 0, 1], [0, 1, 0]);
      app.ship.cruiseOn = true;
      app.ship.cruise = 1.0;
      app.cruiseTarget = {
        id: 'far_target',
        kind: 'planet',
        name: 'ДАЛЬНЯЯ ЦЕЛЬ',
        obj: { pos: [0, 200, star.dangerRadius + 26000], atmoRadius: 7000, radius: 4000 },
      };

      let sawAvoiding = false;
      let alertText = '';
      let minStarDist = Infinity;
      let abortedEarly = false;
      const dt = 0.05;
      for (let i = 0; i < 160; i++) {
        app.time += dt;
        app._stepFlight(dt);
        const d = Math.hypot(app.ship.pos[0] - star.pos[0], app.ship.pos[1] - star.pos[1], app.ship.pos[2] - star.pos[2]);
        if (d < minStarDist) minStarDist = d;
        if (app.starAvoiding) {
          sawAvoiding = true;
          app.ui.updateFlightHud();
          const t = document.getElementById('hudAlert')?.textContent || '';
          if (t) alertText = t;
        }
        if (!app.ship.cruiseOn && d > star.coronaRadius + 1000 && app.ship.pos[2] < star.dangerRadius + 18000) {
          abortedEarly = true;
        }
        if (app.ship.pos[2] > star.dangerRadius + 8000) break;
      }
      return {
        sawAvoiding,
        alertText,
        minStarDist: Math.round(minStarDist),
        coronaLimit: star.coronaRadius + 1000,
        dangerRadius: star.dangerRadius,
        finalZ: Math.round(app.ship.pos[2]),
        cruiseStillOn: app.ship.cruiseOn,
        abortedEarly,
      };
    })()`);

    this.assert(stage, 'R5: Cruise mode auto-avoids central Star cleanly',
      starAvoidResult.sawAvoiding && starAvoidResult.minStarDist >= starAvoidResult.dangerRadius && !starAvoidResult.abortedEarly,
      `avoided=${starAvoidResult.sawAvoiding}, minDist=${starAvoidResult.minStarDist}m (dangerRadius=${starAvoidResult.dangerRadius}m, coronaLimit=${starAvoidResult.coronaLimit}m), finalZ=${starAvoidResult.finalZ}, alert="${starAvoidResult.alertText}"`);

    await this.snap('01_m1_star_avoidance.png');

    // 3. R6: Zero backward pushback on planet approach & descent
    const pushbackResult = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const pl = app.sys.planets[0];
      await app._prewarmPlanet(pl);

      // Subtest A: Skimming / oblique dive at radius + 340m (must deflect tangentially, zero backward jump)
      app.mode = 'space';
      app.entryState = 'none';
      app.ship.cruiseOn = false;
      app.cruiseTarget = null;
      app.ship.pos = [pl.pos[0], pl.pos[1], pl.pos[2] - (pl.radius + 330)];
      const diveDir = [0.82, 0.0, 0.572];
      app._orientShipToward(diveDir, [0, 1, 0]);
      app.ship.vel = [diveDir[0] * 240, 0, diveDir[2] * 240];

      let minFwdDot = Infinity;
      let skimSteps = 0;
      for (let i = 0; i < 40; i++) {
        const prevPos = [...app.ship.pos];
        app.time += 0.03;
        app._stepFlight(0.03);
        if (app.mode !== 'space' || app.entryState !== 'none') break;
        skimSteps++;
        const dp = [app.ship.pos[0] - prevPos[0], app.ship.pos[1] - prevPos[1], app.ship.pos[2] - prevPos[2]];
        const fwd = app.ship.flightBasis[2];
        const fdot = dp[0] * fwd[0] + dp[1] * fwd[1] + dp[2] * fwd[2];
        if (fdot < minFwdDot) minFwdDot = fdot;
      }

      // Subtest B: Voluntary entry descent monotonicity (radial distance never jumps backward)
      app.mode = 'space';
      app.entryState = 'none';
      app.ship.pos = [pl.pos[0], pl.pos[1], pl.pos[2] - (pl.atmoRadius - 500)];
      app._orientShipToward([0, 0, 1], [0, 1, 0]);
      app.ship.vel = [0, 0, 220];
      app._beginVoluntaryEntry(pl);

      let prevR = Math.hypot(app.ship.pos[0] - pl.pos[0], app.ship.pos[1] - pl.pos[1], app.ship.pos[2] - pl.pos[2]);
      let maxBackwardJump = 0;
      let enteredSurface = false;
      for (let i = 0; i < 240; i++) {
        app.time += 0.04;
        app._stepFlight(0.04);
        if (app.mode === 'surface') { enteredSurface = true; break; }
        const r = Math.hypot(app.ship.pos[0] - pl.pos[0], app.ship.pos[1] - pl.pos[1], app.ship.pos[2] - pl.pos[2]);
        const deltaR = r - prevR;
        if (deltaR > maxBackwardJump) maxBackwardJump = deltaR;
        prevR = r;
      }

      return {
        skimSteps,
        minFwdDot: Number.isFinite(minFwdDot) ? Number(minFwdDot.toFixed(2)) : -999,
        maxBackwardJump: Number(maxBackwardJump.toFixed(2)),
        enteredSurface,
        mode: app.mode,
      };
    })()`);

    this.assert(stage, 'R6: Zero backward pushback on planetary approach & descent',
      pushbackResult.skimSteps >= 20 && pushbackResult.minFwdDot >= -1.0 && pushbackResult.maxBackwardJump <= 2.5 && pushbackResult.enteredSurface,
      `skimSteps=${pushbackResult.skimSteps}, minFwdDot=${pushbackResult.minFwdDot}m, maxRadialJump=${pushbackResult.maxBackwardJump}m, enteredSurface=${pushbackResult.enteredSurface}`);

    // 4. R6: Continuous surface flight across 2662.4m tile boundary + camera floor + AGCAS
    const surfaceFlightResult = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      // Ensure we are in surface mode
      if (app.mode !== 'surface') return { error: 'Not in surface mode' };
      const N = 2662.4;
      app.ship.pos = [N - 30, 175, N * 0.5];
      app.surfFlight.hdg = Math.PI * 0.5; // +X
      app.surfFlight.pit = 0;
      app.surfFlight.rol = 0;
      app.surfFlight.spd = 160;
      app.ship.vel = [160, 0, 0];
      app.cameraMode = 0;

      let crossedBoundary = false;
      let maxJump = 0;
      let camClipped = false;
      let prevX = app.ship.pos[0];
      for (let i = 0; i < 60; i++) {
        app.time += 0.03;
        app._stepFlight(0.03);
        app._updateCamera(0.03);
        const dx = Math.abs(app.ship.pos[0] - prevX);
        if (dx > maxJump) maxJump = dx;
        prevX = app.ship.pos[0];
        if (app.ship.pos[0] > N + 25) crossedBoundary = true;
        if (app.cam.pos[1] < 0) camClipped = true;
      }
      return {
        finalX: Number(app.ship.pos[0].toFixed(1)),
        crossedBoundary,
        maxJump: Number(maxJump.toFixed(2)),
        camClipped,
        camY: Number(app.cam.pos[1].toFixed(1)),
      };
    })()`);

    this.assert(stage, 'R6: Continuous surface flight across 2662.4m tile boundary (no mod teleport)',
      !surfaceFlightResult.error && surfaceFlightResult.crossedBoundary && surfaceFlightResult.maxJump < 25 && !surfaceFlightResult.camClipped,
      surfaceFlightResult.error || `finalX=${surfaceFlightResult.finalX}, maxStep=${surfaceFlightResult.maxJump}m, camY=${surfaceFlightResult.camY}`);

    await this.cdp.evaluate(`window.AETHERION._renderCurrent()`);
    await this.snap('01_m1_surface_flight.png');

    // 5. R5: Planetary sun glare softer than space + rendered cleanly
    const sunGlareInfo = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      // Aim toward sun direction on planet surface
      const sd = app.sys.sunDir;
      app.surfFlight.hdg = Math.atan2(sd[0], sd[2]);
      app.surfFlight.pit = 0.25;
      app.surfFlight.rol = 0;
      app._stepFlight(0.016);
      app._updateCamera(0.016);
      app._renderCurrent();
      const gl = app.renderer.gl;
      const uLoc = app.renderer.progPost.u.uSunFlare;
      return {
        hasUniform: !!uLoc,
        glError: gl.getError(),
        biome: app.activePlanet?.biome,
      };
    })()`);
    this.assert(stage, 'R5: Planetary sun glare shader uniform & render OK',
      sunGlareInfo.hasUniform && sunGlareInfo.glError === 0,
      `biome=${sunGlareInfo.biome}, glError=${sunGlareInfo.glError}`);
    await this.snap('01_m1_planet_sun_glare.png');

    // 6. R3 Ground Audit on all existing planets (pause flight render loop during worker audit to avoid SwiftShader CPU contention)
    console.log('[m1] Running R3 pristine ground audit across all planets...');
    const groundAudit = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const prevScreen = app.screen;
      app.screen = 'tactical';
      const { SYSTEMS } = await import('./src/data.js');
      const { generatePlanetSurface } = await import('./src/planet-worker.js');
      const report = [];
      for (const sys of Object.values(SYSTEMS)) {
        for (const pl of sys.planets) {
          const data = await generatePlanetSurface(pl, sys.sunDir);
          const outpostsLen = data.outposts ? data.outposts.length : 0;
          const veinsLen = data.veins ? data.veins.length : 0;
          let legacyCabinMat7 = 0;
          if (['forest', 'volcanic', 'ice', 'desert'].includes(pl.biome)) {
            const attr0 = data.attribLevels[0];
            for (let i = 0; i < attr0.length; i += 4) {
              if (Math.floor(attr0[i + 1] / 32) === 7) legacyCabinMat7++;
            }
          }
          report.push({ id: pl.id, biome: pl.biome, outpostsLen, veinsLen, legacyCabinMat7 });
        }
      }
      app.screen = prevScreen;
      return {
        planets: report,
        hasOutpostMesh: Boolean(app.renderer.meshes?.outpost),
      };
    })()`);

    const badPlanets = groundAudit.planets.filter((p) => p.outpostsLen > 0 || p.legacyCabinMat7 > 0);
    this.assert(stage, `R3: Pristine ground audit (${groundAudit.planets.length} planets, 0 outposts/cabins)`,
      badPlanets.length === 0 && !groundAudit.hasOutpostMesh,
      badPlanets.length ? `violations: ${JSON.stringify(badPlanets)}` : `checked ${groundAudit.planets.map((p) => p.id).join(', ')}; outpostMesh=${groundAudit.hasOutpostMesh}`);

    this.assertNoRuntimeErrors(stage);
  }

  async runM2() {
    const stage = 'm2';
    // Verify HI-RES models loaded, triangle counts, 3 asteroid variants, EBOs, and FPS/glError
    await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      app.returnToStart();
      app.startFreeFlight();
    })()`);
    await this.cdp.waitFrames(10);

    const modelReport = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const r = app.renderer;
      if (r.modelsReadyPromise) await r.modelsReadyPromise;
      const m = r.meshes;
      const tris = (entry) => {
        if (!entry) return 0;
        if (entry.indexCount) return Math.round(entry.indexCount / 3);
        return Math.round((entry.count || 0) / 3);
      };
      const counts = {
        ship: tris(m.ship),
        drone: tris(m.drone),
        interceptor: tris(m.interceptor),
        gunship: tris(m.gunship),
        freighter: tris(m.freighter),
        corvette: tris(m.corvette),
        scout: tris(m.scout),
        station: tris(m.station),
        airPort: tris(m.airPort),
        asteroid0: tris(m.asteroids?.[0] || m.asteroid),
        asteroid1: tris(m.asteroids?.[1]),
        asteroid2: tris(m.asteroids?.[2]),
        missile: tris(m.missile),
        buoy: tris(m.buoy),
        blackBox: tris(m.blackBox),
        bossBastion: tris(m.bosses?.bastion?.combined || m.boss),
        bossOmega: tris(m.bosses?.omega?.combined),
        bossLeviathan: tris(m.bosses?.leviathan?.combined),
      };
      return {
        counts,
        modelsUpgraded: Boolean(r.modelsUpgraded || counts.ship >= 1800),
        glError: r.gl.getError(),
        meanMs: Number((r.meanMs || 0).toFixed(2)),
        fps: Math.round(r.fps || 0),
      };
    })()`);

    const c = modelReport.counts;
    const minOk = c.ship >= 1800 && c.station >= 2500 && c.freighter >= 1500 && c.bossBastion >= 3000 && c.asteroid0 >= 250 && c.asteroid1 >= 250 && c.asteroid2 >= 250;
    this.assert(stage, 'R4: HI-RES 3D models loaded within triangle budgets',
      minOk && modelReport.glError === 0,
      `ship=${c.ship}, station=${c.station}, freighter=${c.freighter}, bastion=${c.bossBastion}, omega=${c.bossOmega}, levi=${c.bossLeviathan}, asteroids=[${c.asteroid0},${c.asteroid1},${c.asteroid2}] tris; meanMs=${modelReport.meanMs}`);

    await this.snap('02_m2_hires_ship_station.png');
    this.assertNoRuntimeErrors(stage);
  }

  async runM3() {
    const stage = 'm3';
    const bossReport = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      app.returnToStart();
      app.startFreeFlight();

      const hasEncMgr = Boolean(app.encounters);
      if (!hasEncMgr) return { hasEncMgr: false };

      // 1. Verify pickBossArchetype rotation across 3 defeats in Aetheris (no skipping bastion or repeating)
      const enc = app.encounters;
      const savedCycle = enc.bossCycle;
      const savedDefeated = app.freeProgress.bossesDefeated;
      const savedCreds = app.freeProgress.credits;
      enc.bossCycle = 0;
      app.freeProgress.bossesDefeated = 0;
      const rotAetheris = [];
      for (let i = 0; i < 3; i++) {
        rotAetheris.push(enc.pickBossArchetype('aetheris', app.freeProgress.bossesDefeated));
        enc.onBossDefeated({ name: 'ТЕСТ' });
      }
      enc.bossCycle = savedCycle;
      app.freeProgress.bossesDefeated = savedDefeated;
      app.freeProgress.credits = savedCreds;
      enc.wavesCleared = 0;
      enc.interWaveTimer = 0;
      enc.bossWarningTimer = 0;
      app.drones = [];
      enc.spawnWave(1, app.ship.pos);

      const w0 = enc.wavesCleared;
      const wMax = enc.wavesPerBoss;
      // Clear waves until boss spawns
      for (let w = 0; w < wMax; w++) {
        for (const dr of app.drones) {
          if (dr.alive) app._damageEnemy(dr, 9999, true);
        }
        app._stepFlight(0.1);
        if (!app.boss && enc.interWaveTimer > 0) {
          enc.interWaveTimer = 0.01;
          app._stepFlight(0.05);
        }
      }
      // Trigger boss spawn warning timer and capture frame-0 -> frame-1 orientation delta
      let spawnTurnDeg = 0;
      for (let i = 0; i < 40 && !app.boss; i++) app._stepFlight(0.1);

      const boss = app.boss;
      if (!boss || !boss.alive) return { hasEncMgr: true, rotAetheris, w0, wMax, spawned: false };

      const fwd0 = [...boss.basis[2]];
      app._stepFlight(0.016);
      const fwd1 = [...boss.basis[2]];
      const dotFwd = Math.max(-1, Math.min(1, fwd0[0] * fwd1[0] + fwd0[1] * fwd1[1] + fwd0[2] * fwd1[2]));
      spawnTurnDeg = Number((Math.acos(dotFwd) * 180 / Math.PI).toFixed(2));

      // Move player to view boss cleanly
      app.ship.pos = [boss.pos[0], boss.pos[1] + 40, boss.pos[2] - 260];
      app._orientShipToward([boss.pos[0] - app.ship.pos[0], boss.pos[1] - app.ship.pos[1], boss.pos[2] - app.ship.pos[2]], [0, 1, 0]);
      app._updateCamera(0.016);
      app._renderCurrent();
      app.ui.updateFlightHud();

      const bossNameEl = document.getElementById('bossBarName')?.textContent?.trim() || '';
      const bossBoxVisible = !document.getElementById('bossBarBox')?.hidden;
      const zoneChipsCount = document.querySelectorAll('#bossZonesStrip > *').length;
      const zonesCount = boss.zones?.length || 0;

      // 2. Test _hitTestBoss() & projectile hit-routing directly (zone bypasses shield; hull drains shield first)
      const initialShield = boss.shield;
      const initialHp = boss.hp;
      const targetZone = boss.zones?.[0];
      const zPos = targetZone ? [...(targetZone.worldPos || enc.getZoneWorldPos(boss, targetZone))] : [...boss.pos];
      const directZoneHit = typeof app._hitTestBoss === 'function' ? app._hitTestBoss(zPos, 0) : null;

      const zoneHpBefore = targetZone ? targetZone.hp : 0;
      if (targetZone) {
        app.projectiles.push({
          alive: true, fromPlayer: true, faction: 'player',
          pos: [...zPos], vel: [0, 0, 1], damage: 80, life: 1.0,
        });
        app._stepFlight(0.001);
      }
      const zoneHpAfterProj = targetZone ? targetZone.hp : 0;
      const shieldAfterZoneProj = boss.shield;

      // Find a hull point inside hullRadius outside every alive zone sphere
      let hullPt = null;
      const bScale = boss.scale || 1;
      const hullR = boss.hullRadius || 48;
      const offsets = [
        [0, -24, 0], [0, -32, -16], [24, -18, 0], [-24, -18, 0],
        [0, 0, -32], [18, 0, 0], [-18, 0, 0], [0, 0, 0],
      ];
      for (const off of offsets) {
        const cand = [boss.pos[0] + off[0], boss.pos[1] + off[1], boss.pos[2] + off[2]];
        if (Math.hypot(off[0], off[1], off[2]) >= hullR) continue;
        const inZone = boss.zones.some((z) => {
          if (!z.alive) return false;
          const zp = z.worldPos || enc.getZoneWorldPos(boss, z);
          return Math.hypot(cand[0] - zp[0], cand[1] - zp[1], cand[2] - zp[2]) < z.radius * bScale + 2;
        });
        if (!inZone) { hullPt = cand; break; }
      }
      const directHullHit = (hullPt && typeof app._hitTestBoss === 'function') ? app._hitTestBoss(hullPt, 0) : null;
      let shieldAfterHullProj = boss.shield;
      let hpAfterHullProj = boss.hp;
      if (hullPt) {
        app.projectiles.push({
          alive: true, fromPlayer: true, faction: 'player',
          pos: [...hullPt], vel: [0, 0, 1], damage: 50, life: 1.0,
        });
        app._stepFlight(0.001);
        shieldAfterHullProj = boss.shield;
        hpAfterHullProj = boss.hp;
      }

      // Destroy first zone completely
      if (targetZone && typeof app._damageBossZone === 'function') {
        app._damageBossZone(targetZone, 9999);
      }
      const zoneDestroyed = targetZone ? !targetZone.alive : false;

      return {
        hasEncMgr: true,
        rotAetheris,
        w0,
        wMax,
        spawned: true,
        spawnTurnDeg,
        bossName: boss.name,
        bossNameEl,
        bossBoxVisible,
        bossScale: boss.scale || 1,
        hullRadius: boss.hullRadius || 0,
        zonesCount,
        zoneChipsCount,
        initialShield,
        initialHp,
        directZoneHitOk: Boolean(directZoneHit?.hit && directZoneHit?.zone === targetZone),
        zoneHpBefore,
        zoneHpAfterProj,
        shieldAfterZoneProj,
        directHullHitOk: Boolean(directHullHit?.hit && directHullHit?.zone === null),
        shieldAfterHullProj,
        hpAfterHullProj,
        zoneDestroyed,
      };
    })()`);

    this.assert(stage, 'R2: Boss archetype rotation covers all 3 bosses cleanly in Aetheris',
      Array.isArray(bossReport.rotAetheris) && bossReport.rotAetheris.join(',') === 'leviathan,bastion,omega',
      `rotation=[${(bossReport.rotAetheris || []).join(' -> ')}]`);
    this.assert(stage, 'R2: Wave counter -> multi-zone boss spawns smoothly without frame-1 orientation snap',
      bossReport.hasEncMgr && bossReport.spawned && bossReport.zonesCount >= 2 && bossReport.bossBoxVisible && bossReport.bossNameEl.length > 0 && bossReport.spawnTurnDeg <= 20,
      `boss="${bossReport.bossName}", hudName="${bossReport.bossNameEl}", zones=${bossReport.zonesCount}, chips=${bossReport.zoneChipsCount}, frame1Turn=${bossReport.spawnTurnDeg}deg`);
    this.assert(stage, 'R2: _hitTestBoss routes zone hits bypassing shield & hull hits to shield first',
      bossReport.directZoneHitOk && bossReport.zoneHpAfterProj < bossReport.zoneHpBefore && bossReport.shieldAfterZoneProj === bossReport.initialShield
      && bossReport.directHullHitOk && bossReport.shieldAfterHullProj < bossReport.shieldAfterZoneProj && bossReport.hpAfterHullProj === bossReport.initialHp
      && bossReport.zoneDestroyed,
      `zoneHit=${bossReport.directZoneHitOk} (hp ${bossReport.zoneHpBefore}->${bossReport.zoneHpAfterProj}, shield=${bossReport.shieldAfterZoneProj}/${bossReport.initialShield}), hullHit=${bossReport.directHullHitOk} (shield->${bossReport.shieldAfterHullProj}, hp=${bossReport.hpAfterHullProj}/${bossReport.initialHp}), destroyed=${bossReport.zoneDestroyed}`);

    await this.snap('03_m3_boss_multizone.png');

    // Finish boss & verify wave cycle resets + credits/bossesDefeated increment
    const defeatReport = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      const beforeCreds = app.freeProgress?.credits ?? 0;
      const beforeDef = app.freeProgress?.bossesDefeated ?? 0;
      if (app.boss?.alive) {
        app.boss.shield = 0;
        app._damageBoss(99999);
      }
      app._stepFlight(0.05);
      return {
        bossAlive: Boolean(app.boss?.alive),
        afterCreds: app.freeProgress?.credits ?? 0,
        afterDef: app.freeProgress?.bossesDefeated ?? 0,
        beforeCreds,
        beforeDef,
        wavesReset: app.encounters?.wavesCleared === 0,
      };
    })()`);

    this.assert(stage, 'R2: Boss defeat rewards credits, increments bossesDefeated & resets waves',
      !defeatReport.bossAlive && defeatReport.afterDef > defeatReport.beforeDef && defeatReport.afterCreds > defeatReport.beforeCreds && defeatReport.wavesReset,
      `credits ${defeatReport.beforeCreds}->${defeatReport.afterCreds}, bosses=${defeatReport.beforeDef}->${defeatReport.afterDef}, wavesReset=${defeatReport.wavesReset}`);

    this.assertNoRuntimeErrors(stage);
  }

  async runM4() {
    const stage = 'm4';
    const sysCheck = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const { SYSTEMS } = await import('./src/data.js');
      app.returnToStart();
      app.startFreeFlight();
      const totalPlanets = Object.values(SYSTEMS).reduce((acc, s) => acc + s.planets.length, 0);
      return {
        startSysId: app.sys.id,
        startSysName: app.sys.name,
        hasAetheris: Boolean(SYSTEMS.aetheris),
        aetherisPlanets: SYSTEMS.aetheris?.planets?.map((p) => p.id) || [],
        totalPlanets,
      };
    })()`);

    this.assert(stage, 'R3: Free Flight starts in System Aetheris (11 total planets)',
      sysCheck.startSysId === 'aetheris' && sysCheck.hasAetheris && sysCheck.totalPlanets === 11,
      `start=${sysCheck.startSysId}, aetheris=[${sysCheck.aetherisPlanets.join(',')}], total=${sysCheck.totalPlanets}`);

    // Open tactical map and capture 3-system selector
    await this.cdp.evaluate(`window.AETHERION.openTactical('map', 'flight')`);
    await this.cdp.waitFrames(4);
    await this.snap('04_m4_system_map.png');
    await this.cdp.evaluate(`window.AETHERION.closeTactical()`);

    // Enter Cloud Planet (nimbus) & test Air Port ("ПОРТ «АЭРОС»") + Paid Repair/Trade/Upgrades + Planet-to-Space wave integrity
    const nimbusReport = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const { buyTradeGood, sellTradeGood, repairAndRearmShip, buyPortUpgrade } = await import('./src/trading.js');
      const pl = app.sys.planets.find((p) => p.id === 'nimbus');
      if (!pl) return { found: false };
      if (app.encounters) app.encounters.wavesCleared = 1;
      const wavesBeforePlanet = app.encounters?.wavesCleared ?? 0;

      const data = await app._prewarmPlanet(pl);
      app._enterPlanetSurface(pl, data);
      app.ship.pos = [2662.4 * 0.5, 160, 2662.4 * 0.5];
      app._stepFlight(0.05);
      const lowAltAgcas = app.agcasActive;
      const hasAirPort = Boolean(app.airPort);
      let portPrompt = false;
      let portOpened = false;
      let noFreeHealOnOpen = false;
      let tradeOk = false;
      let repairOk = false;
      let upgradeOk = false;
      let creditTrace = '';

      if (hasAirPort) {
        app.ship.pos = [app.airPort.pos[0], app.airPort.pos[1], app.airPort.pos[2] - 180];
        app._orientShipToward([0, 0, 1], [0, 1, 0]);
        app._stepFlight(0.03);
        app._updateCamera(0.03);
        app._renderCurrent();
        app.ui.updateFlightHud();
        portPrompt = !document.getElementById('hudAlert')?.hidden;

        // Damage armor/hull & spend missile BEFORE opening port -> openAirPort must NOT heal for free!
        app.freeProgress.credits = 2000;
        app.freeProgress.cargo = {};
        app.freeProgress.upgrades = { cooling: 0, shield: 0, thruster: 0 };
        app.ship.armor = 50;
        app.ship.hull = 60;
        app.missilesReady = Math.max(0, app.missilesReady - 1);

        if (typeof app.openAirPort === 'function') app.openAirPort();
        portOpened = Boolean(document.getElementById('portOverlay')?.open || !document.getElementById('portOverlay')?.hidden);
        noFreeHealOnOpen = app.ship.armor === 50 && app.ship.hull === 60;

        // Exercise buyTradeGood, sellTradeGood, repairAndRearmShip, buyPortUpgrade
        const bRes = buyTradeGood(app.freeProgress, 'aerogel', app.time, app.sys.id, 1);
        const afterBuyCreds = app.freeProgress.credits;
        const heldAfterBuy = app.freeProgress.cargo?.aerogel || 0;
        const sRes = sellTradeGood(app.freeProgress, 'aerogel', app.time, app.sys.id, 1);
        const afterSellCreds = app.freeProgress.credits;
        tradeOk = Boolean(bRes.ok && heldAfterBuy === 1 && sRes.ok && !app.freeProgress.cargo?.aerogel && afterBuyCreds === 2000 - bRes.price && afterSellCreds === afterBuyCreds + sRes.revenue);

        const rRes = repairAndRearmShip(app);
        const statsAfterRep = app.getActiveShipStats();
        repairOk = Boolean(rRes.ok && rRes.cost > 0 && app.freeProgress.credits === afterSellCreds - rRes.cost && app.ship.armor === statsAfterRep.maxArmor && app.ship.hull === statsAfterRep.maxHull && app.missilesReady === statsAfterRep.maxMissiles);

        const credsBeforeUpg = app.freeProgress.credits;
        const uRes = buyPortUpgrade(app, 'cooling');
        upgradeOk = Boolean(uRes.ok && uRes.newLevel === 1 && app.freeProgress.upgrades.cooling === 1 && app.freeProgress.credits === credsBeforeUpg - uRes.cost);
        creditTrace = '2000->' + afterBuyCreds + '->' + afterSellCreds + '->' + credsBeforeUpg + '->' + app.freeProgress.credits;

        if (typeof app.ui?.renderAirPort === 'function') app.ui.renderAirPort();
      }
      const portForbiddenRe = /\\b(WARP|MENU|PIXEL\\s+PIPELINE|AVATAR)\\b|(?:^|[\\s\\d·])(M\\/S|KM)(?:$|[\\s·.,!])/i;
      const portEl = document.getElementById('portOverlay');
      const portLocViolations = [];
      if (portEl && portOpened) {
        for (const el of [portEl, ...portEl.querySelectorAll('*')]) {
          if (el.hidden || el.closest('[hidden]')) continue;
          for (const node of el.childNodes) {
            if (node.nodeType === 3) {
              const t = node.textContent.trim();
              if (t && portForbiddenRe.test(t)) portLocViolations.push(t);
            }
          }
        }
      }
      return {
        found: true,
        hasSolidGround: pl.hasSolidGround,
        lowAltAgcas,
        hasAirPort,
        portName: app.airPort?.name || '',
        portY: app.airPort?.pos?.[1],
        portPrompt,
        portOpened,
        noFreeHealOnOpen,
        tradeOk,
        repairOk,
        upgradeOk,
        creditTrace,
        wavesBeforePlanet,
        portLocViolations,
      };
    })()`);

    this.assert(stage, 'R3: Cloud planet Nimbus (no solid ground, air port «АЭРОС» + trade/paid repair/upgrade)',
      nimbusReport.found && nimbusReport.hasSolidGround === false && !nimbusReport.lowAltAgcas && nimbusReport.hasAirPort && nimbusReport.portOpened
      && nimbusReport.noFreeHealOnOpen && nimbusReport.tradeOk && nimbusReport.repairOk && nimbusReport.upgradeOk
      && (nimbusReport.portLocViolations?.length || 0) === 0,
      `solidGround=${nimbusReport.hasSolidGround}, port="${nimbusReport.portName}" @y=${nimbusReport.portY}, noFreeHeal=${nimbusReport.noFreeHealOnOpen}, trade=${nimbusReport.tradeOk}, repair=${nimbusReport.repairOk}, upgrade=${nimbusReport.upgradeOk}, credits=${nimbusReport.creditTrace}, locViol=${nimbusReport.portLocViolations?.length || 0}`);

    await this.snap('04_m4_port_trade_ui.png');
    await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      if (typeof app.closeAirPort === 'function') app.closeAirPort();
      app._renderCurrent();
    })()`);
    await this.snap('04_m4_nimbus_airport.png');

    // Planet-to-space exit must NOT award a free wave clear
    const waveIntegrity = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      const before = app.encounters?.wavesCleared ?? -1;
      app._exitPlanetToSpace();
      app._stepFlight(0.05);
      app._stepFlight(0.05);
      return {
        mode: app.mode,
        before,
        after: app.encounters?.wavesCleared ?? -1,
        waveActive: Boolean(app.encounters?.waveActive),
      };
    })()`);
    this.assert(stage, 'R3: Planet-to-space transition preserves wavesCleared (no free wave credit)',
      waveIntegrity.mode === 'space' && waveIntegrity.before === nimbusReport.wavesBeforePlanet && waveIntegrity.after === waveIntegrity.before,
      `mode=${waveIntegrity.mode}, wavesCleared ${waveIntegrity.before}->${waveIntegrity.after}, waveActive=${waveIntegrity.waveActive}`);

    // Enter Canyon Planet (arroyo) & test continuous flight along canyon across tile seam
    const arroyoReport = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const pl = app.sys.planets.find((p) => p.id === 'arroyo');
      if (!pl) return { found: false };
      const data = await app._prewarmPlanet(pl);
      app._enterPlanetSurface(pl, data);
      const spawnX = app.ship.pos[0];
      const spawnZ = app.ship.pos[2];
      // Fly continuously across tile boundary along Z
      app.ship.pos = [spawnX, 130, 2662.4 - 35];
      app.surfFlight.hdg = 0; // +Z
      app.surfFlight.pit = 0;
      app.surfFlight.spd = 175;
      let crossedZ = false;
      for (let i = 0; i < 40; i++) {
        app.time += 0.03;
        app._stepFlight(0.03);
        if (app.ship.pos[2] > 2662.4 + 20) crossedZ = true;
      }
      app._updateCamera(0.016);
      app._renderCurrent();
      return {
        found: true,
        spawnX: Math.round(spawnX),
        spawnZ: Math.round(spawnZ),
        crossedZ,
        finalZ: Math.round(app.ship.pos[2]),
      };
    })()`);

    this.assert(stage, 'R3: Canyon planet Arroyo renders & flies seamlessly across tile seams',
      arroyoReport.found && arroyoReport.crossedZ,
      `spawn=(${arroyoReport.spawnX},${arroyoReport.spawnZ}), finalZ=${arroyoReport.finalZ}, crossed=${arroyoReport.crossedZ}`);

    await this.snap('04_m4_arroyo_canyon.png');
    this.assertNoRuntimeErrors(stage);
  }

  async runM5() {
    const stage = 'm5';

    // 1. Alpine planet Sylva
    const sylvaReport = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      if (app.gameMode !== 'free') { app.returnToStart(); app.startFreeFlight(); }
      const pl = app.sys.planets.find((p) => p.id === 'sylva');
      if (!pl) return { found: false };
      const data = await app._prewarmPlanet(pl);
      app._enterPlanetSurface(pl, data);
      app.ship.pos = [2662.4 * 0.5, 220, 2662.4 * 0.5];
      app.surfFlight.pit = -0.14;
      for (let i = 0; i < 120 && (app.cloudVeil >= 0.25 || app.reentryHeat >= 0.08); i++) {
        app.time += 0.05;
        app._stepFlight(0.05);
        app.ship.pos[1] = Math.max(app.ship.pos[1], 190);
      }
      app._updateCamera(0.02);
      app._renderCurrent();

      const attr0 = data.attribLevels[0];
      const matCounts = [0, 0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < attr0.length; i += 4) {
        const m = Math.min(7, Math.floor(attr0[i + 1] / 32));
        matCounts[m]++;
      }
      let maxH = -999;
      for (let i = 0; i < data.cpuH16.length; i++) {
        const h = data.cpuH16[i] / 128 - 64;
        if (h > maxH) maxH = h;
      }
      return {
        found: true,
        cloudVeil: Number((app.cloudVeil || 0).toFixed(3)),
        water: matCounts[0],
        greenForest: matCounts[3] + matCounts[4],
        snowPeaks: matCounts[6],
        snowyForest: matCounts[7],
        maxH: Number(maxH.toFixed(1)),
      };
    })()`);

    this.assert(stage, 'R3: Alpine planet Sylva has water, green forests, snowy peaks & snowy forests',
      sylvaReport.found && sylvaReport.cloudVeil < 0.25 && sylvaReport.water > 500 && sylvaReport.greenForest > 5000 && sylvaReport.snowPeaks > 500 && sylvaReport.snowyForest > 200 && sylvaReport.maxH <= 122,
      `cloudVeil=${sylvaReport.cloudVeil}, water=${sylvaReport.water}, green=${sylvaReport.greenForest}, snow=${sylvaReport.snowPeaks}, snowyForest=${sylvaReport.snowyForest}, maxH=${sylvaReport.maxH}`);
    await this.snap('05_m5_sylva_alpine.png');

    // 2. Storm Ocean planet Tempest
    const tempestReport = await this.cdp.evaluate(`(async () => {
      const app = window.AETHERION;
      const pl = app.sys.planets.find((p) => p.id === 'tempest');
      if (!pl) return { found: false };
      const data = await app._prewarmPlanet(pl);
      app._enterPlanetSurface(pl, data);

      const hasWaveFn = typeof app.sampleOceanWaveY === 'function';
      let minWave = Infinity, maxWave = -Infinity, periodicErr = 999;
      if (hasWaveFn) {
        for (let t = 0; t <= 4.0; t += 0.25) {
          const y = app.sampleOceanWaveY(512, 512, t);
          if (y < minWave) minWave = y;
          if (y > maxWave) maxWave = y;
        }
        const y0 = app.sampleOceanWaveY(400, 700, 1.5);
        const y1 = app.sampleOceanWaveY(400 + 2662.4, 700 + 2662.4, 1.5);
        periodicErr = Math.abs(y0 - y1);
      }

      // Fly low over ocean to check spray / render
      app.ship.pos = [1331.2, 22, 1331.2];
      app.surfFlight.pit = 0;
      for (let i = 0; i < 20; i++) {
        app.time += 0.04;
        app._stepFlight(0.04);
      }
      app._updateCamera(0.016);
      app._renderCurrent();

      return {
        found: true,
        hasWaveFn,
        waveSwing: Number((maxWave - minWave).toFixed(2)),
        periodicErr: Number(periodicErr.toFixed(6)),
        glError: app.renderer.gl.getError(),
      };
    })()`);

    this.assert(stage, 'R3: Storm planet Tempest has periodic dynamic ocean wave physics',
      tempestReport.found && tempestReport.hasWaveFn && tempestReport.waveSwing > 2.5 && tempestReport.periodicErr < 1e-3 && tempestReport.glError === 0,
      `waveSwing=${tempestReport.waveSwing}m, periodicErr=${tempestReport.periodicErr}, glError=${tempestReport.glError}`);
    await this.snap('05_m5_tempest_ocean.png');

    // 3. 100% Russian UI localization check across menus, HUD, tactical terminal & air port
    const locReport = await this.cdp.evaluate(`(() => {
      const app = window.AETHERION;
      const forbiddenRe = /\\b(WARP|MENU|PIXEL\\s+PIPELINE|AVATAR)\\b|(?:^|[\\s\\d·])(M\\/S|KM)(?:$|[\\s·.,!])/i;
      const violations = [];
      const scanVisible = (label) => {
        const roots = [
          document.getElementById('startOverlay'),
          document.getElementById('flightHud'),
          document.getElementById('tacticalOverlay'),
          document.getElementById('portOverlay'),
        ];
        for (const root of roots) {
          if (!root || root.hidden) continue;
          if (root.tagName.toLowerCase() === 'es-overlay' && !root.hasAttribute('open')) continue;
          const all = [root, ...root.querySelectorAll('*')];
          for (const el of all) {
            if (el.hidden || el.closest('[hidden]')) continue;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            for (const node of el.childNodes) {
              if (node.nodeType === 3) {
                const txt = node.textContent.trim();
                if (txt && forbiddenRe.test(txt)) {
                  violations.push({ screen: label, id: el.id || el.tagName, text: txt });
                }
              }
            }
            const badge = el.getAttribute?.('badge');
            if (badge && forbiddenRe.test(badge)) {
              violations.push({ screen: label, id: el.id || el.tagName, badge });
            }
          }
        }
      };

      // Scan Flight HUD
      app.ui.updateFlightHud();
      scanVisible('flight');

      // Scan Tactical Map, Archive, Settings
      app.openTactical('map', 'flight');
      scanVisible('tactical:map');
      document.getElementById('tacTabs')?.select('archive', true);
      scanVisible('tactical:archive');
      document.getElementById('tacTabs')?.select('settings', true);
      scanVisible('tactical:settings');
      app.closeTactical();

      // Scan Start Menu
      app.returnToStart();
      scanVisible('start');

      const ids = ['btnStartStory', 'btnFreeFlight', 'btnStartSettings', 'btnStartControls', 'hudZonePill', 'hudMissionTitle'];
      const texts = ids.map((id) => ({ id, text: document.getElementById(id)?.textContent?.trim() || '' }));
      const hasCyrillic = texts.every((t) => /[А-Яа-яЁё]/.test(t.text));
      return { lang: document.documentElement.lang, hasCyrillic, violations, texts };
    })()`);

    this.assert(stage, 'Localization: 100% Cyrillic UI (zero leftover WARP/MENU/PIXEL PIPELINE/M/S/KM/AVATAR)',
      locReport.lang === 'ru' && locReport.hasCyrillic && locReport.violations.length === 0,
      locReport.violations.length ? `violations: ${JSON.stringify(locReport.violations)}` : `lang=${locReport.lang}, 0 Latin UI leaks across start/flight/tactical`);

    this.assertNoRuntimeErrors(stage);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const browserExe = findBrowserExecutable(opts.browser);
  const cdpPort = await getFreePort();
  fs.mkdirSync(opts.outDir, { recursive: true });
  const profileDir = path.join(opts.outDir, `cdp_profile_${process.pid}`);
  fs.mkdirSync(profileDir, { recursive: true });

  let ownServer = null;
  let browserProc = null;
  let cdp = null;

  const cleanup = () => {
    try { cdp?.close(); } catch {}
    if (browserProc && !browserProc.killed) {
      try { browserProc.kill('SIGKILL'); } catch {}
    }
    if (ownServer) {
      try { ownServer.close(); } catch {}
    }
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
  };

  process.on('SIGINT', () => { cleanup(); process.exit(130); });
  process.on('SIGTERM', () => { cleanup(); process.exit(143); });

  try {
    const alreadyRunning = await isServerAlive(opts.port);
    if (!alreadyRunning) {
      try {
        ownServer = await startStaticServer(WORKSPACE_DIR, opts.port);
        console.log(`Static HTTP server started on http://127.0.0.1:${opts.port}`);
      } catch (err) {
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          const fallbackPort = await getFreePort();
          ownServer = await startStaticServer(WORKSPACE_DIR, fallbackPort);
          opts.port = fallbackPort;
          console.log(`Port 4173 unavailable (${err.code}); static HTTP server started on http://127.0.0.1:${opts.port}`);
        } else {
          throw err;
        }
      }
    } else {
      console.log(`Attached to existing HTTP server on http://127.0.0.1:${opts.port}`);
    }

    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--enable-webgl',
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-unsafe-swiftshader',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,720',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--mute-audio',
      'about:blank',
    ];

    browserProc = spawn(browserExe, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const stderrTail = [];
    browserProc.stderr?.on('data', (chunk) => {
      const s = chunk.toString('utf8').trim();
      if (s) {
        stderrTail.push(s);
        if (stderrTail.length > 20) stderrTail.shift();
      }
    });
    browserProc.on('exit', (code, sig) => {
      if (code !== null && code !== 0 && !cdp?._closing) {
        console.error(`Browser exited unexpectedly (code=${code}, sig=${sig}). Tail:\n${stderrTail.join('\n')}`);
      }
    });
    const target = await waitForJsonList(cdpPort, 20000);
    cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Console.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    cdp.on('Inspector.targetCrashed', () => {
      console.error('CDP Inspector.targetCrashed received!');
    });

    const runner = new CheckRunner(cdp, opts);

    cdp.on('Network.responseReceived', (params) => {
      const status = params?.response?.status;
      const url = params?.response?.url || '';
      if (status >= 400) {
        runner.consoleErrors.push(`HTTP ${status}: ${url}`);
      }
    });

    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || 'Uncaught exception';
      runner.pageErrors.push(desc);
    });
    cdp.on('Console.messageAdded', (params) => {
      if (params?.message?.level === 'error') {
        runner.consoleErrors.push(params.message.text || 'console.error');
      }
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const msg = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        runner.consoleErrors.push(msg || 'console.error');
      }
    });
    cdp.on('Log.entryAdded', (params) => {
      if (params?.entry?.level === 'error') {
        runner.consoleErrors.push(params.entry.text || 'log error');
      }
    });

    await runner.runSmoke();
    if (opts.stage === 'm1' || opts.stage === 'full') await runner.runM1();
    if (opts.stage === 'm2' || opts.stage === 'full') await runner.runM2();
    if (opts.stage === 'm3' || opts.stage === 'full') await runner.runM3();
    if (opts.stage === 'm4' || opts.stage === 'full') await runner.runM4();
    if (opts.stage === 'm5' || opts.stage === 'full') await runner.runM5();

    const passedCount = runner.results.filter((r) => r.passed).length;
    const failedCount = runner.results.length - passedCount;
    console.log('\n=== SUMMARY ===');
    console.log(`Stage: ${opts.stage} | Passed: ${passedCount}/${runner.results.length} | Failed: ${failedCount}`);
    if (runner.screenshots.length) {
      console.log(`Screenshots saved in: ${opts.outDir}`);
      for (const s of runner.screenshots) console.log(`  - ${path.basename(s)}`);
    }

    if (failedCount > 0) {
      process.exitCode = 1;
    }
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error('Verification harness fatal error:', err);
  process.exitCode = 1;
});
