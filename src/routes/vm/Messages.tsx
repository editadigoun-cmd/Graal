import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Card } from '@/components/ui/Card'
import { Avatar } from '@/components/ui/Avatar'
import { Skeleton } from '@/components/ui/Skeleton'
import { IconChat, IconUsers } from '@/components/ui/icons'
import { useAuth } from '@/features/auth/AuthProvider'
import { provisitApi } from '@/lib/provisitApi'
import dayjs from 'dayjs'
import { BENIN_TZ, nowBenin } from '@/lib/time'

interface ConvSummary {
  id: string
  nom: string | null
  type: string
  dernierMessage: string | null
  dernierAt: string | null
  autreNom: string
  nonLus: number
  noms: Record<string, string>
}

function formatDernierMessage(value: string | null) {
  if (!value) return ''
  const date = dayjs(value).tz(BENIN_TZ)
  if (!date.isValid()) return ''
  const aujourdHui = nowBenin()
  if (date.isSame(aujourdHui, 'day')) return `Aujourd’hui ${date.format('HH:mm')}`
  if (date.isSame(aujourdHui.subtract(1, 'day'), 'day')) return `Hier ${date.format('HH:mm')}`
  if (date.year() === aujourdHui.year()) return date.format('D MMMM HH:mm')
  return date.format('D MMMM YYYY [à] HH:mm')
}

function apercuMessage(type: string, contenu: string | null) {
  if (type === 'image') return '📷 Photo'
  if (type === 'audio') return '🎤 Message vocal'
  if (type === 'fichier') return `📎 ${contenu ?? 'Fichier'}`
  return contenu ?? ''
}

export default function Messages() {
  const { session, profile } = useAuth()
  const base = profile?.role === 'vm' ? '/app/messages' : '/admin/messages'
  const [convs, setConvs] = useState<ConvSummary[]>([])
  const [loading, setLoading] = useState(true)

  function trier(liste: ConvSummary[]): ConvSummary[] {
    return [...liste].sort((a, b) => {
      const forumA = a.type !== 'DIRECT' ? 1 : 0
      const forumB = b.type !== 'DIRECT' ? 1 : 0
      if (forumA !== forumB) return forumB - forumA
      return dayjs(b.dernierAt).diff(dayjs(a.dernierAt))
    })
  }

  useEffect(() => {
    if (!session?.access_token) return
    let active=true
    const load=async()=>{
      try{
        const data=await provisitApi<{conversations:ConvSummary[]}>('/api/messaging',{token:session.access_token})
        if(active)setConvs(trier(data.conversations??[]))
      }catch(error){console.error(error)}
      finally{if(active)setLoading(false)}
    }
    void load()
    const poll=globalThis.setInterval(()=>{void load()},15000)
    return()=>{active=false;globalThis.clearInterval(poll)}
  },[session?.access_token,profile?.role])

  return (
    <div className="space-y-6 mt-2 pb-4">
      <h1 className="text-lg font-bold text-ink-800 font-display">Messages</h1>

      {loading && Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20" />)}

      {!loading && convs.length === 0 && (
        <Card className="flex flex-col items-center py-12 text-center">
          <IconChat className="h-8 w-8 text-ink-300" />
          <p className="mt-3 text-sm font-semibold text-ink-500">Aucune conversation</p>
        </Card>
      )}

      {convs.map((c) => (
        <Link key={c.id} to={`${base}/${c.id}`}>
          <Card className="flex items-center gap-4 py-5">
            {c.type !== 'DIRECT' ? (
              <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-royal-100 text-royal-600">
                <IconUsers className="h-5 w-5" />
              </div>
            ) : (
              <Avatar name={c.autreNom} size={48} />
            )}
            <div className="min-w-0 flex-1">
              <p className={`text-sm truncate ${c.nonLus > 0 ? 'font-bold text-ink-900' : 'font-semibold text-ink-800'}`}>{c.autreNom}</p>
              <p className={`mt-0.5 text-xs truncate ${c.nonLus > 0 ? 'font-semibold text-ink-700' : 'text-ink-400'}`}>{c.dernierMessage ?? 'Nouvelle conversation'}</p>
            </div>
            <div className="flex flex-shrink-0 flex-col items-end gap-1.5">
              {c.dernierAt && <span className={`text-[10px] ${c.nonLus > 0 ? 'font-bold text-emerald-600' : 'text-ink-300'}`}>{formatDernierMessage(c.dernierAt)}</span>}
              {c.nonLus > 0 && (
                <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[10px] font-bold text-white">
                  {c.nonLus > 99 ? '99+' : c.nonLus}
                </span>
              )}
            </div>
          </Card>
        </Link>
      ))}
    </div>
  )
}
