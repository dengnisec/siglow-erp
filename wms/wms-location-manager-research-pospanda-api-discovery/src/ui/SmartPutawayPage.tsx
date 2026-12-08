import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, type OperationProgressState } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface SmartPutawayPageProps {
  client?: WarehouseMapClient;
}

type Tab =
  | "tasks"
  | "recommend"
  | "batch"
  | "execute"
  | "overrides"
  | "exceptions"
  | "policy"
  | "pda";

type ActualTarget = { locationId: number; locationCode: string };

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function buildCsv(headers: string[], rows: string[][]): string {
  const line = (cells: string[]) => cells.map(csvCell).join(",");
  return `\uFEFF${[line(headers), ...rows.map(line)].join("\r\n")}`;
}

function translatePutawayExecuteError(
  raw: string,
  t: (key: string, vars?: Record<string, string>) => string,
): string {
  if (raw.includes("putaway_snapshot_conflict")) return t("putaway.errors.snapshotConflict");
  if (raw.includes("putaway_recommendation_expired")) return t("putaway.errors.expired");
  return raw;
}

export function SmartPutawayPage({ client: clientProp }: SmartPutawayPageProps) {
  const { t } = useTranslation();
  const { operatorId, actor } = useOperatorIdentity();
  const client = useMemo(() => {
    if (clientProp) return clientProp;
    try {
      return getWarehouseMapClient();
    } catch {
      return null;
    }
  }, [clientProp]);
  const [tab, setTab] = useState<Tab>("tasks");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<Array<{ id: number; name: string; code: string }>>(
    [],
  );
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [run, setRun] = useState<Record<string, unknown> | null>(null);
  const [batchRuns, setBatchRuns] = useState<Array<Record<string, unknown>>>([]);
  const [actualTargets, setActualTargets] = useState<Record<number, ActualTarget>>(
    {},
  );
  const [putawayLocations, setPutawayLocations] = useState<
    Array<{ id: number; location_code: string }>
  >([]);
  const [detail, setDetail] = useState<{
    task: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
  } | null>(null);
  const [policies, setPolicies] = useState<Array<Record<string, unknown>>>([]);
  const [events, setEvents] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<OperationProgressState | null>(null);
  const [execQty, setExecQty] = useState(1);
  const [overrideReason, setOverrideReason] = useState("operator_efficiency");
  const [selectedCandidateId, setSelectedCandidateId] = useState<number | null>(null);
  const [pdaScan, setPdaScan] = useState("");
  const [pdaHit, setPdaHit] = useState<Record<string, unknown> | null>(null);
  const [pdaUrl, setPdaUrl] = useState<string | null>(null);
  const [pdaQr, setPdaQr] = useState<string | null>(null);
  const [deviceId] = useState(() => `web-${Math.random().toString(36).slice(2, 8)}`);
  const [selectedHistoryGroupKey, setSelectedHistoryGroupKey] = useState<string | null>(
    null,
  );

  const loadWarehouses = useCallback(async () => {
    if (!client) {
      setError(t("putaway.apiUnavailable"));
      return;
    }
    const res = await client.listWarehouses();
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    const list = res.data ?? [];
    setWarehouses(list);
    if (!warehouseId && list[0]) setWarehouseId(list[0].id);
  }, [client, warehouseId]);

  const refresh = useCallback(async () => {
    if (!client || !warehouseId) return;
    setBusy(true);
    setError(null);
    try {
      const taskRes = await client.putawayTasksPage?.({ warehouseId });
      const polRes = await client.putawayPolicies?.({ warehouseId });
      const evRes = await client.putawayEventsPage?.({ warehouseId });
      if (!taskRes?.ok) {
        setError(taskRes ? userFacingError(taskRes) : t("putaway.apiUnavailable"));
        return;
      }
      setTasks(taskRes.data.items);
      if (polRes?.ok) setPolicies(polRes.data);
      if (evRes?.ok) setEvents(evRes.data);
    } finally {
      setBusy(false);
    }
  }, [client, warehouseId]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!client?.onPutawayBatchRecommendProgress) return;
    return client.onPutawayBatchRecommendProgress((payload) => {
      setProgress({
        label: t("putaway.batchRecommend"),
        current: payload.done,
        total: payload.total,
      });
    });
  }, [client, t]);

  useEffect(() => {
    if (!client || !warehouseId) {
      setPutawayLocations([]);
      return;
    }
    void (async () => {
      const res = await client.transferActiveLocations?.(warehouseId);
      if (res?.ok) setPutawayLocations(res.data);
    })();
  }, [client, warehouseId]);

  const pendingBatchRuns = useMemo(
    () =>
      batchRuns.filter((item) => {
        const task = tasks.find((row) => Number(row.id) === Number(item.taskId));
        return Number(task?.remainingQuantity ?? 0) > 0;
      }),
    [batchRuns, tasks],
  );

  const openTasks = useMemo(
    () =>
      tasks.filter((row) => !["completed", "cancelled"].includes(String(row.status))),
    [tasks],
  );

  const historyTasks = useMemo(
    () =>
      tasks.filter((row) =>
        ["in_progress", "partially_completed", "completed"].includes(String(row.status)),
      ),
    [tasks],
  );

  const historyGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        sourceType: string | null;
        sourceId: string | null;
        tasks: Array<Record<string, unknown>>;
      }
    >();
    for (const row of historyTasks) {
      const sourceType = row.sourceType != null ? String(row.sourceType) : null;
      const sourceId = row.sourceId != null ? String(row.sourceId) : null;
      const key =
        sourceId && sourceId.length > 0
          ? `src:${sourceType ?? "unknown"}:${sourceId}`
          : `task:${String(row.id)}`;
      const existing = map.get(key);
      if (existing) {
        existing.tasks.push(row);
      } else {
        map.set(key, {
          key,
          sourceType,
          sourceId,
          tasks: [row],
        });
      }
    }
    return [...map.values()].map((group) => {
      const statuses = group.tasks.map((row) => String(row.status));
      let status = statuses[0] ?? "completed";
      if (statuses.every((s) => s === "completed")) status = "completed";
      else if (statuses.some((s) => s === "in_progress" || s === "partially_completed")) {
        status = statuses.includes("partially_completed")
          ? "partially_completed"
          : "in_progress";
      }
      return { ...group, status };
    });
  }, [historyTasks]);

  const selectedHistoryGroup =
    historyGroups.find((g) => g.key === selectedHistoryGroupKey) ?? null;

  const loadDetail = async (taskId: number) => {
    if (!client) return;
    setSelectedTaskId(taskId);
    const task = tasks.find((row) => Number(row.id) === taskId);
    if (task) {
      const sourceType = task.sourceType != null ? String(task.sourceType) : null;
      const sourceId = task.sourceId != null ? String(task.sourceId) : null;
      const key =
        sourceId && sourceId.length > 0
          ? `src:${sourceType ?? "unknown"}:${sourceId}`
          : `task:${String(task.id)}`;
      setSelectedHistoryGroupKey(key);
    }
    const res = await client.putawayTaskDetail?.({ taskId });
    if (res?.ok) setDetail(res.data);
  };

  const recommend = async () => {
    if (!client || !selectedTaskId) return;
    setBusy(true);
    setError(null);
    setProgress({ label: t("putaway.recommend") });
    try {
      const res = await client.putawayRecommendPreview?.({ taskId: selectedTaskId });
      if (!res?.ok) {
        setError(res ? userFacingError(res) : t("putaway.recommendFailed"));
        return;
      }
      setRun(res.data);
      setTab("recommend");
      const cands = (res.data.candidates as Array<Record<string, unknown>>) ?? [];
      if (cands[0]) setSelectedCandidateId(Number(cands[0].locationId));
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  const resolveLocation = (code: string): ActualTarget | null => {
    const trimmed = code.trim();
    if (!trimmed) return null;
    const hit = putawayLocations.find(
      (loc) => loc.location_code.toUpperCase() === trimmed.toUpperCase(),
    );
    return hit ? { locationId: hit.id, locationCode: hit.location_code } : null;
  };

  const setActualForTask = (taskId: number, code: string) => {
    const resolved = resolveLocation(code);
    setActualTargets((prev) => ({
      ...prev,
      [taskId]: resolved ?? { locationId: 0, locationCode: code },
    }));
    if (selectedTaskId === taskId && resolved) {
      setSelectedCandidateId(resolved.locationId);
    }
  };

  const batchRecommend = async () => {
    if (!client || !warehouseId) return;
    const ids = openTasks.map((t) => Number(t.id)).slice(0, 500);
    setBusy(true);
    setError(null);
    setNotice(null);
    setProgress({ label: t("putaway.batchRecommend"), current: 0, total: ids.length });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    try {
      const res = await client.putawayBatchRecommendPreview?.({
        warehouseId,
        taskIds: ids,
      });
      if (!res?.ok) {
        setError(res ? userFacingError(res) : t("putaway.batchFailed"));
        return;
      }
      const payload = res.data as Record<string, unknown>;
      const runs = Array.isArray(payload.runs)
        ? (payload.runs as Array<Record<string, unknown>>)
        : [];
      const nextTargets: Record<number, ActualTarget> = {};
      for (const item of runs) {
        const taskId = Number(item.taskId);
        const top = ((item.candidates as Array<Record<string, unknown>>) ?? [])[0];
        if (!Number.isInteger(taskId) || !top) continue;
        nextTargets[taskId] = {
          locationId: Number(top.locationId),
          locationCode: String(top.locationCode),
        };
      }
      setBatchRuns(runs);
      setActualTargets(nextTargets);
      setRun(payload);
      setTab("batch");
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  const exportWorkerList = () => {
    if (batchRuns.length === 0) return;
    const headers = [
      t("putaway.colTask"),
      t("putaway.colSku"),
      t("putaway.colQty"),
      t("putaway.colSource"),
      t("putaway.recommendedLocation"),
      t("putaway.colActualLocation"),
      t("putaway.colReasons"),
    ];
    const rows = batchRuns.map((item) => {
      const task = tasks.find((row) => Number(row.id) === Number(item.taskId));
      const top = ((item.candidates as Array<Record<string, unknown>>) ?? [])[0];
      const taskId = Number(item.taskId);
      const actual = actualTargets[taskId];
      const remaining = String(task?.remainingQuantity ?? task?.quantityToPutaway ?? "");
      return [
        String(task?.taskNo ?? item.taskId ?? ""),
        String(task?.productReference ?? ""),
        remaining,
        String(task?.currentLocationCode ?? ""),
        String(top?.locationCode ?? ""),
        String(actual?.locationCode ?? top?.locationCode ?? ""),
        ((top?.positiveReasons as string[] | undefined) ?? [])
          .map((code) => {
            const key = `putaway.reasons.${String(code).replace(/:/g, "_")}`;
            const translated = t(key);
            return translated.startsWith("putaway.reasons.") ? String(code) : translated;
          })
          .join("；"),
      ];
    });
    const blob = new Blob([buildCsv(headers, rows)], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `putaway-list-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(t("putaway.exportWorkerDone"));
  };

  const executeOnePutaway = async (
    taskId: number,
    runItem: Record<string, unknown>,
    asOverride: boolean,
    quantity?: number,
  ): Promise<string | null> => {
    if (!client) return t("putaway.apiUnavailable");
    const task = tasks.find((row) => Number(row.id) === taskId);
    const remaining = Number(task?.remainingQuantity ?? 0);
    if (!Number.isFinite(remaining) || remaining <= 0) {
      return t("putaway.taskAlreadyDone");
    }
    const qty =
      quantity != null && Number.isFinite(quantity) && quantity > 0
        ? Math.min(Math.trunc(quantity), remaining)
        : remaining;
    const candidates =
      (runItem.candidates as Array<Record<string, unknown>> | undefined) ?? [];
    const top = candidates[0];
    const recommendedId = top ? Number(top.locationId) : null;
    const typed = actualTargets[taskId];
    let resolved: ActualTarget | null = null;
    if (typed && typed.locationId > 0) {
      resolved = typed;
    } else if (typed?.locationCode) {
      resolved = resolveLocation(typed.locationCode);
    } else if (selectedTaskId === taskId && selectedCandidateId) {
      const match = candidates.find(
        (c) => Number(c.locationId) === selectedCandidateId,
      );
      resolved = {
        locationId: selectedCandidateId,
        locationCode: String(match?.locationCode ?? top?.locationCode ?? ""),
      };
    } else if (recommendedId != null) {
      resolved = {
        locationId: recommendedId,
        locationCode: String(top?.locationCode ?? ""),
      };
    }
    if (!resolved || resolved.locationId <= 0) {
      return t("putaway.invalidActualLocation");
    }
    const needOverride =
      asOverride || recommendedId == null || resolved.locationId !== recommendedId;
    const payload: Record<string, unknown> = {
      taskId,
      targetLocationId: resolved.locationId,
      quantity: qty,
      recommendationRunId: runItem.id ?? null,
      deviceId,
      clientEventId: `exec-${Date.now()}-${taskId}-${Math.random().toString(36).slice(2, 6)}`,
      operatorId: operatorId || actor || "web-operator",
    };
    if (needOverride) {
      payload.overrideReasonCode = overrideReason;
      payload.overrideReasonNote = "ui actual location";
    }
    const res = needOverride
      ? await client.putawayOverride?.(payload)
      : await client.putawayExecute?.(payload);
    if (!res?.ok) {
      return res
        ? translatePutawayExecuteError(userFacingError(res), t)
        : t("putaway.executeFailed");
    }
    return null;
  };

  const executePutaway = async (asOverride: boolean) => {
    if (!selectedTaskId) return;
    const runItem =
      tab === "batch"
        ? (batchRuns.find((item) => Number(item.taskId) === selectedTaskId) ?? run)
        : run;
    if (!runItem) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const failed = await executeOnePutaway(
        selectedTaskId,
        runItem,
        asOverride,
        execQty,
      );
      if (failed) {
        setError(failed);
        return;
      }
      await refresh();
      await loadDetail(selectedTaskId);
      setTab("execute");
    } finally {
      setBusy(false);
    }
  };

  const confirmAllPutaway = async () => {
    const pending = pendingBatchRuns;
    if (pending.length === 0) {
      setError(null);
      setNotice(t("putaway.confirmAllNone"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    let ok = 0;
    let lastError: string | null = null;
    setProgress({
      label: t("putaway.confirmAllPutaway"),
      current: 0,
      total: pending.length,
    });
    try {
      for (const item of pending) {
        const failed = await executeOnePutaway(Number(item.taskId), item, false);
        if (failed) {
          lastError = failed;
          break;
        }
        ok += 1;
        setProgress({
          label: t("putaway.confirmAllPutaway"),
          current: ok,
          total: pending.length,
        });
      }
      await refresh();
      if (lastError) {
        setError(
          t("putaway.confirmPartial", { ok: String(ok), error: lastError }),
        );
      } else {
        setNotice(t("putaway.confirmAllOk", { ok: String(ok) }));
      }
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  const syncToPda = async () => {
    if (!client || !warehouseId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const items = batchRuns
        .map((item) => {
          const taskId = Number(item.taskId);
          const actual = actualTargets[taskId];
          const top = ((item.candidates as Array<Record<string, unknown>>) ?? [])[0];
          const locationId = actual?.locationId || Number(top?.locationId);
          const task = tasks.find((row) => Number(row.id) === taskId);
          if (!taskId || !locationId) return null;
          return {
            taskId,
            locationId,
            quantity: Number(task?.remainingQuantity ?? 0) || undefined,
            runId: typeof item.id === "number" ? item.id : Number(item.id),
          };
        })
        .filter((row): row is NonNullable<typeof row> => row != null);
      const res = await client.putawayPdaPublish?.({
        warehouseId,
        items,
        actor: actor.trim() || operatorId || "web-operator",
      });
      if (!res?.ok) {
        setError(res ? userFacingError(res) : t("putaway.pdaSyncFailed"));
        return;
      }
      setPdaUrl(String(res.data.pdaUrl ?? ""));
      setPdaQr(typeof res.data.qrDataUrl === "string" ? res.data.qrDataUrl : null);
      setNotice(
        t("putaway.pdaSyncOk", { count: String(res.data.count ?? items.length) }),
      );
      setTab("pda");
    } finally {
      setBusy(false);
    }
  };

  const lookupPdaScan = async () => {
    if (!client) return;
    const q = pdaScan.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.putawayPdaLookup?.({ warehouseId, q });
      if (!res?.ok) {
        setError(res ? userFacingError(res) : t("putaway.pdaLookupFailed"));
        setPdaHit(null);
        return;
      }
      const data = res.data;
      if (!data.found) {
        setPdaHit(null);
        setError(
          data.reason === "unknown_sku"
            ? t("putaway.pdaUnknownSku")
            : t("putaway.pdaNoTask"),
        );
        return;
      }
      setPdaHit(data);
    } finally {
      setBusy(false);
    }
  };

  const savePolicy = async () => {
    if (!client || !warehouseId) return;
    const current = policies[0] ?? {};
    const res = await client.putawayPolicySave?.({
      warehouseId,
      topN: Number(current.topN ?? 5),
      capacitySafetyMarginPercent: Number(current.capacitySafetyMarginPercent ?? 5),
      unknownWeightStrategy: current.unknownWeightStrategy ?? "ALLOW_WITH_WARNING",
      unknownDimensionStrategy: current.unknownDimensionStrategy ?? "ALLOW_WITH_WARNING",
      allowMixedSku: current.allowMixedSku !== false,
      allowMixedBatch: current.allowMixedBatch === true,
    });
    if (!res?.ok) setError(res ? userFacingError(res) : t("common.errors.saveFailed"));
    else await refresh();
  };

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "tasks", label: t("putaway.tabTasks") },
    { key: "recommend", label: t("putaway.tabRecommend") },
    { key: "batch", label: t("putaway.tabBatch") },
    { key: "execute", label: t("putaway.tabExecute") },
    { key: "overrides", label: t("putaway.tabOverrides") },
    { key: "exceptions", label: t("putaway.tabExceptions") },
    { key: "policy", label: t("putaway.tabPolicy") },
    { key: "pda", label: t("putaway.tabPda") },
  ];

  const candidates = (run?.candidates as Array<Record<string, unknown>>) ?? [];
  const codeLabel = (kind: string, code: unknown) => {
    if (code == null || String(code).trim() === "") return "—";
    const raw = String(code).replace(/:/g, "_");
    const key = `putaway.${kind}.${raw}`;
    const translated = t(key);
    return translated.startsWith(`putaway.${kind}.`) ? String(code) : translated;
  };
  const reasonLabel = (code: string) => codeLabel("reasons", code);
  const warningLabel = (code: string) => codeLabel("warnings", code);
  const scoreBreakdown =
    (candidates[0]?.scoreBreakdown as Record<string, number> | undefined) ?? null;

  return (
    <section className="page smart-putaway-page" aria-label={t("putaway.title")}>
      <header className="page-header">
        <h1>{t("putaway.title")}</h1>
        <p className="muted">{t("putaway.subtitle")}</p>
      </header>

      <div className="toolbar">
        <label>
          {t("putaway.warehouse")}
          <select
            value={warehouseId ?? ""}
            onChange={(e) => setWarehouseId(Number(e.target.value))}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void refresh()} disabled={busy}>
          {t("putaway.refresh")}
        </button>
        <button type="button" onClick={() => void recommend()} disabled={!selectedTaskId || busy}>
          {t("putaway.recommend")}
        </button>
        <button type="button" onClick={() => void batchRecommend()} disabled={busy}>
          {t("putaway.batchRecommend")}
        </button>
      </div>

      <OperationProgressBar progress={progress} />

      {error ? <p className="error" role="alert">{error}</p> : null}
      {notice ? <p className="muted" role="status">{notice}</p> : null}

      <div className="tabs" role="tablist">
        {tabs.map((tabItem) => (
          <button
            key={tabItem.key}
            type="button"
            role="tab"
            className={tab === tabItem.key ? "is-active" : ""}
            aria-selected={tab === tabItem.key}
            onClick={() => setTab(tabItem.key)}
          >
            {tabItem.label}
          </button>
        ))}
      </div>

      {tab === "tasks" ? (
        <div className="panel">
          <p className="muted">{t("putaway.clickTaskHint")}</p>
          {openTasks.length === 0 ? (
            <p className="muted">{t("putaway.emptyTasks")}</p>
          ) : (
            <div className="smart-putaway-table-wrap">
              <table className="smart-putaway-table">
                <thead>
                  <tr>
                    <th>{t("putaway.colTask")}</th>
                    <th>{t("putaway.colSku")}</th>
                    <th>{t("putaway.colBatch")}</th>
                    <th>{t("putaway.colQty")}</th>
                    <th>{t("putaway.colSource")}</th>
                    <th>{t("putaway.colAbc")}</th>
                    <th>{t("putaway.colStatus")}</th>
                  </tr>
                </thead>
                <tbody>
                  {openTasks.map((row) => (
                    <tr
                      key={String(row.id)}
                      className={selectedTaskId === Number(row.id) ? "is-selected" : ""}
                      onClick={() => void loadDetail(Number(row.id))}
                    >
                      <td>{String(row.taskNo)}</td>
                      <td>
                        {String(row.productReference)} — {String(row.productName)}
                      </td>
                      <td>{String(row.batchNo ?? "—")}</td>
                      <td>
                        {String(row.quantityPutaway)}/{String(row.quantityToPutaway)}
                      </td>
                      <td>{String(row.currentLocationCode)}</td>
                      <td>
                        {String(row.abcClass ?? "—")}/{String(row.xyzClass ?? "—")}
                      </td>
                      <td>{codeLabel("status", row.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {detail && openTasks.some((row) => Number(row.id) === selectedTaskId) ? (
            <div className="detail">
              <h3>{t("putaway.taskDetail")}</h3>
              <p>
                {String(detail.task.productReference)} · {t("putaway.sourceLocation")}:{" "}
                {String(detail.task.currentLocationCode)} · {t("putaway.remaining")}:{" "}
                {String(detail.task.remainingQuantity)}
              </p>
              <ul>
                {detail.items.map((it) => (
                  <li key={String(it.id)}>
                    #{String(it.executionNo)} → {String(it.targetLocationCode)} ×{" "}
                    {String(it.quantity)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "recommend" || tab === "batch" ? (
        <div className="panel">
          <h3>{t("putaway.recommendedLocation")}</h3>
          {tab === "batch" ? (
            <p className="muted">
              {t("putaway.batchMeta", { count: String(batchRuns.length) })}
            </p>
          ) : run ? (
            <p className="muted">
              {t("putaway.runMeta", {
                runNo: String(run.runNo ?? "—"),
                status: codeLabel("runStatus", run.status),
                count: String(run.candidateCount ?? candidates.length),
              })}
              {run.expiresAt
                ? ` · ${t("putaway.expiresAt", { expires: String(run.expiresAt) })}`
                : ""}
            </p>
          ) : (
            <p className="muted">{t("putaway.noRun")}</p>
          )}
          {Array.isArray(run?.warnings) && (run.warnings as string[]).length > 0 ? (
            <p className="muted" role="status">
              {(run.warnings as string[]).map(warningLabel).join(" · ")}
            </p>
          ) : null}
          {tab === "batch" && batchRuns.length > 0 ? (
            <>
              <p className="muted">{t("putaway.batchHint")}</p>
              <datalist id="putaway-location-options">
                {putawayLocations.map((loc) => (
                  <option key={loc.id} value={loc.location_code} />
                ))}
              </datalist>
              <div className="smart-putaway-table-wrap">
                <table className="smart-putaway-table">
                  <thead>
                    <tr>
                      <th>{t("putaway.colTask")}</th>
                      <th>{t("putaway.colSku")}</th>
                      <th>{t("putaway.colQty")}</th>
                      <th>{t("putaway.recommendedLocation")}</th>
                      <th>{t("putaway.colActualLocation")}</th>
                      <th>{t("putaway.colReasons")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batchRuns.map((item) => {
                      const cands =
                        (item.candidates as Array<Record<string, unknown>> | undefined) ??
                        [];
                      const top = cands[0];
                      const taskId = Number(item.taskId);
                      const task = tasks.find((row) => Number(row.id) === taskId);
                      const actual = actualTargets[taskId];
                      const remaining = Number(task?.remainingQuantity ?? 0);
                      return (
                        <tr
                          key={String(item.id ?? item.taskId)}
                          className={
                            selectedTaskId === taskId ? "is-selected" : ""
                          }
                          onClick={() => {
                            if (item.taskId != null) void loadDetail(taskId);
                            const locId = actual?.locationId || Number(top?.locationId);
                            if (locId) setSelectedCandidateId(locId);
                            if (remaining > 0) setExecQty(remaining);
                          }}
                        >
                          <td>{String(task?.taskNo ?? item.runNo ?? item.taskId)}</td>
                          <td>{String(task?.productReference ?? "—")}</td>
                          <td>
                            {task
                              ? `${String(task.remainingQuantity ?? 0)}/${String(task.quantityToPutaway ?? "—")}`
                              : "—"}
                          </td>
                          <td>
                            {top
                              ? `${String(top.locationCode)}（${codeLabel("role", top.locationRole)} · ${t("putaway.colLevel")} ${String(top.level)}）`
                              : "—"}
                          </td>
                          <td>
                            <input
                              className="smart-putaway-location-input"
                              list="putaway-location-options"
                              value={actual?.locationCode ?? String(top?.locationCode ?? "")}
                              aria-label={t("putaway.colActualLocation")}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                e.stopPropagation();
                                setActualForTask(taskId, e.target.value);
                              }}
                            />
                          </td>
                          <td>
                            {((top?.positiveReasons as string[] | undefined) ?? [])
                              .map(reasonLabel)
                              .join("，")}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="smart-putaway-table-wrap">
              <table className="smart-putaway-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t("putaway.colLocation")}</th>
                    <th>{t("putaway.colScore")}</th>
                    <th>{t("putaway.colReasons")}</th>
                    <th>{t("putaway.colWarnings")}</th>
                    <th>{t("putaway.colRemaining")}</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c) => (
                    <tr
                      key={String(c.id)}
                      className={
                        selectedCandidateId === Number(c.locationId) ? "is-selected" : ""
                      }
                      onClick={() => setSelectedCandidateId(Number(c.locationId))}
                    >
                      <td>{String(c.rank)}</td>
                      <td>
                        {String(c.locationCode)}（{codeLabel("role", c.locationRole)} ·{" "}
                        {t("putaway.colLevel")} {String(c.level)}）
                      </td>
                      <td>{String(c.totalScore)}</td>
                      <td>
                        {((c.positiveReasons as string[] | undefined) ?? [])
                          .map(reasonLabel)
                          .join("，")}
                      </td>
                      <td>
                        {((c.warnings as string[] | undefined) ?? [])
                          .map(warningLabel)
                          .join("，")}
                      </td>
                      <td>
                        {t("putaway.remainingUnits")}: {String(c.remainingUnits ?? "—")}
                        {" · "}
                        {t("putaway.remainingWeight")}: {String(c.remainingWeightG ?? "—")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {scoreBreakdown ? (
            <details>
              <summary>{t("putaway.scoreBreakdown")}</summary>
              <table className="smart-putaway-scores">
                <tbody>
                  {Object.entries(scoreBreakdown).map(([key, value]) => (
                    <tr key={key}>
                      <th>{codeLabel("scores", key)}</th>
                      <td>{String(value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}
          <div className="toolbar">
            <label>
              {t("putaway.quantity")}
              <input
                type="number"
                min={1}
                value={execQty}
                onChange={(e) => setExecQty(Number(e.target.value))}
              />
            </label>
            <label>
              {t("putaway.overrideReason")}
              <select value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)}>
                <option value="physical_obstruction">{t("putaway.override.physical_obstruction")}</option>
                <option value="temporary_location_issue">{t("putaway.override.temporary_location_issue")}</option>
                <option value="operator_efficiency">{t("putaway.override.operator_efficiency")}</option>
                <option value="location_label_problem">{t("putaway.override.location_label_problem")}</option>
                <option value="capacity_data_incorrect">{t("putaway.override.capacity_data_incorrect")}</option>
                <option value="supervisor_instruction">{t("putaway.override.supervisor_instruction")}</option>
                <option value="other">{t("putaway.override.other")}</option>
              </select>
            </label>
            {tab === "batch" ? (
              <>
                <button
                  type="button"
                  onClick={exportWorkerList}
                  disabled={busy || batchRuns.length === 0}
                >
                  {t("putaway.exportWorkerList")}
                </button>
                <button
                  type="button"
                  onClick={() => void syncToPda()}
                  disabled={busy || !warehouseId}
                >
                  {t("putaway.syncToPda")}
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void executePutaway(false)}
              disabled={busy || !selectedTaskId}
            >
              {t("putaway.confirmPutaway")}
            </button>
            {tab === "batch" ? (
              <button
                type="button"
                onClick={() => void confirmAllPutaway()}
                disabled={busy || pendingBatchRuns.length === 0}
              >
                {t("putaway.confirmAllPutaway")}
              </button>
            ) : null}
            <button type="button" onClick={() => void executePutaway(true)} disabled={busy || !selectedTaskId}>
              {t("putaway.overrideRecommend")}
            </button>
            <button type="button" onClick={() => void recommend()} disabled={busy}>
              {t("putaway.reRecommend")}
            </button>
          </div>
        </div>
      ) : null}

      {tab === "execute" ? (
        <div className="panel">
          <h3>{t("putaway.tabExecute")}</h3>
          <p className="muted">{t("putaway.historyThumbHint")}</p>
          {historyGroups.length === 0 ? (
            <p className="muted">{t("putaway.emptyHistory")}</p>
          ) : (
            <div className="smart-putaway-history-groups" role="list">
              {historyGroups.map((group) => {
                const title =
                  group.sourceId && group.sourceId.length > 0
                    ? group.sourceId
                    : String(group.tasks[0]?.taskNo ?? group.key);
                const kindLabel =
                  group.sourceType === "receiving"
                    ? t("putaway.inboundOrder")
                    : group.sourceId
                      ? t("putaway.sourceDoc")
                      : t("putaway.colTask");
                const done = group.status === "completed";
                return (
                  <button
                    key={group.key}
                    type="button"
                    role="listitem"
                    className={[
                      "smart-putaway-history-card",
                      selectedHistoryGroupKey === group.key ? "is-selected" : "",
                      done ? "is-done" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onClick={() => {
                      setSelectedHistoryGroupKey(group.key);
                      setDetail(null);
                      setSelectedTaskId(null);
                    }}
                  >
                    <span className="smart-putaway-history-card__kind">{kindLabel}</span>
                    <span className="smart-putaway-history-card__title">{title}</span>
                    <span className="smart-putaway-history-card__meta">
                      {codeLabel("status", group.status)} ·{" "}
                      {t("putaway.groupTaskCount", {
                        count: String(group.tasks.length),
                      })}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {selectedHistoryGroup ? (
            <div className="detail">
              <h3>{t("putaway.groupDetail")}</h3>
              <p className="muted">{t("putaway.selectHistoryTask")}</p>
              <div className="smart-putaway-table-wrap">
                <table className="smart-putaway-table">
                  <thead>
                    <tr>
                      <th>{t("putaway.colTask")}</th>
                      <th>{t("putaway.colSku")}</th>
                      <th>{t("putaway.colQty")}</th>
                      <th>{t("putaway.colStatus")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedHistoryGroup.tasks.map((row) => {
                      const id = Number(row.id);
                      return (
                        <tr
                          key={String(row.id)}
                          className={selectedTaskId === id ? "is-selected" : ""}
                          onClick={() => void loadDetail(id)}
                        >
                          <td>{String(row.taskNo)}</td>
                          <td>
                            {String(row.productReference)} — {String(row.productName)}
                          </td>
                          <td>
                            {String(row.quantityPutaway)}/{String(row.quantityToPutaway)}
                          </td>
                          <td>{codeLabel("status", row.status)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {detail &&
              selectedHistoryGroup.tasks.some((row) => Number(row.id) === selectedTaskId) ? (
                <>
                  <h3>{t("putaway.taskDetail")}</h3>
                  <p>
                    {String(detail.task.taskNo)} · {String(detail.task.productReference)} ·{" "}
                    {codeLabel("status", detail.task.status)} · {t("putaway.colQty")}{" "}
                    {String(detail.task.quantityPutaway)}/
                    {String(detail.task.quantityToPutaway)}
                  </p>
                  {detail.items.length === 0 ? (
                    <p className="muted">{t("putaway.noExecutions")}</p>
                  ) : (
                    <ul>
                      {detail.items.map((it) => (
                        <li key={String(it.id)}>
                          #{String(it.executionNo)} → {String(it.targetLocationCode)} ×{" "}
                          {String(it.quantity)}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : null}
            </div>
          ) : historyGroups.length > 0 ? (
            <p className="muted">{t("putaway.selectHistoryGroup")}</p>
          ) : null}
        </div>
      ) : null}

      {tab === "overrides" ? (
        <div className="panel">
          <ul>
            {((events?.overrides as Array<Record<string, unknown>>) ?? []).map((o) => (
              <li key={String(o.id)}>
                {String(o.task_no)}: {String(o.original_location_id)} →{" "}
                {String(o.selected_location_id)}（{codeLabel("override", o.reason_code)}）
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tab === "exceptions" ? (
        <div className="panel">
          <ul>
            {((events?.exceptions as Array<Record<string, unknown>>) ?? []).map((x) => (
              <li key={String(x.id)}>
                {codeLabel("warnings", x.exception_code)}
                {x.message ? ` — ${warningLabel(String(x.message))}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {tab === "policy" ? (
        <div className="panel">
          <ReadableRecordPanel data={policies[0] ?? {}} />
          <button type="button" onClick={() => void savePolicy()}>
            {t("putaway.savePolicy")}
          </button>
        </div>
      ) : null}

      {tab === "pda" ? (
        <div className="panel pda-putaway">
          <h3>{t("putaway.pdaScanTitle")}</h3>
          <p className="muted">{t("putaway.pdaScanHint")}</p>
          {pdaUrl ? (
            <p>
              {t("putaway.pdaUrl")}{" "}
              <a href={pdaUrl} target="_blank" rel="noreferrer">
                {pdaUrl}
              </a>
            </p>
          ) : (
            <p className="muted">{t("putaway.pdaNeedSync")}</p>
          )}
          {pdaQr ? (
            <p>
              <img src={pdaQr} alt="PDA QR" width={180} height={180} />
            </p>
          ) : null}
          <label>
            {t("putaway.pdaScanLabel")}
            <input
              value={pdaScan}
              autoFocus
              onChange={(e) => setPdaScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void lookupPdaScan();
                }
              }}
            />
          </label>
          <button type="button" onClick={() => void lookupPdaScan()} disabled={busy}>
            {t("putaway.pdaLookup")}
          </button>
          {pdaHit?.found ? (
            <div className="pda-putaway-result">
              <p className="pda-putaway-location">{String(pdaHit.locationCode)}</p>
              <p>
                {String(pdaHit.productReference)} {String(pdaHit.productName ?? "")}
              </p>
              <p className="muted">
                {t("putaway.colQty")} {String(pdaHit.remainingQuantity)}
                {pdaHit.sourceLocationCode
                  ? ` · ${t("putaway.colSource")} ${String(pdaHit.sourceLocationCode)}`
                  : ""}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
