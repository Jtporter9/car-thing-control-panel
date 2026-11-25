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

/** `adb reverse --list` output → true when tcp:<port> is already forwarded. */
export function hasReverse(out, port) {
  return out.split(/\r?\n/).some((l) => l.includes(`tcp:${port} tcp:${port}`));
}

const run = (adb, args) => new Promise((resolve, reject) => {
  execFile(adb, args, { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(String(stdout))));
});

/**
 * Checks every few seconds that each connected device forwards `port` to this computer, and adds the forward when
 * a device is (re)connected. Returns a stop function.
 */
export function keepReverse(port, { log = console.log, every = 5000, adb = findAdb() } = {}) {
  let stopped = false;
  let timer = 0;
  const ready = new Set();
  let warned = false;

  async function pass() {
    try {
      const ids = parseDevices(await run(adb, ['devices']));
      for (const id of [...ready]) if (!ids.includes(id)) ready.delete(id);
      for (const id of ids) {
        const list = await run(adb, ['-s', id, 'reverse', '--list']).catch(() => '');
        if (hasReverse(list, port)) { ready.add(id); continue; }
        await run(adb, ['-s', id, 'reverse', `tcp:${port}`, `tcp:${port}`]);
        ready.add(id);
        log(`USB: ${id} now reaches the panel on port ${port}`);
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
