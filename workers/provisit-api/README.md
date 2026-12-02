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

## Authentification Cloudflare — implémentation préparatoire

Le Worker contient maintenant le code source des routes suivantes :
- `POST /api/auth/login` : vérification du hash historique bcrypt via `bcryptjs`, contrôle du profil actif, limitation des tentatives et création d'une session opaque.
- `GET /api/auth/me` : validation de la session Bearer et retour du profil.
- `POST /api/auth/logout` : révocation de la session.
- Les parcours première connexion / récupération restent volontairement indisponibles (503) tant que l'envoi d'e-mails transactionnels n'est pas configuré.

Les tables additives D1 `auth_sessions`, `auth_recovery_tokens`, `auth_email_otps` et `auth_login_attempts` ont été créées et leur présence contrôlée. Les comptes historiques et leurs hash n'ont pas été modifiés.

**Important :** le code source d'authentification est commité, mais n'est pas encore déployé ni validé en HTTP. Le Worker en production reste sur sa version antérieure tant qu'une compilation Wrangler incluant la dépendance bcryptjs et des tests de bout en bout ne sont pas réalisés. Ne pas connecter le frontend à ces routes à ce stade.
