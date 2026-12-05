import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/features/auth/AuthProvider'
import { isoWeekMonday } from '@/lib/time'
import dayjs from 'dayjs'
import type { Database } from '@/types/database'
import { getOfflineSnapshot, saveOfflineSnapshot } from '@/lib/offlineCache'
import { provisitApi } from '@/lib/provisitApi'

type Programme = Database['public']['Tables']['programmes_hebdomadaires']['Row']
type Ligne = Database['public']['Tables']['programme_lignes']['Row'] & {
  clients: Pick<Database['public']['Tables']['clients']['Row'], 'id' | 'nom' | 'potentiel' | 'specialite' | 'centre'> | null
}
type ClientRow = Pick<Database['public']['Tables']['clients']['Row'], 'id' | 'nom' | 'centre' | 'specialite' | 'potentiel' | 'secteur' | 'actif' | 'frequence_visite_mensuelle'>
type PlanningSnapshot = { programme: Programme; lignes: Ligne[]; portefeuille: ClientRow[]; visitesMois?: Record<string, number>; zone: boolean; potentiel: boolean; generaliste: boolean }

export function targetSemaineDebut() {
  return isoWeekMonday().add(7, 'day').format('YYYY-MM-DD')
}

export function usePlanning() {
  const { session, profile } = useAuth()
  const estFawaz = profile?.id === 'e86efe52-ed01-4d04-8eec-e539fd1e4b30'
  // Fagbede est autorisé à programmer des clients de tous les secteurs.
  const estFagbede = profile?.id === '96388406-e88e-4146-a372-1df07481c8e4'
  const estOdypharm2 = profile?.equipe_id === 'd8e7f5d2-0d77-4c0b-8a01-000000000002'
  // PROPHADIS et ODYPHARM alternent A/B chaque semaine.
  const estAlternanceSecteur = ["f2e94e91-40ee-4be5-b72b-0cee7cc1fd9c","929677bc-0a37-4fbd-bb27-074153aad709"].includes(profile?.equipe_id ?? '')
  const estTilNord = profile?.equipe_id === '1674d861-cd10-428e-a430-cfb6790faf62'
  const estTilSud = profile?.equipe_id === '2aed270e-2542-4efc-a069-08644a23a74c'
  const [programme, setProgramme] = useState<Programme | null>(null)
  const [lignes, setLignes] = useState<Ligne[]>([])
  const [portefeuille, setPortefeuille] = useState<ClientRow[]>([])
  const [visitesMois, setVisitesMois] = useState<Record<string, number>>({})
  const [derogationZoneActive, setDerogationZoneActive] = useState(false)
  const [derogationPotentielActive, setDerogationPotentielActive] = useState(false)
  const [derogationGeneralisteActive, setDerogationGeneralisteActive] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const hasLoaded = useRef(false)

  const retirerLigne = useCallback(async (id: string) => {
    const token = localStorage.getItem('provisit_access_token')
    if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous avant de modifier le planning.')
    const ligneSupprimee = lignes.find((ligne) => ligne.id === id)
    if (!ligneSupprimee) return
    await provisitApi<{ ok: boolean; id: string }>(`/api/vm/line/${encodeURIComponent(id)}`, {
      token, method: 'DELETE'
    })
    setLignes((current) => current.filter((ligne) => ligne.id !== id))
  }, [lignes])

  const load = useCallback(async () => {
    if (!session) return
    if (!hasLoaded.current) setLoading(true)
    setError(null)
    const vmId = session.user.id
    // Afficher immédiatement le dernier planning local pendant que Cloudflare
    // actualise les données en arrière-plan. Le cache est privé à ce VM.
    const cached = await getOfflineSnapshot<PlanningSnapshot>(vmId, 'planning')
    if (cached && !hasLoaded.current) {
      setProgramme(cached.data.programme)
      setLignes(cached.data.lignes)
      setPortefeuille(cached.data.portefeuille)
      setVisitesMois(cached.data.visitesMois ?? {})
      setDerogationZoneActive(cached.data.zone)
      setDerogationPotentielActive(cached.data.potentiel)
      setDerogationGeneralisteActive(cached.data.generaliste)
      setError(null)
      hasLoaded.current = true
      setLoading(false)
    }
    if (!navigator.onLine) {
      if (!cached) {
        setError('Aucun planning enregistré sur ce téléphone. Connectez-vous à Internet pour le télécharger avant de passer hors connexion.')
      }
      hasLoaded.current = true
      setLoading(false)
      return
    }
    const semaineActuelle = isoWeekMonday().format('YYYY-MM-DD')
    const semaineSuivante = targetSemaineDebut()

    // Par défaut, cet écran prépare la semaine prochaine. Mais si un délai
    // supplémentaire est encore actif sur le programme de cette semaine, le VM
    // doit rester sur ce programme jusqu'à l'expiration du délai ou sa validation.
    // Lire les deux semaines en parallèle : on évite deux allers-retours réseau successifs.
    let programmesData: Programme[]
    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour actualiser les programmes.')
      const result = await provisitApi<{ data: Programme[] }>(
        `/api/vm/programmes?weeks=${semaineActuelle},${semaineSuivante}`, { token }
      )
      programmesData = result.data ?? []
    } catch (cause) {
      const apiError = cause instanceof Error ? cause : new Error('Impossible de charger les programmes via Provisit.')
      setError(apiError.message)
      setLoading(false)
      return
    }
    const programmeActuel = programmesData.find((item) => item.semaine_debut === semaineActuelle) ?? null
    const programmeSuivant = programmesData.find((item) => item.semaine_debut === semaineSuivante) ?? null
    const secteurActuelProgramme = programmeActuel?.secteur ??
      (programmeActuel as (Programme & { secteur_reference?: string }) | null)?.secteur_reference ?? profile?.secteur ?? null
    const secteurAlternee = secteurActuelProgramme === 'A' ? 'B' : secteurActuelProgramme === 'B' ? 'A' : null
    const statutTermine = programmeActuel?.statut === 'VALIDE' || programmeActuel?.statut === 'VERROUILLE'
    const delaiActif = !!programmeActuel?.delai_supplementaire_jusqu_a &&
      new Date(programmeActuel.delai_supplementaire_jusqu_a).getTime() > Date.now()
    const semaineDebut = programmeActuel && delaiActif && !statutTermine ? semaineActuelle : semaineSuivante
    let prog = semaineDebut === semaineActuelle ? programmeActuel : programmeSuivant

    if (!prog) {
      try {
        const token = localStorage.getItem('provisit_access_token')
        if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour créer le programme.')
        const result = await provisitApi<{ data: Programme }>('/api/vm/programmes', {
          token,
          method: 'POST',
          body: {
            semaine_debut: semaineDebut,
            secteur: estAlternanceSecteur && semaineDebut === semaineSuivante
              ? secteurAlternee
              : estTilNord || estTilSud || estOdypharm2 || estFawaz || estFagbede ? null : profile?.secteur ?? null
          }
        })
        prog = result.data
      } catch (cause) {
        const apiError = cause instanceof Error ? cause : new Error('Impossible de créer le programme via Provisit.')
        setError(apiError.message)
        setLoading(false)
        return
      }
    }
    // Les équipes classiques programment sur le secteur actif du VM.
    // TIL Nord utilise la fréquence et les équipes à régime spécial gardent leur configuration.
    const secteurAttendu = estAlternanceSecteur
      ? (semaineDebut === semaineSuivante ? secteurAlternee : prog!.secteur ?? secteurActuelProgramme)
      : (!estTilNord && !estOdypharm2 && !estFawaz && !estFagbede ? profile?.secteur ?? null : null)
    const doitCorrigerAlternance = estAlternanceSecteur && semaineDebut === semaineSuivante &&
      !!secteurAttendu && prog!.secteur !== secteurAttendu
    const doitInitialiserSecteur = !estAlternanceSecteur && prog!.secteur === null &&
      !estTilNord && !estOdypharm2 && !estFawaz && !estFagbede && !!secteurAttendu
    if (prog!.statut === 'BROUILLON' && (doitCorrigerAlternance || doitInitialiserSecteur)) {
      try {
        const token = localStorage.getItem('provisit_access_token')
        if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour corriger le secteur.')
        const result = await provisitApi<{ data: Programme }>(`/api/vm/programmes/${encodeURIComponent(prog!.id)}/sector`, {
          token, method: 'PATCH', body: { secteur: secteurAttendu }
        })
        prog = result.data
      } catch (cause) {
        const apiError = cause instanceof Error ? cause : new Error('Impossible de mettre à jour le secteur du programme.')
        setError(apiError.message)
        setLoading(false)
        return
      }
    }
    setProgramme(prog)

    const debutMois = dayjs(semaineDebut).startOf('month').format('YYYY-MM-DD')
    const finMois = dayjs(semaineDebut).add(4, 'day').startOf('month').add(1, 'month').format('YYYY-MM-DD')
    let lignesData: Ligne[] = []
    let lignesError: Error | null = null
    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour actualiser le planning.')
      const planningApi = await provisitApi<{ programme: Programme | null; lignes: Array<{
        id: string; programme_id: string; client_id: string; jour: Ligne['jour'];
        type_visite: Ligne['type_visite']; ordre: number; created_at: string;
        client_nom: string; centre: string | null; specialite: string | null;
        potentiel: string | null; secteur: string | null;
      }> }>(`/api/vm/planning?week=${semaineDebut}`, { token })
      if (planningApi.programme?.id !== prog!.id) throw new Error('Le planning D1 ne correspond pas au programme sélectionné.')
      lignesData = (planningApi.lignes ?? []).map((row) => ({
        id: row.id, programme_id: row.programme_id, client_id: row.client_id,
        jour: row.jour, type_visite: row.type_visite, ordre: row.ordre, created_at: row.created_at,
        clients: { id: row.client_id, nom: row.client_nom, potentiel: row.potentiel, specialite: row.specialite, centre: row.centre }
      })) as Ligne[]
    } catch (cause) {
      lignesError = cause instanceof Error ? cause : new Error('Impossible de charger les lignes du planning via Provisit.')
    }
    let portefeuilleApi: { data: ClientRow[]; portefeuille_ids: string[] }
    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour actualiser le portefeuille.')
      portefeuilleApi = await provisitApi<{ data: ClientRow[]; portefeuille_ids: string[] }>('/api/vm/portfolio', { token })
    } catch (cause) {
      const apiError = cause instanceof Error ? cause : new Error('Impossible de charger le portefeuille via Provisit.')
      setError(apiError.message)
      setLoading(false)
      return
    }
    let metricsApi: { visites: Array<{ client_id: string; jour: string }>; secteurs: string[] }
    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour actualiser les indicateurs du planning.')
      metricsApi = await provisitApi<{ visites: Array<{ client_id: string; jour: string }>; secteurs: string[] }>(
        `/api/vm/planning/metrics?from=${debutMois}&to=${finMois}`, { token }
      )
    } catch (cause) {
      const apiError = cause instanceof Error ? cause : new Error('Impossible de charger les indicateurs du planning via Provisit.')
      setError(apiError.message)
      setLoading(false)
      return
    }
    if (lignesError) {
      setError(lignesError.message)
      setLoading(false)
      return
    }
    const visitesData = metricsApi.visites ?? []
    const vmSecteursData = metricsApi.secteurs ?? []

    let derogationsApi: { zone: boolean; potentiel: boolean; generaliste: boolean }
    try {
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour vérifier les dérogations.')
      derogationsApi = await provisitApi<{ zone: boolean; potentiel: boolean; generaliste: boolean }>(
        `/api/vm/planning/derogations?week=${semaineDebut}`, { token }
      )
    } catch (cause) {
      const apiError = cause instanceof Error ? cause : new Error('Impossible de vérifier les dérogations via Provisit.')
      setError(apiError.message)
      setLoading(false)
      return
    }
    const zoneLibre = derogationsApi.zone === true
    const potentielLibre = derogationsApi.potentiel === true
    const generalisteLibre = derogationsApi.generaliste === true
    setDerogationZoneActive(zoneLibre)
    setDerogationPotentielActive(potentielLibre)
    setDerogationGeneralisteActive(generalisteLibre)

    // Charger le portefeuille du VM ; une dérogation de zone peut aussi ouvrir les fiches externes.
    const idsPortefeuille = new Set(portefeuilleApi.portefeuille_ids ?? [])
    const secteursAutorises = new Set<string>(
      [prog!.secteur ?? profile?.secteur, ...vmSecteursData]
        .filter((secteur): secteur is string => typeof secteur === 'string' && secteur.length > 0)
    )
    let clientsData: ClientRow[] = []
    if (zoneLibre && !prog!.mode_pharmacie_uniquement) {
      // La dérogation de zone autorise des fiches hors portefeuille :
      // cette liste reste lue depuis la source historique tant que l'API
      // D1 n'expose pas encore ce périmètre avec les mêmes contrôles.
      const token = localStorage.getItem('provisit_access_token')
      if (!token) throw new Error('Session Provisit introuvable. Reconnectez-vous pour actualiser le portefeuille.')
      const result = await provisitApi<{ data: ClientRow[]; portefeuille_ids: string[] }>(
        `/api/vm/planning/eligible-clients?week=${semaineDebut}`, { token }
      )
      clientsData = result.data ?? []
    } else {
      // Hors dérogation de zone, l'API renvoie les fiches actives du VM
      // ainsi que tous les IDs assignés (y compris les fiches inactives).
      clientsData = portefeuilleApi.data ?? []
    }

    const compteVisites: Record<string, number> = {}
    for (const visite of visitesData ?? []) {
      const mois = String(visite.jour).slice(0, 7)
      const cle = `${visite.client_id}:${mois}`
      compteVisites[cle] = (compteVisites[cle] ?? 0) + 1
    }
    setVisitesMois(compteVisites)

    // Le portefeuille complet est éligible, quel que soit le secteur du client.
    const clientsPourPlanning = (clientsData ?? []).filter((client) => {
      // Le potentiel G+ n'est visible que si au moins une fiche G+ appartient
      // réellement au portefeuille du VM, même lorsqu'une dérogation de zone
      // lui permet de consulter des clients externes.
      if (client.potentiel === 'G+' && !idsPortefeuille.has(client.id)) return false
      // En mode « pharmacie uniquement », la liste est strictement limitée aux
      // pharmacies assignées à CE VM, tous secteurs et potentiels confondus.
      if (prog!.mode_pharmacie_uniquement) {
        return idsPortefeuille.has(client.id) && client.specialite === 'PHARMACIE'
      }
      // TIL Nord et TIL Sud programment par fréquence, sans restriction sectorielle.
      // Les autres équipes restent sur leur secteur actif, sauf dérogation ou exception connue.
      if (estAlternanceSecteur && !zoneLibre && secteurAttendu && client.secteur !== secteurAttendu) return false
      if (!estAlternanceSecteur && !estTilNord && !estTilSud && !estOdypharm2 && !estFagbede && !estFawaz && !zoneLibre && secteursAutorises.size > 0 && !secteursAutorises.has(client.secteur ?? '')) return false
      // Hors dérogation de zone, les clients restent limités au portefeuille du VM.
      if (!idsPortefeuille.has(client.id) && !zoneLibre) return false
      return true
    })
    setPortefeuille(clientsPourPlanning)
    setLignes((lignesData as Ligne[]) ?? [])
    hasLoaded.current = true
    setLoading(false)
    // L'écriture IndexedDB ne doit pas retarder l'affichage du planning.
    void saveOfflineSnapshot(vmId, 'planning', {
      programme: prog!,
      lignes: (lignesData as Ligne[]) ?? [],
      portefeuille: clientsPourPlanning,
      visitesMois: compteVisites,
      zone: zoneLibre, potentiel: potentielLibre, generaliste: generalisteLibre
    })
  }, [session, profile?.secteur, profile?.equipe_id, profile?.id])

  useEffect(() => {
    void load()
    window.addEventListener('online', load)
    return () => window.removeEventListener('online', load)
  }, [load])

  return { programme, lignes, portefeuille, visitesMois, loading, error, setError, reload: load, retirerLigne, estFawaz, estFagbede, estOdypharm2, estTilNord, estTilSud, derogationZoneActive, derogationPotentielActive, derogationGeneralisteActive }
}
