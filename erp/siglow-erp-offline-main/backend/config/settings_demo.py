"""Local-only demo settings with a dedicated SQLite database and no external IO."""
from pathlib import Path

from .settings import *  # noqa: F401,F403


DEMO_ROOT = Path(__file__).resolve().parents[2] / ".local-test-environment"
DEMO_ROOT.mkdir(parents=True, exist_ok=True)

SECRET_KEY = "local-demo-only-not-for-deployment"
DEBUG = False
ALLOWED_HOSTS = ["127.0.0.1", "localhost"]
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DEMO_ROOT / "erp-demo.sqlite3",
        "OPTIONS": {"timeout": 30},
    }
}
MEDIA_ROOT = DEMO_ROOT / "media"
STATIC_ROOT = DEMO_ROOT / "static"
MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
STATIC_ROOT.mkdir(parents=True, exist_ok=True)
CORS_ALLOWED_ORIGINS = ["http://127.0.0.1:5174", "http://localhost:5174"]
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
ERP_OFFLINE_MODE = True
ERP_DEMO_MODE = True
SECURE_SSL_REDIRECT = False
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
