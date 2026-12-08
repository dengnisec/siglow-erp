from django.contrib import admin
from django.urls import include, path, re_path

from .offline_views import (
    OfflineBackupDownloadView,
    OfflineBackupView,
    OfflineStatusView,
    frontend_asset,
    offline_media,
)


urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("rest_framework.urls")),
    path("api/v1/", include("config.api_urls")),
    path("api/v1/offline/status/", OfflineStatusView.as_view()),
    path("api/v1/offline/backups/", OfflineBackupView.as_view()),
    path("api/v1/offline/backups/<str:name>/", OfflineBackupDownloadView.as_view()),
    path("api/offline/status/", OfflineStatusView.as_view()),
    path("api/offline/backups/", OfflineBackupView.as_view()),
    path("api/offline/backups/<str:name>/", OfflineBackupDownloadView.as_view()),
    re_path(r"^media/(?P<path>.*)$", offline_media),
    re_path(r"^(?P<asset_path>.*)$", frontend_asset),
]

