import { useAuth } from '@/features/auth/AuthProvider'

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

export function useProvisitApiToken() {
  const { session } = useAuth()
  return session?.access_token ?? ''
}
