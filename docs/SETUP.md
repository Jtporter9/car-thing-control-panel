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

- Windows needs a USB driver for flashing (WinUSB); DeskThing's flasher walks you through it. On a Mac the driver step doesn't apply: use Force Completion.
- Mac with Apple Silicon: the flasher needs Apple Silicon Homebrew's libusb (`/opt/homebrew/bin/brew install libusb`). Without it, Start Flash does nothing and the log stops at "Initializing flash process...".
- Flashing replaces the Car Thing's software. Back it up first if you might want to go back (superbird-tool can make a full dump).

After the flash, the Car Thing shows DeskThing and the desktop app lists it under **Clients**.

## 3. Install the ThingPanel agent

It collects your computer's stats, Claude usage, media and so on. Download it from the [latest release](https://github.com/Jtporter9/car-thing-control-panel/releases/latest) (sign in to GitHub first: the repo is private):

| Computer | Download | Then, in the unzipped folder |
| --- | --- | --- |
| Mac with Apple Silicon | `ThingPanelAgent-<version>-osx-arm64.zip` | Terminal: `bash install.sh` |
| Intel Mac | `ThingPanelAgent-<version>-osx-x64.zip` | Terminal: `bash install.sh` |
| Windows | `ThingPanelAgent-<version>-win-x64.zip` | right-click `install.ps1` › Run with PowerShell |

The installer copies the agent to its own folder, starts it, and starts it again at every login (`--no-autostart` / `-NoAutostart` to skip that; `--uninstall` / `-Uninstall` to undo it). Settings: http://127.0.0.1:8765.

- Mac: the installer clears the "downloaded from the internet" mark, so macOS doesn't block the unsigned agent.
- Windows: if SmartScreen warns about the agent, choose More info › Run anyway. The tray icon has "Start with Windows".
- From source instead (needs the .NET 10 SDK): `dotnet run --project agent/ThingPanel.Agent -f net10.0`.

### Claude plan limits (5-hour and weekly rings)

Claude Code shares these only with its status line, so the agent gets them through one. Add this to `~/.claude/settings.json` (`%USERPROFILE%\.claude\settings.json` on Windows):

```json
"statusLine": {
  "type": "command",
  "command": "curl -sf --max-time 2 -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:8765/api/claude/statusline || echo 'Claude Code'"
}
```

Then use Claude Code in a terminal (signed in with your Claude subscription: `claude`, option 1). After its first reply the status line shows e.g. `Opus 5.5 · 5h 18% (4h 27m) · 7d 35% (5d 17h)` and the rings fill. They keep the last values while no session is open. Spend and token figures don't need any of this: the agent reads them from Claude Code's logs.

## 4. Install the ThingPanel app in DeskThing

Download `thingpanel-v<version>.zip` from the same release (or build it: `node deskthing/package.mjs` writes it to `dist/`). In DeskThing: **Downloads › Add App › Upload Local File** and pick the zip.

On the Car Thing, open **ThingPanel** from DeskThing's app list. It shows "Connecting to your computer…" and then the panel.

DeskThing's mini player ("Loading Song Name") covers the bottom of the screen by default. Turn it off in the Car Thing's DeskThing settings (Mini Player: hidden) so the panel gets the whole screen.

## How it works

- The app's computer side starts the bridge on `127.0.0.1:8770` and keeps a USB port forward (`adb reverse tcp:8770 tcp:8770`) to every connected Car Thing, using DeskThing's own copy of adb.
- The Car Thing side is one page that opens `http://localhost:8770/`, which is the panel.
- The panel takes keyboard focus, so the knob and buttons go to ThingPanel rather than DeskThing's own button mapping.
- Car Thing mode is on (no blur, shadows or animations; web data through the agent).
- The Car Thing has no clock of its own (it boots in 2015), so the app sets its time and time zone from the computer over USB when it connects and every 10 minutes.
- The Car Thing's browser is Chromium 69 (2018), built without `Intl`. The package carries a copy of the panel lowered for it (`deskthing/legacy.mjs`: esbuild for the JavaScript; container units, container queries and `min()`/`clamp()` turned into CSS variables), and the bridge's shim fills those in from measured sizes, turns flex gaps into margins, and formats dates without `Intl`.

## Settings

The app reads environment variables when DeskThing starts it (same as the bridge CLI): `THINGPANEL_AGENT`, `THINGPANEL_KNOB` (`volume`, `pages` or `focus`; with `volume` the knob turns pages when the computer can't set its volume, e.g. sound going to a monitor's speakers), `THINGPANEL_MACROS` (shortcut ids for buttons 1–4), `THINGPANEL_LITE=0` (full effects), `THINGPANEL_HUD=1` (frame-rate / memory readout), `THINGPANEL_ADB` (path to adb).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Stuck on "Waiting for the computer…" | Is the ThingPanel app running in DeskThing (Apps)? Its log should say "USB: … now reaches the panel". |
| Panel shows offline | Is the agent running? http://127.0.0.1:8765 should load. |
| Buttons do DeskThing things instead of ThingPanel things | Tap the panel once to give it focus, then tell us: the automatic focus may not work on the device. |
| "Port 8770 is taken" in the log | The standalone bridge is running too. Stop it; DeskThing runs it now. |
| The Car Thing drops off USB a few seconds after connecting | Don't run `adb reverse --list` against it: that crashes its adb and takes the USB connection down. Replug it. |
| Not listed in `adb devices` although it's plugged in | Restart adb: `/Applications/DeskThing.app/Contents/Resources/mac/adb kill-server`, then Refresh in DeskThing. |

## Without DeskThing

The bridge also runs on its own (`node bridge/bin/thingpanel-bridge.js`), for testing in a browser at http://127.0.0.1:8770/test or for a Car Thing reached some other way.
