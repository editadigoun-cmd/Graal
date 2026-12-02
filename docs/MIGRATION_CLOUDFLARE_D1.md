# Provisit — migration Cloudflare D1 / Workers / R2

## État au 2026-12-02

Ressources créées dans le compte Cloudflare :
- D1 : `provisit-db` — UUID `78084f6f-e7ac-4994-b58a-2f2a4aba92ed`, juridiction UE, vide.
- R2 : `provisit-files` — région WEUR, vide.

Le projet source Supabase n'a pas été modifié. Aucun basculement de l'application ni aucune suppression n'a été effectué.

## Inventaire source vérifié

- PostgreSQL : environ 111 Mo.
- 93 tables publiques, 14 vues, 152 fonctions, 358 triggers.
- 470 politiques RLS, 12 types ENUM.
- 30 utilisateurs Auth.
- Le code front utilise `@supabase/supabase-js` directement (`src/lib/supabase.ts`).

## Architecture cible choisie

- Workers : API métier et authentification de Provisit.
- D1 : données relationnelles et règles métier portées en SQLite.
- R2 : photos, pièces jointes, preuves de commande, fiches et avatars.
- Workers Static Assets / déploiement existant : interface web, après validation.

## Travaux indispensables avant bascule

1. Extraire le schéma SQL réel, les contraintes, index, vues, fonctions, triggers, politiques et données depuis la source.
2. Convertir les types PostgreSQL/ENUM, vues et contraintes en SQLite/D1.
3. Réécrire les 152 fonctions et les règles d'accès RLS en endpoints Workers et contrôles d'autorisation côté serveur. D1 ne fournit pas l'équivalent natif de Supabase Auth, Postgres RLS, RPC PL/pgSQL ou Realtime.
4. Concevoir les sessions et la récupération de compte. Vérifier si les identifiants et mots de passe hachés peuvent être migrés sans forcer une réinitialisation.
5. Copier les données et vérifier les comptes, les clés étrangères, les totaux et les parcours métier.
6. Copier les objets Storage vers R2. Le stockage source a été précédemment estimé à plus de 4 Go ; l'accès S3 Supabase avait répondu HTTP 402. La copie des fichiers doit donc être testée séparément.
7. Remplacer les appels `supabase.from()`, `supabase.rpc()`, `supabase.auth` et `supabase.storage` dans l'application.
8. Tester VM, superviseur et admin, y compris planning, visites, clôtures, messagerie, notifications, rapports, ventes et tournées.
9. Basculer les variables d'environnement et déployer uniquement après validation complète.

## Règles de sécurité de migration

- Conserver Supabase comme source intacte pendant toute la migration.
- Ne pas désactiver l'ancien projet, ne pas supprimer de fichiers et ne pas écraser de données avant une sauvegarde vérifiée.
- Ne pas déclarer la migration terminée tant que les tests de connexion et de lecture/écriture des trois rôles ne passent pas.
- D1 est SQLite : la migration n'est pas un simple changement d'URL et nécessite une réécriture importante du backend.
