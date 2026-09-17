*🇬🇧 English · 🇫🇷 [Français](README.fr.md)*

# FindMyMiners

[![License: MIT](https://img.shields.io/badge/License-MIT-F7931A.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000.svg)](https://nextjs.org)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.5-339933.svg)](https://nodejs.org)
[![Self-hosted](https://img.shields.io/badge/Self--hosted-no%20account-8b827a.svg)](#windows-without-docker-portable-zip)

Self-hosted dashboard to monitor and control your solo Bitcoin miners: Bitaxe,
NerdAxe, Avalon Nano, and any AxeOS or CGMiner device. Open source, built for
home miners. English UI by default, with a one-click FR/EN switch.

It discovers the miners on your local network, watches them in real time, and
lets you control the whole fleet from a single screen. Nothing leaves your
machine: no account, no cloud, no telemetry.

![FindMyMiners dashboard — fleet KPIs, miner table and 24h hashrate](docs/dashboard.jpg)

## Features

- **Real-time dashboard** — fleet KPIs, sortable table, 24h hashrate, per-miner reboot
- **Network discovery** — automatic scan, or add a miner manually by IP
- **Pools** — catalog of verified solo pools, real TCP ping, apply a pool to the
  whole fleet in one click
- **Overclock & undervolt** — per-chip profiles, undervolting and time scheduling
- **Advisor** — prioritized actions: thermal, hashrate drift, offline miners
- **Records** — best shares per miner and per account
- **Alerts** — thermal, hashrate drop, pool down, sent to a Discord or Slack
  webhook, to Telegram, or as browser push notifications
- **Electricity tariff** — French regulated tariffs built in (Base, peak/off-peak,
  Tempo). Because a miner runs around the clock, the price shown is the weighted
  average actually paid over a year, not a headline rate
- **Optional Windows agent** for remote networks

![Overclock and undervolt — per-chip tiers and quick apply](docs/overclock.jpg)

> Built for solo mining: profitability estimates are hidden by default and can be
> enabled in Settings. The dashboard highlights your best difficulty instead —
> the metric that matters when every hash is a lottery ticket.

## Docker install (recommended)

```bash
git clone https://github.com/Pixelpow/findmyminers.git
cd findmyminers/app
docker compose up -d --build
# → http://localhost:3000
```

To scan the LAN without an agent, uncomment `network_mode: host` in
`docker-compose.yml` (Linux). Data persists in the `findmyminers-data` volume.

## Windows without Docker (portable zip)

1. Download `FindMyMiners-win64.zip` from the [Releases](../../releases)
2. Unzip anywhere
3. Double-click `Demarrer-FindMyMiners.bat` → your browser opens at
   `http://localhost:3000`

Node.js is bundled in the zip — no installation required. No login (self-hosted
local mode); your data stays in `app\data`.

## Development

```bash
cd app
npm install
npm run dev     # → http://localhost:3000
```

Requires Node.js ≥ 22.5: the storage layer uses the built-in `node:sqlite`
module, available from that version.

Copy `app/.env.example` to `app/.env` and adjust what you need — every variable
is optional. For a local run without an account, set `LOCAL_MODE=1`.

On Windows, `Dev-FindMyMiners.bat` starts the dev server with that variable
already set, and `Build-FindMyMiners.bat` compiles the production build.

## Project layout

```
.                          repo root: docs, Windows launchers
├── app/                   the Next.js application
│   ├── src/pages/         routes and API endpoints
│   ├── src/server/        drivers, storage, alerts, profitability
│   ├── src/components/    shared UI
│   └── data/              local data — never versioned
└── node/                  Node runtime bundled in the Windows zip
```

## Supported miners

Each miner family is an isolated *driver*, in `app/src/server/drivers/`.
Adding support for a miner means adding one file.

| Driver | Protocol | Read | Control |
|---|---|---|---|
| `axeos` | HTTP 80 (Bitaxe, NerdAxe, NerdQAxe, PiAxe, QAxe…) | ✅ | ✅ fan, frequency, voltage, pool, reboot |
| `cgminer` | TCP 4028 (Avalon Nano/Mini, generic) | ✅ | ✅ fan, mode, target temp, pool, reboot |
| `antminer` | TCP 4028 (BMMiner) | ✅ | contributions welcome |
| `whatsminer` | TCP 4028 (btminer) | ✅ | contributions welcome |

## Environment variables

All optional — see [`app/.env.example`](app/.env.example) for the full list.

```bash
LOCAL_MODE=1                 # self-hosted, no-login mode (default in the zip)
AGENT_SHARED_KEY=            # shared key between dashboard and agent
ALERT_WEBHOOK_URL=           # Discord/Slack webhook
ALERT_TELEGRAM_BOT_TOKEN=    # + ALERT_TELEGRAM_CHAT_ID for Telegram
ALERT_TEMP_THRESHOLD_C=90
ALERT_HASHRATE_DROP_RATIO=0.7
```

## Contributing

Contributions are welcome, especially Antminer and Whatsminer control, and new
drivers. See [CONTRIBUTING.md](CONTRIBUTING.md).

## About

Built by [Pixel](https://github.com/Pixelpow), French solo miner and operator of
the [findmyblock.xyz](https://findmyblock.xyz) solo pool.

## License

[MIT](LICENSE)
