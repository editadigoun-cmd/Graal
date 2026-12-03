# Provisit — GRAAL Medical Solutions

Plateforme de gestion des visites médicales, des délégués médicaux (VM), des portefeuilles et de la performance terrain.

## Migration Cloudflare — état actuel

Le backend Cloudflare est en place : API Worker `provisit-api`, base D1 `provisit-db` et stockage R2 `provisit-files`. Les sessions Provisit, plusieurs modules métier et les opérations de fichiers disposent déjà de routes Cloudflare.

**La migration frontend n'est pas encore terminée.** Plusieurs écrans de gestion, de ventes, de messagerie, de portefeuille et certains outils hors ligne appellent encore le client Supabase historique. Le client et sa dépendance sont conservés temporairement pour éviter de casser la compilation pendant la migration de ces écrans.

Pour éviter de publier une version partiellement migrée, le workflow Cloudflare vérifie les imports Supabase et saute le déploiement du frontend tant qu'il en reste. Les publications OTA et APK sont temporairement suspendues pour la même raison. Le déploiement de l'API Worker et les migrations D1 restent séparés.

## Architecture cible

- **Frontend** : React 18, TypeScript, Vite, PWA.
- **API** : Cloudflare Workers (`provisit-api`).
- **Base de données** : Cloudflare D1 (`provisit-db`).
- **Fichiers et photos** : Cloudflare R2 (`provisit-files`).
- **Hébergement frontend** : Cloudflare Workers Static Assets (`graal`).
- **Authentification cible** : sessions Provisit gérées par le Worker et stockées dans D1.
- **Fuseau horaire** : `Africa/Porto-Novo`.

## Développement local

```bash
npm ci
cp .env.example .env
npm run dev
```

Variable de fuseau horaire : `VITE_APP_TIMEZONE=Africa/Porto-Novo`.

## Ressources Cloudflare

| Ressource | Nom |
|---|---|
| Frontend Worker | `graal` |
| API Worker | `provisit-api` |
| Base D1 | `provisit-db` |
| Bucket R2 | `provisit-files` |

Le fichier `workers/provisit-api/wrangler.jsonc` contient les liaisons D1 et R2. Les secrets d'authentification et d'envoi d'e-mails restent dans les paramètres secrets du Worker, jamais dans Git.

## Build et déploiement

- Build frontend : `npm ci && npm run build`.
- API Worker : depuis `workers/provisit-api`, `npx wrangler deploy --config wrangler.jsonc`.
- Migrations D1 : `npx wrangler d1 migrations apply provisit-db --remote --config wrangler.jsonc`.
- Vérification API : `GET /health` et `GET /ready`.
- Déploiement frontend, OTA et APK : réactivés seulement après suppression de tous les appels directs Supabase et validation des écrans migrés.

## Archive historique

Le répertoire `supabase/` contient les anciens scripts SQL de référence. Il est conservé pour traçabilité ; aucune nouvelle fonctionnalité ne doit dépendre de ces scripts.
