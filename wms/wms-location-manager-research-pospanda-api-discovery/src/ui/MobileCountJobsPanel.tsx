import { useCallback, useEffect, useState } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { DetailDialog } from "./DetailDialog.js";
import { ReadableRecordPanel } from "./ReadableRecordPanel.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import {
  getWarehouseMapClient,
  userFacingError,
} from "./wmsApiClient.js";
import type {
  MobileApiSettings,
  MobileCountUploadRow,
  MobileUploadItemRow,
} from "../services/mobile/mobileTypes.js";
import type { IpcResult } from "../shared/ipc.js";

type Detail = {
  upload: MobileCountUploadRow;
  items: MobileUploadItemRow[];
};

type ProductHit = {
  productId: number;
  sku: string;
  name: string;
  primaryBarcode: string | null;
};

type JobDetail = {
  job: Record<string, unknown>;
  assignments?: Array<Record<string, unknown>>;
  summary: {
    uploaded: number;
    pending: number;
    conflicts: number;
    totalQuantity: number;
  };
};

type AssignmentQrView = {
  assignmentId: number;
  zoneName: string;
  dataUrl: string;
  json: string;
  expiresAt: string | null;
};

type ConflictRow = {
  id: number;
  conflict_type: string;
  status: string;
  upload_ids_json: string;
  resolution_type: string | null;
};

type JobsPanelApi = {
  listWarehouses: () => Promise<IpcResult<Array<{ id: number }>>>;
  mobileGetSettings: () => Promise<IpcResult<MobileApiSettings>>;
  mobileListUploads: (f?: unknown) => Promise<IpcResult<MobileCountUploadRow[]>>;
  mobileGetUpload: (id: number) => Promise<IpcResult<Detail>>;
  mobileResolveUploadItem: (input: unknown) => Promise<IpcResult<MobileCountUploadRow>>;
  mobileProductSearch: (query: string) => Promise<IpcResult<ProductHit[]>>;
  mobileListJobs: (filter?: unknown) => Promise<IpcResult<JobDetail[]>>;
  mobileCreateJob: (input: unknown) => Promise<IpcResult<JobDetail>>;
  mobilePublishJob: (jobId: number) => Promise<IpcResult<JobDetail>>;
  mobileGetJob: (jobId: number) => Promise<IpcResult<JobDetail>>;
  mobileJobCanEnterReview: (
    jobId: number,
  ) => Promise<IpcResult<{ ok: boolean; reasons: string[] }>>;
  mobileIssueClaimToken: (input: unknown) => Promise<IpcResult<unknown>>;
  mobileAssignmentQr: (input: {
    assignmentId: number;
  }) => Promise<
    IpcResult<{
      payload: Record<string, unknown>;
      json: string;
      dataUrl: string;
      logSafeJson: string;
    }>
  >;
  mobileListConflicts: (jobId: number) => Promise<IpcResult<ConflictRow[]>>;
  mobileResolveConflict: (input: unknown) => Promise<IpcResult<ConflictRow>>;
};

export function MobileCountJobsPanel() {
  const { t, language } = useTranslation();
  const { operatorName, actor, operatorId } = useOperatorIdentity();
  const api = getWarehouseMapClient() as unknown as JobsPanelApi;

  const [uploads, setUploads] = useState<MobileCountUploadRow[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [message, setMessage] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [warehouses, setWarehouses] = useState<Array<{ id: number }>>([]);
  const [defaultWarehouseId, setDefaultWarehouseId] = useState<number | null>(null);
  const [resolveProductId, setResolveProductId] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [productHits, setProductHits] = useState<ProductHit[]>([]);
  const [jobs, setJobs] = useState<JobDetail[]>([]);
  const [jobName, setJobName] = useState("");
  const [zoneA, setZoneA] = useState("A");
  const [zoneB, setZoneB] = useState("B");
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [reviewHints, setReviewHints] = useState<string[]>([]);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [assignmentQrs, setAssignmentQrs] = useState<
    Record<number, AssignmentQrView>
  >({});
  const [qrBusyId, setQrBusyId] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    const [sRes, uRes, wRes, jRes] = await Promise.all([
      api.mobileGetSettings(),
      api.mobileListUploads({
        status: statusFilter || undefined,
        search: search || undefined,
      }),
      api.listWarehouses(),
      api.mobileListJobs(),
    ]);
    if (sRes.ok) setDefaultWarehouseId(sRes.data.defaultWarehouseId ?? null);
    if (uRes.ok) setUploads(uRes.data);
    if (wRes.ok) setWarehouses(wRes.data.map((w) => ({ id: w.id })));
    if (jRes.ok) setJobs(jRes.data);
  }, [api, search, statusFilter]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function searchProducts() {
    const res = await api.mobileProductSearch(productQuery);
    if (res.ok) setProductHits(res.data);
    else setMessage(userFacingError(res));
  }

  async function openDetail(id: number) {
    const res = await api.mobileGetUpload(id);
    if (res.ok) setDetail(res.data);
    else setMessage(userFacingError(res));
  }

  async function resolveItem(
    item: MobileUploadItemRow,
    action: "link_existing" | "add_alias_barcode" | "ignore",
  ) {
    if (!detail) return;
    const productId = action === "ignore" ? null : Number(resolveProductId);
    if (action !== "ignore" && (!productId || productId < 1)) {
      setMessage(t("mobileCount.needProductId"));
      return;
    }
    const res = await api.mobileResolveUploadItem({
      uploadId: detail.upload.id,
      itemId: item.id,
      action,
      productId,
      addAsAlias: action === "add_alias_barcode",
      operatorName: operatorName || actor.trim() || operatorId || "operator",
      note: action,
    });
    if (!res.ok) {
      setMessage(userFacingError(res));
      return;
    }
    await openDetail(detail.upload.id);
    await refresh();
    setMessage(t("mobileCount.barcodeResolved"));
  }

  async function createJob() {
    const warehouseId = defaultWarehouseId ?? warehouses[0]?.id ?? null;
    if (!warehouseId) {
      setMessage(t("mobileCount.needWarehouse"));
      return;
    }
    const res = await api.mobileCreateJob({
      jobName: jobName || t("mobileCount.defaultJobName"),
      warehouseId,
      assignments: [{ zoneName: zoneA || "A" }, { zoneName: zoneB || "B" }],
    });
    if (!res.ok) {
      setMessage(userFacingError(res));
      return;
    }
    setJobName("");
    await refresh();
    setMessage(t("mobileCount.jobCreated"));
  }

  async function publishJob(jobId: number) {
    const res = await api.mobilePublishJob(jobId);
    if (!res.ok) {
      setMessage(userFacingError(res));
      return;
    }
    await refresh();
    setMessage(t("mobileCount.jobPublished"));
  }

  async function selectJob(jobId: number) {
    setSelectedJobId(jobId);
    setAssignmentQrs({});
    const [detailRes, reviewRes, conflictRes] = await Promise.all([
      api.mobileGetJob(jobId),
      api.mobileJobCanEnterReview(jobId),
      api.mobileListConflicts(jobId),
    ]);
    if (detailRes.ok) {
      const jobDetail = detailRes.data;
      setJobs((prev) => prev.map((j) => (Number(j.job.id) === jobId ? jobDetail : j)));
    }
    if (reviewRes.ok) {
      setReviewHints(reviewRes.data.ok ? [] : reviewRes.data.reasons);
    }
    if (conflictRes.ok) setConflicts(conflictRes.data);
    else setConflicts([]);
  }

  function formatReviewReason(reason: string): string {
    if (reason.startsWith("ASSIGNMENT_PENDING:")) {
      const uuid = reason.slice("ASSIGNMENT_PENDING:".length);
      const short = uuid.length > 12 ? `${uuid.slice(0, 8)}…` : uuid;
      return t("mobileCount.reasonAssignmentPending", { id: short });
    }
    if (reason === "OPEN_CONFLICTS") return t("mobileCount.reasonOpenConflicts");
    if (reason === "JOB_NOT_FOUND") return t("mobileCount.reasonJobNotFound");
    return reason;
  }

  async function showAssignmentQr(assignment: Record<string, unknown>) {
    const assignmentId = Number(assignment.id);
    if (!Number.isInteger(assignmentId) || assignmentId < 1) return;
    setQrBusyId(assignmentId);
    setMessage("");
    try {
      const issueRes = await api.mobileIssueClaimToken({
        assignmentId,
        ttlHours: 48,
        oneTime: true,
        operator: operatorName || actor.trim() || operatorId || "operator",
      });
      if (!issueRes.ok) {
        setMessage(userFacingError(issueRes));
        return;
      }
      const qrRes = await api.mobileAssignmentQr({ assignmentId });
      if (!qrRes.ok) {
        setMessage(userFacingError(qrRes));
        return;
      }
      const expiresAt =
        typeof qrRes.data.payload.expiresAt === "string"
          ? qrRes.data.payload.expiresAt
          : null;
      setAssignmentQrs((prev) => ({
        ...prev,
        [assignmentId]: {
          assignmentId,
          zoneName: String(assignment.zone_name ?? assignment.zoneName ?? "—"),
          dataUrl: qrRes.data.dataUrl,
          json: qrRes.data.json,
          expiresAt,
        },
      }));
      setMessage(t("mobileCount.assignmentQrReady"));
      if (selectedJobId != null) {
        const detailRes = await api.mobileGetJob(selectedJobId);
        if (detailRes.ok) {
          setJobs((prev) =>
            prev.map((j) =>
              Number(j.job.id) === selectedJobId ? detailRes.data : j,
            ),
          );
        }
      }
    } finally {
      setQrBusyId(null);
    }
  }

  async function resolveConflict(
    conflict: ConflictRow,
    resolutionType: "accept_a" | "accept_b" | "sum" | "exclude" | "keep_pending",
  ) {
    if (resolutionType === "sum") {
      if (!window.confirm(t("mobileCount.resolveSumWarn"))) return;
    }
    let excludedUploadIds: number[] | undefined;
    if (resolutionType === "exclude") {
      try {
        const ids = JSON.parse(conflict.upload_ids_json) as number[];
        const last = ids[ids.length - 1];
        if (last == null) return;
        excludedUploadIds = [Number(last)];
      } catch {
        return;
      }
    }
    const res = await api.mobileResolveConflict({
      conflictId: conflict.id,
      resolutionType,
      excludedUploadIds,
      confirmSumWarning: resolutionType === "sum",
      operator: "operator",
      note: resolutionType,
    });
    if (!res.ok) {
      setMessage(userFacingError(res));
      return;
    }
    setMessage(t("mobileCount.conflictResolved"));
    if (selectedJobId != null) await selectJob(selectedJobId);
    await refresh();
  }

  const selectedJob =
    selectedJobId == null ? null : (jobs.find((j) => Number(j.job.id) === selectedJobId) ?? null);

  return (
    <div className="stocktake-mobile-panels">
      {message ? <p className="import-page__notice">{message}</p> : null}

      <section className="stocktake-page__items">
        <h3>{t("mobileCount.jobs")}</h3>
        <div className="stocktake-page__row">
          <input
            placeholder={t("mobileCount.jobName")}
            value={jobName}
            onChange={(e) => setJobName(e.target.value)}
          />
          <input
            placeholder={t("mobileCount.zoneA")}
            value={zoneA}
            onChange={(e) => setZoneA(e.target.value)}
            style={{ width: 80 }}
          />
          <input
            placeholder={t("mobileCount.zoneB")}
            value={zoneB}
            onChange={(e) => setZoneB(e.target.value)}
            style={{ width: 80 }}
          />
          <button type="button" onClick={() => void createJob()}>
            {t("mobileCount.createJob")}
          </button>
        </div>
        <ul className="erp-sync-events">
          {jobs.map((j) => {
            const id = Number(j.job.id);
            return (
              <li key={id}>
                <button type="button" onClick={() => void selectJob(id)}>
                  {String(j.job.job_name)} ({translateCode(t, "mobileCount.statusValues", j.job.status)})
                </button>{" "}
                <span className="muted">
                  {t("mobileCount.jobSummary", {
                    uploaded: j.summary.uploaded,
                    pending: j.summary.pending,
                    conflicts: j.summary.conflicts,
                    qty: j.summary.totalQuantity,
                  })}
                </span>
                {String(j.job.status) === "DRAFT" ? (
                  <>
                    {" "}
                    <button type="button" onClick={() => void publishJob(id)}>
                      {t("mobileCount.publishJob")}
                    </button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
        {selectedJob ? (
          <div>
            <p className="muted">
              {t("mobileCount.selectedJob")}: {String(selectedJob.job.job_uuid)}
            </p>
            {reviewHints.length > 0 ? (
              <p className="muted">
                {t("mobileCount.reviewBlocked")}:{" "}
                {reviewHints.map(formatReviewReason).join("；")}
              </p>
            ) : (
              <p className="muted">{t("mobileCount.reviewReady")}</p>
            )}

            <h4>{t("mobileCount.assignmentQrSection")}</h4>
            <p className="muted">{t("mobileCount.assignmentQrHint")}</p>
            {String(selectedJob.job.status) === "DRAFT" ? (
              <p className="muted">{t("mobileCount.assignmentQrNeedPublish")}</p>
            ) : (selectedJob.assignments ?? []).length === 0 ? (
              <p className="muted">{t("mobileCount.assignmentQrEmpty")}</p>
            ) : (
              <ul className="mobile-count-assignment-qr-list">
                {(selectedJob.assignments ?? []).map((a) => {
                  const id = Number(a.id);
                  const qr = assignmentQrs[id];
                  const zone = String(a.zone_name ?? "—");
                  const status = String(a.status ?? "");
                  return (
                    <li key={id} className="mobile-count-assignment-qr-item">
                      <div className="stocktake-page__row">
                        <strong>
                          {t("mobileCount.assignmentZone", { zone })}
                        </strong>
                        <span className="muted">
                          {translateCode(t, "mobileCount.statusValues", status)}
                        </span>
                        <button
                          type="button"
                          disabled={qrBusyId === id}
                          onClick={() => void showAssignmentQr(a)}
                        >
                          {qr
                            ? t("mobileCount.assignmentQrRefresh")
                            : t("mobileCount.assignmentQrShow")}
                        </button>
                      </div>
                      {qr ? (
                        <div className="mobile-count-assignment-qr-card">
                          <img
                            src={qr.dataUrl}
                            alt={t("mobileCount.assignmentQrAlt", { zone })}
                            width={220}
                            height={220}
                          />
                          <div className="muted">
                            {qr.expiresAt
                              ? t("mobileCount.assignmentQrExpires", {
                                  expires: formatDateTime(qr.expiresAt, language),
                                })
                              : null}
                          </div>
                          <div className="stocktake-page__row">
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard.writeText(qr.json);
                                setMessage(t("mobileCount.assignmentQrCopied"));
                              }}
                            >
                              {t("mobileCount.qrCopyJson")}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const w = window.open("", "_blank");
                                if (!w) return;
                                w.document.write(
                                  `<html><head><title>${zone}</title></head><body style="text-align:center;font-family:sans-serif">
                                   <h2>${zone}</h2>
                                   <img src="${qr.dataUrl}" style="width:280px;height:280px" />
                                   <p style="font-size:12px;word-break:break-all">${String(selectedJob.job.job_uuid)}</p>
                                   </body></html>`,
                                );
                                w.document.close();
                                w.focus();
                                w.print();
                              }}
                            >
                              {t("mobileCount.qrPrint")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            <h4>{t("mobileCount.conflictCenter")}</h4>
            {conflicts.length === 0 ? (
              <p className="muted">{t("mobileCount.conflictNone")}</p>
            ) : (
              <ul className="erp-sync-events">
                {conflicts.map((c) => (
                  <li key={c.id}>
                    #{c.id} {t("mobileCount.conflictType")}: {c.conflict_type} ·{" "}
                    {t("mobileCount.conflictStatus")}:{" "}
                    {translateCode(t, "mobileCount.statusValues", c.status)}
                    <div className="muted">
                      {t("mobileCount.conflictUploads")}: {c.upload_ids_json}
                    </div>
                    {c.status === "OPEN" ? (
                      <div className="stocktake-page__row">
                        <button type="button" onClick={() => void resolveConflict(c, "accept_a")}>
                          {t("mobileCount.resolveAcceptA")}
                        </button>
                        <button type="button" onClick={() => void resolveConflict(c, "accept_b")}>
                          {t("mobileCount.resolveAcceptB")}
                        </button>
                        <button
                          type="button"
                          title={t("mobileCount.resolveSumWarn")}
                          onClick={() => void resolveConflict(c, "sum")}
                        >
                          {t("mobileCount.resolveSum")}
                        </button>
                        <button type="button" onClick={() => void resolveConflict(c, "exclude")}>
                          {t("mobileCount.resolveExclude")}
                        </button>
                        <button
                          type="button"
                          onClick={() => void resolveConflict(c, "keep_pending")}
                        >
                          {t("mobileCount.resolveKeepPending")}
                        </button>
                      </div>
                    ) : (
                      <div className="muted">{c.resolution_type ?? "—"}</div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>

      <section className="stocktake-page__items">
        <h3>{t("mobileCount.uploads")}</h3>
        <div className="stocktake-page__row">
          <input
            placeholder={t("mobileCount.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">{t("mobileCount.allStatuses")}</option>
            <option value="IMPORTED">
              {translateCode(t, "mobileCount.statusValues", "IMPORTED")}
            </option>
            <option value="PARTIALLY_MATCHED">
              {translateCode(t, "mobileCount.statusValues", "PARTIALLY_MATCHED")}
            </option>
            <option value="NEEDS_REVIEW">
              {translateCode(t, "mobileCount.statusValues", "NEEDS_REVIEW")}
            </option>
            <option value="FAILED">
              {translateCode(t, "mobileCount.statusValues", "FAILED")}
            </option>
            <option value="COMPLETED">
              {translateCode(t, "mobileCount.statusValues", "COMPLETED")}
            </option>
          </select>
          <button type="button" onClick={() => void refresh()}>
            {t("mobileCount.search")}
          </button>
        </div>
        <table className="import-page__table">
          <thead>
            <tr>
              <th>{t("mobileCount.colTime")}</th>
              <th>{t("mobileCount.colName")}</th>
              <th>{t("mobileCount.colDevice")}</th>
              <th>{t("mobileCount.colOperator")}</th>
              <th>{t("mobileCount.colBarcodes")}</th>
              <th>{t("mobileCount.colQty")}</th>
              <th>{t("mobileCount.colMatched")}</th>
              <th>{t("mobileCount.colUnmatched")}</th>
              <th>{t("mobileCount.colAmbiguous")}</th>
              <th>{t("mobileCount.colStatus")}</th>
              <th>{t("mobileCount.colOrder")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {uploads.map((u) => (
              <tr key={u.id}>
                <td>{formatDateTime(u.created_at, language) || u.created_at}</td>
                <td>{u.mobile_session_name ?? u.mobile_session_code}</td>
                <td>{u.device_id}</td>
                <td>{u.operator_name ?? "—"}</td>
                <td>{u.received_item_count}</td>
                <td>{u.total_quantity}</td>
                <td>{u.matched_item_count}</td>
                <td>{u.unmatched_item_count}</td>
                <td>{u.ambiguous_item_count}</td>
                <td>{translateCode(t, "mobileCount.statusValues", u.status)}</td>
                <td>{u.order_no ?? "—"}</td>
                <td>
                  <button type="button" onClick={() => void openDetail(u.id)}>
                    {t("mobileCount.detail")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <DetailDialog
        open={Boolean(detail)}
        title={t("mobileCount.uploadDetail")}
        onClose={() => setDetail(null)}
      >
        {detail ? (
          <>
            <p>
              {t("mobileCount.uploadId")}：{detail.upload.upload_uuid} ·{" "}
              {t("mobileCount.idempotencyKey")}：{detail.upload.idempotency_key} ·{" "}
              {t("mobileCount.revision")}：{detail.upload.mobile_revision}
            </p>
            <p>
              {t("mobileCount.device")}：{detail.upload.device_id} · {t("mobileCount.appVersion")}：
              {detail.upload.app_version ?? "—"} · {t("mobileCount.stocktakeOrder")}：
              {detail.upload.order_no ?? "—"} (#{detail.upload.stocktake_order_id})
            </p>
            <p>
              {t("mobileCount.payloadHash")}：<code>{detail.upload.payload_hash}</code>
            </p>
            <details>
              <summary>{t("mobileCount.techMeta")}</summary>
              {(() => {
                try {
                  const parsed = JSON.parse(String(detail.upload.raw_metadata_json ?? "{}"));
                  return <ReadableRecordPanel data={parsed} />;
                } catch {
                  return (
                    <pre style={{ whiteSpace: "pre-wrap" }}>{detail.upload.raw_metadata_json}</pre>
                  );
                }
              })()}
            </details>
            <div>
              <label>
                {t("mobileCount.productSearch")}{" "}
                <input
                  value={productQuery}
                  onChange={(e) => setProductQuery(e.target.value)}
                  placeholder={t("mobileCount.productSearchPlaceholder")}
                />
              </label>{" "}
              <button type="button" onClick={() => void searchProducts()}>
                {t("mobileCount.search")}
              </button>
              {productHits.length > 0 ? (
                <ul>
                  {productHits.map((p) => (
                    <li key={p.productId}>
                      <button
                        type="button"
                        onClick={() => {
                          setResolveProductId(String(p.productId));
                          setMessage(
                            t("mobileCount.productSelected", {
                              sku: p.sku,
                              id: p.productId,
                            }),
                          );
                        }}
                      >
                        #{p.productId} {p.sku} — {p.name}
                        {p.primaryBarcode ? ` [${p.primaryBarcode}]` : ""}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <label>
              {t("mobileCount.resolveProductId")}{" "}
              <input
                value={resolveProductId}
                onChange={(e) => setResolveProductId(e.target.value)}
              />
            </label>
            <table className="import-page__table">
              <thead>
                <tr>
                  <th>{t("mobileCount.colBarcode")}</th>
                  <th>{t("mobileCount.colQty")}</th>
                  <th>{t("mobileCount.colMatchStatus")}</th>
                  <th>{t("mobileCount.colProduct")}</th>
                  <th>{t("mobileCount.colActions")}</th>
                </tr>
              </thead>
              <tbody>
                {detail.items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <code>{item.barcode}</code>
                    </td>
                    <td>{item.quantity}</td>
                    <td>{translateCode(t, "mobileCount.matchStatusValues", item.match_status)}</td>
                    <td>
                      {item.product_reference
                        ? `${item.product_reference} ${item.product_name ?? ""}`
                        : "—"}
                    </td>
                    <td>
                      {item.match_status === "unmatched" || item.match_status === "ambiguous" ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void resolveItem(item, "link_existing")}
                          >
                            {t("mobileCount.linkProduct")}
                          </button>{" "}
                          <button
                            type="button"
                            onClick={() => void resolveItem(item, "add_alias_barcode")}
                          >
                            {t("mobileCount.addAlias")}
                          </button>{" "}
                          <button type="button" onClick={() => void resolveItem(item, "ignore")}>
                            {t("mobileCount.ignore")}
                          </button>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted">
              {t("mobileCount.openOrderHint", {
                orderNo: detail.upload.order_no ?? "—",
              })}
            </p>
          </>
        ) : null}
      </DetailDialog>
    </div>
  );
}
