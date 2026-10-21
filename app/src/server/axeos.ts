/**
 * AxeOS HTTP API client.
 * Used for Bitaxe, NerdAxe, NerdOctaxe, NerdQAxe++, and other AxeOS-based miners
 * that expose a REST API on port 80.
 *
 * All data comes from GET /api/system/info — there are NO separate
 * /api/system/performance or /api/pools endpoints.
 *
 * Hashrate is reported in GH/s by AxeOS.
 */
// Import direct des modules feuilles : passer par './discover-miners' creait un
// cycle (drivers/index -> axeos-driver -> axeos -> discover-miners -> drivers),
// qui laissait un driver non initialise dans le registre selon l'ordre de
// chargement, et faisait echouer la detection sans aucun message d'erreur.
import { normaliseName } from './drivers/device-names';
// Transport partage : echeance globale comprise (voir httpGetJson).
import { httpGetJson } from './drivers/transport';
import type { MinerSnapshot } from './telemetry-store';
import type { ChipReading, ChipReport } from '@/lib/chip-health';

/* ---------- types ---------- */

export type AxeOsResult = {
  snapshot: MinerSnapshot;
  poolUrl: string;
  accountKey: string;
  model: string;
  firmware: string;
  chipType: string;
  fanRpm: number;
  uptime: number;
  frequencyMHz: number;
  coreVoltageMV: number;
  /** Meilleur diff depuis le demarrage, si le firmware le publie. */
  sessionBestDiff?: number;
  /** Detail par puce et erreurs (voir lib/chip-health). */
  chips?: ChipReport;
  /** Adresse MAC (identite de la machine), minuscules. */
  mac?: string;
  /** Pool de secours « hote:port », et s'il sert en ce moment. */
  fallbackPoolUrl?: string;
  usingFallback?: boolean;
  /** Numero de carte (« 601 », « 800 »…). */
  boardVersion?: string;
  /** Puce en pause (AxeOS 2.15+) ; absent des firmwares sans pause. */
  miningPaused?: boolean;
  /** Carte coupee (firmware NerdQAxe) ; absent ailleurs. */
  shutdown?: boolean;
  /** raw /api/system/info response */
  raw: { info: any };
};

const finite = (value: unknown): number | undefined => {
  const numeric = Number(value);
  return value !== null && value !== '' && Number.isFinite(numeric) ? numeric : undefined;
};

/**
 * Detail par puce : `hashrateMonitor` (AxeOS v2.12+ et derives), `asicTemps`
 * (firmware NerdQAxe, 0 tant qu'il ne la mesure pas), taux d'erreurs et
 * raisons des rejets. Rien d'utile : pas de rapport.
 */
function chipReport(info: Record<string, any>, paused = false): ChipReport | undefined {
  // En pause (AxeOS 2.15+), la puce est eteinte : ses mesures et le taux
  // d'erreurs restent figes a leur derniere valeur. Seules les raisons de
  // rejet, des compteurs, gardent un sens.
  const monitor: Array<Record<string, unknown>> = !paused && Array.isArray(info.hashrateMonitor?.asics) ? info.hashrateMonitor.asics : [];
  const temps: unknown[] = !paused && Array.isArray(info.asicTemps) ? info.asicTemps : [];
  const chips: ChipReading[] = Array.from({ length: Math.max(monitor.length, temps.length) }, (_, i) => {
    const asic = monitor[i] || {};
    const chip: ChipReading = {};
    const hashrate = finite(asic.total);
    if (hashrate !== undefined) chip.hashrateGHs = Math.round(hashrate * 10) / 10;
    if (Array.isArray(asic.domains)) chip.domainsGHs = asic.domains.map((value) => Math.round((finite(value) ?? 0) * 10) / 10);
    const errors = finite(asic.errorCount);
    if (errors !== undefined) chip.errorCount = errors;
    const temp = finite(temps[i]);
    if (temp !== undefined && temp > 0) chip.tempC = temp;
    return chip;
  });
  const measured = chips.some((chip) => Object.keys(chip).length > 0);
  const errorRatePct = paused ? undefined : finite(info.errorPercentage);
  const rejectReasons = Array.isArray(info.sharesRejectedReasons)
    ? info.sharesRejectedReasons
      .filter((reason: { message?: unknown; count?: unknown }) => typeof reason?.message === 'string' && finite(reason.count) !== undefined)
      .map((reason: { message: string; count: unknown }) => ({ message: reason.message, count: finite(reason.count) as number }))
    : [];
  if (!measured && errorRatePct === undefined && !rejectReasons.length) return undefined;
  const expected = finite(info.expectedHashrate);
  return {
    chips: measured ? chips : [],
    expectedPerChipGHs: measured && expected && expected > 0 ? Math.round((expected / chips.length) * 10) / 10 : undefined,
    errorRatePct: errorRatePct !== undefined ? Math.round(errorRatePct * 100) / 100 : undefined,
    rejectReasons: rejectReasons.length ? rejectReasons : undefined,
  };
}

/** Difficulte : nombre, ou texte abrege (« 70.5G ») selon le firmware. */
function parseDiff(value: unknown): number {
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return Math.max(0, numeric);
  const match = /^\s*([\d.]+)\s*([kmgtp])\s*$/i.exec(String(value ?? ''));
  if (!match) return 0;
  const scale = { k: 1e3, m: 1e6, g: 1e9, t: 1e12, p: 1e15 }[match[2].toLowerCase() as 'k' | 'm' | 'g' | 't' | 'p'];
  return (Number(match[1]) || 0) * scale;
}

/* ---------- mesures complementaires ---------- */

/**
 * Ce que la fiche mineur trace en plus : ventilateur, frequence, tension,
 * regulateur, et le hashrate attendu pour cette frequence. AxeOS le publie
 * (expectedHashrate, en GH/s) ; a defaut, frequence × coeurs × puces.
 */
function extraReadings(
  info: Record<string, unknown>,
  live: { fanRpm: number; frequencyMHz: number; coreVoltageMV: number; vrTemp: number },
  paused = false,
): Partial<MinerSnapshot> {
  const reported = Number(info.expectedHashrate) || 0;
  const cores = Number(info.smallCoreCount) || 0;
  const chips = Number(info.asicCount) || 0;
  const expectedTHs = reported > 0
    ? reported / 1000
    : live.frequencyMHz > 0 && cores > 0 && chips > 0 ? (live.frequencyMHz * cores * chips) / 1e6 : 0;
  const out: Partial<MinerSnapshot> = {};
  if (live.fanRpm > 0) out.fanRpm = live.fanRpm;
  if (live.frequencyMHz > 0) out.frequencyMHz = live.frequencyMHz;
  if (live.coreVoltageMV > 0) out.coreVoltageMV = live.coreVoltageMV;
  if (live.vrTemp > 0) out.vrTemp = live.vrTemp;
  // Puce en pause : rien n'est attendu d'elle.
  if (expectedTHs > 0 && !paused) out.expectedTHs = Math.round(expectedTHs * 1000) / 1000;
  return out;
}

/* ---------- main poller ---------- */

/**
 * Poll an AxeOS device via GET /api/system/info.
 * Returns null if the device doesn't respond or returns unexpected data.
 */
export async function pollAxeOs(ip: string, httpPort = 80, timeoutMs = 5000): Promise<AxeOsResult | null> {
  try {
    const base = `http://${ip}:${httpPort}`;
    const info = await httpGetJson(`${base}/api/system/info`, timeoutMs);

    if (!info || typeof info !== 'object') return null;
    // Must have at least one AxeOS indicator
    if (info.hashRate === undefined && info.hashRate_1m === undefined && info.sharesAccepted === undefined) return null;

    /* --- model / firmware --- */
    const rawModel = String(info.deviceModel || '').trim();
    const hostname = String(info.hostname || '').trim();
    const boardVersion = String(info.boardVersion || '').trim();
    // La version du firmware ; axeOSVersion est celle de l'interface, qui vaut
    // « Unified » depuis AxeOS 2.15 (interface incluse dans le firmware).
    const firmware = String(info.version || info.axeOSVersion || '').trim();
    const chipType = String(info.ASICModel || '').trim();
    const model = normaliseName(rawModel, hostname, boardVersion, firmware)
      || rawModel || hostname || 'AxeOS';

    /* --- hashrate (AxeOS reports in GH/s → divide by 1000 for TH/s) --- */
    // En pause (AxeOS 2.15+), hashRate tombe a 0 mais hashRate_1m reste fige a
    // sa derniere valeur : la puce ne produit rien. Une carte NerdQAxe coupee
    // non plus.
    const paused = info.miningPaused === true || info.shutdown === true;
    const hashGHs = paused ? 0 : Number(info.hashRate || info.hashRate_1m || 0) || 0;
    const hashrateTHs = hashGHs / 1000;

    /* --- temperature --- */
    const temp1 = Number(info.temp) || 0;
    const temp2 = Number(info.temp2) || 0;
    const vrTemp = Number(info.vrTemp) || 0;
    const temps = [temp1, temp2, vrTemp].filter(t => t > 0);
    const tempAvg = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : 0;
    const tempMax = temps.length ? Math.max(...temps) : 0;

    /* --- power (watts) --- */
    const powerW = Number(info.power) || 0;

    /* --- fan RPM --- */
    const fanRpm = Number(info.fanrpm) || 0;

    /* --- OC settings --- */
    const frequencyMHz = Number(info.frequency) || 0;
    const coreVoltageMV = Number(info.coreVoltage) || 0;

    /* --- uptime --- */
    const uptime = Number(info.uptimeSeconds) || 0;

    /* --- shares --- */
    const accepted = Number(info.sharesAccepted) || 0;
    const rejected = Number(info.sharesRejected) || 0;

    /* --- best difficulty --- */
    const bestDiff = parseDiff(info.bestDiff || info.stratum?.totalBestDiff);
    // Depuis le demarrage : absent des vieux firmwares, et alors on s'en passe.
    const sessionField = info.bestSessionDiff ?? info.stratum?.pools?.[0]?.bestDiff;
    const sessionBestDiff = sessionField == null || sessionField === '' ? undefined : parseDiff(sessionField);

    /* --- pool URL --- */
    const stratumURL = String(info.stratumURL || '').trim();
    const stratumPort = Number(info.stratumPort) || 0;
    const poolUrl = stratumURL
      ? `stratum+tcp://${stratumURL}:${stratumPort}`
      : '';
    const accountKey = String(info.stratumUser || info.user || info.wallet || info.stratum?.user || info.stratum?.pools?.[0]?.user || '').trim() || poolUrl || 'unknown';
    const poolDifficulty = Number(info.poolDifficulty || info.stratum?.pools?.[0]?.poolDifficulty) || 0;
    const poolAlive = accepted > 0 && stratumURL.length > 0;

    /* --- build telemetry snapshot --- */
    const snapshot: MinerSnapshot = {
      ts: Date.now(),
      hashrateTHs,
      tempAvg: temp1 > 0 ? temp1 : tempAvg,  // primary temp sensor
      tempMax,
      powerW,
      bestShare: bestDiff,
      lastDiff: poolDifficulty,
      diffAccepted: accepted,
      diffRejected: rejected,
      stale: 0,
      rejected,
      accepted,
      hardwareErrors: 0,
      poolAlive,
      ...extraReadings(info, { fanRpm, frequencyMHz, coreVoltageMV, vrTemp }, paused),
    };

    return {
      snapshot,
      poolUrl,
      accountKey,
      model,
      firmware,
      chipType,
      fanRpm,
      uptime,
      frequencyMHz,
      coreVoltageMV,
      sessionBestDiff,
      chips: chipReport(info, paused),
      mac: typeof info.macAddr === 'string' && info.macAddr.trim() ? info.macAddr.trim().toLowerCase() : undefined,
      fallbackPoolUrl: typeof info.fallbackStratumURL === 'string' && info.fallbackStratumURL.trim()
        ? `${info.fallbackStratumURL.trim()}:${Number(info.fallbackStratumPort) || 3333}`
        : undefined,
      usingFallback: info.isUsingFallbackStratum === undefined ? undefined : Boolean(Number(info.isUsingFallbackStratum)),
      boardVersion: boardVersion || undefined,
      miningPaused: typeof info.miningPaused === 'boolean' ? info.miningPaused : undefined,
      shutdown: typeof info.shutdown === 'boolean' ? info.shutdown : undefined,
      raw: { info },
    };
  } catch {
    return null;
  }
}
