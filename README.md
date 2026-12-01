*English · [Français](README.fr.md)*

# FindMyMiners

[![License: MIT](https://img.shields.io/badge/License-MIT-F7931A.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000.svg)](https://nextjs.org)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.5-339933.svg)](https://nodejs.org)
[![Self-hosted](https://img.shields.io/badge/Self--hosted-no%20account-8b827a.svg)](#windows-portable-zip)

A self-hosted dashboard to monitor and control home Bitcoin miners: Bitaxe,
NerdAxe, NerdQAxe, Hammer THOR, Avalon Nano, and any AxeOS or CGMiner device.

FindMyMiners discovers the miners on your local network, watches them around
the clock and lets you run the whole fleet from one screen. It runs on your own
machine: no account, no cloud, no telemetry.

![Fleet page: what needs attention, fleet figures and the miner table](docs/dashboard.jpg)

## Features

**Monitoring**

- Fleet page with what needs attention first: offline miners, overheating,
  chips in trouble
- Per-miner page: hashrate against what the frequency promises, temperatures,
  power draw, per-chip health, and its own event history
- Temperature matrix across the fleet and over time
- Network discovery by scan, or by IP address

**Tuning**

- Frequency and voltage tiers per chip family, bounded by hardware limits
- Auto-tune bench that steps through settings and reports the best point
- A tuning that takes a miner down or makes its chips fail is rolled back
  automatically
- Measured history of each setting a miner actually ran, most efficient first
- Firmware updates for AxeOS and NerdQAxe, one miner or the whole series

**Scheduling**

- Idle windows by day and hour, per miner or fleet-wide
- Idle on French Tempo days, optionally limited to peak hours
- Tuning tiers by time slot

**Pools and coins**

- Catalog of solo pools with a real TCP ping, applied to the fleet in one click
- Fallback pools, and detection of the mined coin (BTC, BCH and others)
- Detects a miner that hashes for a pool that does not see it

**Alerts and reports**

- Overheating, hashrate drop, pool loss, chip errors, miner offline
- Outage diagnosis: ping tells a crashed firmware from a power or Wi-Fi loss,
  and miners that dropped together are reported as a single outage
- Sent to Discord or Slack, to Telegram, or as push notifications
- Daily, weekly and monthly reports; a block-found alert

**Costs**

- Real electricity cost per miner and for the fleet
- French regulated tariffs built in (Base, peak/off-peak, Tempo), priced as the
  average actually paid by a machine running around the clock

**Remote access (optional)**

- Pair a home install with a server you host to view and control the fleet away
  from home
- Accounts with two-factor authentication, backup codes and email confirmation

The interface is available in English and French, in a light and a dark theme.

![Tuning page: current settings against stock, and the auto-tune bench](docs/overclock.jpg)

> Built for solo mining: profitability estimates are hidden by default and can
> be enabled in Settings. The dashboard highlights your best difficulty — the
> figure that matters when every hash is a lottery ticket.

## Installation

### Windows (portable zip)

1. Download `FindMyMiners-win64.zip` from the [Releases](../../releases) page.
2. Unzip it anywhere.
3. Double-click `Demarrer-FindMyMiners.bat`. Your browser opens on
   `http://localhost:3000`.

Node.js is bundled; there is nothing to install. Your settings and history stay
in `app\data`.

The zip also contains `Installer-demarrage-auto.bat`, to start FindMyMiners with
Windows, and `Installer-surveillance.bat`, to restart it if it stops.

### Docker

```bash
git clone https://github.com/Pixelpow/findmyminers.git
cd findmyminers/app
docker compose up -d --build
# → http://localhost:3000
```

To scan the local network from the container, uncomment `network_mode: host` in
`docker-compose.yml` (Linux only). Data is kept in the `findmyminers-data`
volume.

### Updating

Everything you need to keep is in `app\data` (or the Docker volume).

1. Stop FindMyMiners.
2. Unzip the new version into a new folder.
3. Copy your previous `app\data` folder over the empty one, along with
   `app\.env` if you created one.
4. Start the new version.

The installed version is shown in Settings › Data.

## Supported miners

Each miner family is an isolated driver in `app/src/server/drivers/`. Supporting
a new miner means adding one file.

| Driver | Protocol | Monitoring | Control |
|---|---|---|---|
| `axeos` | HTTP (Bitaxe, NerdAxe, NerdQAxe, PiAxe, QAxe…) | Yes | Fan, frequency, voltage, pools, pause, reboot |
| `thoros` | HTTP (Hammer THOR) | Yes | Fan, frequency, voltage, pools, reboot |
| `cgminer` | TCP 4028 (Avalon Nano/Mini, generic) | Yes | Fan, mode, target temperature, pools, reboot |
| `antminer` | TCP 4028 (BMMiner) | Yes | Contributions welcome |
| `whatsminer` | TCP 4028 (btminer) | Yes | Contributions welcome |

> Overclocking is at your own risk. FindMyMiners bounds every value by the
> limits of the chip family and leaves models it does not know untouched, but
> too high a voltage or weak cooling can still wear or damage hardware.

## Configuration

Every setting is optional and most are available in the interface. The full
list of environment variables is in [`app/.env.example`](app/.env.example).

```bash
LOCAL_MODE=1                 # self-hosted, no account (default in the zip)
ALLOWED_HOSTS=               # extra host names allowed to reach the app
ALERT_WEBHOOK_URL=           # Discord or Slack webhook
ALERT_TELEGRAM_BOT_TOKEN=    # with ALERT_TELEGRAM_CHAT_ID, for Telegram
PUBLIC_URL=                  # public address, for a server with accounts
```

## Development

```bash
cd app
npm install
npm run dev      # → http://localhost:3000
npm test         # unit tests
npm run lint
npm run build    # production build
```

Node.js ≥ 22.5 is required: storage uses the built-in `node:sqlite` module. Set
`LOCAL_MODE=1` to run without an account; `DEMO_MODE=1` serves sample data.

On Windows, `Dev-FindMyMiners.bat` starts the development server and
`app/scripts/build-windows.ps1` builds the portable zip, then starts it once to
check that it runs before packaging it.

## Repository layout

```
.                          documentation and Windows launchers
├── app/                   the Next.js application
│   ├── src/pages/         pages and API routes
│   ├── src/server/        drivers, storage, alerts, scheduling
│   ├── src/components/    shared interface
│   ├── src/lib/           tuning tiers, tariffs, formatting, i18n
│   ├── tests/             unit tests
│   └── data/              local data — never versioned
└── docs/                  screenshots
```

## Contributing

Contributions are welcome, in particular control for Antminer and Whatsminer,
and new drivers. See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in
the [changelog](CHANGELOG.md).

## About

Developed by [Pixel](https://github.com/Pixelpow), a French solo miner and
operator of the solo pool [findmyblock.xyz](https://findmyblock.xyz).

## License

[MIT](LICENSE)
