import type { LabelElementId, LabelElementPosition, LabelKind } from "./labelTypes.js";

/** Default absolute layout for location labels (content-box %). */
export const DEFAULT_LOCATION_POSITIONS: Record<
  Extract<LabelElementId, "warehouse" | "code" | "code128" | "qr" | "meta">,
  LabelElementPosition
> = {
  warehouse: { x: 0, y: 2 },
  code: { x: 0, y: 18 },
  code128: { x: 0, y: 48 },
  qr: { x: 78, y: 48 },
  meta: { x: 0, y: 85 },
};

/** Default absolute layout for product-location labels (content-box %). */
export const DEFAULT_PRODUCT_POSITIONS: Record<
  Extract<
    LabelElementId,
    "ref" | "name" | "barcodeText" | "code128" | "loc" | "qtyBatch" | "qr"
  >,
  LabelElementPosition
> = {
  ref: { x: 0, y: 2 },
  name: { x: 0, y: 14 },
  barcodeText: { x: 0, y: 28 },
  code128: { x: 0, y: 40 },
  loc: { x: 0, y: 72 },
  qtyBatch: { x: 0, y: 84 },
  qr: { x: 82, y: 66 },
};

export function defaultPositionsForKind(
  kind: LabelKind,
): Partial<Record<LabelElementId, LabelElementPosition>> {
  return kind === "location"
    ? { ...DEFAULT_LOCATION_POSITIONS }
    : { ...DEFAULT_PRODUCT_POSITIONS };
}

export function clampPos(pos: LabelElementPosition): LabelElementPosition {
  return {
    x: Math.min(95, Math.max(0, Number.isFinite(pos.x) ? pos.x : 0)),
    y: Math.min(95, Math.max(0, Number.isFinite(pos.y) ? pos.y : 0)),
  };
}

export function resolvePositions(
  kind: LabelKind,
  stored: Partial<Record<LabelElementId, LabelElementPosition>> | undefined,
): Record<string, LabelElementPosition> {
  const defaults = defaultPositionsForKind(kind);
  const out: Record<string, LabelElementPosition> = { ...defaults };
  if (!stored) return out;
  for (const [key, value] of Object.entries(stored)) {
    if (!value || typeof value !== "object") continue;
    if (!(key in defaults)) continue;
    out[key] = clampPos({
      x: typeof value.x === "number" ? value.x : 0,
      y: typeof value.y === "number" ? value.y : 0,
    });
  }
  return out;
}

export function posStyle(pos: LabelElementPosition): string {
  const p = clampPos(pos);
  return `left:${p.x.toFixed(2)}%;top:${p.y.toFixed(2)}%`;
}
