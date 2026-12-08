import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import type {
  LabelData,
  LabelElementId,
  LabelElementPosition,
  LabelKind,
  LabelLayoutOptions,
} from "../services/printing/labelTypes.js";
import {
  clampPos,
  defaultPositionsForKind,
  resolvePositions,
} from "../services/printing/labelPositions.js";
import {
  resolveCode128HeightMm,
  resolveElementFontPt,
  resolveQrSizeMm,
} from "../services/printing/labelFit.js";
import { translate } from "../i18n/translate.js";
import type { LanguageCode } from "../i18n/types.js";

interface LabelDragPreviewProps {
  label: LabelData;
  code128Svg: string | null;
  qrSvg: string;
  layout: LabelLayoutOptions;
  language: LanguageCode;
  widthMm: number;
  heightMm: number;
  marginMm: number;
  disabled?: boolean;
  onPositionsChange: (
    positions: Partial<Record<LabelElementId, LabelElementPosition>>,
  ) => void;
}

interface DragState {
  id: LabelElementId;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
}

function nameWrapWidthCh(layoutNameMaxChars: number): number {
  return Math.min(80, Math.max(8, Math.floor(layoutNameMaxChars || 40)));
}

export function LabelDragPreview({
  label,
  code128Svg,
  qrSvg,
  layout,
  language,
  widthMm,
  heightMm,
  marginMm,
  disabled = false,
  onPositionsChange,
}: LabelDragPreviewProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [activeId, setActiveId] = useState<LabelElementId | null>(null);
  const [draft, setDraft] = useState<Record<
    string,
    LabelElementPosition
  > | null>(null);

  const kind: LabelKind =
    label.type === "location" ? "location" : "product_location";
  const basePositions = useMemo(
    () => resolvePositions(kind, layout.positions),
    [kind, layout.positions],
  );
  const positions = draft ?? basePositions;

  useEffect(() => {
    setDraft(null);
  }, [layout.positions, kind]);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) =>
      translate(language, key, params),
    [language],
  );

  const qrMm = resolveQrSizeMm(layout, widthMm, heightMm);
  const c128MaxMm = resolveCode128HeightMm(layout, widthMm, heightMm);
  const insetX = (marginMm / Math.max(widthMm, 1)) * 100;
  const insetY = (marginMm / Math.max(heightMm, 1)) * 100;
  const fontPx = (id: Parameters<typeof resolveElementFontPt>[0]) =>
    `${resolveElementFontPt(id, layout, widthMm, heightMm) * 1.333}px`;

  const onPointerDown = (
    e: PointerEvent<HTMLDivElement>,
    id: LabelElementId,
  ) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pos = positions[id] ?? { x: 0, y: 0 };
    dragRef.current = {
      id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: pos.x,
      originY: pos.y,
    };
    setActiveId(id);
    setDraft({ ...positions });
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = ((e.clientX - drag.startClientX) / rect.width) * 100;
    const dy = ((e.clientY - drag.startClientY) / rect.height) * 100;
    const next = clampPos({
      x: drag.originX + dx,
      y: drag.originY + dy,
    });
    setDraft((prev) => ({ ...(prev ?? positions), [drag.id]: next }));
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    const stage = stageRef.current;
    let next = clampPos({
      x: drag.originX,
      y: drag.originY,
    });
    if (stage) {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dx = ((e.clientX - drag.startClientX) / rect.width) * 100;
        const dy = ((e.clientY - drag.startClientY) / rect.height) * 100;
        next = clampPos({
          x: drag.originX + dx,
          y: drag.originY + dy,
        });
      }
    }
    onPositionsChange({
      ...defaultPositionsForKind(kind),
      ...layout.positions,
      [drag.id]: next,
    });
    dragRef.current = null;
    setActiveId(null);
  };

  const elements: Array<{
    id: LabelElementId;
    className: string;
    content: ReactNode;
    wide?: boolean;
    style?: CSSProperties;
  }> = [];

  if (label.type === "location") {
    if (layout.showWarehouse) {
      elements.push({
        id: "warehouse",
        className: "wh",
        content: label.warehouseCode,
      });
    }
    elements.push({
      id: "code",
      className: "code",
      content: label.locationCode,
    });
    if (layout.showCode128) {
      elements.push({
        id: "code128",
        className: "c128",
        wide: true,
        content: (
          <span
            className="label-drag__svg"
            dangerouslySetInnerHTML={{ __html: code128Svg ?? "" }}
          />
        ),
      });
    }
    if (layout.showQr) {
      elements.push({
        id: "qr",
        className: "qr",
        content: (
          <span
            className="label-drag__svg"
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
        ),
      });
    }
    if (layout.showMeta) {
      const meta = t("print.label.aisleMeta", {
        aisle: label.aisle,
        zone: String(label.zone).padStart(2, "0"),
        level: String(label.level).padStart(2, "0"),
        position: String(label.position).padStart(2, "0"),
      });
      elements.push({ id: "meta", className: "meta", content: meta });
    }
  } else {
    const nameWidthCh = nameWrapWidthCh(layout.nameMaxChars);
    const barcodeText =
      label.barcode && label.barcode.trim() !== ""
        ? label.barcode
        : t("print.label.noBarcode");
    const batchText =
      label.batchNo && label.batchNo.trim() !== ""
        ? label.batchNo
        : t("print.label.noBatch");
    const qtyText =
      label.quantity === 0
        ? t("print.label.zeroStock0")
        : String(label.quantity);
    const qtyBatch = t("print.label.qtyBatch", {
      qty: qtyText,
      batch: batchText,
    });

    elements.push({ id: "ref", className: "ref", content: label.reference });
    if (layout.showProductName) {
      elements.push({
        id: "name",
        className: "name",
        content: label.productName,
        style: { maxWidth: `min(92%, ${nameWidthCh}ch)` },
      });
    }
    if (layout.showBarcodeText) {
      elements.push({
        id: "barcodeText",
        className: "barcode-text",
        content: barcodeText,
      });
    }
    if (layout.showCode128) {
      elements.push({
        id: "code128",
        className: "c128",
        wide: true,
        content: code128Svg ? (
          <span
            className="label-drag__svg"
            dangerouslySetInnerHTML={{ __html: code128Svg }}
          />
        ) : (
          <span className="muted">{t("print.label.noBarcode")}</span>
        ),
      });
    }
    elements.push({
      id: "loc",
      className: "loc",
      content: label.locationCode,
    });
    if (layout.showQtyBatch) {
      elements.push({
        id: "qtyBatch",
        className: "qty",
        content: qtyBatch,
      });
    }
    if (layout.showQr) {
      elements.push({
        id: "qr",
        className: "qr",
        content: (
          <span
            className="label-drag__svg"
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
        ),
      });
    }
  }

  return (
    <div
      className={`label-drag${disabled ? " label-drag--disabled" : ""}`}
      style={{
        aspectRatio: `${widthMm} / ${heightMm}`,
        width: "min(100%, 420px)",
        maxHeight: "280px",
        ["--label-qr-mm" as string]: `${qrMm}mm`,
        ["--label-c128-mm" as string]: `${c128MaxMm}mm`,
        ["--fs-wh" as string]: fontPx("warehouse"),
        ["--fs-code" as string]: fontPx("code"),
        ["--fs-meta" as string]: fontPx("meta"),
        ["--fs-ref" as string]: fontPx("ref"),
        ["--fs-name" as string]: fontPx("name"),
        ["--fs-barcode" as string]: fontPx("barcodeText"),
        ["--fs-loc" as string]: fontPx("loc"),
        ["--fs-qty" as string]: fontPx("qtyBatch"),
      }}
    >
      <div
        ref={stageRef}
        className="label-drag__stage"
        style={{
          left: `${insetX}%`,
          right: `${insetX}%`,
          top: `${insetY}%`,
          bottom: `${insetY}%`,
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {elements.map((item) => {
          const pos = positions[item.id] ?? { x: 0, y: 0 };
          return (
            <div
              key={item.id}
              className={`label-drag__el label-drag__el--${item.className}${
                item.wide ? " label-drag__el--wide" : ""
              }${activeId === item.id ? " is-active" : ""}`}
              style={{
                left: `${pos.x}%`,
                top: `${pos.y}%`,
                ...(item.style ?? {}),
              }}
              onPointerDown={(ev) => onPointerDown(ev, item.id)}
              title={item.id}
            >
              {item.content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
