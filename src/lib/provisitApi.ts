const API_URL = (import.meta.env.VITE_PROVISIT_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'https://provisit-api.ccds22431.workers.dev'

type ApiOptions = {
  token?: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
}

function requestId() {
  return globalThis.crypto?.randomUUID?.() ?? `pv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function networkError(error: unknown, id: string) {
  if (error instanceof Error && error.name === 'AbortError') {
    return new Error(`Le serveur Provisit met trop de temps à répondre. Réessayez (référence ${id}).`)
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return new Error('Connexion Internet indisponible. Vérifiez votre réseau puis réessayez.')
  }
  const detail = error instanceof Error ? error.message : ''
  return new Error(`Impossible de joindre le serveur Provisit. Vérifiez votre connexion ou réessayez dans quelques instants (référence ${id}).${detail && detail !== 'Failed to fetch' ? ` Détail : ${detail}` : ''}`)
}

async function fetchWithRecovery(url: string, init: RequestInit, retryRead = false): Promise<Response> {
  const id = requestId()
  const attempts = retryRead ? 2 : 1
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), 25000)
    try {
      const headers = new Headers(init.headers)
      headers.set('X-Request-ID', id)
      const response = await fetch(url, { ...init, headers, signal: controller.signal, cache: 'no-store' })
      if (retryRead && attempt + 1 < attempts && [502, 503, 504].includes(response.status)) {
        await response.body?.cancel()
        await new Promise(resolve => globalThis.setTimeout(resolve, 350))
        continue
      }
      return response
    } catch (error) {
      lastError = error
      if (attempt + 1 >= attempts) throw networkError(error, id)
      await new Promise(resolve => globalThis.setTimeout(resolve, 350))
    } finally {
      globalThis.clearTimeout(timeout)
    }
  }
  throw networkError(lastError, id)
}

async function responseData<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = typeof data.message === 'string' ? data.message :
      typeof data.error === 'string' ? data.error : `Erreur API Provisit (${response.status})`
    throw new Error(message)
  }
  return data as T
}

export async function provisitApi<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
  const response = await fetchWithRecovery(`${API_URL}${path}`, {
    method,
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {})
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
  }, method === 'GET')
  return responseData<T>(response)
}

export async function provisitUpload<T = any>(path: string, file: Blob, filename: string, fields: Record<string, string>, token: string): Promise<T> {
  const form = new FormData()
  form.append('file', file, filename)
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  const response = await fetchWithRecovery(`${API_URL}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form
  })
  return responseData<T>(response)
}

export async function provisitDownload(path: string, token: string): Promise<Blob> {
  const response = await fetchWithRecovery(`${API_URL}${path}`, {
    headers: { authorization: `Bearer ${token}` }
  }, true)
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(typeof data.error === 'string' ? data.error : `Erreur API Provisit (${response.status})`)
  }
  return response.blob()
}
