@echo off
cd /d "%~dp0"
pip install -r requirements.txt -q 2>nul
echo Open http://127.0.0.1:5050 in your browser
python -m ean_manager.app
