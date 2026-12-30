#!/usr/bin/env node
// ============================================================================
// AETHERION — Combat, AI, Hangar Collision, Transitions & Space Atmosphere
// Headless WebGL 2 Regression & Visual-Capture Verification Harness
// Zero external dependencies (Node.js built-in http, fs, path, net, child_process, WebSocket)
// Usage:
//   node tests/verify_combat_cutscenes.mjs [--url=local] [--browser=chrome|edge|auto] [--no-screenshots] [--out-dir=...]
// ============================================================================

import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_OUT_DIR = 'C:\\Users\\SG\\.gemini\\antigravity\\scratch\\teamwork_tmp\\verify_combat_cutscenes_out';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.ttf': 'font/ttf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function parseArgs(argv) {
  const opts = {
    url: 'local',
    outDir: process.env.AETHERION_OUT_DIR || DEFAULT_OUT_DIR,
    preloadTimeoutMs: 180000,
    screenshots: true,
    browser: 'chrome',
  };
  for (const arg of argv) {
    if (arg.startsWith('--url=')) opts.url = arg.slice(6).trim();
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10).trim();
    else if (arg.startsWith('--timeout=')) opts.preloadTimeoutMs = Number(arg.slice(10)) || 180000;
    else if (arg === '--no-screenshots') opts.screenshots = false;
    else if (arg.startsWith('--browser=')) opts.browser = arg.slice(10).trim().toLowerCase();
  }
  return opts;
}

function findBrowserExecutable(pref = 'chrome') {
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const edgeAlt = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
  const candidates = pref === 'edge'
    ? [edgePath, edgeAlt, chromePath]
    : [chromePath, edgePath, edgeAlt];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`No headless Chrome/Edge executable found. Checked:\n${candidates.join('\n')}`);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close((err) => (err ? rej(err) : res(port)));
    });
  });
}

async function isServerAlive(urlStr) {
  try {
    const res = await fetch(urlStr, { method: 'GET', signal: AbortSignal.timeout(1200) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

function startStaticServer(rootDir, port) {
  return new Promise((res, rej) => {
    const srv = http.createServer((req, r) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        let rel = decodeURIComponent(reqUrl.pathname);
        if (rel === '/') rel = '/aetherion.html';
        const full = path.resolve(rootDir, '.' + rel);
        if (!full.startsWith(path.resolve(rootDir))) {
          r.writeHead(403);
          r.end('Forbidden');
          return;
        }
        fs.stat(full, (err, st) => {
          if (err || !st.isFile()) {
            r.writeHead(404);
            r.end('Not Found');
            return;
          }
          const ext = path.extname(full).toLowerCase();
          r.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Content-Length': st.size,
            'Cache-Control': 'no-store',
          });
          if (req.method === 'HEAD') {
            r.end();
            return;
          }
          fs.createReadStream(full).pipe(r);
        });
      } catch (e) {
        r.writeHead(500);
        r.end(String(e));
      }
    });
    srv.on('error', rej);
    srv.listen(port, '127.0.0.1', () => res(srv));
  });
}

async function launchBrowser(browserExe, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const userDataDir = path.join(outDir, `cdp_profile_${process.pid}_${Date.now()}`);
  fs.mkdirSync(userDataDir, { recursive: true });
  const port = await freePort();

  const proc = spawn(browserExe, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader-webgl',
    '--enable-unsafe-swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--window-size=1280,720',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--mute-audio',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch { /* retry */ }
    await wait(150);
  }
  if (!wsUrl) throw new Error('Chrome/Edge CDP did not start');

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let seq = 0;
  const pending = new Map();
  const consoleErrs = [];

  ws.onmessage = (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString('utf8'));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, method } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP ${method}: ${msg.error.message}`));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const det = msg.params?.exceptionDetails;
      consoleErrs.push(`EXC: ${det?.text || ''} ${det?.exception?.description || ''}`.trim());
    } else if (msg.method === 'Console.messageAdded' && msg.params?.message?.level === 'error') {
      consoleErrs.push(`CONSOLE: ${msg.params.message.text}`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleErrs.push(`CONSOLE_API: ${text}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      consoleErrs.push(`LOG: ${msg.params.entry.text}`);
    } else if (msg.method === 'Network.responseReceived') {
      const status = msg.params?.response?.status || 0;
      const url = msg.params?.response?.url || '';
      if (status >= 400 && !url.endsWith('/favicon.ico')) {
        consoleErrs.push(`HTTP_${status}: ${url}`);
      }
    }
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) {
      reject(new Error(`CDP socket closed before ${method}`));
      return;
    }
    const id = ++seq;
    pending.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Console.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Runtime.evaluate error');
    }
    return r.result?.value;
  };

  const cleanup = () => {
    try { ws.close(); } catch { /* ignore */ }
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch { /* ignore */ }
  };

  return { proc, ws, send, evalJs, consoleErrs, cleanup };
}

async function waitForMountAndAssets(evalJs, preloadTimeoutMs) {
  let mounted = false;
  for (let i = 0; i < 120; i++) {
    const st = await evalJs(`({
      ready: Boolean(window.AETHERION && window.AETHERION.renderer && window.AETHERION.renderer.gl),
      err: document.getElementById('errorBox')?.textContent?.trim() || ''
    })`);
    if (st.ready) { mounted = true; break; }
    if (st.err) throw new Error(`AETHERION errorBox: ${st.err}`);
    await wait(200);
  }
  if (!mounted) throw new Error('AETHERION failed to mount');

  await evalJs(`Promise.race([
    window.AETHERION.renderer.allAssetsReadyPromise.then(() => ({ ok: true })),
    new Promise((_, rej) => setTimeout(() => rej(new Error('allAssetsReadyPromise timeout after ${preloadTimeoutMs}ms')), ${preloadTimeoutMs}))
  ])`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const browserExe = findBrowserExecutable(opts.browser);
  fs.mkdirSync(opts.outDir, { recursive: true });

  let srv = null;
  let pageUrl = opts.url;

  if (opts.url === 'local') {
    const port = await freePort();
    srv = await startStaticServer(ROOT, port);
    pageUrl = `http://127.0.0.1:${port}/aetherion.html`;
    console.log(`[server] Local static server started: ${pageUrl}`);
  } else {
    const parsed = new URL(opts.url);
    if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && !(await isServerAlive(opts.url))) {
      const port = Number(parsed.port) || 4173;
      srv = await startStaticServer(ROOT, port);
      console.log(`[server] Local static server started on port ${port} for ${pageUrl}`);
    } else {
      console.log(`[target] Using external URL: ${pageUrl}`);
    }
  }

  const browser = await launchBrowser(browserExe, opts.outDir);
  const { send, evalJs, consoleErrs } = browser;

  const shot = async (name) => {
    if (!opts.screenshots) return;
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(opts.outDir, name), Buffer.from(r.data, 'base64'));
  };

  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name} — ${JSON.stringify(detail)}`);
  };

  try {
    await send('Page.navigate', { url: pageUrl });
    await waitForMountAndAssets(evalJs, opts.preloadTimeoutMs);

    // Freeze rAF loop for deterministic verification & enter Free Flight in Aetheris
    await evalJs(`(() => {
      const a = window.AETHERION;
      a._origLoop = a._loop;
      a._loop = () => {};
      a.startFreeFlight();
      a.setQuality('0');
      a.setRenderMode('bayer4');
      return true;
    })()`);

    // =======================================================================
    // SECTION 1: Combat, Aim Assist, Swept Collision, Missiles, Hitmarkers & AI
    // =======================================================================

    // 1A. Gimbal micro-assist + Gate 8 invariants (muzzleGlow===0, 0 PT.FIRE, maxBoltR<=1.35)
    const combatGimbal = await evalJs(`(async () => {
      const a = window.AETHERION;
      const { buildLaserBolt3D } = await import(new URL('./src/meshes.js', document.baseURI).href);
      a._loadSystem('aetheris', true);
      a.mode = 'space';
      a.entryState = 'none';
      a.warping = false;
      a.shipAlive = true;
      a.drones = [];
      a.boss = null;
      a.worldTransports = [];
      a.projectiles = [];
      a.particles = [];
      a.muzzleGlow = 0;
      a.ship.pos = [100000, 50000, 100000];
      a.ship.vel = [0, 0, 0];
      a._orientShipToward([0, 0, 1], [0, 1, 0]);
      a._updateCamera(0.016);

      // Spawn target slightly off-boresight (~2 deg right & up) inside gimbal cone
      const dr = a._spawnDrone([100014, 50007, 100400], [100014, 50007, 100400], false, 'raider');
      a.lockedEnemy = { kind: 'drone', id: 'gimbal_tgt', obj: dr, pos: dr.pos, vel: [0, 0, 0], dist: 400 };
      a.mouseAim = [0.06, -0.02];
      a.ship.fireCd = 0;
      a.ship.heat = 0;
      a.ship.overheated = false;
      a._firePrimary();

      const bolts = a.projectiles.slice(-2);
      const fireAfterShot = a.particles.filter((p) => p.type === 1).length;
      const boltVelUnit = bolts.length ? (() => {
        const v = bolts[0].vel;
        const l = Math.hypot(v[0], v[1], v[2]) || 1;
        return [v[0] / l, v[1] / l, v[2] / l];
      })() : [0, 0, 1];
      const fwd = a.ship.basis[2];
      const dotBoresight = Math.max(-1, Math.min(1, boltVelUnit[0] * fwd[0] + boltVelUnit[1] * fwd[1] + boltVelUnit[2] * fwd[2]));
      const gimbalAngleRad = Math.acos(dotBoresight);

      const boltGeo = buildLaserBolt3D();
      let maxBoltR = 0;
      for (let i = 0; i < boltGeo.length; i += 7) {
        const r = Math.hypot(boltGeo[i], boltGeo[i + 1]);
        if (r > maxBoltR) maxBoltR = r;
      }
      a.mouseAim = [0, 0];

      return {
        boltCount: bolts.length,
        muzzleGlow: a.muzzleGlow,
        fireAfterShot,
        maxBoltR: Number(maxBoltR.toFixed(3)),
        gimbalAngleRad: Number(gimbalAngleRad.toFixed(4)),
        steeredRight: boltVelUnit[0] > 0.005,
        glErr: a.renderer.gl.getError(),
      };
    })()`);

    check('Combat 1.1: Gimbal micro-assist + muzzleGlow===0 + 0 PT.FIRE + maxBoltR<=1.35',
      combatGimbal.boltCount === 2
        && combatGimbal.muzzleGlow === 0
        && combatGimbal.fireAfterShot === 0
        && combatGimbal.maxBoltR <= 1.35
        && combatGimbal.gimbalAngleRad > 0.004 && combatGimbal.gimbalAngleRad <= 0.06
        && combatGimbal.steeredRight
        && combatGimbal.glErr === 0,
      combatGimbal);

    // 1B. Swept bolt collision at dt=0.05 + Dual-signature _spawnBlasterImpact
    const combatSwept = await evalJs(`(() => {
      const a = window.AETHERION;
      a.drones = [];
      a.projectiles = [];
      a.particles = [];
      a.ship.pos = [100000, 50000, 99800];
      a.ship.vel = [0, 0, 0];
      a._orientShipToward([0, 0, 1], [0, 1, 0]);

      // Drone sits mid-segment: bolt travels 100000 -> 100051.5 in dt=0.05 (would tunnel past endpoint check!)
      const dr = a._spawnDrone([100000, 50000, 100025], [100000, 50000, 100025], false, 'raider');
      dr.vel = [0, 0, 0];
      const hpBefore = dr.hp + dr.shield;
      const bolt = {
        alive: true, fromPlayer: true, faction: 'player',
        pos: [100000, 50000, 100000], spawnPos: [100000, 50000, 100000], dist: 0,
        vel: [0, 0, 1030], damage: 35, life: 1.85,
      };
      a.projectiles.push(bolt);
      a.time += 0.05;
      a._stepFlight(0.05);
      const hpAfter = dr.hp + dr.shield;
      const sweptHit = !bolt.alive && hpAfter < hpBefore;

      // Dual-signature _spawnBlasterImpact (2-arg and 3-arg) with zero PT.FIRE
      a.particles = [];
      a._spawnBlasterImpact([100000, 50000, 100100], 'metal');
      const fire2Arg = a.particles.filter((p) => p.type === 1).length;
      const parts2Arg = a.particles.length;

      a.particles = [];
      a._spawnBlasterImpact([100000, 50000, 100100], [0, 0, -1], 'metal');
      const fire3Arg = a.particles.filter((p) => p.type === 1).length;
      const parts3Arg = a.particles.length;

      return {
        hpBefore,
        hpAfter,
        sweptHit,
        fire2Arg,
        parts2Arg,
        fire3Arg,
        parts3Arg,
        glErr: a.renderer.gl.getError(),
      };
    })()`);

    check('Combat 1.2: Swept bolt collision (dt=0.05) + Dual-signature _spawnBlasterImpact (0 PT.FIRE)',
      combatSwept.sweptHit
        && combatSwept.fire2Arg === 0 && combatSwept.parts2Arg > 0
        && combatSwept.fire3Arg === 0 && combatSwept.parts3Arg > 0
        && combatSwept.glErr === 0,
      combatSwept);

    // 1C. Missile lock-on (lockProgress 0->1, lockReady) & back-compat unlocked/locked _fireMissile
    const combatMissiles = await evalJs(`(() => {
      const a = window.AETHERION;
      a.drones = [];
      a.missiles = [];
      a.projectiles = [];
      a.ship.pos = [100000, 50000, 100000];
      a.ship.vel = [0, 0, 0];
      a._orientShipToward([0, 0, 1], [0, 1, 0]);
      a._updateCamera(0.016);

      // Unguided fallback when no enemies in cone
      a.missilesReady = 6;
      a.ship.missileCd = 0;
      a._fireMissile();
      const unguidedOk = a.missiles.length === 1 && a.missiles[0].target === null;

      // Unlocked back-compat with enemy in 0.62 cone before lock completes
      const dr = a._spawnDrone([100000, 50000, 100650], [100000, 50000, 100650], false, 'raider');
      dr.vel = [0, 0, 0];
      a.lockedEnemy = { kind: 'drone', id: 'lock_tgt', obj: dr, pos: dr.pos, vel: [0, 0, 0], dist: 650 };
      if (a.combatState) {
        a.combatState.lockProgress = 0;
        a.combatState.lockReady = false;
      }
      a.ship.missileCd = 0;
      a._fireMissile();
      const unlockedTargetOk = a.missiles.length === 2 && a.missiles[1].target?.obj === dr;
      const unlockedDmg = a.missiles[1]?.damage || 0;

      // Now accumulate lockProgress 0 -> 1 over ~0.9s while enemy stays inside 16 deg cone
      if (a.combatState) {
        a.combatState.lockProgress = 0;
        a.combatState.lockReady = false;
      }
      const p0 = a.combatState?.lockProgress ?? -1;
      for (let i = 0; i < 18; i++) {
        dr.pos = [100000, 50000, 100650];
        dr.vel = [0, 0, 0];
        a.ship.pos = [100000, 50000, 100000];
        a.ship.vel = [0, 0, 0];
        a._orientShipToward([0, 0, 1], [0, 1, 0]);
        a._updateCamera(0.05);
        a.time += 0.05;
        a._stepFlight(0.05);
      }
      const p1 = a.combatState?.lockProgress ?? -1;
      const lockReady = Boolean(a.combatState?.lockReady);
      a.ship.missileCd = 0;
      a._fireMissile();
      const lockedMissile = a.missiles[a.missiles.length - 1];
      const lockedDmg = lockedMissile?.damage || 0;

      return {
        hasCombatState: Boolean(a.combatState),
        unguidedOk,
        unlockedTargetOk,
        p0: Number(p0.toFixed(3)),
        p1: Number(p1.toFixed(3)),
        lockReady,
        unlockedDmg: Number(unlockedDmg.toFixed(1)),
        lockedDmg: Number(lockedDmg.toFixed(1)),
        lockedBonusOk: lockedDmg > unlockedDmg || Boolean(lockedMissile?.locked),
      };
    })()`);

    check('Combat 1.3: Missile lockProgress 0->1, lockReady & back-compat unlocked/locked _fireMissile',
      combatMissiles.hasCombatState
        && combatMissiles.unguidedOk
        && combatMissiles.unlockedTargetOk
        && combatMissiles.p0 === 0
        && combatMissiles.p1 >= 0.99
        && combatMissiles.lockReady
        && combatMissiles.lockedBonusOk,
      combatMissiles);

    // 1D. #hitmarker state classes on shield / hull / kill + 0 PT.FIRE on hits
    const combatHitmarker = await evalJs(`(() => {
      const a = window.AETHERION;
      a.drones = [];
      a.particles = [];
      const dr = a._spawnDrone([100000, 50000, 100350], [100000, 50000, 100350], false, 'raider');
      dr.shield = 60;
      dr.hp = 90;

      // Shield hit
      a._damageEnemy(dr, 20, true);
      a.ui.updateFlightHud();
      const hmEl = document.getElementById('hitmarker');
      const shieldCls = hmEl ? [...hmEl.classList] : [];
      const shieldKind = a.combatState?.hitmarker?.kind || '';
      const fireAfterShield = a.particles.filter((p) => p.type === 1).length;

      // Hull hit (drain shield first)
      dr.shield = 0;
      a._damageEnemy(dr, 25, true);
      a.ui.updateFlightHud();
      const hullCls = hmEl ? [...hmEl.classList] : [];
      const hullKind = a.combatState?.hitmarker?.kind || '';
      const fireAfterHull = a.particles.filter((p) => p.type === 1).length;

      // Kill
      a._damageEnemy(dr, 500, true);
      a.ui.updateFlightHud();
      const killCls = hmEl ? [...hmEl.classList] : [];
      const killKind = a.combatState?.hitmarker?.kind || '';

      return {
        hasHitmarkerEl: Boolean(hmEl),
        shieldCls,
        shieldKind,
        fireAfterShield,
        hullCls,
        hullKind,
        fireAfterHull,
        killCls,
        killKind,
      };
    })()`);

    check('Combat 1.4: #hitmarker state classes (shield/hull/kill) & 0 PT.FIRE on hits',
      combatHitmarker.hasHitmarkerEl
        && (combatHitmarker.shieldCls.includes('shield') || combatHitmarker.shieldKind === 'shield')
        && (combatHitmarker.hullCls.includes('hull') || combatHitmarker.hullKind === 'hull')
        && (combatHitmarker.killCls.includes('kill') || combatHitmarker.killKind === 'kill')
        && combatHitmarker.fireAfterShield === 0
        && combatHitmarker.fireAfterHull === 0,
      combatHitmarker);

    // 1E. Multi-phase AI (interceptor, raider, gunship), obstacle avoidance, zero NaN & wave completion
    const combatAi = await evalJs(`(() => {
      const a = window.AETHERION;
      a._loadSystem('aetheris', true);
      a.mode = 'space';
      a.entryState = 'none';
      a.warping = false;
      a.shipAlive = true;
      a.drones = [];
      a.boss = null;
      a.encounters.wavesCleared = 0;
      a.encounters.waveActive = true;
      a.encounters.interWaveTimer = 0;
      a.encounters.bossWarningTimer = 0;

      a.ship.pos = [120000, 10000, 120000];
      a.ship.vel = [0, 0, 80];
      a._orientShipToward([0, 0, 1], [0, 1, 0]);
      const stats = a.getActiveShipStats();
      a.ship.shield = stats.maxShield;
      a.ship.armor = stats.maxArmor;
      a.ship.hull = stats.maxHull;

      const dInt = a._spawnDrone([120180, 10020, 120460], [120000, 10000, 120400], false, 'interceptor');
      const dRai = a._spawnDrone([119820, 9980, 120520], [120000, 10000, 120400], false, 'raider');
      const dGun = a._spawnDrone([120040, 10060, 120780], [120000, 10000, 120400], false, 'gunship');
      for (const dr of [dInt, dRai, dGun]) dr.isWaveEnemy = true;

      const phasesByRole = {
        interceptor: new Set(),
        raider: new Set(),
        gunship: new Set(),
      };
      let anyNaN = false;
      // Place an obstacle asteroid right ahead of interceptor test path during second half
      const ast = a.asteroids?.[0];
      let minAstDist = Infinity;

      for (let i = 0; i < 80; i++) {
        a.time += 0.05;
        // Keep player alive & gently strafing
        a.ship.shield = stats.maxShield;
        a.ship.hull = stats.maxHull;
        a._stepFlight(0.05);
        for (const dr of [dInt, dRai, dGun]) {
          if (dr.aiPhase) phasesByRole[dr.kind]?.add(dr.aiPhase);
          if ([...dr.pos, ...dr.vel].some((n) => !Number.isFinite(n))) anyNaN = true;
        }
      }

      // Dedicated obstacle-avoidance test: drone heading directly into an asteroid clears it without NaN
      let avoidOk = false;
      if (ast) {
        const obsDr = a._spawnDrone([ast.pos[0], ast.pos[1], ast.pos[2] - (ast.radius + 95)], ast.pos, false, 'interceptor');
        obsDr.vel = [0, 0, 140];
        a.ship.pos = [ast.pos[0], ast.pos[1], ast.pos[2] + 350];
        for (let i = 0; i < 40; i++) {
          a.time += 0.05;
          a._stepFlight(0.05);
          if ([...obsDr.pos, ...obsDr.vel].some((n) => !Number.isFinite(n))) anyNaN = true;
          const dAst = Math.hypot(obsDr.pos[0] - ast.pos[0], obsDr.pos[1] - ast.pos[1], obsDr.pos[2] - ast.pos[2]);
          if (dAst < minAstDist) minAstDist = dAst;
        }
        avoidOk = minAstDist >= ast.radius * 0.7;
        obsDr.alive = false;
      }

      // Render a combat HUD frame with locked target + hitmarker + lock progress for screenshot
      a.ship.pos = [dGun.pos[0] - 80, dGun.pos[1] + 25, dGun.pos[2] - 260];
      a._orientShipToward([dGun.pos[0] - a.ship.pos[0], dGun.pos[1] - a.ship.pos[1], dGun.pos[2] - a.ship.pos[2]], [0, 1, 0]);
      a.lockedEnemy = { kind: 'drone', id: 'vis_tgt', obj: dGun, pos: dGun.pos, vel: dGun.vel, dist: 273 };
      if (a.combatState) {
        a.combatState.lockProgress = 0.78;
        a.combatState.lockReady = false;
      }
      a._damageEnemy(dGun, 15, true);
      a._updateCamera(0.016);
      a._renderCurrent();
      a.ui.updateFlightHud();

      // Clear wave and verify wave counter advances without softlock
      const wavesBefore = a.encounters.wavesCleared;
      for (const dr of a.drones) {
        if (dr.alive && dr.isWaveEnemy) a._damageEnemy(dr, 9999, true);
      }
      a.time += 0.05;
      a._stepFlight(0.05);
      const wavesAfter = a.encounters.wavesCleared;

      const allPhases = new Set([
        ...phasesByRole.interceptor,
        ...phasesByRole.raider,
        ...phasesByRole.gunship,
      ]);

      return {
        anyNaN,
        phases: {
          interceptor: [...phasesByRole.interceptor],
          raider: [...phasesByRole.raider],
          gunship: [...phasesByRole.gunship],
        },
        distinctPhaseCount: allPhases.size,
        minAstDist: Number.isFinite(minAstDist) ? Math.round(minAstDist) : -1,
        astRadius: ast ? Math.round(ast.radius) : -1,
        avoidOk,
        wavesBefore,
        wavesAfter,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('01_combat_hud_action.png');

    check('Combat 1.5: Multi-phase AI (interceptor/raider/gunship), obstacle avoidance, zero NaN & wave progression',
      !combatAi.anyNaN
        && combatAi.distinctPhaseCount >= 2
        && combatAi.phases.interceptor.length >= 1
        && combatAi.phases.raider.length >= 1
        && combatAi.phases.gunship.length >= 1
        && combatAi.avoidOk
        && combatAi.wavesAfter === combatAi.wavesBefore + 1
        && combatAi.glErr === 0,
      combatAi);

    // =======================================================================
    // SECTION 2: Hangar Collision Envelope, Seamless Transitions & Cutscenes
    // =======================================================================

    const hangarCollision = await evalJs(`(async () => {
      const a = window.AETHERION;
      const report = {};
      const origRender = a.renderer.renderScene.bind(a.renderer);
      const samples = [];

      const toLocal = (worldPos) => {
        const anchor = a.hangar.anchorPos;
        const b = a.hangar.hangarBasis;
        const rx = worldPos[0] - anchor[0];
        const ry = worldPos[1] - anchor[1];
        const rz = worldPos[2] - anchor[2];
        return [
          rx * b[0][0] + ry * b[0][1] + rz * b[0][2],
          rx * b[1][0] + ry * b[1][1] + rz * b[1][2],
          rx * b[2][0] + ry * b[2][1] + rz * b[2][2],
        ];
      };

      a.renderer.renderScene = (scene) => {
        if (scene?.hangarState?.active) {
          samples.push({
            phase: a.hangar.phase,
            shipLocalPos: toLocal(scene.hangarState.shipPos),
            camLocalPos: toLocal(scene.cam.pos),
          });
        }
        return origRender(scene);
      };

      try {
        for (const shipId of ['aetherion', 'valkyrie']) {
          samples.length = 0;
          a._loadSystem('aetheris', true);
          a.selectShip(shipId);
          a.screen = 'flight';
          a.mode = 'space';
          a.entryState = 'none';
          a.warping = false;
          a.shipAlive = true;

          const padY = shipId === 'valkyrie' ? 1.18 : 1.05;
          await a.hangar.open(false, a.sys.station);

          // Step dock_approach (if handled by transitions) + docking until phase === 'hangar'
          for (let i = 0; i < 160 && a.hangar.phase !== 'hangar'; i++) {
            a.time += 0.05;
            if (a.screen === 'hangar' && a.hangar.active) {
              a.hangar.step(0.05);
            } else {
              a._stepFlight(0.05);
              a._updateCamera(0.05);
            }
          }
          const reachedHangar = a.hangar.active && a.hangar.phase === 'hangar';

          // Test orbital camera bounds inside bay across extreme angles & zoom
          const camAngles = [
            [0.0, 0.06, 13.5],
            [Math.PI * 0.5, 0.68, 28.5],
            [Math.PI, 0.68, 28.5],
            [-Math.PI * 0.5, 0.24, 28.5],
            [0.14, 0.25, 20.5],
          ];
          for (const [az, el, dist] of camAngles) {
            a.hangar.azim = az;
            a.hangar.targetAzim = az;
            a.hangar.elev = el;
            a.hangar.targetElev = el;
            a.hangar.dist = dist;
            a.hangar.targetDist = dist;
            a.time += 0.05;
            a.hangar.step(0.05);
          }

          // Launch & step until completely back in flight with transitions idle
          a.hangar.launch();
          for (let i = 0; i < 180 && (a.hangar.active || a.transitions?.active); i++) {
            a.time += 0.05;
            if (a.hangar.active) {
              a.hangar.step(0.05);
            } else {
              a._stepFlight(0.05);
              a._updateCamera(0.05);
            }
          }

          const dockSamples = samples.filter((s) => s.phase === 'docking');
          const hangarSamples = samples.filter((s) => s.phase === 'hangar');
          const launchSamples = samples.filter((s) => s.phase === 'launching');

          const minShipY = samples.length ? Math.min(...samples.map((s) => s.shipLocalPos[1])) : -999;
          const maxAbsShipX = samples.length ? Math.max(...samples.map((s) => Math.abs(s.shipLocalPos[0]))) : 999;
          const maxDockShipZ = dockSamples.length ? Math.max(...dockSamples.map((s) => s.shipLocalPos[2])) : 999;
          const camBounds = hangarSamples.reduce((acc, s) => ({
            minX: Math.min(acc.minX, s.camLocalPos[0]),
            maxX: Math.max(acc.maxX, s.camLocalPos[0]),
            minY: Math.min(acc.minY, s.camLocalPos[1]),
            maxY: Math.max(acc.maxY, s.camLocalPos[1]),
            minZ: Math.min(acc.minZ, s.camLocalPos[2]),
            maxZ: Math.max(acc.maxZ, s.camLocalPos[2]),
          }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity });

          const fadeEl = document.getElementById('hangarFade');
          const hudEl = document.getElementById('flightHud');
          report[shipId] = {
            padY,
            reachedHangar,
            sampleCounts: { dock: dockSamples.length, hangar: hangarSamples.length, launch: launchSamples.length },
            minShipY: Number(minShipY.toFixed(3)),
            maxAbsShipX: Number(maxAbsShipX.toFixed(3)),
            maxDockShipZ: Number(maxDockShipZ.toFixed(3)),
            camBounds: Object.fromEntries(Object.entries(camBounds).map(([k, v]) => [k, Number(v.toFixed(2))])),
            endScreen: a.screen,
            endHangarActive: a.hangar.active,
            endFadeAlpha: a.hangar.fadeAlpha,
            fadeElHidden: Boolean(fadeEl?.hidden),
            hudHidden: Boolean(hudEl?.hidden),
            transActive: Boolean(a.transitions?.active),
            lockedInputs: Boolean(a.transitions?.lockedInputs),
          };
        }
      } finally {
        a.renderer.renderScene = origRender;
      }

      // Synchronous open(true) check + open hangar screenshot
      await a.hangar.open(true, a.sys.station);
      const syncOpenOk = a.hangar.active && a.hangar.phase === 'hangar' && a.screen === 'hangar' && a.hangar.fadeAlpha === 0;
      a.hangar.step(0.016);
      a.hangar.closeImmediate();

      // Bug 2A: open() rejects cleanly if shipAlive becomes false / screen==='dead' during ensureHangarLoaded()
      let deathDuringOpenOk = false;
      const origGlbHangar = a.renderer.glb.hangar;
      const origEnsureHangar = a.renderer.ensureHangarLoaded.bind(a.renderer);
      try {
        a._loadSystem('aetheris', true);
        a.screen = 'flight';
        a.mode = 'space';
        a.entryState = 'none';
        a.warping = false;
        a.shipAlive = true;
        a.renderer.glb.hangar = null;
        a.renderer.ensureHangarLoaded = async () => {
          a.shipAlive = false;
          a.screen = 'dead';
          return null;
        };
        const res = await a.hangar.open(false, a.sys.station);
        deathDuringOpenOk = res === false && !a.hangar.active && a.hangar.fadeAlpha === 0 && a.screen === 'dead';
      } finally {
        a.renderer.glb.hangar = origGlbHangar;
        a.renderer.ensureHangarLoaded = origEnsureHangar;
        a.shipAlive = true;
        a.screen = 'flight';
      }

      // Bug 2B: #hangarFade does not flash hidden=true during dock_approach -> hangar.open() handoff
      let handoffFadeNoFlash = false;
      if (a.transitions) {
        a._loadSystem('aetheris', true);
        a.screen = 'flight';
        a.mode = 'space';
        a.shipAlive = true;
        const stObj = a.sys.station;
        const fadeEl = document.getElementById('hangarFade');
        let sawFadeVisibleBeforeHandoff = false;
        let flashedHiddenDuringHandoff = false;
        a.transitions.start('dock_approach', {
          stationObj: stObj,
          duration: 0.85,
          onComplete: ({ skipped }) => {
            if (!skipped) a.hangar.open(false, stObj, { fromTransition: true });
          },
        });
        for (let i = 0; i < 40 && !a.hangar.active; i++) {
          a.time += 0.05;
          a._stepFlight(0.05);
          if (!a.hangar.active && a.transitions.fadeAlpha > 0.15) {
            if (!fadeEl?.hidden) sawFadeVisibleBeforeHandoff = true;
            else flashedHiddenDuringHandoff = true;
          }
        }
        // Immediately on handoff (before next step), #hangarFade must remain visible (hidden === false)
        const visibleRightAtHandoff = Boolean(a.hangar.active && a.hangar.phase === 'docking' && fadeEl && !fadeEl.hidden && a.hangar.fadeAlpha >= 0.9);
        handoffFadeNoFlash = sawFadeVisibleBeforeHandoff && !flashedHiddenDuringHandoff && visibleRightAtHandoff;
        a.hangar.closeImmediate();
      } else {
        handoffFadeNoFlash = true;
      }

      // Re-open synchronously so 02_hangar_docked.png captures the docked hangar view
      await a.hangar.open(true, a.sys.station);
      a.hangar.step(0.016);
      return {
        report,
        syncOpenOk,
        deathDuringOpenOk,
        handoffFadeNoFlash,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('02_hangar_docked.png');
    await evalJs(`window.AETHERION.hangar.closeImmediate()`);

    const hangarOk = ['aetherion', 'valkyrie'].every((id) => {
      const r = hangarCollision.report[id];
      return r
        && r.reachedHangar
        && r.sampleCounts.dock > 0 && r.sampleCounts.hangar > 0 && r.sampleCounts.launch > 0
        && r.minShipY >= r.padY - 0.01
        && r.maxAbsShipX <= 2.5
        && r.maxDockShipZ <= 2.0
        && r.camBounds.minX >= -14.51 && r.camBounds.maxX <= 14.51
        && r.camBounds.minY >= 1.59 && r.camBounds.maxY <= 11.81
        && r.camBounds.minZ >= -26.01 && r.camBounds.maxZ <= 11.01
        && r.endScreen === 'flight'
        && !r.endHangarActive
        && r.endFadeAlpha === 0
        && r.fadeElHidden
        && !r.hudHidden
        && !r.transActive
        && !r.lockedInputs;
    }) && hangarCollision.syncOpenOk && hangarCollision.deathDuringOpenOk && hangarCollision.handoffFadeNoFlash && hangarCollision.glErr === 0;

    check('Hangar 2.1: Non-clipping docking/launch trajectory, clamped orbit cam & clean exit (Aetherion + Valkyrie)',
      hangarOk,
      hangarCollision);

    // 2B. Hyperjump completion, TransitionDirector skip(), and death/respawn state restoration
    const transitionsTest = await evalJs(`(() => {
      const a = window.AETHERION;
      const hasTrans = Boolean(a.transitions);
      if (!hasTrans) return { hasTrans: false };

      a._loadSystem('aetheris', true);
      a.screen = 'flight';
      a.mode = 'space';
      a.shipAlive = true;

      // 1. triggerHyperjump('ceto') to completion
      a.triggerHyperjump('ceto');
      for (let i = 0; i < 200 && (a.warping || a.transitions.active); i++) {
        a.time += 0.05;
        a.flash *= Math.exp(-5.5 * 0.05);
        a.damageFlash *= Math.exp(-4.5 * 0.05);
        if (a.warping) a._stepHyperdrive(0.05);
        else a._stepFlight(0.05);
        a._updateCamera(0.05);
      }
      a.flash = 0;
      a.damageFlash = 0;
      const hyperDoneOk = a.sys.id === 'ceto'
        && !a.warping
        && !a.transitions.active
        && a.screen === 'flight'
        && !document.getElementById('flightHud')?.hidden
        && a.transitions.letterbox === 0
        && a.transitions.fadeAlpha === 0;

      // 2. transitions.skip() during active skippable cutscene (boss_arrival / system_discovery)
      a.transitions.start('system_discovery', {
        duration: 2.0,
        skippable: true,
        captionTitle: 'ТЕСТ СИСТЕМЫ',
        captionSub: 'ПРОВЕРКА',
      });
      const wasActiveDuring = a.transitions.active;
      a.transitions.skip();
      const skipOk = wasActiveDuring
        && !a.transitions.active
        && a.transitions.type === 'idle'
        && !a.transitions.lockedInputs
        && a.transitions.letterbox === 0
        && a.transitions.fadeAlpha === 0
        && a.screen === 'flight'
        && !document.getElementById('flightHud')?.hidden
        && document.getElementById('hangarFade')?.hidden !== false;

      // 3. Transition invulnerability + respawn during transition restores combatState & steering
      a.transitions.start('boss_arrival', { duration: 1.8, skippable: true });
      const shieldBefore = a.ship.shield;
      a._damagePlayer(45);
      const invulnOk = a.ship.shield === shieldBefore && a.shipAlive;

      if (a.combatState) {
        a.combatState.hitstop = 0.02;
        a.combatState.recoilKick = 0.5;
        a.combatState.lockProgress = 0.8;
        a.combatState.lockReady = true;
      }
      a.respawnAtStation();
      const respawnClean = !a.transitions.active
        && a.screen === 'flight'
        && !document.getElementById('flightHud')?.hidden
        && a.transitions.letterbox === 0
        && a.shipAlive
        && (!a.combatState || (
          a.combatState.hitstop === 0
          && a.combatState.recoilKick === 0
          && a.combatState.lockProgress === 0
          && !a.combatState.lockReady
        ));

      // Verify steering responsiveness after transition/respawn
      const basisBefore = [...a.ship.flightBasis[2]];
      a.mouseAim = [0.6, 0.25];
      for (let i = 0; i < 6; i++) {
        a.time += 0.05;
        a._stepFlight(0.05);
      }
      const basisAfter = [...a.ship.flightBasis[2]];
      const steerDelta = Math.hypot(
        basisAfter[0] - basisBefore[0],
        basisAfter[1] - basisBefore[1],
        basisAfter[2] - basisBefore[2],
      );
      a.mouseAim = [0, 0];

      // Bug 1: Active triggerHyperjump('kryon') is cleanly reset by respawnAtStation(), returnToStart(), and startFreeFlight()
      const warpResetRes = {};
      for (const method of ['respawnAtStation', 'returnToStart', 'startFreeFlight']) {
        a.startFreeFlight();
        a._loadSystem('aetheris', true);
        a.screen = 'flight';
        a.mode = 'space';
        a.shipAlive = true;
        a.triggerHyperjump('kryon');
        a._stepHyperdrive(0.15);
        const bannerDuring = !document.getElementById('warpBanner')?.hidden;
        const warpingDuring = Boolean(a.warping && a.warpCharge > 0);
        a[method]();
        warpResetRes[method] = {
          warpingDuring,
          bannerDuring,
          warpingAfter: a.warping,
          warpChargeAfter: a.warpCharge,
          bannerHiddenAfter: Boolean(document.getElementById('warpBanner')?.hidden),
        };
      }
      const warpResetOk = ['respawnAtStation', 'returnToStart', 'startFreeFlight'].every((m) => {
        const r = warpResetRes[m];
        return r.warpingDuring && r.bannerDuring && !r.warpingAfter && r.warpChargeAfter === 0 && r.bannerHiddenAfter;
      });

      // Bug 3: Killing a target sets #hitmarker .active.kill, and respawnAtStation() clears it synchronously without rAF
      a.startFreeFlight();
      a._loadSystem('aetheris', true);
      const hmEl = document.getElementById('hitmarker');
      const kDr = a._spawnDrone([100000, 50000, 100350], [100000, 50000, 100350], false, 'raider');
      a._damageEnemy(kDr, 9999, true);
      a.ui.updateFlightHud();
      const hitmarkerSetKill = Boolean(hmEl?.classList.contains('active') && hmEl?.classList.contains('kill'));
      a.respawnAtStation();
      const hitmarkerClearedSync = Boolean(hmEl && hmEl.className === '');

      return {
        hasTrans: true,
        hyperDoneOk,
        sysAfterHyper: a.sys.id,
        skipOk,
        invulnOk,
        respawnClean,
        steerDelta: Number(steerDelta.toFixed(4)),
        warpResetOk,
        warpResetRes,
        hitmarkerSetKill,
        hitmarkerClearedSync,
        glErr: a.renderer.gl.getError(),
      };
    })()`);

    check('Transitions 2.2: Hyperjump completion, transitions.skip(), invulnerability, warp/hitmarker reset & steering restore',
      transitionsTest.hasTrans
        && transitionsTest.hyperDoneOk
        && transitionsTest.skipOk
        && transitionsTest.invulnOk
        && transitionsTest.respawnClean
        && transitionsTest.steerDelta > 0.01
        && transitionsTest.warpResetOk
        && transitionsTest.hitmarkerSetKill
        && transitionsTest.hitmarkerClearedSync
        && transitionsTest.glErr === 0,
      transitionsTest);

    // =======================================================================
    // SECTION 3: Space Atmosphere (5 Systems), Dither Modes & Localization
    // =======================================================================

    const systems = ['aetheris', 'ceto', 'kryon', 'erebus', 'theia'];
    const sysMetrics = {};

    for (const sysId of systems) {
      const m = await evalJs(`(() => {
        const a = window.AETHERION;
        a.flash = 0;
        a.damageFlash = 0;
        a.swarmGlitch = 0;
        a.warpCharge = 0;
        a.warpAmount = 0;
        a.warpExit = 0;
        a._loadSystem(${JSON.stringify(sysId)}, true);
        a.screen = 'flight';
        a.mode = 'space';
        a.setRenderMode('bayer4');
        a.cycleCamera(0);
        // Sample open backdrop looking away from close station so system sky chromaticity is measured cleanly
        a.ship.pos = [450000, 35000, 450000];
        a.ship.vel = [0, 0, 0];
        a._orientShipToward([0.4, 0.15, 0.9], [0, 1, 0]);
        const savedShow = a.cam.showShip;
        a._updateCamera(0.016);
        a.cam.showShip = false;
        a._renderCurrent();

        const gl = a.renderer.gl;
        const W = a.renderer.displayW;
        const H = a.renderer.displayH;
        const buf = new Uint8Array(4 * 64 * 32);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(Math.floor(W * 0.25), Math.floor(H * 0.25), 64, 32, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        let sr = 0, sg = 0, sb = 0;
        const px = 64 * 32;
        for (let i = 0; i < buf.length; i += 4) {
          sr += buf[i];
          sg += buf[i + 1];
          sb += buf[i + 2];
        }
        a.cam.showShip = savedShow;

        // Now position camera nicely at system spawn vista for screenshot
        a._loadSystem(${JSON.stringify(sysId)}, true);
        a._updateCamera(0.016);
        a._renderCurrent();

        return {
          avgRgb: [Number((sr / px).toFixed(2)), Number((sg / px).toFixed(2)), Number((sb / px).toFixed(2))],
          hasAtmosProfile: Boolean(a.sys.atmosProfile),
          glErr: gl.getError(),
        };
      })()`);
      sysMetrics[sysId] = m;
      await shot(`03_sys_${sysId}_bayer4.png`);
    }

    // Compute minimum pairwise RGB distance across systems to verify distinct atmosphere chromaticity
    let minPairDist = Infinity;
    let maxPairDist = 0;
    for (let i = 0; i < systems.length; i++) {
      for (let j = i + 1; j < systems.length; j++) {
        const c1 = sysMetrics[systems[i]].avgRgb;
        const c2 = sysMetrics[systems[j]].avgRgb;
        const d = Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
        if (d < minPairDist) minPairDist = d;
        if (d > maxPairDist) maxPairDist = d;
      }
    }
    const allSysGlClean = systems.every((id) => sysMetrics[id].glErr === 0 && sysMetrics[id].hasAtmosProfile);

    check('Atmosphere 3.1: All 5 systems have atmosProfile, distinct chromaticity & glError===0',
      allSysGlClean && maxPairDist >= 3.0 && minPairDist >= 0.4,
      { minPairDist: Number(minPairDist.toFixed(2)), maxPairDist: Number(maxPairDist.toFixed(2)), sysMetrics });

    // 3B. Dither Modes (bayer4, bayer8, yliluoma, knoll) + Theia black hole center dark core (< 6 avg lum)
    const ditherCheck = await evalJs(`(() => {
      const a = window.AETHERION;
      const gl = a.renderer.gl;
      const modes = ['bayer4', 'bayer8', 'yliluoma', 'knoll'];
      const modeRes = {};
      for (const rm of modes) {
        a._loadSystem(rm === 'bayer8' ? 'kryon' : rm === 'knoll' ? 'erebus' : 'aetheris', true);
        a.setRenderMode(rm);
        a._updateCamera(0.016);
        a._renderCurrent();
        modeRes[rm] = {
          renderMode: a.renderer.renderMode,
          glErr: gl.getError(),
        };
      }

      // Check Theia black hole center luminance (< 6 avg) under bayer4
      a.flash = 0;
      a.damageFlash = 0;
      a.swarmGlitch = 0;
      a._loadSystem('theia', true);
      a.setRenderMode('bayer4');
      a.cycleCamera(1);
      a.ship.pos = [0, 3600, 125000];
      a._orientShipToward([0, -3600, -125000], [0, 1, 0]);
      a.ship.vel = [0, 0, 0];
      const savedCockpit = a.renderer.glb.cockpitWasp;
      a.renderer.glb.cockpitWasp = null;
      a._updateCamera(0.016);
      a._renderCurrent();

      const W = a.renderer.displayW;
      const H = a.renderer.displayH;
      const cPatch = new Uint8Array(4 * 10 * 10);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(Math.floor(W / 2 - 5), Math.floor(H / 2 - 5), 10, 10, gl.RGBA, gl.UNSIGNED_BYTE, cPatch);
      let sumCenter = 0;
      for (let i = 0; i < cPatch.length; i += 4) {
        sumCenter += cPatch[i] + cPatch[i + 1] + cPatch[i + 2];
      }
      const theiaAvgCenter = Number((sumCenter / (100 * 3)).toFixed(2));
      a.renderer.glb.cockpitWasp = savedCockpit;
      a.cycleCamera(0);

      return { modeRes, theiaAvgCenter, glErr: gl.getError() };
    })()`);

    // Capture dither variant screenshots
    for (const [sysId, rm] of [['kryon', 'bayer8'], ['aetheris', 'yliluoma'], ['erebus', 'knoll']]) {
      await evalJs(`(() => {
        const a = window.AETHERION;
        a._loadSystem(${JSON.stringify(sysId)}, true);
        a.setRenderMode(${JSON.stringify(rm)});
        a._updateCamera(0.016);
        a._renderCurrent();
      })()`);
      await shot(`04_dither_${rm}_${sysId}.png`);
    }

    const ditherClean = ['bayer4', 'bayer8', 'yliluoma', 'knoll'].every(
      (rm) => ditherCheck.modeRes[rm]?.renderMode === rm && ditherCheck.modeRes[rm]?.glErr === 0,
    );
    check('Atmosphere 3.2: All 4 dither modes clean & Theia black hole center lum < 6',
      ditherClean && ditherCheck.theiaAvgCenter < 6 && ditherCheck.glErr === 0,
      ditherCheck);

    // 3C. 100% Cyrillic localization check across HUD, cutscene bar, hangar & tactical UI
    const locCheck = await evalJs(`(() => {
      const a = window.AETHERION;
      a._loadSystem('aetheris', true);
      a.screen = 'flight';
      a.ui.updateFlightHud();
      const forbiddenRe = /\\b(WARP|MENU|PIXEL\\s+PIPELINE|AVATAR)\\b|(?:^|[\\s\\d·])(M\\/S|KM)(?:$|[\\s·.,!])/i;
      const violations = [];
      const scanRoot = (label, root) => {
        if (!root || root.hidden) return;
        if (root.tagName?.toLowerCase() === 'es-overlay' && !root.hasAttribute('open')) return;
        for (const el of [root, ...root.querySelectorAll('*')]) {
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
        }
      };

      scanRoot('flightHud', document.getElementById('flightHud'));
      if (a.transitions) {
        a.transitions.start('system_discovery', {
          duration: 2.0,
          skippable: true,
          captionTitle: 'СИСТЕМА ЭТЕРИС',
          captionSub: 'СЕКТОР ОТКРЫТ',
        });
        scanRoot('cutsceneBar', document.getElementById('cutsceneBarOverlay'));
        a.transitions.skip();
      }
      scanRoot('startOverlay', document.getElementById('startOverlay'));
      return { lang: document.documentElement.lang, violations };
    })()`);

    check('Localization 3.3: 100% Cyrillic UI across flight HUD & transition captions (0 forbidden Latin tokens)',
      locCheck.lang === 'ru' && locCheck.violations.length === 0,
      locCheck);

    // Final Runtime & Console Error Check
    check('Runtime 3.4: Zero console errors, uncaught exceptions & HTTP 4xx/5xx',
      consoleErrs.length === 0,
      consoleErrs);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n=== SUMMARY (${pageUrl}) ===`);
    console.log(`Passed: ${results.length - failed.length}/${results.length} | Failed: ${failed.length}`);
    if (opts.screenshots) console.log(`Screenshots dir: ${opts.outDir}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    browser.cleanup();
    if (srv) {
      try { srv.close(); } catch { /* ignore */ }
    }
  }
}

main().catch((err) => {
  console.error('verify_combat_cutscenes fatal error:', err);
  process.exitCode = 1;
});
