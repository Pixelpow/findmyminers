import type { NextApiRequest, NextApiResponse } from 'next';
import { average, rangeToMs, readTelemetrySince, sumCounterDeltas, type MinerSnapshot } from '@/server/telemetry-store';
import { MinerNotFoundError, resolveMinerId } from '@/server/miner-config';
import { requireAuth } from '@/server/saas-auth';

/** Assez pour un graphique net sur un ecran 4K, sans envoyer des Mo de JSON. */
const MAX_CHART_POINTS = 1_500;

/** Garde des points regulierement espaces (le premier et le dernier compris). */
function thin(points: MinerSnapshot[], maxPoints: number): MinerSnapshot[] {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  return Array.from({ length: maxPoints }, (_, i) => points[Math.round(i * step)]);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    const range = typeof req.query.range === 'string' ? req.query.range : '24h';
    const compareRange = typeof req.query.compareRange === 'string' ? req.query.compareRange : '7d';
    const minerId = await resolveMinerId(typeof req.query.minerId === 'string' ? req.query.minerId : undefined, auth.organization.id);

    // Une seule lecture, bornee a la plus longue des deux plages.
    const now = Date.now();
    const rangeStart = now - rangeToMs(range);
    const compareStart = now - rangeToMs(compareRange);
    const all = await readTelemetrySince(minerId, auth.organization.id, Math.min(rangeStart, compareStart));
    const points = all.filter((point) => point.ts >= rangeStart);
    const comparePoints = all.filter((point) => point.ts >= compareStart);

    const avgHashrate = average(points.map((point) => point.hashrateTHs));
    const avgTemp = average(points.map((point) => point.tempAvg));
    const avgPower = average(points.map((point) => point.powerW));
    const rejectedTotal = sumCounterDeltas(points.map((point) => point.rejected));
    const acceptedTotal = sumCounterDeltas(points.map((point) => point.accepted));
    const staleTotal = sumCounterDeltas(points.map((point) => point.stale));

    const uptimeRatio = points.length
      ? points.filter((point) => point.poolAlive).length / points.length
      : 0;

    const compareAvgHashrate = average(comparePoints.map((point) => point.hashrateTHs));
    const compareAvgTemp = average(comparePoints.map((point) => point.tempAvg));

    res.status(200).json({
      minerId,
      range,
      compareRange,
      points: thin(points, MAX_CHART_POINTS),
      stats: {
        avgHashrate,
        avgTemp,
        avgPower,
        rejectedTotal,
        acceptedTotal,
        staleTotal,
        uptimeRatio,
        compareAvgHashrate,
        compareAvgTemp,
      },
    });
  } catch (error: any) {
    if (error instanceof MinerNotFoundError) return res.status(404).json({ error: error.message });
    res.status(500).json({ error: error.message || 'Failed to read history' });
  }
}
