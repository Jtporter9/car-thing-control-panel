// The bridge: serves the panel to the Car Thing's browser, adds the Car Thing shim, and forwards the panel's
// "/agent/*" calls to the ThingPanel agent (the job the Android shell's WebView did before).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentClient } from './agent.js';
import { allowList, hostAllowed, normalizeIp } from './net.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PANEL_DIR = path.resolve(HERE, '../../panel');
const PUBLIC_DIR = path.resolve(HERE, '../public');
export const VERSION = JSON.parse(fs.readFileSync(path.resolve(HERE, '../package.json'), 'utf8')).version;

const PANEL_HEADER = 'x-thingpanel-panel';
// Images cannot carry headers, but they are read-only GETs (same list as the Android shell).
const READ_ONLY_IMAGES = new Set(['/agent/api/art', '/agent/api/procs/icon', '/agent/api/controls/radio-logo']);
// Request headers passed on to the agent. Everything else (Origin, Referer, Cookie, Sec-Fetch-*) stays here.
const FORWARD_REQ = ['content-type', 'content-length', 'accept', 'accept-encoding', 'last-event-id', 'if-none-match'];
const FORWARD_RES = ['content-type', 'content-length', 'content-encoding', 'etag', 'last-modified'];
const STREAM_PATHS = new Set(['/api/stream', '/api/controls/listen']);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};


/**
 * @param {object} o
 * @param {string} [o.agentUrl]  default http://127.0.0.1:8765
 * @param {string} [o.token]
 * @param {string} [o.fingerprint]
 * @param {string[]} [o.allow]   client allow-list; default loopback + the Car Thing USB network
 * @param {string} [o.panelDir]
 * @param {object} [o.input]     knob / button settings handed to the shim
 * @param {boolean} [o.lite]     Car Thing mode: no visual effects, slower ticks (default on)
 * @param {boolean} [o.hud]      show a frame-rate / memory readout on the panel
 * @param {(msg: string) => void} [o.log]
 */
export function createBridge(o = {}) {
  const agent = new AgentClient({
    url: o.agentUrl || 'http://127.0.0.1:8765',
    token: o.token,
    fingerprint: o.fingerprint,
    appVersion: VERSION,
    deviceId: o.deviceId || 'carthing',
  });
  const allowed = allowList(o.allow?.length ? o.allow : ['loopback', '192.168.7.0/24']);
  const panelDir = path.resolve(o.panelDir || DEFAULT_PANEL_DIR);
  const log = o.log || (() => {});
  const input = {
    knob: 'volume',          // "volume": turning changes the computer's volume (pages where it has none); "pages": turning flips pages; "focus": turning moves the highlight
    macros: [],              // shortcut ids for buttons 1–4; empty: the first four shortcuts from the agent's settings
    holdMs: 600,             // back button held this long = home
    selectTimeoutMs: 10000,  // the highlight goes away after this long without input
    ...(o.input || {}),
  };

  const lite = o.lite !== false;
  const hud = o.hud === true;
  // a classic script in <head>: it runs before the panel's modules, so window.Android and the Car Thing mode class
  // exist when main.js looks
  const shimTag = `<script src="/bridge/shim.js" data-lite="${lite ? 1 : 0}" data-hud="${hud ? 1 : 0}"></script>`;

  const server = http.createServer((req, res) => {
    const ip = normalizeIp(req.socket.remoteAddress);
    if (!allowed(ip)) { log(`refused ${ip} ${req.method} ${req.url}`); return send(res, 403, 'forbidden'); }
    if (!hostAllowed(req.headers.host)) return send(res, 421, 'use the bridge by IP address or localhost');

    let url;
    try { url = new URL(req.url, 'http://bridge'); } catch { return send(res, 400, 'bad url'); }
    const p = url.pathname;

    // A page on another site must not drive the bridge through the browser (CSRF). Typing the URL or the kiosk
    // opening it is "none"; the panel's own requests are "same-origin".
    const site = req.headers['sec-fetch-site'];
    if ((site === 'cross-site' || site === 'same-site') && !(req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && !p.startsWith('/agent/')))
      return send(res, 403, 'cross-site request refused');

    if (p.startsWith('/agent/')) return proxy(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');

    if (p === '/bridge/config.json') return json(res, 200, { version: VERSION, input, lite, hud });
    if (p === '/bridge/health') return health(res);
    if (p === '/bridge/shim.js') return file(res, path.join(PUBLIC_DIR, 'shim.js'), req.method);
    if (p === '/test' || p === '/test/') return file(res, path.join(PUBLIC_DIR, 'test.html'), req.method);
    if (p === '/' || p === '/index.html') return index(res, req.method);
    return file(res, safeJoin(panelDir, p), req.method);
  });

  function proxy(req, res, url) {
    const fromPanel = Object.keys(req.headers).includes(PANEL_HEADER) || (req.method === 'GET' && READ_ONLY_IMAGES.has(url.pathname));
    if (!fromPanel) return send(res, 403, 'forbidden');
    const agentPath = url.pathname.slice('/agent'.length) + url.search;
    const streaming = STREAM_PATHS.has(url.pathname.slice('/agent'.length));
    const isPost = req.method === 'POST';

    const headers = {};
    for (const h of FORWARD_REQ) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
    // every POST acts on the computer (a macro, a toggle): wait for it, and never retry it
    const up = agent.request(req.method, agentPath, headers, { timeout: streaming ? 0 : isPost ? 30000 : 8000 });
    let answered = false;
    let connected = false; // once connected, a POST may already have run on the computer
    up.on('socket', (s) => {
      if (s.connecting) s.once('connect', () => { connected = true; });
      else connected = true;
    });

    up.on('response', (r) => {
      answered = true;
      const out = { 'Cache-Control': 'no-store' };
      for (const h of FORWARD_RES) if (r.headers[h] !== undefined) out[h] = r.headers[h];
      if (streaming) out['X-Accel-Buffering'] = 'no';
      res.writeHead(r.statusCode || 502, out);
      if (streaming) { res.flushHeaders(); res.socket?.setNoDelay(true); }
      r.pipe(res);
      r.on('error', () => res.destroy());
    });
    up.on('error', (err) => {
      if (answered || res.headersSent) return res.destroy();
      log(`agent ${req.method} ${agentPath}: ${err.message}`);
      if (isPost && connected)
        return json(res, 504, { ok: false, error: 'The command result is unknown; check the computer before retrying' });
      json(res, 503, { error: 'offline' });
    });
    // the Car Thing went away: stop the stream on the agent too
    res.on('close', () => { if (!res.writableEnded) up.destroy(); });
    req.pipe(up);
  }

  async function health(res) {
    try {
      const info = await agent.json('GET', '/api/info');
      json(res, 200, { ok: true, bridge: VERSION, agent: info });
    } catch (e) {
      json(res, 503, { ok: false, bridge: VERSION, error: e.message });
    }
  }

  function index(res, method) {
    fs.readFile(path.join(panelDir, 'index.html'), 'utf8', (err, html) => {
      if (err) return send(res, 500, 'panel/index.html missing');
      const body = html.includes('/bridge/shim.js') ? html : html.replace(/<head>/i, `<head>\n${shimTag}`);
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
      res.end(method === 'HEAD' ? undefined : body);
    });
  }

  server.on('close', () => agent.close());
  return { server, agent, input, lite, hud };
}

function safeJoin(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const full = path.resolve(root, '.' + path.posix.normalize('/' + decoded));
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

function file(res, full, method) {
  if (!full) return send(res, 404, 'not found');
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') return res.end();
    fs.createReadStream(full).on('error', () => res.destroy()).pipe(res);
  });
}

function send(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
