"""Siglow EAN 管理 — 独立桌面 exe 入口（PyInstaller）。"""

from __future__ import annotations

import socket
import sys
import threading
import time
import urllib.error
import urllib.request

from werkzeug.serving import make_server

from .app import app, service
from .config import ensure_config, ensure_data_dir

HOST = "127.0.0.1"
WINDOW_TITLE = "Siglow EAN 管理"
WINDOW_WIDTH = 1280
WINDOW_HEIGHT = 860
MIN_WIDTH = 960
MIN_HEIGHT = 640


def _show_error(message: str) -> None:
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(0, message, "Siglow EAN 管理", 0x10)
            return
        except Exception:
            pass
    print(message, file=sys.stderr)


def _pick_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((HOST, 0))
        return int(sock.getsockname()[1])


def _server_ready(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://{HOST}:{port}/api/stats", timeout=1) as resp:
            return resp.status == 200
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def _wait_for_server(port: int, timeout: float = 20.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if _server_ready(port):
            return True
        time.sleep(0.15)
    return False


def _start_server(port: int):
    ensure_data_dir()
    ensure_config()
    service.reload()
    server = make_server(HOST, port, app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def run_desktop() -> None:
    import webview

    port = _pick_port()
    server = _start_server(port)
    if not _wait_for_server(port):
        server.shutdown()
        _show_error("服务启动失败，请稍后重试。")
        sys.exit(1)

    url = f"http://{HOST}:{port}"
    window = webview.create_window(
        WINDOW_TITLE,
        url,
        width=WINDOW_WIDTH,
        height=WINDOW_HEIGHT,
        min_size=(MIN_WIDTH, MIN_HEIGHT),
        text_select=True,
    )

    def on_closed():
        server.shutdown()

    window.events.closed += on_closed
    webview.start(gui="edgechromium")
    server.shutdown()


def main() -> None:
    try:
        run_desktop()
    except Exception as exc:
        _show_error(f"启动失败：{exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
