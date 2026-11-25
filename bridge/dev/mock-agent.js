#!/usr/bin/env node
// A fake ThingPanel agent for working on the panel and the knob without the real one:
//   node dev/mock-agent.js            (listens on http://127.0.0.1:18765)
//   node bin/thingpanel-bridge.js --agent http://127.0.0.1:18765
// It answers the calls the panel makes most (config, state, stream, volume, media, run) with made-up data.
import http from 'node:http';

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
  pages: [
    { id: 'home', title: 'Home', icon: '🏠', widgets: [
      { id: 'clock', type: 'clock', x: 0, y: 0, w: 6, h: 6, options: {} },
      { id: 'media', type: 'media', x: 6, y: 0, w: 6, h: 6, options: {} },
    ] },
    { id: 'deck', title: 'Deck', icon: '🎛️', widgets: [
      { id: 'sc', type: 'shortcuts', x: 0, y: 0, w: 8, h: 6, options: {} },
      { id: 'vol', type: 'volume', x: 8, y: 0, w: 4, h: 6, options: {} },
    ] },
    { id: 'pc', title: 'PC', icon: '🖥️', widgets: [
      { id: 'cpu', type: 'stat', x: 0, y: 0, w: 6, h: 3, options: { metric: 'cpu' } },
      { id: 'ram', type: 'stat', x: 6, y: 0, w: 6, h: 3, options: { metric: 'ram' } },
      { id: 'net', type: 'stat', x: 0, y: 3, w: 12, h: 3, options: { metric: 'net' } },
    ] },
  ],
};

const audio = () => ({ volume, muted, canControl: true, device: 'Mock speakers' });
const state = () => {
  const t = (Date.now() - started) / 1000;
  return {
    cfgVersion: 1, evSeq, events: [],
    pc: { cpu: 20 + 15 * Math.sin(t / 5), ramUsedGb: 9.4, ramTotalGb: 32, netDownBps: 2e6 + 1e6 * Math.sin(t), netUpBps: 3e5, gpu: null },
    media: { title: 'Mock Song', artist: 'Test Artist', album: 'Bench', playing, positionMs: Math.floor((t * 1000) % 200000), durationMs: 200000, source: 'mock' },
    audio: audio(),
  };
};

const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  console.log(req.method, req.url);
  if (p === '/api/info') return json(res, { version: 'mock', name: 'mock-agent' });
  if (p === '/api/config') return json(res, { config, version: 1 });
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
  if (p === '/api/art') { res.writeHead(404); return res.end(); }
  json(res, {});
}).listen(port, '127.0.0.1', () => console.log(`mock agent on http://127.0.0.1:${port}`));
