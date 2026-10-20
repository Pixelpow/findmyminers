/**
 * Mise a jour du firmware d'un mineur AxeOS / NerdQAxe (voir server/firmware-ota).
 *
 * GET  /api/miner/firmware-update?minerId=…
 *   → { plan, job, running } : ce qui partirait (carte, versions, fichiers) ou
 *     pourquoi rien ; la derniere mise a jour de ce mineur ; celle qui tourne
 *     dans la flotte, s'il y en a une (jamais deux a la fois).
 *     Avec jobOnly=1 : l'avancement seul, sans relire le mineur ni GitHub.
 * POST /api/miner/firmware-update  { minerId, current, target, allowFork? }
 *   → 202 { job } : lance la mise a jour que l'utilisateur a confirmee pour
 *     ces versions-la ; { error, errorEn } sinon.
 * En DEMO_MODE, tout est simule (server/firmware-ota-demo) : aucune machine
 * n'est contactee et rien n'est ecrit.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { getMinerById, MinerNotFoundError } from '@/server/miner-config';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Demonstration : rien d'autre n'est lu, aucune machine n'est contactee.
  if (process.env.DEMO_MODE === '1') {
    const { handleDemoFirmwareUpdate } = await import('@/server/firmware-ota-demo');
    return handleDemoFirmwareUpdate(req, res);
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;
  const { firmwareJobOf, firmwarePlan, OtaError, runningFirmwareJob, startFirmwareUpdate } = await import('@/server/firmware-ota');

  if (req.method === 'GET') {
    const minerId = typeof req.query.minerId === 'string' ? req.query.minerId : '';
    if (!minerId) return res.status(400).json({ error: 'minerId requis' });
    try {
      const miner = await getMinerById(minerId, orgId);
      if (req.query.jobOnly === '1') return res.status(200).json({ job: firmwareJobOf(orgId, minerId), running: runningFirmwareJob() });
      const plan = await firmwarePlan(miner, orgId);
      return res.status(200).json({ plan, job: firmwareJobOf(orgId, minerId), running: runningFirmwareJob() });
    } catch (error) {
      if (error instanceof MinerNotFoundError) return res.status(404).json({ error: error.message });
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Lecture impossible' });
    }
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const minerId = typeof body.minerId === 'string' ? body.minerId : '';
  const current = typeof body.current === 'string' ? body.current : '';
  const target = typeof body.target === 'string' ? body.target : '';
  if (!minerId || !current || !target) {
    return res.status(400).json({ error: 'minerId, current et target requis.', errorEn: 'minerId, current and target are required.' });
  }
  try {
    const miner = await getMinerById(minerId, orgId);
    const job = await startFirmwareUpdate({ miner, orgId, current, target, allowFork: body.allowFork === true });
    return res.status(202).json({ job });
  } catch (error) {
    if (error instanceof MinerNotFoundError) return res.status(404).json({ error: error.message });
    if (error instanceof OtaError) return res.status(error.status).json({ error: error.text.fr, errorEn: error.text.en });
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Lancement impossible' });
  }
}
