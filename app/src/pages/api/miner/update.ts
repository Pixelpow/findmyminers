/**
 * POST /api/miner/update  { minerId, name?, group?, port? }
 * Renomme un mineur, le range dans un groupe (chaine vide : le sort de son
 * groupe) ou change le port utilise pour lui parler. Rien n'est envoye a la
 * machine elle-meme.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  cleanLabel,
  MINER_GROUP_MAX,
  MINER_NAME_MAX,
  mutateDashboardConfig,
  type MinerNode,
} from '@/server/miner-config';
import { appendMinerEvent } from '@/server/event-history';
import { requireAuth } from '@/server/saas-auth';

type Patch = { name?: string; group?: string; port?: number };

/** Les champs presents dans la requete, valides ; ou le message d'erreur. */
function readPatch(body: Record<string, unknown>): Patch | string {
  const patch: Patch = {};
  if (body.name !== undefined) {
    const name = cleanLabel(body.name, Infinity);
    if (!name) return 'Le nom ne peut pas être vide.';
    if (name.length > MINER_NAME_MAX) return `Le nom ne doit pas dépasser ${MINER_NAME_MAX} caractères.`;
    patch.name = name;
  }
  if (body.group !== undefined) {
    if (body.group !== null && typeof body.group !== 'string') return 'Groupe invalide.';
    const group = cleanLabel(body.group ?? '', Infinity);
    if (group.length > MINER_GROUP_MAX) return `Le groupe ne doit pas dépasser ${MINER_GROUP_MAX} caractères.`;
    patch.group = group;
  }
  if (body.port !== undefined) {
    const port = Number(body.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return 'Port invalide (1 à 65535).';
    patch.port = port;
  }
  if (!Object.keys(patch).length) return 'Rien à modifier.';
  return patch;
}

function applyPatch<T extends Pick<MinerNode, 'name' | 'port' | 'group'>>(miner: T, patch: Patch): T {
  const next: T = { ...miner };
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.port !== undefined) next.port = patch.port;
  if (patch.group !== undefined) {
    if (patch.group) next.group = patch.group;
    else delete next.group;
  }
  return next;
}

/** Ce qui a change, en une phrase, pour l'historique du mineur. */
function describeChange(before: MinerNode, after: MinerNode): string | null {
  const parts: string[] = [];
  if (before.name !== after.name) parts.push(`Renamed "${before.name}" → "${after.name}"`);
  if ((before.group || '') !== (after.group || '')) {
    parts.push(after.group ? `Moved to group "${after.group}"` : `Removed from group "${before.group}"`);
  }
  if (before.port !== after.port) parts.push(`Port ${before.port} → ${after.port}`);
  return parts.length ? parts.join(' · ') : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const minerId = typeof body.minerId === 'string' ? body.minerId : '';
  if (!minerId) return res.status(400).json({ error: 'minerId requis' });

  const patch = readPatch(body);
  if (typeof patch === 'string') return res.status(400).json({ error: patch });

  // Mode demo : la flotte fictive change en memoire, jamais la configuration.
  if (process.env.DEMO_MODE === '1') {
    const { DEMO_FLEET } = await import('@/server/demo-data');
    const entry = DEMO_FLEET.fleet.find((m) => m.id === minerId) as Pick<MinerNode, 'id' | 'name' | 'port' | 'group'> | undefined;
    if (!entry) return res.status(404).json({ error: 'Mineur introuvable dans la flotte.' });
    const next = applyPatch(entry, patch);
    entry.name = next.name;
    entry.port = next.port;
    entry.group = next.group;
    return res.status(200).json({ ok: true, miner: { id: entry.id, name: entry.name, group: entry.group ?? null, port: entry.port } });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  try {
    // Un objet plutot que deux variables : TypeScript ne suit pas les
    // affectations faites dans le rappel.
    const found: { before?: MinerNode; after?: MinerNode } = {};
    await mutateDashboardConfig(orgId, (config) => {
      const index = config.miners.findIndex((m) => m.id === minerId);
      if (index < 0) return;
      found.before = config.miners[index];
      found.after = applyPatch(found.before, patch);
      config.miners[index] = found.after;
    });
    const { before, after } = found;
    if (!before || !after) return res.status(404).json({ error: 'Mineur introuvable dans la flotte.' });

    const change = describeChange(before, after);
    if (change) {
      await appendMinerEvent({
        ts: Date.now(),
        type: 'rename',
        category: 'action',
        severity: 'info',
        minerId: after.id,
        minerName: after.name,
        message: change,
        // De quoi redire le changement dans la langue de l'interface.
        metadata: {
          oldName: before.name,
          newName: after.name,
          oldGroup: before.group ?? null,
          newGroup: after.group ?? null,
          oldPort: before.port,
          newPort: after.port,
        },
      }, orgId);
    }
    return res.status(200).json({ ok: true, miner: { id: after.id, name: after.name, group: after.group ?? null, port: after.port } });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Enregistrement impossible' });
  }
}
