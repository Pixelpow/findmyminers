/**
 * Mock data for DEMO_MODE — returns realistic fleet, wallet, and alert data
 * so the dashboard can be previewed without real miners on the network.
 */

function sparkline(base: number, variance: number, points = 48): number[] {
  return Array.from({ length: points }, (_, i) =>
    Math.max(0, base + (Math.sin(i * 0.4) * variance * 0.6) + (Math.random() - 0.5) * variance)
  );
}

const NOW = Date.now();

const SMALL_MINER_CAPABILITIES = ['reboot', 'fan', 'smart-speed', 'frequency', 'voltage', 'setpool', 'setfallback'];

/**
 * Petit mineur du bureau (Bitaxe, NerdQAxe, THOR) : de quoi montrer la mise a
 * jour de firmware et ses refus (firmware derive, carte inconnue, ThorOS).
 */
function smallMiner(spec: {
  id: string;
  name: string;
  ip: string;
  model: string;
  protocol: 'axeos' | 'thoros';
  firmware: string;
  chipType: string;
  hashrateTHs: number;
  powerW: number;
  tempAvg: number;
  fanRpm: number;
  frequencyMHz: number;
  coreVoltageMV: number;
  bestShare: number;
  accepted: number;
  healthScore: number;
}) {
  const elecEur = (spec.powerW / 1000) * 24 * 0.2;
  return {
    id: spec.id,
    name: spec.name,
    group: 'Bureau',
    ip: spec.ip,
    port: 80,
    model: spec.model,
    protocol: spec.protocol,
    firmware: spec.firmware,
    chipType: spec.chipType,
    capabilities: SMALL_MINER_CAPABILITIES,
    frequencyMHz: spec.frequencyMHz,
    coreVoltageMV: spec.coreVoltageMV,
    online: true,
    poolUrl: 'stratum+tcp://public-pool.io:21496',
    latest: {
      ts: NOW,
      hashrateTHs: spec.hashrateTHs,
      tempAvg: spec.tempAvg,
      tempMax: spec.tempAvg + 6,
      powerW: spec.powerW,
      bestShare: spec.bestShare,
      lastDiff: 4096,
      diffAccepted: spec.accepted,
      diffRejected: 2,
      stale: 0,
      rejected: 2,
      accepted: spec.accepted,
      hardwareErrors: 0,
      poolAlive: true,
    },
    fanRpm: spec.fanRpm,
    noisedB: undefined,
    luck: undefined,
    sparkline24h: sparkline(spec.hashrateTHs, spec.hashrateTHs * 0.05),
    daysSinceMaintenance: 12,
    stats: { avgHashrate24h: spec.hashrateTHs, avgTemp24h: spec.tempAvg, uptimeRatio: 0.999, totalPoints24h: 48, healthScore: spec.healthScore },
    profitability: { dailyNetEur: -Math.round(elecEur * 0.9 * 100) / 100, dailyBtc: spec.hashrateTHs * 0.0000003, dailyElecCostEur: Math.round(elecEur * 100) / 100 },
  };
}

export const DEMO_FLEET = {
  fleet: [
    {
      id: 'demo-rack-04a-01',
      name: 'RACK-04A-01',
      group: 'Garage',
      ip: '192.168.1.101',
      port: 4028,
      model: 'Antminer S19 XP',
      online: true,
      poolUrl: 'stratum+tcp://solo.ckpool.org:3333',
      latest: {
        ts: NOW,
        hashrateTHs: 141,
        tempAvg: 68,
        tempMax: 72,
        powerW: 3010,
        bestShare: 8_420_000_000,
        lastDiff: 65536,
        diffAccepted: 42000,
        diffRejected: 12,
        stale: 3,
        rejected: 8,
        accepted: 18420,
        hardwareErrors: 0,
        poolAlive: true,
      },
      fanRpm: 4200,
      noisedB: undefined,
      luck: 1.42,
      sparkline24h: sparkline(141, 8),
      daysSinceMaintenance: 22,
      stats: { avgHashrate24h: 139.5, avgTemp24h: 67, uptimeRatio: 0.998, totalPoints24h: 48, healthScore: 96 },
      profitability: { dailyNetEur: 2.8, dailyBtc: 0.000042, dailyElecCostEur: 16.1 },
      // Deux puces, la seconde fait l'essentiel des erreurs (comme un GammaGT).
      chips: {
        chips: [
          { hashrateGHs: 1012.8, domainsGHs: [255.1, 249.3, 251.7, 256.7], errorCount: 532_036 },
          { hashrateGHs: 959.5, domainsGHs: [228.5, 241.4, 268.0, 221.6], errorCount: 2_172_281 },
        ],
        expectedPerChipGHs: 999.6,
        errorRatePct: 5.31,
        rejectReasons: [{ message: 'Job not found', count: 4 }],
      },
    },
    {
      id: 'demo-rack-04a-02',
      name: 'RACK-04A-02',
      group: 'Garage',
      ip: '192.168.1.102',
      port: 4028,
      model: 'Antminer S19 XP',
      online: true,
      poolUrl: 'stratum+tcp://solo.ckpool.org:3333',
      latest: {
        ts: NOW,
        hashrateTHs: 139,
        tempAvg: 70,
        tempMax: 74,
        powerW: 2980,
        bestShare: 5_100_000_000,
        lastDiff: 65536,
        diffAccepted: 39200,
        diffRejected: 8,
        stale: 2,
        rejected: 5,
        accepted: 17800,
        hardwareErrors: 0,
        poolAlive: true,
      },
      fanRpm: 4400,
      noisedB: undefined,
      luck: 1.28,
      sparkline24h: sparkline(139, 6),
      daysSinceMaintenance: 15,
      stats: { avgHashrate24h: 138.2, avgTemp24h: 69, uptimeRatio: 0.997, totalPoints24h: 48, healthScore: 94 },
      profitability: { dailyNetEur: 2.6, dailyBtc: 0.000040, dailyElecCostEur: 15.9 },
      // Quatre puces avec leur temperature (comme un NerdQX), une plus chaude.
      chips: {
        chips: [{ tempC: 59.2 }, { tempC: 61.2 }, { tempC: 62.1 }, { tempC: 73.4 }],
      },
    },
    {
      id: 'demo-rack-04b-12',
      name: 'RACK-04B-12',
      group: 'Atelier',
      ip: '192.168.1.112',
      port: 4028,
      model: 'Whatsminer M50S',
      online: true,
      poolUrl: 'stratum+tcp://solo.ckpool.org:3333',
      latest: {
        ts: NOW,
        hashrateTHs: 92,
        tempAvg: 88,
        tempMax: 91,
        powerW: 3420,
        bestShare: 1_200_000_000,
        lastDiff: 65536,
        diffAccepted: 28100,
        diffRejected: 42,
        stale: 18,
        rejected: 31,
        accepted: 12400,
        hardwareErrors: 3,
        poolAlive: true,
      },
      fanRpm: 6200,
      noisedB: 78,
      luck: 0.64,
      sparkline24h: sparkline(92, 25),
      daysSinceMaintenance: 105,
      stats: { avgHashrate24h: 98.1, avgTemp24h: 85, uptimeRatio: 0.92, totalPoints24h: 48, healthScore: 52 },
      profitability: { dailyNetEur: -1.2, dailyBtc: 0.000018, dailyElecCostEur: 18.3 },
    },
    {
      id: 'demo-rack-04c-05',
      name: 'RACK-04C-05',
      group: 'Atelier',
      ip: '192.168.1.105',
      port: 4028,
      model: 'Antminer S19j Pro',
      online: true,
      poolUrl: 'stratum+tcp://pool.foundrydigital.com:3333',
      latest: {
        ts: NOW,
        hashrateTHs: 104,
        tempAvg: 62,
        tempMax: 66,
        powerW: 2950,
        bestShare: 3_800_000_000,
        lastDiff: 65536,
        diffAccepted: 34500,
        diffRejected: 5,
        stale: 1,
        rejected: 3,
        accepted: 15200,
        hardwareErrors: 0,
        poolAlive: true,
      },
      fanRpm: 3800,
      noisedB: undefined,
      luck: 1.08,
      sparkline24h: sparkline(104, 5),
      daysSinceMaintenance: 8,
      stats: { avgHashrate24h: 103.8, avgTemp24h: 61, uptimeRatio: 0.999, totalPoints24h: 48, healthScore: 98 },
      profitability: { dailyNetEur: 1.4, dailyBtc: 0.000028, dailyElecCostEur: 15.8 },
    },
    {
      id: 'demo-rack-04c-06',
      name: 'RACK-04C-06',
      group: 'Atelier',
      ip: '192.168.1.106',
      port: 4028,
      model: 'Antminer S19j Pro',
      online: false,
      poolUrl: '',
      latest: {
        ts: NOW - 720_000,
        hashrateTHs: 0,
        tempAvg: 22,
        tempMax: 22,
        powerW: 0,
        bestShare: 0,
        lastDiff: 0,
        diffAccepted: 0,
        diffRejected: 0,
        stale: 0,
        rejected: 0,
        accepted: 0,
        hardwareErrors: 14,
        poolAlive: false,
      },
      fanRpm: 0,
      noisedB: undefined,
      luck: undefined,
      sparkline24h: [],
      daysSinceMaintenance: 62,
      stats: { avgHashrate24h: 0, avgTemp24h: 22, uptimeRatio: 0, totalPoints24h: 0, healthScore: 0 },
      profitability: null,
    },
    {
      id: 'demo-rack-04d-01',
      name: 'RACK-04D-01',
      ip: '192.168.1.121',
      port: 4028,
      model: 'Whatsminer M50S',
      online: true,
      poolUrl: 'stratum+tcp://pool.foundrydigital.com:3333',
      latest: {
        ts: NOW,
        hashrateTHs: 126,
        tempAvg: 76,
        tempMax: 80,
        powerW: 3380,
        bestShare: 6_700_000_000,
        lastDiff: 65536,
        diffAccepted: 38900,
        diffRejected: 9,
        stale: 4,
        rejected: 7,
        accepted: 16800,
        hardwareErrors: 0,
        poolAlive: true,
      },
      fanRpm: 5400,
      noisedB: 74,
      luck: 1.18,
      sparkline24h: sparkline(126, 10),
      daysSinceMaintenance: 34,
      stats: { avgHashrate24h: 125.2, avgTemp24h: 75, uptimeRatio: 0.996, totalPoints24h: 48, healthScore: 88 },
      profitability: { dailyNetEur: 1.8, dailyBtc: 0.000034, dailyElecCostEur: 18.1 },
    },
    smallMiner({
      id: 'demo-bitaxe-gamma', name: 'BITAXE-GAMMA', ip: '192.168.1.151', model: 'Bitaxe Gamma', protocol: 'axeos',
      firmware: 'v2.13.1', chipType: 'BM1370', hashrateTHs: 1.07, powerW: 15.4, tempAvg: 52, fanRpm: 3600,
      frequencyMHz: 525, coreVoltageMV: 1150, bestShare: 1_730_000_000, accepted: 8547, healthScore: 95,
    }),
    // Sa mise a jour simulee echoue (le mineur refuse l'image) : voir server/firmware-ota-demo.
    smallMiner({
      id: 'demo-bitaxe-supra', name: 'BITAXE-SUPRA', ip: '192.168.1.156', model: 'Bitaxe Supra', protocol: 'axeos',
      firmware: 'v2.13.1', chipType: 'BM1368', hashrateTHs: 0.7, powerW: 12.1, tempAvg: 50, fanRpm: 3300,
      frequencyMHz: 490, coreVoltageMV: 1166, bestShare: 640_000_000, accepted: 6120, healthScore: 92,
    }),
    smallMiner({
      id: 'demo-nerdqaxe', name: 'NERDQAXE-01', ip: '192.168.1.152', model: 'NerdQAxe++', protocol: 'axeos',
      firmware: 'v1.1.0-alpha2', chipType: 'BM1370', hashrateTHs: 4.8, powerW: 76, tempAvg: 61, fanRpm: 2100,
      frequencyMHz: 500, coreVoltageMV: 1080, bestShare: 4_120_000_000, accepted: 22310, healthScore: 93,
    }),
    smallMiner({
      id: 'demo-bitaxe-serpentx', name: 'BITAXE-DUAL', ip: '192.168.1.153', model: 'Bitaxe Gamma', protocol: 'axeos',
      firmware: 'SerpentX-DualPool-1.6', chipType: 'BM1370', hashrateTHs: 1.05, powerW: 15.2, tempAvg: 47, fanRpm: 1520,
      frequencyMHz: 525, coreVoltageMV: 1080, bestShare: 1_170_000_000, accepted: 22459, healthScore: 96,
    }),
    smallMiner({
      id: 'demo-gamma-gt', name: 'GAMMA-GT', ip: '192.168.1.154', model: 'Bitaxe GT', protocol: 'axeos',
      firmware: 'v2.12.0', chipType: 'BM1370', hashrateTHs: 2.0, powerW: 44.2, tempAvg: 61, fanRpm: 1160,
      frequencyMHz: 490, coreVoltageMV: 1100, bestShare: 12_400_000_000, accepted: 9055, healthScore: 90,
    }),
    smallMiner({
      id: 'demo-thor-x1', name: 'THOR-X1', ip: '192.168.1.155', model: 'THOR X1', protocol: 'thoros',
      firmware: '1.0.6', chipType: 'BM1373', hashrateTHs: 1.88, powerW: 19.3, tempAvg: 45, fanRpm: 3390,
      frequencyMHz: 325, coreVoltageMV: 945, bestShare: 980_000_000, accepted: 4120, healthScore: 94,
    }),
  ],
  totals: {
    miners: 12,
    online: 11,
    offline: 1,
    hashrateTHs: 613.5,
    powerW: 15922,
    dailyNetEur: 7.1,
    dailyBtc: 0.000162,
    avgTempC: 72.4,
    totalDiffAccepted: 182700,
    totalAccepted: 80620,
    bestShareFleet: 8_420_000_000,
  },
  nightModeActive: false,
  vacationMode: false,
  autoReboot: true,
};

export const DEMO_WALLETS = {
  wallets: [
    { address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', balanceSats: 4_192_834_00, balanceBtc: 4.19283400, error: null },
    { address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', balanceSats: 82_410_000, balanceBtc: 0.82410000, error: null },
  ],
};

export const DEMO_ALERTS = {
  events: [
    { ts: NOW - 720_000, type: 'hashrate-drop', minerId: 'demo-rack-04c-06', minerName: 'RACK-04C-06', message: 'RACK-04C-06 is unresponsive — hashboard failure detected. Require manual reboot.', resolved: false },
    { ts: NOW - 2_520_000, type: 'thermal', minerId: 'demo-rack-04b-12', minerName: 'RACK-04B-12', message: 'Thermal threshold reached — RACK-04B-12 operating at 88°C. Ambient flow restricted.', resolved: false },
    { ts: NOW - 8_100_000, type: 'maintenance', minerId: 'demo-rack-04b-12', minerName: 'RACK-04B-12', message: 'Firmware OTA available — Braiins OS+ v23.10 ready for batch update (5 units).', resolved: false },
    { ts: NOW - 14_400_000, type: 'anomaly', minerId: 'demo-rack-04a-01', minerName: 'RACK-04A-01', message: 'Share difficulty spike detected — best share jumped 3x above rolling average.', resolved: true },
    { ts: NOW - 43_200_000, type: 'daily-report', minerId: '', minerName: '', message: 'Daily fleet report: 5/6 miners online, avg hashrate 120.4 TH/s, 1 thermal warning.', resolved: true },
  ],
  total: 5,
};

/**
 * Ce que la demonstration a change, en memoire seulement : versions apres une
 * mise a jour de firmware simulee, evenements qu'elle a ajoutes au journal
 * fictif, alertes effacees du journal d'alertes, veilles. Rien n'est ecrit sur
 * le disque.
 */
type DemoPowerMode = 'mining' | 'idle' | 'stopped';
type DemoState = {
  firmware: Map<string, string>;
  events: Array<Record<string, unknown>>;
  deletedAlerts: Set<string>;
  power: Map<string, DemoPowerMode>;
};

function demoState(): DemoState {
  const shared = globalThis as typeof globalThis & { __fmmDemoState?: Partial<DemoState> };
  const state = (shared.__fmmDemoState ??= {});
  state.firmware ??= new Map();
  state.events ??= [];
  state.deletedAlerts ??= new Set();
  state.power ??= new Map();
  return state as DemoState;
}

/**
 * Comment ce mineur de demo s'arrete : `pause` pour AxeOS 2.15 et plus
 * (BITAXE-GAMMA apres sa mise a jour simulee) et le derive SerpentX, qui
 * publient `miningPaused` ; `shutdown` pour le firmware NerdQAxe, qui coupe sa
 * carte et publie `shutdown` ; null s'il ne sait que ralentir.
 */
function demoStandby(minerId: string): 'pause' | 'shutdown' | null {
  const entry = DEMO_FLEET.fleet.find((m) => m.id === minerId);
  if (!entry || !('protocol' in entry) || entry.protocol !== 'axeos') return null;
  const firmware = demoFirmwareOf(minerId) ?? '';
  if (/^serpentx/i.test(firmware)) return 'pause';
  if (/nerd/i.test(entry.model) && /^v?1\./i.test(firmware)) return 'shutdown';
  const match = /^v?2\.(\d+)\.\d+/i.exec(firmware);
  return match && Number(match[1]) >= 15 ? 'pause' : null;
}

/**
 * Veille simulee (/api/miner/power en DEMO_MODE) : `pause` quand la puce
 * s'arrete, `shutdown` quand la carte est coupee, `slow` quand elle n'est que
 * ralentie, `unsupported` pour un mineur sans reglage de frequence, null pour
 * un identifiant inconnu.
 */
export function setDemoPower(minerId: string, mode: DemoPowerMode): 'pause' | 'shutdown' | 'slow' | 'unsupported' | null {
  const entry = DEMO_FLEET.fleet.find((m) => m.id === minerId);
  if (!entry) return null;
  const standby = demoStandby(minerId);
  const tunable = 'capabilities' in entry && entry.capabilities.includes('frequency');
  if (mode !== 'mining' && !standby && !tunable) return 'unsupported';
  demoState().power.set(minerId, mode);
  return standby ?? 'slow';
}

/**
 * La flotte de demonstration, veilles simulees comprises : une puce en pause
 * ou une carte coupee tombe a 0 TH/s et a quelques watts (ESP32 et
 * ventilateur) ; une puce ralentie perd environ un quart de son hashrate et un
 * tiers de sa conso.
 */
export function demoFleet() {
  const power = demoState().power;
  let lostTHs = 0;
  let savedW = 0;
  const fleet = DEMO_FLEET.fleet.map((entry) => {
    const mode = power.get(entry.id) ?? 'mining';
    const standby = demoStandby(entry.id);
    const base = {
      ...entry,
      powerMode: mode,
      miningPaused: standby === 'pause' ? mode !== 'mining' : undefined,
      shutdown: standby === 'shutdown' ? mode !== 'mining' : undefined,
    };
    if (mode === 'mining' || !entry.online || !entry.latest) return base;
    const hashrateTHs = standby ? 0 : Math.round(entry.latest.hashrateTHs * 0.74 * 1000) / 1000;
    const powerW = standby === 'shutdown' ? 3.5 : standby ? 2.4 : Math.round(entry.latest.powerW * 0.67 * 10) / 10;
    lostTHs += entry.latest.hashrateTHs - hashrateTHs;
    savedW += entry.latest.powerW - powerW;
    const slowed = standby ? {} : { frequencyMHz: 400, coreVoltageMV: 1000 };
    return { ...base, ...slowed, latest: { ...entry.latest, hashrateTHs, powerW } };
  });
  return {
    ...DEMO_FLEET,
    fleet,
    totals: {
      ...DEMO_FLEET.totals,
      hashrateTHs: Math.round((DEMO_FLEET.totals.hashrateTHs - lostTHs) * 10) / 10,
      powerW: Math.round(DEMO_FLEET.totals.powerW - savedW),
    },
  };
}

const alertKey = (event: { ts: number; type: string; minerId: string }) => `${event.ts}:${event.type}:${event.minerId}`;

/** Journal d'alertes de demonstration, sans ce qu'on y a efface. */
export function demoAlerts() {
  const deleted = demoState().deletedAlerts;
  const events = DEMO_ALERTS.events.filter((event) => !deleted.has(alertKey(event)));
  return { events, total: events.length };
}

/** Efface des alertes du journal de demonstration (tout, ou ces envois), en memoire seulement. */
export function deleteDemoAlerts(target: 'all' | Array<{ ts: number; type: string; minerId: string }>): number {
  const deleted = demoState().deletedAlerts;
  const wanted = target === 'all' ? null : new Set(target.map(alertKey));
  let count = 0;
  for (const event of DEMO_ALERTS.events) {
    const key = alertKey(event);
    if (deleted.has(key) || (wanted && !wanted.has(key))) continue;
    deleted.add(key);
    count += 1;
  }
  return count;
}

/** Version de firmware d'un mineur de demo, mise a jour simulee comprise. */
export function demoFirmwareOf(minerId: string): string | undefined {
  const entry = DEMO_FLEET.fleet.find((m) => m.id === minerId);
  return demoState().firmware.get(minerId) ?? (entry && 'firmware' in entry ? entry.firmware : undefined);
}

export function setDemoFirmware(minerId: string, version: string): void {
  demoState().firmware.set(minerId, version);
}

export function pushDemoEvent(event: Record<string, unknown>): void {
  demoState().events.push(event);
}

/**
 * Journal fictif d'un mineur de démo (/api/miner/events) : un réglage
 * annulable sur les trois premiers mineurs en ligne, une panne sur le mineur
 * hors ligne. `reverted` : le réglage de démonstration a été annulé.
 */
export function demoMinerEvents(minerId: string, reverted: boolean) {
  const m = DEMO_FLEET.fleet.find((entry) => entry.id === minerId);
  if (!m) return [];
  const now = Date.now();
  const base = { minerId: m.id, minerName: m.name };
  const events: Array<Record<string, unknown>> = [
    { ...base, ts: now - 26 * 3_600_000, type: 'control-reboot', category: 'action', severity: 'warning', message: 'Reboot requested.' },
  ];
  const tuned = DEMO_FLEET.fleet.filter((entry) => entry.online).slice(0, 3).some((entry) => entry.id === minerId);
  if (tuned) {
    const at = now - 2 * 3_600_000 - 10 * 60_000;
    events.push(
      { ...base, ts: at - 2_000, type: 'control-voltage', category: 'action', severity: 'info', message: 'Core voltage set to 1100 mV.', metadata: { value: '1100' } },
      { ...base, ts: at - 1_000, type: 'control-frequency', category: 'action', severity: 'info', message: 'Frequency set to 485 MHz.', metadata: { value: '485' } },
      { ...base, ts: at, type: 'oc-apply', category: 'action', severity: 'info', message: 'Tuning Eco: 525 MHz / 1150 mV → 485 MHz / 1100 mV', metadata: { batch: 'demo', fromFreq: 525, fromVolt: 1150, toFreq: 485, toVolt: 1100 } },
    );
    if (reverted) {
      events.push({ ...base, ts: now - 60_000, type: 'oc-revert', category: 'action', severity: 'info', message: 'Tuning reverted: back to 525 MHz / 1150 mV', metadata: { revertOf: 'demo', freq: 525, volt: 1150 } });
    }
  }
  if (!m.online) {
    events.push({ ...base, ts: now - 2 * 3_600_000 - 40 * 60_000, type: 'alert-offline', category: 'alert', severity: 'critical', message: `🔌 ${m.name} ne répond plus. Vérifie son alimentation, son câble ou son Wi-Fi.` });
  }
  events.push(...demoState().events.filter((event) => event.minerId === minerId));
  return events.sort((a, b) => Number(b.ts) - Number(a.ts));
}

/**
 * Statut détaillé d'un mineur de démo, au format de /api/miner/status, pour
 * que la fiche mineur s'ouvre aussi en DEMO_MODE (captures, vidéos).
 * Renvoie null pour un identifiant inconnu.
 */
export function demoMinerStatus(minerId: string) {
  const m = demoFleet().fleet.find((entry) => entry.id === minerId);
  if (!m) return null;
  const latest = m.latest;
  const miner = { id: m.id, name: m.name, group: m.group, ip: m.ip, port: m.port, model: m.model, enabled: true };
  if (!m.online || !latest) {
    return { miner, model: m.model, offline: true, source: 'cgminer', summary: null, devs: [], pools: [], hardware: {}, maintenanceInsights: [], diffRecords: null };
  }
  return {
    miner,
    model: m.model,
    firmware: demoFirmwareOf(m.id) ?? 'demo',
    source: 'protocol' in m ? m.protocol : 'cgminer',
    summary: {
      'MHS 1m': latest.hashrateTHs * 1_000_000,
      Accepted: latest.accepted,
      Rejected: latest.rejected,
      Stale: latest.stale,
      Elapsed: 3 * 86_400 + 5 * 3_600,
    },
    devs: [],
    pools: [{ URL: m.poolUrl, 'Stratum Active': true, Status: 'Alive' }],
    hardware: {
      TAvg: latest.tempAvg,
      TMax: latest.tempMax,
      FanR: m.fanRpm,
      MPO: String(latest.powerW),
      MAC: '02:00:00:00:04:' + m.id.slice(-2),
    },
    maintenanceInsights: [],
    diffRecords: { minerRecord: { bestDiff: latest.bestShare, bestDiffAccountKey: 'bc1q…demo' } },
  };
}
