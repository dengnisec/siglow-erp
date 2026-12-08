import { useCallback, useEffect, useMemo, useState } from "react";
import { translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { OperationProgressBar, useOperationProgress } from "./OperationProgressBar.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useAuth, useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";

interface CycleCountPageProps {
  client?: WarehouseMapClient;
}

type Tab =
  | "dashboard"
  | "plans"
  | "tasks"
  | "recount"
  | "approval"
  | "metrics"
  | "policy"
  | "map"
  | "history";

export function CycleCountPage({ client: clientProp }: CycleCountPageProps) {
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
  const [dashboard, setDashboard] = useState<Record<string, unknown> | null>(
    null,
  );
  const [plans, setPlans] = useState<Array<Record<string, unknown>>>([]);
  const [tasks, setTasks] = useState<Array<Record<string, unknown>>>([]);
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [policies, setPolicies] = useState<Array<Record<string, unknown>>>([]);
  const [metrics, setMetrics] = useState<Record<string, unknown> | null>(null);
  const [taskDetail, setTaskDetail] = useState<{
    task: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
  } | null>(null);
  const [heatmap, setHeatmap] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { progress, runWithProgress } = useOperationProgress();
  const [role, setRole] = useState<"supervisor" | "operator">(permissionRole);
  const effectiveRole = isSuperuser ? role : permissionRole;
  const [countQty, setCountQty] = useState(0);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);

  const loadWarehouses = useCallback(async () => {
    if (!client) {
      setError(t("cycleCount.apiUnavailable"));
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
      const [dash, planRes, taskRes, polRes, metRes] = await Promise.all([
        client.cycleCountDashboard?.({ warehouseId, role: effectiveRole }),
        client.cycleCountPlansPage?.({ warehouseId, role: effectiveRole }),
        client.cycleCountTasksPage?.({ warehouseId, role: effectiveRole }),
        client.cycleCountPolicies?.({ warehouseId, role: effectiveRole }),
        client.cycleCountMetrics?.({ warehouseId, role: effectiveRole }),
      ]);
      if (dash?.ok) setDashboard(dash.data as Record<string, unknown>);
      if (planRes?.ok)
        setPlans(
          ((planRes.data as { items?: Array<Record<string, unknown>> })
            ?.items ?? []) as Array<Record<string, unknown>>,
        );
      if (taskRes?.ok)
        setTasks(
          ((taskRes.data as { items?: Array<Record<string, unknown>> })
            ?.items ?? []) as Array<Record<string, unknown>>,
        );
      if (polRes?.ok)
        setPolicies((polRes.data as Array<Record<string, unknown>>) ?? []);
      if (metRes?.ok) setMetrics(metRes.data as Record<string, unknown>);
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

  const runPreview = async () => {
    if (!client || !warehouseId) return;
    setBusy(true);
    try {
      await runWithProgress(t("cycleCount.preview"), async () => {
        const res = await client.cycleCountPlanPreview?.({
          warehouseId,
          role: effectiveRole,
          riskThreshold: 0,
        });
        if (!res?.ok) {
          setError(res ? userFacingError(res) : t("common.errors.previewFailed"));
          return;
        }
        setPreview(res.data as Record<string, unknown>);
        setTab("plans");
      });
    } finally {
      setBusy(false);
    }
  };

  const publishPlan = async () => {
    if (!client || !warehouseId) return;
    setBusy(true);
    try {
      await runWithProgress(t("cycleCount.publish"), async () => {
        const res = await client.cycleCountPlanPublish?.({
          warehouseId,
          role: effectiveRole,
          riskThreshold: 0,
          isBlind: true,
          clientEventId: `pub-${Date.now()}`,
          createdBy: actor.trim() || operatorId,
        });
        if (!res?.ok) {
          setError(res ? userFacingError(res) : t("common.errors.publishFailed"));
          return;
        }
        await refresh();
        setTab("tasks");
      });
    } finally {
      setBusy(false);
    }
  };

  const openTask = async (taskId: number) => {
    if (!client) return;
    setSelectedTaskId(taskId);
    const res = await client.cycleCountTaskDetail?.({ taskId, role: effectiveRole });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.detailFailed"));
      return;
    }
    setTaskDetail(res.data as typeof taskDetail);
    setTab("tasks");
  };

  const startTask = async () => {
    if (!client || !selectedTaskId) return;
    const res = await client.cycleCountTaskStart?.({
      taskId: selectedTaskId,
      role: effectiveRole,
      operatorId: operatorId || actor.trim() || "operator",
      clientEventId: `start-${selectedTaskId}-${Date.now()}`,
    });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.startFailed"));
      return;
    }
    setTaskDetail(res.data as typeof taskDetail);
    await refresh();
  };

  const submitCount = async () => {
    if (!client || !selectedTaskId || !selectedItemId) return;
    const res = await client.cycleCountCountSubmit?.({
      taskId: selectedTaskId,
      taskItemId: selectedItemId,
      countedQuantity: countQty,
      role: effectiveRole,
      operatorId: operatorId || actor.trim() || "operator",
      clientEventId: `cnt-${selectedItemId}-${Date.now()}`,
    });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.submitFailed"));
      return;
    }
    await openTask(selectedTaskId);
  };

  const completeTask = async () => {
    if (!client || !selectedTaskId) return;
    const res = await client.cycleCountTaskComplete?.({
      taskId: selectedTaskId,
      role: effectiveRole,
      operatorId: operatorId || actor.trim() || "operator",
      clientEventId: `done-${selectedTaskId}`,
    });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.completeFailed"));
      return;
    }
    await refresh();
  };

  const approveItem = async () => {
    if (!client || !selectedTaskId || !selectedItemId) return;
    const res = await client.cycleCountApprove?.({
      taskId: selectedTaskId,
      taskItemId: selectedItemId,
      role: permissionRole,
      approverId: operatorId || actor.trim() || "supervisor",
      clientEventId: `apr-${selectedItemId}`,
    });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.approveFailed"));
      return;
    }
    await openTask(selectedTaskId);
  };

  const adjustTask = async () => {
    if (!client || !selectedTaskId) return;
    const res = await client.cycleCountAdjust?.({
      taskId: selectedTaskId,
      role: effectiveRole,
      operatorId: operatorId || actor.trim() || "supervisor",
      clientEventId: `adj-${selectedTaskId}`,
    });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.adjustFailed"));
      return;
    }
    await refresh();
  };

  const loadHeatmap = async () => {
    if (!client || !warehouseId) return;
    const res = await client.cycleCountHeatmap?.({ warehouseId, role: effectiveRole });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.heatmapFailed"));
      return;
    }
    setHeatmap(res.data as Record<string, unknown>);
    setTab("map");
  };

  const savePolicy = async () => {
    if (!client || !warehouseId) return;
    const res = await client.cycleCountPolicySave?.({
      warehouseId,
      role: effectiveRole,
      name: t("cycleCount.defaultPolicyName"),
      abcPeriodADays: 30,
      abcPeriodBDays: 90,
      abcPeriodCDays: 180,
      blindDefault: true,
      conflictStrategy: "CONFLICT_ON_CHANGE",
    });
    if (!res?.ok) {
      setError(res ? userFacingError(res) : t("common.errors.policyFailed"));
      return;
    }
    await refresh();
  };

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "dashboard", label: t("cycleCount.tabDashboard") },
    { id: "plans", label: t("cycleCount.tabPlans") },
    { id: "tasks", label: t("cycleCount.tabTasks") },
    { id: "recount", label: t("cycleCount.tabRecount") },
    { id: "approval", label: t("cycleCount.tabApproval") },
    { id: "metrics", label: t("cycleCount.tabMetrics") },
    { id: "policy", label: t("cycleCount.tabPolicy") },
    { id: "map", label: t("cycleCount.tabMap") },
    { id: "history", label: t("cycleCount.tabHistory") },
  ];

  return (
    <div className="page-shell" data-testid="cycle-count-page">
      <header className="page-header">
        <div>
          <h1>{t("cycleCount.title")}</h1>
          <p className="muted">{t("cycleCount.subtitle")}</p>
        </div>
        <div className="row gap">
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
            onChange={(e) =>
              setRole(e.target.value as "supervisor" | "operator")
            }
          >
            <option value="supervisor">{t("cycleCount.roleSupervisor")}</option>
            <option value="operator">{t("cycleCount.roleOperator")}</option>
          </select>
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            {t("cycleCount.refresh")}
          </button>
        </div>
      </header>

      {error ? <div className="error-banner">{error}</div> : null}
      <OperationProgressBar progress={progress} />

      <nav className="tab-row">
        {tabs.map((tb) => (
          <button
            key={tb.id}
            type="button"
            className={tab === tb.id ? "tab active" : "tab"}
            onClick={() => setTab(tb.id)}
          >
            {tb.label}
          </button>
        ))}
      </nav>

      {tab === "dashboard" && dashboard ? (
        <section className="card-grid">
          <Stat label={t("cycleCount.statPlanned")} value={dashboard.planned_count} />
          <Stat label={t("cycleCount.statCompleted")} value={dashboard.completed_count} />
          <Stat label={t("cycleCount.statOverdue")} value={dashboard.overdue_count} />
          <Stat label={t("cycleCount.statRecount")} value={dashboard.pending_recount} />
          <Stat label={t("cycleCount.statApproval")} value={dashboard.pending_approval} />
          <Stat label={t("cycleCount.statVarianceSku")} value={dashboard.variance_sku_count} />
          <Stat label={t("cycleCount.statGain")} value={dashboard.gain_quantity} />
          <Stat label={t("cycleCount.statLoss")} value={dashboard.loss_quantity} />
          <Stat
            label={t("cycleCount.statAccuracy")}
            value={
              dashboard.item_accuracy_rate == null
                ? "—"
                : `${Math.round(Number(dashboard.item_accuracy_rate) * 1000) / 10}%`
            }
          />
          <Stat
            label={t("cycleCount.statRecountRate")}
            value={
              dashboard.recount_rate == null
                ? "—"
                : `${Math.round(Number(dashboard.recount_rate) * 1000) / 10}%`
            }
          />
          <Stat
            label={t("cycleCount.statAdjustRate")}
            value={
              dashboard.adjustment_rate == null
                ? "—"
                : `${Math.round(Number(dashboard.adjustment_rate) * 1000) / 10}%`
            }
          />
          <Stat
            label={t("cycleCount.statHighRisk")}
            value={dashboard.high_risk_uncounted_locations}
          />
          <Stat label={t("cycleCount.statAbcA")} value={dashboard.abc_a_overdue_skus} />
        </section>
      ) : null}

      {tab === "plans" ? (
        <section>
          <div className="row gap">
            <button type="button" onClick={() => void runPreview()}>
              {t("cycleCount.preview")}
            </button>
            <button type="button" onClick={() => void publishPlan()}>
              {t("cycleCount.publish")}
            </button>
          </div>
          {preview ? (
            <div className="panel">
              <h3>{t("cycleCount.previewResult")}</h3>
              <p>
                {t("cycleCount.candidates")}:{" "}
                {String(preview.planned_item_count)} /{" "}
                {t("cycleCount.locations")}:{" "}
                {String(preview.planned_location_count)} /{" "}
                {t("cycleCount.minutes")}:{" "}
                {String(preview.estimated_duration_minutes)}
              </p>
              <ul>
                {(
                  (preview.candidates as Array<Record<string, unknown>>) ?? []
                )
                  .slice(0, 20)
                  .map((c, i) => (
                    <li key={i}>
                      {String(c.product_reference)} @ {String(c.location_code)} —
                      risk {String(c.risk_score)} —{" "}
                      {((c.recommend_reasons as string[]) ?? []).join(", ")}
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
          <div className="table-frame">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t("cycleCount.planNo")}</th>
                <th>{t("cycleCount.status")}</th>
                <th>{t("cycleCount.items")}</th>
                <th>{t("cycleCount.publishedAt")}</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={String(p.id)}>
                  <td>{String(p.plan_no)}</td>
                  <td>{translateCode(t, "common.status", p.status)}</td>
                  <td>{String(p.planned_item_count)}</td>
                  <td>{String(p.published_at ?? "—")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      ) : null}

      {tab === "tasks" || tab === "recount" || tab === "approval" ? (
        <section>
          <div className="split">
            <div>
              <h3>{t("cycleCount.taskList")}</h3>
              <ul>
                {tasks
                  .filter((tk) => {
                    if (tab === "recount")
                      return tk.status === "recount_required";
                    if (tab === "approval")
                      return [
                        "pending_approval",
                        "pending_review",
                        "adjustment_pending",
                      ].includes(String(tk.status));
                    return true;
                  })
                  .map((tk) => (
                    <li key={String(tk.id)}>
                      <button
                        type="button"
                        onClick={() => void openTask(Number(tk.id))}
                      >
                        {String(tk.task_no)} — {translateCode(t, "common.status", tk.status)} —{" "}
                        {tk.is_blind ? t("cycleCount.mode.BLIND") : t("cycleCount.mode.OPEN")}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
            <div>
              {taskDetail ? (
                <>
                  <h3>
                    {String(taskDetail.task.task_no)} ({translateCode(t, "common.status", taskDetail.task.status)})
                  </h3>
                  <div className="row gap">
                    <button type="button" onClick={() => void startTask()}>
                      {t("cycleCount.start")}
                    </button>
                    <button type="button" onClick={() => void completeTask()}>
                      {t("cycleCount.complete")}
                    </button>
                    <button type="button" onClick={() => void approveItem()}>
                      {t("cycleCount.approve")}
                    </button>
                    <button type="button" onClick={() => void adjustTask()}>
                      {t("cycleCount.adjust")}
                    </button>
                  </div>
                  <div className="row gap">
                    <input
                      type="number"
                      min={0}
                      value={countQty}
                      onChange={(e) => setCountQty(Number(e.target.value))}
                    />
                    <button type="button" onClick={() => void submitCount()}>
                      {t("cycleCount.submitCount")}
                    </button>
                  </div>
                  <div className="table-frame">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>{t("cycleCount.colSku")}</th>
                        <th>{t("cycleCount.colLocation")}</th>
                        <th>{t("cycleCount.counted")}</th>
                        {effectiveRole === "supervisor" ? (
                          <th>{t("cycleCount.snapshot")}</th>
                        ) : null}
                        <th>{t("cycleCount.status")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {taskDetail.items.map((it) => (
                        <tr
                          key={String(it.id)}
                          className={
                            selectedItemId === Number(it.id) ? "selected" : ""
                          }
                          onClick={() => setSelectedItemId(Number(it.id))}
                        >
                          <td>{String(it.product_reference)}</td>
                          <td>{String(it.location_code)}</td>
                          <td>
                            {String(
                              it.first_counted_quantity ??
                                it.counted_quantity ??
                                "—",
                            )}
                          </td>
                          {effectiveRole === "supervisor" ? (
                            <td>{String(it.snapshot_quantity ?? "—")}</td>
                          ) : null}
                          <td>{translateCode(t, "common.status", it.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                  {effectiveRole === "operator" && taskDetail.task.is_blind ? (
                    <p className="muted">{t("cycleCount.blindHint")}</p>
                  ) : null}
                </>
              ) : (
                <p className="muted">{t("cycleCount.selectTask")}</p>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {tab === "metrics" && metrics ? (
        <section className="panel">
          <table className="data-table">
            <tbody>
              {(
                [
                  "item_accuracy_rate",
                  "quantity_accuracy_rate",
                  "location_accuracy_rate",
                  "first_count_accuracy",
                  "recount_rate",
                  "adjustment_rate",
                  "conflict_rate",
                  "completed_item_count",
                  "variance_item_count",
                  "recount_item_count",
                  "adjusted_item_count",
                  "conflict_item_count",
                  "gain_quantity",
                  "loss_quantity",
                ] as const
              ).map((key) => {
                const raw = metrics[key];
                const isRate =
                  key.endsWith("_rate") || key.endsWith("_accuracy");
                let display = "—";
                if (raw != null && raw !== "") {
                  const n = Number(raw);
                  if (Number.isFinite(n)) {
                    display = isRate
                      ? `${Math.round(n * 1000) / 10}%`
                      : String(Math.trunc(n) === n ? n : Math.round(n * 1e6) / 1e6);
                  } else {
                    display = String(raw);
                  }
                }
                return (
                  <tr key={key}>
                    <th scope="row">{t(`cycleCount.metrics.${key}`)}</th>
                    <td>{display}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      {tab === "policy" ? (
        <section>
          <button type="button" onClick={() => void savePolicy()}>
            {t("cycleCount.savePolicy")}
          </button>
          <ul>
            {policies.map((p) => (
              <li key={String(p.id)}>
                {String(p.policy_no)} v{String(p.version)} — A=
                {String(p.abc_period_a_days)}d B={String(p.abc_period_b_days)}d
                C={String(p.abc_period_c_days)}d —{" "}
                {String(p.conflict_strategy)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === "map" ? (
        <section>
          <button type="button" onClick={() => void loadHeatmap()}>
            {t("cycleCount.loadHeatmap")}
          </button>
          {heatmap ? (
            <ReadableRecordPanel data={heatmap} />
          ) : null}
        </section>
      ) : null}

      {tab === "history" ? (
        <section>
          <p className="muted">{t("cycleCount.historyHint")}</p>
          <ul>
            {plans.map((p) => (
              <li key={String(p.id)}>
                {String(p.plan_no)} — {translateCode(t, "common.status", p.status)} —{" "}
                {String(p.created_at)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{String(value ?? "—")}</div>
    </div>
  );
}
