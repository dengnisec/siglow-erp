import type { TFunction } from "../../i18n/provider.js";
import type {
  FloorMapRackBlockView,
  RackBlockMetadata,
  RackHorizontalDirection,
  RackLabelPosition,
  RackVerticalDirection,
} from "../../services/warehouseFloorMap/types.js";
import type { FloorMapBlockDraftOverride } from "./WarehouseFloorMapCanvas.js";

interface WarehouseFloorMapRackPropertiesPanelProps {
  rack: FloorMapRackBlockView;
  override: FloorMapBlockDraftOverride | null;
  metadata: RackBlockMetadata | null;
  onChangeGeometry: (patch: Partial<FloorMapBlockDraftOverride>) => void;
  onChangeMetadata: (patch: Partial<RackBlockMetadata>) => void;
  t: TFunction;
}

export function WarehouseFloorMapRackPropertiesPanel({
  rack,
  override,
  metadata,
  onChangeGeometry,
  onChangeMetadata,
  t,
}: WarehouseFloorMapRackPropertiesPanelProps) {
  const x = override?.x ?? rack.block.x;
  const y = override?.y ?? rack.block.y;
  const width = override?.width ?? rack.block.width;
  const height = override?.height ?? rack.block.height;
  const rotation = override?.rotation ?? rack.block.rotation;
  const horizontalDirection: RackHorizontalDirection = metadata?.horizontalDirection ?? "LTR";
  const verticalDirection: RackVerticalDirection = metadata?.verticalDirection ?? "BTT";
  const labelPosition: RackLabelPosition = metadata?.labelPosition ?? "top";
  const rackFacing = metadata?.rackFacing ?? 0;

  return (
    <div className="floor-rack-properties" aria-label={t("floorMap.rackProperties.title")}>
      <h3>{t("floorMap.rackProperties.title", { code: rack.block.blockCode ?? "" })}</h3>
      <div className="floor-rack-properties__grid">
        <label>
          {t("floorMap.rackProperties.x")}
          <input type="number" value={Math.round(x)} onChange={(e) => onChangeGeometry({ x: Number(e.target.value) })} />
        </label>
        <label>
          {t("floorMap.rackProperties.y")}
          <input type="number" value={Math.round(y)} onChange={(e) => onChangeGeometry({ y: Number(e.target.value) })} />
        </label>
        <label>
          {t("floorMap.rackProperties.width")}
          <input
            type="number"
            min={1}
            value={Math.round(width)}
            onChange={(e) => onChangeGeometry({ width: Math.max(1, Number(e.target.value)) })}
          />
        </label>
        <label>
          {t("floorMap.rackProperties.height")}
          <input
            type="number"
            min={1}
            value={Math.round(height)}
            onChange={(e) => onChangeGeometry({ height: Math.max(1, Number(e.target.value)) })}
          />
        </label>
        <label>
          {t("floorMap.rackProperties.rotation")}
          <select value={rotation} onChange={(e) => onChangeGeometry({ rotation: Number(e.target.value) })}>
            <option value={0}>0°</option>
            <option value={90}>90°</option>
            <option value={180}>180°</option>
            <option value={270}>270°</option>
          </select>
        </label>
      </div>

      <h4>{t("floorMap.rackProperties.directions")}</h4>
      <div className="floor-rack-properties__grid">
        <label>
          {t("floorMap.rackProperties.horizontalDirection")}
          <select
            value={horizontalDirection}
            onChange={(e) => onChangeMetadata({ horizontalDirection: e.target.value as RackHorizontalDirection })}
          >
            <option value="LTR">{t("floorMap.rackProperties.ltr")}</option>
            <option value="RTL">{t("floorMap.rackProperties.rtl")}</option>
          </select>
        </label>
        <label>
          {t("floorMap.rackProperties.verticalDirection")}
          <select
            value={verticalDirection}
            onChange={(e) => onChangeMetadata({ verticalDirection: e.target.value as RackVerticalDirection })}
          >
            <option value="BTT">{t("floorMap.rackProperties.btt")}</option>
            <option value="TTB">{t("floorMap.rackProperties.ttb")}</option>
          </select>
        </label>
        <label>
          {t("floorMap.rackProperties.labelPosition")}
          <select
            value={labelPosition}
            onChange={(e) => onChangeMetadata({ labelPosition: e.target.value as RackLabelPosition })}
          >
            <option value="top">{t("floorMap.rackProperties.positionTop")}</option>
            <option value="bottom">{t("floorMap.rackProperties.positionBottom")}</option>
            <option value="left">{t("floorMap.rackProperties.positionLeft")}</option>
            <option value="right">{t("floorMap.rackProperties.positionRight")}</option>
            <option value="center">{t("floorMap.rackProperties.positionCenter")}</option>
          </select>
        </label>
        <label>
          {t("floorMap.rackProperties.rackFacing")}
          <input
            type="number"
            min={0}
            max={359}
            value={rackFacing}
            onChange={(e) => onChangeMetadata({ rackFacing: Number(e.target.value) })}
          />
        </label>
      </div>
    </div>
  );
}
