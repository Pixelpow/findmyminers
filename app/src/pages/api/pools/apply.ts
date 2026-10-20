/**
 * POST /api/pools/apply
 * Applique un pool (url + wallet/worker + mot de passe) à un ou plusieurs
 * mineurs de la flotte. Body: { minerIds: string[], pool: { url, user, pass? },
 * slot?: 'fallback' } — `fallback` : le pool de secours, pas le principal.
 * → { results: [{ minerId, name, ok, queued?, error? }] }
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { readDashboardConfig } from '@/server/miner-config';
import { executeMinerAction, isMinerActionSupported, unsupportedReason } from '@/server/miner-actions';

const MAX_MINERS = 100;

/**
 * Nom de worker deduit du nom du mineur.
 *
 * La plupart des firmwares laissent « worker » par defaut. Toute une flotte
 * finit donc sous un seul nom cote pool : impossible d'y reconnaitre une
 * machine, et impossible pour l'application d'apparier ce que le pool voit
 * avec ce qu'elle interroge en local. Un nom tire du mineur regle les deux.
 *
 * Le stratum tolere mal les caracteres exotiques : on reduit a l'alphanumerique
 * et au tiret, en bornant la longueur. Deux machines homonymes — trois Bitaxe,
 * par exemple — sont departagees par le dernier octet de leur adresse.
 */
function workerNameFor(name: string, ip: string, taken: Set<string>): string {
  const base = (name || 'miner')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 16) || 'miner';

  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  const octet = ip.split('.').pop() || String(taken.size);
  let candidate = `${base}-${octet}`;
  let n = 2;
  while (taken.has(candidate)) candidate = `${base}-${octet}-${n++}`;
  taken.add(candidate);
  return candidate;
}

/** Remplace le suffixe worker d'un identifiant « wallet.worker ». */
function withWorker(user: string, worker: string): string {
  const wallet = user.split('.')[0].trim();
  return `${wallet}.${worker}`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  const body = req.body || {};
  const minerIds: string[] = Array.isArray(body.minerIds)
    ? body.minerIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, MAX_MINERS)
    : [];
  const pool = body.pool || {};

  if (!minerIds.length) {
    return res.status(400).json({ error: 'minerIds[] requis' });
  }
  if (typeof pool.url !== 'string' || !pool.url.trim()) {
    return res.status(400).json({ error: 'pool.url requis' });
  }
  if (typeof pool.user !== 'string' || !pool.user.trim()) {
    return res.status(400).json({ error: 'pool.user (wallet.worker) requis' });
  }

  // `slot: 'fallback'` : le pool de secours du mineur, pas son pool principal.
  const action = body.slot === 'fallback' ? 'setfallback' : 'setpool';
  // Quand il est demande, chaque mineur recoit son propre nom de worker au
  // lieu du meme pour toute la flotte.
  const perMinerWorker = body.perMinerWorker === true;
  const url = pool.url.trim();
  const pass = typeof pool.pass === 'string' && pool.pass ? pool.pass : 'x';
  const user = pool.user.trim();
  const taken = new Set<string>();

  try {
    const config = await readDashboardConfig(orgId);
    const byId = new Map(config.miners.map((miner) => [miner.id, miner]));

    const results = await Promise.all(minerIds.map(async (minerId) => {
      const miner = byId.get(minerId);
      if (!miner) {
        return { minerId, name: minerId, ok: false, error: 'Mineur introuvable' };
      }
      if (!isMinerActionSupported(miner, action)) {
        return { minerId, name: miner.name, ok: false, error: unsupportedReason(miner, action) };
      }
      try {
        const minerUser = perMinerWorker
          ? withWorker(user, workerNameFor(miner.name, miner.ip, taken))
          : user;
        const value = JSON.stringify({ url, user: minerUser, pass });
        const outcome = await executeMinerAction({ miner, orgId, action, value });
        return { minerId, name: miner.name, ok: true, queued: outcome.queued || false, worker: minerUser };
      } catch (error) {
        return {
          minerId,
          name: miner.name,
          ok: false,
          error: error instanceof Error ? error.message : 'Échec de la reconfiguration',
        };
      }
    }));

    return res.status(200).json({ results });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Application du pool échouée' });
  }
}
