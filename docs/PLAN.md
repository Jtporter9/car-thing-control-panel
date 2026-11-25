# Plan

Goal: run the ThingPanel control panel on a Spotify Car Thing, driven by its knob and physical buttons, working with both a PC and a Mac.

## Approach

The Car Thing runs DeskThing's firmware and connects to the computer over USB (adb). ThingPanel is a DeskThing app: its computer side runs the Node bridge and forwards port 8770 over USB; its device side opens the panel from the bridge. (The Debian kiosk image was dropped: it needs a Raspberry Pi as USB host, and macOS has no driver for its USB networking.)

- Node for the bridge, because it has to run on both the PC and the Mac.
- Knob and buttons come first.
- Later, maybe: a DeskThing wrapper. Not planned: a from-scratch panel.

## What the bridge has to do

The panel was written for an Android WebView host. That host did only two things, so the bridge replaces both:

1. **Proxy `/agent/*`** to the agent. Same computer: http://127.0.0.1:8765 (Host must be 127.0.0.1, no foreign Origin). Another computer: https on port 8766 with a pinned certificate and a token; pairing gives the hosts, the token and the cert's SHA-256. The panel sends `X-ThingPanel-Panel: 1`.
2. **Stub `window.Android`** (haptics, brightness, battery, sensors and so on) so the panel runs in a plain browser.

The panel already flips pages on ArrowLeft/Right through `window.onAndroidKey('prev'|'next')` (`panel/main.js`, `window.onAndroidKey`), and slider widgets handle `wheel`.

## Car Thing inputs

| Device | Input | Codes |
| --- | --- | --- |
| `/dev/input/event0` | Buttons | keycodes 2–5 → 1–4, 50 → m, 28 → Enter (knob press), 1 → Esc (back) |
| `/dev/input/event1` | Knob | code 6, value +1 or −1 (−1 shows as 4294967295) |
| `/dev/input/event3` | Touchscreen | |

Proposed mapping:

- Knob: scroll / volume
- Knob press: activate
- Buttons 1–4: macros
- m: next page
- Back: previous page (hold: home)

## Hardware

- Amlogic S905D2, 512 MB RAM: keep 2–3 widgets per page.
- Screen: 800×480.
- Flashing: superbird-tool. Windows needs the Terbium driver.
- Boot modes: hold 4 = USB Burn Mode, hold 1 & 4 = USB Mode.

## Next steps

- [ ] Build and run the agent on one machine; confirm http://127.0.0.1:8765 loads.
- [x] Build the Node bridge (`bridge/`): serve `panel/`, proxy `/agent/*`, relay the live stream, stub `window.Android`.
- [x] Build the input shim plus a desktop test page that fakes the knob and keys at 800×480 (`/test`).
- [ ] Run the bridge against the real agent.
- [x] DeskThing app (`deskthing/`): bridge + adb reverse + redirect page; tested against a DeskThing stand-in.
- [ ] Flash with DeskThing, install the app, check focus/knob on the device with `THINGPANEL_HUD=1`.
- [x] Ready-to-run agent downloads (Actions › Release): self-contained agent for Mac arm64/x64, Windows, Linux, with installers; DeskThing app zip.
- [ ] Optional: on-device evdev daemon so the four macro buttons work globally.
- [ ] Strip agent features the Car Thing doesn't need (Android APK links, QR phone pairing, adb reverse) once the bridge works.
