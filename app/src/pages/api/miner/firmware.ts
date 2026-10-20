/**
 * GET /api/miner/firmware
 * Pour chaque mineur dont la famille de firmware est connue, sa version et la
 * derniere publiee (voir server/firmware-releases). Lecture seule.
 * → { statuses: Record<minerId, FirmwareStatus> }
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { getFleetPayload } from '@/server/fleet-service';
import { firmwareStatuses } from '@/server/firmware-releases';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  // Demonstration : les petits mineurs du bureau, face a des versions figees, sans reseau.
  if (process.env.DEMO_MODE === '1') {
    const { demoFirmwareStatuses } = await import('@/server/firmware-ota-demo');
    return res.status(200).json({ statuses: await demoFirmwareStatuses() });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  try {
    const fleet = await getFleetPayload(auth.organization.id, { maxAgeMs: 60_000 });
    // La carte compte : une version plus recente peut ne plus la reconnaitre (GT carte 800).
    const statuses = await firmwareStatuses(fleet.fleet.map((m) => ({ id: m.id, model: m.model, firmware: m.firmware, boardVersion: m.boardVersion })));
    return res.status(200).json({ statuses });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Firmware check failed' });
  }
}
