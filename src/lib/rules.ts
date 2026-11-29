// Règles de programmation par potentiel pour les équipes classiques.
// TIL Nord, ODYPHARM2 et les VM disposant de dérogations appliquent leurs règles propres.
import type { Database } from '@/types/database'

type Potentiel = Database['public']['Enums']['potentiel_client']
type Jour = Database['public']['Enums']['jour_semaine']
type TypeVisite = Database['public']['Enums']['type_visite']

export const JOURS: Jour[] = ['LUNDI', 'MARDI', 'MERCREDI', 'JEUDI', 'VENDREDI']
export const JOURS_DEROGATION_MOYEN: Jour[] = ['LUNDI', 'MARDI', 'MERCREDI']

export const MAX_GROS_JEUDI = 8
export const MAX_GROS_VENDREDI = 5
export const MAX_FAIBLE_JEUDI = 2
export const MAX_FAIBLE_VENDREDI = 3
export const MAX_VISITES_JOUR = 22
export const MAX_MOYEN_LUN_MAR_MER = 5

export function potentielAutorise(jour: Jour, potentiel: Potentiel, typeVisite: TypeVisite): boolean {
  // Les pharmacies suivent les mêmes restrictions de potentiel que les visites médicales.
  if (typeVisite === 'PHARMACIE' && JOURS_DEROGATION_MOYEN.includes(jour)) return potentiel !== 'FAIBLE'
  if ((typeVisite === 'MEDICAL' || typeVisite === 'PHARMACIE') && potentiel === 'MOYEN' && JOURS_DEROGATION_MOYEN.includes(jour)) {
    return true
  }
  switch (jour) {
    case 'SAMEDI':
      return true
    case 'LUNDI':
    case 'MARDI':
      return potentiel === 'GROS'
    case 'MERCREDI':
      return potentiel === 'GROS' || potentiel === 'MOYEN'
    case 'JEUDI':
    case 'VENDREDI':
      return potentiel === 'GROS' || potentiel === 'MOYEN' || potentiel === 'FAIBLE'
    default:
      return false
  }
}
