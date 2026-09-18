/**
 * POST /api/miner/power — met un mineur en veille, l'arrete, ou le reprend.
 *
 * `idle` et `stopped` descendent la puce a son minimum ; `mining` lui rend les
 * reglages releves juste avant. Un arret decide ici est une consigne : aucun
 * creneau du calendrier ne le levera.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { readDashboardConfig, updateDashboardConfig } from '@/server/miner-config';
import { applyPowerMode, forgetAppliedState, type MinerPowerMode } from '@/server/miner-power';
import { appendMinerEvent } from '@/server/event-history';
import { requireAuth } from '@/server/saas-auth';

const MODES: MinerPowerMode[] = ['mining', 'idle', 'stopped'];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  const { minerId, mode, frequencyMHz, coreVoltageMV } = req.body || {};
  if (typeof minerId !== 'string' || !MODES.includes(mode)) {
    return res.status(400).json({ error: 'minerId et mode (mining | idle | stopped) requis' });
  }

  const config = await readDashboardConfig(orgId);
  const miner = config.miners.find((m) => m.id === minerId);
  if (!miner) return res.status(404).json({ error: 'Mineur inconnu' });

  const stored = config.minerPower?.states?.[minerId];
  // En descendant, on retient les reglages du moment pour pouvoir les rendre.
  const restore = mode === 'mining'
    ? undefined
    : stored?.restore ?? {
        frequencyMHz: Number(frequencyMHz) || undefined,
        coreVoltageMV: Number(coreVoltageMV) || undefined,
      };

  const outcome = await applyPowerMode({
    miner,
    orgId,
    mode,
    chipType: miner.model,
    restore: mode === 'mining' ? stored?.restore : undefined,
  });

  if (!outcome.ok) {
    return res.status(outcome.reason === 'unsupported' ? 400 : 502).json({
      error: outcome.reason === 'unsupported'
        ? 'Ce mineur ne permet pas de régler sa fréquence : la mise en veille lui est impossible.'
        : outcome.reason || 'Échec de la commande',
    });
  }

  forgetAppliedState(orgId, minerId);
  await updateDashboardConfig({
    minerPower: { states: { [minerId]: { mode, since: Date.now(), by: 'user', restore } } },
  }, orgId);

  await appendMinerEvent({
    ts: Date.now(),
    type: 'power',
    category: 'action',
    severity: 'info',
    minerId,
    minerName: miner.name,
    message: mode === 'mining' ? 'Resumed by user' : mode === 'idle' ? 'Set idle by user' : 'Stopped by user',
  }, orgId);

  res.status(200).json({ ok: true, minerId, mode });
}
