import { useState } from "react";
import type { TFunction } from "../../i18n/provider.js";
import type {
  DiffRef,
  WarehouseMapLayoutVersion,
} from "../../services/warehouseFloorMap/types.js";

interface WarehouseFloorMapVersionPanelProps {
  versions: WarehouseMapLayoutVersion[];
  loading: boolean;
  restoringId: number | null;
  error: string | null;
  publishedLayoutId: number | null;
  onRestore: (versionId: number) => void;
  onCompare: (refA: DiffRef, refB: DiffRef) => void;
  onClose: () => void;
  t: TFunction;
}

export function WarehouseFloorMapVersionPanel({
  versions,
  loading,
  restoringId,
  error,
  publishedLayoutId,
  onRestore,
  onCompare,
  onClose,
  t,
}: WarehouseFloorMapVersionPanelProps) {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1]!, id];
      return [...prev, id];
    });
  };

  const compareSelected = () => {
    const a = selectedIds[0];
    const b = selectedIds[1];
    if (a === undefined || b === undefined) return;
    onCompare({ versionId: a }, { versionId: b });
  };

  return (
    <div className="floor-dialog-overlay" role="dialog" aria-modal="true" aria-label={t("floorMap.versions.title")}>
      <div className="floor-dialog floor-dialog--wide">
        <h2>{t("floorMap.versions.title")}</h2>

        {loading ? (
          <p className="floor-dialog__hint">{t("common.loading")}</p>
        ) : versions.length === 0 ? (
          <p className="floor-dialog__hint">{t("floorMap.versions.empty")}</p>
        ) : (
          <ul className="floor-version-list">
            {versions.map((version) => (
              <li key={version.id} className="floor-version-list__item">
                <label className="floor-version-list__select">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(version.id)}
                    onChange={() => toggleSelect(version.id)}
                    aria-label={t("floorMap.versions.selectForCompare", { number: version.versionNumber })}
                  />
                </label>
                <div className="floor-version-list__meta">
                  <strong>
                    {t("floorMap.versions.versionLabel", { number: version.versionNumber })}
                  </strong>
                  <span>{new Date(version.createdAt).toLocaleString()}</span>
                  {version.note ? <span>{version.note}</span> : null}
                  {version.diffSummary ? (
                    <span className="floor-version-list__diff">
                      {t("floorMap.versions.diffCount", { count: version.diffSummary.totalChanges })}
                    </span>
                  ) : null}
                </div>
                <div className="floor-version-list__actions">
                  {publishedLayoutId !== null ? (
                    <button
                      type="button"
                      onClick={() =>
                        onCompare({ versionId: version.id }, { layoutId: publishedLayoutId })
                      }
                    >
                      {t("floorMap.versions.comparePublished")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onRestore(version.id)}
                    disabled={restoringId !== null}
                  >
                    {restoringId === version.id ? t("floorMap.versions.restoring") : t("floorMap.versions.restore")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {error ? (
          <p className="floor-dialog__error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="floor-dialog__actions">
          <button type="button" onClick={compareSelected} disabled={selectedIds.length !== 2}>
            {t("floorMap.versions.compareTwo")}
          </button>
          <button type="button" onClick={onClose}>
            {t("floorMap.versions.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
