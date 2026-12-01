# Contributing to FindMyMiners

Thanks for helping make miner monitoring open and vendor-neutral.

## Getting started

```bash
cd app
npm install
npm run dev          # → http://localhost:3000
```

Node.js ≥ 22.5 is required — the storage layer uses the built-in `node:sqlite`
module.

Set `LOCAL_MODE=1` (in `app/.env`, or with `Dev-FindMyMiners.bat` on Windows) to
run without an account. Then add miners from the dashboard: **Add** for a manual
IP, or the scan button for a network sweep.

## Project layout

```
app/src/server/drivers/      miner protocols, one file per family, + registry
app/src/server/discovery/    mDNS and port-knock pre-scan
app/src/server/              telemetry store, alerts, profitability, auth
app/src/pages/api/miner/     discover / scan / fleet / control / batch-control
app/src/pages/api/agent/     pairing and fleet push (remote access channel)
app/src/lib/                 formatting, i18n, overclock tiers, energy tariffs
app/data/                    local data — never versioned
```

## The most useful contribution: a new driver

If your miner isn't supported, add a driver. It's a single file, and everything
else — discovery, fleet view, control, remote access — picks it up automatically.

Start by reading `app/src/server/drivers/axeos-driver.ts` (HTTP) or
`cgminer-driver.ts` (TCP), then follow the contract in `drivers/types.ts` and
register your file in `drivers/index.ts`.

## Ground rules

- **No telemetry leaves the user's network**, except to their own dashboard.
  Don't add third-party analytics or phone-home calls.
- `detect()` and `poll()` must never throw; `control()` should throw on failure.
- Keep hashrate in TH/s, temperature in °C, power in W when filling a
  `MinerSnapshot`.
- Run `npm test`, `npm run lint` and `npx tsc --noEmit` from `app/` before
  opening a PR. Tuning limits and alerts are covered by tests: extend them when
  you touch that code.
- Match the surrounding code style. No new formatter configs in a feature PR.

## Security

- Never commit anything under `app/data/` — it holds auth hashes, the VAPID
  private key and the SQLite databases. It is gitignored for a reason.
- Never commit a real `.env`. Document new variables in `app/.env.example`.
- Report security issues privately rather than opening a public issue.

## Commits and pull requests

- Small, focused pull requests, with a clear description of the *why*.
- When adding or fixing a driver, name the miner model and firmware version you
  tested against — protocol quirks are very model-specific.
