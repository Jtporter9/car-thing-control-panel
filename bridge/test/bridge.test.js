import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBridge } from '../src/server.js';
import { allowList, hostAllowed } from '../src/net.js';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const close = (srv) => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); });

/** A stand-in for the agent's 127.0.0.1 port: records what it got, answers like the agent. */
function fakeAgent() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.url === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('event: state\ndata: {"n":1}\n\n');
        return; // stays open, like the agent
      }
      if (req.url === '/api/info') return json(res, { version: 'test' });
      if (req.url.startsWith('/api/volume')) return json(res, { volume: 55, muted: false });
      if (req.url === '/api/slow') return; // never answers
      json(res, { ok: true, path: req.url });
    });
  });
  return { srv, seen };
}
const json = (res, o) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'x=1' }); res.end(JSON.stringify(o)); };

function get(port, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

let agent, agentPort, bridge, port;
const P = { 'X-ThingPanel-Panel': '1' };

before(async () => {
  agent = fakeAgent();
  agentPort = await listen(agent.srv);
  bridge = createBridge({ agentUrl: `http://127.0.0.1:${agentPort}` });
  port = await listen(bridge.server);
});
after(async () => { await close(bridge.server); await close(agent.srv); });

test('serves the panel with the shim injected before the modules', async () => {
  const r = await get(port, '/');
  assert.equal(r.status, 200);
  const shim = r.body.indexOf('/bridge/shim.js');
  const main = r.body.indexOf('main.js');
  assert.ok(shim > 0 && (main < 0 || shim < main), 'shim tag comes first');
  assert.match(r.headers['content-type'], /text\/html/);
});

test('Car Thing mode is on by default and can be turned off', async () => {
  assert.match((await get(port, '/')).body, /shim\.js" data-lite="1" data-hud="0"/);
  assert.equal(JSON.parse((await get(port, '/bridge/config.json')).body).lite, true);
  const full = createBridge({ agentUrl: `http://127.0.0.1:${agentPort}`, lite: false, hud: true });
  const p = await listen(full.server);
  try {
    assert.match((await get(p, '/')).body, /shim\.js" data-lite="0" data-hud="1"/);
    const c = JSON.parse((await get(p, '/bridge/config.json')).body);
    assert.equal(c.lite, false);
    assert.equal(c.hud, true);
  } finally { await close(full.server); }
});

test('serves panel files with JS MIME type', async () => {
  const r = await get(port, '/main.js');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/javascript/);
  assert.equal((await get(port, '/widgets/basic.js')).status, 200);
  assert.equal((await get(port, '/bridge/shim.js')).status, 200);
  assert.equal((await get(port, '/test')).status, 200);
});

test('refuses path traversal', async () => {
  for (const p of ['/../package.json', '/%2e%2e/bridge/package.json', '/..%2f..%2fREADME.md', '/widgets/../../README.md']) {
    const r = await get(port, p);
    assert.equal(r.status, 404, p);
  }
});

test('forwards panel calls with the loopback Host and without browser headers', async () => {
  agent.seen.length = 0;
  const r = await get(port, '/agent/api/state?ev=3', {
    headers: { ...P, Origin: 'http://192.168.7.1:8770', Cookie: 'secret=1', Referer: 'http://x/', 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { ok: true, path: '/api/state?ev=3' });
  assert.equal(r.headers['set-cookie'], undefined, 'agent cookies stay at the bridge');
  assert.equal(r.headers['cache-control'], 'no-store');
  const h = agent.seen[0].headers;
  assert.equal(h.host, `127.0.0.1:${agentPort}`);
  assert.equal(h.origin, undefined);
  assert.equal(h.cookie, undefined);
  assert.equal(h.referer, undefined);
  assert.equal(h['sec-fetch-site'], undefined);
  assert.equal(h['x-thingpanel-device'], 'carthing');
  assert.ok(h['x-thingpanel-app']);
});

test('POST bodies are forwarded', async () => {
  agent.seen.length = 0;
  const r = await get(port, '/agent/api/approvals/42', { method: 'POST', headers: { ...P, 'Content-Type': 'application/json' }, body: '{"allow":true}' });
  assert.equal(r.status, 200);
  assert.equal(agent.seen[0].method, 'POST');
  assert.equal(agent.seen[0].body, '{"allow":true}');
});

test('agent calls without the panel header are refused, except read-only images', async () => {
  agent.seen.length = 0;
  assert.equal((await get(port, '/agent/api/run/x', { method: 'POST' })).status, 403);
  assert.equal((await get(port, '/agent/api/state')).status, 403);
  assert.equal((await get(port, '/agent/api/art')).status, 200);
  assert.equal((await get(port, '/agent/api/art', { method: 'POST' })).status, 403);
  assert.equal(agent.seen.length, 1);
});

test('cross-site browser requests are refused', async () => {
  const r = await get(port, '/agent/api/run/x', { method: 'POST', headers: { ...P, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' } });
  assert.equal(r.status, 403);
  // a link to the panel itself is fine
  assert.equal((await get(port, '/', { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' } })).status, 200);
  assert.equal((await get(port, '/bridge/config.json', { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' } })).status, 403);
});

test('a DNS-rebinding Host is refused', async () => {
  assert.equal((await get(port, '/', { headers: { Host: 'evil.example:8770' } })).status, 421);
  assert.equal((await get(port, '/', { headers: { Host: 'localhost:8770' } })).status, 200);
});

test('the live stream is passed through as it arrives', async () => {
  const chunk = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/agent/api/stream', headers: P }, (res) => {
      assert.equal(res.statusCode, 200);
      assert.match(res.headers['content-type'], /event-stream/);
      res.setEncoding('utf8');
      res.once('data', (d) => { resolve(d); req.destroy(); });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
  });
  assert.match(chunk, /event: state/);
});

test('offline agent: 503 for reads', async () => {
  const off = createBridge({ agentUrl: 'http://127.0.0.1:1' });
  const p = await listen(off.server);
  try {
    const r = await get(p, '/agent/api/state', { headers: P });
    assert.equal(r.status, 503);
    assert.deepEqual(JSON.parse(r.body), { error: 'offline' });
    assert.equal((await get(p, '/bridge/health')).status, 503);
  } finally { await close(off.server); }
});

test('health reports the agent', async () => {
  const r = await get(port, '/bridge/health');
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).agent.version, 'test');
});

test('config.json carries the input settings', async () => {
  const b = createBridge({ agentUrl: `http://127.0.0.1:${agentPort}`, input: { knob: 'focus', macros: ['a', 'b'] } });
  const p = await listen(b.server);
  try {
    const c = JSON.parse((await get(p, '/bridge/config.json')).body);
    assert.equal(c.input.knob, 'focus');
    assert.deepEqual(c.input.macros, ['a', 'b']);
  } finally { await close(b.server); }
});

test('clients outside the allow-list are refused', async () => {
  const b = createBridge({ agentUrl: `http://127.0.0.1:${agentPort}`, allow: ['192.168.7.0/24'] });
  const p = await listen(b.server);
  try { assert.equal((await get(p, '/')).status, 403); } finally { await close(b.server); }
});

test('allow-list and Host rules', () => {
  const ok = allowList(['loopback', '192.168.7.0/24', '10.1.2.3']);
  assert.ok(ok('127.0.0.1'));
  assert.ok(ok('::1'));
  assert.ok(ok('::ffff:192.168.7.2'));
  assert.ok(ok('10.1.2.3'));
  assert.ok(!ok('10.1.2.4'));
  assert.ok(!ok('192.168.8.2'));
  assert.ok(!ok('fe80::1'));
  assert.throws(() => allowList(['nonsense']));
  assert.ok(hostAllowed('192.168.7.1:8770'));
  assert.ok(hostAllowed('[::1]:8770'));
  assert.ok(hostAllowed('localhost'));
  assert.ok(!hostAllowed('evil.example'));
  assert.ok(!hostAllowed(undefined));
});

// ------------------------------------------------------------------ remote agent: pinned TLS + token
function selfSigned() {
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { return null; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpb-'));
  const key = path.join(dir, 'k.pem'), cert = path.join(dir, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=agent'], { stdio: 'ignore' });
  const pem = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  const der = new crypto.X509Certificate(pem.cert).raw;
  return { ...pem, fp: crypto.createHash('sha256').update(der).digest('hex') };
}

test('remote agent: pinned certificate and token', async (t) => {
  const c = selfSigned();
  if (!c) return t.skip('openssl not available');
  const seen = [];
  const srv = https.createServer({ key: c.key, cert: c.cert }, (req, res) => { seen.push(req.headers); json(res, { ok: true }); });
  const ap = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  const good = createBridge({ agentUrl: `https://127.0.0.1:${ap}`, token: 'tok', fingerprint: c.fp.toUpperCase().match(/../g).join(':') });
  const bad = createBridge({ agentUrl: `https://127.0.0.1:${ap}`, token: 'tok', fingerprint: 'ab'.repeat(32) });
  const gp = await listen(good.server), bp = await listen(bad.server);
  try {
    assert.equal((await get(gp, '/agent/api/state', { headers: P })).status, 200);
    assert.equal(seen[0].authorization, 'Bearer tok');
    assert.equal((await get(bp, '/agent/api/state', { headers: P })).status, 503);
    assert.equal(seen.length, 1, 'nothing reached the agent over the wrong certificate');
  } finally { await close(good.server); await close(bad.server); await close(srv); }
});

test('remote agent needs token and fingerprint', () => {
  assert.throws(() => createBridge({ agentUrl: 'https://10.0.0.2:8766' }), /token/);
});
