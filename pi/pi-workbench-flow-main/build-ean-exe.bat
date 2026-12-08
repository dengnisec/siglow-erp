@echo off
cd /d "%~dp0"
title 构建 Siglow EAN 单文件 exe
python scripts\build-ean-standalone.py
if errorlevel 1 pause
