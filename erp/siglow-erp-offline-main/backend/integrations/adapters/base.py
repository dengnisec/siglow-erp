class AdapterNotConfigured(RuntimeError):
    """Raised when a live connector is requested without verified configuration."""


class BaseConnectorAdapter:
    connector = "base"

    def __init__(self, config):
        self.config = config

    def validate_configuration(self):
        if not self.config or not self.config.active or self.config.mode != "live":
            raise AdapterNotConfigured(f"{self.connector} 尚未配置为在线接口。")
        if not self.config.endpoint:
            raise AdapterNotConfigured(f"{self.connector} 缺少接口地址。")
        if not self.config.credential_reference:
            raise AdapterNotConfigured(f"{self.connector} 缺少凭据引用。")

    def send(self, job):
        self.validate_configuration()
        raise NotImplementedError("在线发送逻辑必须在取得接口文档和测试账号后实现。")


class ManualConnectorAdapter(BaseConnectorAdapter):
    def send(self, job):
        raise AdapterNotConfigured("当前为人工替代模式，请导出文件并登记发送结果。")
