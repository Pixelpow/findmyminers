/**
 * POST /api/agent/push   (Authorization: Bearer <jeton d'appairage>)
 * L'appli de la maison envoie ici l'état de sa flotte, toutes les 20 s :
 *   { payload, miners, remoteControl, appVersion, acks }
 * Le serveur le garde pour l'afficher à distance, tient à jour la liste des
 * mineurs de l'organisation et leur historique, puis rend les ordres en
 * attente, seulement si l'appli a déclaré accepter le pilotage à distance.
 * → { ok, commands: [{ id, minerId, action, value, createdAt }] }
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { authenticateAgent, storeRemoteFleet } from '@/server/agent-link';
import { acknowledgeCommand, claimCommandsForAgent } from '@/server/command-queue';
import { mutateDashboardConfig, readDashboardConfig, type MinerNode } from '@/server/miner-config';
import { appendTelemetryPoint } from '@/server/app-store-db';
import type { MinerSnapshot } from '@/server/telemetry-store';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

const MAX_MINERS = 500;
/** Un ordre resté plus de deux minutes en attente n'est plus transmis. */
const COMMAND_MAX_AGE_MS = 2 * 60_000;
const PROTOCOLS = new Set(['cgminer', 'axeos', 'thoros', 'antminer', 'whatsminer']);
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, '').slice(0, max) : '');

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.LOCAL_MODE === '1') return res.status(404).json({ error: 'Ce serveur ne reçoit pas de flotte.' });
  const agent = authenticateAgent(req.headers.authorization);
  if (!agent) return res.status(401).json({ error: 'Jeton inconnu ou révoqué. Relie de nouveau l’appli.' });

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const payload = body.payload && typeof body.payload === 'object' ? body.payload as Record<string, unknown> : null;
  if (!payload || !Array.isArray(payload.fleet) || payload.fleet.length > MAX_MINERS) {
    return res.status(400).json({ error: 'Flotte illisible.' });
  }
  const orgId = agent.orgId;
  const remoteControl = body.remoteControl === true;
  storeRemoteFleet(agent, payload, remoteControl, text(body.appVersion, 20) || undefined);

  // Liste des mineurs : celle de l'appli de la maison fait foi. Tous sont
  // marqués « pilotés par un agent » : le serveur ne les contacte jamais.
  const pushed = (Array.isArray(body.miners) ? body.miners : []).slice(0, MAX_MINERS) as Array<Record<string, unknown>>;
  const miners: MinerNode[] = pushed
    .filter((miner) => typeof miner.id === 'string' && /^[\w.:-]{1,80}$/.test(miner.id))
    .map((miner) => ({
      id: miner.id as string,
      name: text(miner.name, 40) || (miner.id as string),
      ip: text(miner.ip, 60),
      port: Number.isInteger(miner.port) ? miner.port as number : 80,
      enabled: true,
      model: text(miner.model, 60) || undefined,
      protocol: PROTOCOLS.has(miner.protocol as string) ? miner.protocol as MinerNode['protocol'] : undefined,
      group: text(miner.group, 32) || undefined,
      managedBy: 'agent',
      agentId: agent.id,
    }));
  const signature = (list: MinerNode[]) => JSON.stringify(list.map((m) => [m.id, m.name, m.ip, m.port, m.model, m.protocol, m.group, m.managedBy, m.agentId]));
  const current = await readDashboardConfig(orgId);
  if (signature(current.miners) !== signature(miners)) {
    await mutateDashboardConfig(orgId, (draft) => { draft.miners = miners; });
  }

  // Historique : une mesure par mineur en ligne, pour les graphiques à distance.
  const known = new Set(miners.map((miner) => miner.id));
  for (const entry of payload.fleet as Array<Record<string, unknown>>) {
    const latest = entry.latest as MinerSnapshot | null | undefined;
    if (entry.online !== true || typeof entry.id !== 'string' || !known.has(entry.id)) continue;
    if (!latest || typeof latest.ts !== 'number' || typeof latest.hashrateTHs !== 'number') continue;
    try {
      appendTelemetryPoint(orgId, entry.id, latest);
    } catch {
      // Une mesure refusée ne doit pas bloquer la réception des autres.
    }
  }

  // Comptes rendus des ordres déjà exécutés.
  for (const ack of (Array.isArray(body.acks) ? body.acks : []).slice(0, 50) as Array<Record<string, unknown>>) {
    if (typeof ack.id === 'string') acknowledgeCommand(orgId, ack.id, ack.ok === true, text(ack.error, 300) || undefined);
  }

  // Ordres en attente : rien n'est remis si l'appli n'accepte pas le pilotage.
  let commands: Array<{ id: string; minerId: string; action: string; value?: string; createdAt: number }> = [];
  if (remoteControl) {
    const now = Date.now();
    for (const command of claimCommandsForAgent(orgId, agent.id)) {
      if (now - command.createdAt > COMMAND_MAX_AGE_MS) {
        acknowledgeCommand(orgId, command.id, false, 'Ordre trop ancien : non transmis.');
        continue;
      }
      commands.push({ id: command.id, minerId: command.minerId, action: command.action, value: command.value, createdAt: command.createdAt });
    }
  } else {
    commands = [];
  }
  return res.status(200).json({ ok: true, commands });
}
