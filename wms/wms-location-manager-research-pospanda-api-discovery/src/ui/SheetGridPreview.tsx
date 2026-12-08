import { useMemo } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type { A4LayoutConfig } from "../services/printing/labelTypes.js";
import {
  computeSheetLabelSize,
  sheetPaperSizeMm,
} from "../services/printing/labelValidation.js";

interface SheetGridPreviewProps {
  sheet: A4LayoutConfig;
  fitErrorText?: string;
}

export function SheetGridPreview({
  sheet,
  fitErrorText,
}: SheetGridPreviewProps) {
  const { t } = useTranslation();
  const errorText = fitErrorText ?? t("print.sheetFitError");
  const paper = useMemo(() => sheetPaperSizeMm(sheet), [sheet]);
  const sized = useMemo(() => {
    try {
      return computeSheetLabelSize(sheet);
    } catch {
      return null;
    }
  }, [sheet]);

  if (!sized) {
    return (
      <div className="sheet-grid sheet-grid--error" role="status">
        <p>{errorText}</p>
      </div>
    );
  }

  const cells: Array<{ n: number; left: number; top: number }> = [];
  for (let i = 0; i < sized.perPage; i += 1) {
    const col = i % sized.cols;
    const row = Math.floor(i / sized.cols);
    cells.push({
      n: i + 1,
      left: sheet.leftMarginMm + col * (sized.widthMm + sheet.gapXMm),
      top: sheet.topMarginMm + row * (sized.heightMm + sheet.gapYMm),
    });
  }

  return (
    <div className="sheet-grid">
      <div
        className="sheet-grid__page"
        style={{ aspectRatio: `${paper.widthMm} / ${paper.heightMm}` }}
      >
        <span className="sheet-grid__dim sheet-grid__dim--w">
          {paper.widthMm.toFixed(1)} mm
        </span>
        <span className="sheet-grid__dim sheet-grid__dim--h">
          {paper.heightMm.toFixed(1)} mm
        </span>
        {cells.map((cell) => (
          <div
            key={cell.n}
            className={`sheet-grid__cell${
              cell.n <= sheet.startOffset ? " sheet-grid__cell--skip" : ""
            }`}
            style={{
              left: `${(cell.left / paper.widthMm) * 100}%`,
              top: `${(cell.top / paper.heightMm) * 100}%`,
              width: `${(sized.widthMm / paper.widthMm) * 100}%`,
              height: `${(sized.heightMm / paper.heightMm) * 100}%`,
            }}
          >
            {cell.n}
          </div>
        ))}
      </div>
      <p className="sheet-grid__meta muted">
        {sized.cols}×{sized.rows} · {sized.perPage}
        {t("print.perPageSuffix")} · {sized.widthMm.toFixed(1)}×
        {sized.heightMm.toFixed(1)} mm
      </p>
    </div>
  );
}
