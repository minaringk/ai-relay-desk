import { normalizeError, normalizeThrown, parseErrorBody } from '../errors'
import type { ProviderError } from '../types'

export type FetchFn = typeof fetch

/** POST JSON. 성공 시 Response, 실패 시 정규화된 ProviderError를 반환 */
export async function postJson(
  fetchFn: FetchFn,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal
): Promise<{ res?: Response; error?: ProviderError }> {
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return { error: normalizeError(parseErrorBody(res.status, text, res.headers)) }
    }
    return { res }
  } catch (e) {
    return { error: normalizeThrown(e) }
  }
}

export async function getJson<T>(fetchFn: FetchFn, url: string, headers: Record<string, string>): Promise<T> {
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(15000) })
  const text = await res.text()
  if (!res.ok) {
    const err = normalizeError(parseErrorBody(res.status, text, res.headers))
    throw err
  }
  return JSON.parse(text) as T
}

export function trimSlash(u: string): string {
  return u.replace(/\/+$/, '')
}
