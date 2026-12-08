@echo off
cd /d "%~dp0"
title 构建 Siglow EAN 安装包
python scripts\build-ean-installer.py --force
if errorlevel 1 pause
