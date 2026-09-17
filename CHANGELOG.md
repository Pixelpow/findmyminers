# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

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
