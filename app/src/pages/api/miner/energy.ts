/**
 * GET /api/miner/energy
 * Electricite consommee et son cout reel, aujourd'hui et depuis le debut du
 * mois : flotte entiere et mineur par mineur.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (process.env.DEMO_MODE === '1') {
    const [{ DEMO_FLEET }, { buildDemoEnergyReport }] = await Promise.all([
      import('@/server/demo-data'),
      import('@/server/energy-cost'),
    ]);
    return res.status(200).json(buildDemoEnergyReport(DEMO_FLEET.fleet));
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    const { getEnergyReport } = await import('@/server/energy-cost');
    return res.status(200).json(await getEnergyReport(auth.organization.id));
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Calcul impossible' });
  }
}
