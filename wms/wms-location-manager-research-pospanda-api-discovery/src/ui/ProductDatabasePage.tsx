import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "../db/types.js";
import { useTranslation } from "../i18n/useTranslation.js";
import { LabelPrintDialog, type LabelPrintSource } from "./LabelPrintDialog";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";

const PAGE_SIZE = 50;

interface ProductDatabasePageProps {
  client?: WarehouseMapClient;
  onBatchPrintLabels?: (productIds: number[]) => void;
  onViewInventoryHistory?: (productId: number) => void;
}

type FormMode = "idle" | "create" | "edit";

function emptyForm() {
  return { reference: "", barcode: "", name: "" };
}

/** Delete refusal codes from ProductRepository.deleteById — archive is the resolution path. */
const DELETE_BLOCKED_CODES = new Set([
  "PRODUCT_HAS_STOCK",
  "PRODUCT_HAS_HISTORY",
  "PRODUCT_HAS_BUSINESS_HISTORY",
]);

export function ProductDatabasePage({
  client,
  onBatchPrintLabels,
  onViewInventoryHistory,
}: ProductDatabasePageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);

  const [products, setProducts] = useState<Product[]>([]);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<number>>(() => new Set());
  const [mode, setMode] = useState<FormMode>("idle");
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [printSource, setPrintSource] = useState<LabelPrintSource | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listProducts();
      if (!alive.current) return;
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        setProducts([]);
        return;
      }
      setProducts(res.data);
    } catch {
      if (!alive.current) return;
      setError(t("products.loadFailed"));
      setProducts([]);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [api, t]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const translateErr = useCallback(
    (message: string) => {
      const key = `products.errors.${message}`;
      const translated = t(key);
      return translated.startsWith("products.errors.") ? message : translated;
    },
    [t],
  );

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) => {
      const barcode = (p.barcode ?? "").toLowerCase();
      return (
        p.reference.toLowerCase().includes(q) ||
        barcode.includes(q) ||
        p.name.toLowerCase().includes(q)
      );
    });
  }, [products, filter]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = filtered.slice(
    safePage * PAGE_SIZE,
    safePage * PAGE_SIZE + PAGE_SIZE,
  );
  const pageAllChecked =
    pageRows.length > 0 && pageRows.every((p) => checkedIds.has(p.id));
  const pageSomeChecked =
    pageRows.some((p) => checkedIds.has(p.id)) && !pageAllChecked;

  useEffect(() => {
    setPage(0);
  }, [filter]);

  const toggleChecked = (id: number) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePageChecked = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (pageAllChecked) {
        for (const p of pageRows) next.delete(p.id);
      } else {
        for (const p of pageRows) next.add(p.id);
      }
      return next;
    });
  };

  const selectFiltered = () => {
    setCheckedIds(new Set(filtered.map((p) => p.id)));
  };

  const clearChecked = () => {
    setCheckedIds(new Set());
  };

  const openPrintSelected = () => {
    if (checkedIds.size === 0) return;
    const ids = [...checkedIds];
    if (onBatchPrintLabels) {
      onBatchPrintLabels(ids);
      return;
    }
    setPrintSource({ mode: "product_ids", productIds: ids });
    setPrintOpen(true);
  };

  const selectProduct = (product: Product) => {
    setSelectedId(product.id);
    setMode("edit");
    setForm({
      reference: product.reference,
      barcode: product.barcode ?? "",
      name: product.name,
    });
    setError(null);
  };

  const startCreate = () => {
    setSelectedId(null);
    setMode("create");
    setForm(emptyForm());
    setError(null);
    setNotice(null);
  };

  const cancelForm = () => {
    setMode("idle");
    setSelectedId(null);
    setForm(emptyForm());
    setNotice(null);
  };

  const save = async () => {
    if (mode === "idle") return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "create") {
        const res = await api.createProduct({
          reference: form.reference,
          name: form.name,
          barcode: form.barcode.trim() === "" ? null : form.barcode,
        });
        if (!res.ok) {
          setError(userFacingError(res) || res.error.message);
          return;
        }
        await loadProducts();
        selectProduct(res.data);
        setNotice(t("products.created", { reference: res.data.reference }));
        return;
      }

      if (selectedId == null) return;
      const res = await api.updateProduct(selectedId, {
        reference: form.reference,
        name: form.name,
        barcode: form.barcode.trim() === "" ? null : form.barcode,
      });
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      await loadProducts();
      selectProduct(res.data);
      setNotice(t("products.updated", { reference: res.data.reference }));
    } catch {
      setError(t("products.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (mode !== "edit" || selectedId == null) return;
    const reference = form.reference || String(selectedId);
    const ok = window.confirm(
      t("products.deleteConfirm", { reference }),
    );
    if (!ok) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.deleteProduct(selectedId);
      if (!res.ok) {
        if (res.error.code === "VALIDATION_ERROR" && DELETE_BLOCKED_CODES.has(res.error.message)) {
          setError(translateErr(res.error.message));
          if (window.confirm(t("products.archiveInsteadConfirm", { reference }))) {
            await archive(selectedId, reference);
          }
          return;
        }
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      cancelForm();
      setCheckedIds((prev) => {
        const next = new Set(prev);
        next.delete(selectedId);
        return next;
      });
      await loadProducts();
      setNotice(
        t("products.deleted", {
          reference: res.data.reference,
          count: res.data.productLocationsRemoved,
        }),
      );
    } catch {
      setError(t("products.deleteFailed"));
    } finally {
      setBusy(false);
    }
  };

  const archive = async (id: number, reference: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.archiveProduct!(id);
      if (!res.ok) {
        setError(userFacingError(res) || translateErr(res.error.message));
        return;
      }
      cancelForm();
      await loadProducts();
      setNotice(t("products.archived", { reference: res.data.reference ?? reference }));
    } catch {
      setError(t("products.archiveFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="products-page">
      <div className="products-page__toolbar">
        <h2>{t("products.title")}</h2>
        <div className="products-page__actions">
          <label className="products-page__search">
            {t("common.search")}
            <input
              type="search"
              value={filter}
              placeholder={t("products.searchPlaceholder")}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          <button type="button" onClick={() => void loadProducts()} disabled={busy}>
            {t("common.refresh")}
          </button>
          <button type="button" onClick={startCreate} disabled={busy}>
            {t("products.new")}
          </button>
          <button
            type="button"
            onClick={openPrintSelected}
            disabled={busy || checkedIds.size === 0}
          >
            {t("products.printSelected", { count: checkedIds.size })}
          </button>
        </div>
      </div>

      {error ? (
        <div className="products-page__error" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="products-page__notice" role="status">
          {notice}
        </div>
      ) : null}

      <div className="products-page__body">
        <section className="products-page__list" aria-label={t("products.listAria")}>
          <div className="products-page__list-meta">
            <p className="muted">
              {t("products.count", { count: filtered.length })}
              {checkedIds.size > 0
                ? ` · ${t("products.selectedCount", { count: checkedIds.size })}`
                : ""}
            </p>
            <div className="products-page__select-actions">
              <button
                type="button"
                onClick={selectFiltered}
                disabled={busy || filtered.length === 0}
              >
                {t("products.selectFiltered")}
              </button>
              <button
                type="button"
                onClick={clearChecked}
                disabled={busy || checkedIds.size === 0}
              >
                {t("products.clearSelection")}
              </button>
            </div>
          </div>
          {loading ? (
            <p className="muted">{t("common.loading")}</p>
          ) : pageRows.length === 0 ? (
            <p className="muted">{t("products.empty")}</p>
          ) : (
            <div className="products-page__table-wrap">
              <table className="products-page__table">
                <thead>
                  <tr>
                    <th className="products-page__check-col">
                      <input
                        type="checkbox"
                        checked={pageAllChecked}
                        ref={(el) => {
                          if (el) el.indeterminate = pageSomeChecked;
                        }}
                        onChange={togglePageChecked}
                        aria-label={t("products.selectPage")}
                      />
                    </th>
                    <th>{t("products.reference")}</th>
                    <th>{t("products.barcode")}</th>
                    <th>{t("products.name")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((p) => (
                    <tr
                      key={p.id}
                      className={
                        selectedId === p.id ? "is-selected" : undefined
                      }
                    >
                      <td className="products-page__check-col">
                        <input
                          type="checkbox"
                          checked={checkedIds.has(p.id)}
                          onChange={() => toggleChecked(p.id)}
                          aria-label={t("products.selectRow", {
                            reference: p.reference,
                          })}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="products-page__row-btn"
                          onClick={() => selectProduct(p)}
                        >
                          {p.reference}
                        </button>
                      </td>
                      <td>{p.barcode ?? "—"}</td>
                      <td>{p.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {filtered.length > PAGE_SIZE ? (
            <div className="products-page__pager">
              <button
                type="button"
                disabled={safePage <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                {t("common.previous")}
              </button>
              <span>
                {safePage + 1} / {pageCount}
              </span>
              <button
                type="button"
                disabled={safePage >= pageCount - 1}
                onClick={() =>
                  setPage((p) => Math.min(pageCount - 1, p + 1))
                }
              >
                {t("common.next")}
              </button>
            </div>
          ) : null}
        </section>

        <section
          className="products-page__editor"
          aria-label={t("products.editorAria")}
        >
          {mode === "idle" ? (
            <p className="muted">{t("products.pickHint")}</p>
          ) : (
            <>
              <h3>
                {mode === "create"
                  ? t("products.createTitle")
                  : t("products.editTitle")}
                {mode === "edit" &&
                products.find((p) => p.id === selectedId)?.is_active === 0 ? (
                  <span className="products-page__archived-badge">
                    {t("products.archivedBadge")}
                  </span>
                ) : null}
              </h3>
              <label>
                {t("products.reference")}
                <input
                  value={form.reference}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, reference: e.target.value }))
                  }
                  disabled={busy}
                  autoComplete="off"
                />
              </label>
              <label>
                {t("products.barcode")}
                <input
                  value={form.barcode}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, barcode: e.target.value }))
                  }
                  disabled={busy}
                  autoComplete="off"
                />
              </label>
              <label>
                {t("products.name")}
                <input
                  value={form.name}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, name: e.target.value }))
                  }
                  disabled={busy}
                  autoComplete="off"
                />
              </label>
              <div className="products-page__editor-actions">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={
                    busy ||
                    form.reference.trim() === "" ||
                    form.name.trim() === ""
                  }
                >
                  {t("common.save")}
                </button>
                <button type="button" onClick={cancelForm} disabled={busy}>
                  {t("common.cancel")}
                </button>
                {mode === "edit" ? (
                  <>
                    {selectedId && onViewInventoryHistory ? (
                      <button
                        type="button"
                        onClick={() => onViewInventoryHistory(selectedId)}
                        disabled={busy}
                      >
                        {t("inventoryAudit.viewInventoryHistory")}
                      </button>
                    ) : null}
                    {selectedId &&
                    products.find((p) => p.id === selectedId)?.is_active !== 0 ? (
                      <button
                        type="button"
                        onClick={() => void archive(selectedId, form.reference)}
                        disabled={busy}
                      >
                        {t("products.archive")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="products-page__danger"
                      onClick={() => void remove()}
                      disabled={busy}
                    >
                      {t("products.delete")}
                    </button>
                  </>
                ) : null}
              </div>
            </>
          )}
        </section>
      </div>

      {printOpen && printSource && client ? (
        <LabelPrintDialog
          open={printOpen}
          source={printSource}
          client={client}
          defaultKind="product_location"
          onClose={() => {
            setPrintOpen(false);
            setPrintSource(null);
          }}
        />
      ) : null}
    </div>
  );
}
