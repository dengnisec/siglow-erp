import { useEffect, useState } from 'react'
import { X, ZoomIn } from 'lucide-react'
import { resolveImageDisplaySrc, findSharedImageForProduct } from '../lib/sharedImageClient'

interface ImagePreviewProps {
  src?: string
  sku?: string
  productCode?: string
  alt?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

const sizes = { sm: 'h-10 w-10', md: 'h-14 w-14', lg: 'h-24 w-24' }

export function ImagePreview({
  src,
  sku = '',
  productCode = '',
  alt = '产品图片',
  size = 'sm',
  className = '',
}: ImagePreviewProps) {
  const [previewOpen, setPreviewOpen] = useState(false)
  const [displaySrc, setDisplaySrc] = useState('')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (src) {
        const resolved = await resolveImageDisplaySrc(src)
        if (!cancelled) setDisplaySrc(resolved)
        return
      }
      const ref = await findSharedImageForProduct(sku, productCode)
      if (!ref) {
        if (!cancelled) setDisplaySrc('')
        return
      }
      const resolved = await resolveImageDisplaySrc(ref)
      if (!cancelled) setDisplaySrc(resolved)
    })()
    return () => {
      cancelled = true
    }
  }, [src, sku, productCode])

  if (!displaySrc) {
    return (
      <div
        className={`flex items-center justify-center rounded border border-dashed border-slate-200 bg-slate-50 text-[10px] text-slate-400 ${sizes[size]} ${className}`}
      >
        无图
      </div>
    )
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setPreviewOpen(true)}
        className={`group relative shrink-0 overflow-hidden rounded border border-slate-200 bg-white ${sizes[size]} ${className}`}
        title="点击查看大图"
      >
        <img src={displaySrc} alt={alt} className="h-full w-full object-cover" />
        <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/30">
          <ZoomIn size={16} className="text-white opacity-0 transition group-hover:opacity-100" />
        </span>
      </button>

      {previewOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPreviewOpen(false)}
        >
          <div className="relative max-h-[90vh] max-w-[90vw]" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewOpen(false)}
              className="absolute -right-2 -top-2 rounded-full bg-white p-1.5 shadow-lg hover:bg-slate-100"
            >
              <X size={18} />
            </button>
            <img src={src} alt={alt} className="max-h-[85vh] max-w-[85vw] rounded-lg object-contain shadow-2xl" />
            {alt && <p className="mt-2 text-center text-sm text-white/90">{alt}</p>}
          </div>
        </div>
      )}
    </>
  )
}
