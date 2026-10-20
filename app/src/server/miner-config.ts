import fs from 'fs/promises';
import path from 'path';

/** Wire protocol used to reach a miner (matches a registered driver). */
import type { MinerPowerConfig } from '@/server/miner-power';

export type MinerProtocol = 'cgminer' | 'axeos' | 'whatsminer' | 'antminer' | 'thoros';

export type MinerNode = {
  id: string;
  name: string;
  ip: string;
  port: number;
  enabled: boolean;
  model?: string;
  lastMaintenanceTs?: number;
  /** Driver protocol; defaults to cgminer for legacy configs. */
  protocol?: MinerProtocol;
  /**
   * How the dashboard reaches this miner:
   *  - 'direct' (default): the server polls/controls it over the LAN.
   *  - 'agent':  an on-prem agent relays polling + control commands.
   */
  managedBy?: 'direct' | 'agent';
  /** Agent id that manages this miner when managedBy === 'agent'. */
  agentId?: string;
  /** Groupe choisi par l'utilisateur (« Garage », « Bureau »…), pour filtrer la flotte. */
  group?: string;
  /**
   * Adresse MAC vue au premier poll : l'identite de la machine. L'IP peut
   * changer (DHCP) ; la MAC permet de retrouver qui est qui (miner-identity).
   */
  mac?: string;
};

export const MINER_NAME_MAX = 40;
export const MINER_GROUP_MAX = 32;

/** Nom ou groupe saisi : espaces superflus et caracteres de controle retires. */
export function cleanLabel(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export type AlertSettings = {
  webhookUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  thermalThresholdC: number;
  hashrateDropRatio: number;
  anomalyDropRatio: number;
  reportHourLocal: number;
  autoMaintenanceEnabled: boolean;
  maintenanceTempC: number;
  /** Langue des messages envoyes (Discord, Telegram, push) : celle de l'interface. */
  language?: 'fr' | 'en';
};

export type NightSchedule = {
  enabled: boolean;
  startHour: number;
  endHour: number;
  fanPercent: number;
  workMode: string;
};

/** Palier d'overclock — voir `@/lib/overclock`. */
export type OcTier = 'eco' | 'balanced' | 'turbo' | 'extreme';

/** Créneau horaire appliquant un palier d'overclock à la flotte. */
export type OcScheduleWindow = {
  id: string;
  label: string;
  /** Heure locale de début (0-23). */
  startHour: number;
  /** Heure locale de fin (0-23) — peut passer minuit (start > end). */
  endHour: number;
  tier: OcTier;
  /** Jours actifs (0 = dimanche … 6 = samedi). Vide = tous les jours. */
  days: number[];
  /** Force la ventilation (%) pendant le créneau (absorbe l'ancien mode nuit). */
  fanPercent?: number;
};

/**
 * Planification d'overclock : pilote freq/voltage (AxeOS) ou workmode (CGMiner)
 * de toute la flotte selon l'heure. Appliquée côté serveur via le poll fleet.
 * Remplace et absorbe l'ancien `nightSchedule`.
 */
export type OcSchedule = {
  enabled: boolean;
  /** Palier hors de tout créneau (par défaut). */
  defaultTier: OcTier;
  windows: OcScheduleWindow[];
};

export type DashboardConfig = {
  selectedMinerId: string;
  miners: MinerNode[];
  alerts: AlertSettings;
  profitability: {
    elecCostEurKwh: number;
    poolFeePct: number;
    /** Tarif d'électricité sélectionné (voir src/lib/energy-tariffs.ts). */
    tariffId?: string;
    /** Remise fournisseur en % sur le prix du kWh, pour les offres indexées sur le TRV. */
    tariffDiscountPct?: number;
  };
  ui: {
    alertProfile: 'custom' | 'silent' | 'standard' | 'aggressive';
    stabilityProfile: 'stabilite-auto' | 'anti-chaleur' | 'nettoyage-airflow' | 'silence-nuit';
    /** Affiche les estimations de rentabilité (off par défaut — pensé solo mining). */
    showProfitability?: boolean;
  };
  nightSchedule?: NightSchedule;
  ocSchedule?: OcSchedule;
  autoReboot?: { enabled: boolean };
  vacationMode?: { enabled: boolean };
  /**
   * Mineurs observés via l'API publique d'un pool solo, pour les appareils
   * qu'aucun scan local ne peut voir (NerdNOS et assimilés).
   * `extraWallets` couvre les mineurs dont aucune machine locale ne partage
   * le wallet.
   */
  poolWatch?: { enabled: boolean; apiUrl?: string; apiUrls?: string[]; extraWallets?: string[] };
  /** Veille et arret des mineurs, a la main ou par creneaux. */
  minerPower?: MinerPowerConfig;
  walletAddresses?: string[];
  /**
   * Catalogue des pools enregistres (page Pools). Il vivait dans le seul
   * navigateur : absent du telephone et de la sauvegarde.
   */
  poolCatalog?: Array<{ id: string; name: string; algorithm: string; url: string; username: string; password: string }>;
  /**
   * Reglage auto programme (Overclock) : la nuit, a `hour`, sur les mineurs
   * reconnus (ou `minerIds`). `everyDays` 0 = une seule fois, puis coupe.
   */
  autotuneSchedule?: {
    enabled: boolean;
    goal: 'efficiency' | 'balanced' | 'hashrate';
    hour: number;
    everyDays: 0 | 30 | 90;
    lastRunAt?: number;
    minerIds?: string[];
  };
};

const DATA_DIR = path.join(process.cwd(), 'data');

function configFileForOrg(orgId: string) {
  return path.join(DATA_DIR, `dashboard-config-${orgId}.json`);
}

/**
 * Langue du systeme qui fait tourner l'application : celle des alertes tant
 * qu'aucune n'a ete choisie. Avant, l'anglais par defaut envoyait des messages
 * en anglais a un utilisateur dont toute l'interface est en francais.
 */
const SYSTEM_LANGUAGE: 'fr' | 'en' = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('fr') ? 'fr' : 'en';
  } catch {
    return 'en';
  }
})();

const defaultConfig: DashboardConfig = {
  selectedMinerId: '',
  miners: [],
  alerts: {
    webhookUrl: process.env.ALERT_WEBHOOK_URL,
    telegramBotToken: process.env.ALERT_TELEGRAM_BOT_TOKEN,
    telegramChatId: process.env.ALERT_TELEGRAM_CHAT_ID,
    // Seuil critique de l'application (lib/temperature) : a 90 °C, l'alerte
    // arrivait bien apres le bridage des Bitaxe et NerdQAxe.
    thermalThresholdC: Number(process.env.ALERT_TEMP_THRESHOLD_C ?? 75),
    hashrateDropRatio: Number(process.env.ALERT_HASHRATE_DROP_RATIO ?? 0.7),
    anomalyDropRatio: 0.5,
    reportHourLocal: 9,
    autoMaintenanceEnabled: false,
    maintenanceTempC: 92,
    language: SYSTEM_LANGUAGE,
  },
  profitability: {
    elecCostEurKwh: Number(process.env.ELEC_COST_EUR_KWH ?? 0.25),
    poolFeePct: Number(process.env.POOL_FEE_PCT ?? 2),
    tariffId: 'custom',
    tariffDiscountPct: 0,
  },
  ui: {
    alertProfile: 'standard',
    stabilityProfile: 'stabilite-auto',
    showProfitability: false,
  },
};

/**
 * Erreur levee quand un identifiant precis ne designe aucune machine active.
 * Les routes la traduisent en 404 : jamais en « une autre machine ».
 */
export class MinerNotFoundError extends Error {}

/** Copie de la derniere version saine de la configuration. */
const BACKUP_SUFFIX = '.bak';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * rename() avec quelques reprises : sous Windows, un antivirus ou l'indexeur
 * peut tenir le fichier ouvert une fraction de seconde (EPERM, EBUSY).
 */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      await sleep(40 * (attempt + 1));
    }
  }
}

/**
 * Ecriture atomique : fichier temporaire, puis renommage. Un arret brutal
 * pendant l'ecriture laisse l'ancienne version intacte, jamais un fichier a
 * moitie ecrit. La version remplacee, si elle etait saine, devient la
 * sauvegarde .bak.
 */
async function writeConfigFile(config: DashboardConfig, orgId: string): Promise<void> {
  const configFile = configFileForOrg(orgId);
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmpFile = `${configFile}.${process.pid}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(config, null, 2), 'utf-8');
  const previous = await fs.readFile(configFile, 'utf-8').catch(() => null);
  if (previous) {
    try {
      JSON.parse(previous);
      await fs.writeFile(configFile + BACKUP_SUFFIX, previous, 'utf-8');
    } catch {
      // Version precedente deja corrompue : on garde l'ancienne sauvegarde.
    }
  }
  await replaceFile(tmpFile, configFile);
}

/**
 * File d'attente par organisation : une seule lecture-modification-ecriture
 * a la fois. Sans elle, deux ecritures simultanees (veille d'un mineur et
 * ajout d'un autre, par exemple) se perdaient l'une l'autre.
 */
const configQueues = new Map<string, Promise<unknown>>();

function withConfigLock<T>(orgId: string, task: () => Promise<T>): Promise<T> {
  const previous = configQueues.get(orgId) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  configQueues.set(orgId, run.catch(() => undefined));
  return run;
}

async function ensureConfigFile(orgId: string) {
  const configFile = configFileForOrg(orgId);
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(configFile);
  } catch {
    await writeConfigFile(defaultConfig, orgId);
  }
}

async function readJsonConfig(file: string): Promise<DashboardConfig | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as DashboardConfig;
  } catch {
    return null;
  }
}

export async function readDashboardConfig(orgId = 'public'): Promise<DashboardConfig> {
  const effectiveOrgId = orgId || 'public';
  const configFile = configFileForOrg(effectiveOrgId);
  await ensureConfigFile(effectiveOrgId);
  let parsed = await readJsonConfig(configFile);
  if (!parsed) {
    // Fichier tronque ou corrompu : on repart de la derniere version saine.
    // Renvoyer les valeurs par defaut, comme avant, effacait toute la flotte
    // a la premiere ecriture suivante.
    parsed = await readJsonConfig(configFile + BACKUP_SUFFIX);
    if (!parsed) {
      throw new Error(`Configuration illisible : ${path.basename(configFile)} est corrompu et aucune sauvegarde saine n'existe (${path.basename(configFile)}${BACKUP_SUFFIX}).`);
    }
    console.error(`[config] ${path.basename(configFile)} illisible : lecture de la sauvegarde ${path.basename(configFile)}${BACKUP_SUFFIX}.`);
  }
  return {
    ...defaultConfig,
    ...parsed,
    alerts: {
      ...defaultConfig.alerts,
      ...(parsed.alerts || {}),
    },
    profitability: {
      ...defaultConfig.profitability,
      ...(parsed.profitability || {}),
    },
    ui: {
      ...defaultConfig.ui,
      ...(parsed.ui || {}),
    },
    miners: Array.isArray(parsed.miners) ? parsed.miners : defaultConfig.miners,
  };
}

export async function writeDashboardConfig(config: DashboardConfig, orgId = 'public'): Promise<void> {
  const effectiveOrgId = orgId || 'public';
  await withConfigLock(effectiveOrgId, () => writeConfigFile(config, effectiveOrgId));
}

export async function updateDashboardConfig(partial: Partial<DashboardConfig>, orgId = 'public'): Promise<DashboardConfig> {
  const effectiveOrgId = orgId || 'public';
  return withConfigLock(effectiveOrgId, () => mergeAndWriteConfig(partial, effectiveOrgId));
}

/**
 * Lecture-modification-ecriture sous verrou, pour les changements qui partent
 * de l'etat courant (« ce mineur-la, ce champ-la »).
 */
export async function mutateDashboardConfig(
  orgId: string,
  mutate: (config: DashboardConfig) => DashboardConfig | void,
): Promise<DashboardConfig> {
  const effectiveOrgId = orgId || 'public';
  return withConfigLock(effectiveOrgId, async () => {
    const config = await readDashboardConfig(effectiveOrgId);
    const next = mutate(config) || config;
    await writeConfigFile(next, effectiveOrgId);
    return next;
  });
}

/**
 * Garde les seules entrees de mineur bien formees. Une config ou une
 * sauvegarde mal formee faisait sinon tomber toutes les pages qui lisent la
 * flotte.
 */
export function sanitizeMiners(list: unknown): MinerNode[] {
  if (!Array.isArray(list)) return [];
  const protocols: MinerProtocol[] = ['cgminer', 'axeos', 'whatsminer', 'antminer', 'thoros'];
  return list.flatMap((entry): MinerNode[] => {
    if (!entry || typeof entry !== 'object') return [];
    const m = entry as Record<string, unknown>;
    const port = Number(m.port);
    if (typeof m.id !== 'string' || !m.id || typeof m.ip !== 'string' || !m.ip) return [];
    if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
    const group = cleanLabel(m.group, MINER_GROUP_MAX);
    return [{
      ...(m as unknown as MinerNode),
      id: m.id,
      ip: m.ip.trim(),
      port,
      name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.ip,
      enabled: m.enabled !== false,
      protocol: protocols.includes(m.protocol as MinerProtocol) ? (m.protocol as MinerProtocol) : undefined,
      group: group || undefined,
    }];
  });
}

async function mergeAndWriteConfig(partial: Partial<DashboardConfig>, orgId: string): Promise<DashboardConfig> {
  const current = await readDashboardConfig(orgId);
  const nextMiners = partial.miners ?? current.miners;
  const requestedSelectedMinerId = typeof partial.selectedMinerId === 'string' ? partial.selectedMinerId : current.selectedMinerId;
  const selectedExists = nextMiners.some((miner) => miner.id === requestedSelectedMinerId && miner.enabled);
  const fallbackSelected = nextMiners.find((miner) => miner.enabled)?.id ?? '';
  const merged: DashboardConfig = {
    ...current,
    ...partial,
    selectedMinerId: selectedExists ? requestedSelectedMinerId : fallbackSelected,
    alerts: {
      ...current.alerts,
      ...(partial.alerts || {}),
    },
    profitability: {
      ...current.profitability,
      ...(partial.profitability || {}),
    },
    ui: {
      ...current.ui,
      ...(partial.ui || {}),
    },
    nightSchedule: partial.nightSchedule !== undefined
      ? { ...(current.nightSchedule || {}), ...partial.nightSchedule }
      : current.nightSchedule,
    ocSchedule: partial.ocSchedule !== undefined
      ? { ...(current.ocSchedule || { enabled: false, defaultTier: 'balanced', windows: [] }), ...partial.ocSchedule }
      : current.ocSchedule,
    autoReboot: partial.autoReboot !== undefined
      ? { ...(current.autoReboot || { enabled: false }), ...partial.autoReboot }
      : current.autoReboot,
    poolWatch: partial.poolWatch !== undefined
      ? { ...(current.poolWatch || { enabled: true }), ...partial.poolWatch }
      : current.poolWatch,
    minerPower: partial.minerPower !== undefined
      ? {
          ...(current.minerPower || {}),
          ...partial.minerPower,
          // Les etats se fusionnent par mineur : ecrire l'un ne doit pas
          // effacer les autres.
          states: partial.minerPower.states !== undefined
            ? { ...(current.minerPower?.states || {}), ...partial.minerPower.states }
            : current.minerPower?.states,
        }
      : current.minerPower,
    vacationMode: partial.vacationMode !== undefined
      ? { ...(current.vacationMode || { enabled: false }), ...partial.vacationMode }
      : current.vacationMode,
    walletAddresses: partial.walletAddresses !== undefined
      ? partial.walletAddresses
      : current.walletAddresses,
    miners: nextMiners,
  };
  await writeConfigFile(merged, orgId);
  return merged;
}

/**
 * Le mineur designe par `minerId`. Sans identifiant, le mineur selectionne
 * (ou a defaut le premier actif). Un identifiant precis qui ne correspond a
 * rien leve MinerNotFoundError : il ne doit JAMAIS viser une autre machine,
 * ni pour l'affichage, ni surtout pour une commande.
 */
export async function getMinerById(minerId?: string, orgId = 'public'): Promise<MinerNode> {
  const config = await readDashboardConfig(orgId);
  if (minerId) {
    const found = config.miners.find((miner) => miner.id === minerId && miner.enabled);
    if (!found) throw new MinerNotFoundError(`Mineur « ${minerId} » introuvable ou désactivé.`);
    return found;
  }

  const selected = config.miners.find((miner) => miner.id === config.selectedMinerId && miner.enabled)
    ?? config.miners.find((miner) => miner.enabled);
  if (!selected) throw new MinerNotFoundError('Aucun mineur actif configuré.');
  return selected;
}

export async function resolveMinerId(minerId?: string, orgId = 'public'): Promise<string> {
  const miner = await getMinerById(minerId, orgId);
  return miner.id;
}
