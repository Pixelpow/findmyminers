/**
 * Annuler un reglage d'overclock.
 *
 * Chaque reglage applique depuis la page Overclock garde la trace des valeurs
 * d'avant (frequence, tension), relevees sur le mineur lui-meme au dernier
 * poll. « Annuler » les renvoie, avec les memes bornes materielles qu'un
 * reglage manuel. On refuse si un autre reglage est passe depuis (planning,
 * filet thermique, veille, autre reglage) : revenir en arriere l'ecraserait.
 */
import { randomUUID } from 'crypto';
import type { MinerNode } from '@/server/miner-config';
import { appendMinerEvent, readMinerEvents } from '@/server/event-history';
import { applyOverclock, type OverclockOutcome } from '@/server/overclock-apply';
import { lastKnownSettings } from '@/server/fleet-service';
import { watchOverclock } from '@/server/overclock-guard';
import { chipFamilyFor } from '@/server/hardware-limits';
import { resolveProfile } from '@/lib/overclock';

export type SettingsBefore = { frequencyMHz: number; coreVoltageMV: number } | null;

export type RevertResult = { minerId: string; name: string; ok: boolean; applied?: string; error?: string };

/** Identifiant court d'un reglage applique a un ou plusieurs mineurs. */
export function newBatchId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

/** Valeurs actuelles d'un mineur, a relever juste avant de le regler. */
export function settingsBefore(orgId: string, minerId: string): SettingsBefore {
  const known = lastKnownSettings(orgId, minerId);
  return known?.frequencyMHz && known.coreVoltageMV
    ? { frequencyMHz: known.frequencyMHz, coreVoltageMV: known.coreVoltageMV }
    : null;
}

/**
 * Note un reglage reussi et ses valeurs d'avant. Rend false quand il n'est
 * pas annulable : commande confiee a un agent (pas de confirmation), mineur
 * sans frequence/tension, valeurs d'avant inconnues ou identiques.
 */
export async function recordApply(args: {
  orgId: string;
  miner: MinerNode;
  batch: string;
  before: SettingsBefore;
  outcome: OverclockOutcome;
  label: string;
}): Promise<boolean> {
  const { orgId, miner, batch, before, outcome } = args;
  if (!outcome.ok || outcome.queued || !before || !outcome.freqMHz || !outcome.coreVoltageMV) return false;
  if (before.frequencyMHz === outcome.freqMHz && before.coreVoltageMV === outcome.coreVoltageMV) return false;
  await appendMinerEvent({
    ts: Date.now(),
    type: 'oc-apply',
    category: 'action',
    severity: 'info',
    minerId: miner.id,
    minerName: miner.name,
    message: `Tuning ${args.label}: ${before.frequencyMHz} MHz / ${before.coreVoltageMV} mV → ${outcome.freqMHz} MHz / ${outcome.coreVoltageMV} mV`,
    metadata: {
      batch,
      fromFreq: before.frequencyMHz,
      fromVolt: before.coreVoltageMV,
      toFreq: outcome.freqMHz,
      toVolt: outcome.coreVoltageMV,
    },
  }, orgId);
  return true;
}

/** Ce qui touche a la frequence ou a la tension d'un mineur. */
const TUNING_TYPES = new Set(['control-frequency', 'control-voltage', 'control-mode', 'oc-apply', 'oc-revert']);

/**
 * Remet les valeurs d'avant le reglage `batch`, sur tous ses mineurs (ou
 * seulement `onlyIds`). Null si ce reglage n'existe pas ou plus.
 */
export async function revertBatch(orgId: string, batch: string, miners: MinerNode[], onlyIds?: string[]): Promise<RevertResult[] | null> {
  const events = await readMinerEvents(orgId);
  const applies = events.filter((event) => event.type === 'oc-apply'
    && event.metadata?.batch === batch
    && (!onlyIds || onlyIds.includes(event.minerId)));
  if (!applies.length) return null;
  const byId = new Map(miners.map((miner) => [miner.id, miner]));

  return Promise.all(applies.map(async (event): Promise<RevertResult> => {
    const base = { minerId: event.minerId, name: event.minerName };
    const miner = byId.get(event.minerId);
    if (!miner) return { ...base, ok: false, error: 'Mineur retiré de la flotte.' };
    if (events.some((e) => e.type === 'oc-revert' && e.minerId === miner.id && e.metadata?.revertOf === batch)) {
      return { ...base, ok: false, error: 'Déjà annulé.' };
    }
    // Les commandes du reglage precedent l'evenement « oc-apply » : tout ce
    // qui vient apres est un autre reglage.
    if (events.some((e) => e.minerId === miner.id && e.ts > event.ts && TUNING_TYPES.has(e.type))) {
      return { ...base, ok: false, error: 'Un autre réglage est passé depuis : l’annuler écraserait celui-là.' };
    }
    const freqMHz = Number(event.metadata?.fromFreq);
    const coreVoltageMV = Number(event.metadata?.fromVolt);
    if (!(freqMHz > 0) || !(coreVoltageMV > 0)) return { ...base, ok: false, error: 'Valeurs d’origine inconnues.' };

    const outcome = await applyOverclock({ miner, orgId, custom: { freqMHz, coreVoltageMV } });
    if (!outcome.ok) return { ...base, ok: false, error: outcome.error };
    // Revenir au-dessus du reglage d'usine : meme surveillance thermique
    // qu'un reglage manuel ; en dessous, la surveillance s'arrete.
    const factoryMHz = resolveProfile(chipFamilyFor(miner, orgId), 'balanced', miner.model).freqMHz;
    watchOverclock(orgId, miner.id, freqMHz > factoryMHz ? 'custom' : 'balanced');
    await appendMinerEvent({
      ts: Date.now(),
      type: 'oc-revert',
      category: 'action',
      severity: 'info',
      minerId: miner.id,
      minerName: miner.name,
      message: `Tuning reverted: back to ${outcome.freqMHz ?? freqMHz} MHz / ${outcome.coreVoltageMV ?? coreVoltageMV} mV`,
      metadata: { revertOf: batch, freq: outcome.freqMHz ?? freqMHz, volt: outcome.coreVoltageMV ?? coreVoltageMV },
    }, orgId);
    return { ...base, name: miner.name, ok: true, applied: outcome.applied };
  }));
}
