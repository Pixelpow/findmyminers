/**
 * Accès à distance, côté appli de la maison.
 *
 * Reliée à un compte du serveur central, l'appli lui envoie l'état de la
 * flotte après chaque cycle de la boucle serveur (toutes les 20 s). En
 * réponse, le serveur peut lui transmettre des ordres ; ils ne sont exécutés
 * que si le pilotage à distance a été autorisé ICI, pour une liste fermée
 * d'actions, et en repassant par `executeMinerAction` : mêmes bornes
 * matérielles et mêmes refus que pour un clic dans l'interface locale.
 *
 * Jamais transmis ni accepté à distance : changement de pool (il redirigerait
 * le hashrate), mise à jour de firmware, arrêt de la carte, suppression d'un
 * mineur. Ce sont des gestes à faire sur place.
 *
 * Données : data/cloud-link.json
 *   { url, agentId, token, orgName, remoteControl, linkedAt }
 * Le jeton vaut un accès à la flotte : le fichier reste dans data/, hors du
 * dépôt Git et des sauvegardes exportées.
 */
import fs from 'fs';
import path from 'path';
import type { DashboardConfig } from '@/server/miner-config';
import { executeMinerAction, type MinerActionName } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';

const DATA_DIR = path.join(process.cwd(), 'data');
const LINK_FILE = path.join(DATA_DIR, 'cloud-link.json');
const REQUEST_TIMEOUT_MS = 15_000;
/** Un ordre plus vieux que cela n'est plus exécuté : il ne reflète plus l'intention. */
const COMMAND_MAX_AGE_MS = 2 * 60_000;

/** Les seules actions qu'un ordre venu d'Internet peut déclencher. */
const REMOTE_ACTIONS = new Set<string>(['reboot', 'pause', 'resume', 'fan', 'smart-speed', 'frequency', 'voltage', 'mode']);

export type CloudLink = {
  url: string;
  agentId: string;
  token: string;
  orgName: string;
  remoteControl: boolean;
  linkedAt: number;
};

type LinkStatus = { lastPushAt: number; lastError: string | null };
const status: LinkStatus = { lastPushAt: 0, lastError: null };
/** Résultats d'ordres à rapporter au prochain envoi. */
let pendingAcks: Array<{ id: string; ok: boolean; error?: string }> = [];

export function readCloudLink(): CloudLink | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(LINK_FILE, 'utf8')) as CloudLink;
    return parsed?.url && parsed.token ? parsed : null;
  } catch {
    return null;
  }
}

function writeCloudLink(link: CloudLink | null): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!link) {
    fs.rmSync(LINK_FILE, { force: true });
    return;
  }
  const tmp = `${LINK_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(link, null, 2));
  fs.renameSync(tmp, LINK_FILE);
}

/** Ce que l'interface peut afficher : jamais le jeton. */
export function cloudLinkStatus() {
  const link = readCloudLink();
  if (!link) return { linked: false as const };
  return {
    linked: true as const,
    url: link.url,
    orgName: link.orgName,
    remoteControl: link.remoteControl,
    linkedAt: link.linkedAt,
    lastPushAt: status.lastPushAt,
    lastError: status.lastError,
  };
}

/** HTTPS obligatoire, sauf vers cette machine (essais). */
export function normaliseServerUrl(raw: string): string {
  const url = new URL(raw.trim().replace(/\/+$/, ''));
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('L’adresse du serveur doit commencer par https://');
  }
  return url.origin;
}

async function post(url: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const json = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) throw new Error(typeof json.error === 'string' ? json.error : `Réponse ${response.status} du serveur`);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/** Relie cette appli à un compte, avec le code affiché sur le serveur central. */
export async function linkToCloud(rawUrl: string, code: string, name: string): Promise<ReturnType<typeof cloudLinkStatus>> {
  const url = normaliseServerUrl(rawUrl);
  const answer = await post(`${url}/api/agent/pair`, { code, name });
  if (typeof answer.token !== 'string' || typeof answer.agentId !== 'string') throw new Error('Réponse inattendue du serveur.');
  // Le pilotage à distance est toujours coupé au départ : il se décide ensuite, ici.
  writeCloudLink({ url, agentId: answer.agentId, token: answer.token, orgName: String(answer.orgName ?? ''), remoteControl: false, linkedAt: Date.now() });
  status.lastError = null;
  return cloudLinkStatus();
}

export function unlinkFromCloud(): void {
  writeCloudLink(null);
  pendingAcks = [];
  status.lastPushAt = 0;
  status.lastError = null;
}

export function setRemoteControl(allowed: boolean): ReturnType<typeof cloudLinkStatus> {
  const link = readCloudLink();
  if (!link) throw new Error('Cette appli n’est reliée à aucun compte.');
  writeCloudLink({ ...link, remoteControl: allowed });
  return cloudLinkStatus();
}

type RemoteCommand = { id: string; minerId: string; action: string; value?: string; createdAt?: number };

/** Exécute un ordre reçu, avec toutes les vérifications locales. */
async function runCommand(orgId: string, config: DashboardConfig, link: CloudLink, command: RemoteCommand): Promise<{ id: string; ok: boolean; error?: string }> {
  const refuse = (error: string) => ({ id: command.id, ok: false, error });
  if (!link.remoteControl) return refuse('Pilotage à distance non autorisé sur l’appli de la maison.');
  if (!REMOTE_ACTIONS.has(command.action)) return refuse(`Action « ${command.action} » non autorisée à distance.`);
  if (command.createdAt && Date.now() - command.createdAt > COMMAND_MAX_AGE_MS) return refuse('Ordre trop ancien : il n’a pas été exécuté.');
  const miner = config.miners.find((candidate) => candidate.id === command.minerId && candidate.enabled);
  if (!miner) return refuse('Mineur inconnu de l’appli de la maison.');
  try {
    // Mêmes bornes matérielles et mêmes refus que pour un clic local.
    await executeMinerAction({ miner: { ...miner, managedBy: 'direct' }, orgId, action: command.action as MinerActionName, value: command.value });
    await appendMinerEvent({
      ts: Date.now(),
      type: 'remote-command',
      category: 'action',
      severity: 'info',
      minerId: miner.id,
      minerName: miner.name,
      message: `Remote command executed: ${command.action}${command.value ? ` ${command.value}` : ''}`,
      metadata: { messageFr: `Ordre reçu à distance et exécuté : ${command.action}${command.value ? ` ${command.value}` : ''}` },
    }, orgId);
    return { id: command.id, ok: true };
  } catch (error) {
    return refuse(error instanceof Error ? error.message : 'Échec de l’ordre.');
  }
}

/**
 * Envoie l'état de la flotte au serveur central et exécute les ordres qu'il
 * rend. Appelée par la boucle serveur ; ne lève jamais.
 */
export async function pushToCloud(orgId: string, config: DashboardConfig, payload: unknown, appVersion?: string): Promise<void> {
  const link = readCloudLink();
  if (!link) return;
  try {
    const acks = pendingAcks;
    pendingAcks = [];
    const answer = await post(`${link.url}/api/agent/push`, {
      payload,
      // Ce dont le serveur a besoin pour adresser un ordre : rien de secret.
      miners: config.miners.filter((miner) => miner.enabled).map((miner) => ({ id: miner.id, name: miner.name, ip: miner.ip, port: miner.port, model: miner.model, protocol: miner.protocol, group: miner.group })),
      remoteControl: link.remoteControl,
      appVersion,
      acks,
    }, link.token);
    status.lastPushAt = Date.now();
    status.lastError = null;
    const commands = Array.isArray(answer.commands) ? answer.commands as RemoteCommand[] : [];
    for (const command of commands.slice(0, 25)) {
      pendingAcks.push(await runCommand(orgId, config, link, command));
    }
  } catch (error) {
    status.lastError = error instanceof Error ? error.message : 'Envoi impossible';
  }
}
