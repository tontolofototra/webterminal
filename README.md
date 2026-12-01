# Webterminal 1.0.1

Webterminal fournit un terminal Ubuntu persistant dans le navigateur.
L’interface utilise xterm.js et WebSocket. Le terminal et sa session Bash
tournent dans un conteneur Docker **lorsque Docker est disponible** ; sinon le
serveur bascule automatiquement en **mode local** (voir
[Installation sans Docker](#installation-sans-docker-mode-local)).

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
- **Mode local** : démarrage sans Docker, le shell est fourni par `tmux` dans
  un pseudo-terminal natif. Même interface, aucun conteneur requis.

## Prérequis

- Node.js et npm.
- Docker Engine accessible par le compte qui lance le serveur.
- Pour **SSH hôte** dans Codespaces : un hôte Codespace avec `sshd` accessible
  sur le port `2222` et un réseau Docker permettant au conteneur de le joindre.

Le serveur utilise Docker pour construire l’image Ubuntu et gérer les
conteneurs. Il doit pouvoir communiquer avec le démon Docker (habituellement
via `/var/run/docker.sock`).

Ces prérequis concernent le mode Docker. Le mode local ne demande ni Docker
ni privilèges : voir [Installation sans Docker](#installation-sans-docker-mode-local).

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

## Installation sans Docker (mode local)

Quand le démon Docker est injoignable — conteneur sans privilèges, hôte sans
`pidfd_open`, environnement sandboxé, poste sans Docker Desktop — Webterminal
démarre automatiquement en **mode local**. L’interface (xterm.js + WebSocket) est
identique : seule la source du shell change. Le shell est alors servi par
`tmux` dans un pseudo-terminal natif, via le pont `pty-bridge.py` (Python 3,
sans dépendance native à compiler).

### Prérequis

- Node.js et npm.
- Python 3 (utilisé par le pont PTY).
- `tmux` — `sudo apt install tmux`.

### Installation

```sh
git clone https://github.com/tontolofototra/webterminal.git
cd webterminal
npm install
npm start
```

Le serveur affiche le mode actif au démarrage :

```
Mode local : Docker indisponible, le shell est servi par tmux en natif.
Web terminal listening on port 3000 (mode: local)
```

Ouvrir ensuite <http://localhost:3000> dans le navigateur. La session par défaut
s’appelle `demo` ; une autre clé peut être saisie dans le champ de session.

Le port peut être changé avec `PORT` :

```sh
PORT=3001 npm start
```

### Forcer un mode

Le mode par défaut est `auto` : Docker s’il est joignable, sinon mode local.
Pour l’imposer :

```sh
WEBTERMINAL_MODE=local npm start    # force le mode local
WEBTERMINAL_MODE=docker npm start   # force le mode Docker
```

### Ce qui change en mode local

| | Mode Docker | Mode local |
|---|---|---|
| Shell | conteneur Ubuntu isolé | shell de l’utilisateur qui lance le serveur |
| Isolation | complète, par session | **aucune** |
| Persistance | conteneur + session `tmux` `main` | session `tmux` (socket dédié `-L webterminal`) |
| Redimensionnement | `tmux` dans le conteneur | `TIOCSWINSZ` appliqué au PTY |
| Bouton **SSH hôte** | disponible | masqué (dépend du conteneur) |

Points importants :

- les sessions sont des sessions `tmux` sur un socket dédié : elles survivent
  au redémarrage du serveur web et à la reconnexion depuis le navigateur ;
- le shell s’exécute avec **les droits de l’utilisateur qui lance le serveur** ;
  n’exposez pas le serveur sur un réseau public ni à des utilisateurs non
  fiables ;
- le bouton **SSH hôte** est masqué : il dépend du conteneur et de la clé
  générée par le serveur ;
- le retour en mode Docker est automatique dès qu’un démon Docker redevient
  joignable au prochain démarrage.

### Vérification

Créer une session et lire le mode actif :

```sh
curl -s -X POST localhost:3000/api/session/demo
# {"key":"demo","exists":true,"session":"demo","mode":"local"}
```

La valeur `"mode":"local"` confirme que le mode local est bien utilisé.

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
- **Le mode local n’isole rien** : le shell s’exécute avec les droits de
  l’utilisateur qui lance le serveur, et les commandes lancées depuis le
  navigateur s’exécutent sur l’hôte. À réserver à un poste de confiance.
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
- `tmux` et Python 3 pour le mode local (pas de dépendance npm native).

## Licence

Ce projet est distribué sous licence [MIT](./LICENSE).
