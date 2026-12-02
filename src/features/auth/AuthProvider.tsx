import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { getOfflineSnapshot, saveOfflineSnapshot, clearOfflineSnapshots } from '@/lib/offlineCache'

type Profile = Database['public']['Tables']['profiles']['Row']
interface AuthState {
  session: Session | null
  profile: Profile | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<{ error: string | null }>
  signOut: () => Promise<void>
  refreshProfile: () => Promise<void>
}
const AuthContext = createContext<AuthState | null>(null)
const API_URL = (import.meta.env.VITE_PROVISIT_API_URL as string | undefined)?.replace(/\/$/, '') || 'https://provisit-api.ccds22431.workers.dev'
const TOKEN_KEY = 'provisit_access_token'

function makeSession(token: string, user: { id: string; email: string }, expiresAt?: string): Session {
  const expires = expiresAt ? Math.floor(new Date(expiresAt).getTime() / 1000) : Math.floor(Date.now() / 1000) + 86400
  return {
    access_token: token, token_type: 'bearer', expires_in: Math.max(0, expires - Math.floor(Date.now() / 1000)),
    expires_at: expires, refresh_token: '', user: { id: user.id, email: user.email } as Session['user']
  } as Session
}

async function api(path: string, token?: string, body?: unknown) {
  const response = await fetch(`${API_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(typeof data.message === 'string' ? data.message : data.error || 'Connexion impossible.')
  return data
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  async function loadProfile(token: string, userId: string) {
    if (!navigator.onLine) {
      const cached = await getOfflineSnapshot<Profile>(userId, 'profile')
      setProfile(cached?.data ?? null)
      return
    }
    const data = await api('/api/auth/me', token)
    const next = data.profile as Profile
    if (!next?.actif) {
      localStorage.removeItem(TOKEN_KEY)
      setSession(null); setProfile(null)
      return
    }
    setProfile(next)
    await saveOfflineSnapshot(userId, 'profile', next)
  }

  useEffect(() => {
    let active = true
    const token = localStorage.getItem(TOKEN_KEY)
    if (!token) { setLoading(false); return }
    api('/api/auth/me', token).then(async data => {
      if (!active) return
      const nextSession = makeSession(token, data.user)
      setSession(nextSession)
      const nextProfile = data.profile as Profile
      if (!nextProfile?.actif) {
        localStorage.removeItem(TOKEN_KEY); setSession(null); setProfile(null)
      } else {
        setProfile(nextProfile)
        await saveOfflineSnapshot(data.user.id, 'profile', nextProfile)
      }
    }).catch(async () => {
      if (!active) return
      localStorage.removeItem(TOKEN_KEY)
      setSession(null); setProfile(null)
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  async function signIn(email: string, password: string) {
    try {
      const data = await api('/api/auth/login', undefined, { email, password })
      localStorage.setItem(TOKEN_KEY, data.access_token)
      setSession(makeSession(data.access_token, data.user, data.expires_at))
      setProfile(data.profile as Profile)
      await saveOfflineSnapshot(data.user.id, 'profile', data.profile)
      return { error: null }
    } catch (error) {
      return { error: error instanceof Error ? traduireErreur(error.message) : 'Connexion impossible.' }
    }
  }

  async function signOut() {
    const userId = session?.user.id
    const token = localStorage.getItem(TOKEN_KEY)
    try { if (token) await api('/api/auth/logout', token, {}) } catch { /* local logout remains available */ }
    localStorage.removeItem(TOKEN_KEY)
    setSession(null); setProfile(null)
    if (userId) await clearOfflineSnapshots(userId)
  }

  async function refreshProfile() {
    const token = localStorage.getItem(TOKEN_KEY)
    if (session && token) {
      try { await loadProfile(token, session.user.id) }
      catch { /* keep the last known profile; API availability may be temporary */ }
    }
  }

  return <AuthContext.Provider value={{ session, profile, loading, signIn, signOut, refreshProfile }}>{children}</AuthContext.Provider>
}

function traduireErreur(message: string) {
  if (message.includes('invalid_credentials') || message.includes('Invalid login credentials')) return 'Email ou mot de passe incorrect.'
  if (message.includes('too_many_attempts')) return 'Trop de tentatives. Réessayez dans quelques minutes.'
  if (message.includes('account_unavailable')) return 'Compte désactivé. Contactez votre administrateur.'
  return message || 'Connexion impossible. Vérifiez votre connexion internet.'
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth doit être utilisé à l’intérieur de <AuthProvider>')
  return ctx
}
