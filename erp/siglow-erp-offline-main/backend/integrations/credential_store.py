"""Encrypted storage for mailbox credentials.

Windows installations keep using DPAPI by default.  Linux/NAS deployments use
Fernet with a dedicated key supplied through
``SIGLOW_MAILBOX_CREDENTIAL_KEY``.  Plaintext credentials are never returned
by the API or stored in the database.
"""

from __future__ import annotations

import base64
import ctypes
import os
from ctypes import wintypes

from cryptography.fernet import Fernet, InvalidToken


class CredentialStoreError(RuntimeError):
    pass


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]


_DPAPI_PREFIX = "dpapi:v1:"
_FERNET_PREFIX = "fernet:v1:"
_PORTABLE_KEY_ENV = "SIGLOW_MAILBOX_CREDENTIAL_KEY"
_ENTROPY = b"SIGLOW ERP mailbox credential v1"
_CRYPTPROTECT_UI_FORBIDDEN = 0x01


def _require_windows():
    if os.name != "nt":
        raise CredentialStoreError("直接保存邮箱密码目前仅支持 Windows；其他系统请继续使用环境变量引用。")


def _blob(value: bytes):
    buffer = ctypes.create_string_buffer(value)
    blob = _DataBlob(len(value), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
    return blob, buffer


def _portable_cipher() -> Fernet:
    raw_key = os.getenv(_PORTABLE_KEY_ENV, "").strip()
    if not raw_key:
        raise CredentialStoreError(
            f"Linux/NAS 部署必须配置 {_PORTABLE_KEY_ENV}，才能安全保存邮箱密码。"
        )
    try:
        return Fernet(raw_key.encode("ascii"))
    except (ValueError, UnicodeError) as exc:
        raise CredentialStoreError(
            f"{_PORTABLE_KEY_ENV} 格式无效，必须是 Fernet 32 字节 URL-safe Base64 密钥。"
        ) from exc


def _encrypt_dpapi(secret: str) -> str:
    _require_windows()
    if not secret:
        raise CredentialStoreError("邮箱密码不能为空。")
    input_blob, input_buffer = _blob(secret.encode("utf-8"))
    entropy_blob, entropy_buffer = _blob(_ENTROPY)
    output_blob = _DataBlob()
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    ok = crypt32.CryptProtectData(
        ctypes.byref(input_blob),
        "SIGLOW ERP mailbox credential",
        ctypes.byref(entropy_blob),
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(output_blob),
    )
    # Keep the input buffers alive until CryptProtectData returns.
    del input_buffer, entropy_buffer
    if not ok:
        raise CredentialStoreError(f"邮箱密码加密失败：{ctypes.WinError()}。")
    try:
        encrypted = ctypes.string_at(output_blob.pbData, output_blob.cbData)
        return _DPAPI_PREFIX + base64.urlsafe_b64encode(encrypted).decode("ascii")
    finally:
        kernel32.LocalFree(output_blob.pbData)


def _decrypt_dpapi(ciphertext: str) -> str:
    _require_windows()
    if not ciphertext or not ciphertext.startswith(_DPAPI_PREFIX):
        raise CredentialStoreError("邮箱密码密文格式无效，请重新输入密码。")
    try:
        encrypted = base64.urlsafe_b64decode(ciphertext[len(_DPAPI_PREFIX):].encode("ascii"))
    except (ValueError, UnicodeError) as exc:
        raise CredentialStoreError("邮箱密码密文损坏，请重新输入密码。") from exc
    input_blob, input_buffer = _blob(encrypted)
    entropy_blob, entropy_buffer = _blob(_ENTROPY)
    output_blob = _DataBlob()
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    ok = crypt32.CryptUnprotectData(
        ctypes.byref(input_blob),
        None,
        ctypes.byref(entropy_blob),
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(output_blob),
    )
    del input_buffer, entropy_buffer
    if not ok:
        raise CredentialStoreError("无法解密邮箱密码；如果文件来自另一台电脑，请重新输入密码。")
    try:
        return ctypes.string_at(output_blob.pbData, output_blob.cbData).decode("utf-8")
    except UnicodeDecodeError as exc:
        raise CredentialStoreError("邮箱密码密文损坏，请重新输入密码。") from exc
    finally:
        kernel32.LocalFree(output_blob.pbData)


def encrypt_secret(secret: str) -> str:
    if not secret:
        raise CredentialStoreError("邮箱密码不能为空。")
    if os.getenv(_PORTABLE_KEY_ENV, "").strip():
        token = _portable_cipher().encrypt(secret.encode("utf-8")).decode("ascii")
        return _FERNET_PREFIX + token
    return _encrypt_dpapi(secret)


def decrypt_secret(ciphertext: str) -> str:
    if not ciphertext:
        raise CredentialStoreError("邮箱密码密文格式无效，请重新输入密码。")
    if ciphertext.startswith(_FERNET_PREFIX):
        try:
            plaintext = _portable_cipher().decrypt(
                ciphertext[len(_FERNET_PREFIX):].encode("ascii")
            )
            return plaintext.decode("utf-8")
        except (InvalidToken, UnicodeError) as exc:
            raise CredentialStoreError(
                "邮箱密码无法解密；请检查 NAS 邮箱凭据密钥是否与部署时一致。"
            ) from exc
    if ciphertext.startswith(_DPAPI_PREFIX):
        return _decrypt_dpapi(ciphertext)
    raise CredentialStoreError("邮箱密码密文格式无效，请重新输入密码。")
