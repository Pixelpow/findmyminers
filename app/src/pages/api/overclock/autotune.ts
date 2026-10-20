/**
 * Banc d'essai automatique (Overclock › Réglage auto). Voir server/autotune.
 *
 * GET  /api/overclock/autotune
 *   → { jobs: AutotuneJobView[], now }
 * POST /api/overclock/autotune
 *   { action: 'start', minerIds: string[], goal, powerLimitW?: Record<minerId, W> }
 *   { action: 'cancel', minerId }   test en cours : retour au reglage de depart
 *   { action: 'dismiss', minerId }  efface le resultat d'un test termine
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { readDashboardConfig, updateDashboardConfig } from '@/server/miner-config';
import { getFleetPayload } from '@/server/fleet-service';
import {
  AUTOTUNE_GOALS,
  cancelAutotune,
  demoAutotuneJobs,
  dismissAutotune,
  listAutotune,
  startAutotune,
  type AutotuneGoal,
} from '@/server/autotune';

const MAX_MINERS = 50;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Demonstration : des tests fictifs, aucune machine touchee.
  if (process.env.DEMO_MODE === '1') {
    if (req.method === 'GET') return res.status(200).json({ jobs: demoAutotuneJobs(Date.now()), now: Date.now(), schedule: null });
    return res.status(200).json({ demo: true, results: [] });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  if (req.method === 'GET') {
    const config = await readDashboardConfig(orgId);
    return res.status(200).json({ jobs: listAutotune(orgId), now: Date.now(), schedule: config.autotuneSchedule ?? null });
  }

  const body = req.body || {};
  try {
    switch (body.action) {
      case 'start': {
        const goal: AutotuneGoal | undefined = AUTOTUNE_GOALS.includes(body.goal) ? body.goal : undefined;
        if (!goal) return res.status(400).json({ error: 'goal requis (efficiency, balanced ou hashrate)' });
        const minerIds: string[] = Array.isArray(body.minerIds)
          ? body.minerIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, MAX_MINERS)
          : [];
        if (!minerIds.length) return res.status(400).json({ error: 'minerIds[] requis' });
        const limits: Record<string, unknown> = body.powerLimitW && typeof body.powerLimitW === 'object' ? body.powerLimitW : {};

        const config = await readDashboardConfig(orgId);
        const byId = new Map(config.miners.map((miner) => [miner.id, miner]));
        // L'etat du dernier poll : en ligne, modele et puce declares.
        const fleet = await getFleetPayload(orgId, { maxAgeMs: 60_000 });
        const liveById = new Map(fleet.fleet.map((miner) => [miner.id, miner]));

        const results = [];
        for (const minerId of minerIds) {
          const miner = byId.get(minerId);
          if (!miner || !miner.enabled) {
            results.push({ minerId, ok: false, error: 'Mineur introuvable ou désactivé' });
            continue;
          }
          const live = liveById.get(minerId);
          results.push(await startAutotune({
            orgId,
            miner,
            live: { online: Boolean(live?.online), model: live?.model, chipType: live?.chipType },
            goal,
            powerLimitW: Number(limits[minerId]) || undefined,
          }));
        }
        return res.status(200).json({ results });
      }
      case 'cancel': {
        if (typeof body.minerId !== 'string') return res.status(400).json({ error: 'minerId requis' });
        const ok = await cancelAutotune(orgId, body.minerId);
        return ok ? res.status(200).json({ ok }) : res.status(409).json({ error: 'Aucun test en cours à annuler sur ce mineur.' });
      }
      case 'dismiss': {
        if (typeof body.minerId !== 'string') return res.status(400).json({ error: 'minerId requis' });
        const ok = dismissAutotune(orgId, body.minerId);
        return ok ? res.status(200).json({ ok }) : res.status(409).json({ error: 'Rien à effacer pour ce mineur.' });
      }
      case 'schedule': {
        // Programmation de nuit : { enabled, goal, hour, everyDays, minerIds? }.
        const input = body.schedule && typeof body.schedule === 'object' ? body.schedule : {};
        const goal: AutotuneGoal = AUTOTUNE_GOALS.includes(input.goal) ? input.goal : 'efficiency';
        const hour = Number.isInteger(input.hour) && input.hour >= 0 && input.hour <= 23 ? input.hour : 1;
        const everyDays = input.everyDays === 30 || input.everyDays === 90 ? input.everyDays : 0;
        const minerIds = Array.isArray(input.minerIds) ? input.minerIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, MAX_MINERS) : [];
        const current = (await readDashboardConfig(orgId)).autotuneSchedule;
        const schedule = { enabled: input.enabled === true, goal, hour, everyDays, minerIds, lastRunAt: current?.lastRunAt };
        await updateDashboardConfig({ autotuneSchedule: schedule }, orgId);
        return res.status(200).json({ schedule });
      }
      default:
        return res.status(400).json({ error: 'action inconnue (start, cancel, dismiss ou schedule)' });
    }
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Réglage auto en échec' });
  }
}
