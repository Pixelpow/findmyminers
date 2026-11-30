/**
 * POST /api/overclock/revert  { batch, minerIds? }
 * Annule un reglage d'overclock : chaque mineur concerne retrouve la
 * frequence et la tension qu'il avait juste avant.
 * → { results: [{ minerId, name, ok, applied?, error? }] }
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { readDashboardConfig } from '@/server/miner-config';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const batch = typeof body.batch === 'string' && /^[a-z0-9]{1,40}$/i.test(body.batch) ? body.batch : '';
  if (!batch) return res.status(400).json({ error: 'batch requis' });
  const minerIds = Array.isArray(body.minerIds)
    ? body.minerIds.filter((id): id is string => typeof id === 'string')
    : undefined;

  // Mode demo : aucune machine n'est contactee.
  if (process.env.DEMO_MODE === '1') {
    const { revertDemoTuning } = await import('@/server/fleet-history');
    const results = await revertDemoTuning(batch, minerIds);
    return results
      ? res.status(200).json({ results })
      : res.status(404).json({ error: 'Ce réglage est introuvable.' });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  try {
    const [{ revertBatch }, { invalidateFleetHistory }] = await Promise.all([
      import('@/server/overclock-undo'),
      import('@/server/fleet-history'),
    ]);
    const config = await readDashboardConfig(orgId);
    const results = await revertBatch(orgId, batch, config.miners, minerIds);
    if (!results) {
      return res.status(404).json({ error: 'Ce réglage est introuvable : il est peut-être trop ancien.' });
    }
    // Annule a la main : le filet de reglage n'a plus rien a remettre.
    const { clearTuningWatch } = await import('@/server/tuning-watch');
    for (const result of results) if (result.ok) clearTuningWatch(orgId, result.minerId);
    // Le repere du reglage doit perdre son bouton « Annuler » tout de suite.
    invalidateFleetHistory(orgId);
    return res.status(200).json({ results });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Annulation impossible' });
  }
}
