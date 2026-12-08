@echo off
cd /d "%~dp0"
echo Installing dependencies...
pip install -r requirements.txt -q
echo.
echo Starting Siglow EAN Manager (Desktop)...
python -m ean_manager.desktop
