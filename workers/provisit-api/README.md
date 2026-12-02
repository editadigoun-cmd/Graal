# Provisit Cloudflare API — migration en cours

Ce Worker est un point d'entrée isolé pour préparer la migration Supabase vers Cloudflare.

## Sécurité du déploiement initial

- Aucun endpoint métier n'est exposé.
- `/health` vérifie uniquement que le Worker répond.
- `/ready` vérifie la présence des tables D1 indispensables, sans lire de données métier.
- Les routes `/api/*` répondent volontairement HTTP 503 tant que l'authentification, les autorisations et les règles métier ne sont pas migrées et testées.
- Les origines CORS doivent être configurées explicitement dans `APP_ORIGINS`.

## Ressources

- D1 : `provisit-db` — UUID `78084f6f-e7ac-4994-b58a-2f2a4aba92ed`
- R2 : `provisit-files`

## Déploiement

Depuis ce dossier, après vérification des identifiants et des ressources Cloudflare :

```bash
npx wrangler deploy --config wrangler.jsonc
```

Ne pas basculer le frontend sur ce Worker tant que les routes métier et les tests de non-régression ne sont pas terminés. Ne pas supprimer ni désactiver Supabase avant validation complète des trois rôles (administrateur, superviseur, VM).
