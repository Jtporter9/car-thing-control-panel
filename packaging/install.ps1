# ThingPanel agent installer for Windows. Run it from the unzipped download (right-click › Run with PowerShell):
#
#   .\install.ps1                  # install, start now and at every login
#   .\install.ps1 -NoAutostart     # install and start now only
#   .\install.ps1 -Uninstall       # stop it and remove the login item (settings are kept)
#
# Settings afterwards: http://127.0.0.1:8765 (or the tray icon).
param([switch]$NoAutostart, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'ThingPanel.lnk'

function Stop-Agent {
  Get-Process ThingPanelAgent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
}

if ($Uninstall) {
  Stop-Agent
  Remove-Item $startup -ErrorAction SilentlyContinue
  Write-Host 'ThingPanel agent stopped and removed from login. Settings and the installed copy are kept.'
  exit 0
}

$exe = Join-Path $here 'ThingPanelAgent.exe'
if (-not (Test-Path $exe)) { throw 'Run this from the unzipped ThingPanelAgent folder.' }
# files from the web carry a "downloaded" mark; SmartScreen would ask about each one
Get-ChildItem $here -Recurse | Unblock-File -ErrorAction SilentlyContinue

$app = Join-Path $env:LOCALAPPDATA 'ThingPanel\app'   # AppPaths.InstallDir
Write-Host "==> Stopping a running agent"
Stop-Agent
Write-Host "==> Installing to $app"
New-Item -ItemType Directory -Force $app | Out-Null
Copy-Item (Join-Path $here '*') $app -Recurse -Force
$installed = Join-Path $app 'ThingPanelAgent.exe'

if (-not $NoAutostart) {
  Write-Host '==> Starting it at every login (Startup folder; the tray menu can turn this off)'
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut($startup)
  $lnk.TargetPath = $installed
  $lnk.WorkingDirectory = $app
  $lnk.Save()
}

Write-Host '==> Starting it now'
Start-Process $installed -WorkingDirectory $app
foreach ($i in 1..30) {
  try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8765/api/info -TimeoutSec 2 | Out-Null; $ok = $true; break } catch { Start-Sleep -Milliseconds 500 }
}
if ($ok) { Write-Host 'ThingPanel agent is running. Settings: http://127.0.0.1:8765' }
else { Write-Warning "The agent did not answer yet. Its log is next to its settings in $env:LOCALAPPDATA\ThingPanel" }
