let currentPage = 1;
let importPreviewData = null;
let selectedImportFile = null;
let lastStats = null;
let statsHighlightPrefix = "";
let prefixStatsTimer = null;
let lastGeneratedEan = null;
let lastBatchEans = [];
let lastBatchRows = [];
const BATCH_TABLE_LIMIT = 50;
let batchTableExpanded = false;

function normalizePrefix(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(0, 7) : "";
}

function syncPrefixToForms(prefix) {
  const p = normalizePrefix(prefix);
  const fields = ["prefix", "genPrefix", "genBatchPrefix", "importPrefix", "searchPrefix"];
  fields.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = p;
  });
  updatePrefixInlineHints();
  updateClearPrefixButton();
}

function updateClearPrefixButton() {
  const btn = document.getElementById("btnClearPrefixSelect");
  if (btn) btn.hidden = !statsHighlightPrefix;
}

function selectPrefixFromStats(prefix) {
  const p = normalizePrefix(prefix);
  if (!p) return;
  if (statsHighlightPrefix === p) {
    statsHighlightPrefix = "";
    syncPrefixToForms("");
  } else {
    statsHighlightPrefix = p;
    syncPrefixToForms(p);
  }
  loadStats();
}

function setStatsHighlightPrefix(prefix, { syncForms = false } = {}) {
  statsHighlightPrefix = normalizePrefix(prefix);
  if (syncForms && statsHighlightPrefix) syncPrefixToForms(statsHighlightPrefix);
  updateClearPrefixButton();
  loadStats();
}

function schedulePrefixStats(prefix) {
  clearTimeout(prefixStatsTimer);
  prefixStatsTimer = setTimeout(() => setStatsHighlightPrefix(prefix), 400);
}

function batchRowsFromData(data) {
  if (Array.isArray(data.rows) && !data.rows_truncated && data.rows.length === data.count) {
    return data.rows;
  }
  const gtins = data.gtins || data.rows?.map((r) => r.GTIN) || [];
  return gtins.map((gtin, i) => {
    const flag = data.all_not_in_pool
      ? { in_pool: false, used: null }
      : (data.row_flags?.[i] || {});
    return {
      index: i + 1,
      GTIN: gtin,
      prefix: gtin.slice(0, 7),
      item_code: gtin.slice(7, 12),
      check_digit: gtin[12],
      in_pool: Boolean(flag.in_pool),
      used: flag.used ?? null,
      product: null,
    };
  });
}

function prefixStatsLabel(prefix) {
  if (!prefix || !lastStats) return "";
  const fromList = lastStats.prefixes?.find((x) => x.prefix === prefix);
  const ap = lastStats.active_prefix?.prefix === prefix ? lastStats.active_prefix : null;
  const ps = ap || fromList;
  if (!ps) return "";
  if (ps.in_pool === false && ps.total === 0) return "（不在池中）";
  return `（可用 ${ps.available} / 共 ${ps.total}）`;
}

function updatePrefixInlineHints() {
  const genBatchEl = document.getElementById("genBatchPrefixAvail");
  const importEl = document.getElementById("importPrefixAvail");
  if (genBatchEl) {
    const p = normalizePrefix(
      document.getElementById("genBatchPrefix").value || document.getElementById("genPrefix").value
    );
    genBatchEl.textContent = prefixStatsLabel(p);
  }
  if (importEl) {
    const type = document.querySelector('input[name="importType"]:checked')?.value;
    const p = type === "new_assign" ? normalizePrefix(document.getElementById("importPrefix").value) : "";
    importEl.textContent = prefixStatsLabel(p);
  }
}

function bindPrefixStatsRefresh(id, { debounce = false } = {}) {
  const el = document.getElementById(id);
  if (!el) return;
  const handler = () => {
    if (debounce) schedulePrefixStats(el.value);
    else setStatsHighlightPrefix(el.value);
  };
  el.addEventListener("input", handler);
  el.addEventListener("change", () => setStatsHighlightPrefix(el.value));
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || "请求失败");
  }
  return data;
}

function toast(msg, type = "") {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = `toast ${type}`;
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 3500);
}

function syncPrefixSelectOptions(stats) {
  const prefixes = (stats?.prefixes || [])
    .filter((p) => p.prefix)
    .map((p) => p.prefix);
  [
    { id: "prefix", emptyLabel: "不限（按顺序）" },
    { id: "importPrefix", emptyLabel: "不限（按顺序）" },
    { id: "searchPrefix", emptyLabel: "全部号段" },
  ].forEach(({ id, emptyLabel }) => {
    const el = document.getElementById(id);
    if (!el) return;
    const current = el.value;
    const options = (stats?.prefixes || []).filter((p) => p.prefix);
    el.innerHTML = `<option value="">${emptyLabel}</option>` +
      options.map((p) => {
        const label = p.alias ? `${p.prefix}xxx · ${p.alias}` : `${p.prefix}xxx`;
        return `<option value="${p.prefix}">${esc(label)}</option>`;
      }).join("");
    if (!current || options.some((p) => p.prefix === current)) el.value = current;
  });
  const datalist = document.getElementById("prefixList");
  if (datalist) {
    datalist.innerHTML = prefixes.map((p) => `<option value="${p}"></option>`).join("");
  }
}

function prefixCardTitle(p) {
  if (p.label) return p.label;
  return `${p.prefix}xxx`;
}

function prefixCardAlias(p) {
  return p.alias ? esc(p.alias) : "";
}

function renderStats(stats) {
  const grid = document.getElementById("statsGrid");
  const selectedPrefix = statsHighlightPrefix || stats.active_prefix?.prefix || "";

  const prefixCards = stats.prefixes
    .filter((p) => p.prefix && p.total > 0)
    .map(
    (p) => {
      const title = prefixCardTitle(p);
      const selected = p.prefix && selectedPrefix === p.prefix;
      if (!p.prefix) {
        return `
      <div class="stat-card stat-card-extra">
        <div class="label">${title}</div>
        <div class="value">${p.available}</div>
        <div class="sub">可用 / 共 ${p.total}（已用 ${p.used}）</div>
      </div>`;
      }
      return `
      <button type="button" class="stat-card stat-card-prefix${selected ? " stat-card-selected" : ""}" data-prefix="${p.prefix}" title="选择号段 ${p.prefix}xxx${p.alias ? ` · ${p.alias}` : ""}">
        <div class="label">${title}${selected ? " · 当前" : ""}</div>
        ${p.alias ? `<div class="stat-alias">${prefixCardAlias(p)}</div>` : ""}
        <div class="value" style="color: ${selected ? "var(--success)" : "inherit"}">${p.available}</div>
        <div class="sub">可用 / 共 ${p.total}（已用 ${p.used}）</div>
      </button>`;
    }
  ).join("");

  grid.innerHTML = `
    <div class="stat-card">
      <div class="label">总 EAN 数量</div>
      <div class="value">${stats.total}</div>
    </div>
    <div class="stat-card">
      <div class="label">已使用</div>
      <div class="value" style="color: var(--primary)">${stats.used}</div>
    </div>
    <div class="stat-card">
      <div class="label">可用</div>
      <div class="value" style="color: var(--success)">${stats.available}</div>
    </div>
    ${prefixCards}
  `;
  updateClearPrefixButton();
}

async function loadStats() {
  try {
    const params = statsHighlightPrefix ? `?prefix=${encodeURIComponent(statsHighlightPrefix)}` : "";
    const { data } = await api(`/api/stats${params}`);
    lastStats = data;
    renderStats(data);
    syncPrefixSelectOptions(data);
    updatePrefixInlineHints();
    applyExcelConfig(data);
  } catch (err) {
    document.getElementById("statsGrid").innerHTML =
      `<div class="stat-card"><div class="label">加载失败</div><div class="value" style="font-size:1rem">${esc(err.message)}</div></div>`;
  }
}

function applyExcelConfig(stats) {
  const poolEl = document.getElementById("poolFilePath");
  if (poolEl) poolEl.textContent = stats.pool_file || "";
  const exportPath = stats.excel_path || "";
  document.getElementById("excelPath").value = exportPath;
  document.getElementById("excelPathHint").textContent = stats.excel_exists
    ? "导出路径已设置，点击顶部「保存到 Excel」写入"
    : "尚未导出过 Excel，首次保存将自动创建文件";
}

async function loadAppConfig() {
  try {
    const res = await api("/api/config");
    document.getElementById("dataFolderPath").textContent = res.data_dir || "";
    if (document.getElementById("poolFilePath")) {
      document.getElementById("poolFilePath").textContent = res.pool_file || "";
    }
    document.getElementById("excelPath").value = res.excel_export_path || res.excel_path || "";
  } catch {
    /* ignore */
  }
}

async function loadRecords(page = 1) {
  currentPage = page;
  const q = document.getElementById("searchQuery").value;
  const status = document.getElementById("searchStatus").value;
  const prefix = document.getElementById("searchPrefix").value;
  const params = new URLSearchParams({ q, status, prefix, page, page_size: 30 });
  const { data } = await api(`/api/records?${params}`);

  const tbody = document.getElementById("recordsBody");
  tbody.innerHTML = data.records.map((r) => `
    <tr>
      <td><code>${r.GTIN || ""}</code></td>
      <td><span class="badge ${r._used ? "badge-used" : "badge-free"}">${r._used ? "已用" : "可用"}</span></td>
      <td>${esc(r["Tipologia di prodotto"])}</td>
      <td>${esc(r["Variante prodotto"])}</td>
      <td title="${esc(r["Descrizione prodotto *"])}">${esc(truncate(r["Descrizione prodotto *"], 40))}</td>
      <td>${esc(r["XGY Art.No."])}</td>
      <td>
        ${r._used ? `<button class="btn btn-ghost btn-sm" onclick="openEdit('${r.GTIN}')">编辑</button>` : ""}
      </td>
    </tr>
  `).join("");

  const totalPages = Math.max(1, Math.ceil(data.total / data.page_size));
  document.getElementById("pagination").innerHTML = `
    <button class="btn btn-ghost btn-sm" ${page <= 1 ? "disabled" : ""} onclick="loadRecords(${page - 1})">上一页</button>
    <span>第 ${page} / ${totalPages} 页（共 ${data.total} 条）</span>
    <button class="btn btn-ghost btn-sm" ${page >= totalPages ? "disabled" : ""} onclick="loadRecords(${page + 1})">下一页</button>
  `;
}

function esc(s) {
  if (!s) return "";
  const d = document.createElement("div");
  d.textContent = s;
  return d.innerHTML;
}

function truncate(s, n) {
  if (!s) return "";
  return s.length > n ? s.slice(0, n) + "…" : s;
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(`panel-${tab.dataset.tab}`).classList.add("active");
    if (tab.dataset.tab === "search") loadRecords(1);
    if (tab.dataset.tab === "import") loadImportLog();
  });
});

document.getElementById("autoAssign").addEventListener("change", (e) => {
  document.getElementById("gtinGroup").hidden = e.target.checked;
});

document.getElementById("btnPreviewNext").addEventListener("click", async () => {
  try {
    const prefix = document.getElementById("prefix").value;
    const params = prefix ? `?prefix=${prefix}` : "";
    const { data } = await api(`/api/next${params}`);
    document.getElementById("assignResult").hidden = false;
    document.getElementById("assignResult").innerHTML =
      `下一个可用 EAN：<strong>${data.GTIN}</strong>`;
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnCheckDup").addEventListener("click", async () => {
  try {
    const variant = document.getElementById("variant").value;
    const description = document.getElementById("description").value;
    const { duplicates } = await api("/api/check-duplicate", {
      method: "POST",
      body: JSON.stringify({ variant, description }),
    });
    const box = document.getElementById("dupWarning");
    if (duplicates.length === 0) {
      box.hidden = false;
      box.textContent = "未发现重复产品。";
    } else {
      box.hidden = false;
      box.innerHTML = `<strong>发现 ${duplicates.length} 条可能重复：</strong><br>` +
        duplicates.slice(0, 5).map((d) =>
          `${d.GTIN} — ${esc(d["Variante prodotto"] || d["Descrizione prodotto *"])}`
        ).join("<br>");
    }
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("assignForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const payload = {
      auto_assign: document.getElementById("autoAssign").checked,
      gtin: document.getElementById("gtin").value,
      prefix: document.getElementById("prefix").value,
      xgy_art_no: document.getElementById("xgyArtNo").value || null,
      tipologia: document.getElementById("tipologia").value,
      variant: document.getElementById("variant").value,
      description: document.getElementById("description").value,
      marca: document.getElementById("marca").value,
    };
    const { data } = await api("/api/assign", { method: "POST", body: JSON.stringify(payload) });
    document.getElementById("assignResult").hidden = false;
    document.getElementById("assignResult").innerHTML =
      `分配成功！EAN：<strong>${data.GTIN}</strong> — ${esc(data["Descrizione prodotto *"] || data["Variante prodotto"])}`;
    document.getElementById("dupWarning").hidden = true;
    toast("EAN 已登记（内存中），请记得保存到 Excel", "success");
    loadStats();
    document.getElementById("variant").value = "";
    document.getElementById("description").value = "";
    document.getElementById("xgyArtNo").value = "";
    document.getElementById("tipologia").value = "";
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnSearch").addEventListener("click", () => loadRecords(1));
document.getElementById("searchQuery").addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadRecords(1);
});

document.getElementById("btnSave").addEventListener("click", async () => {
  try {
    const { backup } = await api("/api/save", { method: "POST" });
    const note = backup && backup.includes("backup") ? `备份：${backup.split(/[/\\]/).pop()}` : "已导出";
    toast(`已保存到 Excel（${note}）`, "success");
    loadStats();
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnReload").addEventListener("click", async () => {
  try {
    const { data } = await api("/api/reload", { method: "POST" });
    renderStats(data);
    toast("已从本地系统重新加载", "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnApplyExportPath").addEventListener("click", async () => {
  try {
    const path = document.getElementById("excelPath").value.trim();
    if (!path) {
      toast("请设置 Excel 导出路径", "error");
      return;
    }
    const { data } = await api("/api/config", {
      method: "POST",
      body: JSON.stringify({ excel_export_path: path }),
    });
    renderStats(data);
    applyExcelConfig(data);
    toast("导出路径已保存", "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnClearPool").addEventListener("click", async () => {
  if (!confirm("确定清空系统内所有 EAN 数据？此操作不可撤销（不影响已导出的 Excel 文件）。")) return;
  try {
    const { data } = await api("/api/pool/clear", { method: "POST" });
    statsHighlightPrefix = "";
    syncPrefixToForms("");
    lastStats = data;
    renderStats(data);
    syncPrefixSelectOptions(data);
    updatePrefixInlineHints();
    toast("系统数据已清空", "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnImportExcel").addEventListener("click", async () => {
  const path = document.getElementById("excelPath").value.trim();
  if (!path) {
    toast("请先选择或输入要加载的 Excel 路径", "error");
    return;
  }
  if (!confirm(`从 Excel 加载将覆盖当前系统数据：\n${path}\n\n确定继续？`)) return;
  try {
    const { data } = await api("/api/pool/import-excel", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
    renderStats(data);
    toast("已从 Excel 加载到系统", "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnBrowseExcel").addEventListener("click", async () => {
  try {
    const { path } = await api("/api/pick-excel-path", { method: "POST" });
    document.getElementById("excelPath").value = path;
    toast("已选择文件，可点击「保存导出路径」或「从 Excel 加载到系统」", "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnOpenDataFolder").addEventListener("click", async () => {
  if (window.desktop?.openDataFolder) {
    window.desktop.openDataFolder();
    return;
  }
  try {
    const path = document.getElementById("dataFolderPath").textContent.trim();
    await api("/api/open-excel-folder", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  } catch (err) {
    toast(err.message, "error");
  }
});

async function openEdit(gtin) {
  const { data } = await api(`/api/gtin/${gtin}`);
  document.getElementById("editGtin").value = data.GTIN;
  document.getElementById("editGtinDisplay").value = data.GTIN;
  document.getElementById("editTipologia").value = data["Tipologia di prodotto"] || "";
  document.getElementById("editVariant").value = data["Variante prodotto"] || "";
  document.getElementById("editDescription").value = data["Descrizione prodotto *"] || "";
  document.getElementById("editXgy").value = data["XGY Art.No."] || "";
  document.getElementById("editMarca").value = data["Marca *"] || "PALMEEDOR";
  document.getElementById("editDialog").showModal();
}

document.getElementById("editForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const payload = {
      gtin: document.getElementById("editGtin").value,
      update_existing: true,
      tipologia: document.getElementById("editTipologia").value,
      variant: document.getElementById("editVariant").value,
      description: document.getElementById("editDescription").value,
      xgy_art_no: document.getElementById("editXgy").value || null,
      marca: document.getElementById("editMarca").value,
    };
    await api("/api/assign", { method: "POST", body: JSON.stringify(payload) });
    document.getElementById("editDialog").close();
    toast("修改已保存（内存中）", "success");
    loadStats();
    loadRecords(currentPage);
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnRelease").addEventListener("click", async () => {
  const gtin = document.getElementById("editGtin").value;
  if (!confirm(`确定释放 EAN ${gtin}？这将清除产品信息，使该编号可重新使用。`)) return;
  try {
    await api("/api/release", { method: "POST", body: JSON.stringify({ gtin }) });
    document.getElementById("editDialog").close();
    toast("EAN 已释放", "success");
    loadStats();
    loadRecords(currentPage);
  } catch (err) {
    toast(err.message, "error");
  }
});

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

document.getElementById("importDate").value = todayStr();

document.querySelectorAll('input[name="importType"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    const type = document.querySelector('input[name="importType"]:checked').value;
    document.getElementById("btnDownloadTemplate").href = `/api/import/template?type=${type}`;
    document.getElementById("importPrefixGroup").hidden = type !== "new_assign";
    importPreviewData = null;
    document.getElementById("btnImportExecute").disabled = true;
    if (type === "new_assign") {
      setStatsHighlightPrefix(document.getElementById("importPrefix").value);
    } else {
      statsHighlightPrefix = "";
      loadStats();
    }
  });
});

bindPrefixStatsRefresh("genPrefix", { debounce: true });
bindPrefixStatsRefresh("genBatchPrefix", { debounce: true });
document.getElementById("importPrefix").addEventListener("change", (e) => {
  const type = document.querySelector('input[name="importType"]:checked').value;
  if (type === "new_assign") {
    setStatsHighlightPrefix(e.target.value, { syncForms: false });
  }
});
document.getElementById("prefix").addEventListener("change", (e) => {
  setStatsHighlightPrefix(e.target.value, { syncForms: false });
});
document.getElementById("searchPrefix").addEventListener("change", (e) => {
  setStatsHighlightPrefix(e.target.value, { syncForms: false });
});
document.getElementById("statsGrid").addEventListener("click", (e) => {
  const card = e.target.closest("[data-prefix]");
  if (!card) return;
  selectPrefixFromStats(card.dataset.prefix);
});
document.getElementById("btnClearPrefixSelect").addEventListener("click", () => {
  statsHighlightPrefix = "";
  syncPrefixToForms("");
  loadStats();
});

document.getElementById("importFile").addEventListener("change", (e) => {
  selectedImportFile = e.target.files[0] || null;
  document.getElementById("importFileName").textContent =
    selectedImportFile ? selectedImportFile.name : "未选择文件";
  document.getElementById("btnImportPreview").disabled = !selectedImportFile;
  importPreviewData = null;
  document.getElementById("btnImportExecute").disabled = true;
  document.getElementById("importSummary").hidden = true;
  document.getElementById("importResultWrap").hidden = true;
});

function importFormData() {
  const fd = new FormData();
  fd.append("file", selectedImportFile);
  fd.append("import_type", document.querySelector('input[name="importType"]:checked').value);
  fd.append("operation_date", document.getElementById("importDate").value || todayStr());
  fd.append("prefix", document.getElementById("importPrefix").value);
  fd.append("update_existing", document.getElementById("importUpdateExisting").checked);
  return fd;
}

function statusBadge(status) {
  const map = {
    success: ["badge-success", "成功"],
    failed: ["badge-failed", "失败"],
    skipped: ["badge-skipped", "跳过"],
  };
  const [cls, label] = map[status] || ["", status];
  return `<span class="badge ${cls}">${label}</span>`;
}

function importTypeLabel(type) {
  return type === "existing_ean" ? "已有 EAN" : "新分配";
}

function renderImportResults(data) {
  const { summary, rows } = data;
  document.getElementById("importSummary").hidden = false;
  document.getElementById("importSummary").innerHTML =
    `共 ${summary.total} 行：成功 <strong>${summary.success}</strong>，跳过 ${summary.skipped}，失败 ${summary.failed}` +
    (data.dry_run ? "（预览模式，未写入）" : `（批次 ${data.batch_id || ""}）`);

  document.getElementById("importResultWrap").hidden = false;
  document.getElementById("importResultBody").innerHTML = rows.map((r) => `
    <tr>
      <td>${r.row_num}</td>
      <td>${statusBadge(r.status)}</td>
      <td><code>${esc(r.gtin || "")}</code></td>
      <td>${esc(r.variant)}</td>
      <td title="${esc(r.description)}">${esc(truncate(r.description, 30))}</td>
      <td>${esc(r.operation_date)}</td>
      <td>${esc(r.message)}</td>
    </tr>
  `).join("");
}

async function loadImportLog() {
  try {
    const { data } = await api("/api/import/log?limit=100");
    document.getElementById("importLogBody").innerHTML = data.length === 0
      ? `<tr><td colspan="8" style="text-align:center;color:var(--muted)">暂无导入记录</td></tr>`
      : data.map((r) => `
        <tr>
          <td><code>${esc(r.batch_id)}</code></td>
          <td>${esc(r.operation_date)}</td>
          <td>${importTypeLabel(r.import_type)}</td>
          <td>${esc(r.row_num)}</td>
          <td><code>${esc(r.gtin)}</code></td>
          <td>${esc(truncate(r.variant, 20))}</td>
          <td>${statusBadge(r.status)}</td>
          <td title="${esc(r.message)}">${esc(truncate(r.message, 30))}</td>
        </tr>
      `).join("");
  } catch (err) {
    toast(err.message, "error");
  }
}

document.getElementById("btnImportPreview").addEventListener("click", async () => {
  if (!selectedImportFile) return;
  try {
    const res = await fetch("/api/import/preview", {
      method: "POST",
      body: importFormData(),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "预览失败");
    importPreviewData = data.data;
    renderImportResults(importPreviewData);
    document.getElementById("btnImportExecute").disabled =
      importPreviewData.summary.success === 0;
    toast("预览完成", "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnImportExecute").addEventListener("click", async () => {
  if (!selectedImportFile) return;
  if (!importPreviewData) {
    toast("请先预览", "error");
    return;
  }
  if (!confirm(`确认导入 ${importPreviewData.summary.success} 条成功记录？导入后请记得保存到 Excel。`)) return;
  try {
    const res = await fetch("/api/import/execute", {
      method: "POST",
      body: importFormData(),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "导入失败");
    renderImportResults(data.data);
    importPreviewData = null;
    document.getElementById("btnImportExecute").disabled = true;
    toast(`导入完成，批次 ${data.data.batch_id}`, "success");
    loadStats();
    loadImportLog();
  } catch (err) {
    toast(err.message, "error");
  }
});

function renderBatchTableRows(rows) {
  const limit = batchTableExpanded ? rows.length : Math.min(rows.length, BATCH_TABLE_LIMIT);
  const visible = rows.slice(0, limit);
  const body = visible.map((r) => `
      <tr>
        <td>${r.index}</td>
        <td><code>${r.GTIN}</code></td>
        <td>${r.prefix}</td>
        <td>${r.item_code}</td>
        <td>${r.check_digit}</td>
        <td>${poolStatusBadge(r)}</td>
        <td title="${esc(r.product)}">${esc(truncate(r.product, 24))}</td>
      </tr>
    `).join("");
  const more = rows.length > BATCH_TABLE_LIMIT && !batchTableExpanded
    ? `<tr><td colspan="7" class="table-more-row"><button type="button" id="btnExpandBatchTable" class="btn btn-ghost btn-sm">显示全部 ${rows.length} 行</button></td></tr>`
    : "";
  return body + more;
}

function renderBatchGenerateResult(data) {
  lastBatchEans = data.gtins || data.rows.map((r) => r.GTIN);
  lastBatchRows = batchRowsFromData(data);
  batchTableExpanded = lastBatchRows.length <= BATCH_TABLE_LIMIT;
  document.getElementById("btnCopyBatch").disabled = lastBatchEans.length === 0;
  const canFill = data.summary.available > 0 || data.summary.not_in_pool > 0;
  document.getElementById("btnUseBatchGenerated").disabled = !canFill;
  document.getElementById("genBatchSummary").hidden = false;
  let summary =
    `号段 <strong>${data.prefix}</strong>（号段可用 ${data.summary.prefix_available} / 共 ${data.summary.prefix_total}），从商品码 <strong>${data.start_item}</strong> 起生成 ${data.count} 个：` +
    `可用 ${data.summary.available}，已占用 ${data.summary.used}，不在池中 ${data.summary.not_in_pool}`;
  if (data.auto_import && data.imported_count > 0) {
    summary += `；<strong>${data.imported_count} 个已导入系统</strong>`;
  }
  if (data.alias) {
    summary += `；备用名：<strong>${esc(data.alias)}</strong>`;
  }
  if (data.rows_truncated) {
    summary += `（表格预览前 ${data.preview_limit || BATCH_TABLE_LIMIT} 行）`;
  }
  if (!data.auto_import && data.summary.not_in_pool > 0) {
    summary += "（未勾选自动导入，请先导入系统或填入分配时再加入）";
  }
  document.getElementById("genBatchSummary").innerHTML = summary;
  statsHighlightPrefix = data.prefix;
  updateClearPrefixButton();
  updatePrefixInlineHints();
  document.getElementById("genBatchWrap").hidden = false;
  document.getElementById("genBatchBody").innerHTML = renderBatchTableRows(
    data.rows_truncated ? data.rows : lastBatchRows
  );
  document.getElementById("btnExpandBatchTable")?.addEventListener("click", () => {
    batchTableExpanded = true;
    document.getElementById("genBatchBody").innerHTML = renderBatchTableRows(lastBatchRows);
  });
  setTimeout(() => loadStats(), 0);
}

let assignQueue = [];

function showProgress(title, percent, detail) {
  const overlay = document.getElementById("progressOverlay");
  overlay.hidden = false;
  overlay.classList.add("is-active");
  const fill = document.getElementById("progressFill");
  document.getElementById("progressTitle").textContent = title;
  document.getElementById("progressText").textContent = detail || `${percent}%`;
  if (percent < 0) {
    fill.classList.add("indeterminate");
    fill.style.width = "";
  } else {
    fill.classList.remove("indeterminate");
    fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  }
}

function hideProgress() {
  const overlay = document.getElementById("progressOverlay");
  overlay.hidden = true;
  overlay.classList.remove("is-active");
  document.getElementById("progressFill").classList.remove("indeterminate");
}

function sortRowsForAssign(rows) {
  return [...rows].sort((a, b) => {
    const score = (r) => {
      if (r.in_pool && !r.used) return 0;
      if (!r.in_pool) return 1;
      return 2;
    };
    return score(a) - score(b);
  });
}

async function fillBatchToAssign(rows) {
  const sorted = sortRowsForAssign(rows);
  const gtins = sorted.map((r) => r.GTIN);
  showProgress("正在填入分配队列…", -1, `共 ${gtins.length} 个 EAN，优先处理空闲编号`);

  try {
    const { data } = await api("/api/pool/prepare-assign", {
      method: "POST",
      body: JSON.stringify({ gtins }),
    });

    if (data.ready.length === 0) {
      throw new Error("没有可填入的 EAN" + (data.failed.length ? `（${data.failed[0].reason}）` : ""));
    }

    assignQueue = data.ready.map((r) => ({
      GTIN: r.gtin,
      variant: "",
      description: "",
      xgy: "",
      newly_added: r.newly_added || false,
    }));

    document.querySelector('[data-tab="assign"]').click();
    document.getElementById("autoAssign").checked = false;
    document.getElementById("gtinGroup").hidden = false;
    document.getElementById("gtin").value = assignQueue[0].GTIN;
    document.getElementById("prefix").value = assignQueue[0].GTIN.slice(0, 7);
    renderAssignQueue();
    loadStats();

    let msg = `已将 ${data.ready.length} 个 EAN 填入分配队列`;
    if (data.available_count > 0) {
      msg += `（空闲 ${data.available_count} 个优先）`;
    }
    if (data.added_count > 0) {
      msg += `，新增 ${data.added_count} 个到分配表`;
    }
    if (data.failed.length > 0) {
      msg += `，跳过 ${data.failed.length} 个`;
    }
    return msg;
  } finally {
    hideProgress();
  }
}

async function fillSingleToAssign(gtin) {
  const { data } = await api("/api/pool/prepare-assign", {
    method: "POST",
    body: JSON.stringify({ gtins: [gtin] }),
  });
  if (!data.ready.length) {
    throw new Error(data.failed[0]?.reason || "无法填入该 EAN");
  }
  document.querySelector('[data-tab="assign"]').click();
  document.getElementById("autoAssign").checked = false;
  document.getElementById("gtinGroup").hidden = false;
  document.getElementById("gtin").value = gtin;
  document.getElementById("prefix").value = gtin.slice(0, 7);
  assignQueue = [];
  renderAssignQueue();
  loadStats();
  if (data.added_count > 0) {
    return `已加入分配表并填入（总 EAN +1）`;
  }
  return "已填入分配表单";
}

function renderAssignQueue() {
  const panel = document.getElementById("assignQueuePanel");
  const tbody = document.getElementById("assignQueueBody");
  if (assignQueue.length === 0) {
    panel.hidden = true;
    tbody.innerHTML = "";
    document.getElementById("assignQueueCount").textContent = "";
    return;
  }
  panel.hidden = false;
  document.getElementById("assignQueueCount").textContent = `共 ${assignQueue.length} 个 EAN`;
  tbody.innerHTML = assignQueue.map((row, idx) => `
    <tr data-idx="${idx}">
      <td><code>${row.GTIN}</code>${row.newly_added ? ' <span class="badge badge-skipped">新</span>' : ' <span class="badge badge-free">闲</span>'}</td>
      <td><input type="text" class="queue-variant" value="${esc(row.variant || "")}" placeholder="产品型号"></td>
      <td><input type="text" class="queue-desc" value="${esc(row.description || "")}" placeholder="产品描述"></td>
      <td><input type="text" class="queue-xgy" value="${esc(row.xgy || "")}" placeholder="XGY"></td>
      <td><button type="button" class="btn btn-ghost btn-sm" onclick="removeQueueItem(${idx})">移除</button></td>
    </tr>
  `).join("");
}

window.removeQueueItem = function (idx) {
  assignQueue.splice(idx, 1);
  renderAssignQueue();
};

document.getElementById("btnClearQueue").addEventListener("click", () => {
  assignQueue = [];
  renderAssignQueue();
  document.getElementById("assignQueueResult").hidden = true;
});

document.getElementById("btnBatchAssign").addEventListener("click", async () => {
  if (assignQueue.length === 0) return;
  const tipologia = document.getElementById("queueTipologia").value;
  const marca = document.getElementById("queueMarca").value || "PALMEEDOR";
  const autoSave = document.getElementById("autoSaveAfterBatch").checked;
  const rows = [...document.querySelectorAll("#assignQueueBody tr")];
  const items = [];

  for (const tr of rows) {
    items.push({
      gtin: (tr.querySelector("code").textContent.match(/\d{13}/) || [""])[0],
      variant: tr.querySelector(".queue-variant").value.trim(),
      description: tr.querySelector(".queue-desc").value.trim(),
      xgy: tr.querySelector(".queue-xgy").value.trim(),
      tipologia,
      marca,
    });
  }

  showProgress("正在批量登记…", -1, `共 ${items.length} 条，请稍候`);
  document.getElementById("btnBatchAssign").disabled = true;

  try {
    const { data } = await api("/api/assign/batch", {
      method: "POST",
      body: JSON.stringify({ items, auto_save: autoSave }),
    });

    const { success_count, failed_count, failed, backup } = data;
    const box = document.getElementById("assignQueueResult");
    box.hidden = false;
    box.innerHTML = `批量登记完成：成功 <strong>${success_count}</strong>，失败 ${failed_count}` +
      (backup ? `<br>已自动保存，备份：${esc(backup.split("\\").pop())}` : (success_count ? "（请记得保存到 Excel）" : "")) +
      (failed.length ? `<br><small>${failed.slice(0, 5).map((e) => esc(`${e.gtin}: ${e.reason}`)).join("<br>")}</small>` : "");

    if (success_count) {
      assignQueue = [];
      renderAssignQueue();
      loadStats();
    }
    toast(`批量登记：成功 ${success_count}，失败 ${failed_count}`, success_count ? "success" : "error");
  } catch (err) {
    toast(err.message, "error");
  } finally {
    hideProgress();
    document.getElementById("btnBatchAssign").disabled = false;
  }
});

function poolStatusBadge(row) {
  if (!row.in_pool) return `<span class="badge badge-skipped">不在池中</span>`;
  if (row.used) return `<span class="badge badge-used">已占用</span>`;
  return `<span class="badge badge-free">可用</span>`;
}

function renderSingleGenerate(data) {
  lastGeneratedEan = data.GTIN;
  document.getElementById("btnUseGenerated").disabled = false;
  const box = document.getElementById("genSingleResult");
  box.hidden = false;
  box.innerHTML = `
    <strong>EAN：</strong><code>${data.GTIN}</code>
    &nbsp;|&nbsp; 号段 <code>${data.prefix}</code>
    &nbsp;|&nbsp; 商品码 <code>${data.item_code}</code>
    &nbsp;|&nbsp; 校验位 <code>${data.check_digit}</code>
    &nbsp;|&nbsp; ${poolStatusBadge(data)}
    ${data.product ? ` &nbsp;|&nbsp; ${esc(data.product)}` : ""}
  `;
}

document.getElementById("genAutoNext").addEventListener("change", (e) => {
  document.getElementById("genItemCode").disabled = e.target.checked;
});

document.getElementById("btnGenerateOne").addEventListener("click", async () => {
  try {
    const { data } = await api("/api/generate", {
      method: "POST",
      body: JSON.stringify({
        prefix: document.getElementById("genPrefix").value,
        item_code: document.getElementById("genItemCode").value,
        auto_next: document.getElementById("genAutoNext").checked,
      }),
    });
    renderSingleGenerate(data);
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnUseGenerated").addEventListener("click", async () => {
  if (!lastGeneratedEan) return;
  try {
    const msg = await fillSingleToAssign(lastGeneratedEan);
    toast(msg, "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.getElementById("btnGenerateBatch").addEventListener("click", async () => {
  const count = parseInt(document.getElementById("genCount").value, 10) || 10;
  showProgress("正在批量生成 EAN…", -1, `共 ${count} 个，请稍候`);
  document.getElementById("btnGenerateBatch").disabled = true;
  try {
    const { data } = await api("/api/generate/batch", {
      method: "POST",
      body: JSON.stringify({
        prefix: document.getElementById("genBatchPrefix").value || document.getElementById("genPrefix").value,
        start_item: document.getElementById("genStartItem").value,
        count,
        auto_import: document.getElementById("genAutoImport").checked,
        alias: document.getElementById("genBatchAlias").value.trim(),
      }),
    });
    renderBatchGenerateResult(data);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    hideProgress();
    document.getElementById("btnGenerateBatch").disabled = false;
  }
});

document.getElementById("btnCopyBatch").addEventListener("click", async () => {
  if (!lastBatchEans.length) return;
  try {
    await navigator.clipboard.writeText(lastBatchEans.join("\n"));
    toast(`已复制 ${lastBatchEans.length} 个 EAN`, "success");
  } catch {
    toast("复制失败，请手动选择表格内容", "error");
  }
});

document.getElementById("btnUseBatchGenerated").addEventListener("click", async () => {
  if (!lastBatchRows.length) return;
  try {
    const msg = await fillBatchToAssign(lastBatchRows);
    toast(msg, "success");
  } catch (err) {
    toast(err.message, "error");
  }
});

document.querySelector('[data-tab="generate"]').addEventListener("click", () => {
  const assignPrefix = document.getElementById("prefix").value;
  if (assignPrefix && !document.getElementById("genPrefix").value) {
    document.getElementById("genPrefix").value = assignPrefix;
    document.getElementById("genBatchPrefix").value = assignPrefix;
  }
  const p = document.getElementById("genBatchPrefix").value || document.getElementById("genPrefix").value;
  if (p) setStatsHighlightPrefix(p);
});

document.querySelector('[data-tab="import"]').addEventListener("click", () => {
  const type = document.querySelector('input[name="importType"]:checked').value;
  if (type === "new_assign") {
    setStatsHighlightPrefix(document.getElementById("importPrefix").value);
  }
});

loadStats();
loadAppConfig();
hideProgress();

if (window.desktop?.isDesktop) {
  window.desktop.getDataPath().then((p) => {
    if (p) document.getElementById("dataFolderPath").textContent = p;
  });
}
