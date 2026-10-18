/**
 * Poll de la flotte : materiel, telemetrie, agregats, et automatismes.
 *
 * Partage entre la route /api/miner/fleet (navigateur ouvert) et la boucle
 * serveur (background-loop.ts), qui le lance meme sans aucun navigateur :
 * planning d'overclock, veille et Tempo, filet thermique et redemarrage
 * automatique ne dependent plus d'un onglet ouvert.
 *
 * Un cache court mutualise les appels : plusieurs onglets, ou la boucle et
 * un onglet, ne declenchent qu'un seul poll du materiel.
 */
import { readDashboardConfig, updateDashboardConfig, type DashboardConfig, type MinerNode } from '@/server/miner-config';
import { appendTelemetry, average, readLatestTelemetry, readTelemetrySince, type MinerSnapshot } from '@/server/telemetry-store';
import { computeProfitability } from '@/server/profitability';
import { computeHealthScore } from '@/server/health-score';
import { recordDiffSample } from '@/server/miner-diff-db';
import { notifyRecordDiffChanges } from '@/server/push-notifications';
import { pollMiner, getDriverForMiner, type PollResult } from '@/server/drivers';
import { ensureMinerProtocols } from '@/server/detect-protocols';
import { enforceOcSchedule, activeTierForSchedule } from '@/server/overclock-scheduler';
import { enforceOverclockGuard } from '@/server/overclock-guard';
import { enforceMinerPower, desiredMode, type PowerRestorePoint } from '@/server/miner-power';
import { tempoWantsIdle } from '@/server/tempo';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';
import { rememberChipType } from '@/server/hardware-limits';
import { fetchPoolWorkersFrom, selectOwnWorkers, poolApisForFleet, poolSightings, poolApiForHost, type ObservedMiner } from '@/server/pool-workers';

/* ------------------------------------------------------------------ */
/*  Cache et mutualisation                                            */
/* ------------------------------------------------------------------ */

/** Le tableau de bord interroge toutes les 5 s : un poll materiel au plus. */
export const FLEET_CACHE_TTL_MS = 4_000;

export type FleetPayload = Awaited<ReturnType<typeof buildFleetPayload>>;

const fleetCache = new Map<string, { ts: number; payload: FleetPayload }>();
const fleetInFlight = new Map<string, Promise<FleetPayload>>();

/**
 * Le dernier etat de la flotte, poll compris si le cache a plus de
 * `maxAgeMs`. Les appels simultanes partagent un seul poll.
 */
export async function getFleetPayload(orgId: string, options: { maxAgeMs?: number } = {}): Promise<FleetPayload> {
  const maxAgeMs = options.maxAgeMs ?? FLEET_CACHE_TTL_MS;
  const cached = fleetCache.get(orgId);
  if (cached && Date.now() - cached.ts < maxAgeMs) return cached.payload;

  let pending = fleetInFlight.get(orgId);
  if (!pending) {
    pending = buildFleetPayload(orgId)
      .then((payload) => {
        fleetCache.set(orgId, { ts: Date.now(), payload });
        return payload;
      })
      .finally(() => fleetInFlight.delete(orgId));
    fleetInFlight.set(orgId, pending);
  }
  return pending;
}

/** Frequence et tension relevees au dernier poll (point de restauration de veille). */
export function lastKnownSettings(orgId: string, minerId: string): PowerRestorePoint | null {
  const miner = fleetCache.get(orgId)?.payload.fleet.find((entry) => entry.id === minerId);
  if (!miner?.frequencyMHz || !miner.coreVoltageMV) return null;
  return { frequencyMHz: miner.frequencyMHz, coreVoltageMV: miner.coreVoltageMV };
}

/* ------------------------------------------------------------------ */
/*  Mineurs injoignables                                              */
/* ------------------------------------------------------------------ */

/**
 * Apres deux polls sans reponse, un mineur n'est plus resonde qu'une fois
 * toutes les 30 s : un seul mineur eteint retardait chaque reponse de 5 s.
 */
const OFFLINE_RETRY_MS = 30_000;
const unreachable = new Map<string, { failures: number; nextTryAt: number }>();

async function pollWithBreaker(orgId: string, miner: MinerNode): Promise<PollResult | null> {
  const key = `${orgId}:${miner.id}`;
  const state = unreachable.get(key);
  if (state && state.failures >= 2 && Date.now() < state.nextTryAt) return null;

  const result = await pollMiner(miner).catch(() => null);
  if (result) {
    unreachable.delete(key);
  } else {
    unreachable.set(key, { failures: (state?.failures ?? 0) + 1, nextTryAt: Date.now() + OFFLINE_RETRY_MS });
  }
  return result;
}

/* ------------------------------------------------------------------ */
/*  Statistiques 24 h                                                 */
/* ------------------------------------------------------------------ */

type MinerStats = {
  avgHashrate24h: number;
  avgTemp24h: number;
  uptimeRatio: number;
  totalPoints24h: number;
  healthScore: ReturnType<typeof computeHealthScore>;
  sparkline24h: number[];
};

/**
 * Les moyennes 24 h bougent peu d'un poll a l'autre : on les recalcule une
 * fois par minute plutot qu'a chaque poll (avant : tout l'historique relu,
 * jusqu'a 12 000 points par mineur, toutes les 3 s).
 */
const STATS_TTL_MS = 60_000;
const statsCache = new Map<string, { at: number; stats: MinerStats }>();

/** Ramene une serie a `maxPoints` points regulierement espaces. */
function downsample(values: number[], maxPoints: number): number[] {
  if (values.length <= maxPoints) return values;
  const step = values.length / maxPoints;
  return Array.from({ length: maxPoints }, (_, i) => values[Math.floor(i * step)]);
}

async function statsFor(orgId: string, minerId: string): Promise<MinerStats> {
  const key = `${orgId}:${minerId}`;
  const cached = statsCache.get(key);
  if (cached && Date.now() - cached.at < STATS_TTL_MS) return cached.stats;

  const last24h = await readTelemetrySince(minerId, orgId, Date.now() - 24 * 60 * 60 * 1000);
  const stats: MinerStats = {
    avgHashrate24h: average(last24h.map((point) => point.hashrateTHs)),
    avgTemp24h: average(last24h.map((point) => point.tempAvg)),
    uptimeRatio: last24h.length ? last24h.filter((point) => point.poolAlive).length / last24h.length : 0,
    totalPoints24h: last24h.length,
    healthScore: computeHealthScore(last24h),
    sparkline24h: downsample(last24h.map((point) => point.hashrateTHs), 48),
  };
  statsCache.set(key, { at: Date.now(), stats });
  return stats;
}

/* ------------------------------------------------------------------ */
/*  Redemarrage automatique                                           */
/* ------------------------------------------------------------------ */

const AUTO_REBOOT_STALL_MS = 5 * 60 * 1000;
const REBOOT_COOLDOWN_MS = 30 * 60 * 1000;
const stalledSince = new Map<string, number>();
const lastAutoReboot = new Map<string, number>();

/**
 * Un mineur joignable mais qui ne produit plus rien depuis 5 minutes est
 * redemarre, par son propre driver (avant : une commande cgminer brute, sans
 * effet sur AxeOS et ThorOS, envoyee a un mineur deja injoignable).
 */
function maybeAutoReboot(orgId: string, config: DashboardConfig, miner: MinerNode, live: PollResult, mining: boolean): void {
  const key = `${orgId}:${miner.id}`;
  const cgminerFamily = !miner.protocol || miner.protocol === 'cgminer' || miner.protocol === 'antminer' || miner.protocol === 'whatsminer';
  // AxeOS deduit « pool vivant » du compteur de parts : seul un hashrate nul
  // y est un signe fiable.
  const stalled = mining && (live.snapshot.hashrateTHs <= 0 || (cgminerFamily && !live.snapshot.poolAlive));
  if (!stalled) {
    stalledSince.delete(key);
    return;
  }
  const since = stalledSince.get(key) ?? Date.now();
  stalledSince.set(key, since);

  if (!config.autoReboot?.enabled || config.vacationMode?.enabled) return;
  if (Date.now() - since < AUTO_REBOOT_STALL_MS) return;
  if (Date.now() - (lastAutoReboot.get(key) ?? 0) < REBOOT_COOLDOWN_MS) return;
  if (!isMinerActionSupported(miner, 'reboot')) return;

  lastAutoReboot.set(key, Date.now());
  stalledSince.delete(key);
  void executeMinerAction({ miner, orgId, action: 'reboot' })
    .then(() => appendMinerEvent({
      ts: Date.now(),
      type: 'auto-reboot',
      category: 'action',
      severity: 'warning',
      minerId: miner.id,
      minerName: miner.name,
      message: 'Automatic reboot: no hashrate for 5 minutes.',
    }, orgId, { dedupeKey: `${miner.id}:auto-reboot`, dedupeWindowMs: 10 * 60 * 1000 }))
    .catch(() => {});
}

/* ------------------------------------------------------------------ */
/*  Poll                                                              */
/* ------------------------------------------------------------------ */

/** Estimation grossiere du bruit (dB) d'apres la vitesse du ventilateur. */
function estimateNoisedB(fanRpm: number): number {
  if (!fanRpm || fanRpm <= 0) return 0;
  // Ventilateur d'ASIC typique : ~30 dB a 1000 tr/min, ~75 dB au-dela de 6000.
  const dB = 20 + 15 * Math.log10(Math.max(fanRpm, 100) / 100);
  return Math.round(Math.min(dB, 85) * 10) / 10;
}

/** Poll complet de la flotte d'une organisation (materiel + stats + agregats). */
async function buildFleetPayload(orgId: string) {
  const config = await readDashboardConfig(orgId);
  // Protocole des anciennes configurations, pour router badges et commandes.
  const enabledMiners = await ensureMinerProtocols(orgId, config.miners.filter((m) => m.enabled));

  // Couleur Tempo du jour : elle decide de la veille et de l'etat affiche.
  const tempoIdle = config.vacationMode?.enabled
    ? false
    : await tempoWantsIdle(config.minerPower?.tempo).catch(() => false);
  const now = new Date();
  const modeOf = (minerId: string) => desiredMode(minerId, config.minerPower, now, tempoIdle);

  // Tous les mineurs en parallele, chacun par son driver.
  const liveResults = await Promise.all(enabledMiners.map((miner) => pollWithBreaker(orgId, miner)));

  const fleet = await Promise.all(
    enabledMiners.map(async (miner, i) => {
      const live = liveResults[i];
      let latest: MinerSnapshot | null = null;
      let model = miner.model;
      const powerMode = modeOf(miner.id);

      if (live) {
        latest = live.snapshot;
        if (live.model) model = live.model;
        rememberChipType(orgId, miner.id, live.chipType);
        await appendTelemetry(miner.id, live.snapshot, orgId).catch(() => {});
        const diffChanges = recordDiffSample({
          orgId,
          minerId: miner.id,
          minerName: miner.name,
          accountKey: live.accountKey || '',
          poolUrl: live.poolUrl || '',
          source: live.source,
          bestDiff: live.snapshot.bestShare,
          lastDiff: live.snapshot.lastDiff,
          diffAccepted: live.snapshot.diffAccepted,
          diffRejected: live.snapshot.diffRejected,
          ts: live.snapshot.ts,
        });
        await notifyRecordDiffChanges(orgId, diffChanges);
        maybeAutoReboot(orgId, config, miner, live, powerMode === 'mining');
      } else {
        // Hors ligne : la derniere mesure connue, sans relire tout l'historique.
        latest = await readLatestTelemetry(miner.id, orgId);
      }

      const stats = await statsFor(orgId, miner.id);

      let profitability = null;
      if (latest) {
        try {
          profitability = await computeProfitability({
            hashrateTHs: latest.hashrateTHs,
            powerW: latest.powerW,
            elecCostEurKwh: config.profitability.elecCostEurKwh,
            poolFeePct: config.profitability.poolFeePct,
          });
        } catch { /* ignore */ }
      }

      // Chance : meilleure part / difficulte de la derniere part.
      const bestShare = latest?.bestShare || 0;
      const lastDiff = latest?.lastDiff || 0;
      const luck = lastDiff > 0 ? bestShare / lastDiff : 0;
      const fanRpm = live?.fanRpm || 0;
      const noisedB = estimateNoisedB(fanRpm);

      const daysSinceMaintenance = miner.lastMaintenanceTs
        ? Math.floor((Date.now() - miner.lastMaintenanceTs) / (24 * 60 * 60 * 1000))
        : undefined;

      const driver = getDriverForMiner(miner);

      return {
        id: miner.id,
        name: miner.name,
        ip: miner.ip,
        port: miner.port,
        protocol: driver.protocol,
        driverLabel: driver.label,
        capabilities: driver.capabilities,
        // Veille, arret ou minage : l'etat voulu maintenant, creneaux et
        // Tempo compris.
        powerMode,
        managedBy: miner.managedBy || 'direct',
        model,
        chipType: live?.chipType || undefined,
        online: Boolean(live),
        poolUrl: live?.poolUrl || '',
        accountKey: live?.accountKey || undefined,
        latest,
        frequencyMHz: live?.frequencyMHz || undefined,
        coreVoltageMV: live?.coreVoltageMV || undefined,
        fanRpm: fanRpm || undefined,
        uptimeSeconds: live?.uptime || undefined,
        noisedB: noisedB || undefined,
        luck: luck || undefined,
        sparkline24h: stats.sparkline24h,
        daysSinceMaintenance,
        lastMaintenanceTs: miner.lastMaintenanceTs || undefined,
        stats: {
          avgHashrate24h: stats.avgHashrate24h,
          avgTemp24h: stats.avgTemp24h,
          uptimeRatio: stats.uptimeRatio,
          totalPoints24h: stats.totalPoints24h,
          healthScore: stats.healthScore,
        },
        profitability: profitability
          ? {
              dailyNetEur: profitability.dailyNetEur,
              dailyBtc: profitability.dailyBtc,
              dailyElecCostEur: profitability.dailyElecCostEur,
            }
          : null,
        seenByPool: null as boolean | null,
      };
    }),
  );

  // Mineurs vus par le pool mais injoignables en local (NerdNOS et
  // assimiles, qui n'ouvrent aucun port une fois configures).
  let poolWorkers: ObservedMiner[] = [];
  const poolWatch = config.poolWatch;
  if (poolWatch?.enabled !== false) {
    try {
      // Certains drivers renvoient « wallet.worker » entier comme accountKey :
      // on ne garde que la partie avant le point.
      const walletOf = (key: string) => key.split('.')[0].trim();
      const wallets = new Set<string>();
      for (const miner of fleet) {
        if (miner.accountKey) wallets.add(walletOf(miner.accountKey));
      }
      for (const extra of poolWatch?.extraWallets || []) {
        if (extra.trim()) wallets.add(extra.trim());
      }

      const locals = fleet
        .filter((miner) => miner.accountKey)
        .map((miner) => ({
          wallet: walletOf(miner.accountKey as string),
          name: miner.name,
          hashrateTHs: miner.latest?.hashrateTHs || 0,
        }));

      const manual = poolWatch?.apiUrls?.length
        ? poolWatch.apiUrls
        : poolWatch?.apiUrl
          ? [poolWatch.apiUrl]
          : [];
      const endpoints = poolApisForFleet(
        fleet.map((miner) => miner.poolUrl || '').filter(Boolean),
        manual,
      );
      const all = await fetchPoolWorkersFrom(endpoints);
      poolWorkers = selectOwnWorkers(all, wallets, locals);

      // Le pool recoit-il ce que chaque machine dit produire ?
      const sightings = poolSightings(
        all,
        fleet
          .filter((miner) => miner.accountKey)
          .map((miner) => ({
            id: miner.id,
            wallet: walletOf(miner.accountKey as string),
            name: miner.name,
            hashrateTHs: miner.latest?.hashrateTHs || 0,
            watched: Boolean(miner.poolUrl && poolApiForHost(miner.poolUrl)),
          })),
      );
      for (const miner of fleet) miner.seenByPool = sightings[miner.id] ?? null;
    } catch {
      // Le pool ne doit jamais faire echouer l'affichage de la flotte locale.
      poolWorkers = [];
    }
  }

  // Totaux : les mineurs hors ligne ne comptent pas, leur derniere mesure
  // n'est plus vraie.
  const onlineMiners = fleet.filter((m) => m.online);
  const totalHashrate = onlineMiners.reduce((sum, m) => sum + (m.latest?.hashrateTHs || 0), 0);
  const totalPower = onlineMiners.reduce((sum, m) => sum + (m.latest?.powerW || 0), 0);
  const totalDailyNetEur = onlineMiners.reduce((sum, m) => sum + (m.profitability?.dailyNetEur || 0), 0);
  const totalDailyBtc = onlineMiners.reduce((sum, m) => sum + (m.profitability?.dailyBtc || 0), 0);
  const withTemp = onlineMiners.filter((m) => m.latest && m.latest.tempAvg > 0);
  const avgTemp = withTemp.length
    ? withTemp.reduce((sum, m) => sum + (m.latest?.tempAvg || 0), 0) / withTemp.length
    : 0;
  const totalDiffAccepted = fleet.reduce((sum, m) => sum + (m.latest?.diffAccepted || 0), 0);
  const totalAccepted = fleet.reduce((sum, m) => sum + (m.latest?.accepted || 0), 0);
  const bestShareFleet = Math.max(0, ...fleet.map((m) => m.latest?.bestShare || 0));

  // Ancien mode nuit (remplace par le planning, garde pour l'affichage).
  let nightModeActive = false;
  const ns = config.nightSchedule;
  if (ns?.enabled) {
    const hour = now.getHours();
    nightModeActive = ns.startHour > ns.endHour
      ? hour >= ns.startHour || hour < ns.endHour
      : hour >= ns.startHour && hour < ns.endHour;
  }

  const chipByMiner: Record<string, string> = {};
  for (const m of fleet) if (m.chipType) chipByMiner[m.id] = m.chipType;

  // Planning d'overclock : applique le palier actif (sans bloquer la reponse)
  // aux seuls mineurs censes miner, et expose le palier en cours.
  const ocActive = activeTierForSchedule(config.ocSchedule);
  const ocEnabled = Boolean(config.ocSchedule?.enabled && !config.vacationMode?.enabled);
  if (ocEnabled) {
    void enforceOcSchedule({
      orgId,
      schedule: config.ocSchedule,
      miners: enabledMiners,
      chipByMiner,
      isMining: (minerId) => modeOf(minerId) === 'mining',
    });
  }

  // Filet thermique apres un overclock. Sur AxeOS, la temperature de la puce
  // (le regulateur, plus chaud, a sa propre limite) ; ailleurs, la plus haute.
  {
    const tempByMiner: Record<string, number | undefined> = {};
    for (const m of fleet) {
      if (!m.online) continue;
      tempByMiner[m.id] = m.protocol === 'axeos'
        ? m.latest?.tempAvg
        : m.latest?.tempMax || m.latest?.tempAvg;
    }
    void enforceOverclockGuard({ orgId, miners: enabledMiners, tempMaxByMiner: tempByMiner, chipByMiner, alerts: config.alerts });
  }

  // Veille et arret programmes. Le mode vacances prend la main sur tout.
  if (!config.vacationMode?.enabled) {
    const currentByMiner: Record<string, PowerRestorePoint> = {};
    for (const m of fleet) {
      currentByMiner[m.id] = { frequencyMHz: m.frequencyMHz, coreVoltageMV: m.coreVoltageMV };
    }
    void enforceMinerPower({
      orgId,
      power: config.minerPower,
      miners: enabledMiners,
      chipByMiner,
      currentByMiner,
      tempoIdle,
      ocTier: ocEnabled ? ocActive?.tier : undefined,
      persist: async (minerId, state) => {
        await updateDashboardConfig({ minerPower: { states: { [minerId]: state } } }, orgId);
      },
    });
  }

  return {
    fleet,
    totals: {
      miners: fleet.length,
      online: onlineMiners.length,
      offline: fleet.length - onlineMiners.length,
      hashrateTHs: totalHashrate,
      powerW: totalPower,
      dailyNetEur: totalDailyNetEur,
      dailyBtc: totalDailyBtc,
      avgTempC: avgTemp,
      totalDiffAccepted,
      totalAccepted,
      bestShareFleet,
    },
    poolWorkers,
    nightModeActive,
    tempoIdle,
    ocScheduleEnabled: config.ocSchedule?.enabled || false,
    ocActiveTier: ocActive ? { tier: ocActive.tier, label: ocActive.label, source: ocActive.source } : null,
    vacationMode: config.vacationMode?.enabled || false,
    autoReboot: config.autoReboot?.enabled || false,
  };
}
