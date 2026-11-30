/**
 * POST /api/overclock/apply
 * Applique un palier d'overclock (ou un réglage manuel freq/voltage) à un ou
 * plusieurs mineurs. Body :
 *   { minerIds: string[], tier?: OcTier, custom?: { freqMHz, coreVoltageMV },
 *     fanPercent?: number, chipByMiner?: Record<minerId, chipType> }
 * → { results: [{ minerId, name, ok, applied?, queued?, error? }] }
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { readDashboardConfig } from '@/server/miner-config';
import { applyOverclock } from '@/server/overclock-apply';
import { watchOverclock } from '@/server/overclock-guard';
import { chipFamilyFor } from '@/server/hardware-limits';
import { TIER_ORDER, type OcTier, resolveProfile, TIER_META } from '@/lib/overclock';
import { newBatchId, recordApply, settingsBefore } from '@/server/overclock-undo';
import { isAutotuning } from '@/server/autotune';
import { clearTuningWatch, watchTuning } from '@/server/tuning-watch';
import { lastKnownMeasure } from '@/server/fleet-service';

const MAX_MINERS = 100;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  const body = req.body || {};
  const minerIds: string[] = Array.isArray(body.minerIds)
    ? body.minerIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, MAX_MINERS)
    : [];

  if (!minerIds.length) {
    return res.status(400).json({ error: 'minerIds[] requis' });
  }

  const tier: OcTier | undefined = TIER_ORDER.includes(body.tier) ? body.tier : undefined;
  const custom = body.custom && typeof body.custom === 'object'
    ? {
        freqMHz: Number(body.custom.freqMHz),
        coreVoltageMV: Number(body.custom.coreVoltageMV),
      }
    : undefined;

  if (!tier && (!custom || !Number.isFinite(custom.freqMHz) || !Number.isFinite(custom.coreVoltageMV))) {
    return res.status(400).json({ error: 'tier ou custom { freqMHz, coreVoltageMV } requis' });
  }

  const fanPercent = typeof body.fanPercent === 'number' && Number.isFinite(body.fanPercent)
    ? body.fanPercent
    : undefined;
  const chipByMiner: Record<string, string> = body.chipByMiner && typeof body.chipByMiner === 'object'
    ? body.chipByMiner
    : {};

  try {
    const config = await readDashboardConfig(orgId);
    const byId = new Map(config.miners.map((miner) => [miner.id, miner]));
    // Un identifiant pour tout le reglage : « Annuler » remet chaque mineur
    // concerne a ses valeurs d'avant.
    const batch = newBatchId();
    const label = tier ? TIER_META[tier].labelEn : 'manual';

    const results = await Promise.all(minerIds.map(async (minerId) => {
      const miner = byId.get(minerId);
      if (!miner) {
        return { minerId, name: minerId, ok: false, error: 'Mineur introuvable' };
      }
      // Un banc d'essai en cours remettra son propre reglage a la fin.
      if (isAutotuning(orgId, minerId)) {
        return { minerId, name: miner.name, ok: false, error: 'Réglage auto en cours sur ce mineur : annule-le d’abord.' };
      }
      const before = settingsBefore(orgId, minerId);
      // Mesure d'avant, pour le bilan avant / apres au bout d'un quart d'heure.
      const baseline = lastKnownMeasure(orgId, minerId);
      const outcome = await applyOverclock({
        miner,
        orgId,
        tier,
        custom,
        fanPercent,
        chipType: chipByMiner[minerId],
      });
      // Turbo, Extrême, ou manuel au-dessus de l'usine : 30 minutes de
      // surveillance thermique. Un undervolt manuel n'est pas surveillé :
      // le « corriger » vers Équilibré le ferait chauffer davantage.
      if (outcome.ok) {
        const factoryMHz = resolveProfile(chipFamilyFor(miner, orgId, chipByMiner[minerId]), 'balanced', miner.model).freqMHz;
        watchOverclock(orgId, minerId, custom ? (custom.freqMHz > factoryMHz ? 'custom' : 'balanced') : tier);
      }
      const undoable = await recordApply({ orgId, miner, batch, before, outcome, label }).catch(() => false);
      // Un quart d'heure de surveillance : mineur qui tombe ou puces qui
      // decrochent, et il retrouve ses valeurs d'avant (server/tuning-watch).
      if (undoable) {
        watchTuning(orgId, minerId, {
          batch,
          labelFr: tier ? TIER_META[tier].label : 'manuel',
          labelEn: label,
          rebootsOnChange: miner.protocol === 'thoros',
          baseline,
        });
      } else if (outcome.ok) {
        clearTuningWatch(orgId, minerId);
      }
      return { minerId, name: miner.name, ...outcome, ...(undoable ? { batch } : {}) };
    }));

    return res.status(200).json({ results });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'Application overclock échouée' });
  }
}
