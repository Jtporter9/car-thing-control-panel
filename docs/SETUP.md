# Setup: Car Thing over USB with DeskThing

The Car Thing plugs straight into your Mac or PC with a USB cable. DeskThing (a free desktop app) flashes the Car Thing and manages the USB connection; ThingPanel runs as a DeskThing app. Move the cable to the other computer to switch.

```
Car Thing ──USB (adb)──▶ DeskThing on your computer
                            └─ ThingPanel app: bridge on 127.0.0.1:8770 ──▶ ThingPanel agent on 127.0.0.1:8765
```

## What you need

- The Car Thing and a USB-C data cable (connect it directly, not through a hub).
- On each computer: DeskThing, the ThingPanel agent, and the ThingPanel DeskThing app.

## 1. Install DeskThing

Download it from https://deskthing.app (Mac Apple Silicon or Intel, Windows, Linux) and open it.

## 2. Flash the Car Thing (once)

In DeskThing: **Client Connections › Add Device › Flash** and follow the steps. It asks you to hold buttons **1 and 4** while plugging in the cable, which puts the Car Thing in USB burn mode.

- Windows needs a USB driver for flashing (WinUSB); DeskThing's flasher walks you through it.
- Flashing replaces the Car Thing's software. Back it up first if you might want to go back (superbird-tool can make a full dump).

After the flash, the Car Thing shows DeskThing and the desktop app lists it under **Clients**.

## 3. Run the ThingPanel agent

It collects your computer's stats, Claude usage, media and so on. Settings: http://127.0.0.1:8765.

For now it is built from source (needs the .NET 10 SDK):

```bash
dotnet run --project agent/ThingPanel.Agent -f net10.0
```

Ready-to-run downloads are planned.

## 4. Install the ThingPanel app in DeskThing

Build the app (or download `thingpanel-deskthing-app` from the latest CI run):

```bash
node deskthing/package.mjs
```

That writes `dist/thingpanel-v0.1.0.zip`. In DeskThing: **Downloads › Add App › Upload Local File** and pick the zip.

On the Car Thing, open **ThingPanel** from DeskThing's app list. It shows "Connecting to your computer…" and then the panel.

## How it works

- The app's computer side starts the bridge on `127.0.0.1:8770` and keeps a USB port forward (`adb reverse tcp:8770 tcp:8770`) to every connected Car Thing, using DeskThing's own copy of adb.
- The Car Thing side is one page that opens `http://localhost:8770/`, which is the panel.
- The panel takes keyboard focus, so the knob and buttons go to ThingPanel rather than DeskThing's own button mapping.
- Car Thing mode is on (no blur, shadows or animations; web data through the agent).

## Settings

The app reads environment variables when DeskThing starts it (same as the bridge CLI): `THINGPANEL_AGENT`, `THINGPANEL_KNOB` (`volume` or `focus`), `THINGPANEL_MACROS` (shortcut ids for buttons 1–4), `THINGPANEL_LITE=0` (full effects), `THINGPANEL_HUD=1` (frame-rate / memory readout), `THINGPANEL_ADB` (path to adb).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Stuck on "Waiting for the computer…" | Is the ThingPanel app running in DeskThing (Apps)? Its log should say "USB: … now reaches the panel". |
| Panel shows offline | Is the agent running? http://127.0.0.1:8765 should load. |
| Buttons do DeskThing things instead of ThingPanel things | Tap the panel once to give it focus, then tell us: the automatic focus may not work on the device. |
| "Port 8770 is taken" in the log | The standalone bridge is running too. Stop it; DeskThing runs it now. |

## Without DeskThing

The bridge also runs on its own (`node bridge/bin/thingpanel-bridge.js`), for testing in a browser at http://127.0.0.1:8770/test or for a Car Thing reached some other way.
