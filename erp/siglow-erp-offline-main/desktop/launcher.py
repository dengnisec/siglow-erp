import argparse
import atexit
import ctypes
import io
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import socket
import sys
import threading
import time
import urllib.request

from runtime import (
    backup_before_upgrade,
    configure_environment,
    create_data_backup,
    data_root,
    frontend_root,
    mark_release_version,
    restore_data_backup,
)


LOGGER = logging.getLogger("siglow.desktop")
APP_MUTEX_NAME = "Local\\SIGLOW-ERP-Offline-SinglePC"
_MUTEX_HANDLE = None


def configure_logging():
    log_dir = data_root() / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        log_dir / "desktop.log",
        maxBytes=2 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    LOGGER.setLevel(logging.INFO)
    LOGGER.handlers.clear()
    LOGGER.addHandler(handler)
    LOGGER.propagate = False
    LOGGER.info("desktop_start version=20261130-offline")


def acquire_single_instance():
    global _MUTEX_HANDLE
    if os.name != "nt":
        return
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.CreateMutexW(None, False, APP_MUTEX_NAME)
    if not handle:
        raise RuntimeError("无法建立 SIGLOW ERP 单实例锁。")
    if kernel32.GetLastError() == 183:
        kernel32.CloseHandle(handle)
        raise RuntimeError("SIGLOW ERP 已在运行，请先关闭现有窗口。")
    _MUTEX_HANDLE = handle

    def release():
        global _MUTEX_HANDLE
        if _MUTEX_HANDLE:
            kernel32.CloseHandle(_MUTEX_HANDLE)
            _MUTEX_HANDLE = None

    atexit.register(release)


def parse_args():
    parser = argparse.ArgumentParser(description="SIGLOW ERP 单机离线版")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--check", action="store_true", help="执行离线运行环境自检后退出")
    actions.add_argument("--backup", action="store_true", help="创建完整本地备份后退出")
    actions.add_argument("--backup-dialog", action="store_true", help="通过窗口创建完整本地备份后退出")
    actions.add_argument("--restore", type=str, help="从指定的完整备份恢复后退出")
    actions.add_argument("--restore-dialog", action="store_true", help="通过窗口选择完整备份恢复后退出")
    parser.add_argument("--port", type=int, default=8765)
    return parser.parse_args()


def show_backup_dialog(root):
    import tkinter as tk
    from tkinter import messagebox

    window = tk.Tk()
    window.withdraw()
    try:
        archive = create_data_backup(root)
        LOGGER.info("backup_complete name=%s", archive.name)
        messagebox.showinfo(
            "SIGLOW ERP 数据备份",
            f"备份已完成：\n{archive}\n\n请将重要备份额外复制到其他磁盘。",
            parent=window,
        )
    finally:
        window.destroy()


def show_restore_dialog(root):
    import tkinter as tk
    from tkinter import filedialog, messagebox

    window = tk.Tk()
    window.withdraw()
    try:
        selected = filedialog.askopenfilename(
            title="选择 SIGLOW ERP 完整备份",
            filetypes=[("SIGLOW ERP 备份", "*.zip"), ("ZIP 文件", "*.zip")],
            parent=window,
        )
        if not selected:
            LOGGER.info("restore_cancelled")
            return
        confirmed = messagebox.askyesno(
            "确认恢复数据",
            "恢复会用所选备份替换当前业务数据。\n"
            "系统会先自动创建恢复前备份。\n\n"
            f"备份文件：\n{selected}\n\n确认继续吗？",
            icon="warning",
            parent=window,
        )
        if not confirmed:
            LOGGER.info("restore_cancelled")
            return
        rollback = restore_data_backup(root, Path(selected).resolve())
        LOGGER.info("restore_complete rollback=%s", rollback.name if rollback else "none")
        rollback_text = str(rollback) if rollback else "首次恢复，无恢复前数据"
        messagebox.showinfo(
            "SIGLOW ERP 数据恢复",
            f"数据恢复完成。\n恢复前回滚包：{rollback_text}\n\n现在可以重新启动 SIGLOW ERP。",
            parent=window,
        )
    finally:
        window.destroy()


def ensure_port_available(port: int):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError as exc:
            raise RuntimeError(f"本地端口 {port} 已被占用；请关闭重复启动的 SIGLOW ERP。") from exc


def initialize_django(root):
    import django
    from django.core.management import call_command

    LOGGER.info("django_setup_begin")
    django.setup()
    LOGGER.info("django_setup_complete")
    backup = backup_before_upgrade(root)
    if backup:
        LOGGER.info("pre_upgrade_backup_created name=%s", backup.name)
    LOGGER.info("database_migrate_begin")
    call_command("migrate", interactive=False, verbosity=0)
    LOGGER.info("database_migrate_complete")
    mark_release_version(root)


def ensure_first_admin():
    from django.contrib.auth import get_user_model
    from django.contrib.auth.password_validation import validate_password
    from django.core.exceptions import ValidationError

    model = get_user_model()
    if model.objects.filter(is_superuser=True, is_active=True).exists():
        LOGGER.info("administrator_exists")
        return
    username = os.getenv("SIGLOW_BOOTSTRAP_USERNAME", "").strip()
    password = os.getenv("SIGLOW_BOOTSTRAP_PASSWORD", "")
    if not username or not password:
        import tkinter as tk
        from tkinter import messagebox, simpledialog

        root = tk.Tk()
        root.withdraw()
        messagebox.showinfo("SIGLOW ERP 首次启动", "请创建本机管理员账号。数据只保存在这台电脑。", parent=root)
        username = (simpledialog.askstring("管理员账号", "请输入管理员用户名：", parent=root) or "").strip()
        password = simpledialog.askstring("管理员密码", "请输入至少 8 位管理员密码：", show="*", parent=root) or ""
        confirm = simpledialog.askstring("确认密码", "请再次输入管理员密码：", show="*", parent=root) or ""
        root.destroy()
        if password != confirm:
            raise RuntimeError("两次输入的密码不一致，未创建管理员。")
    if not username:
        raise RuntimeError("管理员用户名不能为空。")
    user = model(username=username, is_staff=True, is_superuser=True, is_active=True)
    try:
        validate_password(password, user=user)
    except ValidationError as exc:
        raise RuntimeError("管理员密码不符合安全要求：" + "；".join(exc.messages)) from exc
    user.set_password(password)
    user.save()
    LOGGER.info("administrator_created username=%s", username)


def wait_until_ready(port: int, timeout: float = 30):
    deadline = time.monotonic() + timeout
    endpoint = f"http://127.0.0.1:{port}/api/v1/health/"
    last_error = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(endpoint, timeout=1) as result:
                if result.status == 200:
                    return
        except Exception as exc:
            last_error = exc
        time.sleep(0.15)
    raise RuntimeError(f"本地服务启动超时：{last_error}")


def run_server(port: int):
    from config.wsgi import application
    from waitress import create_server

    server = create_server(application, host="127.0.0.1", port=port, threads=8)
    thread = threading.Thread(target=server.run, name="siglow-waitress", daemon=True)
    thread.start()
    wait_until_ready(port)
    return server, thread


def main():
    args = parse_args()
    root = configure_environment()
    configure_logging()
    acquire_single_instance()
    LOGGER.info("runtime_paths_validating")
    if not frontend_root().joinpath("index.html").is_file():
        raise RuntimeError("离线前端构建不存在，请先执行 desktop/build.ps1。")
    LOGGER.info("frontend_bundle_found")
    ensure_port_available(args.port)
    LOGGER.info("local_port_available port=%s", args.port)
    if args.restore:
        rollback = restore_data_backup(root, Path(args.restore).expanduser().resolve())
        LOGGER.info("restore_complete rollback=%s", rollback.name if rollback else "none")
        return 0
    if args.restore_dialog:
        show_restore_dialog(root)
        return 0
    if args.backup:
        archive = create_data_backup(root)
        LOGGER.info("backup_complete name=%s", archive.name)
        return 0
    if args.backup_dialog:
        show_backup_dialog(root)
        return 0
    initialize_django(root)
    ensure_first_admin()
    if args.check:
        from django.core.management import call_command

        stdout = io.StringIO()
        stderr = io.StringIO()
        call_command("check", stdout=stdout, stderr=stderr)
        if stderr.getvalue().strip():
            LOGGER.warning("offline_check_stderr %s", stderr.getvalue().strip())
        LOGGER.info("offline_check_complete")
        print(f"OFFLINE_CHECK_OK data={data_root()}")
        return 0
    server, thread = run_server(args.port)
    try:
        import webview

        webview.create_window(
            "SIGLOW ERP 单机离线版",
            f"http://127.0.0.1:{args.port}/",
            width=1440,
            height=920,
            min_size=(1180, 720),
        )
        webview.start(debug=False, private_mode=False)
    finally:
        server.close()
        thread.join(timeout=5)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        try:
            LOGGER.exception("desktop_start_failed")
        except Exception:
            pass
        if "--check" not in sys.argv:
            try:
                import tkinter as tk
                from tkinter import messagebox

                root = tk.Tk()
                root.withdraw()
                messagebox.showerror("SIGLOW ERP 无法启动", str(exc), parent=root)
                root.destroy()
            except Exception:
                pass
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)

