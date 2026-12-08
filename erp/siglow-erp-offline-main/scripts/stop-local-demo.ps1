$ErrorActionPreference = "Stop"
$erpRoot = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $erpRoot ".local-test-environment"
$pidFile = Join-Path $runtime "processes.json"
if (-not (Test-Path -LiteralPath $pidFile)) {
  Write-Host "No local demo PID file found."
  exit 0
}
$processes = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
foreach ($id in @($processes.api, $processes.ui)) {
  if (-not $id) { continue }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  if ($process -and ($process.CommandLine -match "manage.py runserver 127.0.0.1:8010" -or $process.CommandLine -match "vite")) {
    Stop-Process -Id $id -Force
  }
}
Remove-Item -LiteralPath $pidFile -Force
Write-Host "Local demo processes stopped. The isolated SQLite database and random passwords were preserved."
