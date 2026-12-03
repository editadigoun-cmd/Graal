import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'

export function useUnreadNotifications() {
  const { session } = useAuth()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!session) { setCount(0); return }
    let active = true
    const load = async () => {
      try {
        const token = localStorage.getItem('provisit_access_token')
        if (!token) return
        const result = await provisitApi<{ count: number }>('/api/vm/notifications/unread', { token })
        if (active) setCount(result.count ?? 0)
      } catch { /* Le compteur sera actualisé au prochain rafraîchissement. */ }
    }
    void load()
    const refresh = () => { void load() }
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    const interval = window.setInterval(refresh, 60000)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.clearInterval(interval)
    }
  }, [session])
  return count
}
