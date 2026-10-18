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
 * Les messages suivent la langue choisie dans l'interface (alerts.language).
 */
import type { AlertSettings, DashboardConfig, MinerNode } from '@/server/miner-config';
import { average, readRecentTelemetry, type MinerSnapshot } from '@/server/telemetry-store';
import { appendAlertEvent, markAlertsResolved, type AlertEvent } from '@/server/alert-history';
import { appendMinerEvent, type MinerEventSeverity } from '@/server/event-history';
import { sendPushNotificationToOrg } from '@/server/push-notifications';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { cgminerQuery } from '@/server/drivers/transport';
import type { MinerPowerMode } from '@/server/miner-power';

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

type AlertKind = 'thermal' | 'hashrate-drop' | 'pool-down' | 'anomaly' | 'offline';

/** Mesures consecutives (une toutes les 20 s) avant de declencher. */
const CONFIRM_AFTER: Record<AlertKind, number> = {
  thermal: 2,
  'hashrate-drop': 3,
  'pool-down': 3,
  anomaly: 6,
  offline: 3,
};

/** Rappel tant que le probleme dure. */
const REMIND_EVERY_MS: Record<AlertKind, number> = {
  thermal: 30 * 60 * 1000,
  'hashrate-drop': 2 * 60 * 60 * 1000,
  'pool-down': 30 * 60 * 1000,
  anomaly: 6 * 60 * 60 * 1000,
  offline: 60 * 60 * 1000,
};

type AlertState = { streak: number; active: boolean; notifiedAt: number };
const states = new Map<string, AlertState>();

function track(key: string, kind: AlertKind, condition: boolean): 'raise' | 'remind' | 'resolve' | null {
  const now = Date.now();
  const state = states.get(key) ?? { streak: 0, active: false, notifiedAt: 0 };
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
    }).catch(() => {});
  }
}

async function notifyResolved(orgId: string, settings: AlertSettings, miner: Pick<MinerNode, 'id' | 'name'>, type: AlertKind, message: string): Promise<void> {
  await sendAlert(message, settings);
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

async function evaluateMiner(orgId: string, settings: AlertSettings, node: MinerNode, view: FleetMinerView): Promise<void> {
  const key = (kind: AlertKind) => `${orgId}:${view.id}:${kind}`;
  const mining = (view.powerMode ?? 'mining') === 'mining';
  const name = view.name;

  // Hors ligne : seulement pour un mineur deja vu en ligne et cense miner.
  const offline = !view.online && mining && Boolean(view.latest);
  const offlineStep = track(key('offline'), 'offline', offline);
  if (offlineStep === 'raise' || offlineStep === 'remind') {
    await notify({
      orgId, settings, miner: view, type: 'offline', severity: 'critical',
      message: tr(settings,
        `🔌 ${name} ne répond plus. Vérifie son alimentation, son câble ou son Wi-Fi.`,
        `🔌 ${name} is not responding. Check its power, cable or Wi-Fi.`),
      push: tr(settings, `${name} hors ligne`, `${name} offline`),
    });
  } else if (offlineStep === 'resolve') {
    await notifyResolved(orgId, settings, view, 'offline', tr(settings, `✅ ${name} est de nouveau en ligne.`, `✅ ${name} is back online.`));
  }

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

/** Jour (AAAA-M-J local) du dernier rapport envoye, par organisation. */
const dailyReportSentOn = new Map<string, string>();

/** Un seul rapport quotidien pour toute la flotte, a l'heure choisie. */
async function maybeSendFleetDailyReport(orgId: string, settings: AlertSettings, fleet: FleetMinerView[]): Promise<void> {
  const now = new Date();
  if (now.getHours() !== settings.reportHourLocal || !fleet.length) return;
  const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  if (dailyReportSentOn.get(orgId) === today) return;
  dailyReportSentOn.set(orgId, today);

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

/**
 * Evalue les alertes de toute la flotte a partir d'un poll. Appele par la
 * boucle serveur ; un mineur en erreur n'empeche pas les autres.
 */
export async function evaluateFleetAlerts(orgId: string, config: DashboardConfig, fleet: FleetMinerView[]): Promise<void> {
  const settings = config.alerts;
  const nodes = new Map(config.miners.map((miner) => [miner.id, miner]));
  for (const view of fleet) {
    const node = nodes.get(view.id);
    if (!node) continue;
    try {
      await evaluateMiner(orgId, settings, node, view);
    } catch (error) {
      console.warn(`[alertes] ${view.name} : ${(error as Error).message}`);
    }
  }
  await maybeSendFleetDailyReport(orgId, settings, fleet).catch(() => {});
}
