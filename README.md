# Webterminal 1.5.2

Webterminal fournit un terminal dans le navigateur. `npm start` utilise Docker
s’il est disponible et bascule en mode local si nécessaire. `npm run start:native`
lance séparément un shell natif. L’interface utilise xterm.js et WebSocket.

## Logo

![Logo Webterminal](./assets/webterminal-logo.png)

[Télécharger le logo PNG](https://github.com/tontolofototra/webterminal/releases/download/v1.5.2/webterminal-logo.png)

## Miniature

![Miniature Webterminal](./assets/webterminal-producthunt.png)

[Télécharger la miniature PNG](https://github.com/tontolofototra/webterminal/releases/download/v1.5.2/webterminal-producthunt.png)

## Fonctionnalités

- Mode Docker si disponible, avec bascule automatique vers un shell local; mode
  natif autonome via `npm run start:native`.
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
- Extensions locales configurables pour ajouter des routes API, des panneaux
  déclaratifs et des thèmes.
- Dans Codespaces, bouton **SSH hôte** pour ouvrir un shell du compte
  `codespace` depuis le conteneur du terminal.
- **Mode local automatique** : sans Docker, le shell de l’utilisateur est servi
  par `tmux` et un pont PTY Python.
- **Mode natif autonome** : démarrage explicite sans Docker, avec `node-pty`.

## Prérequis

- Node.js et npm.
- Pour le mode Docker (par défaut) : Docker Engine accessible par le compte qui
  lance le serveur.
- Pour le mode natif : Node.js 20 ou plus récent et un shell installé. `node-pty`
  utilise un binaire précompilé si disponible; sinon, l’installation peut
  nécessiter Python, `make` et un compilateur C++.
- Pour la bascule automatique en mode local : Python 3 et `tmux` doivent être
  installés sur l’hôte.
- Pour **SSH hôte** dans Codespaces : un hôte Codespace avec `sshd` accessible
  sur le port `2222` et un réseau Docker permettant au conteneur de le joindre.

Le mode Docker utilise le démon Docker (habituellement
`/var/run/docker.sock`) pour construire l’image Ubuntu et gérer les conteneurs.

Ces prérequis concernent le mode Docker. Les deux modes sans Docker utilisent le
compte courant et ne demandent pas de privilèges supplémentaires.

## Démarrage

```sh
npm install
npm start
```

Le serveur écoute sur le port `3000` par défaut. Le port peut être remplacé
avec `PORT`, par exemple `PORT=3001 npm start`. En mode Docker, il écoute sur
toutes les interfaces comme auparavant; dans Codespaces, transférer ce port.
En mode local, il n’écoute que sur `127.0.0.1` et ne doit pas être transféré.

La première initialisation construit l’image `webterminal-ubuntu:24.04`.
L’interface ouvre par défaut la session nommée `demo` ; une autre clé peut
être saisie dans le champ de session.

## Installation sans Docker (mode local)

Quand le démon Docker est injoignable — conteneur sans privilèges, hôte sans
`pidfd_open`, environnement sandboxé, poste sans Docker Desktop — `npm start`
bascule automatiquement en **mode local**. L’interface (xterm.js + WebSocket)
est identique; le shell est servi par `tmux` dans un pseudo-terminal via le pont
`pty-bridge.py` (Python 3, sans dépendance native à compiler). Le mode local
peut aussi être imposé avec `WEBTERMINAL_MODE=local`.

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

Ouvrir ensuite <http://127.0.0.1:3000> dans un navigateur sur la même machine.
La session par défaut s’appelle `demo` ; une autre clé peut être saisie dans le
champ de session. Le mode local est lié à l’interface de boucle locale et ne
fonctionne pas via un port Codespaces ou un proxy.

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
- le shell s’exécute avec **les droits de l’utilisateur qui lance le serveur**;
  le mode local est lié à `127.0.0.1`, vérifie l’hôte et l’origine des requêtes,
  et ne doit pas être placé derrière un proxy ni transféré à d’autres machines;
- le bouton **SSH hôte** est masqué : il dépend du conteneur et de la clé
  générée par le serveur ;
- les agents IA et l’API de commande, qui nécessitent un conteneur, ne sont pas
  disponibles; le feedback reste utilisable;
- en mode `auto`, le retour à Docker est automatique si le démon redevient
  joignable au prochain démarrage.

### Vérification

Créer une session et lire le mode actif :

```sh
curl -s -X POST http://127.0.0.1:3000/api/session/demo
# {"key":"demo","exists":true,"session":"demo","mode":"local"}
```

La valeur `"mode":"local"` confirme que le mode local est bien utilisé.

## Installation native autonome (sans Docker)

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
Le mode natif autonome limite à 10 le nombre de sessions actives. Les agents IA
installables, l’API d’exécution, le feedback et le bouton SSH hôte restent
disponibles dans le mode Docker; le feedback reste aussi disponible avec le mode
local automatique.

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

## Extensions

Les extensions sont des modules JavaScript locaux placés dans `extensions/`.
Elles sont désactivées par défaut. Pour activer l’exemple fourni, ajoute une
entrée dans `webterminal.extensions.json`, puis redémarre le serveur :

```json
{
  "extensions": [
    {
      "id": "hello-world",
      "permissions": ["api:routes", "ui:panels", "ui:themes"]
    }
  ]
}
```

Le panneau **Extensions** permet alors de choisir son thème et d’exécuter
l’action déclarée. L’exemple répond aussi à
`GET /api/extensions/hello-world/hello`.

Chaque module exporte un `manifest` et une fonction `register({ express,
registerRoute, permissions })`. `registerRoute(method, route, handler)` ajoute
une route sous `/api/extensions/<id>/`; les routes utilisent des méthodes HTTP
et chemins simples. Le manifeste peut déclarer des panneaux avec des actions
vers ses routes et des thèmes dont les couleurs sont des valeurs hexadécimales.
Les permissions disponibles sont `api:routes`, `ui:panels` et `ui:themes`.
Une extension ne reçoit dans l’interface que les permissions accordées dans
`webterminal.extensions.json`. Pour ajouter un module, crée
`extensions/<id>.js` et donne explicitement ses permissions dans ce fichier.
Pour utiliser un autre fichier de configuration, définis
`WEBTERMINAL_EXTENSIONS_CONFIG` avant de démarrer le serveur.

### Configuration du relais PlugTerminal WS

L’extension `pluginterminalws` utilise une seule connexion WebSocketLinker; le
canal `wswebterminal` est configurable, et chaque message choisit sa session
avec `data.targetSessionKey`. Pour activer la configuration par fichier,
copie `.env.example` en `.env`; `npm start` et `npm run start:native` chargent
ce fichier. Les variables déjà présentes dans l’environnement gardent la
priorité.

| Variable | Valeur par défaut | Utilisation |
|---|---|---|
| `PORT` | `3000` | Port du serveur Webterminal principal |
| `WEBTERMINAL_NATIVE_PORT` | `3001` | Port du serveur natif autonome |
| `WEBTERMINAL_URL` | construite avec protocole, hôte et port ci-dessous | URL complète du serveur Webterminal; prioritaire |
| `WEBTERMINAL_PROTOCOL` | `http` | Protocole utilisé si `WEBTERMINAL_URL` est absent |
| `WEBTERMINAL_HOST` | `127.0.0.1` | Hôte utilisé si `WEBTERMINAL_URL` est absent |
| `WEBTERMINAL_PORT` | `PORT`, sinon `3000` | Port utilisé si `WEBTERMINAL_URL` est absent |
| `WEBSOCKETLINKER_URL` | construite avec protocole, hôte et port ci-dessous | URL interne complète du relais; prioritaire |
| `WEBSOCKETLINKER_PROTOCOL` | `ws` | Protocole du relais (`ws` ou `wss`) |
| `WEBSOCKETLINKER_HOST` | `127.0.0.1` | Hôte du relais pour la connexion interne |
| `WEBSOCKETLINKER_PORT` | `8080` | Port du relais et port public dérivé par défaut |
| `WEBSOCKETLINKER_PUBLIC_URL` | déduite de la requête et du port du relais | URL WebSocket publique facultative, utile derrière un proxy personnalisé |
| `WEBSOCKETLINKER_TEST_URL` | page `/test.html` du relais public | URL complète facultative de la page de test |
| `WEBTERMINAL_SESSION` | `demo` | Session préremplie dans la page de test; chaque commande peut en choisir une autre |
| `PLUGINTERMINALWS_INPUT_ID` | `wswebterminal` | Canal de commandes |
| `PLUGINTERMINALWS_OUTPUT_ID` | `wswebterminal-output` | Canal de réponses |
| `PLUGINTERMINALWS_AUTO_CONNECT` | `true` | `false` désactive la connexion automatique |

### Accès depuis un autre appareil du réseau local

Par défaut, WebSocketLinker écoute sur `127.0.0.1:8080` : il n’accepte alors
que les connexions provenant du même ordinateur. Pour le joindre depuis un
autre appareil, configure `HOST` dans le `.env` du relais avec l’adresse LAN
du PC qui l’héberge, puis autorise son `PORT` sur le réseau local. Dans le
`.env` de Webterminal, `WEBSOCKETLINKER_HOST` indique l’adresse à laquelle le
plugin joint le relais; si le relais est sur le même PC que Webterminal, sa
valeur locale par défaut convient.

Ouvre aussi Webterminal depuis le nom ou l’adresse LAN de son PC. L’extension
utilise alors cette origine pour proposer l’URL du relais au navigateur. Si le
relais est sur un autre PC, configure `WEBSOCKETLINKER_PUBLIC_URL` avec son
adresse LAN lorsque celle-ci diffère de l’URL utilisée par le plugin.

Le mode Docker de Webterminal écoute sur les interfaces réseau; les modes local
et natif sont limités à `127.0.0.1`. Le relais n’ayant pas d’authentification,
réserve son accès au réseau de confiance. Une exposition sur Internet nécessite
une protection réseau et TLS; une page en HTTPS doit utiliser `wss://`.

Sans URL publique explicite, l’extension déduit le relais navigateur depuis
l’origine de la requête et remplace son port par celui du relais. Sur un réseau
local, l’interface doit être ouverte avec le nom ou l’adresse LAN du serveur;
si le relais tourne sur une autre machine, configure son hôte avec
`WEBSOCKETLINKER_HOST` ou son URL complète. Les URL complètes remplacent les
valeurs assemblées à partir des variables de protocole, hôte et port.

**Modèle de confiance :** les permissions contrôlent les fonctionnalités
exposées par l’hôte Webterminal; elles ne constituent pas un bac à sable du
code. Tout module activé est du code Node.js de confiance qui s’exécute dans le
processus du serveur et peut accéder aux ressources du compte qui le lance.
Webterminal n’a pas d’authentification utilisateur : les permissions sont
accordées par l’administrateur et s’appliquent à tous les clients qui peuvent
atteindre le serveur. N’active que des extensions de confiance et n’expose pas
le serveur à un réseau public.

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
