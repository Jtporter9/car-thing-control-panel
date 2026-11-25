#!/usr/bin/env node
// A fake ThingPanel agent for working on the panel and the knob without the real one:
//   node dev/mock-agent.js            (listens on http://127.0.0.1:18765)
//   node bin/thingpanel-bridge.js --agent http://127.0.0.1:18765
// It answers the calls the panel makes most (config, state, stream, volume, media, run) with made-up data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.argv[2] || process.env.MOCK_PORT || 18765);
let volume = 40, muted = false, playing = true, evSeq = 0;
const started = Date.now();

const config = {
  shortcuts: [
    { id: 'mute-mic', label: 'Mute mic', icon: '🎙️', color: '#ef4444' },
    { id: 'lock', label: 'Lock', icon: '🔒', color: '#6366f1' },
    { id: 'terminal', label: 'Terminal', icon: '💻', color: '#10b981' },
    { id: 'browser', label: 'Browser', icon: '🌐', color: '#0ea5e9' },
  ],
  display: { showSeconds: true, idleReturnSec: 0, vibrate: false },
  night: { enabled: false },
  weather: { city: 'Test', lat: 0, lon: 0 },
  pages: [],
};

// the real page templates, so the bench shows what the agent ships
const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = path.resolve(HERE, '../../agent/ThingPanel.Agent');
const PANEL_DIR = path.resolve(HERE, '../../panel');
const TEMPLATES = JSON.parse(fs.readFileSync(path.join(AGENT_DIR, 'templates.json'), 'utf8'));
const WIDGETS = JSON.parse(fs.readFileSync(path.join(AGENT_DIR, 'widgets.json'), 'utf8'));
config.display.maxWidgets = 3;
let cfgVersion = 1;
config.pages = ['home', 'claude', 'claudehistory', 'claudecode', 'system', 'memnet', 'sensors', 'machine', 'deck'].map((id) => {
  const t = TEMPLATES.find((x) => x.id === id);
  return { id, title: t.title, icon: t.icon, enabled: true, widgets: t.widgets.map((w, i) => ({ id: `${id}-${i}`, options: {}, ...w })) };
});

const audio = () => ({ volume, muted, canControl: true, device: 'Mock speakers' });
const state = () => {
  const t = (Date.now() - started) / 1000;
  return {
    cfgVersion, evSeq, events: [],
    pc: {
      cpu: 20 + 15 * Math.sin(t / 5), cpuTemp: 52 + 6 * Math.sin(t / 9), cpuName: 'Apple M3 Max', ramUsedGb: 21.4, ramTotalGb: 36,
      netDownBps: 2e6 + 1e6 * Math.sin(t), netUpBps: 3e5 + 1e5 * Math.cos(t / 3),
      gpu: { name: 'Apple M3 Max', util: 30 + 20 * Math.sin(t / 7), temp: 48 + 5 * Math.sin(t / 11), vramUsed: 6.2, vramTotal: 36, clock: 1380 },
      disks: [{ name: '/', usedGb: 612, totalGb: 994 }, { name: 'Backup', usedGb: 1500, totalGb: 3726 }], uptimeSec: 3 * 86400 + 4 * 3600 + 27 * 60,
    },
    ping: { ms: 14 + 3 * Math.sin(t / 2), avgMs: 15, lossPct: 0 },
    media: { title: 'Mock Song', artist: 'Test Artist', album: 'Bench', playing, positionMs: Math.floor((t * 1000) % 200000), durationMs: 200000, source: 'mock' },
    audio: audio(),
  };
};

function claudeUsage() {
  const tot = (i, o, w, r, cost, m, s) => ({ input: i, output: o, cacheWrite: w, cacheRead: r, cost, messages: m, sessions: s });
  const days = Array.from({ length: 14 }, (_, k) => {
    const d = new Date(Date.now() - (13 - k) * 86400e3);
    const cost = [3.1, 8.4, 12.9, 0, 0, 6.2, 15.8, 22.4, 9.7, 4.1, 0.8, 11.3, 18.6, 7.9][k];
    return { date: d.toISOString().slice(0, 10), tokens: Math.round(cost * 520000), cost, messages: Math.round(cost * 14) };
  });
  return {
    today: tot(1200, 182000, 1450000, 2760000, 7.9, 112, 3), last5h: tot(900, 141000, 1100000, 2050000, 6.1, 84, 2),
    week: tot(8100, 1210000, 9800000, 41200000, 70.6, 980, 14), month: tot(21000, 3400000, 26100000, 98300000, 121.7, 2410, 41),
    burnTokensPerMin: 46200, burnCostPerHour: 2.4,
    models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', tokens: 101000000, cost: 98.2, messages: 1720 }, { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', tokens: 24100000, cost: 19.4, messages: 590 },
      { id: 'claude-haiku-5-5', name: 'Haiku 5.5', tokens: 3700000, cost: 0.4, messages: 100 }, { id: 'claude-fable-5-2', name: 'Fable 5.2', tokens: 400000, cost: 3.7, messages: 4 }],
    projects: [{ name: 'Car Thing Control Panel', tokens: 22000000, cost: 31.4, messages: 330, lastAt: Date.now() }, { name: 'homelab', tokens: 14000000, cost: 18.2, messages: 210, lastAt: Date.now() - 3600e3 },
      { name: 'basic-memory', tokens: 8000000, cost: 11.9, messages: 160, lastAt: Date.now() - 86400e3 }, { name: 'shopping-cart-app', tokens: 6000000, cost: 9.1, messages: 120, lastAt: Date.now() - 2 * 86400e3 }],
    days, activeSessions: 1, lastAt: Date.now() - 20e3, updatedAt: Date.now(), found: true, note: 'Estimated at API list prices',
  };
}

const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  // the layout editor's live preview (/panel/) calls /agent/api/..., as with the real agent
  const p = u.pathname.startsWith('/agent/api/') ? u.pathname.slice('/agent'.length) : u.pathname;
  console.log(req.method, req.url);
  if (p === '/api/info') return json(res, { version: 'mock', name: 'mock-agent' });
  if (p === '/api/config') return json(res, { config, version: cfgVersion });
  // the settings page and its layout editor, as the agent serves them
  if (p === '/' || p === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(AGENT_DIR, 'settings.html'))); }
  if (p.startsWith('/panel/')) {
    const f = path.resolve(PANEL_DIR, '.' + (p === '/panel/' ? '/index.html' : p.slice('/panel'.length)));
    if (!f.startsWith(PANEL_DIR) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const type = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8';
    res.writeHead(200, { 'Content-Type': type }); return res.end(fs.readFileSync(f));
  }
  if (p === '/api/catalog') return json(res, { cols: 12, rows: 6, widgets: WIDGETS, templates: TEMPLATES });
  if (p === '/api/settings' && req.method === 'GET') { res.setHeader('X-Config-Version', String(cfgVersion)); return json(res, config); }
  if (p === '/api/settings' && req.method === 'PUT') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let next;
      try { next = JSON.parse(body); } catch { return json(res, { error: 'Invalid JSON' }, 400); }
      const max = Math.max(1, Math.min(4, Math.round(Number(next.display?.maxWidgets) || 3)));
      const crowded = (next.pages || []).find((pg) => (pg.widgets || []).length > max);
      if (crowded) return json(res, { error: `The page '${crowded.title}' has ${crowded.widgets.length} widgets; a page holds at most ${max} (Settings › Display › Widgets per page)` }, 400);
      Object.assign(config, next, { display: { ...next.display, maxWidgets: max } });
      config.pages.forEach((pg, i) => { pg.id ||= 'page-' + i; pg.widgets.forEach((w, j) => { w.id ||= `${pg.id}-${j}`; }); });
      cfgVersion++;
      json(res, { ok: true });
    });
    return;
  }
  if (p === '/api/state') return json(res, state());
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const tick = () => res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
    tick();
    const t = setInterval(tick, 1000);
    req.on('close', () => clearInterval(t));
    return;
  }
  if (p === '/api/volume' && req.method === 'POST') {
    const op = u.searchParams.get('op'), level = u.searchParams.get('level');
    if (op === 'up') volume = Math.min(100, volume + 5);
    else if (op === 'down') volume = Math.max(0, volume - 5);
    else if (op === 'mute') muted = !muted;
    else if (level !== null) volume = Math.max(0, Math.min(100, Number(level)));
    return json(res, audio());
  }
  if (p.startsWith('/api/media/') && req.method === 'POST') {
    if (p.endsWith('/playpause') || p.endsWith('/play') || p.endsWith('/pause')) playing = !playing;
    return json(res, { ok: true, media: state().media });
  }
  if (p.startsWith('/api/run/') && req.method === 'POST') { evSeq++; return json(res, { ok: true }); }
  if (p === '/api/quotas') return json(res, { providers: [{ id: 'claude', name: 'Claude', plan: 'Max', source: 'local', updatedAt: Date.now(), limits: [
    { label: '5-hour', percent: 42, resetsAt: Date.now() + 2.2 * 3600e3, windowSec: 5 * 3600, severity: 'normal' },
    { label: 'Weekly', percent: 61, resetsAt: Date.now() + 2.5 * 86400e3, windowSec: 7 * 86400, severity: 'normal' },
  ] }], overview: null });
  if (p === '/api/work') return json(res, { sessions: [
    { id: 'a', name: 'Car Thing Control Panel', project: 'Car Thing Control Panel', model: 'claude-opus-5-5', status: 'busy', tool: 'Edit', since: Date.now() - 20e3, startedAt: started - 40 * 60e3, turnStartedAt: Date.now() - 50e3, totalTokens: 1840000, contextWindow: 1000000, lastInputTokens: 182000 },
    { id: 'b', name: 'homelab', project: 'homelab', model: 'claude-sonnet-5-5', status: 'idle', since: Date.now() - 25 * 60e3, startedAt: started - 3 * 3600e3, totalTokens: 420000 },
  ], github: null });
  if (p === '/api/procs') return json(res, { groups: [
    { name: 'claude', title: 'Claude', cpu: 18.2, memMb: 1450, count: 6 }, { name: 'google chrome', title: 'Google Chrome', cpu: 9.1, memMb: 3120, count: 24 },
    { name: 'node', title: 'node', cpu: 4.4, memMb: 380, count: 3 }, { name: 'docker', title: 'Docker', cpu: 2.7, memMb: 2048, count: 5 }, { name: 'finder', title: 'Finder', cpu: 0.4, memMb: 140, count: 1 },
  ] });
  if (p === '/api/claude/usage') return json(res, claudeUsage());
  if (p === '/api/sysinfo') return json(res, {
    host: 'mock-mac', os: 'macOS 26.6', arch: 'arm64', cores: 14, runtime: '.NET 10.0.0', agentVersion: '0.1.0',
    uptimeSec: 3 * 86400 + 4 * 3600 + 27 * 60, bootAt: Date.now() - 275000e3, processes: 612, threads: 3410,
    loadAvg: [3.12, 2.87, 2.4], swapUsedGb: 1.2, swapTotalGb: 4, swapLabel: 'Swap', addresses: ['192.168.1.42', '100.101.12.7'], updatedAt: Date.now(),
  });
  if (p === '/api/proxy') {
    // like the agent's feed proxy: only these public HTTPS hosts
    let target;
    try { target = new URL(u.searchParams.get('url') || ''); } catch { return json(res, { error: 'bad url' }, 400); }
    const allowed = ['api.open-meteo.com', 'air-quality-api.open-meteo.com', 'hacker-news.firebaseio.com', 'api.frankfurter.dev', 'api.coingecko.com'];
    if (target.protocol !== 'https:' || !allowed.includes(target.hostname)) return json(res, { error: 'host not allowed' }, 403);
    fetch(target, { signal: AbortSignal.timeout(8000) })
      .then(async (r) => { res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' }); res.end(Buffer.from(await r.arrayBuffer())); })
      .catch(() => json(res, { error: 'unreachable' }, 502));
    return;
  }
  if (p === '/api/art') { res.writeHead(404); return res.end(); }
  json(res, {});
}).on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.error(`Port ${port} is in use: the mock agent is probably already running. Open http://127.0.0.1:${port}/ or stop the other one.`); process.exit(1); }
  throw e;
}).listen(port, '127.0.0.1', () => console.log(`mock agent on http://127.0.0.1:${port}`));
