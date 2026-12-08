"""构建 Siglow EAN 管理 Windows 安装包（PyInstaller exe + Inno Setup）。"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
DESKTOP = Path.home() / "Desktop"
EXE_NAME = "Siglow EAN管理.exe"
VERSION = "1.1.0"
INSTALLER_NAME = f"Siglow-EAN-Setup-{VERSION}.exe"
ISS_FILE = ROOT / "installer" / "siglow-ean-setup.iss"

ISCC_CANDIDATES = [
    Path(r"C:\Program Files (x86)\Inno Setup 6\ISCC.exe"),
    Path(r"C:\Program Files\Inno Setup 6\ISCC.exe"),
    Path(os.environ.get("ProgramFiles(x86)", "")) / "Inno Setup 6" / "ISCC.exe",
    Path(os.environ.get("ProgramFiles", "")) / "Inno Setup 6" / "ISCC.exe",
    Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Inno Setup 6" / "ISCC.exe",
]


def find_iscc() -> Path | None:
    for candidate in ISCC_CANDIDATES:
        if candidate and candidate.exists():
            return candidate
    found = shutil.which("ISCC") or shutil.which("iscc")
    return Path(found) if found else None


def install_inno_setup() -> Path | None:
    if not shutil.which("winget"):
        return None
    print("正在通过 winget 安装 Inno Setup 6…")
    subprocess.run(
        [
            "winget",
            "install",
            "--id",
            "JRSoftware.InnoSetup",
            "-e",
            "--accept-package-agreements",
            "--accept-source-agreements",
        ],
        check=False,
    )
    return find_iscc()


def build_exe(force: bool) -> Path:
    cmd = [sys.executable, str(ROOT / "scripts" / "build-ean-standalone.py")]
    if force:
        cmd.append("--force")
    subprocess.run(cmd, cwd=ROOT, check=True)
    exe = RELEASE / EXE_NAME
    if not exe.exists():
        raise FileNotFoundError(f"未找到构建产物: {exe}")
    return exe


def compile_installer(iscc: Path) -> Path:
    if not ISS_FILE.exists():
        raise FileNotFoundError(f"未找到 Inno Setup 脚本: {ISS_FILE}")
    subprocess.run([str(iscc), str(ISS_FILE)], cwd=ROOT, check=True)
    installer = RELEASE / INSTALLER_NAME
    if not installer.exists():
        matches = sorted(RELEASE.glob("Siglow-EAN-Setup-*.exe"))
        if not matches:
            raise FileNotFoundError("Inno Setup 未生成安装包")
        installer = matches[-1]
    return installer


def deploy(installer: Path) -> Path:
    DESKTOP.mkdir(parents=True, exist_ok=True)
    dest = DESKTOP / installer.name
    shutil.copy2(installer, dest)
    return dest


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="构建 Siglow EAN 管理安装包")
    parser.add_argument("--force", action="store_true", help="强制重新构建 exe")
    parser.add_argument("--skip-exe", action="store_true", help="跳过 exe 构建（使用已有 release）")
    args = parser.parse_args()

    try:
        if not args.skip_exe:
            print("==> 1/3 构建单文件 exe …")
            exe = build_exe(force=args.force)
            print(f"    exe: {exe}")
        else:
            exe = RELEASE / EXE_NAME
            if not exe.exists():
                raise FileNotFoundError(f"未找到 {exe}，请先构建 exe")

        print("==> 2/3 编译安装程序 …")
        iscc = find_iscc()
        if iscc is None:
            iscc = install_inno_setup()
        if iscc is None:
            raise RuntimeError(
                "未找到 Inno Setup（ISCC.exe）。请安装 Inno Setup 6：\n"
                "  winget install JRSoftware.InnoSetup\n"
                "或从 https://jrsoftware.org/isdl.php 下载安装后重试。"
            )
        installer = compile_installer(iscc)
        size_mb = installer.stat().st_size / 1024 / 1024

        print("==> 3/3 复制到桌面 …")
        dest = deploy(installer)
        print("")
        print(f"安装包: {installer} ({size_mb:.1f} MB)")
        print(f"桌面:   {dest}")
        print("")
        print("使用说明：双击安装包 → 选择安装路径 → 完成安装")
        print("安装后可从开始菜单或桌面「Siglow EAN管理」启动，无需 Python。")
    except subprocess.CalledProcessError as exc:
        print(f"构建失败 (exit {exc.returncode})", file=sys.stderr)
        sys.exit(exc.returncode or 1)
    except Exception as exc:
        print(f"构建失败: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
