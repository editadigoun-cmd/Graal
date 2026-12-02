# Provisit — migration Cloudflare D1 / Workers / R2

## État au 2026-12-02

Ressources créées dans le compte Cloudflare :
- D1 : `provisit-db` — UUID `78084f6f-e7ac-4994-b58a-2f2a4aba92ed`, juridiction UE.
- R2 : `provisit-files` — région WEUR.

Le projet source Supabase est conservé intact. L'application n'a pas encore été basculée.

## Migration des données — effectuée et contrôlée

- Les 93 tables du schéma `public` ont été créées dans D1.
- Les données des 93 tables ont été copiées.
- Contrôle de comptage source/D1 : **93 tables sur 93 ont exactement le même nombre de lignes**.
- Les 30 comptes de `auth.users` ont été copiés dans `auth_users`, y compris les hash de mots de passe et métadonnées de compte.
- Les 29 lignes de `auth.identities` ont été copiées dans `auth_identities`.
- Les 44 304 notifications ont été transférées et comptabilisées.
- Les identifiants UUID ont été conservés afin de préserver les relations logiques entre les enregistrements.

Important : les sessions actives, jetons de rafraîchissement et autres données internes d'authentification Supabase n'ont pas été transférés. Les comptes et hash sont présents dans D1, mais l'authentification Cloudflare n'est pas encore implémentée ni testée.

## Limites restantes du schéma D1

La structure D1 créée à ce stade reprend les colonnes, types SQLite compatibles et clés primaires. Les contraintes de clés étrangères, index secondaires/uniques, vues, triggers et fonctions PostgreSQL ne sont pas encore tous reconstruits. Les données sont copiées, mais cela ne signifie pas que les opérations métier sont déjà équivalentes.

## Architecture cible choisie

- Workers : API métier et authentification de Provisit.
- D1 : données relationnelles et règles métier portées en SQLite.
- R2 : photos, pièces jointes, preuves de commande, fiches et avatars.
- Workers Static Assets / déploiement existant : interface web, après validation.

## Travaux indispensables avant bascule

1. Reconstituer et vérifier les contraintes, index, vues, fonctions, triggers et politiques d'accès.
2. Réécrire les 152 fonctions et les règles RLS en endpoints Workers et contrôles d'autorisation côté serveur. D1 ne fournit pas l'équivalent natif de Supabase Auth, Postgres RLS, RPC PL/pgSQL ou Realtime.
3. Implémenter les sessions, la connexion, la déconnexion et la récupération de compte avec les comptes/hash copiés ; tester la compatibilité des hash et prévoir une réinitialisation si nécessaire.
4. Copier les objets Storage vers R2. Cette étape est reportée volontairement : le stockage source a été précédemment estimé à plus de 4 Go et l'accès S3 Supabase avait répondu HTTP 402.
5. Remplacer les appels `supabase.from()`, `supabase.rpc()`, `supabase.auth` et `supabase.storage` dans l'application.
6. Tester VM, superviseur et admin, y compris planning, visites, clôtures, messagerie, notifications, rapports, ventes et tournées.
7. Basculer les variables d'environnement et déployer uniquement après validation complète.

## Règles de sécurité de migration

- Conserver Supabase comme source intacte pendant toute la migration.
- Ne pas désactiver l'ancien projet, ne pas supprimer de fichiers et ne pas écraser de données avant une sauvegarde vérifiée.
- Ne pas déclarer la migration terminée tant que les tests de connexion et de lecture/écriture des trois rôles ne passent pas.
- D1 est SQLite : la migration n'est pas un simple changement d'URL et nécessite une réécriture importante du backend.

## Avancement opérationnel — 2026-12-02 (mise à jour)

- Worker isolé `provisit-api` déployé sur Cloudflare Workers.
- URL technique : `https://provisit-api.ccds22431.workers.dev`.
- Bindings confirmés dans les paramètres du Worker :
  - D1 `PROVISIT_DB` → `provisit-db` (`78084f6f-e7ac-4994-b58a-2f2a4aba92ed`).
  - R2 `PROVISIT_FILES` → `provisit-files`.
- Routes de contrôle prévues : `GET /health` et `GET /ready`.
- Les routes `/api/*` restent volontairement bloquées en HTTP 503 : aucun trafic applicatif n'est accepté avant migration et tests de l'authentification, des autorisations et des workflows.
- CORS reste fermé par défaut. L'origine exacte de production doit être confirmée avant ouverture.
- Le déploiement du Worker et ses bindings sont confirmés par l'API Cloudflare. L'appel HTTP de test depuis l'environnement de travail n'a pas pu être validé ; ne pas considérer les routes comme testées de bout en bout.

### Contrôle complémentaire du schéma D1

La base contient les tables métier transférées et les tables d'authentification. Le contrôle SQLite effectué montre toutefois qu'aucun index secondaire, aucune clé étrangère, aucune vue et aucun trigger ne sont actuellement enregistrés dans `sqlite_master`. Cette lacune reste bloquante pour une bascule complète.


### Vérification ciblée de la récupération des comptes — 2026-12-02

Un contrôle SQL agrégé a été exécuté directement sur D1 sans lire ni afficher les hash individuels :
- `auth_users` contient **30 comptes**.
- Les **30/30** ont un champ `encrypted_password` non vide.
- Les 30 hash ont une longueur de 60 caractères et le préfixe de format `$2a$`, compatible avec la famille bcrypt.
- Le contrôle n'a modifié aucune ligne (`rows_written: 0`).

Conséquence : il existe une voie réaliste pour préserver les mots de passe actuels : implémenter dans le Worker une vérification bcrypt compatible `$2a$`, tester cette vérification sur des comptes de test sans exposer les hash, puis réémettre un hash au format retenu après connexion réussie si nécessaire. Le préfixe seul ne prouve pas que chaque mot de passe fonctionnera : il faut valider le coût bcrypt, l'encodage et la bibliothèque de vérification avant ouverture.

Plan de récupération à implémenter :
1. Conserver les UUID et emails des comptes, les profils, rôles, secteurs, équipes et statuts.
2. Connexion avec le mot de passe existant par vérification bcrypt compatible ; aucune réinitialisation forcée si le test passe.
3. Si un hash est invalide ou non compatible, proposer « Mot de passe oublié » avec un jeton aléatoire à usage unique, expirant, stocké sous forme hachée et envoyé à l'adresse du compte via un fournisseur email configuré.
4. Prévoir le cas des comptes créés par invitation et jamais activés : renvoi d'invitation / définition initiale du mot de passe.
5. Ne jamais envoyer un mot de passe en clair, ne jamais révéler si un email existe, limiter les tentatives et invalider les sessions après réinitialisation.
6. Tester les parcours avec des comptes représentatifs VM, superviseur et admin avant toute bascule.

**Statut :** les 30 comptes et leurs hash sont présents ; la compatibilité de connexion n'est pas encore prouvée ; la récupération par email et l'authentification Cloudflare ne sont pas encore implémentées. Supabase reste actif comme solution de repli.

### Parcours utilisateur existant à préserver

L'inspection du code frontend confirme deux parcours Supabase qui doivent être reproduits avant bascule :
- Connexion email/mot de passe (`signInWithPassword`) et chargement du profil avec contrôle du statut `actif`.
- Première connexion : envoi d'un OTP email sans création de nouvel utilisateur (`signInWithOtp`, `shouldCreateUser: false`), vérification du code, définition du mot de passe, puis retour à l'écran de connexion.
- Activation / invitation via lien de définition de mot de passe (`SetPassword.tsx`).
- Déconnexion, sessions persistantes et fermeture de session si le compte est désactivé.

Le frontend actuel dépend toujours de `@supabase/supabase-js` et des variables `VITE_SUPABASE_*`. Aucun de ces parcours ne doit être retiré avant que son équivalent Cloudflare soit testé sur un environnement de préproduction.

### Fondation technique de l'authentification — 2026-12-02

- Tables additives créées dans D1 et présence vérifiée : `auth_sessions`, `auth_recovery_tokens`, `auth_email_otps`, `auth_login_attempts`.
- Ces tables ne remplacent ni ne modifient les 30 comptes historiques.
- Code source commité sur `main` pour `POST /api/auth/login`, `GET /api/auth/me` et `POST /api/auth/logout`. La connexion vérifie les hash bcrypt existants via `bcryptjs`, crée des sessions opaques dont seul le SHA-256 est stocké, vérifie le profil actif et limite les tentatives de connexion.
- Les routes de première connexion et récupération répondent encore 503 car aucun fournisseur d'e-mail transactionnel n'est configuré.
- **Non déployé / non testé en HTTP** : le Worker en production n'a pas encore reçu cette nouvelle version. La dépendance npm doit être bundlée par Wrangler avant déploiement, puis testée sur un compte de validation. Le frontend utilise encore Supabase.
- La variable CORS reste fermée : aucune origine frontend n'a été autorisée à ce stade.

Aucune session Cloudflare n'a été émise et aucun mot de passe historique n'a été changé pendant ces travaux.


### Validation du bundle Worker — 2026-12-02

- Ajout d'un workflow GitHub Actions dédié : `.github/workflows/provisit-worker-check.yml`.
- Le workflow installe `bcryptjs` et Wrangler, puis exécute `wrangler deploy --dry-run` sans déployer.
- Premier contrôle terminé avec succès : dépendances installées, bundle produit et fichier de sortie vérifié.
- Cette réussite confirme que le code Worker et la dépendance bcryptjs peuvent être compilés ensemble. Elle ne prouve pas encore la compatibilité des mots de passe réels ni le comportement HTTP en production.
- Le déploiement du Worker d'authentification reste bloqué volontairement : CORS n'a pas encore d'origine autorisée, les parcours OTP/récupération nécessitent un fournisseur email, et le frontend utilise toujours Supabase.
- Un workflow distinct de déploiement de l'application web s'est déclenché automatiquement sur le push `main`. Il concerne le build frontend existant, pas le déploiement du Worker `provisit-api`.



### Vérification des déploiements et configuration e-mail — 2026-12-02

- Les workflows GitHub du commit de validation ont terminé avec succès : build frontend, tests CI existants, déploiement de l'application existante et compilation dry-run du Worker API.
- Le déploiement automatique de l'application existante conserve son build actuel avec variables Supabase ; il ne signifie pas que le backend a été migré.
- Vérification des paramètres Cloudflare du Worker `provisit-api` : bindings D1 et R2 présents, variable `APP_ORIGINS` encore vide.
- Aucun secret n'est actuellement associé au Worker `provisit-api`. Aucun fournisseur d'e-mail transactionnel n'est donc configuré. Les parcours OTP et récupération ne peuvent pas encore être activés.
- Le Worker API n'a pas été déployé avec le nouveau code d'authentification. La seule validation effectuée sur cette version est le bundle Wrangler en mode dry-run.
- Les appels HTTP directs à `/health` et `/ready` n'ont pas pu être vérifiés depuis l'outil de contrôle utilisé ; ne pas les présenter comme des tests HTTP réussis.

**Prochaine condition de sécurité :** disposer d'un fournisseur e-mail transactionnel avec domaine expéditeur vérifié, ajouter ses clés comme secrets Cloudflare (jamais dans GitHub ni dans le code), définir l'origine réelle du frontend dans `APP_ORIGINS`, puis déployer et tester les parcours d'authentification sur un compte de validation avant tout raccordement du frontend.
