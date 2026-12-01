# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] — 2026-11-30

### Added

- **Remote access.** A home install can be paired with a central server to
  view and control the fleet away from home. Accounts on that server get
  two-factor authentication (TOTP, with a QR code drawn in the page and backup
  codes), a forgotten-password link and email address confirmation at signup.
- **Update notices.** The installed version is shown in Settings › Data, and a
  banner announces a newer published version.
- **Idle explained.** A miner in idle now says why and until when ("Tempo red
  day · resumes tomorrow at 6"), on the fleet page and on the miner page. The
  Tempo idle can be limited to peak hours (6 am – 10 pm).
- **Measured tunings.** The miner page lists the frequency / voltage settings
  the miner actually ran over the last 14 days, most efficient first.
- **Mined coin detection** from the payout address, the pool name and its URL.
- **Outage diagnosis.** Ping tells a crashed firmware from a power or Wi-Fi
  loss; miners that dropped together are reported as one outage, with a hint
  about its likely cause.
- Block-found alert, weekly report, cost per miner, nightly configuration
  backup, `/api/metrics`, a large-screen `/ambiance` page, and watchdog
  scripts that restart the app if it stops.
- An automatic test suite (`npm test`) covering tuning limits, alerts, the QR
  code generator and number formats.

### Changed

- **Navigation reduced to four entries**: Fleet, Tuning, Journal, Settings.
  Sister pages are tabs; the miner page has two tabs, Status and Control.
- **A single theme, Relevé, in light and dark**, following the system setting
  by default. Observatoire, Mempool, Titane and Forge are gone.
- Numbers follow the interface language: decimal comma and "1,24 €" in French.
- Payout addresses are shortened in the records.
- The Windows zip now ships the launcher, the read-me and the helper scripts
  from the repository, and reuses the bundled `node.exe`.
- Next.js 16.4.6; production builds use webpack.

### Fixed

- **THOR P2 was sent a tuning profile it does not support**; it is now left
  untouched. A tuning that takes a miner down or makes its chips fail is rolled
  back automatically.
- A miner that was already down was announced "back online" when it entered
  idle, and its alert went silent.
- Outages were announced again after every restart of the app.
- The advisor reported idle miners as failing.

## [1.0.0] — 2026-09-18

First public release.

### Added

- **Electricity tariff selector** (Settings › Preferences). French regulated
  tariffs are built in: Base, peak/off-peak, and Tempo — the latter both running
  continuously and paused on red days. Since a miner runs around the clock, the
  price used is the average actually paid over a year, weighted by the hours
  spent in each rate band, rather than a headline rate. A discount field covers
  market offers indexed on the regulated tariff. Grid in force: 1 August 2026.
- **Keyboard shortcuts help**, opened with `?`.
- **Alerts** now has its own menu entry, with a badge counting recent events.
- `.env.example` documenting every environment variable the code reads.
- Windows helper scripts: `Dev-FindMyMiners.bat` and `Build-FindMyMiners.bat`.

### Changed

- **Visual identity** aligned with the [findmyblock.xyz](https://findmyblock.xyz)
  solo pool: warm near-black background, bone text, copper micro-labels, orange
  accent, gold reserved for difficulty values. Flat cards with crisp borders
  replace the heavy glass panels.
- **Navigation** grouped into three sections — Monitor, Operate, Analyze —
  instead of a flat list of five entries. Automation moved out of Settings into
  Operate.
- **Fleet filter** now shows its three options as segments instead of cycling
  blindly through them on click.
- The miner detail page uses the full window width instead of a 980 px column.
- The live feed on the dashboard is trimmed to five events, now that the full
  history has its own page.

### Fixed

- Sparkline scale was pinned to zero, which rendered a stable fleet as a solid
  orange block. It is now relative to the range of the series.
- Number separators no longer depend on the browser locale, so difficulty values
  and hashrates share one notation.
- Removed a duplicate difficulty formatter in the miner detail page.
- Type declarations for `node:sqlite` generics, needed since `@types/node` 22.

### Removed

- The permanent "mainnet synced" banner. Only the offline state is shown now.
- `/profitability`, a client-side redirect, replaced by a server redirect.
