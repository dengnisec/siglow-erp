"""构建 Siglow EAN 管理单文件 exe 并复制到桌面。"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = Path.home() / "Desktop"
RELEASE = ROOT / "release"
EXE_NAME = "Siglow EAN管理.exe"
VERSION = "1.1.0"


def run_build(force: bool = False) -> Path:
    exe = RELEASE / EXE_NAME
    if exe.exists() and not force:
        return exe

    icon_script = ROOT / "scripts" / "generate-ean-icons.mjs"
    if icon_script.exists():
        subprocess.run(["node", str(icon_script)], cwd=ROOT, check=True)

    subprocess.run(
        [sys.executable, "-m", "pip", "install", "-r", "requirements.txt", "-q"],
        cwd=ROOT,
        check=True,
    )
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "-r", "requirements-build.txt", "-q"],
        cwd=ROOT,
        check=True,
    )
    subprocess.run(
        [
            sys.executable,
            "-m",
            "PyInstaller",
            "ean_standalone.spec",
            "--noconfirm",
            "--clean",
            "--distpath",
            str(RELEASE),
            "--workpath",
            str(ROOT / "build" / "pyinstaller"),
        ],
        cwd=ROOT,
        check=True,
    )

    exe = RELEASE / EXE_NAME
    if not exe.exists():
        raise FileNotFoundError(f"未找到构建产物: {exe}")
    return exe


def deploy(exe: Path) -> Path:
    DESKTOP.mkdir(parents=True, exist_ok=True)
    dest = DESKTOP / EXE_NAME
    shutil.copy2(exe, dest)
    versioned = DESKTOP / f"Siglow EAN管理_v{VERSION}.exe"
    shutil.copy2(exe, versioned)
    return dest


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="强制重新构建")
    args = parser.parse_args()
    try:
        exe = run_build(force=args.force)
        dest = deploy(exe)
        print(f"构建完成: {exe}")
        print(f"已复制到桌面: {dest}")
        print(f"版本备份: {DESKTOP / f'Siglow EAN管理_v{VERSION}.exe'}")
        print("")
        print("说明：单文件 exe，无需安装 Python，双击即可运行。")
    except subprocess.CalledProcessError as exc:
        print(f"构建失败 (exit {exc.returncode})", file=sys.stderr)
        sys.exit(exc.returncode or 1)
    except Exception as exc:
        print(f"构建失败: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
