"""本地文件路径选择（Windows 桌面版）。"""

from __future__ import annotations

import subprocess
import sys


def pick_excel_path() -> str | None:
    if sys.platform == "win32":
        return _pick_windows()
    return _pick_tkinter()


def _pick_windows() -> str | None:
    ps_script = """
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Filter = "Excel 文件 (*.xlsx;*.xls)|*.xlsx;*.xls|所有文件 (*.*)|*.*"
$dialog.Title = "选择 GTIN Excel 文件"
$dialog.Multiselect = $false
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dialog.FileName
}
"""
    try:
        result = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
            capture_output=True,
            text=True,
            timeout=120,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        path = result.stdout.strip()
        return path or None
    except Exception:
        return _pick_tkinter()


def _pick_tkinter() -> str | None:
    try:
        import tkinter as tk
        from tkinter import filedialog
    except ImportError:
        return None

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        path = filedialog.askopenfilename(
            title="选择 GTIN Excel 文件",
            filetypes=[("Excel 文件", "*.xlsx *.xls"), ("所有文件", "*.*")],
        )
    finally:
        root.destroy()
    return path or None
