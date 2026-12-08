"""应用路径解析（开发 / PyInstaller 打包）。"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    return getattr(sys, "frozen", False)


def bundle_dir() -> Path:
    if is_frozen():
        return Path(sys._MEIPASS)  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent.parent


def install_dir() -> Path:
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def default_data_dir() -> Path:
    if os.environ.get("EAN_DATA_DIR"):
        return Path(os.environ["EAN_DATA_DIR"])
    if is_frozen():
        return Path.home() / "Documents" / "Siglow EAN管理" / "数据"
    return install_dir() / "data"


def default_config_file() -> Path:
    if os.environ.get("EAN_CONFIG_FILE"):
        return Path(os.environ["EAN_CONFIG_FILE"])
    if is_frozen():
        return default_data_dir() / "config.json"
    return install_dir() / "config.json"
