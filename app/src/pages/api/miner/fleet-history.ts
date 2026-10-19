import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { buildDemoFleetHistory, getFleetHistory, isHistoryRange } from '@/server/fleet-history';

/**
 * GET /api/miner/fleet-history?range=12h&points=72[&minerId=…]
 * Historique de toute la flotte en tranches regulieres (lecture seule) :
 * hashrate, temperature et puissance par mineur, totaux, reglages annotes.
 * Avec `minerId` : ce seul mineur, ses courbes detaillees (ventilateur,
 * frequence, tension…) et ses seuls evenements — la fiche mineur.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const minerId = typeof req.query.minerId === 'string' && req.query.minerId ? req.query.minerId : undefined;
  const requestedRange = isHistoryRange(req.query.range) ? req.query.range : '12h';
  // 30 jours pour un seul mineur : pour toute la flotte, la lecture serait trop lourde.
  const range = requestedRange === '30d' && !minerId ? '7d' : requestedRange;
  const requested = Number(req.query.points);
  // 12 tranches au moins pour qu'une courbe se lise, 120 au plus : au-dela,
  // une tranche fait moins d'un pixel sur un ecran de portable.
  const points = Number.isFinite(requested) ? Math.min(120, Math.max(12, Math.round(requested))) : 72;

  if (process.env.DEMO_MODE === '1') {
    return res.status(200).json(await buildDemoFleetHistory(range, points, minerId));
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    return res.status(200).json(await getFleetHistory(auth.organization.id, range, points, minerId));
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Fleet history failed' });
  }
}
