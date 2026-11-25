# Car Thing Control Panel (ThingPanel)

A desk control panel that runs on a Spotify Car Thing, driven by its knob and physical buttons, and works with both a Windows PC and a Mac.

## Layout

| Path | What it is |
| --- | --- |
| `panel/` | The panel UI: plain HTML/JS (`index.html`, `main.js`, `registry.js`, `widgets/`). Runs in a Chromium kiosk on the Car Thing. |
| `agent/ThingPanel.Agent/` | The .NET 10 desktop agent. Feeds the panel live data and runs actions. Settings UI at http://127.0.0.1:8765. |
| `agent/ThingPanel.Agent.Tests/` | xUnit tests for the agent. |
| `bridge/` | Node host bridge: serves `panel/`, proxies `/agent/*` to the agent, maps the knob and buttons. See [bridge/README.md](bridge/README.md). |
| `deskthing/` | The DeskThing app: runs the bridge on the computer and forwards it to the Car Thing over USB. `node deskthing/package.mjs` builds the zip. |
| `docs/SETUP.md` | **Start here:** flashing the Car Thing and installing everything. |
| `docs/PLAN.md` | Design, hardware notes and next steps. |

## How it fits together

```
Car Thing (DeskThing) ──USB (adb reverse :8770)──▶ ThingPanel DeskThing app = Node bridge (PC or Mac) ──http──▶ ThingPanel agent :8765
```

The panel calls `/agent/*` with the `X-ThingPanel-Panel` header. The bridge forwards those calls to the agent and gives the panel a stand-in for the `window.Android` API it expects (haptics, brightness, battery, keys).

## Pages

Every widget is available; you choose which go on which page in the agent's settings (http://127.0.0.1:8765 › Pages). The editor previews the Car Thing's 800×480 screen.

- **Widgets per page:** 3 by default, up to 4 (Settings › Display › Widgets per page). The editor won't add past the limit, and the agent won't save a page over it.
- **Pages:** as many as you like. The panel only builds the page on screen and its two neighbours, so more pages don't cost memory.

Default lineup (all from templates, each 3 widgets or fewer):

| Page | Shows |
| --- | --- |
| Home | Clock with weather and status, now playing |
| Claude now | Claude Code spend and tokens today, burn rate, 5-hour and weekly limits |
| Claude history | Last 14 days, spend by model, token mix |
| Claude Code | Live sessions, projects this week, today's token mix |
| CPU & GPU | CPU and GPU load, history chart |
| Memory & network | RAM, network, network history |
| Sensors | CPU and GPU temperature, ping |
| Machine | Host, OS, CPU, GPU, uptime, load, swap, processes, disks, IP; memory and disks; top apps |
| Shortcuts, Music | |

More templates in the editor's "New page": GPU detail, Gauges, Status, Codex & apps, Planner, Daily, Ambient, Automation and others.

Claude Code usage is read from this computer's own logs (`~/.claude/projects`), nothing leaves the machine. Cost is an estimate at API list prices: on a Pro or Max plan it shows how much you used, not what you pay. The limits come from the same endpoint as Claude Code's `/usage`.

## Run the bridge

Needs Node 18.17+.

```bash
node bridge/bin/thingpanel-bridge.js
```

Test bench (fake knob and buttons at 800×480): http://127.0.0.1:8770/test

## Build the agent

Needs the .NET 10 SDK.

```bash
dotnet build agent/ThingPanel.Agent -f net10.0
```

```bash
dotnet test agent/ThingPanel.Agent.Tests
```

Self-contained builds: `dotnet publish agent/ThingPanel.Agent -f net10.0 -r osx-arm64` (or `win-x64`, `linux-x64`).

## License

MIT. See [LICENSE](LICENSE).
