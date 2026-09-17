*🇫🇷 Français · 🇬🇧 [English](README.md)*

# FindMyMiners

[![Licence : MIT](https://img.shields.io/badge/Licence-MIT-F7931A.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000.svg)](https://nextjs.org)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.5-339933.svg)](https://nodejs.org)
[![Auto-hébergé](https://img.shields.io/badge/Auto--h%C3%A9berg%C3%A9-sans%20compte-8b827a.svg)](#windows-sans-docker-zip-portable)

Tableau de bord auto-hébergé pour surveiller et piloter tes mineurs Bitcoin solo :
Bitaxe, NerdAxe, Avalon Nano, et tout appareil AxeOS ou CGMiner. Open source,
pensé pour le minage à la maison. Interface en anglais par défaut, bascule FR/EN
en un clic.

Il découvre les mineurs de ton réseau local, les surveille en temps réel et te
laisse piloter toute la flotte depuis un seul écran. Rien ne sort de ta machine :
pas de compte, pas de cloud, aucune télémétrie.

![Tableau de bord FindMyMiners — indicateurs de flotte, tableau des mineurs et hashrate 24 h](docs/dashboard.jpg)

## Fonctionnalités

- **Tableau de bord temps réel** — indicateurs de flotte, tableau triable,
  hashrate 24 h, redémarrage par mineur
- **Découverte réseau** — scan automatique, ou ajout manuel par IP
- **Pools** — catalogue de pools solo vérifiés, ping TCP réel, application d'un
  pool à toute la flotte en un clic
- **Overclock & undervolt** — profils par puce, sous-voltage et planification horaire
- **Conseiller** — actions priorisées : thermique, dérive de hashrate, mineurs hors ligne
- **Records** — meilleurs partages par mineur et par compte
- **Alertes** — thermique, chute de hashrate, pool injoignable, envoyées vers un
  webhook Discord ou Slack, vers Telegram, ou en notification navigateur
- **Tarif d'électricité** — les tarifs réglementés français intégrés (Base,
  heures pleines/creuses, Tempo). Un mineur tournant 24 h/24, le prix affiché est
  la moyenne réellement payée sur l'année, pas un prix d'affiche
- **Agent Windows optionnel** pour les réseaux distants

![Overclock et undervolt — paliers par puce et application rapide](docs/overclock.jpg)

> Pensé pour le solo : les estimations de rentabilité sont masquées par défaut et
> s'activent dans les Paramètres. Le tableau de bord met en avant ton meilleur
> diff — la métrique qui compte quand chaque hash est un ticket de loterie.

## Installation Docker (recommandée)

```bash
git clone https://github.com/Pixelpow/findmyminers.git
cd findmyminers/app
docker compose up -d --build
# → http://localhost:3000
```

Pour scanner le réseau local sans agent, décommente `network_mode: host` dans
`docker-compose.yml` (Linux). Les données persistent dans le volume
`findmyminers-data`.

## Windows sans Docker (zip portable)

1. Télécharge `FindMyMiners-win64.zip` depuis les [Releases](../../releases)
2. Dézippe où tu veux
3. Double-clique sur `Demarrer-FindMyMiners.bat` → le navigateur s'ouvre sur
   `http://localhost:3000`

Node.js est embarqué dans le zip, rien à installer. Aucune connexion requise
(mode local auto-hébergé) ; tes données restent dans `app\data`.

## Développement

```bash
cd app
npm install
npm run dev     # → http://localhost:3000
```

Nécessite Node.js ≥ 22.5 : le stockage utilise le module natif `node:sqlite`,
disponible à partir de cette version.

Copie `app/.env.example` vers `app/.env` et ajuste ce dont tu as besoin — toutes
les variables sont optionnelles. Pour un lancement local sans compte, mets
`LOCAL_MODE=1`.

Sous Windows, `Dev-FindMyMiners.bat` lance le serveur de développement avec cette
variable déjà posée, et `Build-FindMyMiners.bat` compile la version de production.

## Organisation du dépôt

```
.                          racine : documentation, lanceurs Windows
├── app/                   l'application Next.js
│   ├── src/pages/         routes et points d'entrée API
│   ├── src/server/        drivers, stockage, alertes, rentabilité
│   ├── src/components/    interface partagée
│   └── data/              données locales — jamais versionnées
└── node/                  runtime Node embarqué dans le zip Windows
```

## Mineurs supportés

Chaque famille de mineurs est un *driver* isolé, dans `app/src/server/drivers/`.
Ajouter le support d'un mineur revient à ajouter un fichier.

| Driver | Protocole | Lecture | Pilotage |
|---|---|---|---|
| `axeos` | HTTP 80 (Bitaxe, NerdAxe, NerdQAxe, PiAxe, QAxe…) | ✅ | ✅ ventilateur, fréquence, tension, pool, reboot |
| `cgminer` | TCP 4028 (Avalon Nano/Mini, générique) | ✅ | ✅ ventilateur, mode, température cible, pool, reboot |
| `antminer` | TCP 4028 (BMMiner) | ✅ | contributions bienvenues |
| `whatsminer` | TCP 4028 (btminer) | ✅ | contributions bienvenues |

## Variables d'environnement

Toutes optionnelles — la liste complète est dans [`app/.env.example`](app/.env.example).

```bash
LOCAL_MODE=1                 # mode local auto-hébergé, sans compte (défaut du zip)
AGENT_SHARED_KEY=            # clé partagée entre le dashboard et l'agent
ALERT_WEBHOOK_URL=           # webhook Discord/Slack
ALERT_TELEGRAM_BOT_TOKEN=    # + ALERT_TELEGRAM_CHAT_ID pour Telegram
ALERT_TEMP_THRESHOLD_C=90
ALERT_HASHRATE_DROP_RATIO=0.7
```

## Contribuer

Les contributions sont bienvenues, en particulier le pilotage Antminer et
Whatsminer, et les nouveaux drivers. Voir [CONTRIBUTING.md](CONTRIBUTING.md).

## À propos

Développé par [Pixel](https://github.com/Pixelpow), mineur solo français et
opérateur du pool solo [findmyblock.xyz](https://findmyblock.xyz).

## Licence

[MIT](LICENSE)
