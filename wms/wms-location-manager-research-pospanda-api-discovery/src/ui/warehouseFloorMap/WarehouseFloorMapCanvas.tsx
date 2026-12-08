import { memo, useCallback, useRef } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  FloorMapCell,
  FloorMapOverviewData,
  FloorMapRackBlockView,
  ServerFloorMapStatus,
} from "../../services/warehouseFloorMap/types.js";
import type { FloorMapViewport } from "./useWarehouseFloorMapViewport.js";

export interface FloorMapBlockDraftOverride {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  isLocked: boolean;
}

export interface FloorMapBackgroundView {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
}

const LOD_LOW_MAX = 0.5;
const LOD_MID_MAX = 1.2;

type Lod = "low" | "mid" | "high";

function lodForScale(scale: number): Lod {
  if (scale < LOD_LOW_MAX) return "low";
  if (scale < LOD_MID_MAX) return "mid";
  return "high";
}

function cellFillVar(
  cell: Pick<FloorMapCell, "floorStatus" | "structureKind">,
): string {
  if (cell.structureKind === "pillar") return "var(--floor-status-pillar)";
  if (cell.structureKind === "passage") return "var(--floor-status-passage)";
  return `var(--floor-status-${cell.floorStatus})`;
}

interface RackProps {
  rack: FloorMapRackBlockView;
  lod: Lod;
  override: FloorMapBlockDraftOverride | null;
  isSelected: boolean;
  isMultiSelected: boolean;
  editable: boolean;
  selectedLocationId: number | null;
  highlightedLocationIds: ReadonlySet<number>;
  statusFilter: ServerFloorMapStatus | null;
  focusedAisle?: string | null;
  onSelectRack: (rack: FloorMapRackBlockView, additive: boolean) => void;
  onSelectCell: (locationId: number) => void;
  onRackPointerDown: (
    rack: FloorMapRackBlockView,
    event: React.PointerEvent<SVGRectElement>,
  ) => void;
  t: TFunction;
}

const FloorMapRack = memo(function FloorMapRack({
  rack,
  lod,
  override,
  isSelected,
  isMultiSelected,
  editable,
  selectedLocationId,
  highlightedLocationIds,
  statusFilter,
  focusedAisle = null,
  onSelectRack,
  onSelectCell,
  onRackPointerDown,
  t,
}: RackProps) {
  const x = override?.x ?? rack.block.x;
  const y = override?.y ?? rack.block.y;
  const rotation = override?.rotation ?? rack.block.rotation;
  const locked = override?.isLocked ?? rack.block.isLocked;
  const width = override?.width ?? rack.block.width;
  const height = override?.height ?? rack.block.height;

  const maxRow = rack.cells.reduce((max, c) => Math.max(max, c.localRow), 1);
  const maxCol = rack.cells.reduce((max, c) => Math.max(max, c.localColumn), 1);
  const cellWidth = width / maxCol;
  const cellHeight = height / maxRow;

  const rackDimmed =
    (statusFilter !== null && rack.stats[statusFilter] === 0) ||
    (focusedAisle !== null && rack.aisle !== focusedAisle);
  const aisleFocused = focusedAisle !== null && rack.aisle === focusedAisle;

  return (
    <g
      transform={`translate(${x}, ${y}) rotate(${rotation}, ${width / 2}, ${height / 2})`}
      data-rack-id={rack.block.id}
    >
      <rect
        className={[
          "floor-rack",
          isSelected ? "floor-rack--selected" : "",
          isMultiSelected ? "floor-rack--multi-selected" : "",
          aisleFocused ? "floor-rack--aisle-focused" : "",
          editable && !locked ? "floor-rack--draggable" : "",
          editable && locked ? "floor-rack--locked" : "",
          rackDimmed ? "floor-rack--dimmed" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        data-testid={`floor-rack-${rack.block.id}`}
        width={width}
        height={height}
        rx={3}
        onPointerDown={(e) => {
          if (editable) onRackPointerDown(rack, e);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelectRack(rack, e.shiftKey);
        }}
      >
        <title>{`${rack.block.blockCode ?? ""} (${rack.stats.totalLocations})`}</title>
      </rect>

      {lod !== "low" ? (
        <text
          className="floor-rack__label"
          x={width / 2}
          y={lod === "mid" ? height / 2 : 12}
          textAnchor="middle"
          transform={rotation === 90 || rotation === 270 ? `rotate(${-rotation}, ${width / 2}, ${lod === "mid" ? height / 2 : 12})` : undefined}
        >
          {rack.block.blockCode}
        </text>
      ) : null}

      {lod === "high"
        ? rack.cells.map((cell) => {
            const cx = (cell.localColumn - 1) * cellWidth;
            const cy = (maxRow - cell.localRow) * cellHeight;
            const selected = cell.locationId === selectedLocationId;
            const matched = highlightedLocationIds.has(cell.locationId);
            const dimmed = statusFilter !== null && cell.floorStatus !== statusFilter;
            return (
              <g
                key={cell.locationId}
                transform={`translate(${cx}, ${cy})`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectCell(cell.locationId);
                }}
              >
                <rect
                  className={[
                    "floor-cell",
                    selected ? "floor-cell--selected" : "",
                    matched ? "floor-cell--match" : "",
                    dimmed ? "floor-cell--dimmed" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  data-testid={`floor-cell-${cell.locationId}`}
                  width={Math.max(cellWidth - 1.5, 1)}
                  height={Math.max(cellHeight - 1.5, 1)}
                  style={{ fill: cellFillVar(cell) }}
                >
                  <title>
                    {cell.structureKind === "pillar" ||
                    cell.structureKind === "passage"
                      ? `${cell.locationCode} · ${t(`warehouse.structure.${cell.structureKind}`)} · ${t("warehouse.structure.unavailable")}`
                      : `${cell.locationCode} · ${t(`floorMap.legend.${cell.floorStatus}`)} · ${cell.totalQuantity}`}
                  </title>
                </rect>
                {cellWidth >= 30 && cellHeight >= 18 ? (
                  <text className="floor-cell__code" x={cellWidth / 2} y={cellHeight / 2 + 3} textAnchor="middle">
                    {cell.position}
                  </text>
                ) : null}
              </g>
            );
          })
        : null}
    </g>
  );
});

interface WarehouseFloorMapCanvasProps {
  overview: FloorMapOverviewData;
  viewport: FloorMapViewport;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onWheelZoom: (pointX: number, pointY: number, factor: number) => void;
  onPanStart: (clientX: number, clientY: number) => void;
  onPanMove: (clientX: number, clientY: number) => void;
  onPanEnd: () => void;
  selectedLocationId: number | null;
  highlightedLocationIds: ReadonlySet<number>;
  selectedRackBlockId: number | null;
  multiSelectedRackBlockIds?: ReadonlySet<number>;
  statusFilter: ServerFloorMapStatus | null;
  focusedAisle?: string | null;
  editable: boolean;
  draftBlocks: ReadonlyMap<number, FloorMapBlockDraftOverride>;
  background?: FloorMapBackgroundView | null;
  /** When set, clicks anywhere on the canvas report world coordinates instead of panning/selecting (used by the calibration dialog). */
  pickMode?: boolean;
  onCanvasPick?: (x: number, y: number) => void;
  onSelectCell: (locationId: number) => void;
  onSelectRack: (rack: FloorMapRackBlockView, additive: boolean) => void;
  onDragStart?: (blockId: number) => void;
  onDragBlock: (blockId: number, x: number, y: number) => void;
  onDragEnd?: () => void;
  t: TFunction;
}

export function WarehouseFloorMapCanvas({
  overview,
  viewport,
  containerRef,
  onWheelZoom,
  onPanStart,
  onPanMove,
  onPanEnd,
  selectedLocationId,
  highlightedLocationIds,
  selectedRackBlockId,
  multiSelectedRackBlockIds,
  statusFilter,
  focusedAisle = null,
  editable,
  draftBlocks,
  background,
  pickMode,
  onCanvasPick,
  onSelectCell,
  onSelectRack,
  onDragStart,
  onDragBlock,
  onDragEnd,
  t,
}: WarehouseFloorMapCanvasProps) {
  const lod = lodForScale(viewport.scale);
  const draggingRef = useRef<{
    blockId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);
  const panningRef = useRef(false);

  const onRackPointerDown = useCallback(
    (rack: FloorMapRackBlockView, event: React.PointerEvent<SVGRectElement>) => {
      const override = draftBlocks.get(rack.block.id);
      if (override?.isLocked ?? rack.block.isLocked) return;
      event.stopPropagation();
      draggingRef.current = {
        blockId: rack.block.id,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: override?.x ?? rack.block.x,
        startY: override?.y ?? rack.block.y,
      };
      onDragStart?.(rack.block.id);
      (event.target as Element).setPointerCapture?.(event.pointerId);
    },
    [draftBlocks, onDragStart],
  );

  const onSvgPointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      const drag = draggingRef.current;
      if (drag) {
        const dx = (event.clientX - drag.startClientX) / viewport.scale;
        const dy = (event.clientY - drag.startClientY) / viewport.scale;
        onDragBlock(drag.blockId, drag.startX + dx, drag.startY + dy);
        return;
      }
      if (panningRef.current) {
        onPanMove(event.clientX, event.clientY);
      }
    },
    [onDragBlock, onPanMove, viewport.scale],
  );

  const endInteractions = useCallback(() => {
    const wasDragging = draggingRef.current !== null;
    draggingRef.current = null;
    if (panningRef.current) {
      panningRef.current = false;
      onPanEnd();
    }
    if (wasDragging) onDragEnd?.();
  }, [onPanEnd, onDragEnd]);

  const onBackgroundPointerDown = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      if (draggingRef.current) return;
      if (pickMode) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect && onCanvasPick) {
          const worldX = (event.clientX - rect.left - viewport.offsetX) / viewport.scale;
          const worldY = (event.clientY - rect.top - viewport.offsetY) / viewport.scale;
          onCanvasPick(worldX, worldY);
        }
        return;
      }
      panningRef.current = true;
      onPanStart(event.clientX, event.clientY);
    },
    [onPanStart, pickMode, onCanvasPick, containerRef, viewport.offsetX, viewport.offsetY, viewport.scale],
  );

  const onWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      event.preventDefault();
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
      onWheelZoom(event.clientX - rect.left, event.clientY - rect.top, factor);
    },
    [containerRef, onWheelZoom],
  );

  return (
    <div
      ref={containerRef}
      className="floor-map-canvas-wrap"
      onWheel={onWheel}
    >
      <svg
        className={pickMode ? "floor-map-canvas floor-map-canvas--pick-mode" : "floor-map-canvas"}
        role="img"
        aria-label={t("floorMap.title")}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={onSvgPointerMove}
        onPointerUp={endInteractions}
        onPointerLeave={endInteractions}
      >
        <g transform={`translate(${viewport.offsetX}, ${viewport.offsetY}) scale(${viewport.scale})`}>
          <rect
            className="floor-map-canvas__bg"
            x={0}
            y={0}
            width={overview.layout?.canvasWidth ?? 0}
            height={overview.layout?.canvasHeight ?? 0}
          />
          {background && background.visible ? (
            <image
              href={background.dataUrl}
              x={background.x}
              y={background.y}
              width={background.width}
              height={background.height}
              opacity={background.opacity}
              transform={`rotate(${background.rotation}, ${background.x + background.width / 2}, ${background.y + background.height / 2})`}
              preserveAspectRatio="none"
              data-testid="floor-map-background-image"
            />
          ) : null}
          {overview.otherBlocks.map((block) => (
            <rect
              key={block.id}
              className={`floor-block floor-block--${block.blockType}`}
              x={block.x}
              y={block.y}
              width={block.width}
              height={block.height}
              transform={`rotate(${block.rotation}, ${block.x + block.width / 2}, ${block.y + block.height / 2})`}
            />
          ))}
          {overview.racks.map((rack) => (
            <FloorMapRack
              key={rack.block.id}
              rack={rack}
              lod={lod}
              override={draftBlocks.get(rack.block.id) ?? null}
              isSelected={rack.block.id === selectedRackBlockId}
              isMultiSelected={multiSelectedRackBlockIds?.has(rack.block.id) ?? false}
              editable={editable}
              selectedLocationId={selectedLocationId}
              highlightedLocationIds={highlightedLocationIds}
              statusFilter={statusFilter}
              focusedAisle={focusedAisle}
              onSelectRack={onSelectRack}
              onSelectCell={onSelectCell}
              onRackPointerDown={onRackPointerDown}
              t={t}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}
