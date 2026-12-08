param(
    [string]$Python = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$FrontendRoot = Join-Path $ProjectRoot "frontend"
$BuildVenv = Join-Path $ProjectRoot ".venv-build"
$BuildPython = Join-Path $BuildVenv "Scripts\python.exe"
$OutputRoot = Join-Path $ProjectRoot "build-output"

if (-not $Python) {
    $Python = (Get-Command python -ErrorAction SilentlyContinue).Source
}
if (-not $Python -or -not (Test-Path -LiteralPath $Python)) {
    throw "Python 3.12 was not found. Install it or pass -Python with the full python.exe path."
}

Push-Location $FrontendRoot
try {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed: $LASTEXITCODE" }
    $env:VITE_OFFLINE = "1"
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "frontend build failed: $LASTEXITCODE" }
}
finally {
    Remove-Item Env:VITE_OFFLINE -ErrorAction SilentlyContinue
    Pop-Location
}

if (-not (Test-Path -LiteralPath $BuildPython)) {
    & $Python -m venv $BuildVenv
    if ($LASTEXITCODE -ne 0) { throw "venv creation failed: $LASTEXITCODE" }
}

& $BuildPython -m pip install --disable-pip-version-check -r (Join-Path $PSScriptRoot "requirements-offline.txt")
if ($LASTEXITCODE -ne 0) { throw "dependency installation failed: $LASTEXITCODE" }

New-Item -ItemType Directory -Path $OutputRoot -Force | Out-Null
& $BuildPython -m PyInstaller --noconfirm --clean --distpath (Join-Path $OutputRoot "dist") --workpath (Join-Path $OutputRoot "work") (Join-Path $PSScriptRoot "siglow_erp_offline.spec")
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed: $LASTEXITCODE" }

Write-Host "BUILD_OK: $(Join-Path $OutputRoot 'dist\SIGLOW ERP\SIGLOW ERP.exe')"

