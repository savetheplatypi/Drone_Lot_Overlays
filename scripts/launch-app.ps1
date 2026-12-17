# Launch Drone Lot Overlays in Desktop Mode
$ErrorActionPreference = "Stop"
$desktopDir = Join-Path $PSScriptRoot "..\apps\desktop"
Push-Location $desktopDir
try {
    npm.cmd run build
    npx.cmd electron .
} finally {
    Pop-Location
}
