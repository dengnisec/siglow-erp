/** 并行执行任务，限制并发数 */
export async function parallelMap<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  onProgress?: (done: number, total: number) => void,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let cursor = 0
  let done = 0

  async function worker() {
    while (cursor < items.length) {
      const i = cursor++
      results[i] = await fn(items[i], i)
      done++
      onProgress?.(done, items.length)
    }
  }

  const workers = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: workers }, () => worker()))
  return results
}

/** 节流：避免进度回调过于频繁触发渲染 */
export function throttle<T extends (...args: never[]) => void>(fn: T, ms: number): T {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let latestArgs: Parameters<T> | null = null

  return ((...args: Parameters<T>) => {
    latestArgs = args
    const now = Date.now()
    const remaining = ms - (now - last)

    if (remaining <= 0) {
      last = now
      fn(...args)
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now()
        timer = null
        if (latestArgs) fn(...latestArgs)
      }, remaining)
    }
  }) as T
}

export function fileToObjectUrl(file: File): string {
  return URL.createObjectURL(file)
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** 确认导入时将 blob URL 批量转为 data URL（并行） */
export async function blobUrlsToDataUrls(
  pairs: { blobUrl: string; file: File }[],
  concurrency = 12,
): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  await parallelMap(pairs, concurrency, async ({ blobUrl, file }) => {
    const dataUrl = await fileToDataUrl(file)
    result.set(blobUrl, dataUrl)
  })
  return result
}

export function revokeObjectUrls(urls: string[]) {
  for (const url of urls) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
}
