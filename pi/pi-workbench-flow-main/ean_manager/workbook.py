"""创建默认 GTIN Excel 工作簿。"""

from __future__ import annotations

from pathlib import Path

import pandas as pd
from openpyxl import Workbook

from .config import GTIN_PREFIXES
from .ean_utils import build_ean13

PRODOTTI_SHEET = "Prodotti"
SHEET1_NAME = "Sheet1"

PRODOTTI_COLUMNS = [
    "GTIN *",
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
    "Peso netto",
    "Peso lordo",
    "Unità misura peso",
    "Peso netto imperiale",
    "Peso lordo imperiale",
    "Unità misura peso imperiale",
    "Profondità",
    "Larghezza",
    "Altezza",
    "Unità misura dimensioni",
    "Profondità imperiale",
    "Larghezza imperiale",
    "Altezza imperiale",
    "Unità misura dimensioni imperiale",
    "Tipo confezione",
    "Paesi di vendita",
    "Finalizzato",
    "Stato GTIN",
    "XGY Art.No.",
]


def generate_pool_rows(
    *,
    prefixes: list[str] | None = None,
    count_per_prefix: int = 1000,
    start_item: int = 56000,
) -> list[dict]:
    prefixes = prefixes or GTIN_PREFIXES
    rows: list[dict] = []
    for prefix in prefixes:
        for offset in range(count_per_prefix):
            item_code = str(start_item + offset).zfill(5)[-5:]
            gtin = build_ean13(prefix, item_code)
            rows.append({"GTIN *": gtin, "Stato GTIN": "active"})
    return rows


def create_default_workbook(
    path: Path,
    *,
    prefixes: list[str] | None = None,
    count_per_prefix: int = 1000,
    start_item: int = 56000,
    overwrite: bool = False,
) -> Path:
    path = Path(path)
    if path.exists() and not overwrite:
        return path

    path.parent.mkdir(parents=True, exist_ok=True)
    rows = generate_pool_rows(
        prefixes=prefixes,
        count_per_prefix=count_per_prefix,
        start_item=start_item,
    )
    df = pd.DataFrame(rows, columns=PRODOTTI_COLUMNS)

    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        df.to_excel(writer, sheet_name=PRODOTTI_SHEET, index=False)
        pd.DataFrame(columns=["XGY货号", "对应EAN"]).to_excel(writer, sheet_name=SHEET1_NAME, index=False)

    return path


def create_empty_workbook(path: Path, *, overwrite: bool = False) -> Path:
    """仅含表头、无 EAN 行的空白工作簿。"""
    path = Path(path)
    if path.exists() and not overwrite:
        return path

    path.parent.mkdir(parents=True, exist_ok=True)
    wb = Workbook()
    ws = wb.active
    ws.title = PRODOTTI_SHEET
    ws.append(PRODOTTI_COLUMNS)
    ws1 = wb.create_sheet(SHEET1_NAME)
    ws1.append(["XGY货号", "对应EAN"])
    wb.save(path)
    return path
