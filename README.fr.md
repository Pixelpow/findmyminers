*[English](README.md) · Français*

# FindMyMiners

[![Licence : MIT](https://img.shields.io/badge/Licence-MIT-F7931A.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000.svg)](https://nextjs.org)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.5-339933.svg)](https://nodejs.org)
[![Auto-hébergé](https://img.shields.io/badge/Auto--h%C3%A9berg%C3%A9-sans%20compte-8b827a.svg)](#windows-zip-portable)

Un tableau de bord auto-hébergé pour surveiller et piloter des mineurs Bitcoin
à la maison : Bitaxe, NerdAxe, NerdQAxe, Hammer THOR, Avalon Nano, et tout
appareil AxeOS ou CGMiner.

FindMyMiners découvre les mineurs de ton réseau local, les surveille jour et
nuit et te laisse piloter toute la flotte depuis un seul écran. Il tourne sur
ta propre machine : pas de compte, pas de cloud, aucune télémétrie.

![Page Flotte : ce qui est à traiter, les chiffres de la flotte et le tableau des mineurs](docs/dashboard.jpg)

## Fonctionnalités

**Surveillance**

- Page Flotte, avec d'abord ce qui est à traiter : mineurs hors ligne,
  surchauffe, puces en difficulté
- Fiche par mineur : hashrate comparé à ce que promet la fréquence,
  températures, consommation, santé de chaque puce, et son historique
- Matrice des températures de la flotte dans le temps
- Découverte du réseau par scan, ou par adresse IP

**Réglages**

- Paliers de fréquence et de tension par famille de puce, bornés par les
  limites du matériel
- Banc de réglage automatique, qui essaie les réglages pas à pas et donne le
  meilleur point
- Un réglage qui fait tomber un mineur ou décrocher ses puces est annulé
  automatiquement
- Historique mesuré de chaque réglage qu'un mineur a connu, du plus efficace
  au moins efficace
- Mise à jour du firmware pour AxeOS et NerdQAxe, un mineur ou toute la série

**Planning**

- Créneaux de veille par jour et par heure, par mineur ou pour toute la flotte
- Veille les jours Tempo, au besoin limitée aux heures pleines
- Paliers de réglage par créneau horaire

**Pools et monnaies**

- Catalogue de pools solo avec un vrai ping TCP, appliqué à la flotte en un clic
- Pools de secours, et reconnaissance de la monnaie minée (BTC, BCH et autres)
- Repère un mineur qui hashe pour un pool qui ne le voit pas

**Alertes et bilans**

- Surchauffe, chute de hashrate, pool perdu, erreurs de puce, mineur hors ligne
- Diagnostic des pannes : le ping distingue un firmware planté d'une coupure de
  courant ou de Wi-Fi, et des mineurs tombés ensemble forment une seule panne
- Envoi vers Discord ou Slack, vers Telegram, ou en notification push
- Bilans du jour, de la semaine et du mois ; alerte de bloc trouvé

**Coûts**

- Coût réel de l'électricité par mineur et pour la flotte
- Tarifs réglementés français intégrés (Base, heures pleines/creuses, Tempo),
  au prix moyen réellement payé par une machine qui tourne 24 h/24

**Accès à distance (optionnel)**

- Relie l'installation de la maison à un serveur que tu héberges, pour
  consulter et piloter la flotte hors de chez toi
- Comptes avec double authentification, codes de secours et confirmation de
  l'adresse e-mail

L'interface existe en français et en anglais, en thème clair et sombre.

![Page Réglages : le réglage actuel face à l'usine, et le banc de réglage automatique](docs/overclock.jpg)

> Pensé pour le solo : les estimations de rentabilité sont masquées par défaut
> et s'activent dans les Paramètres. Le tableau de bord met en avant ta
> meilleure difficulté, le chiffre qui compte quand chaque hash est un ticket
> de loterie.

## Installation

### Windows (zip portable)

1. Télécharge `FindMyMiners-win64.zip` depuis la page des [Releases](../../releases).
2. Dézippe-le où tu veux.
3. Double-clique sur `Demarrer-FindMyMiners.bat`. Le navigateur s'ouvre sur
   `http://localhost:3000`.

Node.js est embarqué : il n'y a rien à installer. Tes réglages et ton
historique restent dans `app\data`.

Le zip contient aussi `Installer-demarrage-auto.bat`, pour lancer FindMyMiners
avec Windows, et `Installer-surveillance.bat`, pour le relancer s'il s'arrête.

### Docker

```bash
git clone https://github.com/Pixelpow/findmyminers.git
cd findmyminers/app
docker compose up -d --build
# → http://localhost:3000
```

Pour scanner le réseau local depuis le conteneur, décommente
`network_mode: host` dans `docker-compose.yml` (Linux seulement). Les données
sont gardées dans le volume `findmyminers-data`.

### Mise à jour

Tout ce qu'il faut conserver est dans `app\data` (ou dans le volume Docker).

1. Arrête FindMyMiners.
2. Dézippe la nouvelle version dans un nouveau dossier.
3. Copie ton ancien dossier `app\data` à la place du dossier vide, ainsi que
   `app\.env` si tu en avais créé un.
4. Lance la nouvelle version.

La version installée s'affiche dans Paramètres › Données.

## Mineurs supportés

Chaque famille de mineurs est un driver isolé, dans `app/src/server/drivers/`.
Supporter un nouveau mineur revient à ajouter un fichier.

| Driver | Protocole | Surveillance | Pilotage |
|---|---|---|---|
| `axeos` | HTTP (Bitaxe, NerdAxe, NerdQAxe, PiAxe, QAxe…) | Oui | Ventilateur, fréquence, tension, pools, pause, redémarrage |
| `thoros` | HTTP (Hammer THOR) | Oui | Ventilateur, fréquence, tension, pools, redémarrage |
| `cgminer` | TCP 4028 (Avalon Nano/Mini, générique) | Oui | Ventilateur, mode, température cible, pools, redémarrage |
| `antminer` | TCP 4028 (BMMiner) | Oui | Contributions bienvenues |
| `whatsminer` | TCP 4028 (btminer) | Oui | Contributions bienvenues |

> L'overclock se fait à tes risques. FindMyMiners borne chaque valeur aux
> limites de la famille de puce et ne touche pas aux modèles qu'il ne connaît
> pas, mais une tension trop haute ou un refroidissement insuffisant peuvent
> quand même user ou abîmer le matériel.

## Configuration

Tous les réglages sont optionnels, et la plupart se font dans l'interface. La
liste complète des variables d'environnement est dans
[`app/.env.example`](app/.env.example).

```bash
LOCAL_MODE=1                 # auto-hébergé, sans compte (défaut du zip)
ALLOWED_HOSTS=               # noms d'hôte supplémentaires autorisés
ALERT_WEBHOOK_URL=           # webhook Discord ou Slack
ALERT_TELEGRAM_BOT_TOKEN=    # avec ALERT_TELEGRAM_CHAT_ID, pour Telegram
PUBLIC_URL=                  # adresse publique, pour un serveur à comptes
```

## Développement

```bash
cd app
npm install
npm run dev      # → http://localhost:3000
npm test         # tests unitaires
npm run lint
npm run build    # build de production
```

Node.js ≥ 22.5 est requis : le stockage utilise le module natif `node:sqlite`.
`LOCAL_MODE=1` lance l'application sans compte ; `DEMO_MODE=1` sert des données
d'exemple.

Sous Windows, `Dev-FindMyMiners.bat` lance le serveur de développement, et
`app/scripts/build-windows.ps1` construit le zip portable, puis le démarre une
fois pour vérifier qu'il fonctionne avant de l'empaqueter.

## Organisation du dépôt

```
.                          documentation et lanceurs Windows
├── app/                   l'application Next.js
│   ├── src/pages/         pages et routes de l'API
│   ├── src/server/        drivers, stockage, alertes, planning
│   ├── src/components/    interface partagée
│   ├── src/lib/           paliers, tarifs, formats, traduction
│   ├── tests/             tests unitaires
│   └── data/              données locales — jamais versionnées
└── docs/                  captures d'écran
```

## Contribuer

Les contributions sont bienvenues, en particulier le pilotage des Antminer et
Whatsminer, et les nouveaux drivers. Voir [CONTRIBUTING.md](CONTRIBUTING.md).
Les changements sont listés dans le [journal des versions](CHANGELOG.md).

## À propos

Développé par [Pixel](https://github.com/Pixelpow), mineur solo français et
opérateur du pool solo [findmyblock.xyz](https://findmyblock.xyz).

## Licence

[MIT](LICENSE)
