# Webterminal 1.0.1

Webterminal fournit un terminal Ubuntu persistant dans le navigateur.
L’interface utilise xterm.js et WebSocket ; le terminal et sa session Bash
tournent dans un conteneur Docker.

## Logo

![Logo Webterminal](./assets/webterminal-logo.png)

[Télécharger le logo PNG](https://github.com/tontolofototra/webterminal/releases/download/v1.0.1/webterminal-logo.png)

## Miniature

![Miniature Webterminal](./assets/webterminal-producthunt.png)

[Télécharger la miniature PNG](https://github.com/tontolofototra/webterminal/releases/download/v1.0.1/webterminal-producthunt.png)

## Fonctionnalités

- Session Ubuntu isolée par clé et conservée dans un conteneur Docker.
- Reconnexion au terminal `tmux` `main` après rechargement de la page ou
  redémarrage du serveur web.
- Envoi d’un feedback avec une capture d’écran.
- Dans Codespaces, bouton **SSH hôte** pour ouvrir un shell du compte
  `codespace` depuis le conteneur du terminal.

## Prérequis

- Node.js et npm.
- Docker Engine accessible par le compte qui lance le serveur.
- Pour **SSH hôte** dans Codespaces : un hôte Codespace avec `sshd` accessible
  sur le port `2222` et un réseau Docker permettant au conteneur de le joindre.

Le serveur utilise Docker pour construire l’image Ubuntu et gérer les
conteneurs. Il doit pouvoir communiquer avec le démon Docker (habituellement
via `/var/run/docker.sock`).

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

## Mode local (sans Docker)

Quand le demon Docker est injoignable, le serveur bascule automatiquement en
**mode local** : le shell est fourni par `tmux` dans un pseudo-terminal natif,
au lieu d'un conteneur Docker. Le front-end (xterm.js + WebSocket) est inchange.

```sh
npm install
npm start          # detection automatique : Docker si disponible, sinon mode local
PORT=3001 npm start
```

Forcer un mode :

```sh
WEBTERMINAL_MODE=local npm start
WEBTERMINAL_MODE=docker npm start
```

En mode local :

- les sessions sont des sessions `tmux` (socket dedie `-L webterminal`), donc
  elles survivent au redemarrage du serveur web ;
- le redimensionnement de la fenetre est applique via `TIOCSWINSZ` sur le PTY ;
- le bouton **SSH hote** est masque (il depend du conteneur et de la cle
  generee par le serveur) ;
- il n'y a **aucun isolateur** : le shell s'execute avec les droits de
  l'utilisateur qui lance le serveur.

Le pont PTY utilise en mode local est `pty-bridge.py` (Python 3, sans
dependance native).

## Licence

Ce projet est distribue sous licence [MIT](./LICENSE).
