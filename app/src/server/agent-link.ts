/**
 * Accès à distance, côté serveur central.
 *
 * Chaque utilisateur garde FindMyMiners chez lui : c'est cette appli locale
 * qui parle à ses mineurs. Reliée à un compte du serveur central, elle lui
 * envoie l'état de sa flotte toutes les 20 secondes ; le serveur le montre à
 * l'utilisateur, où qu'il soit, et lui relaie ses ordres. La connexion part
 * toujours de la maison : aucun port n'est à ouvrir sur la box.
 *
 * Ce module tient :
 *   - les appairages (un code à usage unique, valable 15 minutes, échangé
 *     contre un jeton dont seul le hachage est gardé ici) ;
 *   - la dernière flotte reçue de chaque organisation ;
 *   - ce que l'appli locale autorise : sans son accord explicite, aucun ordre
 *     ne lui est relayé.
 *
 * Données : data/agent-links.json
 *   { agents: [{ id, orgId, tokenHash, name, createdAt, lastSeenAt, remoteControl }],
 *     codes:  [{ code, orgId, expiresAt }] }
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'data');
const LINKS_FILE = path.join(DATA_DIR, 'agent-links.json');
const CODE_TTL_MS = 15 * 60_000;
/** Sans nouvelles depuis aussi longtemps, l'appli de la maison est considérée hors ligne. */
export const AGENT_STALE_MS = 2 * 60_000;
/** Lettres et chiffres sans ambiguïté à la lecture (ni 0/O, ni 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export type AgentLink = {
  id: string;
  orgId: string;
  tokenHash: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  /** L'appli locale accepte-t-elle les ordres venus d'ici ? Elle seule en décide. */
  remoteControl: boolean;
  appVersion?: string;
};
type PairingCode = { code: string; orgId: string; expiresAt: number };
type Store = { agents: AgentLink[]; codes: PairingCode[] };

function readStore(): Store {
  try {
    const parsed = JSON.parse(fs.readFileSync(LINKS_FILE, 'utf8')) as Partial<Store>;
    return { agents: parsed.agents ?? [], codes: parsed.codes ?? [] };
  } catch {
    return { agents: [], codes: [] };
  }
}

function writeStore(store: Store): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${LINKS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, LINKS_FILE);
}

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** Un code d'appairage pour cette organisation ; remplace le précédent. */
export function createPairingCode(orgId: string): { code: string; expiresAt: number } {
  const store = readStore();
  const now = Date.now();
  const bytes = crypto.randomBytes(8);
  const code = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  const expiresAt = now + CODE_TTL_MS;
  store.codes = store.codes.filter((entry) => entry.expiresAt > now && entry.orgId !== orgId);
  store.codes.push({ code, orgId, expiresAt });
  writeStore(store);
  return { code, expiresAt };
}

/** Échange un code contre un jeton. Le code est consommé ; le jeton n'est rendu qu'une fois. */
export function redeemPairingCode(rawCode: string, name: string): { agent: AgentLink; token: string } | null {
  const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const store = readStore();
  const now = Date.now();
  const entry = store.codes.find((candidate) => candidate.code === code && candidate.expiresAt > now);
  if (!entry) return null;
  const token = crypto.randomBytes(32).toString('hex');
  const agent: AgentLink = {
    id: `agt_${crypto.randomBytes(8).toString('hex')}`,
    orgId: entry.orgId,
    tokenHash: hashToken(token),
    name: name.trim().slice(0, 60) || 'FindMyMiners',
    createdAt: now,
    lastSeenAt: 0,
    remoteControl: false,
  };
  store.codes = store.codes.filter((candidate) => candidate !== entry);
  store.agents.push(agent);
  writeStore(store);
  return { agent, token };
}

/** Retrouve l'appli locale d'après son jeton (« Authorization: Bearer … »). */
export function authenticateAgent(authorization: string | undefined): AgentLink | null {
  const match = /^Bearer\s+([a-f0-9]{64})$/i.exec(authorization || '');
  if (!match) return null;
  const hash = Buffer.from(hashToken(match[1].toLowerCase()), 'hex');
  return readStore().agents.find((agent) => {
    const known = Buffer.from(agent.tokenHash, 'hex');
    return known.length === hash.length && crypto.timingSafeEqual(known, hash);
  }) ?? null;
}

export function listAgents(orgId: string): Array<Omit<AgentLink, 'tokenHash'>> {
  return readStore().agents
    .filter((agent) => agent.orgId === orgId)
    .map((agent) => ({ id: agent.id, orgId: agent.orgId, name: agent.name, createdAt: agent.createdAt, lastSeenAt: agent.lastSeenAt, remoteControl: agent.remoteControl, appVersion: agent.appVersion }));
}

/** Révoque une appli reliée : son jeton ne vaut plus rien. */
export function removeAgent(orgId: string, agentId: string): boolean {
  const store = readStore();
  const before = store.agents.length;
  store.agents = store.agents.filter((agent) => !(agent.orgId === orgId && agent.id === agentId));
  if (store.agents.length === before) return false;
  writeStore(store);
  remoteFleets.delete(orgId);
  return true;
}

/* ------------------------------------------------------------------ */
/*  Dernière flotte reçue                                              */
/* ------------------------------------------------------------------ */

type RemoteFleet = { payload: Record<string, unknown>; receivedAt: number; remoteControl: boolean };
const remoteFleets = new Map<string, RemoteFleet>();
/** Organisations reliées, relues du fichier au plus toutes les 30 s. */
let linkedOrgs: { at: number; ids: Set<string> } = { at: 0, ids: new Set() };

function linkedOrgIds(): Set<string> {
  if (Date.now() - linkedOrgs.at > 30_000) {
    linkedOrgs = { at: Date.now(), ids: new Set(readStore().agents.map((agent) => agent.orgId)) };
  }
  return linkedOrgs.ids;
}

/** Cette organisation est-elle servie par une appli locale reliée ? */
export function orgHasAgent(orgId: string): boolean {
  return linkedOrgIds().has(orgId);
}

/** Enregistre ce que l'appli locale vient d'envoyer. */
export function storeRemoteFleet(agent: AgentLink, payload: Record<string, unknown>, remoteControl: boolean, appVersion?: string): void {
  const now = Date.now();
  remoteFleets.set(agent.orgId, { payload, receivedAt: now, remoteControl });
  linkedOrgs.ids.add(agent.orgId);
  // Le fichier n'est réécrit que si quelque chose d'utile change, ou une fois par minute.
  const store = readStore();
  const entry = store.agents.find((candidate) => candidate.id === agent.id);
  if (!entry) return;
  if (entry.remoteControl !== remoteControl || entry.appVersion !== appVersion || now - entry.lastSeenAt > 60_000) {
    entry.remoteControl = remoteControl;
    entry.appVersion = appVersion;
    entry.lastSeenAt = now;
    writeStore(store);
  }
}

/**
 * La flotte à montrer pour une organisation reliée, ou null si elle ne l'est
 * pas. Quand l'appli de la maison se tait, tous ses mineurs sont montrés hors
 * ligne : leur dernière mesure n'est plus vraie.
 */
export function remoteFleetFor(orgId: string): Record<string, unknown> | null {
  if (!orgHasAgent(orgId)) return null;
  const known = remoteFleets.get(orgId);
  if (!known) {
    return { fleet: [], totals: { miners: 0, online: 0, offline: 0, hashrateTHs: 0, powerW: 0, dailyNetEur: 0, dailyBtc: 0, avgTempC: 0, totalDiffAccepted: 0, totalAccepted: 0, bestShareFleet: 0 }, agentOffline: true, nightModeActive: false, tempoIdle: false, ocScheduleEnabled: false, ocActiveTier: null, vacationMode: false, autoReboot: false };
  }
  const stale = Date.now() - known.receivedAt > AGENT_STALE_MS;
  const fleet = (Array.isArray(known.payload.fleet) ? known.payload.fleet : []) as Array<Record<string, unknown>>;
  const shown = fleet.map((miner) => ({ ...miner, managedBy: 'agent', online: stale ? false : miner.online }));
  const totals = (known.payload.totals ?? {}) as Record<string, unknown>;
  return {
    ...known.payload,
    fleet: shown,
    totals: stale ? { ...totals, online: 0, offline: shown.length, hashrateTHs: 0, powerW: 0 } : totals,
    agentOffline: stale,
    agentLastSeenAt: known.receivedAt,
    agentRemoteControl: known.remoteControl,
  };
}

/** L'appli locale est-elle joignable et accepte-t-elle les ordres ? Sinon, pourquoi. */
export function remoteControlBlocker(orgId: string): string | null {
  const known = remoteFleets.get(orgId);
  if (!known || Date.now() - known.receivedAt > AGENT_STALE_MS) {
    return 'L’appli FindMyMiners de la maison ne répond pas : impossible de lui transmettre un ordre.';
  }
  if (!known.remoteControl) {
    return 'Le pilotage à distance n’est pas autorisé. Il s’active sur l’appli de la maison, dans Paramètres › Accès à distance.';
  }
  return null;
}
