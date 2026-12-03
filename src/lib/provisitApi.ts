const API_URL = (import.meta.env.VITE_PROVISIT_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'https://provisit-api.ccds22431.workers.dev'

export async function provisitApi<T = any>(path: string, options: {
  token?: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
} = {}): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {})
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = typeof data.message === 'string' ? data.message :
      typeof data.error === 'string' ? data.error : `Erreur API Provisit (${response.status})`
    throw new Error(message)
  }
  return data as T
}


export async function provisitUpload<T = any>(path: string, file: Blob, filename: string, fields: Record<string, string>, token: string): Promise<T> {
  const form = new FormData()
  form.append('file', file, filename)
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = typeof data.message === 'string' ? data.message :
      typeof data.error === 'string' ? data.error : `Erreur API Provisit (${response.status})`
    throw new Error(message)
  }
  return data as T
}

export async function provisitDownload(path: string, token: string): Promise<Blob> {
  const response = await fetch(`${API_URL}${path}`, {
    headers: { authorization: `Bearer ${token}` }
  })
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    throw new Error(typeof data.error === 'string' ? data.error : `Erreur API Provisit (${response.status})`)
  }
  return response.blob()
}
