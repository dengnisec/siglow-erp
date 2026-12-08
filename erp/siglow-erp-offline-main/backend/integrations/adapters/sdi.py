from .base import BaseConnectorAdapter


class SDIAdapter(BaseConnectorAdapter):
    connector = "sdi"

    def build_fatturapa_payload(self, invoice):
        archive = invoice.fiscal_xml_archives.order_by("-version").first()
        if not archive:
            return {
                "document": invoice.number,
                "customer": invoice.customer.name,
                "status": "missing_fiscal_xml",
                "warning": "尚未生成并归档正式 FatturaPA XML，不能提交 SDI。",
            }
        return {
            "document": invoice.number,
            "customer": invoice.customer.name,
            "status": "ready",
            "archive_id": archive.pk,
            "filename": archive.filename,
            "sha256": archive.sha256,
            "version": archive.version,
            "warning": "正式 XML 已归档；只有取得真实 SDI 网关配置和回执后才能标记已提交或送达。",
        }
