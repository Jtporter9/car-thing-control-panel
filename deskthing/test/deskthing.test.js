import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseDevices, hasReverse, adbCandidates } from '../server/adb.mjs';
import { packageFiles, zip, build } from '../package.mjs';

test('adb device list: only online devices', () => {
  const out = 'List of devices attached\n8551000000000000\tdevice\nabc\toffline\nxyz\tunauthorized\n\n';
  assert.deepEqual(parseDevices(out), ['8551000000000000']);
  assert.deepEqual(parseDevices('List of devices attached\r\n\r\n'), []);
});

test('adb reverse list: finds the forward', () => {
  assert.ok(hasReverse('host-19 tcp:8891 tcp:8891\nhost-19 tcp:8770 tcp:8770\n', 8770));
  assert.ok(!hasReverse('host-19 tcp:8891 tcp:8891\n', 8770));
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

test('the package has what DeskThing needs', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-dt-'));
  try {
    const { out: file } = build(out);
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
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
