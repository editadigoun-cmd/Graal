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


async function extractDocumentText(file: File): Promise<string> {
  if (file.size > 12 * 1024 * 1024) throw new Error('Le fichier dépasse la limite de 12 Mo.')
  const ext = file.name.split('.').pop()?.toLowerCase()
  if (ext === 'xlsx') { const workbook = await parseExcelWorkbook(file); return workbook.rows.map(row => row.join(' | ')).join('\n').slice(0, 18000) }
  if (ext === 'txt' || ext === 'csv' || ext === 'md' || ext === 'json') {
    return (await file.text()).slice(0, 18000)
  }
  if (ext === 'docx') {
    const xml = await readZipEntry(await file.arrayBuffer(), 'word/document.xml')
    const text = xml.replace(/<w:tab\\b[^>]*\\/>/g, '\\t').replace(/<w:br\\b[^>]*\\/>/g, '\\n').replace(/<\\/w:p>/g, '\\n').replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    return text.replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 18000)
  }
  if (ext === 'pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useWorkerFetch: false, isEvalSupported: false }).promise
    const pages: string[] = []
    for (let pageNo = 1; pageNo <= Math.min(pdf.numPages, 80); pageNo++) {
      const page = await pdf.getPage(pageNo)
      const content = await page.getTextContent()
      pages.push((content.items as Array<{ str?: string }>).map(item => item.str || '').join(' '))
      if (pages.join(' ').length >= 18000) break
    }
    const text = pages.join('\\n\\n').trim().slice(0, 18000)
    if (!text) throw new Error('Ce PDF ne contient pas de texte exploitable. Pour un document scanné, il faudra ajouter une lecture OCR.')
    return text
  }
  throw new Error('Formats acceptés : PDF, DOCX, XLSX, CSV, TXT, MD et JSON.')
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
  const [attachedFile, setAttachedFile] = useState<File | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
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
    if ((!content && !attachedFile) || sending || !session?.user?.id) return
    if (!conversationId) { await createConversation(); return }
    const accessToken = session?.access_token
    if (!accessToken || !SUPABASE_KEY) {
      setError('Session ou clé Supabase indisponible. Reconnectez-vous.')
      return
    }
    const userId = crypto.randomUUID()
    const assistantId = crypto.randomUUID()
    setError('')
    setMessage('')
    const fileToProcess = attachedFile
    setAttachedFile(null)
    setSending(true)
    setStatus('Connexion à l’agent…')
    setMessages(prev => [...prev, { id: userId, role: 'user', content: (content || 'Analyse ce fichier') + (fileToProcess ? '\n\n📎 ' + fileToProcess.name : '') }, { id: assistantId, role: 'assistant', content: '', status: fileToProcess ? 'Lecture du fichier…' : 'Connexion à l’agent…' }])
    try {
      if (fileToProcess) { await handleAttachedDocument(fileToProcess, content, assistantId); return }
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


  async function handleAttachedDocument(file: File, instruction = '', assistantId?: string) {
    if (!session?.user?.id || !conversationId) return
    const updateAssistant = (value: string, statusText = '') => { if (assistantId) setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: value, status: statusText } : m)) }
    try {
      if (/\\.xlsx$/i.test(file.name) && /portefeuille|importer|mise à jour|mettre à jour/i.test(instruction)) { await handlePortfolioFile(file, instruction, assistantId); return }
      updateAssistant('', 'Lecture du document…')
      const extracted = await extractDocumentText(file)
      if (!extracted.trim()) throw new Error('Aucun texte exploitable trouvé dans ce fichier.')
      updateAssistant('', 'L’agent analyse le document…')
      const response = await fetch(AI_URL + '/api/chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + session.access_token, apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: conversationId, message: (instruction || 'Analyse ce document et présente les points importants, les données clés, les incohérences et les recommandations utiles.') + '\\n\\n[Fichier joint : ' + file.name + ']', document_text: extracted, page_context: { path: pagePath, title: file.name, module: 'analyse_document' } })
      })
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data?.error || 'L’analyse du document a échoué.') }
      if (!response.body) throw new Error('Flux de réponse indisponible.')
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let answer = ''; let streamError = ''
      const dispatch = (frame: string) => { const parsed = parseSseFrame(frame); if (!parsed) return; if (parsed.event === 'status') updateAssistant('', String(parsed.payload?.message || 'Analyse en cours…')); else if (parsed.event === 'token') { answer += String(parsed.payload?.text || ''); updateAssistant(answer) } else if (parsed.event === 'error') streamError = String(parsed.payload?.message || 'L’analyse a échoué.') }
      while (true) { const { done, value } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true }); let index; while ((index = buffer.indexOf('\\n\\n')) !== -1) { dispatch(buffer.slice(0, index)); buffer = buffer.slice(index + 2) } }
      buffer += decoder.decode(); if (buffer.trim()) dispatch(buffer)
      if (streamError) throw new Error(streamError)
      if (!answer) throw new Error('L’agent n’a pas retourné de résultat.')
      updateAssistant(answer)
      await Promise.all([loadMessages(conversationId), loadUsage(), loadConversations()])
    } catch (e: any) { const msg = e?.message || 'Impossible d’analyser ce document.'; updateAssistant(msg); setError(msg) }
  }

  async function handlePortfolioFile(file?: File, instruction = '', assistantId?: string) {
    if (!file || !session?.user?.id) return
    const updateAssistant = (value: string, statusText = '') => { if (assistantId) setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: value, status: statusText } : m)) }
    setImportBusy(true); setImportNotice('Lecture du classeur…'); setImportPreview(null); setImportId('')
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error('Sélectionne un fichier PDF, DOCX, XLSX, CSV, TXT, MD ou JSON.')
      const workbook = await parseExcelWorkbook(file)
      const sample = workbook.rows.slice(0, 25).map(row => row.slice(0, 50).map(value => String(value ?? '').slice(0, 180)))
      setImportNotice('')
      updateAssistant('', 'L’IA lit le fichier et comprend son organisation…')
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
      updateAssistant('J’ai analysé « ' + file.name + ' ». ' + (instruction ? 'Ta demande : ' + instruction + '. ' : '') + analysis.explanation, 'Comparaison avec le portefeuille Provisit…')
      const { data: staged, error: stageError } = await db.rpc('agent_portfolio_stage_import', { p_file_name: file.name, p_rows: rows })
      if (stageError) throw stageError
      const id = staged?.import_id
      if (!id) throw new Error('Import temporaire non créé.')
      setImportId(id); setImportNotice('Génération de l’aperçu…')
      const { data: preview, error: previewError } = await db.rpc('agent_portfolio_preview', { p_import_id: id })
      if (previewError) throw previewError
      setImportPreview(preview); setImportNotice('')
      updateAssistant('Analyse terminée : ' + rows.length + ' lignes lues. Correspondances : ' + (preview.updates ?? 0) + '. À vérifier : ' + ((preview.not_found ?? 0) + (preview.ambiguous ?? 0)) + '. Aucune donnée n’a encore été modifiée. Vérifie le récapitulatif puis confirme si tu souhaites appliquer les changements.')
    } catch (e: any) { const msg = e?.message || 'Impossible d’analyser ce fichier.'; setImportNotice(''); updateAssistant(msg); setError(msg) }
    finally { setImportBusy(false) }
  }
  async function applyPortfolioImport() {
    if (!importId || importBusy) return
    setImportBusy(true); setImportNotice('Application des modifications…')
    try {
      const { data, error: applyError } = await db.rpc('agent_portfolio_apply_import', { p_import_id: importId, p_confirm: true })
      if (applyError) throw applyError
      setImportNotice('')
      setMessages(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', content: data?.message || 'Les modifications ont été appliquées.' }])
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

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-ink-100 bg-white">
      <div className="shrink-0 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-royal-600 to-cyan-500 text-white"><IconSparkles className="h-5 w-5" /></div>
          <div><p className="text-sm font-semibold text-slate-900">Agent Provisit</p><p className="text-xs text-slate-500">Assistant intelligent</p></div>
        </div>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-ink-50/30 p-3 sm:p-4">
        {loadingMessages && <div className="flex items-center justify-center py-8 text-sm text-ink-400"><IconSparkles className="mr-2 h-4 w-4 animate-spin" />Chargement de la conversation…</div>}
        {!loadingMessages && messages.length === 0 && (
          <div className="flex min-h-full items-center justify-center px-5 text-center">
            <div className="max-w-md"><div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-royal-600 to-cyan-500 text-white"><IconSparkles className="h-7 w-7" /></div>
              <h3 className="text-xl font-semibold tracking-tight text-slate-900">Comment puis-je t’aider ?</h3>
              <p className="mt-2 text-sm leading-6 text-slate-500">Écris ta demande ou joins un fichier. Je l’analyse et je t’accompagne dans les actions à effectuer.</p></div>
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

      {importPreview && <div className="mx-3 mb-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <p className="text-sm font-semibold text-slate-900">Résultat de l’analyse</p>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-slate-50 p-2"><p className="text-lg font-bold">{importPreview.total ?? 0}</p><p className="text-[10px] text-slate-500">Lues</p></div>
          <div className="rounded-xl bg-emerald-50 p-2"><p className="text-lg font-bold text-emerald-700">{importPreview.updates ?? 0}</p><p className="text-[10px] text-slate-500">À mettre à jour</p></div>
          <div className="rounded-xl bg-amber-50 p-2"><p className="text-lg font-bold text-amber-700">{(importPreview.not_found ?? 0)+(importPreview.ambiguous ?? 0)}</p><p className="text-[10px] text-slate-500">À vérifier</p></div>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">Aucune création ni suppression automatique. Seuls les clients identifiés sans ambiguïté seront modifiés.</p>
        <button type="button" onClick={applyPortfolioImport} disabled={importBusy || !(importPreview.updates > 0) || importPreview.ambiguous > 0} className="mt-3 w-full rounded-xl bg-royal-600 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">{importBusy ? "Traitement…" : "Confirmer les modifications"}</button>
      </div>}
      {error && <div className="mx-3 mb-2 rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-xs font-medium text-red-600">{error}</div>}
      <div className="shrink-0 border-t border-slate-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {attachedFile && <div className="mb-2 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"><span className="min-w-0 flex-1 truncate">📎 {attachedFile.name}</span><button type="button" onClick={() => setAttachedFile(null)} aria-label="Retirer le fichier">×</button></div>}
        <form onSubmit={e => { e.preventDefault(); sendMessage() }} className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm focus-within:border-royal-300 focus-within:ring-2 focus-within:ring-royal-100">
          <input ref={fileInputRef} type="file" accept=".pdf,.docx,.xlsx,.csv,.txt,.md,.json" className="hidden" onChange={e => { setAttachedFile(e.target.files?.[0] || null); e.currentTarget.value = "" }} />
          <button type="button" onClick={() => fileInputRef.current?.click()} disabled={sending || importBusy} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100" aria-label="Joindre un fichier"><IconPlus className="h-5 w-5" /></button>
          <textarea ref={inputRef} value={message} onChange={e => setMessage(e.target.value)} onKeyDown={onKeyDown} disabled={sending} rows={1} placeholder="Écris un message…" className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent px-1 py-2.5 text-sm text-slate-800 outline-none placeholder:text-slate-400" />
          <button type="submit" disabled={sending || (!message.trim() && !attachedFile)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-royal-600 text-white disabled:opacity-40" aria-label="Envoyer">{sending ? <IconSparkles className="h-5 w-5 animate-spin" /> : <IconSend className="h-4 w-4" />}</button>
        </form>
        {importNotice && <p className="mt-2 px-2 text-xs text-slate-500">{importNotice}</p>}
      </div>
    </div>
  )
}
