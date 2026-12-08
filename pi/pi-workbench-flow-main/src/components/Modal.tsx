import { GripHorizontal, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

interface ModalProps {
  open: boolean
  onClose?: () => void
  title: string
  children: ReactNode
  wide?: boolean
  extraWide?: boolean
}

interface ModalSize {
  width: number
  height: number
}

interface ModalPosition {
  x: number
  y: number
}

const MIN_WIDTH = 360
const MIN_HEIGHT = 240

function defaultModalSize(wide?: boolean, extraWide?: boolean): ModalSize {
  const vw = window.innerWidth
  const vh = window.innerHeight
  if (extraWide) {
    return { width: Math.min(vw * 0.98, 1536), height: Math.min(vh * 0.92, vh - 32) }
  }
  if (wide) {
    return { width: Math.min(vw * 0.92, 1152), height: Math.min(vh * 0.88, vh - 40) }
  }
  return { width: Math.min(vw * 0.9, 768), height: Math.min(vh * 0.82, 640) }
}

function clampSize(size: ModalSize): ModalSize {
  const maxW = window.innerWidth - 16
  const maxH = window.innerHeight - 16
  return {
    width: Math.max(MIN_WIDTH, Math.min(size.width, maxW)),
    height: Math.max(MIN_HEIGHT, Math.min(size.height, maxH)),
  }
}

function clampPosition(pos: ModalPosition, size: ModalSize): ModalPosition {
  const maxX = Math.max(8, window.innerWidth - size.width - 8)
  const maxY = Math.max(8, window.innerHeight - size.height - 8)
  return {
    x: Math.min(Math.max(8, pos.x), maxX),
    y: Math.min(Math.max(8, pos.y), maxY),
  }
}

function centerPosition(size: ModalSize): ModalPosition {
  return {
    x: Math.max(8, (window.innerWidth - size.width) / 2),
    y: Math.max(8, (window.innerHeight - size.height) / 2),
  }
}

type DragMode = 'move' | 'resize'

export function Modal({ open, onClose, title, children, wide, extraWide }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<ModalSize>(() => defaultModalSize(wide, extraWide))
  const [position, setPosition] = useState<ModalPosition>(() =>
    centerPosition(defaultModalSize(wide, extraWide)),
  )
  const dragRef = useRef<{
    mode: DragMode
    startX: number
    startY: number
    startPos: ModalPosition
    startSize: ModalSize
  } | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    const nextSize = clampSize(defaultModalSize(wide, extraWide))
    setSize(nextSize)
    setPosition(clampPosition(centerPosition(nextSize), nextSize))
  }, [open, wide, extraWide])

  useEffect(() => {
    if (!open) return

    const onResize = () => {
      setSize((prev) => {
        const next = clampSize(prev)
        setPosition((pos) => clampPosition(pos, next))
        return next
      })
    }

    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  const endDrag = useCallback(() => {
    dragRef.current = null
    document.body.style.removeProperty('user-select')
    document.body.style.removeProperty('cursor')
  }, [])

  useEffect(() => {
    if (!open) return

    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return

      if (drag.mode === 'move') {
        const dx = e.clientX - drag.startX
        const dy = e.clientY - drag.startY
        setPosition(
          clampPosition(
            { x: drag.startPos.x + dx, y: drag.startPos.y + dy },
            drag.startSize,
          ),
        )
        return
      }

      const dw = e.clientX - drag.startX
      const dh = e.clientY - drag.startY
      const nextSize = clampSize({
        width: drag.startSize.width + dw,
        height: drag.startSize.height + dh,
      })
      setSize(nextSize)
      setPosition(clampPosition(drag.startPos, nextSize))
    }

    const onPointerUp = () => endDrag()

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      endDrag()
    }
  }, [open, endDrag])

  const startDrag = (mode: DragMode, e: React.PointerEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startPos: position,
      startSize: size,
    }
    document.body.style.userSelect = 'none'
    document.body.style.cursor = mode === 'move' ? 'grabbing' : 'nwse-resize'
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40"
      onClick={onClose ? onClose : undefined}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="fixed flex flex-col overflow-hidden rounded-xl bg-white shadow-2xl ring-1 ring-black/5"
        style={{
          left: position.x,
          top: position.y,
          width: size.width,
          height: size.height,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 cursor-grab items-center justify-between border-b border-slate-200 bg-white px-6 py-4 active:cursor-grabbing"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return
            startDrag('move', e)
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <GripHorizontal size={16} className="shrink-0 text-slate-400" aria-hidden />
            <h3 className="truncate text-xl font-semibold text-slate-800">{title}</h3>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 rounded p-1 hover:bg-slate-100"
              aria-label="关闭"
            >
              <X size={20} />
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-6 text-base">{children}</div>

        <div
          className="absolute bottom-0 right-0 z-10 h-5 w-5 cursor-nwse-resize"
          title="拖动以调整大小"
          onPointerDown={(e) => startDrag('resize', e)}
        >
          <svg
            viewBox="0 0 16 16"
            className="h-full w-full text-slate-400"
            aria-hidden
          >
            <path d="M14 14L8 14L14 8Z" fill="currentColor" opacity="0.35" />
            <path d="M14 14L11 14L14 11Z" fill="currentColor" opacity="0.55" />
          </svg>
        </div>
      </div>
    </div>
  )
}
