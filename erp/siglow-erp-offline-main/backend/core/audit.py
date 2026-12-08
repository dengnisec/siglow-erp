import json
import uuid
from django.utils.deprecation import MiddlewareMixin


SENSITIVE = {"password", "token", "secret", "authorization", "smtp_password", "imap_password", "client_secret"}


def _redact(value):
    if isinstance(value, dict):
        return {key: ("***" if key.lower() in SENSITIVE or "password" in key.lower() or "secret" in key.lower() else _redact(item)) for key, item in value.items()}
    if isinstance(value, list):
        return [_redact(item) for item in value[:100]]
    text = str(value)
    return text[:1000] if len(text) > 1000 else value


class APIAuditMiddleware(MiddlewareMixin):
    def process_request(self, request):
        request.erp_correlation_id = request.headers.get("X-Correlation-ID") or str(uuid.uuid4())

    def process_response(self, request, response):
        correlation_id = getattr(request, "erp_correlation_id", "")
        if correlation_id:
            response["X-Correlation-ID"] = correlation_id
        if request.method not in {"POST", "PUT", "PATCH", "DELETE"} or not request.path.startswith("/api/v1/"):
            return response
        if response.status_code >= 400 or request.path.startswith(("/api/v1/auth/token/", "/api/v1/audit-events/")):
            return response
        user = getattr(request, "user", None)
        if not getattr(user, "is_authenticated", False):
            return response
        payload = {"method": request.method, "path": request.path, "status": response.status_code}
        if request.content_type and "json" in request.content_type:
            try:
                payload["payload"] = _redact(json.loads(request.body.decode("utf-8")))
            except Exception:
                payload["payload"] = {"detail": "请求正文无法记录"}
        elif request.FILES:
            payload["files"] = [{"field": key, "name": item.name, "size": item.size} for key, item in request.FILES.items()]
        try:
            from core.models import AuditEvent
            parts = [part for part in request.path.split("/") if part]
            AuditEvent.objects.create(
                actor=user, action=f"api.{request.method.lower()}", entity_type=parts[2] if len(parts) > 2 else "api",
                entity_id=parts[3] if len(parts) > 3 and parts[3].isdigit() else "", after=payload,
                source="api", correlation_id=correlation_id,
            )
        except Exception:
            pass
        return response