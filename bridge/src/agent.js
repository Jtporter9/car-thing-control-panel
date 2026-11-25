// Connection to the ThingPanel agent.
//
// Local (the usual case): the agent runs on the same computer as the bridge and listens on http://127.0.0.1:8765.
// That port only accepts requests whose Host is 127.0.0.1/localhost and that carry no foreign Origin, so the bridge
// sends exactly that.
//
// Remote: the agent runs on another computer with Wi-Fi access turned on (https://<host>:8766). Its certificate is
// self-signed, so it is pinned by SHA-256 fingerprint, and every request carries the pairing token. Get both on the
// agent's computer with `npm run pair` (reads http://127.0.0.1:8765/api/pair).
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export const normalizeFingerprint = (fp) => (fp || '').replace(/[^0-9a-f]/gi, '').toLowerCase();

/** An https.Agent that only talks to the server whose leaf certificate has this SHA-256 fingerprint. */
export function pinnedAgent(fingerprint) {
  const want = normalizeFingerprint(fingerprint);
  if (want.length !== 64) throw new Error('fingerprint must be the 64 hex digits of the agent certificate SHA-256');
  const agent = new https.Agent({ keepAlive: true, maxSockets: 8 });
  // The socket is handed to the request only after the handshake and the fingerprint check, so nothing (not even
  // the token) is written to a server with the wrong certificate.
  agent.createConnection = (options, done) => {
    const sock = tls.connect({ ...options, rejectUnauthorized: false });
    const fail = (err) => { sock.destroy(); done(err); };
    sock.once('error', fail);
    sock.once('secureConnect', () => {
      sock.removeListener('error', fail);
      const got = normalizeFingerprint(sock.getPeerCertificate()?.fingerprint256);
      if (got !== want) return fail(new Error(`agent certificate does not match the pinned fingerprint (got ${got || 'none'})`));
      done(null, sock);
    });
    return undefined;
  };
  return agent;
}

export class AgentClient {
  /**
   * @param {object} o
   * @param {string} o.url        http://127.0.0.1:8765 or https://host:8766
   * @param {string} [o.token]    pairing token (remote only)
   * @param {string} [o.fingerprint] certificate SHA-256 (remote only)
   * @param {string} [o.appVersion]
   * @param {string} [o.deviceId]
   * @param {string} [o.deviceModel]
   */
  constructor(o) {
    this.base = new URL(o.url);
    this.remote = this.base.protocol === 'https:';
    if (!['http:', 'https:'].includes(this.base.protocol)) throw new Error(`agent URL must be http or https: ${o.url}`);
    if (this.remote && (!o.token || !o.fingerprint)) throw new Error('a remote (https) agent needs --token and --fingerprint');
    this.token = o.token;
    this.lib = this.remote ? https : http;
    this.agent = this.remote ? pinnedAgent(o.fingerprint) : new http.Agent({ keepAlive: true, maxSockets: 8 });
    this.headers = {
      'X-ThingPanel-App': o.appVersion || '0.0.0',
      'X-ThingPanel-Device': o.deviceId || 'carthing',
      'X-ThingPanel-Model': o.deviceModel || 'Spotify Car Thing',
      'X-ThingPanel-WebView': o.webView || 'bridge',
    };
    // the local port checks Host; send the loopback name it expects
    this.hostHeader = this.remote ? this.base.host : `127.0.0.1:${this.base.port || 80}`;
  }

  /**
   * Starts a request to the agent. Returns the http.ClientRequest; the caller pipes a body in (or ends it) and
   * listens for 'response' / 'error'.
   */
  request(method, pathAndQuery, extraHeaders = {}, { timeout = 8000 } = {}) {
    const headers = { ...extraHeaders, ...this.headers, Host: this.hostHeader };
    if (this.remote) headers.Authorization = `Bearer ${this.token}`;
    const req = this.lib.request({
      protocol: this.base.protocol,
      hostname: this.base.hostname,
      port: this.base.port || (this.remote ? 443 : 80),
      method,
      path: pathAndQuery,
      headers,
      agent: this.agent,
    });
    if (timeout) req.setTimeout(timeout, () => req.destroy(new Error('agent timed out')));
    return req;
  }

  /** Convenience: GET/POST returning parsed JSON (used by --print-pairing and health). */
  json(method, path, { timeout = 4000 } = {}) {
    return new Promise((resolve, reject) => {
      const req = this.request(method, path, { Accept: 'application/json' }, { timeout });
      req.on('error', reject);
      req.on('response', (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          if (res.statusCode >= 400) return reject(new Error(`agent answered ${res.statusCode}`));
          try { resolve(body ? JSON.parse(body) : null); } catch (e) { reject(e); }
        });
      });
      req.end();
    });
  }

  close() { this.agent.destroy(); }
}
