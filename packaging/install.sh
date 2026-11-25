#!/usr/bin/env bash
# ThingPanel agent installer for macOS and Linux. Run it from the unzipped download:
#
#   ./install.sh                  # install, start now and at every login
#   ./install.sh --no-autostart   # install and start now only
#   ./install.sh --uninstall      # stop it and remove the login item (settings are kept)
#
# Settings afterwards: http://127.0.0.1:8765
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
autostart=1; uninstall=0
for a in "$@"; do
  case "$a" in
    --no-autostart) autostart=0 ;;
    --uninstall) uninstall=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

case "$(uname -s)" in
  Darwin) os=mac ;;
  Linux) os=linux ;;
  *) echo "On Windows, run install.ps1 instead." >&2; exit 1 ;;
esac

label="io.github.jtporter9.thingpanel"
plist="$HOME/Library/LaunchAgents/$label.plist"
unit="$HOME/.config/systemd/user/thingpanel.service"

stop_running() {
  if [ "$os" = mac ]; then launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || launchctl unload "$plist" 2>/dev/null || true; fi
  if [ "$os" = linux ] && command -v systemctl >/dev/null; then systemctl --user stop thingpanel.service 2>/dev/null || true; fi
  pkill -x ThingPanelAgent 2>/dev/null || true
  sleep 0.5
}

if [ "$uninstall" = 1 ]; then
  stop_running
  rm -f "$plist"
  if [ -f "$unit" ]; then systemctl --user disable thingpanel.service 2>/dev/null || true; rm -f "$unit"; fi
  echo "ThingPanel agent stopped and removed from login. Settings and the installed copy are kept."
  exit 0
fi

[ -f "$here/ThingPanelAgent" ] || { echo "Run this from the unzipped ThingPanelAgent folder." >&2; exit 1; }

# a download from the web is quarantined; macOS would refuse to start it
if [ "$os" = mac ]; then xattr -dr com.apple.quarantine "$here" 2>/dev/null || true; fi
chmod +x "$here/ThingPanelAgent"
app="$("$here/ThingPanelAgent" --print-install-dir)"

echo "==> Stopping a running agent"
stop_running

echo "==> Installing to $app"
mkdir -p "$app"
cp -R "$here/." "$app/"
chmod +x "$app/ThingPanelAgent"
if [ "$os" = mac ]; then
  xattr -dr com.apple.quarantine "$app" 2>/dev/null || true
  codesign --force --sign - "$app/ThingPanelAgent" >/dev/null 2>&1 || true
fi

if [ "$autostart" = 1 ] && [ "$os" = mac ]; then
  echo "==> Starting it now and at every login (launchd)"
  mkdir -p "$(dirname "$plist")"
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$app/ThingPanelAgent</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>
EOF
  launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null || launchctl load "$plist"
elif [ "$autostart" = 1 ] && command -v systemctl >/dev/null; then
  echo "==> Starting it now and at every login (systemd user service)"
  mkdir -p "$(dirname "$unit")"
  cat > "$unit" <<EOF
[Unit]
Description=ThingPanel agent (feeds the Car Thing control panel)
After=graphical-session.target

[Service]
ExecStart=$app/ThingPanelAgent
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now thingpanel.service
else
  echo "==> Starting it now"
  nohup "$app/ThingPanelAgent" >/dev/null 2>&1 &
fi

for _ in $(seq 1 30); do
  curl -fs -o /dev/null http://127.0.0.1:8765/api/info 2>/dev/null && break
  sleep 0.5
done
if curl -fs -o /dev/null http://127.0.0.1:8765/api/info 2>/dev/null; then
  echo "ThingPanel agent is running. Settings: http://127.0.0.1:8765"
  if [ "$os" = mac ]; then open http://127.0.0.1:8765 2>/dev/null || true; fi
else
  echo "The agent did not answer yet. Its log: $(dirname "$app")/agent.log" >&2
fi
