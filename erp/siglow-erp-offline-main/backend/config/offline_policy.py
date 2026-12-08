from django.conf import settings


OFFLINE_NETWORK_MESSAGE = "单机离线版已关闭外部网络连接；请使用人工登记或文件导入。"


class OfflineNetworkBlocked(RuntimeError):
    """Raised before an external network operation in the offline runtime."""


def offline_mode_enabled() -> bool:
    return bool(getattr(settings, "ERP_OFFLINE_MODE", False))


def require_external_network() -> None:
    if offline_mode_enabled():
        raise OfflineNetworkBlocked(OFFLINE_NETWORK_MESSAGE)
