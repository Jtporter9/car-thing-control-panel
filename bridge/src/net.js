// Small network helpers: client allow-list (CIDR) and Host header checks.
import net from 'node:net';

/** "::ffff:192.168.7.2" → "192.168.7.2" */
export function normalizeIp(ip) {
  if (!ip) return '';
  return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

const v4 = (ip) => ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;

/** Parses "192.168.7.0/24", "10.0.0.5", "::1" or "loopback" into a matcher. */
export function parseRule(rule) {
  rule = rule.trim();
  if (rule === 'loopback') return (ip) => ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');
  if (rule === '*' || rule === 'any') return () => true;
  const [addr, bitsRaw] = rule.split('/');
  if (net.isIPv4(addr)) {
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) throw new Error(`bad CIDR: ${rule}`);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    const base = v4(addr) & mask;
    return (ip) => net.isIPv4(ip) && (v4(ip) & mask) === base;
  }
  if (net.isIPv6(addr) && bitsRaw === undefined) return (ip) => ip === addr;
  throw new Error(`bad allow rule: ${rule} (use loopback, an IPv4 address/CIDR, an IPv6 address, or *)`);
}

export function allowList(rules) {
  const matchers = rules.map(parseRule);
  return (ip) => {
    ip = normalizeIp(ip);
    return matchers.some((m) => m(ip));
  };
}

/**
 * Only accept Host headers that are an IP literal or localhost. A DNS-rebinding page (evil.example resolving to
 * 127.0.0.1) arrives with its own name in Host and is refused.
 */
export function hostAllowed(hostHeader) {
  if (!hostHeader) return false;
  let host = hostHeader;
  if (host.startsWith('[')) host = host.slice(1, host.indexOf(']'));
  else host = host.replace(/:\d+$/, '');
  return host === 'localhost' || net.isIP(host) !== 0;
}
