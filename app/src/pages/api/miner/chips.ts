import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { MinerNotFoundError, resolveMinerId } from '@/server/miner-config';
import { readChipHistory, type ChipSample } from '@/server/chip-history';

/** Une heure de releves inventee a partir des puces de demonstration. */
async function demoSamples(minerId: string): Promise<ChipSample[]> {
  const { DEMO_FLEET } = await import('@/server/demo-data');
  const miner = DEMO_FLEET.fleet.find((entry) => entry.id === minerId) as { chips?: { chips: Array<{ hashrateGHs?: number; domainsGHs?: number[]; tempC?: number }> } } | undefined;
  const chips = miner?.chips?.chips ?? [];
  if (!chips.length) return [];
  const now = Date.now();
  return Array.from({ length: 120 }, (_, i) => {
    const wobble = (seed: number) => 1 + 0.04 * Math.sin(i / 5 + seed) + 0.02 * Math.sin(i * 1.7 + seed * 3);
    return {
      ts: now - (119 - i) * 30_000,
      chips: chips.map((chip, c) => ({
        h: chip.hashrateGHs !== undefined ? Math.round(chip.hashrateGHs * wobble(c) * 10) / 10 : undefined,
        d: chip.domainsGHs?.map((value, d) => Math.round(value * wobble(c * 4 + d) * 10) / 10),
        t: chip.tempC !== undefined ? Math.round((chip.tempC + Math.sin(i / 9 + c)) * 10) / 10 : undefined,
      })),
    };
  });
}

/**
 * GET /api/miner/chips?minerId=…
 * La derniere heure du detail par puce (hashrate, domaines, temperature),
 * gardee en memoire par le poll de la flotte.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const requested = typeof req.query.minerId === 'string' ? req.query.minerId : undefined;

  if (process.env.DEMO_MODE === '1') {
    return res.status(200).json({ samples: requested ? await demoSamples(requested) : [] });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  try {
    const minerId = await resolveMinerId(requested, auth.organization.id);
    return res.status(200).json({ samples: readChipHistory(auth.organization.id, minerId) });
  } catch (error) {
    if (error instanceof MinerNotFoundError) return res.status(404).json({ error: error.message });
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Chip history failed' });
  }
}
