/**
 * Alertes : Discord / Slack (webhook), Telegram, notifications push.
 *
 * Evaluees par la boucle serveur pour TOUTE la flotte, navigateur ferme
 * compris ; avant, elles ne l'etaient que pendant qu'une fiche mineur etait
 * ouverte. Chaque alerte a un etat par mineur :
 *   - elle part quand la condition dure (deux ou trois mesures d'affilee :
 *     un pic isole ne reveille personne) ;
 *   - elle se rappelle a intervalle long tant qu'elle dure ;
 *   - un message « resolu » part quand elle cesse.
 *
 * Les messages suivent la langue choisie dans l'interface (alerts.language),
 * et a defaut celle du systeme (miner-config).
 */
import type { AlertSettings, DashboardConfig, MinerNode } from '@/server/miner-config';
import { average, readRecentTelemetry, type MinerSnapshot } from '@/server/telemetry-store';
import { appendAlertEvent, lastAlertAt, markAlertsResolved, type AlertEvent } from '@/server/alert-history';
import { appendMinerEvent, type MinerEventSeverity } from '@/server/event-history';
import { sendPushNotificationToOrg } from '@/server/push-notifications';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { cgminerQuery } from '@/server/drivers/transport';
import type { MinerPowerMode } from '@/server/miner-power';
import { analyseChips, ERROR_RATE_ALERT_PCT, type ChipReport } from '@/lib/chip-health';
import { isAutotuneTesting } from '@/server/autotune';
import { isFirmwareSettling } from '@/server/firmware-lock';
import { buildMonthlyReport } from '@/server/monthly-report';
import { warnFailure } from '@/server/log';
import { distinctNames } from '@/lib/miner-names';
import { loadState, saveState } from '@/server/state-file';
import { pingHost } from '@/server/ping';
import { coinOfPool, type Coin } from '@/lib/coins';
import { getBchDifficulty, getCryptoData } from '@/server/profitability';

/** Ce dont l'evaluation a besoin pour un mineur, tel que le poll le decrit. */
export type FleetMinerView = {
  id: string;
  name: string;
  online: boolean;
  protocol?: string;
  powerMode?: MinerPowerMode;
  latest: MinerSnapshot | null;
  uptimeSeconds?: number;
  stats?: { avgHashrate24h: number; avgTemp24h: number; uptimeRatio: number };
  /** Detail par puce de la mesure en cours (lib/chip-health). */
  chips?: ChipReport | null;
  /** Pool actuel : la monnaie minee, pour le bilan mensuel. */
  poolUrl?: string;
  /** Puce en pause (AxeOS 2.15+), meme decidee sur le mineur lui-meme. */
  miningPaused?: boolean;
  /** Adresse du mineur, pour le ping de diagnostic quand il se tait. */
  ip?: string;
  /** Monnaie minee, telle que la flotte l'a reconnue (lib/coins). */
  coin?: Coin;
};

const tr = (settings: AlertSettings, fr: string, en: string) => (settings.language === 'fr' ? fr : en);

/* ------------------------------------------------------------------ */
/*  Canaux                                                            */
/* ------------------------------------------------------------------ */

const CHANNEL_TIMEOUT_MS = 8_000;

/** Corps commun a Discord (`content`) et Slack (`text`) : le test envoie le meme. */
async function postWebhook(url: string, message: string): Promise<void> {
  const target = new URL(url);
  if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error('URL must start with https://');
  const res = await fetch(target, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: message, text: message }),
    signal: AbortSignal.timeout(CHANNEL_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

async function postTelegram(token: string, chatId: string, message: string): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: message }),
    signal: AbortSignal.timeout(CHANNEL_TIMEOUT_MS),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({})) as { description?: string };
    throw new Error(json.description || `HTTP ${res.status}`);
  }
}

/**
 * Envoie un message sur tous les canaux configures. Ne leve jamais : une
 * alerte ne doit pas faire tomber le poll. Les echecs vont au journal.
 */
export async function sendAlert(message: string, settings: AlertSettings): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (settings.webhookUrl) tasks.push(postWebhook(settings.webhookUrl, message));
  if (settings.telegramBotToken && settings.telegramChatId) {
    tasks.push(postTelegram(settings.telegramBotToken, settings.telegramChatId, message));
  }
  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === 'rejected') {
      console.warn(`[alertes] envoi échoué : ${(result.reason as Error)?.message || result.reason}`);
    }
  }
}

export type ChannelTestResult = { ok: boolean; error?: string };

/**
 * Envoie un message de test sur chaque canal renseigne et rapporte le
 * resultat de chacun, par le meme chemin que les vraies alertes.
 */
export async function testAlertChannels(
  channels: Pick<AlertSettings, 'webhookUrl' | 'telegramBotToken' | 'telegramChatId'>,
  message: string,
): Promise<{ webhook?: ChannelTestResult; telegram?: ChannelTestResult }> {
  const result: { webhook?: ChannelTestResult; telegram?: ChannelTestResult } = {};
  // « fetch failed » n'apprend rien : la vraie raison (DNS, refus, delai)
  // est dans `cause`.
  const describe = (error: unknown) => {
    if (!(error instanceof Error)) return String(error);
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    if (error.name === 'TimeoutError') return 'timeout';
    return cause?.code || cause?.message || error.message;
  };

  if (channels.webhookUrl) {
    try {
      await postWebhook(channels.webhookUrl, message);
      result.webhook = { ok: true };
    } catch (error) {
      result.webhook = { ok: false, error: describe(error) };
    }
  }

  if (channels.telegramBotToken && channels.telegramChatId) {
    try {
      await postTelegram(channels.telegramBotToken, channels.telegramChatId, message);
      result.telegram = { ok: true };
    } catch (error) {
      result.telegram = { ok: false, error: describe(error) };
    }
  }

  return result;
}

/* ------------------------------------------------------------------ */
/*  Etat des alertes                                                  */
/* ------------------------------------------------------------------ */

type AlertKind = 'thermal' | 'hashrate-drop' | 'pool-down' | 'anomaly' | 'offline' | 'chip-errors' | 'chip-weak' | 'chip-hot';

/** Mesures consecutives (une toutes les 20 s) avant de declencher. */
const CONFIRM_AFTER: Record<AlertKind, number> = {
  thermal: 2,
  'hashrate-drop': 3,
  'pool-down': 3,
  anomaly: 6,
  offline: 3,
  // Deja une moyenne sur 15 minutes.
  'chip-errors': 3,
  // Cinq minutes : une mesure de domaine isolee peut flancher.
  'chip-weak': 15,
  'chip-hot': 3,
};

/** Rappel tant que le probleme dure. */
const REMIND_EVERY_MS: Record<AlertKind, number> = {
  thermal: 30 * 60 * 1000,
  'hashrate-drop': 2 * 60 * 60 * 1000,
  'pool-down': 30 * 60 * 1000,
  anomaly: 6 * 60 * 60 * 1000,
  offline: 60 * 60 * 1000,
  'chip-errors': 6 * 60 * 60 * 1000,
  'chip-weak': 6 * 60 * 60 * 1000,
  'chip-hot': 30 * 60 * 1000,
};

type AlertState = {
  streak: number;
  active: boolean;
  notifiedAt: number;
  /** Premiere mesure ou la condition etait vraie, dans la serie en cours. */
  since: number;
};
const states = new Map<string, AlertState>();

function track(key: string, kind: AlertKind, condition: boolean, since?: number): 'raise' | 'remind' | 'resolve' | null {
  const now = Date.now();
  // `since` : debut reel quand l'appelant le connait (derniere reponse d'un
  // mineur muet), sinon la premiere mesure ou la condition est vraie.
  const state = states.get(key) ?? { streak: 0, active: false, notifiedAt: 0, since: since && since < now ? since : now };
  if (!condition) {
    states.delete(key);
    return state.active ? 'resolve' : null;
  }
  state.streak += 1;
  states.set(key, state);
  if (!state.active) {
    if (state.streak < CONFIRM_AFTER[kind]) return null;
    state.active = true;
    state.notifiedAt = now;
    return 'raise';
  }
  if (now - state.notifiedAt >= REMIND_EVERY_MS[kind]) {
    state.notifiedAt = now;
    return 'remind';
  }
  return null;
}

/**
 * Declenche des maintenant une alerte a une mesure de sa confirmation : quand
 * d'autres mineurs tombent au meme moment, celui-ci part avec eux plutot que
 * seul, vingt secondes plus tard.
 */
function promote(key: string, kind: AlertKind): boolean {
  const state = states.get(key);
  if (!state || state.active || state.streak < CONFIRM_AFTER[kind] - 1) return false;
  state.active = true;
  state.notifiedAt = Date.now();
  return true;
}

async function notify(args: {
  orgId: string;
  settings: AlertSettings;
  miner: Pick<MinerNode, 'id' | 'name'>;
  type: AlertEvent['type'];
  message: string;
  severity: MinerEventSeverity;
  push?: string;
}): Promise<void> {
  const { orgId, settings, miner, type, message, severity } = args;
  await sendAlert(message, settings);
  await appendAlertEvent({ ts: Date.now(), type, minerId: miner.id, minerName: miner.name, message }, orgId);
  await appendMinerEvent({
    ts: Date.now(),
    type: `alert-${type}`,
    category: 'alert',
    severity,
    minerId: miner.id,
    minerName: miner.name,
    message,
  }, orgId, { dedupeKey: `${miner.id}:alert-${type}`, dedupeWindowMs: 60_000 });
  if (args.push) {
    await sendPushNotificationToOrg(orgId, {
      title: args.push,
      body: message,
      url: `/miners/${miner.id}`,
      tag: `${type}-${miner.id}`,
    }).catch(warnFailure('push', `alerte ${type} de ${miner.name}`));
  }
}

/** `send: false` : journal et historique seulement, le message part ailleurs (panne groupee). */
async function notifyResolved(orgId: string, settings: AlertSettings, miner: Pick<MinerNode, 'id' | 'name'>, type: AlertKind, message: string, send = true): Promise<void> {
  if (send) await sendAlert(message, settings);
  await markAlertsResolved(orgId, miner.id, type);
  await appendMinerEvent({
    ts: Date.now(),
    type: `alert-${type}-resolved`,
    category: 'alert',
    severity: 'success',
    minerId: miner.id,
    minerName: miner.name,
    message,
  }, orgId, { dedupeKey: `${miner.id}:alert-${type}-resolved`, dedupeWindowMs: 60_000 });
}

/* ------------------------------------------------------------------ */
/*  Evaluation                                                        */
/* ------------------------------------------------------------------ */

function isCgminerFamily(protocol?: string): boolean {
  return !protocol || protocol === 'cgminer' || protocol === 'antminer' || protocol === 'whatsminer';
}

/**
 * Bascule sur le pool suivant, pour les seuls mineurs cgminer : AxeOS et
 * ThorOS gerent eux-memes leur pool de secours, et ne parlent pas cgminer.
 */
async function tryPoolFailover(orgId: string, miner: MinerNode, settings: AlertSettings): Promise<string> {
  if (!isCgminerFamily(miner.protocol) || !isMinerActionSupported(miner, 'switchpool')) return '';
  try {
    const response = await cgminerQuery(miner.ip, miner.port, 'pools', undefined, 3_000);
    const pools: Array<{ POOL?: number; URL?: string; 'Stratum Active'?: boolean }> = response?.POOLS || [];
    if (pools.length < 2) return '';
    const activeIndex = pools.findIndex((pool) => pool['Stratum Active'] === true);
    const next = pools[(Math.max(activeIndex, 0) + 1) % pools.length];
    const slot = next.POOL ?? (Math.max(activeIndex, 0) + 1) % pools.length;
    await executeMinerAction({ miner, orgId, action: 'switchpool', value: String(slot) });
    return tr(settings, ` Bascule automatique sur le pool ${slot} (${next.URL || 'secours'}).`, ` Auto-failover: switched to pool slot ${slot} (${next.URL || 'backup'}).`);
  } catch {
    return '';
  }
}

const lastMaintenanceAt = new Map<string, number>();

/* ------------------------------------------------------------------ */
/*  Pannes : mineur seul ou panne groupee                             */
/* ------------------------------------------------------------------ */

/**
 * Plusieurs mineurs qui tombent ensemble, c'est presque toujours une seule
 * cause (courant, multiprise, box, Wi-Fi). Un seul message le dit, au lieu
 * d'un par machine ; les rappels et le retour en ligne suivent le groupe.
 */
type OutageGroup = {
  since: number;
  /** Encore hors ligne : id → nom. */
  members: Map<string, string>;
  /** Revenus en ligne depuis la derniere annonce. */
  back: Map<string, string>;
  /** Premier retour en attente d'annonce (0 : aucun). */
  firstBackAt: number;
  size: number;
};

const GROUP_MIN = 2;
/** Attente des retardataires avant d'annoncer un retour partiel. */
const GROUP_SETTLE_MS = 10 * 60_000;
const outageGroups = new Map<string, OutageGroup[]>();

/**
 * Alertes en cours et pannes groupees, conservees d'un redemarrage a l'autre
 * (server/state-file). Sans cela, chaque redemarrage annoncait de nouveau les
 * pannes deja signalees, avec l'heure du redemarrage pour heure de debut.
 * Au-dela de 24 h d'arret, on repart de zero.
 */
const ALERT_STATE_MAX_AGE_MS = 24 * 3_600_000;
type SavedGroup = { since: number; members: Array<[string, string]>; back: Array<[string, string]>; firstBackAt: number; size: number };
type SavedAlerts = { states: Array<[string, AlertState]>; groups: Array<[string, SavedGroup[]]> };
{
  const saved = loadState<SavedAlerts>('alerts', ALERT_STATE_MAX_AGE_MS);
  for (const [key, state] of saved?.states ?? []) {
    if (state?.active) states.set(key, state);
  }
  for (const [orgId, groups] of saved?.groups ?? []) {
    outageGroups.set(orgId, groups.map((group) => ({ ...group, members: new Map(group.members), back: new Map(group.back) })));
  }
}

/** N'ecrit que les alertes declenchees : une serie en cours de confirmation se refait en une minute. */
function persistAlertState(): void {
  const active = [...states]
    .filter(([, state]) => state.active)
    // Le compteur de mesures change a chaque poll ; fige, le fichier ne se reecrit que si une alerte change.
    .map(([key, state]): [string, AlertState] => [key, { ...state, streak: 99 }]);
  const groups = [...outageGroups].map(([orgId, list]): [string, SavedGroup[]] => [
    orgId,
    list.map((group) => ({ ...group, members: [...group.members], back: [...group.back] })),
  ]);
  saveState('alerts', { states: active, groups } satisfies SavedAlerts);
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const clock = (ts: number) => `${pad2(new Date(ts).getHours())}:${pad2(new Date(ts).getMinutes())}`;

function duration(settings: AlertSettings, ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${pad2(minutes % 60)}`;
  const days = Math.floor(hours / 24);
  return tr(settings, `${days} j ${hours % 24} h`, `${days} d ${hours % 24} h`);
}

/** Ecart maximal entre deux pannes pour qu'elles forment une panne groupee. */
const OUTAGE_CLUSTER_MS = 10 * 60_000;

/** « 08:48 » le jour meme, « le 29/11 à 03:06 » au-dela : une panne peut dater de la veille. */
function moment(settings: AlertSettings, ts: number): string {
  const date = new Date(ts);
  if (date.toDateString() === new Date().toDateString()) return tr(settings, clock(ts), `at ${clock(ts)}`);
  const day = `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}`;
  return tr(settings, `le ${day} à ${clock(ts)}`, `on ${day} at ${clock(ts)}`);
}

/**
 * Ce qu'une panne groupee dit de sa cause. D'autres mineurs repondent encore :
 * la box et le reseau tiennent, le defaut est propre a ce groupe (multiprise,
 * switch, borne Wi-Fi). Plus aucun ne repond : coupure generale ou box.
 */
export function outageCause(settings: Pick<AlertSettings, 'language'>, down: number, stillUp: number): string {
  const fr = settings.language === 'fr';
  if (stillUp > 0) {
    return fr
      ? ` ${stillUp} autre${stillUp > 1 ? 's répondent' : ' répond'} encore : la box et le réseau tiennent. Cherche ce que ces ${down} machines ont en commun, une multiprise, un switch ou une borne Wi-Fi.`
      : ` ${stillUp} other${stillUp > 1 ? 's still answer' : ' still answers'}: the router and network are up. Look for what these ${down} machines share, a power strip, a switch or a Wi-Fi access point.`;
  }
  return fr
    ? ' Plus aucun mineur ne répond : coupure de courant générale, box ou Wi-Fi.'
    : ' No miner answers any more: general power cut, router or Wi-Fi.';
}

function nameList(settings: AlertSettings, names: string[]): string {
  const shown = names.slice(0, 8).join(', ');
  const more = names.length - 8;
  return more > 0 ? tr(settings, `${shown} et ${more} autres`, `${shown} and ${more} more`) : shown;
}

/**
 * `reachable` : la reponse du mineur au ping (server/ping). Muet au ping,
 * c'est l'alimentation ou le Wi-Fi ; un ping qui passe avec une API muette,
 * c'est le firmware qui a plante.
 */
function offlineMessage(settings: AlertSettings, name: string, reachable: boolean | null = null): string {
  if (reachable === true) {
    return tr(settings,
      `🔌 ${name} ne répond plus, mais répond encore au ping : son firmware a sans doute planté. Coupe puis rétablis son alimentation.`,
      `🔌 ${name} is not responding, yet still answers ping: its firmware has probably crashed. Power-cycle it.`);
  }
  if (reachable === false) {
    return tr(settings,
      `🔌 ${name} ne répond plus, pas même au ping : son alimentation est coupée ou il a perdu le Wi-Fi.`,
      `🔌 ${name} is not responding, not even to ping: its power is off or it lost the Wi-Fi.`);
  }
  return tr(settings,
    `🔌 ${name} ne répond plus. Vérifie son alimentation, son câble ou son Wi-Fi.`,
    `🔌 ${name} is not responding. Check its power, cable or Wi-Fi.`);
}

/** Phrase de diagnostic pour une panne groupee, d'apres le ping de chacun. */
async function groupPingHint(settings: AlertSettings, views: FleetMinerView[]): Promise<string> {
  const answers = await Promise.all(views.map((view) => pingHost(view.ip)));
  const known = answers.filter((answer): answer is boolean => answer !== null);
  if (!known.length) return '';
  const up = known.filter(Boolean).length;
  if (up === 0) return tr(settings, ' Aucun ne répond au ping : alimentation ou Wi-Fi.', ' None answers ping: power or Wi-Fi.');
  if (up === known.length) return tr(settings, ' Tous répondent au ping : ce sont leurs interfaces qui sont muettes, pas le réseau.', ' All answer ping: their interfaces are silent, not the network.');
  return tr(settings, ` ${up} sur ${known.length} répondent encore au ping.`, ` ${up} of ${known.length} still answer ping.`);
}

async function evaluateOffline(orgId: string, settings: AlertSettings, fleet: FleetMinerView[]): Promise<void> {
  const key = (id: string) => `${orgId}:${id}:offline`;
  // Hors ligne : pour un mineur deja vu en ligne et cense repondre. Un mineur
  // en veille repond toujours (puce en pause, carte coupee ou ralentie) : muet,
  // il est en panne lui aussi. Avant, le passage en veille d'un mineur deja
  // tombe l'annoncait « de nouveau en ligne » et faisait taire son alerte.
  // Seul l'arret decide par l'utilisateur (machine peut-etre debranchee) et les
  // coupures attendues (banc d'essai, mise a jour de firmware) sont exclus.
  const steps = fleet.map((view) => {
    const expected = view.powerMode !== 'stopped' && !isAutotuneTesting(orgId, view.id) && !isFirmwareSettling(orgId, view.id);
    const offline = !view.online && expected && Boolean(view.latest);
    // Debut de la panne : la derniere mesure du mineur, pas l'heure du constat.
    return { view, step: track(key(view.id), 'offline', offline, view.latest?.ts) };
  });
  const present = new Set(fleet.map((view) => view.id));
  const groups = (outageGroups.get(orgId) ?? []).filter((group) => {
    // Un mineur retire de la flotte ne reviendra jamais : il sort du groupe.
    for (const id of group.members.keys()) if (!present.has(id)) group.members.delete(id);
    return group.members.size + group.back.size > 0;
  });
  outageGroups.set(orgId, groups);
  const groupOf = (id: string) => groups.find((group) => group.members.has(id));

  // 1. Nouvelles pannes.
  const raised = steps.filter((s) => s.step === 'raise').map((s) => s.view);
  if (raised.length) {
    for (const { view, step } of steps) {
      if (step === null && promote(key(view.id), 'offline')) raised.push(view);
    }
  }
  // Tombes ensemble (a moins de dix minutes d'ecart) : une seule cause, un seul
  // message. Deux pannes constatees au meme poll mais nees a des heures
  // d'ecart (apres un redemarrage de l'application) restent deux pannes.
  const sinceOf = (view: FleetMinerView) => states.get(key(view.id))?.since ?? Date.now();
  const clusters: FleetMinerView[][] = [];
  for (const view of [...raised].sort((a, b) => sinceOf(a) - sinceOf(b))) {
    const last = clusters[clusters.length - 1];
    if (last && sinceOf(view) - sinceOf(last[last.length - 1]) <= OUTAGE_CLUSTER_MS) last.push(view);
    else clusters.push([view]);
  }
  const stillUp = fleet.filter((view) => view.online).length;
  for (const cluster of clusters) {
    if (cluster.length < GROUP_MIN) {
      const view = cluster[0];
      const reachable = await pingHost(view.ip).catch(() => null);
      await notify({
        orgId, settings, miner: view, type: 'offline', severity: 'critical',
        message: offlineMessage(settings, view.name, reachable),
        push: tr(settings, `${view.name} hors ligne`, `${view.name} offline`),
      });
      continue;
    }
    const since = sinceOf(cluster[0]);
    groups.push({ since, members: new Map(cluster.map((view) => [view.id, view.name])), back: new Map(), firstBackAt: 0, size: cluster.length });
    const names = nameList(settings, cluster.map((view) => view.name));
    const pingHint = await groupPingHint(settings, cluster).catch(() => '');
    const at = moment(settings, since);
    await notifyMany({
      orgId, settings, miners: cluster, type: 'offline', severity: 'critical',
      message: tr(settings,
        `⚡ ${cluster.length} mineurs ne répondent plus depuis ${at} : ${names}.`,
        `⚡ ${cluster.length} miners stopped responding ${at}: ${names}.`) + outageCause(settings, cluster.length, stillUp) + pingHint,
      perMiner: (name) => tr(settings,
        `🔌 ${name} ne répond plus (panne groupée de ${cluster.length} mineurs depuis ${at}).`,
        `🔌 ${name} is not responding (group outage of ${cluster.length} miners since ${at}).`),
      push: tr(settings, `${cluster.length} mineurs hors ligne`, `${cluster.length} miners offline`),
    });
  }

  // 2. Retours en ligne, avant les rappels : un mineur qui revient ne doit
  // pas figurer dans « toujours hors ligne ». Ceux d'un groupe sont annonces
  // ensemble (etape 4).
  for (const { view, step } of steps) {
    if (step !== 'resolve') continue;
    const group = groupOf(view.id);
    // L'alerte cesse sans que le mineur reponde (arrete par l'utilisateur,
    // mise a jour de firmware) : elle se ferme sans annoncer un retour.
    if (!view.online) {
      group?.members.delete(view.id);
      await markAlertsResolved(orgId, view.id, 'offline');
      continue;
    }
    const message = tr(settings, `✅ ${view.name} est de nouveau en ligne.`, `✅ ${view.name} is back online.`);
    if (!group) {
      await notifyResolved(orgId, settings, view, 'offline', message);
      continue;
    }
    group.members.delete(view.id);
    group.back.set(view.id, view.name);
    if (!group.firstBackAt) group.firstBackAt = Date.now();
    await notifyResolved(orgId, settings, view, 'offline', message, false);
  }

  // 3. Rappels : un message par groupe, avec ceux qui manquent encore.
  const reminded = new Set<string>();
  const reminds = steps.filter((s) => s.step === 'remind').map((s) => s.view);
  for (const group of groups) {
    if (!reminds.some((view) => group.members.has(view.id))) continue;
    const missing = [...group.members.entries()];
    missing.forEach(([id]) => reminded.add(id));
    const names = nameList(settings, missing.map(([, name]) => name));
    await notifyMany({
      orgId, settings,
      miners: missing.map(([id, name]) => ({ id, name })),
      type: 'offline', severity: 'critical',
      message: tr(settings,
        `🔌 Toujours hors ligne depuis ${moment(settings, group.since)} (${duration(settings, Date.now() - group.since)}) : ${names}.`,
        `🔌 Still offline since ${moment(settings, group.since)} (${duration(settings, Date.now() - group.since)}): ${names}.`),
      perMiner: (name) => tr(settings,
        `🔌 ${name} est toujours hors ligne (panne groupée depuis ${moment(settings, group.since)}).`,
        `🔌 ${name} is still offline (group outage since ${moment(settings, group.since)}).`),
    });
  }
  for (const view of reminds) {
    if (reminded.has(view.id)) continue;
    await notify({
      orgId, settings, miner: view, type: 'offline', severity: 'critical',
      message: offlineMessage(settings, view.name),
      push: tr(settings, `${view.name} hors ligne`, `${view.name} offline`),
    });
  }

  // 4. Tout le groupe est revenu, ou les retardataires tardent : on l'annonce.
  for (const group of [...groups]) {
    if (!group.back.size) continue;
    const allBack = group.members.size === 0;
    if (!allBack && Date.now() - group.firstBackAt < GROUP_SETTLE_MS) continue;
    const backNames = nameList(settings, [...group.back.values()]);
    const lasted = duration(settings, Date.now() - group.since);
    const message = allBack
      ? (group.back.size === group.size
        ? tr(settings,
          `✅ Les ${group.size} mineurs sont de nouveau en ligne : ${backNames}. Coupure de ${lasted}.`,
          `✅ All ${group.size} miners are back online: ${backNames}. The outage lasted ${lasted}.`)
        : tr(settings,
          `✅ Derniers retours en ligne : ${backNames}. Toute la panne de ${clock(group.since)} est résolue (${lasted}).`,
          `✅ Last ones back online: ${backNames}. The whole outage from ${clock(group.since)} is over (${lasted}).`))
      : tr(settings,
        `✅ ${group.back.size} sur ${group.size} de nouveau en ligne : ${backNames}. Toujours hors ligne : ${nameList(settings, [...group.members.values()])}.`,
        `✅ ${group.back.size} of ${group.size} back online: ${backNames}. Still offline: ${nameList(settings, [...group.members.values()])}.`);
    await sendAlert(message, settings);
    group.back.clear();
    group.firstBackAt = 0;
    // Tout le monde est la : le groupe est clos.
    if (allBack) groups.splice(groups.indexOf(group), 1);
  }
}

/** Une alerte pour plusieurs mineurs : un message, une notification, mais l'historique de chacun. */
async function notifyMany(args: {
  orgId: string;
  settings: AlertSettings;
  miners: Array<Pick<MinerNode, 'id' | 'name'>>;
  type: AlertEvent['type'];
  message: string;
  perMiner: (name: string) => string;
  severity: MinerEventSeverity;
  push?: string;
}): Promise<void> {
  const { orgId, settings, miners, type, severity } = args;
  await sendAlert(args.message, settings);
  for (const miner of miners) {
    const message = args.perMiner(miner.name);
    await appendAlertEvent({ ts: Date.now(), type, minerId: miner.id, minerName: miner.name, message }, orgId);
    await appendMinerEvent({
      ts: Date.now(),
      type: `alert-${type}`,
      category: 'alert',
      severity,
      minerId: miner.id,
      minerName: miner.name,
      message,
    }, orgId, { dedupeKey: `${miner.id}:alert-${type}`, dedupeWindowMs: 60_000 });
  }
  if (args.push) {
    await sendPushNotificationToOrg(orgId, {
      title: args.push,
      body: args.message,
      url: '/dashboard',
      tag: `${type}-group`,
    }).catch(warnFailure('push', `alerte ${type} groupée`));
  }
}

async function evaluateMiner(orgId: string, settings: AlertSettings, node: MinerNode, view: FleetMinerView): Promise<void> {
  const key = (kind: AlertKind) => `${orgId}:${view.id}:${kind}`;
  // En plein banc d'essai ou juste apres une mise a jour de firmware, hashrate,
  // pool et puces varient par construction ; une puce en pause ne produit rien
  // par choix. La surchauffe, elle, reste surveillee.
  const mining = (view.powerMode ?? 'mining') === 'mining' && !view.miningPaused && !isAutotuneTesting(orgId, view.id) && !isFirmwareSettling(orgId, view.id);
  const name = view.name;

  if (!view.online || !view.latest) return;
  const s = view.latest;

  // Surchauffe.
  const thermal = s.tempAvg >= settings.thermalThresholdC || s.tempMax >= settings.thermalThresholdC + 5;
  const thermalStep = track(key('thermal'), 'thermal', thermal);
  if (thermalStep === 'raise' || thermalStep === 'remind') {
    const advice = s.tempMax >= 96
      ? tr(settings, 'Baisse sa puissance tout de suite et vérifie la ventilation.', 'Reduce its power now and check the airflow.')
      : tr(settings, 'Vérifie la ventilation, la poussière et la température de la pièce.', 'Check the fan, dust and room temperature.');
    await notify({
      orgId, settings, miner: view, type: 'thermal', severity: 'critical',
      message: tr(settings,
        `🌡️ ${name} chauffe : ${s.tempAvg.toFixed(1)} °C (max ${s.tempMax.toFixed(1)} °C). ${advice}`,
        `🌡️ ${name} is overheating: ${s.tempAvg.toFixed(1)} °C (max ${s.tempMax.toFixed(1)} °C). ${advice}`),
      push: tr(settings, `${name} surchauffe`, `${name} overheating`),
    });
  } else if (thermalStep === 'resolve') {
    await notifyResolved(orgId, settings, view, 'thermal', tr(settings, `✅ ${name} : température revenue à ${s.tempAvg.toFixed(1)} °C.`, `✅ ${name}: temperature back to ${s.tempAvg.toFixed(1)} °C.`));
  }

  // Pool perdu. AxeOS deduit l'etat du pool du compteur de parts, qui repart
  // de zero au redemarrage : on attend 10 minutes de fonctionnement.
  const poolTrusted = view.protocol !== 'axeos' || (view.uptimeSeconds ?? 0) > 600;
  const poolDown = mining && poolTrusted && !s.poolAlive;
  const poolStep = track(key('pool-down'), 'pool-down', poolDown);
  if (poolStep === 'raise' || poolStep === 'remind') {
    const failover = poolStep === 'raise' ? await tryPoolFailover(orgId, node, settings) : '';
    await notify({
      orgId, settings, miner: view, type: 'pool-down', severity: 'critical',
      message: tr(settings,
        `⛔ ${name} : aucun pool actif. Panne du pool, DNS ou réseau local.${failover}`,
        `⛔ ${name}: no active pool. Pool outage, DNS or local network issue.${failover}`),
      push: tr(settings, `${name} : pool injoignable`, `${name}: pool down`),
    });
  } else if (poolStep === 'resolve') {
    await notifyResolved(orgId, settings, view, 'pool-down', tr(settings, `✅ ${name} : de nouveau connecté au pool.`, `✅ ${name}: connected to the pool again.`));
  }

  // Hashrate : seulement pour un mineur cense miner (une veille n'est pas une chute).
  const recent = mining ? await readRecentTelemetry(view.id, orgId, 200) : [];
  const recentAvg = average(recent.slice(-24).map((point) => point.hashrateTHs));
  const longAvg = average(recent.map((point) => point.hashrateTHs));

  const drop = mining && recentAvg > 0 && s.hashrateTHs < recentAvg * settings.hashrateDropRatio;
  const dropStep = track(key('hashrate-drop'), 'hashrate-drop', drop);
  if (dropStep === 'raise' || dropStep === 'remind') {
    await notify({
      orgId, settings, miner: view, type: 'hashrate-drop', severity: 'warning',
      message: tr(settings,
        `⚠️ ${name} : hashrate en chute, ${s.hashrateTHs.toFixed(2)} TH/s contre ${recentAvg.toFixed(2)} TH/s en moyenne récente.`,
        `⚠️ ${name}: hashrate drop, ${s.hashrateTHs.toFixed(2)} TH/s vs ${recentAvg.toFixed(2)} TH/s recent average.`),
    });
  } else if (dropStep === 'resolve') {
    await notifyResolved(orgId, settings, view, 'hashrate-drop', tr(settings, `✅ ${name} : hashrate revenu à ${s.hashrateTHs.toFixed(2)} TH/s.`, `✅ ${name}: hashrate back to ${s.hashrateTHs.toFixed(2)} TH/s.`));
  }

  const anomaly = mining && longAvg > 0 && s.hashrateTHs < longAvg * settings.anomalyDropRatio;
  const anomalyStep = track(key('anomaly'), 'anomaly', anomaly);
  if (anomalyStep === 'raise' || anomalyStep === 'remind') {
    await notify({
      orgId, settings, miner: view, type: 'anomaly', severity: 'warning',
      message: tr(settings,
        `🧠 ${name} : hashrate anormal, ${s.hashrateTHs.toFixed(2)} TH/s contre ${longAvg.toFixed(2)} TH/s d'habitude. Réglage instable, carte ou alimentation en cause.`,
        `🧠 ${name}: abnormal hashrate, ${s.hashrateTHs.toFixed(2)} TH/s vs ${longAvg.toFixed(2)} TH/s usually. Unstable tuning, board or PSU issue.`),
    });
  } else if (anomalyStep === 'resolve') {
    await markAlertsResolved(orgId, view.id, 'anomaly');
  }

  await evaluateChips(orgId, settings, view, mining);

  // Maintenance automatique (ASIC cgminer) : ventilation a fond et cible
  // a 80 °C quand le seuil de maintenance est franchi.
  const hot = s.tempAvg >= settings.maintenanceTempC || s.tempMax >= settings.maintenanceTempC + 2;
  const maintenanceKey = `${orgId}:${view.id}`;
  if (settings.autoMaintenanceEnabled && hot && isCgminerFamily(node.protocol)
    && Date.now() - (lastMaintenanceAt.get(maintenanceKey) ?? 0) > 10 * 60 * 1000) {
    lastMaintenanceAt.set(maintenanceKey, Date.now());
    const actions: Array<Promise<unknown>> = [];
    if (isMinerActionSupported(node, 'fan')) actions.push(executeMinerAction({ miner: node, orgId, action: 'fan', value: '100' }));
    if (isMinerActionSupported(node, 'target-temp')) actions.push(executeMinerAction({ miner: node, orgId, action: 'target-temp', value: '80' }));
    await Promise.allSettled(actions);
    await appendMinerEvent({
      ts: Date.now(),
      type: 'maintenance-auto',
      category: 'maintenance',
      severity: 'warning',
      minerId: view.id,
      minerName: name,
      message: tr(settings,
        'Maintenance automatique : ventilation à 100 % et cible à 80 °C après dépassement du seuil thermique.',
        'Automatic maintenance applied: fan 100% and target temp 80°C due to thermal threshold breach.'),
      metadata: { tempAvg: Number(s.tempAvg.toFixed(1)), tempMax: Number(s.tempMax.toFixed(1)) },
    }, orgId, { dedupeKey: `${view.id}:maintenance-auto`, dedupeWindowMs: 10 * 60 * 1000 });
  }
}

/**
 * Taux d'erreurs des 15 dernieres minutes, par mineur : le firmware le mesure
 * sur quelques secondes, une valeur seule ne dit rien.
 */
const errorRateSamples = new Map<string, Array<{ ts: number; pct: number }>>();
const ERROR_WINDOW_MS = 15 * 60 * 1000;
/** Au moins 7 minutes de mesures avant de conclure. */
const ERROR_MIN_SAMPLES = 20;

/**
 * Les puces, quand le firmware en publie le detail : trop d'erreurs, une puce
 * ou un domaine qui faiblit, une puce qui chauffe plus que ses voisines.
 * Seulement en minage, et pas dans les 5 minutes d'un demarrage, le temps
 * que les compteurs des puces se calent.
 */
async function evaluateChips(orgId: string, settings: AlertSettings, view: FleetMinerView, mining: boolean): Promise<void> {
  const settled = (view.uptimeSeconds ?? Infinity) > 300;
  const analysis = mining && settled ? analyseChips(view.chips, settings.thermalThresholdC) : null;
  if (!analysis) return;
  const key = (kind: AlertKind) => `${orgId}:${view.id}:${kind}`;
  const name = view.name;
  const many = analysis.chips.length > 1;
  const chipName = (index: number) => (many ? tr(settings, `la puce ${index + 1}`, `chip ${index + 1}`) : tr(settings, 'la puce', 'the chip'));

  // 1. Erreurs : moyenne glissante, declenche a 10 %, se resout sous 7 %.
  const sampleKey = `${orgId}:${view.id}`;
  const samples = (errorRateSamples.get(sampleKey) ?? []).filter((sample) => Date.now() - sample.ts <= ERROR_WINDOW_MS);
  if (analysis.errorRatePct !== undefined) samples.push({ ts: Date.now(), pct: analysis.errorRatePct });
  errorRateSamples.set(sampleKey, samples);
  if (samples.length >= ERROR_MIN_SAMPLES) {
    const meanPct = average(samples.map((sample) => sample.pct));
    const active = states.get(key('chip-errors'))?.active ?? false;
    const errorStep = track(key('chip-errors'), 'chip-errors', meanPct >= (active ? ERROR_RATE_ALERT_PCT * 0.7 : ERROR_RATE_ALERT_PCT));
    if (errorStep === 'raise' || errorStep === 'remind') {
      const worst = analysis.worstErrorChip;
      const culprit = worst !== undefined
        ? tr(settings,
          ` La puce ${worst + 1} en fait ${Math.round((analysis.chips[worst].errorShare ?? 0) * 100)} %.`,
          ` Chip ${worst + 1} makes ${Math.round((analysis.chips[worst].errorShare ?? 0) * 100)}% of them.`)
        : '';
      await notify({
        orgId, settings, miner: view, type: 'chip-errors', severity: 'warning',
        message: tr(settings,
          `🔧 ${name} : ${meanPct.toFixed(1)} % d'erreurs sur ses puces en moyenne depuis 15 min.${culprit} Fréquence poussée, tension trop basse, alimentation faible ou chauffe : baisse le réglage d'un cran et vérifie l'alimentation.`,
          `🔧 ${name}: ${meanPct.toFixed(1)}% chip errors on average over 15 min.${culprit} Aggressive frequency, low voltage, weak power supply or heat: step the tuning down and check the power supply.`),
      });
    } else if (errorStep === 'resolve') {
      await notifyResolved(orgId, settings, view, 'chip-errors', tr(settings,
        `✅ ${name} : erreurs des puces revenues à ${meanPct.toFixed(1)} %.`,
        `✅ ${name}: chip errors back to ${meanPct.toFixed(1)}%.`));
    }
  }

  // 2. Puce ou domaine qui faiblit : une partie de la puce ne travaille plus.
  if (analysis.chips.some((chip) => chip.ratio !== undefined || chip.domains.length)) {
    const weak = [
      ...analysis.chips.filter((chip) => chip.weak).map((chip) => tr(settings,
        `${chipName(chip.index)} ne produit que ${Math.round((chip.ratio ?? 0) * 100)} % de ce qu'elle devrait`,
        `${chipName(chip.index)} delivers only ${Math.round((chip.ratio ?? 0) * 100)}% of what it should`)),
      ...analysis.chips.flatMap((chip) => chip.weakDomains.map((domain) => tr(settings,
        `le domaine ${domain + 1}${many ? ` de la puce ${chip.index + 1}` : ''} tourne à ${Math.round(chip.domains[domain].ratio * 100)} % de ses voisins`,
        `domain ${domain + 1}${many ? ` of chip ${chip.index + 1}` : ''} runs at ${Math.round(chip.domains[domain].ratio * 100)}% of its neighbours`))),
    ];
    const weakStep = track(key('chip-weak'), 'chip-weak', weak.length > 0);
    if (weakStep === 'raise' || weakStep === 'remind') {
      await notify({
        orgId, settings, miner: view, type: 'chip-weak', severity: 'warning',
        message: tr(settings,
          `🧩 ${name} : ${weak.join(' ; ')}. Réglage instable, soudure ou refroidissement : un redémarrage suffit parfois.`,
          `🧩 ${name}: ${weak.join('; ')}. Unstable tuning, solder joint or cooling: a reboot sometimes fixes it.`),
      });
    } else if (weakStep === 'resolve') {
      await notifyResolved(orgId, settings, view, 'chip-weak', tr(settings,
        `✅ ${name} : toutes ses puces produisent de nouveau normalement.`,
        `✅ ${name}: all its chips are producing normally again.`));
    }
  }

  // 3. Puce chaude : au-dessus du seuil, ou nettement plus chaude que ses voisines.
  const temps = analysis.chips.filter((chip) => chip.tempC !== undefined);
  if (temps.length) {
    const hot = analysis.chips.filter((chip) => chip.hot);
    const hotStep = track(key('chip-hot'), 'chip-hot', hot.length > 0);
    if (hotStep === 'raise' || hotStep === 'remind') {
      const others = temps.filter((chip) => !chip.hot).map((chip) => chip.tempC as number);
      const neighbours = others.length ? tr(settings, `, ses voisines à ${Math.round(average(others))} °C`, `, its neighbours at ${Math.round(average(others))} °C`) : '';
      const list = hot.map((chip) => `${chipName(chip.index)} ${tr(settings, 'à', 'at')} ${(chip.tempC as number).toFixed(1)} °C`).join(', ');
      const critical = hot.some((chip) => (chip.tempC as number) >= settings.thermalThresholdC);
      await notify({
        orgId, settings, miner: view, type: 'chip-hot', severity: critical ? 'critical' : 'warning',
        message: tr(settings,
          `🌡️ ${name} : ${list}${neighbours}. Vérifie son radiateur, la pâte thermique et la ventilation.`,
          `🌡️ ${name}: ${list}${neighbours}. Check its heatsink, thermal paste and airflow.`),
        push: critical ? tr(settings, `${name} : puce trop chaude`, `${name}: chip too hot`) : undefined,
      });
    } else if (hotStep === 'resolve') {
      await notifyResolved(orgId, settings, view, 'chip-hot', tr(settings,
        `✅ ${name} : températures des puces revenues à la normale.`,
        `✅ ${name}: chip temperatures back to normal.`));
    }
  }
}

/** Jour (AAAA-M-J local) du dernier rapport envoye, par organisation. */
const dailyReportSentOn = new Map<string, string>();

/** Un seul rapport quotidien pour toute la flotte, a l'heure choisie. */
async function maybeSendFleetDailyReport(orgId: string, settings: AlertSettings, fleet: FleetMinerView[]): Promise<void> {
  const now = new Date();
  // A l'heure du rapport, ou plus tard le meme jour si le serveur ne tournait
  // pas a ce moment-la : un PC eteint a 9 h ne faisait sauter le rapport.
  if (now.getHours() < settings.reportHourLocal || !fleet.length) return;
  const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  if (dailyReportSentOn.get(orgId) === today) return;
  dailyReportSentOn.set(orgId, today);
  // Le drapeau vit en memoire : apres un redemarrage dans l'heure du rapport,
  // l'historique dit s'il est deja parti aujourd'hui (il partait deux fois).
  const last = await lastAlertAt(orgId, 'daily-report').catch(() => null);
  if (last != null && new Date(last).toDateString() === now.toDateString()) return;

  const online = fleet.filter((miner) => miner.online).length;
  const totalTHs = fleet.reduce((sum, miner) => sum + (miner.stats?.avgHashrate24h || 0), 0);
  const lines = fleet.map((miner) => {
    const hashrate = (miner.stats?.avgHashrate24h || 0).toFixed(2);
    const temp = (miner.stats?.avgTemp24h || 0).toFixed(0);
    const uptime = ((miner.stats?.uptimeRatio || 0) * 100).toFixed(0);
    const state = miner.online ? '' : tr(settings, ' · hors ligne', ' · offline');
    return `• ${miner.name} : ${hashrate} TH/s · ${temp} °C · ${uptime} %${state}`;
  });
  const message = [
    tr(settings, `📊 Rapport du jour : ${online}/${fleet.length} mineurs en ligne, ${totalTHs.toFixed(2)} TH/s en moyenne sur 24 h.`,
      `📊 Daily report: ${online}/${fleet.length} miners online, ${totalTHs.toFixed(2)} TH/s average over 24 h.`),
    ...lines,
  ].join('\n');

  await sendAlert(message, settings);
  await appendAlertEvent({ ts: Date.now(), type: 'daily-report', minerId: 'fleet', minerName: tr(settings, 'Flotte', 'Fleet'), message }, orgId);
}

/** Mois (AAAA-M local) du dernier bilan mensuel envoye, par organisation. */
const monthlyReportSentOn = new Map<string, string>();

/**
 * Bilan du mois ecoule, le 1er a l'heure du rapport quotidien. Comme pour
 * celui-ci, l'historique dit s'il est deja parti (redemarrage dans l'heure).
 */
async function maybeSendFleetMonthlyReport(orgId: string, settings: AlertSettings, fleet: FleetMinerView[]): Promise<void> {
  const now = new Date();
  if (now.getDate() !== 1 || now.getHours() !== settings.reportHourLocal || !fleet.length) return;
  const month = `${now.getFullYear()}-${now.getMonth() + 1}`;
  if (monthlyReportSentOn.get(orgId) === month) return;
  monthlyReportSentOn.set(orgId, month);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const last = await lastAlertAt(orgId, 'monthly-report').catch(() => null);
  if (last != null && last >= monthStart) return;

  const message = await buildMonthlyReport({
    orgId,
    t: (fr, en) => tr(settings, fr, en),
    lang: settings.language === 'fr' ? 'fr' : 'en',
    from: new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(),
    to: monthStart,
    poolByMiner: Object.fromEntries(fleet.map((miner) => [miner.id, miner.poolUrl])),
  });
  await sendAlert(message, settings);
  await appendAlertEvent({ ts: Date.now(), type: 'monthly-report', minerId: 'fleet', minerName: tr(settings, 'Flotte', 'Fleet'), message }, orgId);
}

/** Semaine (date du lundi) du dernier bilan hebdomadaire envoye, par organisation. */
const weeklyReportSentOn = new Map<string, string>();

/**
 * Bilan des sept jours ecoules, le lundi a l'heure du rapport quotidien (ou
 * plus tard ce jour-la si le serveur ne tournait pas). Meme contenu que le
 * bilan mensuel : hashrate moyen, energie et cout, record, chance de bloc.
 */
async function maybeSendFleetWeeklyReport(orgId: string, settings: AlertSettings, fleet: FleetMinerView[]): Promise<void> {
  const now = new Date();
  if (now.getDay() !== 1 || now.getHours() < settings.reportHourLocal || !fleet.length) return;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const week = String(todayStart);
  if (weeklyReportSentOn.get(orgId) === week) return;
  weeklyReportSentOn.set(orgId, week);
  const last = await lastAlertAt(orgId, 'weekly-report').catch(() => null);
  if (last != null && last >= todayStart) return;

  const message = await buildMonthlyReport({
    orgId,
    t: (fr, en) => tr(settings, fr, en),
    lang: settings.language === 'fr' ? 'fr' : 'en',
    from: todayStart - 7 * 24 * 3_600_000,
    to: todayStart,
    poolByMiner: Object.fromEntries(fleet.map((miner) => [miner.id, miner.poolUrl])),
    period: 'week',
    names: new Map(fleet.map((miner) => [miner.id, miner.name])),
  });
  await sendAlert(message, settings);
  await appendAlertEvent({ ts: Date.now(), type: 'weekly-report', minerId: 'fleet', minerName: tr(settings, 'Flotte', 'Fleet'), message }, orgId);
}

/** Meilleure part connue de chaque mineur, pour reperer une part qui vaut un bloc. */
const bestShareSeen = new Map<string, number>();

/**
 * Bloc trouve : la meilleure part d'un mineur vient de monter, et elle atteint
 * la difficulte du reseau de la monnaie qu'il mine. On ne juge qu'une hausse
 * vue pendant que le serveur tourne : au demarrage, la meilleure part de
 * toujours ne dit pas quand elle a ete trouvee.
 */
async function maybeAnnounceBlocks(orgId: string, settings: AlertSettings, fleet: FleetMinerView[]): Promise<void> {
  const risen: FleetMinerView[] = [];
  for (const view of fleet) {
    const best = view.online ? view.latest?.bestShare : undefined;
    if (!best || !(best > 0)) continue;
    const k = `${orgId}:${view.id}`;
    const before = bestShareSeen.get(k);
    bestShareSeen.set(k, Math.max(best, before ?? 0));
    if (before !== undefined && best > before) risen.push(view);
  }
  if (!risen.length) return;
  const [btc, bch] = await Promise.all([
    getCryptoData().then((c) => c.difficulty).catch(() => 0),
    getBchDifficulty().catch(() => null),
  ]);
  for (const view of risen) {
    const coin = view.coin ?? coinOfPool(view.poolUrl);
    const difficulty = coin === 'BCH' ? bch ?? 0 : coin === 'BTC' ? btc : 0;
    const best = view.latest?.bestShare ?? 0;
    if (!(difficulty > 0) || best < difficulty) continue;
    await notify({
      orgId, settings, miner: view, type: 'maintenance', severity: 'success',
      message: tr(settings,
        `🎉 BLOC ${coin} ! ${view.name} vient de trouver une part de ${(best / 1e12).toFixed(2)} T, au-dessus de la difficulté du réseau (${(difficulty / 1e12).toFixed(2)} T). Vérifie ton pool et ton adresse.`,
        `🎉 ${coin} BLOCK! ${view.name} just found a ${(best / 1e12).toFixed(2)} T share, above the network difficulty (${(difficulty / 1e12).toFixed(2)} T). Check your pool and your address.`),
      push: tr(settings, `Bloc ${coin} trouvé par ${view.name}`, `${coin} block found by ${view.name}`),
    });
  }
}

/**
 * Evalue les alertes de toute la flotte a partir d'un poll. Appele par la
 * boucle serveur ; un mineur en erreur n'empeche pas les autres.
 */
export async function evaluateFleetAlerts(orgId: string, config: DashboardConfig, fleet: FleetMinerView[]): Promise<void> {
  const settings = config.alerts;
  // Noms distincts (« Bitaxe .71 ») dans tous les messages : « Bitaxe : 10 %
  // d'erreurs » ne disait pas lequel des quatre. L'adresse suit, pour le ping.
  const unique = distinctNames(config.miners);
  const ips = new Map(config.miners.map((miner) => [miner.id, miner.ip]));
  fleet = fleet.map((view) => ({ ...view, name: unique.get(view.id) ?? view.name, ip: ips.get(view.id) }));
  const nodes = new Map(config.miners.map((miner) => [miner.id, { ...miner, name: unique.get(miner.id) ?? miner.name }]));
  // Les pannes d'abord, pour toute la flotte a la fois : c'est ce qui permet
  // de reconnaitre une coupure qui touche plusieurs machines.
  try {
    await evaluateOffline(orgId, settings, fleet.filter((view) => nodes.has(view.id)));
  } catch (error) {
    console.warn(`[alertes] pannes : ${(error as Error).message}`);
  }
  for (const view of fleet) {
    const node = nodes.get(view.id);
    if (!node) continue;
    try {
      await evaluateMiner(orgId, settings, node, view);
    } catch (error) {
      console.warn(`[alertes] ${view.name} : ${(error as Error).message}`);
    }
  }
  await maybeSendFleetDailyReport(orgId, settings, fleet).catch(warnFailure('alertes', 'rapport du jour'));
  await maybeSendFleetWeeklyReport(orgId, settings, fleet).catch(warnFailure('alertes', 'bilan de la semaine'));
  await maybeSendFleetMonthlyReport(orgId, settings, fleet).catch(warnFailure('alertes', 'bilan du mois'));
  await maybeAnnounceBlocks(orgId, settings, fleet).catch(warnFailure('alertes', 'bloc trouvé'));
  persistAlertState();
}
