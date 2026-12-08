import json
import os
import shutil
from pathlib import Path

from .paths import bundle_dir, default_config_file, default_data_dir, install_dir, is_frozen

APP_DIR = install_dir()
BUNDLE_DIR = bundle_dir()
DATA_DIR = default_data_dir()
CONFIG_FILE = default_config_file()

DEFAULT_PRODUCT_VALUES = {
    "Categoria GPC": 78020600,
    "Contenuto *": 1,
    "Unità misura contenuto *": "H87 (Pezzi)",
    "Lingua": "Italiano",
    "Marca *": "PALMEEDOR",
    "Tipo confezione": "Blister",
    "Paesi di vendita": "IT",
    "Finalizzato": "Sì",
    "Stato GTIN": "active",
}

GTIN_PREFIXES = ["8053291", "8053630", "8056121"]


def default_excel_path() -> Path:
    return DATA_DIR / "GTIN Siglow.xlsx"


def ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def default_config() -> dict:
    return {
        "storage_mode": "local",
        "excel_export_path": str(default_excel_path()),
        "excel_mode": "export",
        "excel_path": str(default_excel_path()),
    }


def resolve_excel_path(config: dict | None = None) -> Path:
    cfg = config or load_config()
    return Path(cfg.get("excel_export_path") or cfg.get("excel_path") or default_excel_path())


def resolve_storage_mode(config: dict | None = None) -> str:
    cfg = config or load_config()
    return cfg.get("storage_mode", "local")


def ensure_config() -> None:
    ensure_data_dir()
    if CONFIG_FILE.exists():
        _migrate_config_if_needed()
        return
    bundled = install_dir() / "config.json"
    if not bundled.exists() and is_frozen():
        bundled = BUNDLE_DIR / "config.json"
    if bundled.exists() and bundled != CONFIG_FILE:
        shutil.copy2(bundled, CONFIG_FILE)
        _migrate_config_if_needed()
    else:
        save_config(default_config())


def _migrate_config_if_needed() -> None:
    """配置迁移：默认本地 JSON 存储，Excel 仅作导出目标。"""
    with open(CONFIG_FILE, encoding="utf-8") as f:
        cfg = json.load(f)
    changed = False
    if "storage_mode" not in cfg:
        cfg["storage_mode"] = "local"
        changed = True
    if "excel_export_path" not in cfg:
        cfg["excel_export_path"] = cfg.get("excel_path") or str(default_excel_path())
        changed = True
    if cfg.get("excel_mode") == "auto":
        cfg["excel_mode"] = "export"
        changed = True
    old_path = Path(cfg.get("excel_path", ""))
    nutstore_hint = "Nutstore" in str(old_path) or "siglow" in str(old_path).lower()
    if nutstore_hint and not old_path.exists():
        cfg["excel_export_path"] = str(default_excel_path())
        cfg["excel_path"] = str(default_excel_path())
        changed = True
    if changed:
        save_config(cfg)


def load_config() -> dict:
    ensure_config()
    with open(CONFIG_FILE, encoding="utf-8") as f:
        cfg = json.load(f)
    if "excel_export_path" not in cfg:
        cfg["excel_export_path"] = cfg.get("excel_path") or str(default_excel_path())
    cfg["excel_path"] = cfg["excel_export_path"]
    return cfg


def save_config(config: dict) -> None:
    ensure_data_dir()
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    if config.get("excel_export_path"):
        config["excel_path"] = config["excel_export_path"]
    elif config.get("excel_path"):
        config["excel_export_path"] = config["excel_path"]
    with open(CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(config, f, ensure_ascii=False, indent=2)
