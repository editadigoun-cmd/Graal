# Provisit Cloudflare API — migration en cours

Ce Worker est un point d'entrée isolé pour préparer la migration Supabase vers Cloudflare.

## Sécurité et état des routes

- `/health` vérifie uniquement que le Worker répond.
- `/ready` vérifie la présence des tables D1 indispensables, sans lire de données métier.
- Le code source contient les routes d'authentification login/me/logout, mais elles ne sont pas encore déployées ni validées en HTTP.
- Les parcours première connexion / récupération restent bloqués (503) tant que l'envoi d'e-mails transactionnels n'est pas configuré.
- Les routes métier restent bloquées (503) jusqu'à la migration et aux tests des autorisations et workflows.
- CORS autorise l'origine frontend vérifiée `https://graal.editadigoun.workers.dev`.

## Ressources

- D1 : `provisit-db` — UUID `78084f6f-e7ac-4994-b58a-2f2a4aba92ed`
- R2 : `provisit-files`

## Compilation sans déploiement

Le workflow GitHub Actions `.github/workflows/provisit-worker-check.yml` installe les dépendances et exécute `wrangler deploy --dry-run`. Le premier contrôle du bundle a réussi le 2026-12-02. Cette validation confirme la compilation, pas le fonctionnement en production.

Pour un déploiement manuel, depuis ce dossier, après validation explicite des ressources, de CORS et des secrets :

```bash
npx wrangler deploy --config wrangler.jsonc
```

Ne pas basculer le frontend sur ce Worker tant que les routes métier et les tests de non-régression ne sont pas terminés. Ne pas supprimer ni désactiver Supabase avant validation complète des trois rôles (administrateur, superviseur, VM).

## Authentification Cloudflare — implémentation préparatoire

Le Worker contient le code source des routes suivantes :
- `POST /api/auth/login` : vérification du hash historique bcrypt via `bcryptjs`, contrôle du profil actif, limitation des tentatives et création d'une session opaque.
- `GET /api/auth/me` : validation de la session Bearer et retour du profil.
- `POST /api/auth/logout` : révocation de la session.
- Première connexion et récupération : routes OTP par e-mail via Brevo ajoutées au code source, en attente des secrets Cloudflare et des tests HTTP.

Les tables additives D1 `auth_sessions`, `auth_recovery_tokens`, `auth_email_otps` et `auth_login_attempts` ont été créées et leur présence contrôlée. Les 30 comptes historiques et leurs hash n'ont pas été modifiés.

**Important :** le bundle Wrangler de cette version a été compilé avec succès en mode `--dry-run` par GitHub Actions, sans déploiement. Le Worker en production reste sur sa version antérieure. Aucun test de connexion avec mot de passe réel n'a encore été réalisé. Ne pas connecter le frontend à ces routes à ce stade.

## Première connexion et récupération via Brevo

Routes ajoutées au code source (POST JSON) :
- `/api/auth/first-login/request` : demande un code pour un compte invité encore éligible.
- `/api/auth/first-login/verify` : vérifie le code et définit le mot de passe.
- `/api/auth/recovery/request` : demande un code de récupération.
- `/api/auth/recovery/verify` : vérifie le code et remplace le mot de passe.

Protection : code à 6 chiffres, expiration 10 minutes, maximum 5 essais, temporisation de renvoi 60 secondes, réponses de demande non révélatrices de l'existence du compte, hachage OTP avec pepper, révocation des sessions après changement du mot de passe. Mot de passe : 10 caractères minimum avec majuscule, minuscule et chiffre.

Secrets requis à créer dans **Cloudflare Dashboard → Workers & Pages → provisit-api → Settings → Variables and Secrets** (type Secret) :
- `BREVO_API_KEY` : clé API déjà utilisée par Supabase (à recopier depuis le gestionnaire sécurisé où elle est conservée ; Supabase ne permet pas de relire la valeur en clair via les outils disponibles).
- `BREVO_FROM_EMAIL` : adresse expéditeur vérifiée dans Brevo.
- `AUTH_TOKEN_PEPPER` : nouvelle valeur aléatoire longue (au moins 32 octets), propre à Provisit/Cloudflare.

Ne jamais coller ces valeurs dans le dépôt, un commit ou le chat. Ne pas déployer ni basculer le frontend avant l'ajout des secrets et les tests d'envoi. Le projet Supabase et ses secrets actuels restent inchangés.
