import { useEffect, useRef, useState } from 'react'
import type { ReactNode, KeyboardEvent } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/features/auth/AuthProvider'
import { IconSparkles, IconSend, IconPlus, IconX } from '@/components/ui/icons'

type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  created_at?: string
  metadata?: Record<string, any>
  status?: string
}
type Conversation = { id: string; title: string; updated_at: string }

const AI_URL = import.meta.env.VITE_GRAAL_SALES_AI_URL || 'https://graal-sales-ai.ccds22431.workers.dev'
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || ''
const db = supabase as any

const sourceLabels: Record<string, string> = {
  ventes_hebdomadaires: 'Ventes',
  objectifs_hebdomadaires_produits: 'Objectifs hebdomadaires',
  produits_pilotage: 'Produits / PGHT',
  produits: 'Catalogue',
  grossistes: 'Grossistes',
  laboratoires: 'Laboratoires',
  equipes: 'Équipes',
  imports_ventes_ia: 'Imports'
}

function inlineMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i} className="rounded bg-ink-100 px-1 py-0.5 text-[0.92em]">{part.slice(1, -1)}</code>
    if (part.startsWith('*') && part.endsWith('*')) return <em key={i}>{part.slice(1, -1)}</em>
    return part
  })
}

function parseTableRow(line: string) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function MarkdownContent({ content }: { content: string }) {
  const lines = String(content || '').split(/\r?\n/)
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i].trim()
    if (!line) { i++; continue }
    if (line.startsWith('|')) {
      const tableLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) tableLines.push(lines[i++].trim())
      const parsed = tableLines.map(parseTableRow)
      const hasSeparator = parsed.length > 1 && parsed[1].every(cell => /^:?-{3,}:?$/.test(cell.replace(/\s/g, '')))
      const head = hasSeparator ? parsed[0] : null
      const body = hasSeparator ? parsed.slice(2) : parsed
      blocks.push(
        <div key={blocks.length} className="my-2 overflow-x-auto rounded-xl border border-ink-100">
          <table className="min-w-full text-left text-xs">
            {head && <thead className="bg-ink-50"><tr>{head.map((cell, j) => <th key={j} className="px-3 py-2 font-bold text-ink-600">{inlineMarkdown(cell)}</th>)}</tr></thead>}
            <tbody>{body.map((row, r) => <tr key={r} className="border-t border-ink-50">{row.map((cell, j) => <td key={j} className="px-3 py-2 text-ink-600">{inlineMarkdown(cell)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )
      continue
    }
    if (/^#{1,3}\s/.test(line)) {
      const level = Math.min(3, line.match(/^#+/)?.[0].length || 2)
      const text = line.replace(/^#{1,3}\s+/, '')
      blocks.push(level === 1 ? <h2 key={blocks.length} className="mt-3 text-base font-extrabold text-ink-800">{inlineMarkdown(text)}</h2> : <h3 key={blocks.length} className="mt-2 text-sm font-bold text-ink-800">{inlineMarkdown(text)}</h3>)
      i++
      continue
    }
    if (/^[-*]\s/.test(line) || /^\d+\.\s/.test(line)) {
      const ordered = /^\d+\.\s/.test(line)
      const items: string[] = []
      while (i < lines.length && (/^[-*]\s/.test(lines[i].trim()) || /^\d+\.\s/.test(lines[i].trim()))) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, ''))
        i++
      }
      const List = ordered ? 'ol' : 'ul'
      blocks.push(<List key={blocks.length} className={ordered ? 'my-2 list-decimal space-y-1 pl-5' : 'my-2 list-disc space-y-1 pl-5'}>{items.map((item, j) => <li key={j}>{inlineMarkdown(item)}</li>)}</List>)
      continue
    }
    const paragraph: string[] = []
    while (i < lines.length && lines[i].trim() && !lines[i].trim().startsWith('|') && !/^#{1,3}\s/.test(lines[i].trim()) && !/^[-*]\s/.test(lines[i].trim()) && !/^\d+\.\s/.test(lines[i].trim())) {
      paragraph.push(lines[i].trim())
      i++
    }
    blocks.push(<p key={blocks.length} className="my-1.5 leading-relaxed">{paragraph.map(inlineMarkdown).reduce((a, b) => [...a, ' ', b], [] as React.ReactNode[])}</p>)
  }
  return <div className="text-sm text-ink-700">{blocks}</div>
}


async function readZipEntry(buffer: ArrayBuffer, wanted: string): Promise<string> {
  const view = new DataView(buffer)
  let end = -1
  for (let i = view.byteLength - 22; i >= Math.max(0, view.byteLength - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break }
  }
  if (end < 0) throw new Error('Fichier Excel invalide.')
  const count = view.getUint16(end + 10, true)
  const centralOffset = view.getUint32(end + 16, true)
  let cursor = centralOffset
  for (let i = 0; i < count; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const name = new TextDecoder().decode(new Uint8Array(buffer, cursor + 46, nameLength))
    if (name === wanted) {
      const localName = view.getUint16(localOffset + 26, true)
      const localExtra = view.getUint16(localOffset + 28, true)
      const start = localOffset + 30 + localName + localExtra
      const bytes = new Uint8Array(buffer, start, compressedSize)
      if (method === 0) return new TextDecoder().decode(bytes)
      if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('Compression Excel non prise en charge par ce navigateur.')
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat))
      return await new Response(stream).text()
    }
    cursor += 46 + nameLength + extraLength + commentLength
  }
  throw new Error('Feuille Excel introuvable : ' + wanted)
}
async function parseExcelWorkbook(file: File): Promise<{ sheetName: string; rows: string[][] }> {
  if (file.size > 12 * 1024 * 1024) throw new Error('Le classeur dépasse la limite de 12 Mo.')
  const buffer = await file.arrayBuffer()
  const stringsXml = await readZipEntry(buffer, 'xl/sharedStrings.xml').catch(() => '')
  const shared = stringsXml ? Array.from(new DOMParser().parseFromString(stringsXml, 'application/xml').getElementsByTagName('si')).map(si => Array.from(si.getElementsByTagName('t')).map(t => t.textContent || '').join('')) : []
  const sheetXml = await readZipEntry(buffer, 'xl/worksheets/sheet1.xml')
  const doc = new DOMParser().parseFromString(sheetXml, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error('La première feuille Excel est illisible.')
  const columnIndex = (reference: string) => {
    const letters = (reference.match(/[A-Z]+/i)?.[0] || 'A').toUpperCase()
    let index = 0
    for (const char of letters) index = index * 26 + char.charCodeAt(0) - 64
    return index - 1
  }
  const rows = Array.from(doc.getElementsByTagName('row')).map(row => {
    const values: string[] = []
    Array.from(row.children).filter(cell => cell.tagName.endsWith('}c') || cell.tagName === 'c').forEach(cell => {
      const index = columnIndex(cell.getAttribute('r') || 'A1')
      const type = cell.getAttribute('t')
      let value = ''
      if (type === 'inlineStr') value = Array.from(cell.getElementsByTagName('t')).map(t => t.textContent || '').join('')
      else {
        const raw = cell.getElementsByTagName('v')[0]?.textContent || ''
        value = type === 's' ? (shared[Number(raw)] || '') : raw
      }
      values[index] = value
    })
    return values
  })
  if (!rows.length) throw new Error('Aucune ligne exploitable dans la première feuille.')
  return { sheetName: 'Première feuille', rows }
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10)
}

function parseSseFrame(frame: string) {
  let event = 'message'
  const data: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trim())
  }
  if (!data.length) return null
  try { return { event, payload: JSON.parse(data.join('\n')) } } catch { return null }
}

export default function AssistantChatVentes({ pagePath = '/admin/pilotage-ventes' }: { pagePath?: string }) {
  const { session } = useAuth()
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [conversationId, setConversationId] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [message, setMessage] = useState('')
  const [loadingConversations, setLoadingConversations] = useState(true)
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [usage, setUsage] = useState<{requests: number; reserved: number; actual: number} | null>(null)
  const [usageLoading, setUsageLoading] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importId, setImportId] = useState('')
  const [importPreview, setImportPreview] = useState<any>(null)
  const [importNotice, setImportNotice] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  async function createConversation() {
    if (!session?.user?.id) return
    const { data, error: createError } = await db.from('sales_ai_conversations')
      .insert({ owner_id: session.user.id, title: 'Nouvelle conversation' })
      .select('id,title,updated_at').single()
    if (createError || !data) {
      setError(createError?.message || 'Impossible de créer une conversation.')
      return
    }
    setConversations(prev => [data, ...prev])
    setConversationId(data.id)
    setMessages([])
    setError('')
  }

  async function loadConversations() {
    if (!session?.user?.id) return
    setLoadingConversations(true)
    const { data, error: loadError } = await db.from('sales_ai_conversations')
      .select('id,title,updated_at')
      .eq('owner_id', session.user.id)
      .order('updated_at', { ascending: false })
      .limit(20)
    if (loadError) {
      setError(loadError.message)
      setLoadingConversations(false)
      return
    }
    const list = (data || []) as Conversation[]
    setConversations(list)
    if (!conversationId || !list.some(c => c.id === conversationId)) {
      if (list[0]) setConversationId(list[0].id)
      else await createConversation()
    }
    setLoadingConversations(false)
  }

  async function loadMessages(id: string) {
    setLoadingMessages(true)
    const { data, error: loadError } = await db.from('sales_ai_messages')
      .select('id,role,content,created_at,metadata')
      .eq('conversation_id', id)
      .order('created_at', { ascending: true })
      .limit(100)
    if (loadError) {
      setError(loadError.message)
      setMessages([])
    } else {
      setMessages((data || []) as ChatMessage[])
    }
    setLoadingMessages(false)
  }

  async function loadUsage() {
    if (!session?.user?.id) return
    setUsageLoading(true)
    const { data, error: usageError } = await db.from('sales_ai_usage_reservations')
      .select('reserved_neurons,actual_neurons,status')
      .eq('user_id', session.user.id)
      .eq('usage_day', todayUTC())
    if (!usageError && data) {
      setUsage({
        requests: data.length,
        reserved: data.reduce((sum: number, row: any) => sum + Number(row.reserved_neurons || 0), 0),
        actual: data.reduce((sum: number, row: any) => sum + Number(row.actual_neurons || 0), 0)
      })
    }
    setUsageLoading(false)
  }

  useEffect(() => { loadConversations(); loadUsage() }, [session?.user?.id])
  useEffect(() => { if (conversationId) loadMessages(conversationId) }, [conversationId])
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }) }, [messages, status])

  async function selectConversation(id: string) {
    if (sending) return
    setConversationId(id)
    setError('')
  }

  async function deleteConversation() {
    if (!conversationId || sending || !window.confirm('Supprimer cette conversation et son historique ?')) return
    const { error: deleteError } = await db.from('sales_ai_conversations').delete().eq('id', conversationId).eq('owner_id', session?.user?.id)
    if (deleteError) { setError(deleteError.message); return }
    const rest = conversations.filter(c => c.id !== conversationId)
    setConversations(rest)
    setConversationId('')
    setMessages([])
    if (rest[0]) setConversationId(rest[0].id)
    else await createConversation()
  }

  async function sendMessage(text = message) {
    const content = text.trim()
    if (!content || sending || !conversationId || !session?.user?.id) return
    const accessToken = session?.access_token
    if (!accessToken || !SUPABASE_KEY) {
      setError('Session ou clé Supabase indisponible. Reconnectez-vous.')
      return
    }
    const userId = crypto.randomUUID()
    const assistantId = crypto.randomUUID()
    setError('')
    setMessage('')
    setSending(true)
    setStatus('Connexion à l’agent…')
    setMessages(prev => [...prev, { id: userId, role: 'user', content }, { id: assistantId, role: 'assistant', content: '', status: 'Connexion à l’agent…' }])
    try {
      const response = await fetch(AI_URL + '/api/chat', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + accessToken,
          apikey: SUPABASE_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ conversation_id: conversationId, message: content, page_context: { path: pagePath, title: pagePath.split('/').filter(Boolean).at(-1) || 'Accueil', module: pagePath.includes('vente') ? 'ventes' : pagePath.includes('portefeuille') ? 'portefeuilles' : pagePath.includes('programme') ? 'programmes' : pagePath.includes('tournee') ? 'tournees' : pagePath.includes('visite') ? 'visites' : pagePath.includes('equipe') ? 'equipes' : 'provisit' } })
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data?.error || 'L’agent IA est indisponible.')
      }
      if (!response.body) throw new Error('Flux de réponse indisponible.')
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let assistantText = ''
      let donePayload: any = null
      let streamError = ''
      const dispatch = (frame: string) => {
        const parsed = parseSseFrame(frame)
        if (!parsed) return
        if (parsed.event === 'status') {
          const next = String(parsed.payload?.message || '')
          setStatus(next)
          setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, status: next } : m))
        } else if (parsed.event === 'token') {
          const token = String(parsed.payload?.text || '')
          assistantText += token
          setStatus('')
          setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: assistantText, status: '' } : m))
        } else if (parsed.event === 'done') {
          donePayload = parsed.payload
        } else if (parsed.event === 'error') {
          streamError = String(parsed.payload?.message || 'L’analyse a échoué.')
        }
      }
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          dispatch(frame)
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) dispatch(buffer)
      if (streamError) throw new Error(streamError)
      if (!assistantText) assistantText = 'Réponse terminée.'
      setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: assistantText, status: '', metadata: donePayload || {} } : m))
      await Promise.all([loadMessages(conversationId), loadUsage(), loadConversations()])
    } catch (sendError: any) {
      const textError = sendError?.message || 'Une erreur est survenue.'
      setError(textError)
      setStatus('')
      setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: textError, status: '', metadata: { error: true } } : m))
    } finally {
      setSending(false)
      setStatus('')
      inputRef.current?.focus()
    }
  }


  async function handlePortfolioFile(file?: File) {
    if (!file || !session?.user?.id) return
    setImportBusy(true); setImportNotice('Lecture du classeur…'); setImportPreview(null); setImportId('')
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error('Pour le moment, sélectionne un classeur Excel .xlsx.')
      const workbook = await parseExcelWorkbook(file)
      const sample = workbook.rows.slice(0, 25).map(row => row.slice(0, 50).map(value => String(value ?? '').slice(0, 180)))
      setImportNotice('L’IA analyse la structure du classeur…')
      const analysisResponse = await fetch(AI_URL + '/api/analyze-portfolio', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + session.access_token, apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sheet_name: workbook.sheetName, rows: sample })
      })
      const analysis = await analysisResponse.json().catch(() => ({}))
      if (!analysisResponse.ok) throw new Error(analysis?.error || 'L’analyse IA du classeur a échoué.')
      if (analysis.needs_clarification || !Number.isInteger(analysis.mapping?.nom)) {
        throw new Error('L’IA a lu le fichier, mais la colonne du nom du client reste ambiguë. ' + (analysis.explanation || 'Vérifie les intitulés de colonnes.'))
      }
      const headerIndex = Number(analysis.header_row) - 1
      const mapping = analysis.mapping as Record<string, number>
      const allowedFields = ['nom','centre','specialite','potentiel','secteur','contacts','observations','jour_heure_habituel','frequence_visite_mensuelle','actif']
      const rows = workbook.rows.slice(headerIndex + 1).filter(row => row.some(value => String(value ?? '').trim())).map(row => {
        const item: Record<string, string> = {}
        allowedFields.forEach(field => {
          const column = mapping[field]
          if (Number.isInteger(column) && row[column] !== undefined && String(row[column]).trim() !== '') item[field] = String(row[column]).trim()
        })
        return item
      }).filter(item => item.nom)
      if (!rows.length) throw new Error('L’IA a identifié les colonnes, mais aucune ligne client exploitable n’a été trouvée.')
      setImportNotice('Analyse IA terminée : ' + analysis.explanation + ' Préparation de ' + rows.length + ' lignes…')
      const { data: staged, error: stageError } = await db.rpc('agent_portfolio_stage_import', { p_file_name: file.name, p_rows: rows })
      if (stageError) throw stageError
      const id = staged?.import_id
      if (!id) throw new Error('Import temporaire non créé.')
      setImportId(id); setImportNotice('Génération de l’aperçu…')
      const { data: preview, error: previewError } = await db.rpc('agent_portfolio_preview', { p_import_id: id })
      if (previewError) throw previewError
      setImportPreview(preview); setImportNotice('Analyse IA terminée · ' + rows.length + ' lignes lues · confiance ' + Math.round(Number(analysis.confidence || 0) * 100) + '% · aperçu prêt, aucune donnée modifiée.')
    } catch (e: any) { setImportNotice(e?.message || 'Impossible de lire ce fichier.') }
    finally { setImportBusy(false) }
  }
  async function applyPortfolioImport() {
    if (!importId || importBusy) return
    setImportBusy(true); setImportNotice('Application des modifications…')
    try {
      const { data, error: applyError } = await db.rpc('agent_portfolio_apply_import', { p_import_id: importId, p_confirm: true })
      if (applyError) throw applyError
      setImportNotice(data?.message || 'Modifications appliquées.')
      setImportPreview(null); setImportId('')
    } catch (e: any) { setImportNotice(e?.message || 'Échec de l’application.') }
    finally { setImportBusy(false) }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const quickPrompts = [
    'Fais la synthèse des ventes de la dernière semaine disponible.',
    'Classe les produits par chiffre d’affaires sur le dernier mois disponible.',
    'Compare les deux dernières semaines de ventes disponibles.',
    'Vérifie la fraîcheur des données commerciales.'
  ]

  

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-ink-100 bg-white">
      <div className="shrink-0 border-b border-ink-100 bg-white px-3 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-royal-50 text-royal-700"><IconSparkles className="h-5 w-5" /></div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-ink-800">Espace de conversation</p>
            <p className="truncate text-[11px] text-ink-400">Agent Provisit · accès sécurisé selon votre rôle</p>
          </div>
        </div>
        <div className="mt-2.5 flex min-w-0 items-center gap-2">
          <select value={conversationId} onChange={e => selectConversation(e.target.value)} disabled={sending || loadingConversations} aria-label="Choisir une conversation" className="h-10 min-w-0 flex-1 rounded-xl border border-ink-200 bg-ink-50/60 px-3 text-xs font-semibold text-ink-600">
            {conversations.map(c => <option key={c.id} value={c.id}>{c.title || 'Conversation'}</option>)}
          </select>
          <button type="button" onClick={createConversation} disabled={sending} title="Nouvelle conversation" aria-label="Nouvelle conversation" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-white text-ink-500 hover:bg-royal-50 hover:text-royal-700 disabled:opacity-40"><IconPlus className="h-4 w-4" /></button>
          <button type="button" onClick={deleteConversation} disabled={sending || !conversationId} title="Supprimer la conversation" aria-label="Supprimer la conversation" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-white text-ink-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-40"><IconX className="h-4 w-4" /></button>
        </div>
      </div>


      <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><p className="text-xs font-bold text-slate-800">Gestion du portefeuille</p><p className="text-[11px] text-slate-400">Importer un classeur et vérifier les changements avant application</p></div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:border-blue-200 hover:bg-blue-50">
            <IconPlus className="h-4 w-4 text-royal-600" /> {importBusy ? 'Traitement…' : 'Importer Excel'}
            <input type="file" accept=".xlsx" className="hidden" disabled={importBusy} onChange={e => { void handlePortfolioFile(e.target.files?.[0]); e.currentTarget.value = '' }} />
          </label>
        </div>
        {importNotice && <p className="mt-2 text-[11px] text-slate-500">{importNotice}</p>}
        {importPreview && <div className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 p-3">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div><p className="text-lg font-extrabold text-slate-900">{importPreview.total ?? 0}</p><p className="text-[10px] text-slate-500">Lignes</p></div>
            <div><p className="text-lg font-extrabold text-emerald-700">{importPreview.updates ?? 0}</p><p className="text-[10px] text-slate-500">Correspondances</p></div>
            <div><p className="text-lg font-extrabold text-amber-600">{(importPreview.not_found ?? 0)+(importPreview.ambiguous ?? 0)}</p><p className="text-[10px] text-slate-500">À vérifier</p></div>
          </div>
          <p className="mt-2 text-[11px] text-slate-600">Seuls les clients identifiés sans ambiguïté seront modifiés. Les lignes sans correspondance seront ignorées ; aucune suppression ni création automatique.</p>
          <button type="button" onClick={applyPortfolioImport} disabled={importBusy || !(importPreview.updates > 0) || importPreview.ambiguous > 0} className="mt-3 w-full rounded-xl bg-royal-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-royal-700 disabled:cursor-not-allowed disabled:opacity-40">{importBusy ? 'Veuillez patienter…' : 'Confirmer et appliquer les modifications'}</button>
        </div>}
      </div>
\n      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-ink-50/30 p-3 sm:p-4">
        {loadingMessages && <div className="flex items-center justify-center py-8 text-sm text-ink-400"><IconSparkles className="mr-2 h-4 w-4 animate-spin" />Chargement de la conversation…</div>}
        {!loadingMessages && messages.length === 0 && (
          <div className="mx-auto flex max-w-xl flex-col items-center py-4 text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-royal-100 to-cyan-100 text-royal-700"><IconSparkles className="h-7 w-7" /></div>
            <h3 className="text-lg font-extrabold text-ink-800">Votre assistant Provisit</h3>
            <p className="mt-1 max-w-md text-sm leading-relaxed text-ink-500">Posez vos questions sur cette page ou demandez une opération. Agent Provisit utilise le contexte de votre écran et respecte les droits de votre compte.</p>
            <div className="mt-4 grid w-full gap-2 sm:grid-cols-2">
              {quickPrompts.map((prompt, i) => <button key={i} type="button" onClick={() => sendMessage(prompt)} disabled={sending} className="rounded-xl border border-ink-100 bg-white p-3 text-left text-xs font-medium leading-relaxed text-ink-600 transition hover:border-royal-200 hover:bg-royal-50 disabled:opacity-50">{prompt}</button>)}
            </div>
          </div>
        )}
        <div className="space-y-3">
          {messages.map(m => (
            <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div className={m.role === 'user' ? 'max-w-[88%] rounded-2xl rounded-br-md bg-royal-600 px-3.5 py-2.5 text-white shadow-sm' : 'max-w-[94%] rounded-2xl rounded-bl-md border border-ink-100 bg-white px-3.5 py-2.5 text-ink-700 shadow-sm'}>
                {m.role === 'assistant' && <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-royal-600"><IconSparkles className="h-3 w-3" /> Assistant IA</div>}
                {m.content ? (m.role === 'user' ? <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-white">{m.content}</div> : <MarkdownContent content={m.content} />) : m.status && <div className="flex items-center gap-2 text-xs text-ink-400"><IconSparkles className="h-3.5 w-3.5 animate-spin" />{m.status}</div>}
                {m.role === 'assistant' && Array.isArray(m.metadata?.sources) && m.metadata.sources.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{m.metadata.sources.map((s: string) => <span key={s} className="rounded-full bg-ink-50 px-2 py-0.5 text-[10px] leading-relaxed text-ink-400">{sourceLabels[s] || s}</span>)}</div>}
              </div>
            </div>
          ))}
        </div>
      </div>

      {error && <div className="mx-3 mb-2 rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-xs font-medium text-red-600">{error}</div>}
      <div className="shrink-0 border-t border-ink-100 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <form onSubmit={e => { e.preventDefault(); sendMessage() }} className="flex items-end gap-2">
          <textarea ref={inputRef} value={message} onChange={e => setMessage(e.target.value)} onKeyDown={onKeyDown} disabled={sending} rows={2} placeholder="Écrivez votre demande…" className="min-h-[46px] max-h-28 flex-1 resize-none rounded-xl border border-ink-200 bg-ink-50/50 px-3 py-3 text-sm text-ink-700 outline-none transition placeholder:text-ink-400 focus:border-royal-300 focus:bg-white focus:ring-2 focus:ring-royal-100 disabled:opacity-60" />
          <button type="submit" disabled={sending || !message.trim()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-royal-600 text-white shadow-sm transition hover:bg-royal-700 disabled:cursor-not-allowed disabled:opacity-40" aria-label="Envoyer">
            {sending ? <IconSparkles className="h-5 w-5 animate-spin" /> : <IconSend className="h-5 w-5" />}
          </button>
        </form>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-ink-400">
          <span>Entrée pour envoyer · Maj+Entrée pour une nouvelle ligne</span>
          <span>{usageLoading ? 'Quota…' : usage ? `Aujourd’hui : ${usage.requests}/10 requêtes · ${Math.round(usage.reserved)} Neurons réservés` : 'Quota quotidien limité'}</span>
        </div>
      </div>
    </div>
  )
}
