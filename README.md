# Car Thing Control Panel (ThingPanel)

A desk control panel that runs on a Spotify Car Thing, driven by its knob and physical buttons, and works with both a Windows PC and a Mac.

Spotify discontinued the Car Thing at the end of 2024. It's still a great little device: an 800×480 touchscreen, a satisfying knob and four buttons. This project, and the community work it builds on, gives it a second life on your desk. See [Credits](#credits).

> **Status (December 2026): not in active development.** The last release is [v0.1.4](https://github.com/Jtporter9/car-thing-control-panel/releases/tag/v0.1.4). On my Mac, the Car Thing kept dropping its USB connection after the macOS 27.2.1 update, and I didn't find the cause. I now use mine as a [homelab status screen](https://github.com/Jtporter9/carthing-homelab-status) instead.

![Home page: clock, weather and now playing](docs/screenshots/home.png)

## Screenshots

| | |
| --- | --- |
| **Claude now**<br>![Spend today, 5-hour and weekly limits](docs/screenshots/claude-now.png) | **Claude history**<br>![Last 14 days, spend by model, token mix](docs/screenshots/claude-history.png) |
| **Claude Code**<br>![Live sessions, projects and tokens](docs/screenshots/claude-code.png) | **CPU & GPU**<br>![CPU and GPU load with history](docs/screenshots/cpu-gpu.png) |
| **Memory & network**<br>![RAM and network with history](docs/screenshots/memory-network.png) | **Sensors**<br>![CPU and GPU temperature, ping](docs/screenshots/sensors.png) |

*Taken in a browser at the Car Thing's 800×480 layout, with made-up demo data.*

## Install

You need a Car Thing, a USB data cable and a computer (Windows, or a Mac with Apple Silicon or Intel).

1. Install [DeskThing](https://deskthing.app) and use it to flash the Car Thing. This replaces the Car Thing's software.
2. Download the ThingPanel agent for your computer from the [latest release](https://github.com/Jtporter9/car-thing-control-panel/releases/latest) and run its installer.
3. In DeskThing, add `thingpanel-v<version>.zip` from the same release, then open ThingPanel on the Car Thing.

[docs/SETUP.md](docs/SETUP.md) has the full steps, the Claude limits setup and troubleshooting.

## Controls

| Car Thing | Does |
| --- | --- |
| Knob turn | Volume. While something is highlighted, moves the highlight or changes a grabbed slider |
| Knob press | Highlights the first control, then activates the highlighted one |
| Back | Leaves the highlight, otherwise one page back. Hold for home |
| Buttons 1–4 | Your first four shortcuts, or pages 1–4 if you have none |
| `m` button | Next page |

Touch works too.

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

## The bridge

The bridge runs inside the ThingPanel app in DeskThing, so there's nothing to start yourself. While it's running, http://127.0.0.1:8770/test on the same computer is a test bench: the panel at 800×480 with a fake knob and buttons.

Bridge tests (Node 18.17+):

```bash
cd bridge && npm test
```

## Build the agent

Needs the .NET 10 SDK.

```bash
dotnet build agent/ThingPanel.Agent -f net10.0
```

```bash
dotnet test agent/ThingPanel.Agent.Tests
```

Self-contained builds: `dotnet publish agent/ThingPanel.Agent -f net10.0 -r osx-arm64 --self-contained true` (or `osx-x64`, `linux-x64`). On Windows, use `-f net10.0-windows10.0.19041.0 -r win-x64`.

## Credits

- **Spotify Car Thing**: the hardware all of this runs on. Thanks to Spotify for designing and building such a nice little device. ThingPanel is not affiliated with or endorsed by Spotify; "Spotify" and "Car Thing" are trademarks of Spotify AB.
- **[DeskThing](https://github.com/ItsRiprod/DeskThing)** by Riprod ([deskthing.app](https://deskthing.app)): flashes the Car Thing, keeps it connected over USB and hosts ThingPanel as an app. Its [client](https://github.com/ItsRiprod/DeskThing-Client) is what runs on the device.
- **[FlashThing](https://github.com/JoeyEamigh/flashthing)** by Joey Eamigh: the flasher DeskThing uses to install new software on the Car Thing.
- **[superbird-tool](https://github.com/bishopdynamics/superbird-tool)** by bishopdynamics: the original tooling for backing up and flashing the Car Thing (codename "superbird"), and much of what the community knows about it.
- **[PhoneBox](https://github.com/ersinkoc/phonebox)** by Ersin Koç: the panel UI and the .NET agent started as PhoneBox v0.9.9 (MIT), a desk panel for old Android phones.
- **[esbuild](https://esbuild.github.io/)**: lowers the panel's JavaScript and CSS for the Car Thing's Chromium 69.
- Everyone in the Car Thing hacking community who reverse-engineered, documented and kept these devices out of landfill.

## License

MIT. See [LICENSE](LICENSE). PhoneBox, DeskThing, FlashThing and superbird-tool keep their own licenses.
