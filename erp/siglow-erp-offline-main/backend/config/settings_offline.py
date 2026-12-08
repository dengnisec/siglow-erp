import os
from pathlib import Path

from .settings import *  # noqa: F401,F403


DATA_ROOT = Path(os.environ["SIGLOW_OFFLINE_DATA_DIR"]).resolve()
DATA_ROOT.mkdir(parents=True, exist_ok=True)
(DATA_ROOT / "media").mkdir(parents=True, exist_ok=True)
(DATA_ROOT / "backups").mkdir(parents=True, exist_ok=True)
(DATA_ROOT / "logs").mkdir(parents=True, exist_ok=True)

SECRET_KEY = os.environ["DJANGO_SECRET_KEY"]
DEBUG = False
ALLOWED_HOSTS = ["127.0.0.1", "localhost"]
ROOT_URLCONF = "config.urls_offline"
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DATA_ROOT / "db.sqlite3",
        "OPTIONS": {"timeout": 30},
    }
}
MEDIA_ROOT = DATA_ROOT / "media"
STATIC_ROOT = DATA_ROOT / "staticfiles"
CORS_ALLOWED_ORIGINS = []
CSRF_TRUSTED_ORIGINS = []
SESSION_COOKIE_SECURE = False
CSRF_COOKIE_SECURE = False
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
ERP_OFFLINE_MODE = True
OFFLINE_FRONTEND_ROOT = Path(os.environ["SIGLOW_OFFLINE_FRONTEND_DIR"]).resolve()
OFFLINE_BACKUP_ROOT = DATA_ROOT / "backups"

