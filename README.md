# Webterminal 1.2.0

Webterminal fournit un terminal dans le navigateur avec deux modes : un
environnement Ubuntu isolé par Docker, ou un shell natif sur la machine qui
exécute le serveur. L’interface utilise xterm.js et WebSocket.

## Logo

![Logo Webterminal](./assets/webterminal-logo.png)

[Télécharger le logo PNG](https://github.com/tontolofototra/webterminal/releases/download/v1.2.0/webterminal-logo.png)

## Miniature

![Miniature Webterminal](./assets/webterminal-producthunt.png)

[Télécharger la miniature PNG](https://github.com/tontolofototra/webterminal/releases/download/v1.2.0/webterminal-producthunt.png)

## Fonctionnalités

- Deux modes d’exécution : Docker (mode par défaut) ou shell natif sans Docker.
- En mode Docker, session Ubuntu isolée par clé et conservée dans un conteneur.
- En mode Docker, reconnexion au terminal `tmux` `main` après rechargement de
  la page ou redémarrage du serveur web.
- Sélecteur de sessions avec recherche floue, navigation clavier et historique
  local des 50 dernières clés utilisées dans ce navigateur.
- Menu hamburger avec accès aux agents IA installables dans le conteneur.
- API pour exécuter des commandes multilignes dans le terminal actif et suivre
  leur sortie, leur état et leur code de retour.
- Barre de touches rapides du terminal, défilable sur mobile et configurable :
  flèches, Ctrl, Alt, Tab, Entrée, touches de contrôle et presse-papiers.
- Installation en un clic de Claude Code, OpenAI Codex, Gemini CLI et Mistral
  Vibe dans le conteneur Ubuntu, avec état et progression conservés si le menu
  est fermé; une installation déjà en cours ne peut pas être relancée. Une fois
  l’installation réussie, l’agent démarre dans un nouvel onglet tmux que le
  terminal sélectionne automatiquement et auquel il se reconnecte, sans
  interrompre le shell actuel. Le bouton **Lancer** permet de le rouvrir.
- Envoi d’un feedback avec une capture d’écran.
- Dans Codespaces, bouton **SSH hôte** pour ouvrir un shell du compte
  `codespace` depuis le conteneur du terminal.

## Prérequis

- Node.js et npm.
- Pour le mode Docker (par défaut) : Docker Engine accessible par le compte qui
  lance le serveur.
- Pour le mode natif : Node.js 20 ou plus récent et un shell installé. `node-pty`
  utilise un binaire précompilé si disponible; sinon, l’installation peut
  nécessiter Python, `make` et un compilateur C++.
- Pour **SSH hôte** dans Codespaces : un hôte Codespace avec `sshd` accessible
  sur le port `2222` et un réseau Docker permettant au conteneur de le joindre.

Le mode Docker utilise le démon Docker (habituellement
`/var/run/docker.sock`) pour construire l’image Ubuntu et gérer les conteneurs.

## Démarrage

```sh
npm install
npm start
```

Le serveur écoute sur le port `3000` par défaut. Le port peut être remplacé
avec `PORT`, par exemple `PORT=3001 npm start`. Dans Codespaces, ouvrir ou
transférer le port utilisé et accéder à l’URL proposée par Codespaces.

La première initialisation construit l’image `webterminal-ubuntu:24.04`.
L’interface ouvre par défaut la session nommée `demo` ; une autre clé peut
être saisie dans le champ de session.

## Installation native (sans Docker)

Ce mode lance le shell de l’utilisateur courant directement sur la machine
hôte. Il ne construit pas d’image et ne nécessite pas de démon Docker.

```sh
npm install
npm run start:native
```

Ouvre ensuite <http://127.0.0.1:3001>. Le port peut être remplacé avec
`WEBTERMINAL_NATIVE_PORT`. Le serveur reste lié à `127.0.0.1` et refuse les
requêtes ayant un hôte ou une origine différents. Utilise ce mode uniquement
depuis un navigateur exécuté sur la même machine; ne place pas le service
derrière un proxy, ne transfère pas ce port et ne l’expose pas à d’autres
machines (notamment via un port Codespaces).

Le shell démarre dans le dossier personnel de l’utilisateur. Les processus de
terminal restent actifs après le rechargement de la page, mais seulement tant
que le serveur fonctionne; leur historique récent est rejoué à la reconnexion.
Le mode natif limite à 10 le nombre de sessions actives. Les agents IA
installables, l’API d’exécution, le feedback et le bouton SSH hôte restent
disponibles uniquement en mode Docker.

**Sécurité :** le shell natif possède les droits complets du compte qui lance
Webterminal. Une commande saisie dans le terminal peut lire, modifier ou
supprimer tout ce à quoi ce compte a accès. La liaison locale réduit l’accès
réseau, mais ne constitue pas un bac à sable ni une protection contre les
logiciels malveillants déjà exécutés sur la machine.

## Outils IA et API terminal

Utilise le bouton **API terminal** sous le terminal pour ouvrir directement le
panneau d’exécution; l’onglet **API terminal** du menu hamburger mène au même
panneau.

- **Agents IA** : vérifie si Claude Code, OpenAI Codex, Gemini CLI ou Mistral
  Vibe est présent dans le conteneur. Le bouton **Installer** ne lance
  l’installation que s’il manque. Gemini utilise le paquet npm officiel; Codex,
  Claude Code et Mistral Vibe utilisent leurs installateurs officiels.
  Les CLI peuvent demander ensuite leur propre connexion, abonnement ou clé API;
  Webterminal ne collecte pas ces identifiants.
- **API terminal** : exécute une commande JSON, éventuellement sur plusieurs
  lignes, dans le conteneur Ubuntu de la session. Un champ `id` optionnel permet
  de retrouver l’exécution; les appels sans identifiant en reçoivent un
  automatiquement. La sortie de la commande, son état, son code de retour et son
  journal sont disponibles dans l’interface et via les endpoints ci-dessous.

Gemini nécessite Node.js 20 ou plus récent. Si nécessaire, son installation
ajoute Node.js 22 depuis le dépôt NodeSource. Tous les outils
installés et leurs fichiers restent dans le conteneur de la session; supprimer
ce conteneur les supprime aussi.

### API d’exécution

Dans le panneau **API terminal**, saisis un identifiant facultatif et une commande
multiligne, puis clique **Envoyer dans le terminal**. La commande et sa sortie
s’affichent dans le terminal; le résultat complet reste aussi dans le panneau.
Le même appel est disponible directement :

```sh
curl -X POST "http://localhost:3000/api/session/demo/execute" \
  -H "Content-Type: application/json" \
  -d '{"id":"verification-1","command":"printf \"Bonjour\\n\"\nuname -a"}'
```

L’appel retourne immédiatement `202` avec l’état `running`. Suivre le résultat :

```sh
curl "http://localhost:3000/api/session/demo/executions/verification-1"
```

La liste des exécutions conservées en mémoire est disponible avec
`GET /api/session/demo/executions`. Elles permettent de consulter le champ
`log`, la sortie `output`, l’état et le `exitCode`.

Suivi en temps réel sans interrogation répétée :

```sh
curl -N "http://localhost:3000/api/session/demo/executions/verification-1/events"
```

Chaque connexion WebSocket du terminal reçoit aussi un message JSON
`{ "type": "execution", "execution": ... }` pour la même clé de session.

## Connexion SSH à l’hôte Codespace

Le bouton **SSH hôte** utilise cette commande depuis le conteneur :

```sh
ssh -t -i /root/.ssh/webterminal_host_ed25519 \
  -o IdentitiesOnly=yes -o BatchMode=yes \
  -o StrictHostKeyChecking=accept-new \
  -p 2222 codespace@host.docker.internal
```

Lors de l’initialisation de chaque conteneur, le serveur génère une clé Ed25519
sans phrase secrète dans le conteneur et ajoute sa clé publique au fichier
`~/.ssh/authorized_keys` du compte qui exécute le serveur. L’entrée interdit le
transfert de ports, le transfert d’agent, X11 et le fichier SSH `rc`, mais
permet toujours d’ouvrir un shell et d’exécuter des commandes dans le compte
hôte. L’authentification est donc automatique.

Cette connexion vise **l’hôte Codespace**, pas le PC de l’utilisateur du
navigateur. `host.docker.internal` dépend de l’environnement Docker et la
fonction SSH n’est pas conçue pour joindre automatiquement un ordinateur
Windows, macOS ou Linux distant.

## Sécurité et limites

- Ce POC ne fournit pas d’authentification applicative. Ne l’exposez pas à un
  réseau public ou à des utilisateurs non fiables.
- Les commandes personnalisées et les agents IA s’exécutent dans le conteneur
  avec les privilèges `root`. N’ajoute que des commandes de confiance. Les
  installateurs téléchargent les outils depuis leurs sources officielles et
  nécessitent une connexion Internet.
- L’accès au démon Docker donne au serveur des privilèges importants sur son
  hôte. N’exécutez le serveur qu’avec un accès Docker de confiance.
- Le bouton SSH accorde aux clés des conteneurs un accès shell au compte
  Codespace. Les clés autorisées sont ajoutées à
  `~/.ssh/authorized_keys` et ne sont pas automatiquement supprimées lorsque
  les conteneurs sont retirés. Révoquez les entrées `webterminal-*` de ce
  fichier quand elles ne sont plus nécessaires.
- Les données de feedback sont stockées localement dans `feedback-inbox/`,
  qui n’est pas inclus dans le dépôt.

## Dépendances principales

- Express et `ws` pour le serveur HTTP et WebSocket.
- Dockerode pour gérer les conteneurs Ubuntu.
- xterm.js et son module fit pour l’émulation du terminal dans le navigateur.

## Licence

Ce projet est distribué sous licence [MIT](./LICENSE).
