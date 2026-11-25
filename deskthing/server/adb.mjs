// Keeps a USB port forward (adb reverse) from every connected Car Thing to the ThingPanel bridge on this computer,
// so the Car Thing reaches http://localhost:8770/ over the cable. DeskThing already does the same for its own port
// (8891); this uses DeskThing's own copy of adb, so nothing else has to be installed.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
const platformDir = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';

/** Where adb may be, best first: an explicit override, DeskThing's bundled copy, then the PATH. */
export function adbCandidates(env = process.env, resourcesPath = process.resourcesPath) {
  const list = [];
  if (env.THINGPANEL_ADB) list.push(env.THINGPANEL_ADB);
  if (resourcesPath) list.push(path.join(resourcesPath, platformDir, exe));
  if (process.platform === 'darwin') list.push(`/Applications/DeskThing.app/Contents/Resources/mac/${exe}`);
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    list.push(path.join(local, 'Programs', 'deskthing', 'resources', 'win', exe));
    list.push(path.join(local, 'Programs', 'DeskThing', 'resources', 'win', exe));
  }
  if (process.platform === 'linux') list.push('/opt/DeskThing/resources/linux/adb');
  return list;
}

export function findAdb(env = process.env, resourcesPath = process.resourcesPath) {
  for (const p of adbCandidates(env, resourcesPath)) {
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return exe; // the PATH
}

/** `adb devices` output → ids of devices that are online ("device" state). */
export function parseDevices(out) {
  return out.split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 2 && p[1] === 'device' && p[0] !== 'List')
    .map((p) => p[0]);
}

/**
 * A TZif file for the device's /etc/localtime. The Car Thing's Chromium has no Intl, so local time comes from the C
 * library, which needs a real zone file, and the device ships none. Uses this computer's own zone file when there is
 * one (macOS, Linux), else a fixed-offset zone for the current offset (Windows; the periodic re-sync follows DST).
 */
export function zoneFile(now = new Date(), hostZone = '/etc/localtime') {
  try {
    const buf = fs.readFileSync(fs.realpathSync(hostZone));
    if (buf.subarray(0, 4).toString('latin1') === 'TZif') return buf;
  } catch { /* no host zone file */ }
  return fixedZone(-now.getTimezoneOffset() * 60);
}

/** A version-1 TZif with no transitions and one local time type: `utoff` seconds east of UTC. */
export function fixedZone(utoff) {
  const h = Math.trunc(Math.abs(utoff) / 3600), m = Math.round((Math.abs(utoff) % 3600) / 60);
  const abbr = Buffer.from(`${utoff < 0 ? '-' : '+'}${String(h).padStart(2, '0')}${m ? String(m).padStart(2, '0') : ''}\0`, 'latin1');
  const head = Buffer.alloc(44);
  head.write('TZif', 0, 'latin1'); // version 0 (byte 4), 15 reserved bytes
  head.writeUInt32BE(1, 20 + 16); // typecnt
  head.writeUInt32BE(abbr.length, 20 + 20); // charcnt
  const type = Buffer.alloc(6);
  type.writeInt32BE(utoff, 0); // utoff, isdst 0, abbrind 0
  return Buffer.concat([head, type, abbr]);
}

/** `date -s` argument (UTC) for busybox on the device. */
export const utcStamp = (d = new Date()) => d.toISOString().slice(0, 19).replace('T', ' ');

const run = (adb, args) => new Promise((resolve, reject) => {
  execFile(adb, args, { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(String(stdout))));
});

/**
 * Checks every few seconds that each connected device forwards `port` to this computer, and adds the forward when
 * a device is (re)connected. Returns a stop function.
 */
export function keepReverse(port, { log = console.log, every = 5000, refresh = 30000, clockEvery = 600000, adb = findAdb() } = {}) {
  let stopped = false;
  let timer = 0;
  const ready = new Map(); // device id → when its forward was last (re)applied
  const clocked = new Map(); // device id → when its clock was last set

  /** Sets the device's clock and time zone from this computer (it has no clock of its own and boots in 2015). */
  async function syncClock(id) {
    const tmp = path.join(os.tmpdir(), `thingpanel-zone-${process.pid}`);
    fs.writeFileSync(tmp, zoneFile());
    try {
      await run(adb, ['-s', id, 'push', tmp, '/etc/localtime.thingpanel']);
      await run(adb, ['-s', id, 'shell', `rm -f /etc/localtime && mv /etc/localtime.thingpanel /etc/localtime && date -u -s '${utcStamp()}'`]);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  let warned = false;

  async function pass() {
    try {
      const ids = parseDevices(await run(adb, ['devices']));
      for (const id of [...ready.keys()]) if (!ids.includes(id)) { ready.delete(id); clocked.delete(id); }
      for (const id of ids) {
        // `adb reverse --list` crashes adbd on the Car Thing's firmware (protocol fault, then the device drops off
        // USB), so the forward is re-applied now and then (it is idempotent) instead of asking what is there. That
        // also restores it after the adb server restarts, which drops every forward.
        const last = ready.get(id);
        if (last && Date.now() - last < refresh) continue;
        await run(adb, ['-s', id, 'reverse', `tcp:${port}`, `tcp:${port}`]);
        if (!last) log(`USB: ${id} now reaches the panel on port ${port}`);
        ready.set(id, Date.now());
      }
      for (const id of ids) {
        const last = clocked.get(id);
        if (last && Date.now() - last < clockEvery) continue;
        clocked.set(id, Date.now());
        await syncClock(id).then(() => { if (!last) log(`Clock: ${id} set to this computer's time`); },
          (e) => log(`Clock: could not set ${id}'s time (${e.message})`));
      }
      warned = false;
    } catch (e) {
      if (!warned) log(`USB forward not set up yet (${e.message}). adb: ${adb}`);
      warned = true;
    }
    if (!stopped) timer = setTimeout(pass, every);
  }
  pass();
  return () => { stopped = true; clearTimeout(timer); };
}
