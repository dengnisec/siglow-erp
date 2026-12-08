import { useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, Download, Eye, FileSpreadsheet, Plus, Search, Trash2, Upload, AlertTriangle } from 'lucide-react'
import { useWorkbench } from '../store/WorkbenchContext'
import {
  pickSkuAliasDisplayCode,
  toSkuAliasStorage,
  validateSkuAliasMapping,
  detectAliasBarcodeConflicts,
  detectGlobalAliasEanConflicts,
} from '../lib/skuAlias'
import {
  downloadSkuAliasTemplate,
  exportSkuAliasList,
  parseSkuAliasExcel,
} from '../lib/skuAliasImport'
import type { SkuAliasMapping } from '../types'
import { Btn } from './DataCard'
import { Modal } from './Modal'
import { ScrollableTable } from './ScrollableTable'

const emptyForm = {
  oldCode: '',
  newCode: '',
  remark: '',
}

export function SkuAliasPanel({ readOnly = false }: { readOnly?: boolean }) {
  const {
    skuAliases,
    addSkuAlias,
    updateSkuAlias,
    deleteSkuAlias,
    importSkuAliases,
    products,
    allPiLines,
    demands,
  } = useWorkbench()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [listSearch, setListSearch] = useState('')

  const sortedAliases = useMemo(
    () => [...skuAliases].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [skuAliases],
  )

  const filteredListAliases = useMemo(() => {
    const q = listSearch.trim().toLowerCase()
    if (!q) return sortedAliases
    return sortedAliases.filter((mapping) => {
      const oldCode = pickSkuAliasDisplayCode(mapping.oldSku, mapping.oldProductCode).toLowerCase()
      const newCode = pickSkuAliasDisplayCode(mapping.newSku, mapping.newProductCode).toLowerCase()
      const remark = (mapping.remark ?? '').toLowerCase()
      return oldCode.includes(q) || newCode.includes(q) || remark.includes(q)
    })
  }, [sortedAliases, listSearch])

  const barcodeConflictWarnings = useMemo(() => {
    const perMapping = detectAliasBarcodeConflicts(skuAliases)
    const global = detectGlobalAliasEanConflicts(skuAliases)
    return { perMapping, global }
  }, [skuAliases])

  const closeListModal = () => {
    setListOpen(false)
    setListSearch('')
  }

  const codeSuggestions = useMemo(() => {
    const codes = new Set<string>()
    for (const item of products) {
      if (item.sku.trim()) codes.add(item.sku.trim())
      if (item.productCode.trim()) codes.add(item.productCode.trim())
    }
    for (const line of allPiLines) {
      if (line.sku.trim()) codes.add(line.sku.trim())
      if (line.productCode.trim()) codes.add(line.productCode.trim())
    }
    for (const demand of demands) {
      if (demand.sku.trim()) codes.add(demand.sku.trim())
      if (demand.productCode.trim()) codes.add(demand.productCode.trim())
    }
    return [...codes].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }, [products, allPiLines, demands])

  const resetForm = () => {
    setForm(emptyForm)
    setEditingId(null)
    setError('')
  }

  const startEdit = (mapping: SkuAliasMapping) => {
    setListOpen(false)
    setEditingId(mapping.id)
    setForm({
      oldCode: pickSkuAliasDisplayCode(mapping.oldSku, mapping.oldProductCode),
      newCode: pickSkuAliasDisplayCode(mapping.newSku, mapping.newProductCode),
      remark: mapping.remark ?? '',
    })
    setError('')
  }

  const toPayload = () => ({
    ...toSkuAliasStorage(form.oldCode, form.newCode),
    remark: form.remark,
  })

  const handleSubmit = async () => {
    const payload = toPayload()
    const validationError = validateSkuAliasMapping(payload)
    if (validationError) {
      setError(validationError)
      return
    }

    setBusy(true)
    setError('')
    try {
      if (editingId) {
        await updateSkuAlias(editingId, payload)
      } else {
        await addSkuAlias(payload)
      }
      resetForm()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (id: string) => {
    if (!window.confirm('确定删除这条货号对照吗？')) return
    setBusy(true)
    try {
      await deleteSkuAlias(id)
      if (editingId === id) resetForm()
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  const handleImportFile = async (file: File) => {
    setBusy(true)
    setError('')
    try {
      const parsed = await parseSkuAliasExcel(file)
      const stats = await importSkuAliases(parsed.rows)
      const summary = [
        `导入完成：${parsed.fileName}`,
        `新增 ${stats.added} 条`,
        stats.updated > 0 ? `更新 ${stats.updated} 条` : '',
        stats.skipped > 0 ? `跳过 ${stats.skipped} 条` : '',
      ]
        .filter(Boolean)
        .join('\n')
      if (stats.errors.length > 0) {
        window.alert(`${summary}\n\n以下行未导入：\n${stats.errors.slice(0, 8).join('\n')}${stats.errors.length > 8 ? `\n…共 ${stats.errors.length} 条错误` : ''}`)
      } else {
        window.alert(summary)
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '导入失败')
    } finally {
      setBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const fieldClass =
    'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500'

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-violet-200 bg-violet-50/70 px-4 py-3 text-sm leading-relaxed text-violet-950">
        <div className="mb-1 flex items-center gap-2 font-medium">
          <ArrowRightLeft size={16} />
          新老货号对照
        </div>
        <p>
          需求里仍是老货号，而 PI 和海运已换成新货号时，在此建立对照。保存后系统会自动把两边的货号关联起来，无需修改历史数据。
        </p>
        <p className="mt-2 text-xs text-violet-800/90">
          完整条码（EAN）不一致的产品不会被自动合并或挂柜；别名仅辅助无条码的货号识别。
        </p>
        {(barcodeConflictWarnings.perMapping.length > 0 ||
          barcodeConflictWarnings.global.length > 0) && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <div className="mb-1 flex items-center gap-1 font-semibold">
              <AlertTriangle size={14} />
              条码冲突风险
            </div>
            <ul className="list-inside list-disc space-y-0.5">
              {barcodeConflictWarnings.perMapping.map((item) => (
                <li key={item.mappingId}>{item.message}</li>
              ))}
              {barcodeConflictWarnings.global.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => downloadSkuAliasTemplate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-white px-3 py-1.5 text-sm font-medium text-violet-800 hover:bg-violet-100/80 disabled:opacity-50"
          >
            <Download size={15} />
            下载模板
          </button>
          {!readOnly ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"
            >
              <Upload size={15} />
              {busy ? '导入中...' : '一键导入 Excel'}
            </button>
          ) : null}
          <button
            type="button"
            disabled={sortedAliases.length === 0}
            onClick={() => setListOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Eye size={15} />
            查看明细
          </button>
          <button
            type="button"
            disabled={sortedAliases.length === 0 || busy}
            onClick={() => exportSkuAliasList(sortedAliases)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-sm font-medium text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileSpreadsheet size={15} />
            导出 Excel
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleImportFile(file)
            }}
          />
        </div>
      </div>

      {!readOnly ? (
      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4">
        <h4 className="mb-3 text-sm font-semibold text-slate-800">
          {editingId ? '编辑对照' : '新增对照'}
        </h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">老货号</span>
            <input
              list="sku-alias-code-suggestions"
              value={form.oldCode}
              onChange={(e) => setForm((prev) => ({ ...prev, oldCode: e.target.value }))}
              className={fieldClass}
              placeholder="需求中的老货号"
            />
            <span className="mt-1 block text-xs text-slate-500">对应下单需求里的货号</span>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-slate-600">新货号</span>
            <input
              list="sku-alias-code-suggestions"
              value={form.newCode}
              onChange={(e) => setForm((prev) => ({ ...prev, newCode: e.target.value }))}
              className={fieldClass}
              placeholder="PI 或海运中的新货号"
            />
            <span className="mt-1 block text-xs text-slate-500">对应 PI 明细、海运出货里的货号</span>
          </label>
          <label className="text-sm sm:col-span-2">
            <span className="mb-1 block text-slate-600">备注（可选）</span>
            <input
              value={form.remark}
              onChange={(e) => setForm((prev) => ({ ...prev, remark: e.target.value }))}
              className={fieldClass}
              placeholder="例如：2025 年换码"
            />
          </label>
        </div>

        <datalist id="sku-alias-code-suggestions">
          {codeSuggestions.map((code) => (
            <option key={code} value={code} />
          ))}
        </datalist>

        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

        <div className="mt-3 flex flex-wrap gap-2">
          <Btn onClick={() => void handleSubmit()} disabled={busy}>
            <Plus size={14} />
            {editingId ? '保存修改' : '添加对照'}
          </Btn>
          {editingId && (
            <Btn variant="secondary" onClick={resetForm} disabled={busy}>
              取消编辑
            </Btn>
          )}
        </div>
      </div>
      ) : (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          当前身份仅可查看货号对照，修改请使用管理员身份。
        </p>
      )}

      <p className="text-sm text-slate-600">
        {sortedAliases.length === 0 ? (
          '暂无货号对照，请在上方添加或导入 Excel。'
        ) : (
          <>
            共 <span className="font-semibold tabular-nums text-slate-800">{sortedAliases.length}</span> 条对照。
            点击「查看明细」浏览完整列表，保存后立即应用于 PI 匹配、状态汇总与海运关联。
          </>
        )}
      </p>

      <Modal open={listOpen} onClose={closeListModal} title="货号对照明细" wide>
        {sortedAliases.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">暂无货号对照</p>
        ) : (
          <>
            <label className="mb-4 block text-sm">
              <span className="mb-1.5 flex items-center gap-1.5 text-slate-600">
                <Search size={14} />
                查找
              </span>
              <input
                type="search"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                placeholder="老货号 / 新货号 / 备注..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                autoFocus
              />
            </label>

            {filteredListAliases.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">
                未找到匹配「{listSearch.trim()}」的对照
              </p>
            ) : (
              <ScrollableTable maxHeightClass="max-h-[55vh]">
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
                    <tr>
                      <th className="px-3 py-2 font-medium">老货号</th>
                      <th className="px-3 py-2 font-medium">新货号</th>
                      <th className="px-3 py-2 font-medium">备注</th>
                      {!readOnly ? <th className="px-3 py-2 font-medium">操作</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredListAliases.map((mapping) => (
                    <tr key={mapping.id} className="border-t border-slate-100">
                      <td className="px-3 py-2 font-medium">
                        {pickSkuAliasDisplayCode(mapping.oldSku, mapping.oldProductCode) || '—'}
                      </td>
                      <td className="px-3 py-2">
                        {pickSkuAliasDisplayCode(mapping.newSku, mapping.newProductCode) || '—'}
                      </td>
                      <td className="max-w-[160px] truncate px-3 py-2 text-slate-600" title={mapping.remark}>
                        {mapping.remark || '—'}
                      </td>
                      {!readOnly ? (
                      <td className="px-3 py-2">
                        <div className="flex gap-2">
                          <button
                            type="button"
                            className="text-indigo-600 hover:text-indigo-800"
                            onClick={() => startEdit(mapping)}
                            disabled={busy}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-red-600 hover:text-red-800"
                            onClick={() => void handleDelete(mapping.id)}
                            disabled={busy}
                          >
                            <Trash2 size={14} />
                            删除
                          </button>
                        </div>
                      </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
            )}
            <p className="mt-3 text-xs text-slate-500">
              {listSearch.trim()
                ? `显示 ${filteredListAliases.length} / 共 ${sortedAliases.length} 条对照`
                : `共 ${sortedAliases.length} 条对照`}
            </p>
          </>
        )}
      </Modal>
    </div>
  )
}
