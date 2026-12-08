import type { ReactNode } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";

function toSnake(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/-/g, "_")
    .toLowerCase();
}

function looksLikeIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T/.test(value) || /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

const SKIP_KEYS = new Set([
  "payload_hash",
  "payloadHash",
  "preview_json",
  "previewJson",
  "query_json",
  "queryJson",
  "scope_json",
  "scopeJson",
  "details_json",
  "detailsJson",
  "payload_json",
  "payloadJson",
]);

type Props = {
  data: unknown;
  title?: string;
  /** Prefer these keys first when flattening a record. */
  preferKeys?: string[];
  maxArrayRows?: number;
  className?: string;
};

export function ReadableRecordPanel({
  data,
  title,
  preferKeys,
  maxArrayRows = 50,
  className,
}: Props) {
  const { t, language } = useTranslation();

  const fieldLabel = (key: string): string => {
    for (const candidate of [key, toSnake(key)]) {
      const cycle = translateCode(t, "cycleCount.metrics", candidate);
      if (cycle && cycle !== candidate) return cycle;
      const out = translateCode(t, "common.fields", candidate);
      if (out && out !== candidate) return out;
    }
    return key;
  };

  const sectionLabel = (key: string): string => {
    for (const candidate of [key, toSnake(key)]) {
      const out = translateCode(t, "common.sections", candidate);
      if (out && out !== candidate) return out;
    }
    return fieldLabel(key);
  };

  const formatScalar = (key: string, value: unknown): string => {
    if (value == null || value === "") return "—";
    if (typeof value === "boolean") return value ? t("common.yes") : t("common.no");
    if (typeof value === "number") {
      const snake = toSnake(key);
      if (
        (snake.endsWith("_rate") || snake.endsWith("_accuracy") || snake.includes("coverage")) &&
        value >= 0 &&
        value <= 1
      ) {
        return `${Math.round(value * 1000) / 10}%`;
      }
      if (Number.isInteger(value)) return String(value);
      return String(Math.round(value * 1e6) / 1e6);
    }
    const raw = String(value);
    if (looksLikeIsoDate(raw)) {
      return formatDateTime(raw, language) || raw;
    }
    const snakeKey = toSnake(key);
    for (const prefix of [
      "common.status",
      "common.severity",
      "common.dataQuality",
      "common.enums",
      "abc.modes",
      "abc.dataQualityValues",
      "abc.methods",
      "abc.avgInventoryMethods",
      "aging.rebuildModes",
      "operations.ruleCodes",
      "reports.qualityValues",
      "reports.visibilityValues",
      "warehouseMapOps.metrics",
      "warehouseMapOps.periods",
      "warehouseMapOps.buckets",
    ]) {
      const out = translateCode(t, prefix, raw);
      if (out && out !== raw) return out;
    }
    if (
      snakeKey.includes("rule") ||
      snakeKey === "rule_code" ||
      snakeKey === "alert_code" ||
      snakeKey === "recommendation_code"
    ) {
      const out = translateCode(t, "operations.ruleCodes", raw);
      if (out && out !== raw) return out;
    }
    return raw;
  };

  const orderedEntries = (obj: Record<string, unknown>): Array<[string, unknown]> => {
    const keys = Object.keys(obj).filter((k) => !SKIP_KEYS.has(k) && !k.endsWith("_json"));
    if (preferKeys?.length) {
      const pref = preferKeys.filter((k) => keys.includes(k));
      const rest = keys.filter((k) => !pref.includes(k)).sort();
      return [...pref, ...rest].map((k) => [k, obj[k]] as [string, unknown]);
    }
    return keys.map((k) => [k, obj[k]] as [string, unknown]);
  };

  const renderKeyValue = (obj: Record<string, unknown>, depth: number) => {
    const entries = orderedEntries(obj).filter(([, v]) => {
      if (isPlainObject(v) || Array.isArray(v)) return false;
      return true;
    });
    if (entries.length === 0) return null;
    return (
      <div className="table-frame" style={{ marginBottom: depth === 0 ? 12 : 8 }}>
        <table className="data-table">
          <tbody>
            {entries.map(([k, v]) => (
              <tr key={k}>
                <th scope="row">{fieldLabel(k)}</th>
                <td>{formatScalar(k, v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const renderArrayOfObjects = (rows: Array<Record<string, unknown>>, depth: number) => {
    const shown = rows.slice(0, maxArrayRows);
    const cols = Array.from(
      shown.reduce((set, row) => {
        for (const k of Object.keys(row)) {
          if (!SKIP_KEYS.has(k) && !k.endsWith("_json") && !isPlainObject(row[k]) && !Array.isArray(row[k])) {
            set.add(k);
          }
        }
        return set;
      }, new Set<string>()),
    );
    if (cols.length === 0) {
      return <p className="muted">—</p>;
    }
    return (
      <div className="table-frame" style={{ marginBottom: depth === 0 ? 12 : 8 }}>
        <table className="data-table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c}>{fieldLabel(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={i}>
                {cols.map((c) => (
                  <td key={c}>{formatScalar(c, row[c])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > shown.length ? (
          <p className="muted" style={{ marginTop: 6 }}>
            {t("common.showingNofM", { shown: shown.length, total: rows.length })}
          </p>
        ) : null}
      </div>
    );
  };

  const renderNode = (value: unknown, depth: number): ReactNode => {
    if (value == null) return <p className="muted">—</p>;
    if (Array.isArray(value)) {
      if (value.length === 0) return <p className="muted">—</p>;
      if (value.every(isPlainObject)) {
        return renderArrayOfObjects(value as Array<Record<string, unknown>>, depth);
      }
      return (
        <div className="table-frame" style={{ marginBottom: 8 }}>
          <table className="data-table">
            <tbody>
              {value.slice(0, maxArrayRows).map((item, i) => (
                <tr key={i}>
                  <td>{formatScalar("", item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (!isPlainObject(value)) {
      return (
        <div className="table-frame">
          <table className="data-table">
            <tbody>
              <tr>
                <td>{formatScalar("", value)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      );
    }

    const obj = value;
    const nestedEntries = orderedEntries(obj).filter(([, v]) => isPlainObject(v) || Array.isArray(v));
    return (
      <>
        {renderKeyValue(obj, depth)}
        {nestedEntries.map(([k, v]) => (
          <div key={k} style={{ marginBottom: 10 }}>
            <h4 style={{ margin: "0 0 6px", fontSize: "0.95rem" }}>{sectionLabel(k)}</h4>
            {depth >= 3 ? (
              <p className="muted">
                {Array.isArray(v)
                  ? t("common.arrayCount", { count: v.length })
                  : t("common.objectNested")}
              </p>
            ) : (
              renderNode(v, depth + 1)
            )}
          </div>
        ))}
      </>
    );
  };

  return (
    <div className={className}>
      {title ? <h3 style={{ marginTop: 0 }}>{title}</h3> : null}
      {renderNode(data, 0)}
    </div>
  );
}
