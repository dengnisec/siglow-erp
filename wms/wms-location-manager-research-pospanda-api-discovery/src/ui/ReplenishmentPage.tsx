import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { DetailDialog } from "./DetailDialog.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useAuth, useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface ReplenishmentPageProps {
  client?: WarehouseMapClient;
}

function formatReplenishmentMetric(
  t: (key: string, params?: Record<string, string | number>) => string,
  key: string,
  value: unknown,
): string {
  if (value == null || value === "") return "—";
  if (key === "averageCompletionTimeSeconds" && typeof value === "number") {
    if (value < 60) return t("replenishment.secondsValue", { n: Math.round(value) });
    const mins = Math.floor(value / 60);
    const secs = Math.round(value % 60);
    return t("replenishment.minutesSecondsValue", { m: mins, s: secs });
  }
  if (typeof value === "number" && !Number.isInteger(value)) {
    return String(Math.round(value * 1000) / 1000);
  }
  return String(value);
}

function metricLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  key: string,
): string {
  return translateCode(t, "replenishment.metricsLabels", key) || key;
}

type Tab =
  | "dashboard"
  | "suggestions"
  | "tasks"
  | "urgent"
  | "wave"
  | "order"
  | "completed"
  | "exceptions"
  | "policy"
  | "map"
  | "metrics"
  | "history";

export function ReplenishmentPage({ client: clientProp }: ReplenishmentPageProps) {
  const { t } = useTranslation();
  const { isSuperuser } = useAuth();
  const { actor, operatorId, permissionRole } = useOperatorIdentity();
  const client = useMemo(() => {
    if (clientProp) return clientProp;
    try {
      return getWarehouseMapClient();
    } catch {
      return null;
    }
  }, [clientProp]);

  const [tab, setTab] = useState<Tab>("dashboard");
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouses, setWarehouses] = useState<
    Array<{ id: number; name: string; code: string }>
  >([]);
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(null);
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [policies, setPolicies] = useState<Array<Record<string, unknown>>>([]);
  const [profiles, setProfiles] = useState<Array<Record<string, unknown>>>([]);
  const [metrics, setMetrics] = useState<Record<string, unknown> | null>(null);
  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [heatmap, setHeatmap] = useState<Record<string, unknown> | null>(null);
  const [taskDetail, setTaskDetail] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();
  const [role, setRole] = useState<"supervisor" | "operator">(permissionRole);
  const effectiveRole = isSuperuser ? role : permissionRole;
  const [execQty, setExecQty] = useState(0);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [profileForm, setProfileForm] = useState({
    productId: 1,
    locationId: 1,
    minimumQuantity: 10,
    maximumQuantity: 100,
    safetyStockQuantity: 5,
  });

  const loadWarehouses = useCallback(async () => {
    if (!client) {
      setError(t("replenishment.apiUnavailable"));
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
  }, [client, warehouseId, t]);

  const refresh = useCallback(async () => {
    if (!client || !warehouseId) return;
    setBusy(true);
    setError(null);
    try {
      const [dash, taskRes, polRes, profRes, metRes, runRes] = await Promise.all([
        client.replenishmentDashboard?.({ warehouseId, role: effectiveRole }),
        client.replenishmentTasksPage?.({ warehouseId, role: effectiveRole }),
        client.replenishmentPolicies?.({ warehouseId, role: effectiveRole }),
        client.replenishmentProfiles?.({ warehouseId, role: effectiveRole }),
        client.replenishmentMetrics?.({ warehouseId, role: effectiveRole }),
        client.replenishmentRunsPage?.({ warehouseId, role: effectiveRole }),
      ]);
      if (dash && !dash.ok) throw new Error(userFacingError(dash));
      if (taskRes && !taskRes.ok) throw new Error(userFacingError(taskRes));
      if (polRes && !polRes.ok) throw new Error(userFacingError(polRes));
      if (profRes && !profRes.ok) throw new Error(userFacingError(profRes));
      if (metRes && !metRes.ok) throw new Error(userFacingError(metRes));
      if (runRes && !runRes.ok) throw new Error(userFacingError(runRes));
      setDashboard(dash?.data ?? null);
      setTasks(taskRes?.data?.items ?? []);
      setPolicies((polRes?.data as Array<Record<string, unknown>>) ?? []);
      setProfiles((profRes?.data as Array<Record<string, unknown>>) ?? []);
      setMetrics(metRes?.data ?? null);
      setRuns((runRes?.data as { items: Array<Record<string, unknown>> })?.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [client, warehouseId, effectiveRole]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runPreview = async (triggerType: string) => {
    if (!client || !warehouseId) return;
    setBusy(true);
    setError(null);
    const previewLabel =
      triggerType === "ORDER_DRIVEN"
        ? t("replenishment.previewOrder")
        : triggerType === "WAVE_DRIVEN"
          ? t("replenishment.previewWave")
          : t("replenishment.previewMinMax");
    try {
      await runWithProgress(previewLabel, async () => {
        const res = await client.replenishmentPreview?.({
          warehouseId,
          triggerType,
          role: effectiveRole,
          createdBy: actor.trim() || operatorId,
        });
        if (!res?.ok) throw new Error(userFacingError(res!));
        setPreview(res.data ?? null);
        setTab("suggestions");
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (!client || !warehouseId || !preview) return;
    setBusy(true);
    setError(null);
    try {
      await runWithProgress(t("replenishment.commit"), async () => {
        const res = await client.replenishmentCommit?.({
          warehouseId,
          runId: Number(preview.runId),
          role: effectiveRole,
          createdBy: actor.trim() || operatorId,
          clientEventId: `commit-${preview.runId}-${Date.now()}`,
        });
        if (!res?.ok) throw new Error(userFacingError(res!));
        await refresh();
        setTab("tasks");
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openTask = async (taskId: number) => {
    if (!client) return;
    setSelectedTaskId(taskId);
    const res = await client.replenishmentTaskDetail?.({ taskId, role: effectiveRole });
    if (!res?.ok) {
      setError(userFacingError(res!));
      return;
    }
    setTaskDetail(res.data ?? null);
    const rem = Number(
      (res.data as { task?: { remaining_quantity?: number } })?.task
        ?.remaining_quantity ?? 0,
    );
    setExecQty(rem);
  };

  const executeSelected = async () => {
    if (!client || !selectedTaskId || !taskDetail) return;
    const allocs =
      ((taskDetail as { allocations?: Array<Record<string, unknown>> }).allocations ??
        []) as Array<Record<string, unknown>>;
    const hold = allocs.find((a) => Number(a.remaining_held_quantity) > 0);
    if (!hold) {
      setError(t("replenishment.noHold"));
      return;
    }
    setBusy(true);
    try {
      const task = (taskDetail as { task: Record<string, unknown> }).task;
      const deviceId = "ui-device";
      const base = `exec-${selectedTaskId}-${Date.now()}`;
      await client.replenishmentTaskStart?.({
        taskId: selectedTaskId,
        operatorId: operatorId || actor.trim() || "ui-op",
        role: effectiveRole,
      });
      await client.replenishmentScanSource?.({
        taskId: selectedTaskId,
        deviceId,
        clientEventId: `${base}-src`,
        role: effectiveRole,
        payload: { locationId: Number(hold.source_location_id) },
      });
      await client.replenishmentScanProduct?.({
        taskId: selectedTaskId,
        deviceId,
        clientEventId: `${base}-prod`,
        role: effectiveRole,
        payload: { productId: Number(task.product_id) },
      });
      await client.replenishmentScanBatch?.({
        taskId: selectedTaskId,
        deviceId,
        clientEventId: `${base}-batch`,
        role: effectiveRole,
        payload: { batchNo: hold.batch_no ?? null },
      });
      await client.replenishmentScanTarget?.({
        taskId: selectedTaskId,
        deviceId,
        clientEventId: `${base}-tgt`,
        role: effectiveRole,
        payload: { locationId: Number(task.target_location_id) },
      });
      const res = await client.replenishmentExecute?.({
        taskId: selectedTaskId,
        sourceLocationId: Number(hold.source_location_id),
        quantity: execQty,
        batchNo: hold.batch_no ?? null,
        deviceId,
        clientEventId: `${base}-ex`,
        operatorId: operatorId || actor.trim() || "ui-op",
        role: effectiveRole,
      });
      if (!res?.ok) throw new Error(userFacingError(res!));
      await openTask(selectedTaskId);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = async () => {
    if (!client || !warehouseId) return;
    setBusy(true);
    try {
      const res = await client.replenishmentProfileSave?.({
        warehouseId,
        ...profileForm,
        isPrimary: true,
        role: effectiveRole
      });
      if (!res?.ok) throw new Error(userFacingError(res!));
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadHeatmap = async () => {
    if (!client || !warehouseId) return;
    const res = await client.replenishmentHeatmap?.({
      warehouseId,
      metricType: "replenishment_need",
      role: effectiveRole
    });
    if (!res?.ok) {
      setError(userFacingError(res!));
      return;
    }
    setHeatmap(res.data ?? null);
  };

  const filteredTasks = useMemo(() => {
    if (tab === "urgent") {
      return tasks.filter((t) =>
        ["critical", "urgent"].includes(String(t.priority_code)),
      );
    }
    if (tab === "wave") return tasks.filter((t) => t.trigger_type === "WAVE_DRIVEN");
    if (tab === "order") return tasks.filter((t) => t.trigger_type === "ORDER_DRIVEN");
    if (tab === "completed") return tasks.filter((t) => t.status === "completed");
    return tasks;
  }, [tasks, tab]);

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "dashboard", label: t("replenishment.tabDashboard") },
    { id: "suggestions", label: t("replenishment.tabSuggestions") },
    { id: "tasks", label: t("replenishment.tabTasks") },
    { id: "urgent", label: t("replenishment.tabUrgent") },
    { id: "wave", label: t("replenishment.tabWave") },
    { id: "order", label: t("replenishment.tabOrder") },
    { id: "completed", label: t("replenishment.tabCompleted") },
    { id: "exceptions", label: t("replenishment.tabExceptions") },
    { id: "policy", label: t("replenishment.tabPolicy") },
    { id: "map", label: t("replenishment.tabMap") },
    { id: "metrics", label: t("replenishment.tabMetrics") },
    { id: "history", label: t("replenishment.tabHistory") },
  ];

  return (
    <div className="page-panel" data-testid="replenishment-page">
      <header className="page-header">
        <div>
          <h1>{t("replenishment.title")}</h1>
          <p className="muted">{t("replenishment.subtitle")}</p>
        </div>
        <div className="toolbar">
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
          <select
            value={role}
            disabled={!isSuperuser}
            onChange={(e) => setRole(e.target.value as "supervisor" | "operator")}
          >
            <option value="supervisor">{t("replenishment.roles.supervisor")}</option>
            <option value="operator">{t("replenishment.roles.operator")}</option>
          </select>
          <button type="button" onClick={() => void refresh()} disabled={busy}>
            {t("replenishment.refresh")}
          </button>
        </div>
      </header>

      {error ? <div className="error-banner">{error}</div> : null}
      <OperationProgressBar progress={progress} />

      <nav className="tab-row">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            className={tab === item.id ? "tab active" : "tab"}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {tab === "dashboard" && dashboard ? (
        <section>
          <div className="table-frame" style={{ marginBottom: 12 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("replenishment.metric")}</th>
                  <th>{t("replenishment.value")}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(dashboard).map(([k, v]) => (
                  <tr key={k}>
                    <th scope="row">{metricLabel(t, k)}</th>
                    <td>{formatReplenishmentMetric(t, k, v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="toolbar">
            <button type="button" onClick={() => void runPreview("MIN_MAX")}>
              {t("replenishment.previewMinMax")}
            </button>
            <button type="button" onClick={() => void runPreview("ORDER_DRIVEN")}>
              {t("replenishment.previewOrder")}
            </button>
            <button type="button" onClick={() => void runPreview("WAVE_DRIVEN")}>
              {t("replenishment.previewWave")}
            </button>
          </div>
        </section>
      ) : null}

      {tab === "suggestions" ? (
        <section>
          <div className="toolbar">
            <button type="button" onClick={() => void runPreview("MIN_MAX")} disabled={busy}>
              {t("replenishment.previewMinMax")}
            </button>
            <button
              type="button"
              onClick={() => void runCommit()}
              disabled={busy || !preview}
            >
              {t("replenishment.commit")}
            </button>
          </div>
          {preview ? (
            <ReadableRecordPanel data={preview} />
          ) : (
            <p className="muted">{t("replenishment.noPreview")}</p>
          )}
        </section>
      ) : null}

      {["tasks", "urgent", "wave", "order", "completed"].includes(tab) ? (
        <section>
          <div className="table-frame">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("replenishment.colTask")}</th>
                  <th>{t("replenishment.colProduct")}</th>
                  <th>{t("replenishment.colTarget")}</th>
                  <th>{t("replenishment.colQty")}</th>
                  <th>{t("replenishment.colStatus")}</th>
                  <th>{t("replenishment.colPriority")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filteredTasks.map((row) => (
                  <tr key={String(row.id)}>
                    <td>{String(row.task_no)}</td>
                    <td>{String(row.product_reference ?? row.product_id)}</td>
                    <td>{String(row.target_location_code ?? row.target_location_id)}</td>
                    <td>
                      {String(row.completed_quantity)}/{String(row.suggested_quantity)}
                    </td>
                    <td>{translateCode(t, "common.status", row.status)}</td>
                    <td>{String(row.priority_code)}</td>
                    <td>
                      <button type="button" onClick={() => void openTask(Number(row.id))}>
                        {t("replenishment.open")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <DetailDialog
            open={Boolean(taskDetail)}
            title={t("replenishment.taskDetail")}
            onClose={() => setTaskDetail(null)}
            footer={
              taskDetail ? (
                <div className="toolbar">
                  <label>
                    {t("replenishment.execQty")}
                    <input
                      type="number"
                      value={execQty}
                      onChange={(e) => setExecQty(Number(e.target.value))}
                    />
                  </label>
                  <button type="button" onClick={() => void executeSelected()} disabled={busy}>
                    {t("replenishment.execute")}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!client || !selectedTaskId) return;
                      await client.replenishmentTaskCancel?.({
                        taskId: selectedTaskId,
                        reason: "ui_cancel",
                        role: effectiveRole
                      });
                      await refresh();
                    }}
                  >
                    {t("replenishment.cancel")}
                  </button>
                </div>
              ) : null
            }
          >
            {taskDetail ? <ReadableRecordPanel data={taskDetail} /> : null}
          </DetailDialog>
        </section>
      ) : null}

      {tab === "policy" ? (
        <section>
          <h3>{t("replenishment.profiles")}</h3>
          <div className="toolbar">
            <input
              type="number"
              placeholder={t("replenishment.productId")}
              value={profileForm.productId}
              onChange={(e) =>
                setProfileForm((f) => ({ ...f, productId: Number(e.target.value) }))
              }
            />
            <input
              type="number"
              placeholder={t("replenishment.locationId")}
              value={profileForm.locationId}
              onChange={(e) =>
                setProfileForm((f) => ({ ...f, locationId: Number(e.target.value) }))
              }
            />
            <input
              type="number"
              placeholder={t("replenishment.minQty")}
              value={profileForm.minimumQuantity}
              onChange={(e) =>
                setProfileForm((f) => ({
                  ...f,
                  minimumQuantity: Number(e.target.value),
                }))
              }
            />
            <input
              type="number"
              placeholder={t("replenishment.maxQty")}
              value={profileForm.maximumQuantity}
              onChange={(e) =>
                setProfileForm((f) => ({
                  ...f,
                  maximumQuantity: Number(e.target.value),
                }))
              }
            />
            <input
              type="number"
              placeholder={t("replenishment.safetyQty")}
              value={profileForm.safetyStockQuantity}
              onChange={(e) =>
                setProfileForm((f) => ({
                  ...f,
                  safetyStockQuantity: Number(e.target.value),
                }))
              }
            />
            <button type="button" onClick={() => void saveProfile()} disabled={busy}>
              {t("replenishment.saveProfile")}
            </button>
          </div>
          <ReadableRecordPanel data={profiles} />
          <h3>{t("replenishment.policies")}</h3>
          <ReadableRecordPanel data={policies} />
        </section>
      ) : null}

      {tab === "map" ? (
        <section>
          <button type="button" onClick={() => void loadHeatmap()}>
            {t("replenishment.loadHeatmap")}
          </button>
          <ReadableRecordPanel data={heatmap} />
        </section>
      ) : null}

      {tab === "metrics" ? (
        metrics ? (
          <div className="table-frame">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t("replenishment.metric")}</th>
                  <th>{t("replenishment.value")}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(metrics).map(([k, v]) => (
                  <tr key={k}>
                    <th scope="row">{metricLabel(t, k)}</th>
                    <td>{formatReplenishmentMetric(t, k, v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">—</p>
        )
      ) : null}

      {tab === "history" ? (
        <ReadableRecordPanel data={runs} />
      ) : null}

      {tab === "exceptions" ? (
        <p className="muted">{t("replenishment.exceptionsHint")}</p>
      ) : null}
    </div>
  );
}
