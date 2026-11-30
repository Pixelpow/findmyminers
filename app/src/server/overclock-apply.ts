/**
 * Application d'un palier (ou d'un réglage manuel) d'overclock à UN mineur.
 *
 * - AxeOS (capacités `frequency` + `voltage`) : on règle la tension PUIS la
 *   fréquence (on garantit la marge de tension avant de monter l'horloge).
 * - CGMiner / Avalon (capacité `mode`) : on bascule le `workmode` équivalent.
 * - Si un pourcentage de ventilation est fourni et supporté, on l'applique aussi.
 *
 * Partagé entre l'API `/api/overclock/apply` et le scheduler serveur.
 */
import type { MinerNode } from '@/server/miner-config';
import { executeMinerAction, isMinerActionSupported, unsupportedReason } from '@/server/miner-actions';
import { chipFamilyFor } from '@/server/hardware-limits';
import { lastKnownSettings } from '@/server/fleet-service';
import { tuningUnsupportedReason } from '@/lib/miner-models';
import {
  type ChipFamily,
  type OcTier,
  CHIP_FREQ_RANGE,
  CHIP_MAX_VOLTAGE,
  CHIP_MIN_VOLTAGE,
  FAN_MIN_PERCENT,
  clamp,
  resolveProfile,
  tierToWorkmode,
} from '@/lib/overclock';

export type OverclockTarget = {
  tier?: OcTier;
  custom?: { freqMHz: number; coreVoltageMV: number };
  fanPercent?: number;
  /** Type de puce ASIC remonté par le poll (ex. "BM1370"), plus fiable que le modèle. */
  chipType?: string;
  /**
   * Sans trace au journal : le banc d'essai (server/autotune) essaie une
   * quinzaine de points et note lui-même son début et sa fin.
   */
  quiet?: boolean;
};

export type OverclockOutcome = {
  ok: boolean;
  /** Résumé lisible de ce qui a été appliqué (ex. « 600 MHz / 1200 mV »). */
  applied?: string;
  queued?: boolean;
  error?: string;
  /** Valeurs reellement envoyees (mineurs a frequence/tension), bornes appliquees. */
  freqMHz?: number;
  coreVoltageMV?: number;
};

/** Marges au-dela desquelles les valeurs en cours ne ressemblent plus a la puce supposee. */
const PLAUSIBLE_VOLTAGE_MARGIN = 0.15;
const PLAUSIBLE_FREQ_MARGIN = 0.25;

/**
 * Message de refus quand la frequence ou la tension relevees au dernier poll
 * sortent largement de la plage connue de la puce ; null si tout est
 * plausible, ou si l'on n'a aucune mesure.
 */
export function implausibleSettings(
  chip: ChipFamily,
  current: { frequencyMHz?: number; coreVoltageMV?: number } | null,
): string | null {
  if (!current) return null;
  const range = CHIP_FREQ_RANGE[chip];
  const { frequencyMHz: freq, coreVoltageMV: volt } = current;
  const voltOff = typeof volt === 'number' && volt > 0
    && (volt > CHIP_MAX_VOLTAGE[chip] * (1 + PLAUSIBLE_VOLTAGE_MARGIN) || volt < CHIP_MIN_VOLTAGE[chip] * (1 - PLAUSIBLE_VOLTAGE_MARGIN));
  const freqOff = typeof freq === 'number' && freq > 0 && freq > range.max * (1 + PLAUSIBLE_FREQ_MARGIN);
  if (!voltOff && !freqOff) return null;
  return `Réglage refusé : ce mineur tourne à ${freq ?? '?'} MHz / ${volt ?? '?'} mV, très loin de la plage connue de la puce ${chip} `
    + `(${range.min} à ${range.max} MHz, ${CHIP_MIN_VOLTAGE[chip]} à ${CHIP_MAX_VOLTAGE[chip]} mV). Il est sans doute mal reconnu : règle-le depuis sa propre interface.`;
}

export async function applyOverclock(args: { miner: MinerNode; orgId: string } & OverclockTarget): Promise<OverclockOutcome> {
  const { miner, orgId, tier, custom, fanPercent, chipType, quiet } = args;

  const supportsFreq = isMinerActionSupported(miner, 'frequency') && isMinerActionSupported(miner, 'voltage');
  const supportsMode = isMinerActionSupported(miner, 'mode');

  try {
    let applied = '';
    let queued = false;
    let sent: { freqMHz: number; coreVoltageMV: number } | null = null;

    if (supportsFreq) {
      // Modele sans fiche : refus avant toute commande, message clair.
      const unsupported = tuningUnsupportedReason(miner.model);
      if (unsupported) return { ok: false, error: unsupported.fr };
      // La puce declaree par le mineur au dernier poll fait foi ; l'indication
      // de l'appelant ne sert que si on n'en sait rien d'autre.
      const chip = chipFamilyFor(miner, orgId, chipType);
      const range = CHIP_FREQ_RANGE[chip];
      // Le mineur tourne loin de tout ce que l'on connait de cette puce : il
      // est mal reconnu, et un palier « sur » pour la puce supposee ne l'est
      // pas pour lui. On ne touche a rien.
      const implausible = implausibleSettings(chip, lastKnownSettings(orgId, miner.id));
      if (implausible) return { ok: false, error: implausible };
      let freqMHz: number;
      let coreVoltageMV: number;
      if (custom) {
        freqMHz = clamp(Math.round(custom.freqMHz), range.min, range.max);
        coreVoltageMV = clamp(Math.round(custom.coreVoltageMV), CHIP_MIN_VOLTAGE[chip], CHIP_MAX_VOLTAGE[chip]);
      } else {
        // Paliers du modele quand on le connait (lib/miner-models).
        const profile = resolveProfile(chip, tier || 'balanced', miner.model);
        freqMHz = profile.freqMHz;
        // Garde-fou : ne jamais dépasser la limite 24/7 de la puce.
        coreVoltageMV = clamp(profile.coreVoltageMV, CHIP_MIN_VOLTAGE[chip], CHIP_MAX_VOLTAGE[chip]);
      }
      // Tension d'abord (marge), puis fréquence.
      const v = await executeMinerAction({ miner, orgId, action: 'voltage', value: String(coreVoltageMV), quiet });
      const f = await executeMinerAction({ miner, orgId, action: 'frequency', value: String(freqMHz), quiet });
      queued = Boolean(v.queued || f.queued);
      applied = `${freqMHz} MHz / ${coreVoltageMV} mV`;
      sent = { freqMHz, coreVoltageMV };
    } else if (supportsMode) {
      // Pas de réglage freq/volt direct : on mappe le palier sur le workmode.
      const workmode = tierToWorkmode(tier || 'balanced');
      const m = await executeMinerAction({ miner, orgId, action: 'mode', value: workmode });
      queued = Boolean(m.queued);
      applied = `mode ${workmode === '0' ? 'éco' : workmode === '2' ? 'perf' : 'normal'}`;
    } else {
      return { ok: false, error: unsupportedReason(miner, 'frequency') };
    }

    // Ventilation optionnelle (absorbe le réglage de l'ancien mode nuit).
    // Jamais sous FAN_MIN_PERCENT : la consigne coupe la regulation auto.
    if (typeof fanPercent === 'number' && Number.isFinite(fanPercent) && isMinerActionSupported(miner, 'fan')) {
      const fanValue = clamp(Math.round(fanPercent), FAN_MIN_PERCENT, 100);
      const fan = await executeMinerAction({ miner, orgId, action: 'fan', value: String(fanValue) });
      queued = queued || Boolean(fan.queued);
      applied += ` · ventilo ${fanValue}%`;
    }

    return { ok: true, applied, queued, ...(sent ?? {}) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Application overclock échouée' };
  }
}
