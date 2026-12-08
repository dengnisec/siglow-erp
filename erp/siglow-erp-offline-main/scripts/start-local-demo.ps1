$ErrorActionPreference = "Stop"
$erpRoot = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $erpRoot "backend"
$frontend = Join-Path $erpRoot "frontend"
$runtime = Join-Path $erpRoot ".local-test-environment"
$logs = Join-Path $runtime "logs"
$python = Join-Path $backend ".venv\Scripts\python.exe"

if (-not (Test-Path -LiteralPath $python)) {
  throw "Python venv missing. Install backend requirements as described in README."
}
if (-not (Test-Path -LiteralPath (Join-Path $frontend "node_modules"))) {
  throw "ERP frontend dependencies missing. Run npm ci in frontend."
}
New-Item -ItemType Directory -Force -Path $logs | Out-Null

foreach ($port in @(8010, 5174)) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $client.Connect("127.0.0.1", $port)
    throw "Port $port is already in use; startup stopped to avoid connecting to the wrong service."
  } catch [System.Net.Sockets.SocketException] {
  } finally {
    $client.Dispose()
  }
}

$env:DJANGO_SETTINGS_MODULE = "config.settings_demo"
Push-Location $backend
try {
  & $python manage.py migrate --noinput
  if ($LASTEXITCODE -ne 0) { throw "Demo database migration failed." }
  & $python manage.py seed_local_demo
  if ($LASTEXITCODE -ne 0) { throw "Demo account creation failed." }
} finally {
  Pop-Location
}

$api = Start-Process -PassThru -WindowStyle Hidden -WorkingDirectory $backend -FilePath $python `
  -ArgumentList @("manage.py", "runserver", "127.0.0.1:8010", "--noreload") `
  -RedirectStandardOutput (Join-Path $logs "erp-api.out.log") `
  -RedirectStandardError (Join-Path $logs "erp-api.err.log")
$env:VITE_OFFLINE = "1"
$node = (Get-Command "node.exe").Source
$ui = Start-Process -PassThru -WindowStyle Hidden -WorkingDirectory $frontend -FilePath $node `
  -ArgumentList @("node_modules/vite/bin/vite.js", "--config", "vite.demo.config.ts", "--host", "127.0.0.1", "--port", "5174", "--strictPort", "--mode", "demo") `
  -RedirectStandardOutput (Join-Path $logs "erp-ui.out.log") `
  -RedirectStandardError (Join-Path $logs "erp-ui.err.log")
@{ api = $api.Id; ui = $ui.Id } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runtime "processes.json")

$deadline = (Get-Date).AddSeconds(60)
do {
  try {
    $health = Invoke-RestMethod "http://127.0.0.1:8010/api/v1/health/" -TimeoutSec 2
    $page = Invoke-WebRequest "http://127.0.0.1:5174" -TimeoutSec 2 -UseBasicParsing
    if ($health.status -eq "ok" -and $page.StatusCode -eq 200) { break }
  } catch {
    if ((Get-Date) -ge $deadline) { throw "Local demo services did not start within 60 seconds. Check $logs." }
  }
  if ((Get-Date) -ge $deadline) { throw "Local demo services did not start within 60 seconds. Check $logs." }
  Start-Sleep -Milliseconds 500
} while ($true)

Write-Host "Local ERP demo: http://127.0.0.1:5174"
Write-Host "API health check passed. Data root: $runtime; backend/db.sqlite3 is not used."
Write-Host "One-time test credentials: $(Join-Path $runtime 'test-accounts.txt')"
Write-Host "Stop with: .\scripts\stop-local-demo.ps1"
