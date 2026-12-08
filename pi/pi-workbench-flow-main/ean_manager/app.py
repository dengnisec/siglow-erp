import io
import os
import sys
from pathlib import Path

from flask import Flask, jsonify, render_template, request, send_file

from .batch_import import build_template_bytes
from .path_picker import pick_excel_path
from .config import DATA_DIR
from .ean_utils import validate_ean13
from .paths import bundle_dir, is_frozen
from .service import EanService

if is_frozen():
    _root = bundle_dir()
    app = Flask(__name__, template_folder=str(_root / "templates"), static_folder=str(_root / "static"))
else:
    app = Flask(__name__, template_folder="../templates", static_folder="../static")
service = EanService()
try:
    service.reload()
except Exception:
    pass


@app.errorhandler(Exception)
def handle_error(exc):
    status = 400 if isinstance(exc, ValueError) else 500
    return jsonify({"ok": False, "error": str(exc)}), status


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/stats")
def api_stats():
    data = service.stats()
    prefix = request.args.get("prefix", "").strip()
    if prefix:
        ps = service.prefix_stats(prefix)
        if ps:
            data["active_prefix"] = ps
    return jsonify({"ok": True, "data": data})


@app.route("/api/records")
def api_records():
    query = request.args.get("q", "")
    status = request.args.get("status", "all")
    prefix = request.args.get("prefix", "")
    page = int(request.args.get("page", 1))
    page_size = int(request.args.get("page_size", 50))
    return jsonify(
        {
            "ok": True,
            "data": service.list_records(
                query=query, status=status, prefix=prefix, page=page, page_size=page_size
            ),
        }
    )


@app.route("/api/gtin/<gtin>")
def api_get_gtin(gtin):
    record = service.get_by_gtin(gtin)
    if not record:
        return jsonify({"ok": False, "error": "未找到该 EAN"}), 404
    return jsonify({"ok": True, "data": record})


@app.route("/api/next")
def api_next():
    prefix = request.args.get("prefix", "")
    slot = service.next_available(prefix)
    if not slot:
        return jsonify({"ok": False, "error": "没有可用的 EAN"}), 404
    return jsonify({"ok": True, "data": slot})


@app.route("/api/pool/register", methods=["POST"])
def api_pool_register():
    data = request.get_json(force=True)
    gtins = data.get("gtins") or []
    if not gtins:
        raise ValueError("请提供 EAN 列表")
    result = service.register_eans_in_pool(gtins)
    return jsonify({"ok": True, "data": result})


@app.route("/api/pool/prepare-assign", methods=["POST"])
def api_pool_prepare_assign():
    data = request.get_json(force=True)
    gtins = data.get("gtins") or []
    if not gtins:
        raise ValueError("请提供 EAN 列表")
    result = service.prepare_eans_for_assign(gtins)
    return jsonify({"ok": True, "data": result})


@app.route("/api/generate", methods=["POST"])
def api_generate():
    data = request.get_json(force=True)
    result = service.generate_ean(
        prefix=data.get("prefix", ""),
        item_code=data.get("item_code", ""),
        auto_next=data.get("auto_next", False),
    )
    return jsonify({"ok": True, "data": result})


@app.route("/api/generate/batch", methods=["POST"])
def api_generate_batch():
    data = request.get_json(force=True)
    result = service.batch_generate_eans(
        prefix=data.get("prefix", ""),
        start_item=data.get("start_item", "0"),
        count=int(data.get("count", 10)),
        auto_import=data.get("auto_import", True),
        alias=data.get("alias", ""),
    )
    return jsonify({"ok": True, "data": result})


@app.route("/api/pool/clear", methods=["POST"])
def api_pool_clear():
    return jsonify({"ok": True, "data": service.clear_pool()})


@app.route("/api/pool/import-excel", methods=["POST"])
def api_pool_import_excel():
    data = request.get_json(force=True) if request.is_json else {}
    path = (data.get("path") or "").strip() or None
    return jsonify({"ok": True, "data": service.import_from_excel(path)})


@app.route("/api/validate", methods=["POST"])
def api_validate():
    data = request.get_json(force=True)
    valid, msg = validate_ean13(data.get("gtin", ""))
    return jsonify({"ok": True, "valid": valid, "message": msg})


@app.route("/api/check-duplicate", methods=["POST"])
def api_check_duplicate():
    data = request.get_json(force=True)
    matches = service.find_duplicates(
        variant=data.get("variant", ""),
        description=data.get("description", ""),
    )
    return jsonify({"ok": True, "duplicates": matches})


@app.route("/api/assign/batch", methods=["POST"])
def api_assign_batch():
    data = request.get_json(force=True)
    items = data.get("items") or []
    auto_save = data.get("auto_save", False)
    result = service.batch_assign_products(items, auto_save=auto_save)
    return jsonify({"ok": True, "data": result})


@app.route("/api/assign", methods=["POST"])
def api_assign():
    data = request.get_json(force=True)
    record = service.assign_product(
        gtin=data.get("gtin"),
        auto_assign=data.get("auto_assign", False),
        prefix=data.get("prefix", ""),
        xgy_art_no=data.get("xgy_art_no"),
        tipologia=data.get("tipologia", ""),
        variant=data.get("variant", ""),
        description=data.get("description", ""),
        marca=data.get("marca", "PALMEEDOR"),
        update_existing=data.get("update_existing", False),
    )
    return jsonify({"ok": True, "data": record})


@app.route("/api/release", methods=["POST"])
def api_release():
    data = request.get_json(force=True)
    record = service.release_gtin(data.get("gtin", ""))
    return jsonify({"ok": True, "data": record})


@app.route("/api/save", methods=["POST"])
def api_save():
    backup = service.save()
    return jsonify({"ok": True, "backup": backup})


@app.route("/api/reload", methods=["POST"])
def api_reload():
    service.reload()
    return jsonify({"ok": True, "data": service.stats()})


@app.route("/api/open-excel-folder", methods=["POST"])
def api_open_excel_folder():
    data = request.get_json(force=True) if request.is_json else {}
    path = (data.get("path") or str(service.excel_path)).strip()
    if not path:
        raise ValueError("请先设置 Excel 路径")
    folder = Path(path).parent
    if not folder.exists():
        raise ValueError(f"文件夹不存在: {folder}")
    if sys.platform == "win32":
        os.startfile(folder)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        os.system(f'open "{folder}"')
    else:
        os.system(f'xdg-open "{folder}"')
    return jsonify({"ok": True, "folder": str(folder)})


@app.route("/api/pick-excel-path", methods=["POST"])
def api_pick_excel_path():
    path = pick_excel_path()
    if not path:
        return jsonify({"ok": False, "error": "未选择文件"}), 400
    return jsonify({"ok": True, "path": path})


@app.route("/api/config", methods=["GET", "POST"])
def api_config():
    if request.method == "GET":
        from .ean_store import pool_file

        return jsonify(
            {
                "ok": True,
                "storage_mode": service.storage_mode,
                "pool_file": str(pool_file()),
                "excel_path": str(service.excel_path),
                "excel_export_path": str(service.excel_path),
                "excel_mode": service.excel_mode,
                "data_dir": str(DATA_DIR),
            }
        )
    data = request.get_json(force=True)
    export_path = (data.get("excel_export_path") or data.get("excel_path") or "").strip()
    if export_path:
        service.set_excel_export_path(export_path)
    return jsonify({"ok": True, "data": service.stats()})


@app.route("/api/workbook/recreate", methods=["POST"])
def api_workbook_recreate():
    return jsonify({"ok": True, "data": service.recreate_auto_workbook()})


def _import_params():
    import_type = request.form.get("import_type", "new_assign")
    operation_date = request.form.get("operation_date", "").strip()
    prefix = request.form.get("prefix", "")
    update_existing = request.form.get("update_existing", "false").lower() == "true"
    if not operation_date:
        from datetime import date

        operation_date = date.today().strftime("%Y-%m-%d")
    return import_type, operation_date, prefix, update_existing


def _get_upload_file():
    if "file" not in request.files:
        raise ValueError("请上传文件")
    file = request.files["file"]
    if not file.filename:
        raise ValueError("请选择文件")
    return file.read(), file.filename


@app.route("/api/import/template")
def api_import_template():
    import_type = request.args.get("type", "new_assign")
    content = build_template_bytes(import_type)
    filename = "EAN导入模板_新分配.xlsx" if import_type == "new_assign" else "EAN导入模板_已有EAN.xlsx"
    return send_file(
        io.BytesIO(content),
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        as_attachment=True,
        download_name=filename,
    )


@app.route("/api/import/preview", methods=["POST"])
def api_import_preview():
    file_bytes, filename = _get_upload_file()
    import_type, operation_date, prefix, update_existing = _import_params()
    result = service.batch_import_preview(
        file_bytes,
        filename,
        import_type=import_type,
        operation_date=operation_date,
        prefix=prefix,
        update_existing=update_existing,
    )
    return jsonify({"ok": True, "data": result})


@app.route("/api/import/execute", methods=["POST"])
def api_import_execute():
    file_bytes, filename = _get_upload_file()
    import_type, operation_date, prefix, update_existing = _import_params()
    result = service.batch_import_execute(
        file_bytes,
        filename,
        import_type=import_type,
        operation_date=operation_date,
        prefix=prefix,
        update_existing=update_existing,
    )
    return jsonify({"ok": True, "data": result})


@app.route("/api/import/log")
def api_import_log():
    limit = int(request.args.get("limit", 200))
    batch_id = request.args.get("batch_id", "")
    return jsonify({"ok": True, "data": service.get_import_log(limit=limit, batch_id=batch_id)})


def main():
    service.reload()
    app.run(host="127.0.0.1", port=5050, debug=False)


if __name__ == "__main__":
    main()
