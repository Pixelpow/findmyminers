/**
 * ThorOS driver — le firmware des mineurs Hammer (THOR X1 et suivants).
 *
 * ThorOS n'est pas AxeOS : API, chemins et format de réponse diffèrent, d'où un
 * driver distinct. Les mineurs Hammer n'exposent pas l'API cgminer non plus :
 * le port 4028 est fermé.
 * Ils servent une API REST JSON en HTTP sur le port 80, sous le préfixe /v2 :
 *
 *   GET  /v2/device/info      identité : modèle, firmware, puce, numéro de série
 *   GET  /v2/device/status    uptime, température CPU, réseau
 *   GET  /v2/miner/status     télémétrie de minage : hashrate, conso, parts, diff
 *   GET  /v2/miner/config     pool primaire et de secours, fréquence, tension
 *   POST /v2/device/reboot    redémarrage
 *
 * Toutes les réponses ont la forme { ok: true, data: { ... } }.
 *
 * Particularités relevées sur un THOR X1 (firmware 1.0.4) :
 *   - `current_hashrate` est en H/s, pas en TH/s ni en MH/s.
 *   - `power_efficiency` est fourni directement par l'appareil, en J/TH.
 *   - deux sondes de température de carte (`temp_board`, `temp_board_1`) et une
 *     température de cœur (`temp_vcore`), généralement la plus chaude.
 */
import { normaliseName } from './device-names';
import { httpGetJson, httpJsonRequest, DEFAULT_HTTP_TIMEOUT_MS } from './transport';
import { parseSetPoolValue, parseStratumUrl, type DriverActionName, type MinerDriver, type MinerIdentity, type PollResult } from './types';
import type { ChipReport } from '@/lib/chip-health';

const DEFAULT_THOROS_PORT = 80;

/** Déballe une réponse { ok, data }. Renvoie null si la forme ne correspond pas. */
function unwrap(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const envelope = payload as { ok?: unknown; data?: unknown };
  if (envelope.ok !== true) return null;
  if (!envelope.data || typeof envelope.data !== 'object') return null;
  return envelope.data as Record<string, unknown>;
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Mode de démarrage « personnalisé » : fréquence et tension libres (0 normal, 1 turbo). */
const THOR_BOOT_MODE_CUSTOM = 2;

/**
 * Écriture de configuration. ThorOS l'attend en PUT, comme son interface web :
 * le POST qu'envoyait ce pilote était refusé, et aucun réglage ne passait.
 * Une réponse { ok: false } est un refus, même avec un statut 200.
 */
async function putConfig(base: string, payload: Record<string, unknown>): Promise<void> {
  const res = await httpJsonRequest(`${base}/v2/miner/config`, 'PUT', payload);
  let parsed: { ok?: unknown; error?: unknown; msg?: unknown; message?: unknown } | null = null;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    // Corps vide ou non JSON : le statut 2xx suffit.
  }
  if (parsed && parsed.ok === false) {
    throw new Error(`ThorOS a refusé le réglage : ${String(parsed.error ?? parsed.msg ?? parsed.message ?? 'raison inconnue')}`);
  }
}

/**
 * Fréquence, tension et pool ne prennent effet qu'au redémarrage : l'interface
 * du THOR le demande après chaque enregistrement. Un seul redémarrage pour un
 * réglage complet, la tension et la fréquence arrivant à quelques
 * millisecondes d'écart.
 */
const RESTART_DELAY_MS = 3_000;
const pendingRestarts = new Map<string, ReturnType<typeof setTimeout>>();

function cancelRestart(base: string): void {
  const pending = pendingRestarts.get(base);
  if (pending) clearTimeout(pending);
  pendingRestarts.delete(base);
}

function restartSoon(base: string): void {
  cancelRestart(base);
  pendingRestarts.set(base, setTimeout(() => {
    pendingRestarts.delete(base);
    httpJsonRequest(`${base}/v2/device/reboot`, 'POST').catch((error) => {
      console.warn(`[thoros] redémarrage de ${base} après réglage échoué : ${(error as Error).message}`);
    });
  }, RESTART_DELAY_MS));
}

/** Compteurs d'erreurs de ThorOS, sous les noms que la fiche mineur traduit. */
const THOR_ERROR_COUNTERS: Array<[string, string]> = [
  ['hwNumber', 'hardware'],
  ['nonce_mismatch_errors', 'nonceMismatch'],
  ['uart_crc_errors', 'uartCrc'],
  ['queue_drop_errors', 'queueDrop'],
  ['duplicate_share_errors', 'duplicate'],
  ['low_diff_errors', 'lowDiff'],
  ['stale_share_errors', 'stale'],
];

/**
 * ThorOS ne mesure rien par puce, mais compte ses erreurs en detail. Le taux :
 * nonces faux sur nonces renvoyes par la puce, depuis le demarrage.
 */
function thorChipReport(miner: Record<string, unknown>): ChipReport | undefined {
  const errorCounters: Record<string, number> = {};
  for (const [field, name] of THOR_ERROR_COUNTERS) {
    if (miner[field] !== undefined) errorCounters[name] = num(miner[field]);
  }
  const nonces = num(miner.nonceNumber);
  if (!Object.keys(errorCounters).length && !nonces) return undefined;
  return {
    chips: [],
    errorRatePct: nonces > 0 ? Math.round((num(miner.hwNumber) / nonces) * 10_000) / 100 : undefined,
    errorCounters,
  };
}

/** Extrait le wallet d'un worker « wallet.nom-du-worker ». */
function accountFromWorker(worker: string): string | undefined {
  const trimmed = worker.trim();
  if (!trimmed) return undefined;
  const dot = trimmed.indexOf('.');
  return dot > 0 ? trimmed.slice(0, dot) : trimmed;
}

export const thorosDriver: MinerDriver = {
  protocol: 'thoros',
  label: 'ThorOS HTTP',
  ports: [80],
  capabilities: ['reboot', 'fan', 'smart-speed', 'frequency', 'voltage', 'setpool', 'setfallback'],

  async detect(ip, port = DEFAULT_THOROS_PORT, timeoutMs = 700): Promise<MinerIdentity | null> {
    const data = unwrap(await httpGetJson(`http://${ip}:${port}/v2/device/info`, timeoutMs));
    if (!data) return null;
    // Champs propres à ThorOS : sans eux, ce n'est pas un mineur Hammer.
    if (data.device_model === undefined && data.chip_type === undefined) return null;

    const rawModel = String(data.device_model || '').trim();
    const firmware = String(data.firmware_version || '').trim();
    const chipType = String(data.chip_type || '').trim();

    return {
      protocol: 'thoros',
      port,
      model: normaliseName(rawModel, firmware) || rawModel || 'Hammer',
      firmware: firmware || undefined,
      deviceType: 'bitaxe',
      chipType: chipType || undefined,
    };
  },

  async poll(ip, port = DEFAULT_THOROS_PORT, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS): Promise<PollResult | null> {
    // Un port 4028 hérité d'une ancienne configuration ne veut rien dire ici.
    const httpPort = port && port !== 4028 ? port : DEFAULT_THOROS_PORT;
    const base = `http://${ip}:${httpPort}`;

    const [minerRaw, infoRaw, statusRaw, configRaw] = await Promise.all([
      httpGetJson(`${base}/v2/miner/status`, timeoutMs),
      httpGetJson(`${base}/v2/device/info`, timeoutMs),
      httpGetJson(`${base}/v2/device/status`, timeoutMs),
      httpGetJson(`${base}/v2/miner/config`, timeoutMs),
    ]);

    const miner = unwrap(minerRaw);
    if (!miner) return null;
    const info = unwrap(infoRaw) || {};
    const status = unwrap(statusRaw) || {};
    const config = unwrap(configRaw) || {};

    // `current_hashrate` est en H/s.
    const hashrateTHs = num(miner.current_hashrate) / 1e12;

    const boardTemps = [num(miner.temp_board), num(miner.temp_board_1)].filter((t) => t > 0);
    const coreTemp = num(miner.temp_vcore);
    const temps = [...boardTemps, coreTemp].filter((t) => t > 0);
    const tempAvg = boardTemps.length
      ? boardTemps.reduce((sum, t) => sum + t, 0) / boardTemps.length
      : coreTemp;
    const tempMax = temps.length ? Math.max(...temps) : 0;

    const accepted = num(miner.shares_accepted);
    const rejected = num(miner.shares_rejected);
    const poolWorker = String(miner.pool_worker || config.pool_worker || '').trim();
    const poolHost = String(miner.pool_url || config.pool_url || '').trim();
    const poolPort = num(config.pool_port);

    return {
      snapshot: {
        ts: Date.now(),
        hashrateTHs,
        tempAvg,
        tempMax,
        powerW: num(miner.power_consumption),
        bestShare: num(miner.bestDiff),
        lastDiff: num(miner.stratumDiff),
        diffAccepted: accepted * num(miner.stratumDiff),
        diffRejected: rejected * num(miner.stratumDiff),
        stale: num(miner.stale_share_errors),
        rejected,
        accepted,
        hardwareErrors: num(miner.hwNumber),
        // Le firmware signale le basculement sur le pool de secours ; sans
        // hashrate, on considère la connexion au pool perdue.
        poolAlive: hashrateTHs > 0,
      },
      source: 'thoros',
      model: String(info.device_model || '').trim() || undefined,
      firmware: String(info.firmware_version || '').trim() || undefined,
      chipType: String(info.chip_type || '').trim() || undefined,
      poolUrl: poolHost ? (poolPort ? `${poolHost}:${poolPort}` : poolHost) : undefined,
      accountKey: accountFromWorker(poolWorker),
      fanRpm: num(miner.fan_speed_rpm) || undefined,
      frequencyMHz: num(miner.frequency) || undefined,
      // `core_voltage_actual` est en volts, le reste de l'app attend des mV.
      coreVoltageMV: num(miner.core_voltage_actual) ? Math.round(num(miner.core_voltage_actual) * 1000) : undefined,
      uptime: num(status.uptime_seconds) || undefined,
      chips: thorChipReport(miner),
      mac: String(info.mac_address || '').trim().toLowerCase() || undefined,
      fallbackPoolUrl: String(config.fallback_pool_url || '').trim()
        ? `${String(config.fallback_pool_url).trim()}:${num(config.fallback_pool_port) || 3333}`
        : undefined,
      usingFallback: config.isUsingFallbackStratum === undefined ? undefined : Boolean(config.isUsingFallbackStratum),
    };
  },

  async control(ip, port = DEFAULT_THOROS_PORT, action: DriverActionName, value?: string) {
    const httpPort = port && port !== 4028 ? port : DEFAULT_THOROS_PORT;
    const base = `http://${ip}:${httpPort}`;

    switch (action) {
      case 'reboot':
        cancelRestart(base);
        await httpJsonRequest(`${base}/v2/device/reboot`, 'POST');
        return;
      case 'fan': {
        const pct = Number(value);
        if (!Number.isFinite(pct)) throw new Error('La vitesse de ventilation doit être un nombre (0–100)');
        // fan_mode 1 = manuel : sans ça, la consigne est ignorée.
        await putConfig(base, { fan_mode: 1, fan_target_speed: Math.max(0, Math.min(100, pct)) });
        return;
      }
      case 'smart-speed':
        await putConfig(base, { fan_mode: value === '1' ? 0 : 1 });
        return;
      case 'frequency': {
        const mhz = Number(value);
        if (!Number.isFinite(mhz)) throw new Error('La fréquence doit être un nombre (MHz)');
        // Mode « personnalisé » (2) : le seul où fréquence et tension se règlent librement.
        await putConfig(base, { boot_mode: THOR_BOOT_MODE_CUSTOM, core_frequency: Math.round(mhz) });
        restartSoon(base);
        return;
      }
      case 'voltage': {
        const mv = Number(value);
        if (!Number.isFinite(mv)) throw new Error('La tension de cœur doit être un nombre (mV)');
        // Le firmware lit et affiche la tension en centièmes de volt (96 pour
        // 0,96 V), mais en écriture il l'attend en volts, comme l'envoie sa
        // propre interface. Envoyer 96 lui aurait demandé 96 V.
        await putConfig(base, { boot_mode: THOR_BOOT_MODE_CUSTOM, core_voltage: Math.round(mv / 10) / 100 });
        restartSoon(base);
        return;
      }
      case 'setpool': {
        const pool = parseSetPoolValue(value);
        const target = parseStratumUrl(pool.url);
        if (!target) throw new Error(`Adresse de pool illisible : ${pool.url}`);
        // ThorOS range l'hôte et le port à part, et le wallet sous worker_name.
        await putConfig(base, {
          pool_url: target.host,
          pool_port: target.port,
          worker_name: pool.user,
          worker_password: pool.pass,
        });
        restartSoon(base);
        return;
      }
      case 'setfallback': {
        const pool = parseSetPoolValue(value);
        const target = parseStratumUrl(pool.url);
        if (!target) throw new Error(`Adresse de pool illisible : ${pool.url}`);
        // Champs du pool de secours, tels que l'interface ThorOS les envoie.
        await putConfig(base, {
          fallback_pool_url: target.host,
          fallback_pool_port: target.port,
          fallback_pool_worker: pool.user,
          fallback_pool_password: pool.pass,
        });
        restartSoon(base);
        return;
      }
      default:
        throw new Error(`Le driver ThorOS ne gère pas l'action « ${action} »`);
    }
  },
};
