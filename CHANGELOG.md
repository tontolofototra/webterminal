# Changelog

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
