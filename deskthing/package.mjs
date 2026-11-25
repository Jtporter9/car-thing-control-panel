#!/usr/bin/env node
// Builds the DeskThing app zip: dist/thingpanel-v<version>.zip
//
//   manifest.json            DeskThing reads it on install
//   icons/thingpanel.svg
//   client/index.html        shown on the Car Thing; opens the panel from the bridge
//   server/index.mjs         run by DeskThing on the computer: starts the bridge, keeps the USB forward
//   server/adb.mjs
//   server/bridge/...        the bridge (package.json, src/, public/)
//   server/panel/...         the panel itself, served by the bridge, lowered for the Car Thing's Chromium 69
//                            (legacy.mjs; needs esbuild: npm ci in deskthing/)
//
// A small zip writer (deflate via zlib) is below; esbuild is the one build-time dependency.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { buildLegacyPanel } from './legacy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/** [zip path, file on disk] for everything that goes in the package; `panelDir` is the (lowered) panel. */
export function packageFiles(panelDir = path.join(ROOT, 'panel')) {
  const files = [];
  const add = (zipPath, disk) => files.push([zipPath.split(path.sep).join('/'), disk]);
  const addDir = (zipDir, diskDir, skip = () => false) => {
    for (const name of fs.readdirSync(diskDir).sort()) {
      const disk = path.join(diskDir, name);
      if (skip(name, disk)) continue;
      if (fs.statSync(disk).isDirectory()) addDir(`${zipDir}/${name}`, disk, skip);
      else add(`${zipDir}/${name}`, disk);
    }
  };
  add('manifest.json', path.join(HERE, 'manifest.json'));
  addDir('icons', path.join(HERE, 'icons'));
  addDir('client', path.join(HERE, 'client'));
  add('server/index.mjs', path.join(HERE, 'server', 'index.mjs'));
  add('server/adb.mjs', path.join(HERE, 'server', 'adb.mjs'));
  add('server/bridge/package.json', path.join(ROOT, 'bridge', 'package.json'));
  addDir('server/bridge/src', path.join(ROOT, 'bridge', 'src'));
  addDir('server/bridge/public', path.join(ROOT, 'bridge', 'public'));
  addDir('server/panel', panelDir, (name) => name.startsWith('.'));
  add('LICENSE', path.join(ROOT, 'LICENSE'));
  return files;
}

// ------------------------------------------------------------------ minimal zip writer
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Writes a zip of [name, Buffer] entries (deflated). */
export function zip(entries, when = new Date()) {
  const { time, date } = dosTime(when);
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0x0800, 6);      // UTF-8 names
    local.writeUInt16LE(8, 8);           // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, deflated);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(date, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(deflated.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + deflated.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, end]);
}

export async function build(outDir = path.join(ROOT, 'dist')) {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'manifest.json'), 'utf8'));
  const panel = fs.mkdtempSync(path.join(os.tmpdir(), 'thingpanel-panel-'));
  try {
    await buildLegacyPanel(path.join(ROOT, 'panel'), panel);
    const entries = packageFiles(panel).map(([name, disk]) => [name, fs.readFileSync(disk)]);
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, `${manifest.id}-v${manifest.version}.zip`);
    fs.writeFileSync(out, zip(entries));
    return { out, count: entries.length };
  } finally { fs.rmSync(panel, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { out, count } = await build();
  console.log(`Built ${path.relative(process.cwd(), out)} (${count} files)`);
  console.log('Install it in DeskThing: Downloads › Add App › Upload Local File.');
}
