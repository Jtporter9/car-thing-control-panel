import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseDevices, adbCandidates, fixedZone, zoneFile, utcStamp } from '../server/adb.mjs';
import { packageFiles, zip, build } from '../package.mjs';

test('adb device list: only online devices', () => {
  const out = 'List of devices attached\n8551000000000000\tdevice\nabc\toffline\nxyz\tunauthorized\n\n';
  assert.deepEqual(parseDevices(out), ['8551000000000000']);
  assert.deepEqual(parseDevices('List of devices attached\r\n\r\n'), []);
});

test('clock: fixed-offset zone file and date stamp', () => {
  const z = fixedZone(-7 * 3600);
  assert.equal(z.subarray(0, 4).toString('latin1'), 'TZif');
  assert.equal(z.readUInt32BE(36), 1); // one local time type
  assert.equal(z.readInt32BE(44), -7 * 3600); // its UTC offset
  assert.equal(z.subarray(50).toString('latin1'), '-07\0');
  assert.equal(fixedZone(5.5 * 3600).subarray(50).toString('latin1'), '+0530\0');
  assert.equal(utcStamp(new Date(Date.UTC(2026, 10, 25, 21, 5, 9))), '2026-11-25 21:05:09');
  // without a host zone file, the current offset is used
  const fallback = zoneFile(new Date(), path.join(os.tmpdir(), 'no-such-zone-file'));
  assert.equal(fallback.readInt32BE(44), -new Date().getTimezoneOffset() * 60 || 0); // || 0: UTC gives -0
});

test('adb lookup: override first, then DeskThing\'s copy', () => {
  const c = adbCandidates({ THINGPANEL_ADB: '/x/adb' }, '/res');
  assert.equal(c[0], '/x/adb');
  assert.ok(c[1].startsWith(path.join('/res')));
});

/** Reads back a zip written by zip(): name → contents. */
function unzip(buf) {
  const files = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18), nameLen = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28);
    const name = buf.toString('utf8', i + 30, i + 30 + nameLen);
    const start = i + 30 + nameLen + extra;
    files[name] = zlib.inflateRawSync(buf.subarray(start, start + size));
    i = start + size;
  }
  return files;
}

test('zip round-trips', () => {
  const files = unzip(zip([['a.txt', Buffer.from('hello')], ['dir/b.json', Buffer.from('{"x":1}')]]));
  assert.equal(files['a.txt'].toString(), 'hello');
  assert.equal(files['dir/b.json'].toString(), '{"x":1}');
});

test('the package has what DeskThing needs', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-dt-'));
  try {
    const { out: file } = await build(out);
    const files = unzip(fs.readFileSync(file));
    const manifest = JSON.parse(files['manifest.json']);
    assert.equal(manifest.id, 'thingpanel');
    assert.ok(path.basename(file).startsWith(`thingpanel-v${manifest.version}`));
    // DeskThing serves client/ to the device and runs server/index.mjs as a worker
    for (const f of ['client/index.html', 'server/index.mjs', 'server/adb.mjs', 'server/bridge/package.json',
      'server/bridge/src/server.js', 'server/bridge/public/shim.js', 'server/panel/index.html', 'server/panel/main.js',
      'server/panel/widgets/usage.js', 'icons/thingpanel.svg', 'LICENSE']) assert.ok(files[f], `missing ${f}`);
    // the bridge's ESM files need its package.json ("type": "module") next to them
    assert.equal(JSON.parse(files['server/bridge/package.json']).type, 'module');
    assert.equal(Object.keys(files).length, packageFiles().length);
    // the panel is the copy lowered for Chromium 69: no optional chaining, container units turned into variables
    assert.ok(!/\?\.[a-zA-Z(\[]/.test(files['server/panel/main.js'].toString()));
    const css = files['server/panel/style.css'].toString();
    assert.ok(css.includes('--tp-fn:') && css.includes('var(--cqh)') && !css.includes('@container'));
    const rules = css.replace(/--tp-fn:"[^"]*"/, ''); // the shim's list of functions names units on purpose
    assert.ok(!/\d(cqh|cqw|cqmin)\b/.test(rules));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
