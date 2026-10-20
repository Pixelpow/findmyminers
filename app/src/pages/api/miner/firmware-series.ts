/**
 * Mises a jour du firmware en serie (voir server/firmware-ota).
 *
 * GET  /api/miner/firmware-series[?plans=1]
 *   → { series, candidates? } : la serie en cours ou la derniere ; avec
 *     plans=1, le plan de chaque mineur AxeOS / NerdQAxe (chaque mineur est
 *     lu en GET, les versions publiees viennent de GitHub).
 * POST /api/miner/firmware-series  { items: [{ minerId, current, target }] }
 *   → 202 { series } : un mineur apres l'autre, dans cet ordre, arret au
 *     premier echec ; { error, errorEn } sinon.
 * En DEMO_MODE, tout est simule (server/firmware-ota-demo).
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { getMinerById, MinerNotFoundError, readDashboardConfig } from '@/server/miner-config';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Demonstration : rien d'autre n'est lu, aucune machine n'est contactee.
  if (process.env.DEMO_MODE === '1') {
    const { handleDemoFirmwareSeries } = await import('@/server/firmware-ota-demo');
    return handleDemoFirmwareSeries(req, res);
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;
  const { firmwarePlan, firmwareSeriesOf, OtaError, startFirmwareSeries } = await import('@/server/firmware-ota');

  if (req.method === 'GET') {
    try {
      if (req.query.plans !== '1') return res.status(200).json({ series: firmwareSeriesOf(orgId) });
      const config = await readDashboardConfig(orgId);
      const miners = config.miners.filter((miner) => miner.enabled && miner.protocol === 'axeos');
      const candidates = await Promise.all(miners.map(async (miner) => ({ minerId: miner.id, minerName: miner.name, plan: await firmwarePlan(miner, orgId) })));
      return res.status(200).json({ series: firmwareSeriesOf(orgId), candidates });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Lecture impossible' });
    }
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { items?: unknown };
  const items = (Array.isArray(body.items) ? body.items : []).map((item) => {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    return {
      minerId: typeof entry.minerId === 'string' ? entry.minerId : '',
      current: typeof entry.current === 'string' ? entry.current : '',
      target: typeof entry.target === 'string' ? entry.target : '',
    };
  });
  if (!items.length || items.some((item) => !item.minerId || !item.current || !item.target)) {
    return res.status(400).json({ error: 'items requis : [{ minerId, current, target }].', errorEn: 'items required: [{ minerId, current, target }].' });
  }
  try {
    const entries = [];
    for (const item of items) entries.push({ miner: await getMinerById(item.minerId, orgId), current: item.current, target: item.target });
    const series = await startFirmwareSeries({ orgId, entries });
    return res.status(202).json({ series });
  } catch (error) {
    if (error instanceof MinerNotFoundError) return res.status(404).json({ error: error.message });
    if (error instanceof OtaError) return res.status(error.status).json({ error: error.text.fr, errorEn: error.text.en });
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Lancement impossible' });
  }
}
