@echo off
cd /d "%~dp0"
title Siglow EAN 管理

if exist "release\Siglow EAN管理.exe" (
  start "" "release\Siglow EAN管理.exe"
  exit /b 0
)

if exist "dist\Siglow EAN管理.exe" (
  start "" "dist\Siglow EAN管理.exe"
  exit /b 0
)

if exist "%USERPROFILE%\Desktop\Siglow EAN管理.exe" (
  start "" "%USERPROFILE%\Desktop\Siglow EAN管理.exe"
  exit /b 0
)

if exist "node_modules\electron\package.json" (
  npm run dev:ean-desktop
) else (
  pip install -r requirements.txt -q 2>nul
  python -m ean_manager.desktop
)
