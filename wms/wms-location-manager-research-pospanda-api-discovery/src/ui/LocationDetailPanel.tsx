import type { TFunction } from "../i18n/provider.js";
import { translateCode } from "../i18n/translateCode.js";
import { occupancyLabel } from "./occupancyLabel";
import { EMPTY_BATCH_LABEL } from "../services/warehouseMapTypes.js";
import type { WarehouseMapLocationDetail } from "../services/warehouseMapTypes.js";

interface LocationDetailPanelProps {
  detail: WarehouseMapLocationDetail | null;
  loading: boolean;
  t: TFunction;
  emptyHint?: string;
  onPrintLocation?: (locationId: number) => void;
  onPrintProductLocation?: (locationId: number) => void;
}

export function LocationDetailPanel({
  detail,
  loading,
  t,
  emptyHint,
  onPrintLocation,
  onPrintProductLocation,
}: LocationDetailPanelProps) {
  if (loading) {
    return (
      <aside className="detail-panel" aria-busy="true">
        <header className="detail-panel__head">
          <h2>{t("detail.title")}</h2>
        </header>
        <p className="detail-panel__empty">{t("common.loading")}</p>
      </aside>
    );
  }

  if (!detail) {
    return (
      <aside className="detail-panel">
        <header className="detail-panel__head">
          <h2>{t("detail.title")}</h2>
        </header>
        <p className="detail-panel__empty">
          {emptyHint ?? t("detail.clickHint")}
        </p>
      </aside>
    );
  }

  return (
    <aside className="detail-panel" aria-live="polite">
      <header className="detail-panel__head">
        <h2>{detail.locationCode}</h2>
      </header>

      <dl className="detail-meta">
        <div>
          <dt>{t("warehouse.aisle")}</dt>
          <dd>{detail.aisle}</dd>
        </div>
        <div>
          <dt>{t("warehouse.zone")}</dt>
          <dd>{detail.zone}</dd>
        </div>
        <div>
          <dt>{t("warehouse.level")}</dt>
          <dd>{detail.level}</dd>
        </div>
        <div>
          <dt>{t("warehouse.position")}</dt>
          <dd>{detail.position}</dd>
        </div>
        <div>
          <dt>{t("detail.structure")}</dt>
          <dd>
            {detail.structureKind === "pillar" ||
            detail.structureKind === "passage" ? (
              <span className="detail-badge detail-badge--structure">
                {t(`warehouse.structure.${detail.structureKind}`)}
              </span>
            ) : (
              t("warehouse.structure.storage")
            )}
          </dd>
        </div>
        {detail.structureKind === "pillar" ||
        detail.structureKind === "passage" ? (
          <div>
            <dt>{t("detail.availability")}</dt>
            <dd>
              <span className="detail-badge detail-badge--status-blocked">
                {t("warehouse.structure.unavailable")}
              </span>
            </dd>
          </div>
        ) : (
          <>
            <div>
              <dt>{t("detail.status")}</dt>
              <dd>
                <span
                  className={`detail-badge detail-badge--status-${detail.status}`}
                >
                  {translateCode(t, "common.status", detail.status)}
                </span>
              </dd>
            </div>
            <div>
              <dt>{t("detail.occupied")}</dt>
              <dd>
                <span
                  className={`detail-badge detail-badge--occ-${detail.occupancyStatus}`}
                >
                  {occupancyLabel(detail.occupancyStatus, t)}
                </span>
              </dd>
            </div>
            <div>
              <dt>{t("detail.totalStock")}</dt>
              <dd className="detail-meta__num">{detail.totalQuantity}</dd>
            </div>
            <div>
              <dt>{t("detail.productCount")}</dt>
              <dd className="detail-meta__num">{detail.productCount}</dd>
            </div>
          </>
        )}
      </dl>

      {(onPrintLocation || onPrintProductLocation) &&
      detail.structureKind !== "pillar" &&
      detail.structureKind !== "passage" ? (
        <div className="detail-print-actions">
          {onPrintLocation ? (
            <button
              type="button"
              className="detail-panel__primary"
              onClick={() => onPrintLocation(detail.locationId)}
            >
              {t("detail.printLocationLabel")}
            </button>
          ) : null}
          {onPrintProductLocation ? (
            <button
              type="button"
              onClick={() => onPrintProductLocation(detail.locationId)}
            >
              {t("detail.printProductLabel")}
            </button>
          ) : null}
        </div>
      ) : null}

      {detail.structureKind === "pillar" ||
      detail.structureKind === "passage" ? (
        <p className="detail-panel__empty muted">
          {t("warehouse.structure.notStorableHint")}
        </p>
      ) : (
      <section className="detail-panel__stock">
        <header className="detail-panel__section-head">
          <h3>{t("detail.stockLines")}</h3>
        </header>
        {detail.lines.length === 0 ? (
          <p className="detail-panel__empty">{t("detail.noStock")}</p>
        ) : (
          <div className="detail-panel__table-wrap">
            <table className="detail-panel__table">
              <thead>
                <tr>
                  <th>{t("detail.reference")}</th>
                  <th>{t("detail.ean")}</th>
                  <th>{t("detail.productName")}</th>
                  <th className="detail-panel__num">{t("detail.qtyLabel")}</th>
                  <th>{t("detail.batchLabel")}</th>
                </tr>
              </thead>
              <tbody>
                {detail.lines.map((line) => (
                  <tr key={line.productLocationId}>
                    <td className="detail-panel__ref">{line.reference}</td>
                    <td className="detail-panel__ean">{line.barcode ?? ""}</td>
                    <td>{line.name}</td>
                    <td className="detail-panel__num">{line.quantity}</td>
                    <td>
                      {line.batchLabel === EMPTY_BATCH_LABEL
                        ? t("detail.emptyBatch")
                        : line.batchLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      )}
    </aside>
  );
}
