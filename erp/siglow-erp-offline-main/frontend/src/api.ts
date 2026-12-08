const API = '/api/v1'

let pendingApiRequests = 0
let forceFreshUntil = 0
const GET_CACHE_TTL_MS = 120_000
const GET_CACHE_STALE_MS = 24 * 60 * 60 * 1000
const SESSION_CACHE_PREFIX = 'siglow:api-cache:v3:'
const SESSION_CACHE_INDEX = `${SESSION_CACHE_PREFIX}index`
const FORCE_FRESH_KEY = 'siglow:api-force-fresh-until'
const MAX_SESSION_ENTRIES = 160
const MAX_SESSION_VALUE_CHARS = 350_000
const pendingReads = new Set<AbortController>()

type CacheEntry = { value: unknown; expiresAt: number; staleUntil: number; storedAt: number }
export type ApiRequestInit = RequestInit & { activity?: 'foreground' | 'silent' }

const getCache = new Map<string, CacheEntry>()
const getInFlight = new Map<string, Promise<unknown>>()

export function cancelPendingReads() {
  for (const controller of pendingReads) controller.abort()
  pendingReads.clear()
}

function publishApiActivity() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('siglow:api-activity', { detail: { pending: pendingApiRequests } }))
}

function beginApiRequest() { pendingApiRequests += 1; publishApiActivity() }
function endApiRequest() { pendingApiRequests = Math.max(0, pendingApiRequests - 1); publishApiActivity() }

function hash(value: string) {
  let result = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return (result >>> 0).toString(36)
}

function cacheId(cacheKey: string) { return `${SESSION_CACHE_PREFIX}${hash(cacheKey)}` }

function sessionIndex() {
  if (typeof window === 'undefined') return [] as string[]
  try {
    const value = JSON.parse(sessionStorage.getItem(SESSION_CACHE_INDEX) || '[]')
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
  } catch { return [] }
}

function touchSessionKey(key: string) {
  if (typeof window === 'undefined') return
  const keys = sessionIndex().filter(item => item !== key)
  keys.push(key)
  while (keys.length > MAX_SESSION_ENTRIES) {
    const removed = keys.shift()
    if (removed) sessionStorage.removeItem(removed)
  }
  sessionStorage.setItem(SESSION_CACHE_INDEX, JSON.stringify(keys))
}

function readSessionCache(cacheKey: string): CacheEntry | null {
  if (typeof window === 'undefined') return null
  const key = cacheId(cacheKey)
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null') as (CacheEntry & { cacheKey?: string }) | null
    if (!stored || stored.cacheKey !== cacheKey || stored.staleUntil <= Date.now()) {
      sessionStorage.removeItem(key)
      return null
    }
    touchSessionKey(key)
    const entry: CacheEntry = { value: stored.value, expiresAt: stored.expiresAt, staleUntil: stored.staleUntil, storedAt: stored.storedAt }
    getCache.set(cacheKey, entry)
    return entry
  } catch {
    sessionStorage.removeItem(key)
    return null
  }
}

export function peekApiCache<T>(path: string, token: string): T | null {
  if (!token) return null
  const cacheKey = `${hash(token)}|${path}`
  const cached = getCache.get(cacheKey) || readSessionCache(cacheKey)
  if (!cached || cached.staleUntil <= Date.now()) return null
  return cached.value as T
}

function writeSessionCache(cacheKey: string, entry: CacheEntry) {
  if (typeof window === 'undefined') return
  const key = cacheId(cacheKey)
  try {
    const serialized = JSON.stringify({ cacheKey, ...entry })
    if (serialized.length > MAX_SESSION_VALUE_CHARS) return
    sessionStorage.setItem(key, serialized)
    touchSessionKey(key)
  } catch {
    const keys = sessionIndex()
    const removeCount = Math.ceil(keys.length / 3)
    for (const oldKey of keys.slice(0, removeCount)) sessionStorage.removeItem(oldKey)
    sessionStorage.setItem(SESSION_CACHE_INDEX, JSON.stringify(keys.slice(removeCount)))
  }
}

function storeCache(cacheKey: string, value: unknown) {
  const now = Date.now()
  const entry: CacheEntry = { value, storedAt: now, expiresAt: now + GET_CACHE_TTL_MS, staleUntil: now + GET_CACHE_STALE_MS }
  getCache.set(cacheKey, entry)
  writeSessionCache(cacheKey, entry)
}

function pathScope(path: string) {
  return path.split('?')[0].split('/').filter(Boolean)[0] || ''
}

function removeSessionCacheWhere(predicate: (cacheKey: string) => boolean) {
  if (typeof window === 'undefined') return
  const retained: string[] = []
  for (const key of sessionIndex()) {
    try {
      const stored = JSON.parse(sessionStorage.getItem(key) || 'null') as { cacheKey?: string } | null
      if (stored?.cacheKey && predicate(stored.cacheKey)) sessionStorage.removeItem(key)
      else retained.push(key)
    } catch {
      sessionStorage.removeItem(key)
    }
  }
  sessionStorage.setItem(SESSION_CACHE_INDEX, JSON.stringify(retained))
}

function invalidateRelatedCache(path: string, token: string) {
  const scope = pathScope(path)
  const tokenPrefix = `${hash(token)}|`
  const sharedScopes = new Set([scope, 'dashboard', 'reports', 'alerts', 'audit-logs'])
  const matches = (cacheKey: string) => {
    if (!cacheKey.startsWith(tokenPrefix)) return false
    const cachedPath = cacheKey.slice(tokenPrefix.length)
    return sharedScopes.has(pathScope(cachedPath))
  }
  for (const key of [...getCache.keys()]) if (matches(key)) getCache.delete(key)
  removeSessionCacheWhere(matches)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('siglow:data-mutated', { detail: { path, scope } }))
  }
}

function clearSessionApiCache() {
  if (typeof window === 'undefined') return
  for (const key of sessionIndex()) sessionStorage.removeItem(key)
  sessionStorage.removeItem(SESSION_CACHE_INDEX)
}

export type Page<T> = { count: number; results: T[]; next?: string | null; previous?: string | null }

export async function login(username: string, password: string) {
  const response = await fetch(`${API}/auth/token/`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({username, password}) })
  if (!response.ok) throw new Error('用户名或密码错误')
  return (await response.json()).token as string
}

export function forceApiRefresh(durationMs = 5_000) {
  forceFreshUntil = Date.now() + durationMs
  if (typeof window !== 'undefined') sessionStorage.setItem(FORCE_FRESH_KEY, String(forceFreshUntil))
}

export async function api<T>(path: string, token: string, options: ApiRequestInit = {}): Promise<T> {
  const { activity, ...requestOptions } = options
  const method = String(requestOptions.method || 'GET').toUpperCase()
  const cacheable = method === 'GET' && !requestOptions.body
  // Read requests populate the retained route/session cache in the background.
  // They must not trigger a global loading state because hidden retained pages,
  // dropdown reference data and stale-while-revalidate traffic are not activity
  // of the page the user is currently looking at.
  const effectiveActivity = activity ?? (cacheable ? 'silent' : 'foreground')
  const cacheKey = `${hash(token)}|${path}`
  const sharedForceFreshUntil = typeof window === 'undefined' ? 0 : Number(sessionStorage.getItem(FORCE_FRESH_KEY) || 0)
  const bypassCache = requestOptions.cache === 'reload' || requestOptions.cache === 'no-store' || Date.now() < Math.max(forceFreshUntil, sharedForceFreshUntil)

  const request = async (trackActivity = true): Promise<T> => {
    const controller = method === 'GET' && !requestOptions.signal ? new AbortController() : null
    if (controller) pendingReads.add(controller)
    if (trackActivity) beginApiRequest()
    try {
      const headers: Record<string,string> = {Authorization: `Token ${token}`, ...((requestOptions.headers || {}) as Record<string,string>)}
      if (requestOptions.body && !(requestOptions.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
      const response = await fetch(`${API}${path}`, {
        ...requestOptions,
        headers,
        cache: bypassCache ? 'no-store' : requestOptions.cache,
        signal: requestOptions.signal || controller?.signal,
      })
      if (!response.ok) {
        const detail = await response.json().catch(()=>({detail:`请求失败 (${response.status})`}))
        if (typeof detail.detail === 'string') throw new Error(detail.detail)
        if (typeof detail.last_sync_message === 'string' && detail.last_sync_message) throw new Error(detail.last_sync_message)
        const validationMessage = Object.values(detail).flatMap(value=>Array.isArray(value)?value:[value]).find(value=>typeof value==='string')
        throw new Error(typeof validationMessage==='string'?validationMessage:`请求失败 (${response.status})`)
      }
      const value = response.status === 204 ? undefined as T : await response.json() as T
      if (cacheable) storeCache(cacheKey, value)
      else invalidateRelatedCache(path, token)
      return value
    } catch (error) {
      throw error
    } finally {
      if (controller) pendingReads.delete(controller)
      if (trackActivity) endApiRequest()
    }
  }

  if (!cacheable) return request(effectiveActivity !== 'silent')
  if (!bypassCache) {
    const cached = getCache.get(cacheKey) || readSessionCache(cacheKey)
    if (cached && cached.staleUntil > Date.now()) {
      if (cached.expiresAt <= Date.now() && !getInFlight.has(cacheKey)) {
        const refresh = request(false)
        getInFlight.set(cacheKey, refresh)
        void refresh.catch(() => undefined).finally(() => getInFlight.delete(cacheKey))
      }
      return cached.value as T
    }
    const pending = getInFlight.get(cacheKey)
    if (pending) return pending as Promise<T>
  }

  const pending = request(effectiveActivity !== 'silent')
  getInFlight.set(cacheKey, pending)
  try { return await pending } finally { getInFlight.delete(cacheKey) }
}

export function prefetchApi<T>(path: string, token: string) {
  return api<T>(path, token, { activity: 'silent' })
}

export function clearApiCache() { getCache.clear(); clearSessionApiCache() }

export async function all<T>(path:string, token:string){
  const requestedPageSize=200
  const pagePath=(page:number)=>{
    const [pathname,query='']=path.split('?',2)
    const params=new URLSearchParams(query)
    if(!params.has('page_size'))params.set('page_size',String(requestedPageSize))
    if(page>1)params.set('page',String(page))
    return `${pathname}?${params.toString()}`
  }
  const first=await api<Page<T>|T[]>(pagePath(1),token)
  if(Array.isArray(first))return first
  const actualPageSize=first.results.length
  if(first.count>0&&actualPageSize===0)throw new Error('分页接口返回空结果，无法继续读取完整数据。')
  const pages=actualPageSize?Math.ceil(first.count/actualPageSize):1
  if(pages<=1)return first.results
  // Bound fan-out so a large master table cannot monopolize the API worker pool.
  const rest:Page<T>[]=[]
  const pageNumbers=Array.from({length:pages-1},(_,index)=>index+2)
  for(let index=0;index<pageNumbers.length;index+=6){
    const batch=await Promise.all(pageNumbers.slice(index,index+6).map(page=>api<Page<T>>(pagePath(page),token)))
    rest.push(...batch)
  }
  return [...first.results,...rest.flatMap(result=>result.results)]
}
