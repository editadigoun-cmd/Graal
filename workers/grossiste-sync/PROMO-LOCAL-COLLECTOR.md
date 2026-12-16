# Collecteur local PROMO — méthode de secours

Ce script exécute le parcours depuis le navigateur local, donc depuis la connexion Internet du poste, au lieu de l'adresse IP du navigateur Cloudflare. Il ne stocke aucun identifiant et ne fait aucun import.

## Prérequis
- PC Windows avec Google Chrome.
- Node.js 20 ou plus récent.

## Lancement
1. Crée un dossier vide et copie `promo-local-collector.mjs` dedans.
2. Ouvre PowerShell dans ce dossier et exécute :

```powershell
npm init -y
npm install playwright
npx playwright install chromium
node promo-local-collector.mjs
```

3. Une fenêtre Chrome s'ouvre. Connecte-toi toi-même au portail PROMO.
4. Quand tu arrives sur « Statistiques fournisseurs », retourne dans PowerShell et appuie sur Entrée.
5. Le script parcourt chaque fournisseur, sélectionne chaque ligne produit, ouvre sa fiche, sauvegarde l'écran, revient à la liste et recommence.
6. Il crée un fichier `promo-capture-....json`. Transmets ce fichier pour vérification.

## Sécurité
- Le script ne demande jamais ton mot de passe.
- Ne partage aucun cookie, jeton ou capture contenant des informations de connexion.
- Aucun import n'est effectué par le script.
- Toute fiche produit non vérifiée est signalée comme erreur; le résultat n'est pas déclaré complet.
