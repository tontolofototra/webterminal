# Changelog

## [1.5.2] - 2026-12-03

### Documentation

- Clarification des adresses d’écoute par défaut, des prérequis d’accès LAN
  et des précautions pour exposer le relais.

## [1.5.1] - 2026-12-03

### Corrigé

- Suppression du traitement d’hôte spécifique à `app.github.dev`; l’adresse du
  relais navigateur utilise désormais l’hôte de la requête et le port configuré,
  quel que soit le nom d’hôte LAN.

## [1.5.0] - 2026-12-03

### Ajouté

- Connexion automatique au relais WebSocketLinker et routage des commandes
  vers la session indiquée par `targetSessionKey`, indépendamment de la session
  ouverte dans le navigateur.
- Configuration des hôtes, ports, protocoles et URL publiques via variables
  d’environnement ou fichier `.env`; les URL navigateur sont déduites de
  l’origine et du port relayé lorsqu’aucune URL publique n’est fournie.
- Page de test du relais préremplie avec l’URL, les canaux et la session cible.

### Corrigé

- Initialisation systématique du shell tmux `main` avant l’exécution d’une
  commande distante.
- Récupération signalée à l’utilisateur lorsqu’un ancien conteneur Docker ne
  peut plus être repris.

## [1.4.0] - 2026-12-01

### Ajouté

- Système d’extensions locales avec permissions explicites pour les routes API,
  les panneaux d’interface et les thèmes.
- Panneau **Extensions** pour exécuter les actions déclarées et choisir un thème.
- Exemple `hello-world`, désactivé par défaut.

### Sécurité

- Les extensions ne sont pas isolées : activer un module revient à approuver du
  code Node.js exécuté avec les droits du serveur.
- Les permissions sont accordées par l’administrateur et ne remplacent pas une
  authentification des utilisateurs.

## [1.3.0] - 2026-12-01

### Ajouté

- Bascule automatique du mode Docker au mode local lorsque Docker est
  indisponible, avec sessions `tmux` et pont PTY Python.
- Démarrage local forcé avec `WEBTERMINAL_MODE=local`; le serveur local reste
  limité à `127.0.0.1` et vérifie l’hôte et l’origine des requêtes.
- Mode natif autonome sans Docker via `npm run start:native`.

### Modifié

- Intégration de la lignée `v1.2.0` et du mode local dans `main`.
- Masquage des outils réservés au conteneur lorsque le shell local est actif.

## [1.2.0] - 2026-12-01

### Ajouté

- Mode natif sans Docker avec PTY système, reconnexion à la session pendant
  l’exécution du serveur et interface réservée à l’accès local.
- Démarrage natif indépendant via `npm run start:native`, par défaut sur
  `127.0.0.1:3001`.
- Documentation des deux modes, de leurs différences et des limites de
  sécurité du shell hôte.

## [1.1.0] - 2026-12-01

### Ajouté

- Sélecteur de sessions avec recherche approximative, navigation clavier et
  historique local des 50 dernières sessions.
- Barre de touches terminal configurable, adaptée aux appareils mobiles.
- Installation et suivi de Claude Code, OpenAI Codex, Gemini CLI et Mistral Vibe.
- API REST pour exécuter des commandes multilignes dans le terminal actif,
  consulter les résultats et suivre les exécutions par WebSocket ou SSE.
- Bouton SSH vers l’hôte Codespace et envoi de feedback avec capture d’écran.

### Modifié

- Accès direct au panneau API depuis le terminal; panneau mobile empilé et
  défilable.
- Suppression de l’onglet et de l’interface des raccourcis personnalisés.
- Identifiant d’exécution généré avant l’envoi pour retrouver le résultat si la
  réponse initiale est interrompue.

### Corrigé

- Exécution API liée au panneau tmux actif; capture fiable de la sortie et du
  code de retour sans afficher de marqueurs internes dans le terminal.
- Gestion des réponses API vides ou invalides et récupération du résultat depuis
  le journal de la session.
- Affichage de l’invite et du résultat du terminal sur mobile.
