interface ReadOnlyBannerProps {
  visible: boolean
}

export function ReadOnlyBanner({ visible }: ReadOnlyBannerProps) {
  if (!visible) return null
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
      当前身份对此模块为<strong className="font-semibold">只读</strong>，可查看与导出，不可新增、导入或修改。
    </div>
  )
}
