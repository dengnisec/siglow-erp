from pathlib import Path
import sys

from PyInstaller.utils.hooks import collect_submodules


ROOT = Path(SPECPATH).parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend" / "dist"
DESKTOP = ROOT / "desktop"
sys.path.insert(0, str(BACKEND))

application_modules = [
    "accounts",
    "catalog",
    "config",
    "core",
    "finance",
    "fulfillment",
    "integrations",
    "inventory",
    "purchasing",
    "sales",
]
hiddenimports = collect_submodules(
    "django", filter=lambda name: not name.startswith("django.contrib.gis")
) + collect_submodules("rest_framework", on_error="ignore")
for third_party_module in [
    "corsheaders",
    "openpyxl",
    "PIL",
    "reportlab",
    "xlrd",
    "cryptography",
    "waitress",
    "webview",
]:
    hiddenimports += collect_submodules(third_party_module, on_error="ignore")
for module in application_modules:
    hiddenimports += collect_submodules(module)
hiddenimports += [
    "config.settings",
    "config.settings_offline",
    "config.urls",
    "config.urls_offline",
    "config.offline_views",
    "config.wsgi",
]

datas = [
    (str(FRONTEND), "frontend_dist"),
    (str(BACKEND / "templates"), "backend/templates"),
]

a = Analysis(
    [str(DESKTOP / "launcher.py")],
    pathex=[str(DESKTOP), str(BACKEND)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["psycopg_c"],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="SIGLOW ERP",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="SIGLOW ERP",
)

