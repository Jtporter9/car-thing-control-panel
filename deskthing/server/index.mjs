// ThingPanel's DeskThing app, the part that runs on the computer (DeskThing starts it as a worker).
// It starts the ThingPanel bridge on 127.0.0.1:8770 and keeps a USB forward (adb reverse) of that port to the
// Car Thing. The Car Thing side (client/index.html) then opens http://localhost:8770/, which is the panel.
//
// Settings come from environment variables (same names as the bridge CLI): THINGPANEL_AGENT, THINGPANEL_KNOB,
// THINGPANEL_MACROS, THINGPANEL_LITE=0, THINGPANEL_HUD=1, THINGPANEL_ADB.
import { createBridge, VERSION } from './bridge/src/server.js';
import { keepReverse } from './adb.mjs';

const PORT = 8770;
const env = process.env;
const log = (m) => console.log(`[ThingPanel] ${m}`);
const list = (s) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);

let bridge;
try {
  bridge = createBridge({
    agentUrl: env.THINGPANEL_AGENT || 'http://127.0.0.1:8765',
    token: env.THINGPANEL_TOKEN,
    fingerprint: env.THINGPANEL_FINGERPRINT,
    // adb reverse delivers the Car Thing's connections from this computer itself
    allow: ['loopback'],
    input: { knob: ['focus', 'pages'].includes(env.THINGPANEL_KNOB) ? env.THINGPANEL_KNOB : 'volume', macros: list(env.THINGPANEL_MACROS) },
    lite: env.THINGPANEL_LITE !== '0',
    hud: env.THINGPANEL_HUD === '1',
    deviceId: 'carthing-deskthing',
    log,
  });
} catch (e) {
  log(`Could not start: ${e.message}`);
  throw e;
}

bridge.server.on('error', (e) => log(e.code === 'EADDRINUSE'
  ? `Port ${PORT} is taken. Is the standalone bridge (node bridge/bin/thingpanel-bridge.js) running too? Stop it; DeskThing runs it now.`
  : `Bridge error: ${e.message}`));

bridge.server.listen(PORT, '127.0.0.1', async () => {
  log(`Bridge ${VERSION} on http://127.0.0.1:${PORT}/ (${bridge.lite ? 'Car Thing mode' : 'full effects'})`);
  try {
    await bridge.agent.json('GET', '/api/info');
    log('ThingPanel agent is reachable');
  } catch (e) {
    log(`ThingPanel agent not reachable yet (${e.message}). Start it; the panel shows offline until then.`);
  }
});

const stopUsb = keepReverse(PORT, { log });

const shutdown = () => {
  stopUsb();
  bridge.server.close();
  bridge.server.closeAllConnections?.();
};
process.on('SIGTERM', shutdown);
process.on('exit', shutdown);
