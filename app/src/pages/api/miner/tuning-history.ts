/**
 * GET /api/miner/tuning-history?id=<mineur>
 * Ce que chaque reglage (frequence / tension) a donne sur ce mineur ces
 * quatorze derniers jours : hashrate, consommation, efficacite, temperature.
 * Lecture seule : la route ne parle a aucun mineur.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { summariseTunings } from '@/lib/tuning-history';

const WINDOW_DAYS = 14;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (process.env.DEMO_MODE === '1') {
    return res.status(200).json({ days: WINDOW_DAYS, rows: [] });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!id) return res.status(400).json({ error: 'id manquant' });

  try {
    const { readTelemetrySince } = await import('@/server/telemetry-store');
    const points = await readTelemetrySince(id, auth.organization.id, Date.now() - WINDOW_DAYS * 86_400_000);
    return res.status(200).json({ days: WINDOW_DAYS, rows: summariseTunings(points) });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Lecture impossible' });
  }
}
