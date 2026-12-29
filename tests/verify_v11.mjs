#!/usr/bin/env node
// ============================================================================
// AETHERION v11 — Comprehensive 10-Gate Headless WebGL 2 Verification Suite
// Supports both local static server and live GitHub Pages:
//   node tests/verify_v11.mjs --url=local
//   node tests/verify_v11.mjs --url=http://127.0.0.1:4173/aetherion.html
//   node tests/verify_v11.mjs --url=https://unrd.github.io/Aetherion/aetherion.html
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

const DEFAULT_OUT_DIR = 'C:\\Users\\SG\\.gemini\\antigravity\\scratch\\teamwork_tmp\\verify_v11_out';
const LIVE_URL = 'https://unrd.github.io/Aetherion/aetherion.html';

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
    browser: 'auto',
  };
  for (const arg of argv) {
    if (arg.startsWith('--url=')) opts.url = arg.slice(6).trim();
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice(10).trim();
    else if (arg.startsWith('--timeout=')) opts.preloadTimeoutMs = Number(arg.slice(10)) || 180000;
    else if (arg === '--no-screenshots') opts.screenshots = false;
    else if (arg.startsWith('--browser=')) opts.browser = arg.slice(10).trim().toLowerCase();
    else if (arg === '--live') opts.url = LIVE_URL;
  }
  return opts;
}

function findBrowserExecutable(pref = 'auto') {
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

  // Check preload blocking BEFORE allAssetsReady finishes (or test guard if already done)
  const preloadCheck = await evalJs(`(() => {
    const a = window.AETHERION;
    const wasReady = Boolean(a.renderer.allAssetsReady);
    const introBg = getComputedStyle(document.getElementById('introOverlay')).backgroundColor;
    let blockedNatural = null;
    if (!wasReady) {
      a.skipIntro();
      blockedNatural = a.screen === 'intro' && !a.introExiting;
    }
    // Also verify the skipIntro() guard deterministically when allAssetsReady is false
    const prevReady = a.renderer.allAssetsReady;
    const prevScreen = a.screen;
    const prevExiting = a.introExiting;
    a.renderer.allAssetsReady = false;
    a.screen = 'intro';
    a.introExiting = false;
    a.skipIntro();
    const blockedGuard = a.screen === 'intro' && !a.introExiting;
    a.renderer.allAssetsReady = prevReady;
    a.screen = prevScreen;
    a.introExiting = prevExiting;
    return { wasReady, blockedNatural, blockedGuard, introBg };
  })()`);

  // Await full preload with generous timeout (up to 180s for live CDN)
  const readyResult = await evalJs(`Promise.race([
    window.AETHERION.renderer.allAssetsReadyPromise.then(() => ({ ok: true })),
    new Promise((_, rej) => setTimeout(() => rej(new Error('allAssetsReadyPromise timeout after ${preloadTimeoutMs}ms')), ${preloadTimeoutMs}))
  ])`);

  return { preloadCheck, readyResult };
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
    const { preloadCheck } = await waitForMountAndAssets(evalJs, opts.preloadTimeoutMs);

    // -----------------------------------------------------------------------
    // GATE 1: Preload Blocking & Zero Pop-In (All 11 GLBs + 7 Abandoned Parts)
    // -----------------------------------------------------------------------
    const gate1 = await evalJs(`(() => {
      const a = window.AETHERION;
      const g = a.renderer.glb || {};
      const requiredKeys = [
        'fighterValkyrie', 'gangutHub', 'cockpitWasp', 'radiationTunnel',
        'hangar', 'stationNimbus', 'stationIsf', 'stationKryon',
        'stationOuter', 'venatorDestroyer', 'theiaBlackHole',
      ];
      const missingKeys = requiredKeys.filter((k) => !g[k] || !g[k].triCount);
      const abParts = g.abandonedStationParts;
      const abOk = Array.isArray(abParts) && abParts.length === 7
        && abParts.every((p) => p && (p.triCount > 0 || (p.opaque?.length || 0) + (p.blend?.length || 0) > 0));
      const canExitAfterReady = (() => {
        if (a.screen === 'intro') a.skipIntro();
        return a.introExiting || a.screen !== 'intro';
      })();
      // Freeze rAF loop for deterministic verification staging
      a._origLoop = a._loop;
      a._loop = () => {};
      a.startFreeFlight();
      a.setQuality('0');
      return {
        allAssetsReady: Boolean(a.renderer.allAssetsReady),
        missingKeys,
        abandonedPartsLen: Array.isArray(abParts) ? abParts.length : 0,
        abOk,
        canExitAfterReady,
        glErr: a.renderer.gl.getError(),
      };
    })()`);

    check('Gate 1: Preload Blocking & All 11 GLBs + 7 Abandoned Parts Ready',
      preloadCheck.blockedGuard
        && (preloadCheck.blockedNatural === null || preloadCheck.blockedNatural === true)
        && gate1.allAssetsReady
        && gate1.missingKeys.length === 0
        && gate1.abOk
        && gate1.canExitAfterReady
        && gate1.glErr === 0,
      { preloadCheck, gate1 });

    // -----------------------------------------------------------------------
    // GATE 2: 15x Stations, 10x Venator + Collision, 10x Distances + Cruise Speed
    // -----------------------------------------------------------------------
    const gate2 = await evalJs(`(async () => {
      const a = window.AETHERION;
      const { SYSTEMS, getVenatorBasis } = await import(new URL('./src/data.js', document.baseURI).href);
      const spanOf = (mdl) => {
        if (!mdl) return [0, 0, 0];
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const pr of [...(mdl.opaque || []), ...(mdl.blend || [])]) {
          if (!pr.bboxMin || !pr.bboxMax) continue;
          for (let i = 0; i < 3; i++) {
            if (pr.bboxMin[i] < min[i]) min[i] = pr.bboxMin[i];
            if (pr.bboxMax[i] > max[i]) max[i] = pr.bboxMax[i];
          }
        }
        return min[0] === Infinity ? [0, 0, 0] : [
          Math.round(max[0] - min[0]),
          Math.round(max[1] - min[1]),
          Math.round(max[2] - min[2]),
        ];
      };
      const g = a.renderer.glb;
      const spans = {
        gangutHub: spanOf(g.gangutHub),
        stationIsf: spanOf(g.stationIsf),
        stationKryon: spanOf(g.stationKryon),
        stationOuter: spanOf(g.stationOuter),
        venatorDestroyer: spanOf(g.venatorDestroyer),
      };
      const minOrbitR = Math.min(
        ...SYSTEMS.aetheris.planets.map((p) => p.orbitR),
        ...SYSTEMS.ceto.planets.map((p) => p.orbitR),
        ...SYSTEMS.kryon.planets.map((p) => p.orbitR),
      );

      // Cruise speed >= 100,000 m/s
      a._loadSystem('aetheris', true);
      a.mode = 'space';
      a.entryState = 'none';
      a.warping = false;
      a.shipAlive = true;
      a.ship.pos = [900000, 120000, 900000];
      a.ship.vel = [0, 0, 400];
      a._orientShipToward([0, 0, 1], [0, 1, 0]);
      a.cruiseTarget = null;
      a.ship.cruiseOn = true;
      let peakCruiseSpd = 0;
      for (let i = 0; i < 90; i++) {
        a.time += 0.05;
        a._stepFlight(0.05);
        const spd = Math.hypot(a.ship.vel[0], a.ship.vel[1], a.ship.vel[2]);
        if (spd > peakCruiseSpd) peakCruiseSpd = spd;
      }
      a.ship.cruiseOn = false;
      a.ship.cruise = 0;

      // Venator 10x collision test in Theia
      a._loadSystem('theia', true);
      const vp = a.sys.venator.pos;
      const vb = typeof getVenatorBasis === 'function' ? getVenatorBasis(a.sys) : [[1,0,0],[0,1,0],[0,0,1]];
      // Place ship just above the Venator main deck (GLB X-centroid +565m, deck y ~243m) heading straight down into the hull
      const startOffset = [
        vb[0][0] * 565 + vb[1][0] * 360,
        vb[0][1] * 565 + vb[1][1] * 360,
        vb[0][2] * 565 + vb[1][2] * 360,
      ];
      a.ship.pos = [vp[0] + startOffset[0], vp[1] + startOffset[1], vp[2] + startOffset[2]];
      const inwardDir = [-vb[1][0], -vb[1][1], -vb[1][2]];
      a._orientShipToward(inwardDir, vb[2]);
      a.ship.throttle = 1.0;
      a.ship.vel = [inwardDir[0] * 900, inwardDir[1] * 900, inwardDir[2] * 900];
      a.ship.bumpCd = 0;
      const shieldBefore = a.ship.shield;
      const armorBefore = a.ship.armor;
      let collided = false;
      for (let i = 0; i < 30; i++) {
        a.time += 0.03;
        a._stepFlight(0.03);
        if (a.ship.bumpCd > 0 || a.ship.shield < shieldBefore || a.ship.armor < armorBefore) {
          collided = true;
          break;
        }
      }
      const relAfter = [a.ship.pos[0] - vp[0], a.ship.pos[1] - vp[1], a.ship.pos[2] - vp[2]];
      const lyAfter = relAfter[0] * vb[1][0] + relAfter[1] * vb[1][1] + relAfter[2] * vb[1][2];
      const vyAfter = a.ship.vel[0] * vb[1][0] + a.ship.vel[1] * vb[1][1] + a.ship.vel[2] * vb[1][2];
      // Frame outside Venator for screenshot
      a.ship.shield = a.getActiveShipStats().maxShield;
      a.ship.armor = a.getActiveShipStats().maxArmor;
      a.ship.pos = [vp[0] + vb[0][0] * 8500 + vb[1][0] * 2600 + vb[2][0] * 8500, vp[1] + vb[0][1] * 8500 + vb[1][1] * 2600 + vb[2][1] * 8500, vp[2] + vb[0][2] * 8500 + vb[1][2] * 2600 + vb[2][2] * 8500];
      a._orientShipToward([vp[0] - a.ship.pos[0], vp[1] - a.ship.pos[1], vp[2] - a.ship.pos[2]], [0, 1, 0]);
      a.ship.vel = [0, 0, 0];
      a._updateCamera(0.016);
      a._renderCurrent();
      return {
        spans,
        minOrbitR,
        peakCruiseSpd: Math.round(peakCruiseSpd),
        collided,
        lyAfter: Math.round(lyAfter),
        vyAfter: Math.round(vyAfter),
        pushedOut: lyAfter >= 240 && vyAfter > 0,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('02_venator_10x_collision.png');

    check('Gate 2: 15x Stations, 10x Venator + Collision, 10x Distances (>=750km) & Cruise (>=100km/s)',
      Math.max(...gate2.spans.gangutHub) >= 7500
        && Math.max(...gate2.spans.stationIsf) >= 7500
        && Math.max(...gate2.spans.stationKryon) >= 9000
        && Math.max(...gate2.spans.stationOuter) >= 7000
        && Math.max(...gate2.spans.venatorDestroyer) >= 9500
        && gate2.minOrbitR >= 750000
        && gate2.peakCruiseSpd >= 100000
        && gate2.collided && gate2.pushedOut
        && gate2.glErr === 0,
      gate2);

    // -----------------------------------------------------------------------
    // GATE 3: Cruise Mouse Left/Right Inversion Fix
    // -----------------------------------------------------------------------
    const gate3 = await evalJs(`(() => {
      const a = window.AETHERION;
      a._loadSystem('aetheris', true);
      a.screen = 'flight';
      a.mode = 'space';
      a.entryState = 'none';
      a.warping = false;
      a.shipAlive = true;
      a.ship.cruiseOn = true;
      a.ship.cruise = 1.0;
      a.pointerLocked = false;
      a.cruiseCam.lastPtr = null;
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 360, bubbles: true }));
      const azimBefore = a.cruiseCam.targetAzim;
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 540, clientY: 360, bubbles: true }));
      const azimAfter = a.cruiseCam.targetAzim;
      a.ship.cruiseOn = false;
      a.ship.cruise = 0;
      a.cruiseCam.lastPtr = null;
      return {
        azimBefore: Number(azimBefore.toFixed(4)),
        azimAfter: Number(azimAfter.toFixed(4)),
        delta: Number((azimAfter - azimBefore).toFixed(4)),
      };
    })()`);

    check('Gate 3: Cruise Mouse Inversion Fix (dx > 0 decreases cruiseCam.targetAzim)',
      gate3.delta < -0.4,
      gate3);

    // -----------------------------------------------------------------------
    // GATE 4: Station Contour Lights, Blinking Strobes, No-Name Traffic & 5-8 Venator Ships
    // -----------------------------------------------------------------------
    const gate4 = await evalJs(`(() => {
      const a = window.AETHERION;
      a._loadSystem('aetheris', true);
      a.cycleCamera(0);
      for (let i = 0; i < 16; i++) {
        a.time += 0.08;
        a._stepAmbientTraffic(0.08);
        a._stepNpcs(0.08);
      }
      const st = a.sys.station.pos;
      a.ship.pos = [st[0] + 10500, st[1] + 2400, st[2] + 10500];
      a._orientShipToward([st[0] - a.ship.pos[0], st[1] - a.ship.pos[1], st[2] - a.ship.pos[2]], [0, 1, 0]);
      a.ship.vel = [0, 0, 0];
      a.camLocalOff = [0, 4.0, -15.5];
      a._updateCamera(0.016);
      a._renderCurrent();
      a.ui.updateFlightHud();

      const markersText = document.getElementById('markersLayer')?.innerText || '';
      const hasNamedNpc = /КАРАНТИН|ЗОНД-КАТЕР|АВРОРА|НОРД-9|ЗЕФИР/.test(markersText);
      const validKinds = a.ambientTraffic.every((tr) => ['scout', 'corvette', 'freighter'].includes(tr.kind));
      const aetherisTrafficCount = a.ambientTraffic.length;
      const stationDistCheck = a.ambientTraffic.filter((tr) => {
        const d = Math.hypot(tr.pos[0] - st[0], tr.pos[1] - st[1], tr.pos[2] - st[2]);
        return d > 3500;
      }).length;
      // Check beacons directly via _emitStationBeacons if available
      const testBeacons = [];
      if (typeof a.renderer._emitStationBeacons === 'function') {
        a.renderer._emitStationBeacons(testBeacons, [0, 0, -12000], [[1,0,0],[0,1,0],[0,0,1]], 'gangut', 12000);
      }
      const hasBlinkingBeacons = testBeacons.some((b) => b.pulse < 0);

      return {
        aetherisTrafficCount,
        stationDistCheck,
        validKinds,
        hasNamedNpc,
        beaconSampleCount: testBeacons.length,
        hasBlinkingBeacons,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('04_gangut_15x_lights_traffic.png');

    const gate4Venator = await evalJs(`(() => {
      const a = window.AETHERION;
      a._loadSystem('theia', true);
      a.projectiles = [];
      for (let i = 0; i < 16; i++) {
        a.time += 0.08;
        a._stepAmbientTraffic(0.08);
      }
      const vp = a.sys.venator.pos;
      const nearVen = a.ambientTraffic.filter((tr) => {
        const d = Math.hypot(tr.pos[0] - vp[0], tr.pos[1] - vp[1], tr.pos[2] - vp[2]);
        return d >= 5000 && d <= 14000;
      });
      const noCombatAi = nearVen.every((tr) => !tr.aiState && !tr.weaponCd && !tr.hostile && ['scout', 'corvette', 'freighter'].includes(tr.kind));
      a.ship.pos = [vp[0] + 6800, vp[1] + 2200, vp[2] + 9200];
      a._orientShipToward([vp[0] - a.ship.pos[0], vp[1] - a.ship.pos[1], vp[2] - a.ship.pos[2]], [0, 1, 0]);
      a._updateCamera(0.016);
      a._renderCurrent();
      a.ui.updateFlightHud();
      const markersText = document.getElementById('markersLayer')?.innerText || '';
      const hasNamedNpc = /КАРАНТИН|ЗОНД-КАТЕР|АВРОРА|НОРД-9|ЗЕФИР/.test(markersText);
      return {
        venTotalTraffic: a.ambientTraffic.length,
        nearVenCount: nearVen.length,
        noCombatAi,
        hasNamedNpc,
        projectilesFired: a.projectiles.length,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('04b_venator_escort_traffic.png');

    check('Gate 4: Station Contour Lights, No-Name Traffic & 5-8 Venator Escorts',
      gate4.aetherisTrafficCount >= 14
        && gate4.validKinds
        && !gate4.hasNamedNpc
        && gate4.beaconSampleCount >= 12
        && gate4.hasBlinkingBeacons
        && gate4Venator.nearVenCount >= 5 && gate4Venator.nearVenCount <= 8
        && gate4Venator.noCombatAi
        && !gate4Venator.hasNamedNpc
        && gate4Venator.projectilesFired === 0
        && gate4.glErr === 0 && gate4Venator.glErr === 0,
      { gate4, gate4Venator });

    // -----------------------------------------------------------------------
    // GATE 5: Asteroid Belts, Rare Cargo Transports & 3-Fighter Convoys
    // -----------------------------------------------------------------------
    const gate5 = await evalJs(`(async () => {
      const a = window.AETHERION;
      const { CRUISE_EVENT_TYPES } = await import(new URL('./src/data.js', document.baseURI).href);
      a._loadSystem('aetheris', true);
      const waveBefore = a.encounters?.wavesCleared ?? 0;
      const asteroidCount = a.asteroids?.length || 0;
      const beltCount = a.sys.belts?.length || 0;

      // Inspect world convoys & rare transports in space (either initial or world-spawned)
      const convoyFighters = (a.drones || []).filter((d) => d.alive && d.isConvoy && !d.convoyId?.startsWith('rare_tr_'));
      const rareTransports = (a.worldTransports || []).filter((t) => t.alive);
      const worldConvoysList = Array.isArray(a.worldConvoys) ? a.worldConvoys : [];
      const has3FighterConvoy = worldConvoysList.some((c) => c.kind === 'fighter_convoy' && (c.members?.length || 0) === 3)
        || convoyFighters.length >= 3;

      // Verify worldTransports HUD markers render when in sensor range (<= 18km)
      let transportMarkerVisible = false;
      if (rareTransports.length > 0) {
        const tr = rareTransports[0];
        a.ship.pos = [tr.pos[0] + 1800, tr.pos[1] + 220, tr.pos[2] + 1800];
        a._orientShipToward([tr.pos[0] - a.ship.pos[0], tr.pos[1] - a.ship.pos[1], tr.pos[2] - a.ship.pos[2]], [0, 1, 0]);
        a._updateCamera(0.016);
        a._renderCurrent();
        a.ui.updateFlightHud();
        const mk = document.getElementById('markersLayer')?.innerText || '';
        transportMarkerVisible = /ТРАНСПОРТ|ГЕРМЕС|ОХРАНА/.test(mk);
      }

      // Also verify convoy fighters are NOT counted as wave enemies
      const convoyNotWave = convoyFighters.every((d) => !d.isWaveEnemy);
      if (asteroidCount > 0) {
        const ast = a.asteroids[0];
        a.ship.pos = [ast.pos[0] + 450, ast.pos[1] + 140, ast.pos[2] + 450];
        a._orientShipToward([ast.pos[0] - a.ship.pos[0], ast.pos[1] - a.ship.pos[1], ast.pos[2] - a.ship.pos[2]], [0, 1, 0]);
        a._updateCamera(0.016);
        a._renderCurrent();
      }
      return {
        hasCruiseEventTypes: CRUISE_EVENT_TYPES.some((e) => e.id === 'convoy_ambush') && CRUISE_EVENT_TYPES.some((e) => e.id === 'rare_transport'),
        beltCount,
        asteroidCount,
        convoyFighters: convoyFighters.length,
        worldConvoysCount: worldConvoysList.length,
        has3FighterConvoy,
        rareTransportsCount: rareTransports.length,
        transportMarkerVisible,
        convoyNotWave,
        waveAfter: a.encounters?.wavesCleared ?? 0,
        waveBefore,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('05_world_convoy_asteroids.png');

    check('Gate 5: Asteroid Belts, Rare Cargo Transports & 3-Fighter Convoys',
      gate5.hasCruiseEventTypes
        && gate5.beltCount >= 1
        && gate5.asteroidCount >= 40
        && gate5.has3FighterConvoy
        && gate5.rareTransportsCount >= 1
        && gate5.transportMarkerVisible
        && gate5.convoyNotWave
        && gate5.waveAfter === gate5.waveBefore
        && gate5.glErr === 0,
      gate5);

    // -----------------------------------------------------------------------
    // GATE 6: Erebus System on 3D Map, Hyperjump & 7 Fractured Parts + Debris
    // -----------------------------------------------------------------------
    const gate6 = await evalJs(`(async () => {
      const a = window.AETHERION;
      const { SYSTEMS } = await import(new URL('./src/data.js', document.baseURI).href);
      const erebusDef = SYSTEMS.erebus;
      a._loadSystem('aetheris', true);
      a.map3d.open();
      a.map3d.trans = 1;
      a.map3d.phase = 'open';
      a.map3d.focus = [...a.map3d.targetFocus];
      a.map3d.dist = a.map3d.targetDist;
      a.time += 0.05;
      a.map3d.step(0.05);

      const erebusTab = document.querySelector('#map3dSysTabs [data-preview-sys="erebus"]');
      if (erebusTab) erebusTab.click();
      a.map3d.focus = [...a.map3d.targetFocus];
      a.map3d.dist = a.map3d.targetDist;
      a.time += 0.05;
      a.map3d.step(0.05);

      const abNode = document.querySelector('#map3dMarkers [data-node-id="erebus_abandoned"]')
        || document.querySelector('#map3dMarkers [data-node-id*="abandoned"]');
      const abNodeFound = Boolean(abNode);
      if (abNode) abNode.click();
      a.map3d.focus = [...a.map3d.targetFocus];
      a.time += 0.1;
      a.map3d.step(0.05);
      return {
        hasErebus: Boolean(erebusDef),
        erebusPlanets: erebusDef?.planets?.length ?? -1,
        hasErebusTab: Boolean(erebusTab),
        abNodeFound,
        selectedId: a.map3d.selected?.id || null,
        partsSpecLen: erebusDef?.abandonedStation?.parts?.length || 0,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('06a_map3d_erebus.png');

    const gate6Arrive = await evalJs(`(() => {
      const a = window.AETHERION;
      a.map3d.closeImmediate();
      a._loadSystem('erebus', true);
      const ab = a.sys.abandonedStation;
      const parts = ab?.parts || [];
      const uniqueOffsets = new Set(parts.map((p) => (p.offset || [0, 0, 0]).map((n) => Math.round(n)).join(',')));
      const uniqueAngles = new Set(parts.map((p) => (p.rot || [0, 0, 0]).map((n) => Number((n || 0).toFixed(2))).join(',')));

      if (ab && parts.length) {
        const p0 = [ab.pos[0] + parts[0].offset[0], ab.pos[1] + parts[0].offset[1], ab.pos[2] + parts[0].offset[2]];
        a.ship.pos = [p0[0] + 2800, p0[1] + 600, p0[2] + 2800];
        a._orientShipToward([p0[0] - a.ship.pos[0], p0[1] - a.ship.pos[1], p0[2] - a.ship.pos[2]], [0, 1, 0]);
        a.ship.vel = [0, 0, 0];
        a._updateCamera(0.016);
        for (let i = 0; i < 6; i++) {
          a.time += 0.10;
          a._stepFlight(0.10);
        }
        a.ship.pos = [ab.pos[0] + 8500, ab.pos[1] + 2400, ab.pos[2] + 9200];
        a._orientShipToward([ab.pos[0] - a.ship.pos[0], ab.pos[1] - a.ship.pos[1], ab.pos[2] - a.ship.pos[2]], [0, 1, 0]);
        a.ship.vel = [0, 0, 0];
      }
      a._updateCamera(0.016);
      a._renderCurrent();

      const debrisChunks = a.abandonedDebris?.length || 0;
      const debrisParticles = a.particles?.length || 0;
      return {
        sysId: a.sys.id,
        hasAbandonedObj: Boolean(ab),
        glbPartsLen: a.renderer.glb.abandonedStationParts?.length || 0,
        partsLen: parts.length,
        uniqueOffsets: uniqueOffsets.size,
        uniqueAngles: uniqueAngles.size,
        debrisChunks,
        debrisParticles,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('06b_erebus_abandoned_station_7parts.png');

    check('Gate 6: Erebus System on 3D Map + 7 Fractured Abandoned Station Parts & Debris',
      gate6.hasErebus
        && gate6.erebusPlanets === 0
        && gate6.hasErebusTab
        && gate6.abNodeFound
        && gate6Arrive.sysId === 'erebus'
        && gate6Arrive.hasAbandonedObj
        && gate6Arrive.glbPartsLen === 7
        && gate6Arrive.partsLen === 7
        && gate6Arrive.uniqueOffsets === 7
        && gate6Arrive.uniqueAngles >= 6
        && gate6Arrive.debrisChunks > 0 && gate6Arrive.debrisParticles > 0
        && gate6.glErr === 0 && gate6Arrive.glErr === 0,
      { gate6, gate6Arrive });

    // -----------------------------------------------------------------------
    // GATE 7: Pitch-Black Black Hole Core + Lensing Contour & No Double-Ring Conflict
    // -----------------------------------------------------------------------
    const gate7 = await evalJs(`(async () => {
      const a = window.AETHERION;
      const { SPACE_FS } = await import(new URL('./src/shaders.js', document.baseURI).href);
      a._loadSystem('theia', true);
      a.cycleCamera(1); // Cockpit mode or unobstructed view aimed straight at Black Hole center
      a.ship.pos = [0, 3600, 125000];
      a._orientShipToward([0, -3600, -125000], [0, 1, 0]);
      a.ship.vel = [0, 0, 0];
      // Temporarily hide cockpit mesh for clean unobstructed pixel sampling of Black Hole core, or restore after read
      const savedCockpit = a.renderer.glb.cockpitWasp;
      a.renderer.glb.cockpitWasp = null;
      a._updateCamera(0.016);
      a._renderCurrent();

      const gl = a.renderer.gl;
      const W = a.renderer.displayW;
      const H = a.renderer.displayH;
      // Read 10x10 center patch at Black Hole core
      const cPatch = new Uint8Array(4 * 10 * 10);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(Math.floor(W / 2 - 5), Math.floor(H / 2 - 5), 10, 10, gl.RGBA, gl.UNSIGNED_BYTE, cPatch);
      let maxCenter = 0;
      let sumCenter = 0;
      for (let i = 0; i < cPatch.length; i += 4) {
        const m = Math.max(cPatch[i], cPatch[i + 1], cPatch[i + 2]);
        if (m > maxCenter) maxCenter = m;
        sumCenter += cPatch[i] + cPatch[i + 1] + cPatch[i + 2];
      }
      const avgCenter = Number((sumCenter / (100 * 3)).toFixed(2));

      // Read a horizontal strip from center outward to verify accretion disk / photon ring actually rendered!
      const strip = new Uint8Array(4 * 320);
      gl.readPixels(Math.floor(W / 2), Math.floor(H / 2), 320, 1, gl.RGBA, gl.UNSIGNED_BYTE, strip);
      let maxDiskLum = 0;
      for (let i = 0; i < strip.length; i += 4) {
        const lum = Math.max(strip[i], strip[i + 1], strip[i + 2]);
        if (lum > maxDiskLum) maxDiskLum = lum;
      }

      a.renderer.glb.cockpitWasp = savedCockpit;
      a.cycleCamera(0);

      const hasConflictGlow = /einsteinRing|diskHalo|outerMist/.test(SPACE_FS);
      const hasLensing = /uBlackHoleSphere/.test(SPACE_FS);
      return {
        avgCenter,
        maxCenter,
        maxDiskLum,
        hasConflictGlow,
        hasLensing,
        glErr: gl.getError(),
      };
    })()`);
    await shot('07_theia_blackhole_pitchblack.png');

    check('Gate 7: Pitch-Black Black Hole Core + Contour Lensing & No Double-Ring Conflict',
      gate7.avgCenter <= 6 && gate7.maxCenter <= 14
        && gate7.maxDiskLum >= 30
        && !gate7.hasConflictGlow
        && gate7.hasLensing
        && gate7.glErr === 0,
      gate7);

    // -----------------------------------------------------------------------
    // GATE 8: Shrunk Bolts, Zero PT.FIRE Flashes, muzzleGlow===0 & Valkyrie Wingtip Pikes
    // -----------------------------------------------------------------------
    const gate8 = await evalJs(`(async () => {
      const a = window.AETHERION;
      const { PLAYER_SHIPS } = await import(new URL('./src/state.js', document.baseURI).href);
      const { buildLaserBolt3D } = await import(new URL('./src/meshes.js', document.baseURI).href);
      const prevShip = a.freeProgress.selectedShip;
      a.freeProgress.selectedShip = 'valkyrie';
      a._loadSystem('aetheris', true);
      a.cycleCamera(0);
      a.ship.pos = [100000, 50000, 100000];
      a._orientShipToward([0, 0, 1], [0, 1, 0]);
      a.ship.vel = [0, 0, 0];
      a.projectiles = [];
      a.particles = [];
      a.muzzleGlow = 0;
      a.ship.fireCd = 0;

      a._firePrimary();
      const muzzleGlowAfter = a.muzzleGlow;
      const fireParticlesAfterShoot = a.particles.filter((p) => p.type === 1).length;
      const bolts = a.projectiles.slice(-2);
      const basis = a.ship.basis;
      const toLocal = (p) => {
        const rel = [p[0] - a.ship.pos[0], p[1] - a.ship.pos[1], p[2] - a.ship.pos[2]];
        return [
          Number((rel[0] * basis[0][0] + rel[1] * basis[0][1] + rel[2] * basis[0][2]).toFixed(3)),
          Number((rel[0] * basis[1][0] + rel[1] * basis[1][1] + rel[2] * basis[1][2]).toFixed(3)),
          Number((rel[0] * basis[2][0] + rel[1] * basis[2][1] + rel[2] * basis[2][2]).toFixed(3)),
        ];
      };
      const localOrigins = bolts.map((b) => toLocal(b.pos));
      const xs = localOrigins.map((o) => o[0]).sort((x, y) => x - y);
      const wingtipMatch = localOrigins.length === 2
        && Math.abs(xs[0] + 3.79) < 0.25
        && Math.abs(xs[1] - 3.79) < 0.25
        && localOrigins.every((o) => Math.abs(o[1] + 0.01) < 0.25 && Math.abs(o[2] - 0.32) < 0.65);

      // Test blaster impact creates zero PT.FIRE particles
      a.particles = [];
      if (typeof a._spawnBlasterImpact === 'function') {
        a._spawnBlasterImpact([100000, 50000, 100200], [0, 0, -1], 'metal');
      }
      const fireParticlesAfterImpact = a.particles.filter((p) => p.type === 1).length;

      // Measure shrunk laser bolt mesh cross-section radius (7 floats/vert)
      const boltGeo = buildLaserBolt3D();
      let maxBoltR = 0;
      for (let i = 0; i < boltGeo.length; i += 7) {
        const r = Math.hypot(boltGeo[i], boltGeo[i + 1]);
        if (r > maxBoltR) maxBoltR = r;
      }

      // Render Valkyrie firing bolts for screenshot
      a.ship.fireCd = 0;
      a._firePrimary();
      a._stepFlight(0.016);
      a._updateCamera(0.016);
      a._renderCurrent();

      const specMuzzles = PLAYER_SHIPS.valkyrie.muzzles;
      a.freeProgress.selectedShip = prevShip;
      return {
        specMuzzles,
        localOrigins,
        wingtipMatch,
        muzzleGlowAfter,
        fireParticlesAfterShoot,
        fireParticlesAfterImpact,
        maxBoltR: Number(maxBoltR.toFixed(3)),
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('08_valkyrie_wingtip_bolts.png');

    check('Gate 8: Shrunk Bolts, Zero PT.FIRE Flashes, muzzleGlow===0 & Valkyrie Wingtip Pikes',
      gate8.wingtipMatch
        && gate8.muzzleGlowAfter === 0
        && gate8.fireParticlesAfterShoot === 0
        && gate8.fireParticlesAfterImpact === 0
        && gate8.maxBoltR <= 1.35
        && gate8.glErr === 0,
      gate8);

    // -----------------------------------------------------------------------
    // GATE 9: Dredge 24-Slot Inventory + UI Grid + rollCollisionCargoLoss
    // -----------------------------------------------------------------------
    const gate9 = await evalJs(`(async () => {
      const a = window.AETHERION;
      const trading = await import(new URL('./src/trading.js', document.baseURI).href);
      a._loadSystem('aetheris', true);
      a.freeProgress.credits = 6000;
      a.freeProgress.cargo = {};
      a.freeProgress.cargoSlots = new Array(trading.MAX_CARGO_UNITS).fill(null);

      trading.buyTradeGood(a.freeProgress, 'aerogel', a.time, 'aetheris', 2);
      trading.buyTradeGood(a.freeProgress, 'cinnabar', a.time, 'aetheris', 1);
      const slotsLen = a.freeProgress.cargoSlots?.length || 0;
      const occupiedBefore = (a.freeProgress.cargoSlots || []).filter(Boolean).length;

      // Open Hangar Trade tab and inspect Dredge 6x4 slot grid DOM
      a.hangar.open(true, a.sys.station);
      a.hangar.tab = 'trade';
      a.hangar.renderUi();
      const gridEl = document.querySelector('#hangarTabBody .cargo-grid');
      const slotCells = document.querySelectorAll('#hangarTabBody .cargo-cell');
      const filledCells = document.querySelectorAll('#hangarTabBody .cargo-cell.occupied');

      // Test rollCollisionCargoLoss removes 1 random occupied item
      const lossRes = trading.rollCollisionCargoLoss(a.freeProgress, 1.0, () => 0.1);
      const occupiedAfter = (a.freeProgress.cargoSlots || []).filter(Boolean).length;
      const cargoSumAfter = trading.getCargoCount(a.freeProgress);
      a.hangar.renderUi();

      return {
        maxCargo: trading.MAX_CARGO_UNITS,
        slotsLen,
        occupiedBefore,
        hasGridUi: Boolean(gridEl || slotCells.length === 24),
        slotCellsCount: slotCells.length,
        filledCellsCount: filledCells.length,
        lossOk: Boolean(lossRes && lossRes.lost),
        occupiedAfter,
        cargoSumAfter,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('09_dredge_cargo_grid.png');

    check('Gate 9: Dredge 24-Slot Inventory + UI Grid + Collision Cargo Loss',
      gate9.maxCargo === 24
        && gate9.slotsLen === 24
        && gate9.occupiedBefore === 3
        && gate9.hasGridUi
        && gate9.slotCellsCount === 24
        && gate9.filledCellsCount === 3
        && gate9.lossOk
        && gate9.occupiedAfter === 2
        && gate9.cargoSumAfter === 2
        && gate9.glErr === 0,
      gate9);

    // -----------------------------------------------------------------------
    // GATE 10: GOF2 Persistent Economy + Black Market & Bar Tabs (Hangar & Port)
    // -----------------------------------------------------------------------
    const gate10PreReload = await evalJs(`(async () => {
      const a = window.AETHERION;
      const trading = await import(new URL('./src/trading.js', document.baseURI).href);
      localStorage.removeItem('aetherion_economy_v1');

      const pAeth = trading.getDynamicPortPrices(a.time, 'aetheris');
      const pCeto = trading.getDynamicPortPrices(a.time, 'ceto');
      const pKryon = trading.getDynamicPortPrices(a.time, 'kryon');
      const pEreb = trading.getDynamicPortPrices(a.time, 'erebus');

      const systemsDiffer = ['aerogel', 'cinnabar', 'cryoresin'].some((id) =>
        pAeth[id].buyPrice !== pKryon[id].buyPrice || pAeth[id].buyPrice !== pCeto[id].buyPrice || pKryon[id].buyPrice !== pEreb[id].buyPrice
      );

      a.freeProgress.credits = 10000;
      a.freeProgress.cargo = {};
      a.freeProgress.cargoSlots = new Array(24).fill(null);
      const priceBeforeBuy = trading.getDynamicPortPrices(a.time, 'aetheris').aerogel.buyPrice;
      const buyRes = trading.buyTradeGood(a.freeProgress, 'aerogel', a.time, 'aetheris', 4);
      const priceAfterBuy = trading.getDynamicPortPrices(a.time, 'aetheris').aerogel.buyPrice;
      const ecoRaw = localStorage.getItem('aetherion_economy_v1');

      return {
        systemsDiffer,
        priceBeforeBuy,
        buyOk: Boolean(buyRes.ok),
        priceAfterBuy,
        priceIncreasedOnBuy: priceAfterBuy > priceBeforeBuy,
        hasPersistedEco: Boolean(ecoRaw && ecoRaw.length > 20),
      };
    })()`);

    // Reload page and verify economy pricing persists across sessions
    await send('Page.navigate', { url: pageUrl });
    await waitForMountAndAssets(evalJs, opts.preloadTimeoutMs);

    const gate10PostReload = await evalJs(`(async () => {
      const a = window.AETHERION;
      a._origLoop = a._loop;
      a._loop = () => {};
      a.startFreeFlight();
      a.setQuality('0');
      const trading = await import(new URL('./src/trading.js', document.baseURI).href);

      const priceAfterReload = trading.getDynamicPortPrices(a.time, 'aetheris').aerogel.buyPrice;
      const sellRes = trading.sellTradeGood(a.freeProgress, 'aerogel', a.time, 'aetheris', 4);
      const priceAfterSell = trading.getDynamicPortPrices(a.time, 'aetheris').aerogel.buyPrice;

      // Test Hangar Black Market & Bar tabs
      a.hangar.open(true, a.sys.station);
      const hangarTabBtns = [...document.querySelectorAll('#hangarOverlay [data-hangar-tab]')].map((el) => el.dataset.hangarTab);
      const bmBtn = document.querySelector('#hangarOverlay [data-hangar-tab="blackmarket"]');
      bmBtn?.click();
      const bmHtmlLen = (document.getElementById('hangarTabBody')?.innerText || '').trim().length;
      const bmBuyBtn = document.querySelector('#hangarTabBody [data-dock-buy]');
      const bmTabActive = a.hangar.tab === 'blackmarket';

      const barBtn = document.querySelector('#hangarOverlay [data-hangar-tab="bar"]');
      barBtn?.click();
      const barText = (document.getElementById('hangarTabBody')?.innerText || '').trim();
      const barTabActive = a.hangar.tab === 'bar';
      const barTipBtn = document.getElementById('hangarBarTipBtn');
      const prevCredits = a.freeProgress.credits;
      if (barTipBtn && !barTipBtn.disabled) barTipBtn.click();
      const barTipWorked = a.freeProgress.credits === prevCredits - 30 || Boolean(a.hangar.barTipText);

      return {
        priceAfterReload,
        sellOk: Boolean(sellRes.ok),
        priceAfterSell,
        priceDecreasedOnSell: priceAfterSell < priceAfterReload,
        hangarTabBtns,
        bmTabActive,
        bmHasContent: bmHtmlLen > 20 && Boolean(bmBuyBtn),
        barTabActive,
        barHasRumors: barText.length > 30,
        barTipWorked,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('10a_hangar_black_market_bar.png');

    // Test Air Port «Аэрос» Black Market & Bar tabs + Cyrillic localization
    const gate10Port = await evalJs(`(async () => {
      const a = window.AETHERION;
      a.hangar.closeImmediate?.();
      a._loadSystem('aetheris', true);
      const nimbus = a.sys.planets.find((p) => p.id === 'nimbus');
      const pData = await a._prewarmPlanet(nimbus);
      a._enterPlanetSurface(nimbus, pData);
      a.freeProgress.credits = 5000;
      a.openAirPort();

      const portTabs = [...document.querySelectorAll('#portTabs [data-port-tab]')].map((el) => el.dataset.portTab);
      const bmTab = document.querySelector('#portTabs [data-port-tab="blackmarket"]');
      bmTab?.click();
      const bmVisibleText = (document.getElementById('portBlackMarketList')?.innerText || '').trim();
      const bmGridCount = document.querySelectorAll('#portCargoGridBm .cargo-cell').length;

      const barTab = document.querySelector('#portTabs [data-port-tab="bar"]');
      barTab?.click();
      const barVisibleText = ((document.getElementById('portBarRumors')?.innerText || '') + ' ' + (document.getElementById('portBarIntel')?.innerText || '')).trim();

      const portForbiddenRe = /\\b(WARP|MENU|PIXEL\\s+PIPELINE|AVATAR)\\b|(?:^|[\\s\\d·])(M\\/S|KM)(?:$|[\\s·.,!])/i;
      const portEl = document.getElementById('portOverlay');
      const locViolations = [];
      for (const el of [portEl, ...portEl.querySelectorAll('*')]) {
        if (el.hidden || el.closest('[hidden]')) continue;
        for (const node of el.childNodes) {
          if (node.nodeType === 3) {
            const t = node.textContent.trim();
            if (t && portForbiddenRe.test(t)) locViolations.push(t);
          }
        }
      }
      return {
        portTabs,
        hasBmAndBarTabs: portTabs.includes('blackmarket') && portTabs.includes('bar'),
        bmRendered: bmVisibleText.length > 40 && bmGridCount === 24,
        barRendered: barVisibleText.length > 40,
        locViolations,
        glErr: a.renderer.gl.getError(),
      };
    })()`);
    await shot('10b_port_blackmarket_bar.png');

    check('Gate 10: GOF2 Persistent Economy + Black Market & Bar Tabs (Hangar & Port)',
      gate10PreReload.systemsDiffer
        && gate10PreReload.buyOk
        && gate10PreReload.priceIncreasedOnBuy
        && gate10PreReload.hasPersistedEco
        && gate10PostReload.priceAfterReload === gate10PreReload.priceAfterBuy
        && gate10PostReload.sellOk
        && gate10PostReload.priceDecreasedOnSell
        && gate10PostReload.bmTabActive && gate10PostReload.bmHasContent
        && gate10PostReload.barTabActive && gate10PostReload.barHasRumors && gate10PostReload.barTipWorked
        && gate10Port.hasBmAndBarTabs && gate10Port.bmRendered && gate10Port.barRendered
        && gate10Port.locViolations.length === 0
        && gate10PostReload.glErr === 0 && gate10Port.glErr === 0,
      { gate10PreReload, gate10PostReload, gate10Port });

    // -----------------------------------------------------------------------
    // Final Console & Runtime Errors Check
    // -----------------------------------------------------------------------
    check('Runtime: Zero Console Errors, Exceptions & HTTP 4xx/5xx',
      consoleErrs.length === 0,
      consoleErrs);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n=== SUMMARY (${pageUrl}) ===`);
    console.log(`Passed: ${results.length - failed.length}/${results.length} | Failed: ${failed.length}`);
    console.log(`Screenshots dir: ${opts.outDir}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    browser.cleanup();
    if (srv) {
      try { srv.close(); } catch { /* ignore */ }
    }
  }
}

main().catch((err) => {
  console.error('verify_v11 fatal error:', err);
  process.exitCode = 1;
});
