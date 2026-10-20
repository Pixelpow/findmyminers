import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { getFleetPayload } from '@/server/fleet-service';

/**
 * GET /api/miner/fleet
 * Etat de toute la flotte : mesures en direct, statistiques 24 h, totaux.
 * Le poll lui-meme (et les automatismes qu'il declenche) vit dans
 * src/server/fleet-service.ts, partage avec la boucle serveur.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Demo mode: return mock fleet data (veilles simulees comprises)
  if (process.env.DEMO_MODE === '1') {
    const { demoFleet } = await import('@/server/demo-data');
    return res.status(200).json(demoFleet());
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    return res.status(200).json(await getFleetPayload(auth.organization.id));
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Fleet overview failed' });
  }
}
