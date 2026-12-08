import { useCallback, useRef, useState } from "react";

export interface FloorMapViewport {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export const FLOOR_MAP_MIN_SCALE = 0.2;
export const FLOOR_MAP_MAX_SCALE = 5;

function clampScale(scale: number): number {
  return Math.min(FLOOR_MAP_MAX_SCALE, Math.max(FLOOR_MAP_MIN_SCALE, scale));
}

/**
 * Owns pan/zoom transform state for the SVG floor map canvas.
 * All zoom operations keep a chosen screen point fixed in world space
 * (mouse-centered zoom), matching typical map/diagram editors.
 */
export function useWarehouseFloorMapViewport(initial?: Partial<FloorMapViewport>) {
  const [viewport, setViewport] = useState<FloorMapViewport>({
    scale: initial?.scale ?? 1,
    offsetX: initial?.offsetX ?? 0,
    offsetY: initial?.offsetY ?? 0,
  });

  const panRef = useRef<{
    startClientX: number;
    startClientY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>(null);

  const zoomAtPoint = useCallback(
    (pointX: number, pointY: number, scaleFactor: number) => {
      setViewport((prev) => {
        const newScale = clampScale(prev.scale * scaleFactor);
        if (newScale === prev.scale) return prev;
        const worldX = (pointX - prev.offsetX) / prev.scale;
        const worldY = (pointY - prev.offsetY) / prev.scale;
        return {
          scale: newScale,
          offsetX: pointX - worldX * newScale,
          offsetY: pointY - worldY * newScale,
        };
      });
    },
    [],
  );

  const startPan = useCallback(
    (clientX: number, clientY: number) => {
      setViewport((prev) => {
        panRef.current = {
          startClientX: clientX,
          startClientY: clientY,
          startOffsetX: prev.offsetX,
          startOffsetY: prev.offsetY,
        };
        return prev;
      });
    },
    [],
  );

  const panTo = useCallback((clientX: number, clientY: number) => {
    const pan = panRef.current;
    if (!pan) return;
    const dx = clientX - pan.startClientX;
    const dy = clientY - pan.startClientY;
    setViewport((prev) => ({
      ...prev,
      offsetX: pan.startOffsetX + dx,
      offsetY: pan.startOffsetY + dy,
    }));
  }, []);

  const endPan = useCallback(() => {
    panRef.current = null;
  }, []);

  const isPanning = useCallback(() => panRef.current !== null, []);

  /** Fits the whole canvas content inside the given container size. */
  const fit = useCallback(
    (canvasWidth: number, canvasHeight: number, containerWidth: number, containerHeight: number) => {
      if (canvasWidth <= 0 || canvasHeight <= 0 || containerWidth <= 0 || containerHeight <= 0) {
        return;
      }
      const scale = clampScale(
        Math.min(containerWidth / canvasWidth, containerHeight / canvasHeight) * 0.94,
      );
      setViewport({
        scale,
        offsetX: (containerWidth - canvasWidth * scale) / 2,
        offsetY: (containerHeight - canvasHeight * scale) / 2,
      });
    },
    [],
  );

  /** Zooms onto a world-space rectangle. `align: "top"` pins content to the top of the view. */
  const focusRect = useCallback(
    (
      rect: { x: number; y: number; width: number; height: number },
      containerWidth: number,
      containerHeight: number,
      targetScale = 2.2,
      align: "center" | "top" = "center",
    ) => {
      if (containerWidth <= 0 || containerHeight <= 0) return;
      const safeWidth = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 1;
      const safeHeight = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 1;
      const safeX = Number.isFinite(rect.x) ? rect.x : 0;
      const safeY = Number.isFinite(rect.y) ? rect.y : 0;
      const fitScale =
        Math.min(containerWidth / safeWidth, containerHeight / safeHeight) * 0.85;
      const scale = clampScale(Math.min(targetScale, fitScale));
      const pad = 16;
      const offsetX = (containerWidth - safeWidth * scale) / 2 - safeX * scale;
      const offsetY =
        align === "top"
          ? pad - safeY * scale
          : containerHeight / 2 - (safeY + safeHeight / 2) * scale;
      setViewport({
        scale,
        offsetX,
        offsetY,
      });
    },
    [],
  );

  const reset = useCallback(() => {
    setViewport({ scale: 1, offsetX: 0, offsetY: 0 });
  }, []);

  const zoomButton = useCallback(
    (factor: number, containerWidth: number, containerHeight: number) => {
      zoomAtPoint(containerWidth / 2, containerHeight / 2, factor);
    },
    [zoomAtPoint],
  );

  return {
    viewport,
    setViewport,
    zoomAtPoint,
    startPan,
    panTo,
    endPan,
    isPanning,
    fit,
    focusRect,
    reset,
    zoomButton,
  };
}
