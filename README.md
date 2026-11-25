# Car Thing Control Panel (ThingPanel)

A desk control panel that runs on a Spotify Car Thing, driven by its knob and physical buttons, and works with both a Windows PC and a Mac.

## Layout

| Path | What it is |
| --- | --- |
| `panel/` | The panel UI: plain HTML/JS (`index.html`, `main.js`, `registry.js`, `widgets/`). Runs in a Chromium kiosk on the Car Thing. |
| `agent/ThingPanel.Agent/` | The .NET 10 desktop agent. Feeds the panel live data and runs actions. Settings UI at http://127.0.0.1:8765. |
| `agent/ThingPanel.Agent.Tests/` | xUnit tests for the agent. |
| `bridge/` | Node host bridge: serves `panel/`, proxies `/agent/*` to the agent, maps the knob and buttons. See [bridge/README.md](bridge/README.md). |
| `docs/PLAN.md` | Design, hardware notes and next steps. |

## How it fits together

```
Car Thing (Chromium kiosk) ──USB/Wi-Fi──▶ Node bridge (PC or Mac) ──http (same computer) or pinned TLS + token──▶ ThingPanel agent
```

The panel calls `/agent/*` with the `X-ThingPanel-Panel` header. The bridge forwards those calls to the agent and gives the panel a stand-in for the `window.Android` API it expects (haptics, brightness, battery, keys).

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
