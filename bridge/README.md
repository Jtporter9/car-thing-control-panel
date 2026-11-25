# ThingPanel bridge

Runs on the computer the Car Thing is plugged into (Windows or macOS, Node 18.17+, no dependencies). It:

- serves `panel/` to the Car Thing's kiosk browser
- forwards the panel's `/agent/*` calls to the ThingPanel agent, with the headers the agent expects
- relays the agent's live stream so the panel updates without polling
- injects `public/shim.js`, which stands in for the old Android shell and maps the knob and buttons

## Run

```bash
node bridge/bin/thingpanel-bridge.js
```

Then open `http://<this computer>:8770/` on the Car Thing. The kiosk reaches the host at `192.168.7.1` over USB, so the URL is usually `http://192.168.7.1:8770/`.

On a desktop, `http://127.0.0.1:8770/test` shows the panel at 800×480 with a fake knob and buttons.

No agent handy? Use the mock:

```bash
node bridge/dev/mock-agent.js
```

```bash
node bridge/bin/thingpanel-bridge.js --agent http://127.0.0.1:18765
```

## Controls

| Car Thing | Browser sees | Does |
| --- | --- | --- |
| Knob turn | wheel (deltaX or deltaY) | Volume. While something is highlighted, it moves the highlight; on a grabbed slider, it changes the value. |
| Knob press | Enter | Highlights the first control, then activates the highlighted one (a slider is grabbed; press again to let go). |
| Back | Escape | Leaves the highlight, otherwise goes one page back. Hold it for home. |
| 1–4 | keys 1–4 | Runs shortcuts 1–4 (`--macros`, or the first four shortcuts in the agent's settings). With no shortcuts, jumps to pages 1–4. |
| m | key m | Next page |

`--knob focus` makes turning move the highlight straight away, instead of changing the volume.

Touch still works. A tap clears the highlight.

## Car Thing mode

On by default. The Car Thing has a slow GPU and 512 MB, so the bridge tells the panel to:

- drop blur, shadows, glows, animations and transitions (status colours stay)
- tick clocks and timers once a second instead of four times
- update only the page on screen (the neighbours are built, so swipes are instant, and catch up when shown)
- fetch weather, air quality, rates and news through the agent, so the Car Thing needs no internet of its own

`--full` turns it off. `--hud` shows frame rate, JavaScript memory, element count and the longest stall in the corner. The test page has switches for both, and `?lite=0` / `?hud=1` in the panel URL override them for one load.

## Options

Run `--help` for the full list. Each option can also be set as an environment variable `THINGPANEL_<NAME>`.

| Option | Default | |
| --- | --- | --- |
| `--port` | `8770` | |
| `--host` | `0.0.0.0` | |
| `--agent` | `http://127.0.0.1:8765` | the agent on this computer |
| `--allow` | `loopback,192.168.7.0/24` | clients that may connect: this computer and the Car Thing over USB |
| `--knob` | `volume` | `volume` or `focus` |
| `--macros` | first four shortcuts | shortcut ids for buttons 1–4, comma separated |
| `--full` | off | turn off Car Thing mode |
| `--hud` | off | frame-rate / memory readout on the panel |

### Agent on another computer

Turn on Wi-Fi access in the agent settings on that computer, then run this there:

```bash
node bridge/bin/thingpanel-bridge.js --print-pairing
```

It prints the `--agent https://…:8766 --token … --fingerprint …` flags to use on the bridge's computer. The bridge pins the agent's certificate by fingerprint, and sends nothing (not even the token) to a server whose certificate doesn't match.

## Security

- Only clients on the `--allow` list are served.
- `Host` must be an IP address or `localhost`, which blocks DNS rebinding.
- Cross-site browser requests are refused.
- `/agent/*` calls need the panel's `X-ThingPanel-Panel` header. The only exceptions are read-only image GETs.
- `Origin`, `Referer`, cookies and `Sec-Fetch-*` headers never reach the agent.

## Test

```bash
cd bridge && npm test
```
