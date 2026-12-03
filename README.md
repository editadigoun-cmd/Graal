# Provisit — GRAAL Medical Solutions

Plateforme de gestion des visites médicales, des délégués médicaux (VM), des portefeuilles et de la performance terrain.

## Architecture Cloudflare

- **Frontend** : React 18, TypeScript, Vite, PWA.
- **API** : Cloudflare Workers (`provisit-api`).
- **Base de données** : Cloudflare D1 (`provisit-db`).
- **Fichiers et photos** : Cloudflare R2 (`provisit-files`).
- **Hébergement frontend** : Cloudflare Workers Static Assets (`graal`).
- **Authentification** : sessions Provisit gérées par le Worker, mots de passe hachés et stockés dans D1.
- **Fuseau horaire** : `Africa/Porto-Novo`.

Supabase n'est plus une dépendance d'exécution de l'application. Les anciens fichiers SQL du dossier `supabase/` sont conservés comme archive historique de migration et ne sont pas utilisés par le runtime.

## Développement local

```bash
npm ci
cp .env.example .env
npm run dev
```

La seule variable frontend requise est :

| Variable | Valeur |
|---|---|
| `VITE_APP_TIMEZONE` | `Africa/Porto-Novo` |

L'URL de l'API Cloudflare est configurée dans `src/lib/provisitApi.ts` et peut être remplacée avec `VITE_PROVISIT_API_URL` pour un environnement de test.

## Ressources Cloudflare

| Ressource | Nom |
|---|---|
| Frontend Worker | `graal` |
| API Worker | `provisit-api` |
| Base D1 | `provisit-db` |
| Bucket R2 | `provisit-files` |

Le fichier `workers/provisit-api/wrangler.jsonc` contient les liaisons D1 et R2. Les secrets d'authentification et d'envoi d'e-mails doivent rester configurés dans les paramètres secrets du Worker, jamais dans Git.

## Build et déploiement

- Build frontend : `npm ci && npm run build`
- Déploiement frontend : `npx wrangler@4 deploy` à la racine
- Vérification API : `GET /health` et `GET /ready`
- Déploiement API : depuis `workers/provisit-api`, `npx wrangler deploy --config wrangler.jsonc`
- Migrations D1 : depuis `workers/provisit-api`, `npx wrangler d1 migrations apply provisit-db --remote --config wrangler.jsonc`

Le workflow GitHub Actions `.github/workflows/deploy-graal-cloudflare.yml` déploie les ressources après validation du build. Les migrations D1 sont exécutées avant le déploiement des nouvelles versions frontend et API.

## Fonctionnalités métier

Les règles métier et les contrôles d'accès doivent être appliqués côté Worker, pas uniquement dans l'interface. Les modules incluent notamment la programmation hebdomadaire, les portefeuilles, les visites, les clôtures journalières, les gardes, les notifications, les rapports et l'administration.

## Archive historique

Le répertoire `supabase/` contient les anciens scripts de migration SQL. Il est conservé pour traçabilité et récupération historique ; il ne doit plus être utilisé pour exécuter l'application ni recevoir de nouvelles migrations.
