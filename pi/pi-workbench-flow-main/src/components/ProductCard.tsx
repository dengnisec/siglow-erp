import { formatUnitPrice } from '../lib/amountTotals'
import { Eye, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import type { ProductMaster } from '../types'
import { AddProductForm } from './AddProductForm'
import { ImagePreview } from './ImagePreview'
import { Modal } from './Modal'
import { ScrollableTable } from './ScrollableTable'

type ProductSortKey = keyof Pick<
  ProductMaster,
  'sku' | 'productCode' | 'supplierProductNo' | 'productName' | 'unitPrice' | 'currency' | 'category' | 'unit' | 'remark'
>

const PRODUCT_COLUMNS: { key: ProductSortKey; label: string }[] = [
  { key: 'sku', label: 'SKU' },
  { key: 'productCode', label: '产品编号' },
  { key: 'supplierProductNo', label: '供应商编号' },
  { key: 'productName', label: '产品名称' },
  { key: 'unitPrice', label: '单价' },
  { key: 'currency', label: '币种' },
  { key: 'category', label: '分类' },
  { key: 'unit', label: '单位' },
  { key: 'remark', label: '备注' },
]

function compareProducts(a: ProductMaster, b: ProductMaster, key: ProductSortKey, asc: boolean): number {
  if (key === 'unitPrice') {
    const an = a.unitPrice ?? -Infinity
    const bn = b.unitPrice ?? -Infinity
    return asc ? an - bn : bn - an
  }
  const as = String(a[key] ?? '')
  const bs = String(b[key] ?? '')
  return asc ? as.localeCompare(bs, 'zh-CN') : bs.localeCompare(as, 'zh-CN')
}

interface ProductCardProps {
  readOnly?: boolean
  onImportExcel: () => void
  onImportImage: () => void
}

export function ProductCard({ readOnly = false, onImportExcel, onImportImage }: ProductCardProps) {
  const { products } = useWorkbench()
  const [viewOpen, setViewOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)

  return (
    <>
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="space-y-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-800">产品明细</h3>
            <p className="mt-0.5 text-sm leading-relaxed text-slate-500">手动新增或 Excel / 图片导入</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {!readOnly ? (
              <button type="button" onClick={() => setAddOpen(true)} className="card-btn bg-indigo-600 text-white hover:bg-indigo-700">
                <Plus size={16} />
                新增
              </button>
            ) : null}
            <button type="button" onClick={() => setViewOpen(true)} className="card-btn bg-slate-700 text-white hover:bg-slate-800">
              <Eye size={16} />
              查看明细
            </button>
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-3xl font-bold tabular-nums text-slate-700">{products.length}</div>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500">按 SKU 合并更新 · 币种从系统预留列表选取 · 单价变更将提示</p>
        </div>
      </div>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="新增产品" wide>
        <AddProductForm
          onSaved={() => setAddOpen(false)}
          onImportExcel={() => {
            setAddOpen(false)
            onImportExcel()
          }}
          onImportImage={() => {
            setAddOpen(false)
            onImportImage()
          }}
        />
      </Modal>

      <ProductViewModal open={viewOpen} onClose={() => setViewOpen(false)} />
    </>
  )
}

function ProductViewModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { products } = useWorkbench()
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<ProductSortKey>('sku')
  const [sortAsc, setSortAsc] = useState(true)

  const filtered = useMemo(() => {
    if (!search.trim()) return products
    const q = search.toLowerCase()
    return products.filter(
      (p) =>
        p.sku.toLowerCase().includes(q) ||
        p.productCode.toLowerCase().includes(q) ||
        p.supplierProductNo.toLowerCase().includes(q) ||
        p.productName.toLowerCase().includes(q) ||
        (p.category ?? '').toLowerCase().includes(q),
    )
  }, [products, search])

  const sorted = useMemo(
    () => [...filtered].sort((a, b) => compareProducts(a, b, sortKey, sortAsc)),
    [filtered, sortKey, sortAsc],
  )

  const toggleSort = (key: ProductSortKey) => {
    if (sortKey === key) setSortAsc(!sortAsc)
    else {
      setSortKey(key)
      setSortAsc(true)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="产品明细" wide>
      <div className="mb-4">
        <input
          type="search"
          placeholder="搜索 SKU / 产品编号 / 供应商编号 / 产品名称 / 分类..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </div>

      <ScrollableTable maxHeightClass="max-h-[60vh]">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 bg-slate-50 text-left text-slate-600 shadow-sm">
            <tr>
              <th className="px-3 py-2 font-medium">图片</th>
              {PRODUCT_COLUMNS.map(({ key, label }) => (
                <th
                  key={key}
                  className="cursor-pointer whitespace-nowrap px-3 py-2 font-medium hover:bg-slate-100"
                  onClick={() => toggleSort(key)}
                >
                  {label} {sortKey === key ? (sortAsc ? '↑' : '↓') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={10} className="py-12 text-center text-slate-400">
                  {products.length === 0 ? '暂无产品明细，请导入 Excel 或图片' : '无匹配结果'}
                </td>
              </tr>
            ) : (
              sorted.map((row) => (
                <tr key={row.id} className="border-t border-slate-100 hover:bg-slate-50/80">
                  <td className="px-3 py-2">
                    <ImagePreview
                      src={row.productImage}
                      alt={`${row.sku} ${row.productName}`}
                      size="md"
                    />
                  </td>
                  <td className="px-3 py-2 font-medium text-slate-800">{row.sku || '—'}</td>
                  <td className="px-3 py-2">{row.productCode || '—'}</td>
                  <td className="px-3 py-2">{row.supplierProductNo || '—'}</td>
                  <td className="max-w-[160px] truncate px-3 py-2" title={row.productName}>
                    {row.productName || '—'}
                  </td>
                  <td className="px-3 py-2 tabular-nums">
                    {row.unitPrice != null ? formatUnitPrice(row.unitPrice) : '—'}
                  </td>
                  <td className="px-3 py-2">{row.currency || '—'}</td>
                  <td className="px-3 py-2">{row.category || '—'}</td>
                  <td className="px-3 py-2">{row.unit || '—'}</td>
                  <td className="max-w-[120px] truncate px-3 py-2 text-slate-500" title={row.remark}>
                    {row.remark || '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </ScrollableTable>
      <p className="mt-3 text-xs text-slate-500">
        共 {sorted.length} 条{search ? ` / 总计 ${products.length} 条` : ''} · 点击表头可排序
      </p>
    </Modal>
  )
}
