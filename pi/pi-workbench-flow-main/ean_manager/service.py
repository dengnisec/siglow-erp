from __future__ import annotations

import shutil
from datetime import datetime
from pathlib import Path

import pandas as pd

from .batch_import import parse_import_rows, read_import_file
from .config import DEFAULT_PRODUCT_VALUES, load_config, resolve_excel_path, resolve_storage_mode, save_config
from .ean_store import clear_pool_file, load_pool, pool_file, save_pool
from .ean_utils import build_ean13, calc_check_digit, normalize_gtin, parse_segment_parts, validate_ean13
from .import_log import append_entries, list_entries
from .workbook import PRODOTTI_COLUMNS, create_default_workbook

PRODOTTI_SHEET = "Prodotti"
SHEET1_NAME = "Sheet1"
GTIN_COLUMN = "GTIN *"
BATCH_PREVIEW_ROWS = 50
MAX_BATCH_GENERATE = 5000


def _batch_row_dict(
    *,
    index: int,
    gtin: str,
    in_pool: bool,
    used: bool | None,
    product=None,
) -> dict:
    return {
        "index": index,
        "GTIN": gtin,
        "prefix": gtin[:7],
        "item_code": gtin[7:12],
        "check_digit": gtin[12],
        "in_pool": in_pool,
        "used": used,
        "product": product,
    }


def _is_used(row: pd.Series) -> bool:
    variant = row.get("Variante prodotto")
    desc = row.get("Descrizione prodotto *")
    variant_text = "" if pd.isna(variant) else str(variant).strip()
    desc_text = "" if pd.isna(desc) else str(desc).strip()
    return bool(variant_text or desc_text)


def _used_mask(df: pd.DataFrame) -> pd.Series:
    variant_col = df["Variante prodotto"] if "Variante prodotto" in df.columns else pd.Series("", index=df.index)
    desc_col = df["Descrizione prodotto *"] if "Descrizione prodotto *" in df.columns else pd.Series("", index=df.index)
    variant = variant_col.fillna("").astype(str).str.strip()
    desc = desc_col.fillna("").astype(str).str.strip()
    return (variant != "") | (desc != "")


def _normalized_gtin_series(df: pd.DataFrame) -> pd.Series:
    return df[GTIN_COLUMN].map(normalize_gtin)


def _discovered_prefixes(gtin_series: pd.Series) -> list[str]:
    return sorted({p for p in gtin_series.dropna().str[:7].unique().tolist() if p})


def _row_to_dict(row: pd.Series) -> dict:
    result = {}
    for col in row.index:
        val = row[col]
        if pd.isna(val):
            result[col] = None
        elif isinstance(val, float) and val == int(val):
            result[col] = int(val)
        else:
            result[col] = val
    result["GTIN"] = normalize_gtin(result.get(GTIN_COLUMN))
    result["_used"] = _is_used(row)
    return result


class EanService:
    def __init__(self, excel_path: str | None = None):
        config = load_config()
        self.storage_mode = resolve_storage_mode(config)
        self.excel_path = Path(excel_path) if excel_path else resolve_excel_path(config)
        self.excel_mode = config.get("excel_mode", "export")
        self._df: pd.DataFrame | None = None
        self._sheet1: pd.DataFrame | None = None
        self._columns: list[str] = list(PRODOTTI_COLUMNS)
        self._gtin_index_cache: dict[str, int] | None = None
        self._pool_prefixes_cache: set[str] | None = None
        self._used_gtins_cache: set[str] | None = None
        self._prefix_meta: dict[str, dict] = {}

    def _empty_df(self) -> pd.DataFrame:
        return pd.DataFrame(columns=PRODOTTI_COLUMNS)

    def _persist_local(self) -> None:
        if self.storage_mode != "local":
            return
        save_pool(self.df, self._sheet1, prefix_meta=self._prefix_meta)

    def _prefix_alias(self, prefix: str) -> str | None:
        meta = self._prefix_meta.get(prefix) or {}
        alias = str(meta.get("alias") or "").strip()
        return alias or None

    def set_prefix_alias(self, prefix: str, alias: str) -> None:
        prefix = "".join(c for c in prefix if c.isdigit())[:7]
        if len(prefix) < 7:
            return
        alias = alias.strip()
        if alias:
            self._prefix_meta[prefix] = {"alias": alias}
        elif prefix in self._prefix_meta:
            del self._prefix_meta[prefix]
        if self.storage_mode == "local":
            save_pool(self.df, self._sheet1, prefix_meta=self._prefix_meta)

    def _commit_df(self, df: pd.DataFrame) -> None:
        self._df = df
        self._invalidate_caches()
        self._persist_local()

    def ensure_workbook(self, *, recreate: bool = False) -> Path:
        if self.excel_path.exists() and not recreate:
            return self.excel_path
        create_default_workbook(self.excel_path, overwrite=recreate)
        return self.excel_path

    def _invalidate_caches(self) -> None:
        self._gtin_index_cache = None
        self._pool_prefixes_cache = None
        self._used_gtins_cache = None

    def reload(self) -> None:
        if self.storage_mode == "local":
            records, sheet1, prefix_meta = load_pool()
            self._prefix_meta = prefix_meta or {}
            if records:
                self._df = pd.DataFrame(records)
                for col in PRODOTTI_COLUMNS:
                    if col not in self._df.columns:
                        self._df[col] = None
                self._df = self._df[PRODOTTI_COLUMNS]
            else:
                self._df = self._empty_df()
            self._sheet1 = sheet1
            self._columns = list(PRODOTTI_COLUMNS)
            self._invalidate_caches()
            return

        self.ensure_workbook()
        self._df = pd.read_excel(self.excel_path, sheet_name=PRODOTTI_SHEET, dtype=str)
        self._columns = list(self._df.columns)
        self._invalidate_caches()
        try:
            self._sheet1 = pd.read_excel(self.excel_path, sheet_name=SHEET1_NAME, dtype=str)
        except Exception:
            self._sheet1 = pd.DataFrame()

    def set_excel_export_path(self, path: str) -> None:
        self.excel_path = Path(path)
        config = load_config()
        config["excel_export_path"] = str(path)
        config["excel_path"] = str(path)
        save_config(config)

    def set_excel_path(self, path: str, *, mode: str = "custom") -> None:
        self.set_excel_export_path(path)
        self.excel_mode = mode
        config = load_config()
        config["excel_mode"] = mode
        save_config(config)

    def use_auto_workbook(self) -> None:
        path = resolve_excel_path({"excel_mode": "export"})
        self.set_excel_export_path(str(path))

    def recreate_auto_workbook(self) -> dict:
        create_default_workbook(self.excel_path, overwrite=True)
        return self.import_from_excel(str(self.excel_path))

    def clear_pool(self) -> dict:
        """清空系统内所有 EAN 数据（本地 JSON）。"""
        self._sheet1 = pd.DataFrame(columns=["XGY货号", "对应EAN"])
        self._prefix_meta = {}
        self._commit_df(self._empty_df())
        if self.storage_mode == "local":
            clear_pool_file()
        return self.stats()

    def import_from_excel(self, path: str | None = None) -> dict:
        """从 Excel 加载数据到系统（合并/覆盖内存与本地 JSON）。"""
        excel = Path(path or self.excel_path)
        if not excel.exists():
            raise FileNotFoundError(f"找不到 Excel 文件: {excel}")
        df = pd.read_excel(excel, sheet_name=PRODOTTI_SHEET, dtype=str)
        for col in PRODOTTI_COLUMNS:
            if col not in df.columns:
                df[col] = None
        df = df[PRODOTTI_COLUMNS]
        try:
            sheet1 = pd.read_excel(excel, sheet_name=SHEET1_NAME, dtype=str)
        except Exception:
            sheet1 = pd.DataFrame(columns=["XGY货号", "对应EAN"])
        self._sheet1 = sheet1
        self._columns = list(PRODOTTI_COLUMNS)
        self._commit_df(df)
        return self.stats()

    @property
    def df(self) -> pd.DataFrame:
        if self._df is None:
            self.reload()
        return self._df  # type: ignore[return-value]

    def stats(self) -> dict:
        df = self.df
        total = len(df)
        gtin_series = _normalized_gtin_series(df)
        used_mask = _used_mask(df)
        used = int(used_mask.sum())
        valid_mask = gtin_series.notna()
        prefix_stats = []

        for prefix in _discovered_prefixes(gtin_series):
            mask = valid_mask & gtin_series.str.startswith(prefix, na=False)
            sub_total = int(mask.sum())
            if sub_total == 0:
                continue
            sub_used = int(used_mask[mask].sum())
            prefix_stats.append(
                {
                    "prefix": prefix,
                    "alias": self._prefix_alias(prefix),
                    "total": sub_total,
                    "used": sub_used,
                    "available": sub_total - sub_used,
                }
            )

        invalid_count = int((~valid_mask).sum())
        if invalid_count:
            invalid_mask = ~valid_mask
            sub_used = int(used_mask[invalid_mask].sum())
            prefix_stats.append(
                {
                    "prefix": "",
                    "label": "无效/空 EAN",
                    "total": invalid_count,
                    "used": sub_used,
                    "available": invalid_count - sub_used,
                }
            )

        return {
            "storage_mode": self.storage_mode,
            "pool_file": str(pool_file()),
            "excel_path": str(self.excel_path),
            "excel_mode": self.excel_mode,
            "excel_exists": self.excel_path.exists(),
            "total": total,
            "used": used,
            "available": total - used,
            "prefixes": prefix_stats,
            "prefix_total_listed": sum(p["total"] for p in prefix_stats),
        }

    def prefix_stats(self, prefix: str) -> dict | None:
        prefix = "".join(c for c in prefix if c.isdigit())[:7]
        if len(prefix) < 7:
            return None
        df = self.df
        gtin_series = _normalized_gtin_series(df)
        used_mask = _used_mask(df)
        mask = gtin_series.str.startswith(prefix, na=False)
        sub_total = int(mask.sum())
        if sub_total == 0:
            return {
                "prefix": prefix,
                "alias": self._prefix_alias(prefix),
                "total": 0,
                "used": 0,
                "available": 0,
                "in_pool": False,
            }
        sub_used = int(used_mask[mask].sum())
        return {
            "prefix": prefix,
            "alias": self._prefix_alias(prefix),
            "total": sub_total,
            "used": sub_used,
            "available": sub_total - sub_used,
            "in_pool": True,
        }

    def list_records(
        self,
        *,
        query: str = "",
        status: str = "all",
        prefix: str = "",
        page: int = 1,
        page_size: int = 50,
    ) -> dict:
        df = self.df.copy()
        records = [_row_to_dict(row) for _, row in df.iterrows()]

        if status == "used":
            records = [r for r in records if r["_used"]]
        elif status == "available":
            records = [r for r in records if not r["_used"]]

        if prefix:
            records = [r for r in records if r["GTIN"] and r["GTIN"].startswith(prefix)]

        if query:
            q = query.lower().strip()
            records = [
                r
                for r in records
                if q in (r.get("GTIN") or "").lower()
                or q in str(r.get("Variante prodotto") or "").lower()
                or q in str(r.get("Descrizione prodotto *") or "").lower()
                or q in str(r.get("XGY Art.No.") or "").lower()
                or q in str(r.get("Tipologia di prodotto") or "").lower()
            ]

        total = len(records)
        start = (page - 1) * page_size
        end = start + page_size
        return {
            "total": total,
            "page": page,
            "page_size": page_size,
            "records": records[start:end],
        }

    def get_by_gtin(self, gtin: str) -> dict | None:
        normalized = normalize_gtin(gtin)
        if not normalized:
            return None
        df = self.df
        for _, row in df.iterrows():
            if normalize_gtin(row[GTIN_COLUMN]) == normalized:
                return _row_to_dict(row)
        return None

    def find_duplicates(self, *, variant: str = "", description: str = "") -> list[dict]:
        df = self.df
        matches = []
        variant_q = variant.strip().lower()
        desc_q = description.strip().lower()
        for _, row in df.iterrows():
            if not _is_used(row):
                continue
            row_variant = str(row.get("Variante prodotto") or "").strip().lower()
            row_desc = str(row.get("Descrizione prodotto *") or "").strip().lower()
            if variant_q and row_variant == variant_q:
                matches.append(_row_to_dict(row))
            elif desc_q and desc_q in row_desc:
                matches.append(_row_to_dict(row))
        return matches

    def next_available(self, prefix: str = "", exclude: set[str] | None = None) -> dict | None:
        df = self.df
        excluded = exclude or set()
        for _, row in df.iterrows():
            gtin = normalize_gtin(row[GTIN_COLUMN])
            if not gtin or gtin in excluded:
                continue
            if prefix and not gtin.startswith(prefix):
                continue
            if not _is_used(row):
                valid, msg = validate_ean13(gtin)
                return {
                    "GTIN": gtin,
                    "valid": valid,
                    "message": msg if valid else msg,
                    "row_index": int(row.name),
                }
        return None

    def _pool_lookup(self) -> dict[str, dict]:
        """一次遍历构建 GTIN 池查找表。"""
        df = self.df
        gtin_series = _normalized_gtin_series(df)
        used_mask = _used_mask(df)
        lookup: dict[str, dict] = {}
        for i in range(len(df)):
            gtin = gtin_series.iat[i]
            if not gtin or pd.isna(gtin):
                continue
            used = bool(used_mask.iat[i])
            product = None
            if used:
                row = df.iloc[i]
                product = row.get("Variante prodotto") or row.get("Descrizione prodotto *")
            lookup[gtin] = {"used": used, "product": product if used else None}
        return lookup

    def _status_from_lookup(self, gtin: str, lookup: dict[str, dict]) -> dict:
        info = lookup.get(gtin)
        if not info:
            return {
                "GTIN": gtin,
                "prefix": gtin[:7],
                "item_code": gtin[7:12],
                "check_digit": gtin[12],
                "in_pool": False,
                "used": None,
                "product": None,
            }
        return {
            "GTIN": gtin,
            "prefix": gtin[:7],
            "item_code": gtin[7:12],
            "check_digit": gtin[12],
            "in_pool": True,
            "used": info["used"],
            "product": info["product"],
        }

    def _ean_status(self, gtin: str) -> dict:
        lookup = self._pool_lookup()
        return self._status_from_lookup(gtin, lookup)

    def generate_ean(
        self,
        *,
        prefix: str,
        item_code: str = "",
        auto_next: bool = False,
    ) -> dict:
        prefix = prefix.strip()
        item_code = item_code.strip()

        if auto_next and not item_code:
            prefix_digits = "".join(ch for ch in prefix if ch.isdigit())[:7]
            if len(prefix_digits) < 7:
                raise ValueError("自动模式需要 7 位号段前缀")
            slot = self.next_available(prefix_digits)
            if not slot:
                raise ValueError(f"号段 {prefix_digits} 没有可用的 EAN")
            result = self._ean_status(slot["GTIN"])
            result["source"] = "pool_next"
            return result

        gtin = build_ean13(prefix, item_code)
        result = self._ean_status(gtin)
        result["source"] = "generated"
        return result

    def batch_generate_eans(
        self,
        *,
        prefix: str,
        start_item: str = "0",
        count: int = 10,
        preview_limit: int = BATCH_PREVIEW_ROWS,
        auto_import: bool = True,
        alias: str = "",
    ) -> dict:
        if count < 1 or count > MAX_BATCH_GENERATE:
            raise ValueError(f"生成数量需在 1–{MAX_BATCH_GENERATE} 之间")

        prefix7, start5 = parse_segment_parts(prefix, start_item)
        start_num = int(start5)
        preview_limit = max(1, min(preview_limit, count))

        prefix_in_pool = prefix7 in self._pool_prefixes()
        gtins: list[str] = []
        row_flags: list[dict] | None = []
        preview_rows: list[dict] = []
        available = 0
        used_count = 0
        not_in_pool = 0
        all_not_in_pool = False

        if not prefix_in_pool:
            for offset in range(count):
                item5 = str(start_num + offset).zfill(5)[-5:]
                gtin12 = prefix7 + item5
                gtin = gtin12 + str(calc_check_digit(gtin12))
                gtins.append(gtin)
                not_in_pool += 1
                if len(preview_rows) < preview_limit:
                    preview_rows.append(
                        _batch_row_dict(
                            index=offset + 1,
                            gtin=gtin,
                            in_pool=False,
                            used=None,
                        )
                    )
            prefix_total = 0
            prefix_available = 0
            row_flags = None
            all_not_in_pool = True
        else:
            index = self._gtin_index()
            used_gtins = self._used_gtins()
            prefix_total = sum(1 for gtin in index if gtin.startswith(prefix7))
            prefix_available = sum(
                1 for gtin in index if gtin.startswith(prefix7) and gtin not in used_gtins
            )
            for offset in range(count):
                item5 = str(start_num + offset).zfill(5)[-5:]
                gtin = build_ean13(prefix7, item5)
                in_pool = gtin in index
                used = gtin in used_gtins if in_pool else None
                gtins.append(gtin)
                row_flags.append({"in_pool": in_pool, "used": used})
                if in_pool and not used:
                    available += 1
                elif in_pool and used:
                    used_count += 1
                else:
                    not_in_pool += 1
                if len(preview_rows) < preview_limit:
                    preview_rows.append(
                        _batch_row_dict(
                            index=offset + 1,
                            gtin=gtin,
                            in_pool=in_pool,
                            used=used,
                        )
                    )

        imported_count = 0
        if auto_import and gtins:
            reg = self.register_eans_in_pool(gtins)
            imported_count = len(reg["added"])
            if imported_count:
                not_in_pool = max(0, not_in_pool - imported_count)
                available += imported_count
                prefix_total += imported_count
                prefix_available += imported_count
                all_not_in_pool = False
                row_flags = [{"in_pool": True, "used": False} for _ in gtins]
                for row in preview_rows:
                    row["in_pool"] = True
                    row["used"] = False

        saved_alias = None
        if alias.strip() and (auto_import or imported_count > 0 or prefix_in_pool):
            self.set_prefix_alias(prefix7, alias.strip())
            saved_alias = alias.strip()

        return {
            "prefix": prefix7,
            "alias": saved_alias or self._prefix_alias(prefix7),
            "start_item": str(start_num).zfill(5)[-5:],
            "count": count,
            "auto_import": auto_import,
            "imported_count": imported_count,
            "summary": {
                "total": count,
                "in_pool": count - not_in_pool,
                "available": available,
                "used": used_count,
                "not_in_pool": not_in_pool,
                "prefix_available": prefix_available,
                "prefix_total": prefix_total,
            },
            "gtins": gtins,
            "row_flags": row_flags,
            "all_not_in_pool": all_not_in_pool and imported_count == 0,
            "rows": preview_rows,
            "rows_truncated": count > preview_limit,
            "preview_limit": preview_limit,
        }

    def _ean_status_light(self, gtin: str, *, used: bool = False, product=None) -> dict:
        return {
            "GTIN": gtin,
            "prefix": gtin[:7],
            "item_code": gtin[7:12],
            "check_digit": gtin[12],
            "in_pool": True,
            "used": used,
            "product": product,
        }

    def _gtin_index(self) -> dict[str, int]:
        if self._gtin_index_cache is not None:
            return self._gtin_index_cache
        gtin_series = _normalized_gtin_series(self.df)
        mapping: dict[str, int] = {}
        for i, gtin in enumerate(gtin_series):
            if gtin and not pd.isna(gtin):
                mapping[gtin] = self.df.index[i]
        self._gtin_index_cache = mapping
        return mapping

    def _used_gtins(self) -> set[str]:
        if self._used_gtins_cache is not None:
            return self._used_gtins_cache
        gtin_series = _normalized_gtin_series(self.df)
        used_mask = _used_mask(self.df)
        used = {
            gtin_series.iat[i]
            for i in range(len(self.df))
            if used_mask.iat[i] and gtin_series.iat[i] and not pd.isna(gtin_series.iat[i])
        }
        self._used_gtins_cache = used
        return used

    def _pool_prefixes(self) -> set[str]:
        if self._pool_prefixes_cache is not None:
            return self._pool_prefixes_cache
        gtins = _normalized_gtin_series(self.df).dropna()
        self._pool_prefixes_cache = set(gtins.str[:7].unique())
        return self._pool_prefixes_cache

    def register_eans_in_pool(self, gtins: list[str]) -> dict:
        """将生成的 EAN 追加到分配表（内存），增加总 EAN 数量。"""
        df = self.df
        index = self._gtin_index()
        new_rows: list[dict] = []
        added: list[str] = []
        skipped: list[dict] = []

        for gtin_raw in gtins:
            valid, msg = validate_ean13(gtin_raw)
            if not valid:
                skipped.append({"gtin": gtin_raw, "reason": msg})
                continue
            gtin = msg

            if gtin in index:
                row = df.loc[index[gtin]]
                if _is_used(row):
                    skipped.append(
                        {
                            "gtin": gtin,
                            "reason": f"已被占用：{row.get('Descrizione prodotto *') or row.get('Variante prodotto')}",
                        }
                    )
                else:
                    skipped.append({"gtin": gtin, "reason": "已在分配表中"})
                continue

            new_row = {col: None for col in self._columns}
            new_row[GTIN_COLUMN] = gtin
            if "Stato GTIN" in self._columns:
                new_row["Stato GTIN"] = "active"
            new_rows.append(new_row)
            added.append(gtin)
            index[gtin] = -1

        if new_rows:
            df = pd.concat([df, pd.DataFrame(new_rows)], ignore_index=True)
            self._commit_df(df)

        return {
            "added": added,
            "skipped": skipped,
        }

    def prepare_eans_for_assign(self, gtins: list[str]) -> dict:
        """注册缺失 EAN 到分配表；优先返回池中空闲 EAN，再返回新加入的。"""
        index = self._gtin_index()
        df = self.df
        to_register: list[str] = []
        ready_available: list[dict] = []
        failed: list[dict] = []

        seen: set[str] = set()
        for gtin_raw in gtins:
            valid, msg = validate_ean13(gtin_raw)
            if not valid:
                failed.append({"gtin": gtin_raw, "reason": msg})
                continue
            gtin = msg
            if gtin in seen:
                continue
            seen.add(gtin)

            if gtin not in index:
                to_register.append(gtin)
            else:
                row = df.loc[index[gtin]]
                if _is_used(row):
                    failed.append({"gtin": gtin, "reason": "已被占用"})
                else:
                    ready_available.append(
                        {
                            "gtin": gtin,
                            "ok": True,
                            "status": self._ean_status_light(gtin),
                            "newly_added": False,
                        }
                    )

        ready_new: list[dict] = []
        if to_register:
            reg = self.register_eans_in_pool(to_register)
            for gtin in reg["added"]:
                ready_new.append(
                    {
                        "gtin": gtin,
                        "ok": True,
                        "status": self._ean_status_light(gtin),
                        "newly_added": True,
                    }
                )
            for item in reg["skipped"]:
                if item["gtin"] in to_register:
                    failed.append({"gtin": item["gtin"], "ok": False, "reason": item["reason"]})

        ready = ready_available + ready_new
        return {
            "ready": ready,
            "failed": failed,
            "added_count": len(ready_new),
            "available_count": len(ready_available),
            "stats": self.stats(),
        }

    def batch_assign_products(
        self,
        items: list[dict],
        *,
        auto_save: bool = False,
    ) -> dict:
        if not items:
            raise ValueError("没有可登记的数据")

        success: list[dict] = []
        failed: list[dict] = []
        index = self._gtin_index()
        df = self.df

        for i, item in enumerate(items):
            gtin_raw = item.get("gtin", "")
            variant = str(item.get("variant", "")).strip()
            description = str(item.get("description", "")).strip()
            tipologia = str(item.get("tipologia", "")).strip()
            marca = str(item.get("marca", "PALMEEDOR")).strip()
            xgy = str(item.get("xgy_art_no") or item.get("xgy") or "").strip()

            valid, msg = validate_ean13(gtin_raw)
            if not valid:
                failed.append({"gtin": gtin_raw, "index": i + 1, "reason": msg})
                continue
            gtin = msg

            if not variant and not description:
                failed.append({"gtin": gtin, "index": i + 1, "reason": "型号和描述不能同时为空"})
                continue

            if gtin not in index:
                failed.append({"gtin": gtin, "index": i + 1, "reason": "不在分配表中"})
                continue

            row_idx = index[gtin]
            existing = df.loc[row_idx]
            if _is_used(existing):
                failed.append({"gtin": gtin, "index": i + 1, "reason": "已被占用"})
                continue

            dupes = self.find_duplicates(variant=variant, description=description)
            dupes = [d for d in dupes if d["GTIN"] != gtin]
            if dupes:
                failed.append(
                    {
                        "gtin": gtin,
                        "index": i + 1,
                        "reason": f"产品可能重复：{', '.join(d['GTIN'] for d in dupes[:3])}",
                    }
                )
                continue

            updates = {
                **DEFAULT_PRODUCT_VALUES,
                "Tipologia di prodotto": tipologia or None,
                "Variante prodotto": variant or None,
                "Descrizione prodotto *": description or None,
                "Marca *": marca or DEFAULT_PRODUCT_VALUES["Marca *"],
            }
            if xgy:
                updates["XGY Art.No."] = xgy

            for col, val in updates.items():
                if col in df.columns and val is not None:
                    df.at[row_idx, col] = str(val) if not isinstance(val, (int, float)) else val

            if xgy and self._sheet1 is not None and len(self._sheet1.columns) >= 2:
                self._upsert_sheet1_mapping(xgy, gtin)

            success.append({"gtin": gtin, "index": i + 1})

        self._commit_df(df)

        backup = None
        if auto_save and success:
            backup = self.save()

        return {
            "success_count": len(success),
            "failed_count": len(failed),
            "success": success,
            "failed": failed,
            "backup": backup,
            "stats": self.stats(),
        }

    def batch_import_preview(
        self,
        file_bytes: bytes,
        filename: str,
        *,
        import_type: str,
        operation_date: str,
        prefix: str = "",
        update_existing: bool = False,
    ) -> dict:
        df = read_import_file(file_bytes, filename)
        rows = parse_import_rows(df, import_type=import_type, default_operation_date=operation_date)
        results = self._process_batch_rows(
            rows,
            import_type=import_type,
            prefix=prefix,
            update_existing=update_existing,
            dry_run=True,
        )
        return results

    def batch_import_execute(
        self,
        file_bytes: bytes,
        filename: str,
        *,
        import_type: str,
        operation_date: str,
        prefix: str = "",
        update_existing: bool = False,
    ) -> dict:
        df = read_import_file(file_bytes, filename)
        rows = parse_import_rows(df, import_type=import_type, default_operation_date=operation_date)
        results = self._process_batch_rows(
            rows,
            import_type=import_type,
            prefix=prefix,
            update_existing=update_existing,
            dry_run=False,
        )
        if results["log_entries"]:
            batch_id = append_entries(results["log_entries"])
            results["batch_id"] = batch_id
        return results

    def get_import_log(self, *, limit: int = 200, batch_id: str = "") -> list[dict]:
        return list_entries(limit=limit, batch_id=batch_id)

    def _process_batch_rows(
        self,
        rows: list[dict],
        *,
        import_type: str,
        prefix: str,
        update_existing: bool,
        dry_run: bool,
    ) -> dict:
        if import_type not in ("new_assign", "existing_ean"):
            raise ValueError("import_type 必须为 new_assign 或 existing_ean")

        assigned_in_batch: set[str] = set()
        results: list[dict] = []
        log_entries: list[dict] = []
        success = skipped = failed = 0

        for row in rows:
            outcome = self._process_batch_row(
                row,
                import_type=import_type,
                prefix=prefix,
                update_existing=update_existing,
                assigned_in_batch=assigned_in_batch,
                dry_run=dry_run,
            )
            results.append(outcome)
            log_entries.append(
                {
                    "operation_date": row["operation_date"],
                    "import_type": import_type,
                    "row_num": row["row_num"],
                    "gtin": outcome.get("gtin", ""),
                    "xgy_art_no": row.get("xgy_art_no", ""),
                    "tipologia": row.get("tipologia", ""),
                    "variant": row.get("variant", ""),
                    "description": row.get("description", ""),
                    "marca": row.get("marca", ""),
                    "status": outcome["status"],
                    "message": outcome.get("message", ""),
                }
            )
            if outcome["status"] == "success":
                success += 1
                if outcome.get("gtin"):
                    assigned_in_batch.add(outcome["gtin"])
            elif outcome["status"] == "skipped":
                skipped += 1
            else:
                failed += 1

        return {
            "dry_run": dry_run,
            "import_type": import_type,
            "summary": {
                "total": len(rows),
                "success": success,
                "skipped": skipped,
                "failed": failed,
            },
            "rows": results,
            "log_entries": [] if dry_run else log_entries,
        }

    def _process_batch_row(
        self,
        row: dict,
        *,
        import_type: str,
        prefix: str,
        update_existing: bool,
        assigned_in_batch: set[str],
        dry_run: bool,
    ) -> dict:
        base = {
            "row_num": row["row_num"],
            "variant": row.get("variant", ""),
            "description": row.get("description", ""),
            "operation_date": row.get("operation_date", ""),
        }

        if not row.get("variant", "").strip() and not row.get("description", "").strip():
            return {**base, "status": "failed", "message": "产品型号和描述不能同时为空"}

        if import_type == "new_assign":
            slot = self.next_available(prefix, exclude=assigned_in_batch)
            if not slot:
                return {**base, "status": "failed", "message": "没有可用的 EAN 编号"}
            if not slot["valid"]:
                return {**base, "status": "failed", "gtin": slot["GTIN"], "message": slot["message"]}
            gtin = slot["GTIN"]
            action = "assign_new"
        else:
            valid, msg = validate_ean13(row.get("gtin", ""))
            if not valid:
                return {**base, "status": "failed", "message": msg}
            gtin = msg
            existing = self.get_by_gtin(gtin)
            if not existing:
                return {**base, "status": "failed", "gtin": gtin, "message": f"EAN {gtin} 不在分配表中"}
            if existing["_used"]:
                if not update_existing:
                    return {
                        **base,
                        "status": "skipped",
                        "gtin": gtin,
                        "message": f"EAN 已被占用：{existing.get('Descrizione prodotto *') or existing.get('Variante prodotto')}",
                    }
                action = "update_existing"
            else:
                action = "register_existing"

        dupes = self.find_duplicates(
            variant=row.get("variant", ""),
            description=row.get("description", ""),
        )
        dupes = [d for d in dupes if d["GTIN"] != gtin]
        if dupes:
            return {
                **base,
                "status": "failed",
                "gtin": gtin,
                "action": action,
                "message": f"产品可能重复：{', '.join(d['GTIN'] for d in dupes[:3])}",
            }

        if dry_run:
            return {
                **base,
                "status": "success",
                "gtin": gtin,
                "action": action,
                "message": "预览通过",
            }

        try:
            self.assign_product(
                gtin=gtin,
                auto_assign=False,
                xgy_art_no=row.get("xgy_art_no") or None,
                tipologia=row.get("tipologia", ""),
                variant=row.get("variant", ""),
                description=row.get("description", ""),
                marca=row.get("marca", "PALMEEDOR"),
                update_existing=update_existing or action == "update_existing",
            )
            return {
                **base,
                "status": "success",
                "gtin": gtin,
                "action": action,
                "message": "导入成功",
            }
        except ValueError as exc:
            return {**base, "status": "failed", "gtin": gtin, "message": str(exc)}

    def assign_product(
        self,
        *,
        gtin: str | None = None,
        auto_assign: bool = False,
        prefix: str = "",
        xgy_art_no: str | None = None,
        tipologia: str = "",
        variant: str = "",
        description: str = "",
        marca: str = "PALMEEDOR",
        update_existing: bool = False,
    ) -> dict:
        df = self.df

        if auto_assign:
            slot = self.next_available(prefix)
            if not slot:
                raise ValueError("没有可用的 EAN 编号")
            gtin = slot["GTIN"]
        else:
            valid, msg = validate_ean13(gtin or "")
            if not valid:
                raise ValueError(msg)
            gtin = msg

        duplicates = self.find_duplicates(variant=variant, description=description)
        duplicates = [d for d in duplicates if d["GTIN"] != gtin]
        if duplicates:
            raise ValueError(
                f"可能存在重复产品：{', '.join(d['GTIN'] for d in duplicates[:3])}"
            )

        row_idx = None
        for idx, row in df.iterrows():
            if normalize_gtin(row[GTIN_COLUMN]) == gtin:
                row_idx = idx
                break
        if row_idx is None:
            raise ValueError(f"EAN {gtin} 不在分配表中")

        existing = df.loc[row_idx]
        if _is_used(existing) and not update_existing:
            raise ValueError(
                f"EAN {gtin} 已被使用：{existing.get('Descrizione prodotto *') or existing.get('Variante prodotto')}"
            )

        if not variant.strip() and not description.strip():
            raise ValueError("产品型号或描述至少填写一项")

        updates = {
            **DEFAULT_PRODUCT_VALUES,
            "Tipologia di prodotto": tipologia.strip() or None,
            "Variante prodotto": variant.strip() or None,
            "Descrizione prodotto *": description.strip() or None,
            "Marca *": marca.strip() or DEFAULT_PRODUCT_VALUES["Marca *"],
        }
        if xgy_art_no:
            updates["XGY Art.No."] = xgy_art_no.strip()

        for col, val in updates.items():
            if col in df.columns and val is not None:
                df.at[row_idx, col] = str(val) if not isinstance(val, (int, float)) else val

        if xgy_art_no and self._sheet1 is not None and len(self._sheet1.columns) >= 2:
            self._upsert_sheet1_mapping(xgy_art_no.strip(), gtin)

        self._commit_df(df)
        return self.get_by_gtin(gtin)  # type: ignore[return-value]

    def _upsert_sheet1_mapping(self, xgy_art_no: str, gtin: str) -> None:
        if self._sheet1 is None or len(self._sheet1.columns) < 2:
            return
        xgy_col = self._sheet1.columns[0]
        ean_col = self._sheet1.columns[1]
        mask = self._sheet1[xgy_col].astype(str).str.strip() == xgy_art_no
        if mask.any():
            self._sheet1.loc[mask, ean_col] = gtin
        else:
            new_row = {xgy_col: xgy_art_no, ean_col: gtin}
            self._sheet1 = pd.concat(
                [self._sheet1, pd.DataFrame([new_row])], ignore_index=True
            )

    def release_gtin(self, gtin: str) -> dict:
        """Clear product info from an EAN slot (mark as available)."""
        normalized = normalize_gtin(gtin)
        if not normalized:
            raise ValueError("无效的 EAN")
        df = self.df
        clear_cols = [
            "Categoria GPC",
            "Contenuto *",
            "Unità misura contenuto *",
            "Lingua",
            "Marca *",
            "Sottomarca",
            "Tipologia di prodotto",
            "Variante prodotto",
            "Descrizione prodotto *",
            "URL dell'immagine",
            "Sito web",
            "Tipo confezione",
            "Paesi di vendita",
            "Finalizzato",
            "XGY Art.No.",
        ]
        for idx, row in df.iterrows():
            if normalize_gtin(row[GTIN_COLUMN]) == normalized:
                for col in clear_cols:
                    if col in df.columns:
                        df.at[idx, col] = None
                if "Stato GTIN" in df.columns:
                    df.at[idx, "Stato GTIN"] = "active"
                self._commit_df(df)
                return self.get_by_gtin(normalized)  # type: ignore[return-value]
        raise ValueError(f"未找到 EAN {normalized}")

    def save(self) -> str:
        path = self.excel_path
        path.parent.mkdir(parents=True, exist_ok=True)
        backup_path = ""

        if path.exists():
            backup_dir = path.parent / "backups"
            backup_dir.mkdir(exist_ok=True)
            timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            backup = backup_dir / f"{path.stem}_backup_{timestamp}{path.suffix}"
            shutil.copy2(path, backup)
            backup_path = str(backup)

        df = self.df
        sheet1 = self._sheet1 if self._sheet1 is not None else pd.DataFrame(columns=["XGY货号", "对应EAN"])
        with pd.ExcelWriter(path, engine="openpyxl") as writer:
            df.to_excel(writer, sheet_name=PRODOTTI_SHEET, index=False)
            sheet1.to_excel(writer, sheet_name=SHEET1_NAME, index=False)

        return backup_path or str(path)
