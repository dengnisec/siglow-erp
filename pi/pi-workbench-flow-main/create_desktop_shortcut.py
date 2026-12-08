"""创建桌面快捷方式，优先指向单文件 exe。"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
DESKTOP = Path.home() / "Desktop"
SHORTCUT_NAME = "Siglow EAN管理.lnk"

CANDIDATES = [
    DESKTOP / "Siglow EAN管理.exe",
    APP_DIR / "release" / "Siglow EAN管理.exe",
    APP_DIR / "Siglow EAN管理.bat",
]


def resolve_launcher() -> Path:
    for path in CANDIDATES:
        if path.exists():
            return path
    raise FileNotFoundError("未找到 Siglow EAN 启动文件，请先运行 build-ean-exe.bat 构建")


def create_shortcut() -> Path:
    launcher = resolve_launcher()
    shortcut_path = DESKTOP / SHORTCUT_NAME
    work_dir = launcher.parent if launcher.suffix.lower() == ".exe" else APP_DIR
    ps_script = f"""
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut('{shortcut_path}')
$Shortcut.TargetPath = '{launcher}'
$Shortcut.WorkingDirectory = '{work_dir}'
$Shortcut.WindowStyle = 1
$Shortcut.Description = 'Siglow EAN 条码管理（独立 exe）'
$Shortcut.Save()
"""
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", ps_script],
        check=True,
        capture_output=True,
        text=True,
    )
    return shortcut_path


def main() -> None:
    try:
        path = create_shortcut()
        print(f"桌面快捷方式已创建: {path}")
        print(f"指向: {resolve_launcher()}")
    except subprocess.CalledProcessError as exc:
        print(f"创建失败: {exc.stderr or exc}", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        print(f"创建失败: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
