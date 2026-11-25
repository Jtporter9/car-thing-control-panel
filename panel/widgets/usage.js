// Claude Code usage and system-info widgets (data from the agent's /api/claude/usage and /api/sysinfo).
import { D, api, h, emit, LOCALE } from '../main.js';
import { W } from '../registry.js';

// ---------------------------------------------------------------- shared pollers
// Each source is fetched only while at least one widget showing it is mounted.
const sources = {
  claude: { path: '/claude/usage', every: 30_000, data: null, users: 0, timer: 0 },
  sysinfo: { path: '/sysinfo', every: 10_000, data: null, users: 0, timer: 0 },
};

async function pull(kind) {
  const s = sources[kind];
  try { s.data = await api(s.path, 'GET', 6000); emit(kind); } catch (_) {}
  if (s.users > 0) s.timer = setTimeout(() => pull(kind), s.every);
}
function use(kind) {
  const s = sources[kind];
  if (s.users++ === 0) { clearTimeout(s.timer); pull(kind); }
  return () => { if (--s.users === 0) clearTimeout(s.timer); };
}
export const usageData = () => sources.claude.data;
export const sysData = () => sources.sysinfo.data;

// ---------------------------------------------------------------- formatting
export function fmtTokens(n) {
  if (n == null) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'K';
  return String(Math.round(n));
}
export function fmtCost(c) {
  if (c == null) return '—';
  if (c >= 1000) return '$' + (c / 1000).toFixed(c >= 10000 ? 0 : 1) + 'K';
  if (c >= 100) return '$' + Math.round(c);
  return '$' + c.toFixed(2);
}
const ago = (ms) => {
  if (!ms) return 'never';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
};
const fmtUptime = (sec) => {
  const d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${m} min` : `${m} min`;
};
const CLAUDE = '#d97757';
const MODEL_COLORS = ['#d97757', '#e8a87c', '#7c9cd9', '#6fbf8f', '#c18fd9', '#d9c36f', '#8a94a3'];
const waiting = (box, text) => box.replaceChildren(h('div', 'empty', text));

// ---------------------------------------------------------------- Claude usage summary
W.claudeusage = {
  needs: ['claude'],
  create(box, { o }) {
    box.style.setProperty('--c', CLAUDE);
    const stop = use('claude');
    const render = () => {
      const u = usageData();
      if (!u) return waiting(box, 'Reading Claude Code usage…');
      if (!u.found) return waiting(box, 'No Claude Code logs on this computer\n(~/.claude/projects)');
      const head = h('div', 'w-title', '✳ Claude Code', h('span', 'w-sub', u.activeSessions ? `${u.activeSessions} active now` : 'last ' + ago(u.lastAt)));
      const big = h('div', 'cu-big',
        h('div', 'cu-main', h('b', null, fmtCost(u.today.cost)), h('small', null, 'today')),
        h('div', 'cu-side', h('span', null, fmtTokens(u.today.input + u.today.output + u.today.cacheWrite + u.today.cacheRead) + ' tokens'),
          h('span', null, `${u.today.messages} replies · ${u.today.sessions} sessions`)));
      const cell = (label, t) => h('div', 'cu-cell', h('small', null, label), h('b', null, fmtCost(t.cost)),
        h('span', null, fmtTokens(t.input + t.output + t.cacheWrite + t.cacheRead)));
      const row = h('div', 'cu-row', cell('5 h', u.last5h), cell('7 days', u.week), cell('30 days', u.month));
      const burn = h('div', 'cu-burn',
        h('span', null, '🔥 ', h('b', null, fmtTokens(u.burnTokensPerMin)), ' tok/min'),
        h('span', null, h('b', null, fmtCost(u.burnCostPerHour)), ' /h'),
        o.note === false ? '' : h('span', 'cu-note', 'API-price estimate'));
      box.replaceChildren(head, big, row, burn);
    };
    return { update: render, destroy: stop };
  },
};

// ---------------------------------------------------------------- tokens by kind (where the tokens go)
W.claudetokens = {
  needs: ['claude'],
  create(box, { o }) {
    box.style.setProperty('--c', CLAUDE);
    const stop = use('claude');
    const win = ['today', 'last5h', 'week', 'month'].includes(o.window) ? o.window : 'week';
    const label = { today: 'today', last5h: 'last 5 h', week: '7 days', month: '30 days' }[win];
    const render = () => {
      const u = usageData();
      if (!u?.found) return waiting(box, u ? 'No Claude Code logs' : 'Reading…');
      const t = u[win];
      const total = t.input + t.output + t.cacheWrite + t.cacheRead || 1;
      const kinds = [['Cache read', t.cacheRead, '#7c9cd9'], ['Cache write', t.cacheWrite, '#c18fd9'], ['Output', t.output, CLAUDE], ['Input', t.input, '#6fbf8f']];
      const bar = h('div', 'ct-bar', ...kinds.map(([, v, c]) => { const i = h('i'); i.style.flex = String(v / total); i.style.background = c; return i; }));
      const legend = h('div', 'ct-legend', ...kinds.map(([n, v, c]) => h('div', 'ct-k', h('i', null), h('span', null, n), h('b', null, fmtTokens(v)))));
      legend.querySelectorAll('.ct-k i').forEach((i, k) => { i.style.background = kinds[k][2]; });
      const hit = t.cacheRead + t.input > 0 ? Math.round((t.cacheRead / (t.cacheRead + t.input + t.cacheWrite)) * 100) : 0;
      box.replaceChildren(h('div', 'w-title', 'Tokens', h('span', 'w-sub', `${label} · ${hit}% cached`)), bar, legend);
    };
    return { update: render, destroy: stop };
  },
};

// ---------------------------------------------------------------- 14-day chart
W.claudedaily = {
  needs: ['claude'],
  create(box, { o }) {
    box.style.setProperty('--c', CLAUDE);
    const stop = use('claude');
    const byTokens = o.metric === 'tokens';
    const render = () => {
      const u = usageData();
      if (!u?.found) return waiting(box, u ? 'No Claude Code logs' : 'Reading…');
      const days = u.days || [];
      const val = (d) => (byTokens ? d.tokens : d.cost);
      const max = Math.max(...days.map(val), byTokens ? 1 : 0.01);
      const total = days.reduce((a, d) => a + val(d), 0);
      const bars = h('div', 'cd-bars', ...days.map((d, i) => {
        const col = h('div', 'cd-col' + (i === days.length - 1 ? ' today' : ''));
        const bar = h('i');
        bar.style.height = Math.max(val(d) > 0 ? 3 : 0, (val(d) / max) * 100) + '%';
        const dt = new Date(d.date + 'T12:00:00');
        col.append(h('div', 'cd-track', bar), h('small', null, i % 2 === (days.length - 1) % 2 ? dt.toLocaleDateString(LOCALE, { weekday: 'narrow' }) : ''));
        col.title = `${d.date}: ${fmtCost(d.cost)} · ${fmtTokens(d.tokens)}`;
        return col;
      }));
      const fmt = byTokens ? fmtTokens : fmtCost;
      box.replaceChildren(h('div', 'w-title', 'Last 14 days', h('span', 'w-sub', `${fmt(total)} · peak ${fmt(max)}`)), bars);
    };
    return { update: render, destroy: stop };
  },
};

// ---------------------------------------------------------------- by model / by project
W.claudebreakdown = {
  needs: ['claude'],
  create(box, { o }) {
    box.style.setProperty('--c', CLAUDE);
    const stop = use('claude');
    const projects = o.by === 'projects';
    const render = () => {
      const u = usageData();
      if (!u?.found) return waiting(box, u ? 'No Claude Code logs' : 'Reading…');
      const items = (projects ? u.projects : u.models) || [];
      const total = items.reduce((a, x) => a + x.cost, 0) || 1;
      const rows = items.slice(0, Number(o.rows) || 6).map((x, i) => {
        const fill = h('i');
        fill.style.width = Math.max(2, (x.cost / total) * 100) + '%';
        fill.style.background = projects ? CLAUDE : MODEL_COLORS[i % MODEL_COLORS.length];
        return h('div', 'cb-row',
          h('div', 'cb-line', h('span', 'cb-name', x.name), h('b', null, fmtCost(x.cost)), h('small', null, fmtTokens(x.tokens))),
          h('div', 'cb-track', fill));
      });
      box.replaceChildren(h('div', 'w-title', projects ? 'Projects' : 'Models', h('span', 'w-sub', projects ? '7 days' : '30 days')),
        rows.length ? h('div', 'cb-list', ...rows) : h('div', 'empty', 'Nothing yet'));
    };
    return { update: render, destroy: stop };
  },
};

// ---------------------------------------------------------------- system info
W.sysinfo = {
  needs: ['sysinfo', 'state'],
  create(box) {
    box.style.setProperty('--c', '#38bdf8');
    const stop = use('sysinfo');
    const render = () => {
      const s = sysData();
      const pc = D.state?.pc;
      if (!s) return waiting(box, 'Reading system info…');
      const kv = (k, v) => (v == null || v === '' ? null : h('div', 'si-kv', h('span', null, k), h('b', null, String(v))));
      const load = s.loadAvg ? s.loadAvg.map((x) => x.toFixed(2)).join(' · ') : null;
      const swap = s.swapTotalGb ? `${s.swapUsedGb} / ${s.swapTotalGb} GB` : s.swapTotalGb === 0 ? 'off' : null;
      const list = h('div', 'si-grid',
        kv('Host', s.host),
        kv('OS', s.os),
        kv('CPU', `${pc?.cpuName ? pc.cpuName.replace(/\(R\)|\(TM\)|CPU|Processor/g, '').replace(/\s+/g, ' ').trim() + ' · ' : ''}${s.cores} threads`),
        kv('GPU', pc?.gpu?.name && pc.gpu.name !== pc?.cpuName ? pc.gpu.name : null),
        kv('Uptime', fmtUptime(s.uptimeSec)),
        kv('Booted', new Date(s.bootAt).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })),
        kv('Load', load),
        kv(s.swapLabel || 'Swap', swap),
        kv('Processes', `${s.processes}${s.threads ? ` · ${s.threads.toLocaleString(LOCALE)} threads` : ''}`),
        kv('Disks', (pc?.disks || []).map((d) => `${d.name === '/' ? 'System' : d.name} ${Math.round(d.totalGb - d.usedGb)} GB free`).join(' · ')),
        kv('IP', (s.addresses || []).slice(0, 2).join(', ')),
        kv('Runtime', s.runtime),
      );
      box.replaceChildren(h('div', 'w-title', 'This computer', h('span', 'w-sub', `${s.arch} · agent ${s.agentVersion}`)), list);
    };
    return { update: render, destroy: stop };
  },
};
