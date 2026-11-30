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
import { appendTelemetry, average, readFirstTelemetry, readLatestTelemetry, readTelemetrySince, type MinerSnapshot } from '@/server/telemetry-store';
import { computeProfitability } from '@/server/profitability';
import { computeHealthScore } from '@/server/health-score';
import { recordDiffSample } from '@/server/miner-diff-db';
import { recordChipSample } from '@/server/chip-history';
import { notifyRecordDiffChanges } from '@/server/push-notifications';
import { pollMiner, getDriverForMiner, type PollResult } from '@/server/drivers';
import { ensureMinerProtocols } from '@/server/detect-protocols';
import { enforceOcSchedule, activeTierForSchedule } from '@/server/overclock-scheduler';
import { enforceOverclockGuard } from '@/server/overclock-guard';
import { enforceTuningWatch, type TuningWatchState } from '@/server/tuning-watch';
import { enforceMinerPower, desiredMode, activeIdleWindow, scheduledIdleEndsAt, type PowerRestorePoint } from '@/server/miner-power';
import type { IdleInfo } from '@/lib/idle-reason';
import { tempoIdleStatus } from '@/server/tempo';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';
import { rememberChipType } from '@/server/hardware-limits';
import { catalogEntryFor, detectCoin, type Coin } from '@/lib/coins';
import { remoteFleetFor } from '@/server/agent-link';
import { fetchPoolWorkersFrom, poolApisForFleet, poolSightings, poolApiForHost, poolApiAnswered } from '@/server/pool-workers';
import { isAutotuneTesting, isAutotuning, maybeStartScheduledAutotune, tickAutotune } from '@/server/autotune';
import { reconcileMinerIdentity } from '@/server/miner-identity';
import { isFirmwareSettling, isFirmwareUpdating } from '@/server/firmware-lock';
import { warnFailure } from '@/server/log';

/* ------------------------------------------------------------------ */
/*  Cache et mutualisation                                            */
/* ------------------------------------------------------------------ */

/**
 * Les appels a moins de 4 s d'intervalle (plusieurs onglets, la boucle et un
 * onglet) partagent un poll materiel. Le tableau de bord, lui, ne relit la
 * flotte que toutes les 15 s.
 */
export const FLEET_CACHE_TTL_MS = 4_000;

export type FleetPayload = Awaited<ReturnType<typeof buildFleetPayload>>;

const fleetCache = new Map<string, { ts: number; payload: FleetPayload }>();
const fleetInFlight = new Map<string, Promise<FleetPayload>>();

/**
 * Le dernier etat de la flotte, poll compris si le cache a plus de
 * `maxAgeMs`. Les appels simultanes partagent un seul poll.
 */
export async function getFleetPayload(orgId: string, options: { maxAgeMs?: number } = {}): Promise<FleetPayload> {
  // Serveur central : la flotte d'une organisation reliee est celle que son
  // appli de la maison vient d'envoyer. Le serveur ne contacte aucun mineur.
  const remote = remoteFleetFor(orgId);
  if (remote) {
    const payload = remote as unknown as FleetPayload;
    fleetCache.set(orgId, { ts: Date.now(), payload });
    return payload;
  }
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

/** Hashrate, consommation et erreurs de puce au dernier poll (bilan avant / apres un reglage). */
export function lastKnownMeasure(orgId: string, minerId: string): { hashrateTHs?: number; powerW?: number; errorRatePct?: number } | undefined {
  const miner = fleetCache.get(orgId)?.payload.fleet.find((entry) => entry.id === minerId);
  if (!miner?.online) return undefined;
  return { hashrateTHs: miner.latest?.hashrateTHs, powerW: miner.latest?.powerW, errorRatePct: miner.chips?.errorRatePct };
}

/** Etat de pause publie au dernier poll (AxeOS 2.15+) ; absent sans pause ou hors ligne. */
export function lastKnownPause(orgId: string, minerId: string): boolean | undefined {
  const miner = fleetCache.get(orgId)?.payload.fleet.find((entry) => entry.id === minerId);
  return miner?.online ? miner.miningPaused : undefined;
}

/** Etat d'arret publie au dernier poll (firmware NerdQAxe) ; absent ailleurs ou hors ligne. */
export function lastKnownShutdown(orgId: string, minerId: string): boolean | undefined {
  const miner = fleetCache.get(orgId)?.payload.fleet.find((entry) => entry.id === minerId);
  return miner?.online ? miner.shutdown : undefined;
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
  // En pleine mise a jour de firmware, le mineur ne sert qu'une requete a la
  // fois : on ne le sonde pas (il apparait hors ligne, sans alerte).
  if (isFirmwareUpdating(orgId, miner.id)) return null;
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
const STATS_WINDOW_MS = 24 * 60 * 60 * 1000;
const fleetStatsCache = new Map<string, { at: number; stats: Map<string, MinerStats> }>();

const EMPTY_STATS: MinerStats = {
  avgHashrate24h: 0,
  avgTemp24h: 0,
  uptimeRatio: 0,
  totalPoints24h: 0,
  healthScore: 0,
  sparkline24h: [],
};

/** Ramene une serie a `maxPoints` points regulierement espaces. */
function downsample(values: number[], maxPoints: number): number[] {
  if (values.length <= maxPoints) return values;
  const step = values.length / maxPoints;
  return Array.from({ length: maxPoints }, (_, i) => values[Math.floor(i * step)]);
}

/**
 * Tranches de 5 minutes ou l'application tournait. Un mineur muet n'ecrit
 * aucun point : c'est la seule facon de savoir qu'il aurait du repondre.
 * Deux sources : les mesures de n'importe quel mineur, et les polls de ce
 * processus (un mineur seul dans sa flotte compte ainsi ses pannes).
 */
const COVERAGE_BUCKET_MS = 5 * 60_000;
const polledBuckets = new Map<string, Set<number>>();
const bucketOf = (ts: number) => Math.floor(ts / COVERAGE_BUCKET_MS);

function markPolled(orgId: string, now = Date.now()) {
  const buckets = polledBuckets.get(orgId) ?? new Set<number>();
  buckets.add(bucketOf(now));
  const oldest = bucketOf(now - STATS_WINDOW_MS);
  for (const bucket of buckets) if (bucket < oldest) buckets.delete(bucket);
  polledBuckets.set(orgId, buckets);
}

/**
 * Statistiques 24 h de toute la flotte. La disponibilite compte les pannes :
 * une tranche ou l'application tournait et ou ce mineur n'a pas mine (muet, ou
 * pool coupee) est une tranche perdue. Avant, seuls ses propres points
 * comptaient : neuf heures de panne laissaient « 99,8 % disponible ». La veille
 * (Tempo, calendrier) n'est pas une panne : le mineur repond et garde sa pool.
 */
async function fleetStats(orgId: string, minerIds: string[]): Promise<Map<string, MinerStats>> {
  const key = `${orgId}:${minerIds.join(',')}`;
  const cached = fleetStatsCache.get(key);
  if (cached && Date.now() - cached.at < STATS_TTL_MS) return cached.stats;

  const from = Date.now() - STATS_WINDOW_MS;
  const firstBucket = bucketOf(from);
  // La tranche en cours n'est pas finie : ses mesures arrivent pendant ce poll.
  const currentBucket = bucketOf(Date.now());
  const series = await Promise.all(minerIds.map(async (id) => ({ id, points: await readTelemetrySince(id, orgId, from) })));
  const covered = new Set<number>([...(polledBuckets.get(orgId) ?? [])].filter((bucket) => bucket >= firstBucket));
  const mined = new Map<string, Set<number>>();
  for (const { id, points } of series) {
    const buckets = new Set<number>();
    for (const point of points) {
      const bucket = bucketOf(point.ts);
      covered.add(bucket);
      if (point.poolAlive) buckets.add(bucket);
    }
    mined.set(id, buckets);
  }

  const stats = new Map<string, MinerStats>();
  for (const { id, points } of series) {
    // Un mineur ajoute depuis peu ne compte qu'a partir de sa premiere mesure.
    const first = readFirstTelemetry(id, orgId);
    const startBucket = first != null && first > from ? bucketOf(first) : firstBucket;
    const mine = mined.get(id) ?? new Set<number>();
    let considered = 0;
    let available = 0;
    for (const bucket of covered) {
      if (bucket < startBucket || bucket >= currentBucket) continue;
      considered += 1;
      if (mine.has(bucket)) available += 1;
    }
    const uptimeRatio = considered
      ? available / considered
      : points.length ? points.filter((point) => point.poolAlive).length / points.length : 0;
    stats.set(id, {
      avgHashrate24h: average(points.map((point) => point.hashrateTHs)),
      avgTemp24h: average(points.map((point) => point.tempAvg)),
      uptimeRatio,
      totalPoints24h: points.length,
      healthScore: computeHealthScore(points, uptimeRatio),
      sparkline24h: downsample(points.map((point) => point.hashrateTHs), 48),
    });
  }
  fleetStatsCache.set(key, { at: Date.now(), stats });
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
      metadata: { messageFr: 'Redémarrage automatique : aucun hashrate depuis 5 minutes.' },
    }, orgId, { dedupeKey: `${miner.id}:auto-reboot`, dedupeWindowMs: 10 * 60 * 1000 }))
    .catch(warnFailure('relance auto', `${miner.name} : redémarrage automatique`));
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
  const tempo = config.vacationMode?.enabled
    ? null
    : await tempoIdleStatus(config.minerPower?.tempo).catch(() => null);
  const tempoIdle = Boolean(tempo?.idle);
  const now = new Date();
  const modeOf = (minerId: string) => desiredMode(minerId, config.minerPower, now, tempoIdle);
  // Pourquoi ce mineur est en veille, et jusqu'a quand (lib/idle-reason).
  const idleOf = (minerId: string): IdleInfo | undefined => {
    const mode = modeOf(minerId);
    if (mode === 'mining') return undefined;
    if (mode === 'stopped') return { cause: 'stopped' };
    const state = config.minerPower?.states?.[minerId];
    if (state?.mode === 'idle' && state.by === 'user') return { cause: 'user' };
    const until = scheduledIdleEndsAt(config.minerPower, minerId, now, tempoIdle, tempo?.until ?? undefined);
    if (tempo?.idle) {
      return { cause: 'tempo', colour: tempo.colour, peakOnly: tempo.peakOnly, nextColour: tempo.nextColour, again: tempo.thenIdleAgain, until };
    }
    return { cause: 'schedule', label: activeIdleWindow(config.minerPower?.schedule, minerId, now)?.label, until };
  };

  // Tous les mineurs en parallele, chacun par son driver.
  markPolled(orgId);
  const liveResults = await Promise.all(enabledMiners.map((miner) => pollWithBreaker(orgId, miner)));
  // Identite par MAC : retient la MAC de chaque mineur, et remet les noms
  // d'aplomb quand la box a echange des adresses (miner-identity).
  void reconcileMinerIdentity(orgId, enabledMiners, liveResults).catch(warnFailure('identité', 'rapprochement des adresses MAC'));
  const statsById = await fleetStats(orgId, enabledMiners.map((miner) => miner.id));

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
        // Ventilateur, frequence et tension : le pilote les remonte a part ;
        // on les garde avec la mesure pour les courbes de la fiche mineur.
        await appendTelemetry(miner.id, {
          ...live.snapshot,
          fanRpm: live.snapshot.fanRpm ?? (live.fanRpm || undefined),
          frequencyMHz: live.snapshot.frequencyMHz ?? (live.frequencyMHz || undefined),
          coreVoltageMV: live.snapshot.coreVoltageMV ?? (live.coreVoltageMV || undefined),
        }, orgId).catch(() => {});
        const diffChanges = recordDiffSample({
          orgId,
          minerId: miner.id,
          minerName: miner.name,
          accountKey: live.accountKey || '',
          poolUrl: live.poolUrl || '',
          source: live.source,
          bestDiff: live.snapshot.bestShare,
          sessionBestDiff: live.sessionBestDiff,
          lastDiff: live.snapshot.lastDiff,
          diffAccepted: live.snapshot.diffAccepted,
          diffRejected: live.snapshot.diffRejected,
          ts: live.snapshot.ts,
        });
        await notifyRecordDiffChanges(orgId, diffChanges, config.alerts.language);
        recordChipSample(orgId, miner.id, live.chips, live.snapshot.ts);
        // Pendant un banc d'essai, un point instable n'appelle pas de redemarrage ;
        // apres une mise a jour de firmware non plus, le temps que le hashrate
        // remonte ; ni une puce mise en pause sur le mineur lui-meme.
        maybeAutoReboot(orgId, config, miner, live, powerMode === 'mining' && !live.miningPaused && !isAutotuneTesting(orgId, miner.id) && !isFirmwareSettling(orgId, miner.id));
      } else {
        // Hors ligne : la derniere mesure connue, sans relire tout l'historique.
        latest = await readLatestTelemetry(miner.id, orgId);
      }

      const stats = statsById.get(miner.id) ?? EMPTY_STATS;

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
        group: miner.group || undefined,
        ip: miner.ip,
        port: miner.port,
        protocol: driver.protocol,
        driverLabel: driver.label,
        capabilities: driver.capabilities,
        // Veille, arret ou minage : l'etat voulu maintenant, creneaux et
        // Tempo compris.
        powerMode,
        // Cause de la veille et heure de reprise ; absent quand il mine.
        idle: idleOf(miner.id),
        // Puce en pause (AxeOS 2.15+) ; absent quand le firmware n'en a pas.
        miningPaused: live?.miningPaused,
        // Carte coupee (firmware NerdQAxe : commande d'arret ou surchauffe).
        shutdown: live?.shutdown,
        managedBy: miner.managedBy || 'direct',
        model,
        chipType: live?.chipType || undefined,
        online: Boolean(live),
        poolUrl: live?.poolUrl || '',
        // Pool de secours configure sur la machine, et s'il sert en ce moment.
        fallbackPoolUrl: live?.fallbackPoolUrl || undefined,
        usingFallback: live?.usingFallback,
        firmware: live?.firmware || undefined,
        // Carte AxeOS : une version plus recente peut ne pas la reconnaitre.
        boardVersion: live?.boardVersion || undefined,
        mac: miner.mac || live?.mac || undefined,
        accountKey: live?.accountKey || undefined,
        latest,
        frequencyMHz: live?.frequencyMHz || undefined,
        coreVoltageMV: live?.coreVoltageMV || undefined,
        fanRpm: fanRpm || undefined,
        uptimeSeconds: live?.uptime || undefined,
        // Detail par puce de la mesure en cours ; hors ligne, il n'y en a pas.
        chips: live?.chips ?? null,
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
        /** Monnaie minee, et son sigle (lib/coins) ; remplies juste apres. */
        coin: undefined as Coin | undefined,
        coinTicker: undefined as string | undefined,
      };
    }),
  );

  // Monnaie minee par chaque machine : son adresse de paiement, le nom donne
  // au pool dans le catalogue, puis l'adresse du pool.
  for (const miner of fleet) {
    if (!miner.poolUrl) continue;
    const entry = catalogEntryFor(config.poolCatalog, miner.poolUrl, miner.accountKey);
    const guess = detectCoin({ url: miner.poolUrl, wallet: miner.accountKey, name: entry?.name });
    miner.coin = guess.coin;
    miner.coinTicker = guess.ticker ?? undefined;
  }

  // Le pool recoit-il ce que chaque machine dit produire ? Le verdict sert au
  // conseiller (« mineur qui hashe dans le vide ») ; les sessions du pool ne
  // s'affichent plus dans la liste des mineurs.
  const poolWatch = config.poolWatch;
  if (poolWatch?.enabled !== false) {
    try {
      // Certains drivers renvoient « wallet.worker » entier comme accountKey :
      // on ne garde que la partie avant le point.
      const walletOf = (key: string) => key.split('.')[0].trim();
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

      const sightings = poolSightings(
        all,
        fleet
          .filter((miner) => miner.accountKey)
          .map((miner) => ({
            id: miner.id,
            wallet: walletOf(miner.accountKey as string),
            name: miner.name,
            hashrateTHs: miner.latest?.hashrateTHs || 0,
            // « Surveille » seulement si l'API de son pool a deja repondu :
            // une API muette (panne, protection anti-robots) ne permet pas
            // de conclure que le pool ne voit pas le mineur.
            watched: Boolean(miner.poolUrl && poolApiAnswered(poolApiForHost(miner.poolUrl))),
          })),
      );
      for (const miner of fleet) miner.seenByPool = sightings[miner.id] ?? null;
    } catch {
      // Le pool ne doit jamais faire echouer l'affichage de la flotte locale.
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

  // Banc d'essai (Overclock › Reglage auto) : avance d'apres cette mesure.
  // Les mineurs en test sortent des automatismes ci-dessous, qui sinon
  // changeraient leur reglage en plein essai.
  void tickAutotune({
    orgId,
    miners: enabledMiners,
    live: new Map(enabledMiners.map((miner, i) => [miner.id, liveResults[i]])),
  });
  const untunedMiners = enabledMiners.filter((miner) => !isAutotuning(orgId, miner.id));
  // Reglage auto programme la nuit (Overclock › Programmer).
  void maybeStartScheduledAutotune({ orgId, config, fleet }).catch(warnFailure('autotune', 'réglage auto programmé'));

  // Planning d'overclock : applique le palier actif (sans bloquer la reponse)
  // aux seuls mineurs censes miner, et expose le palier en cours.
  const ocActive = activeTierForSchedule(config.ocSchedule);
  const ocEnabled = Boolean(config.ocSchedule?.enabled && !config.vacationMode?.enabled);
  if (ocEnabled) {
    void enforceOcSchedule({
      orgId,
      schedule: config.ocSchedule,
      miners: untunedMiners,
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
    void enforceOverclockGuard({ orgId, miners: untunedMiners, tempMaxByMiner: tempByMiner, chipByMiner, alerts: config.alerts });
  }

  // Filet apres un reglage : mineur tombe ou puces qui decrochent, et il
  // retrouve ses valeurs d'avant.
  {
    const stateByMiner: Record<string, TuningWatchState | undefined> = {};
    for (const m of fleet) {
      stateByMiner[m.id] = m.online
        ? { online: true, errorRatePct: m.chips?.errorRatePct, hashrateTHs: m.latest?.hashrateTHs, powerW: m.latest?.powerW }
        : { online: false };
    }
    void enforceTuningWatch({ orgId, miners: untunedMiners, stateByMiner, alerts: config.alerts });
  }

  // Veille et arret programmes. Le mode vacances prend la main sur tout.
  if (!config.vacationMode?.enabled) {
    const currentByMiner: Record<string, PowerRestorePoint> = {};
    const pausedByMiner: Record<string, boolean | undefined> = {};
    const shutdownByMiner: Record<string, boolean | undefined> = {};
    for (const m of fleet) {
      currentByMiner[m.id] = { frequencyMHz: m.frequencyMHz, coreVoltageMV: m.coreVoltageMV };
      pausedByMiner[m.id] = m.online ? m.miningPaused : undefined;
      shutdownByMiner[m.id] = m.online ? m.shutdown : undefined;
    }
    void enforceMinerPower({
      orgId,
      power: config.minerPower,
      miners: untunedMiners,
      chipByMiner,
      currentByMiner,
      pausedByMiner,
      shutdownByMiner,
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
    nightModeActive,
    tempoIdle,
    tempo: tempo ? { colour: tempo.colour, idle: tempo.idle, until: tempo.until, peakOnly: tempo.peakOnly } : null,
    ocScheduleEnabled: config.ocSchedule?.enabled || false,
    ocActiveTier: ocActive ? { tier: ocActive.tier, label: ocActive.label, source: ocActive.source } : null,
    vacationMode: config.vacationMode?.enabled || false,
    autoReboot: config.autoReboot?.enabled || false,
  };
}
