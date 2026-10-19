/**
 * Mise en veille et arret des mineurs, a la main ou selon un calendrier.
 *
 * AxeOS n'expose aucune commande « arrete de miner ». La veille consiste donc
 * a descendre la puce a sa frequence et a sa tension minimales : le hashrate
 * s'effondre, la consommation avec lui, et le retour est immediat puisqu'il
 * n'y a ni redemarrage ni reecriture de la configuration de pool.
 *
 * Qui decide de l'etat, par ordre de priorite :
 *   1. `stopped` decide par l'utilisateur : aucun creneau ne le leve.
 *   2. `idle` decide par l'utilisateur : tient jusqu'a ce qu'il reprenne.
 *   3. Une reprise manuelle pendant une veille programmee : tient jusqu'a la
 *      fin de ce creneau (ou de ce jour Tempo), puis le calendrier reprend.
 *   4. Le calendrier et Tempo : veille pendant leurs creneaux.
 *   5. Sinon : minage.
 *
 * L'application se declenche depuis le poll de la flotte, que la boucle
 * serveur lance meme navigateur ferme.
 */
import type { MinerNode } from '@/server/miner-config';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';
import { applyOverclock } from '@/server/overclock-apply';
import { chipFamilyFor, clampToChip } from '@/server/hardware-limits';
import { CHIP_FREQ_RANGE, CHIP_MIN_VOLTAGE, resolveProfile, type OcTier } from '@/lib/overclock';
import type { TempoIdleConfig } from '@/server/tempo';

export type MinerPowerMode = 'mining' | 'idle' | 'stopped';

/** Ce qu'il faut rendre au mineur quand il reprend. */
export type PowerRestorePoint = {
  frequencyMHz?: number;
  coreVoltageMV?: number;
};

export type MinerPowerState = {
  mode: MinerPowerMode;
  /** Horodatage du passage dans cet etat. */
  since: number;
  /** Qui l'a decide : l'utilisateur, ou un creneau du calendrier. */
  by: 'user' | 'schedule';
  /** Reglages d'avant la veille, a restaurer a la reprise. */
  restore?: PowerRestorePoint;
  /**
   * Reprise manuelle pendant une veille programmee : elle tient jusqu'a cette
   * heure (ms), fin du creneau ou du jour Tempo en cours.
   */
  until?: number;
};

/** Un creneau de veille : des jours, des heures, et les mineurs concernes. */
export type IdleWindow = {
  id: string;
  label?: string;
  /** 0 = dimanche. Vide ou absent = tous les jours. */
  days?: number[];
  startHour: number;
  endHour: number;
  /** Vide ou absent = toute la flotte. */
  minerIds?: string[];
};

export type IdleSchedule = {
  enabled: boolean;
  windows: IdleWindow[];
};

export type MinerPowerConfig = {
  states?: Record<string, MinerPowerState>;
  schedule?: IdleSchedule;
  /** Veille selon la couleur Tempo du jour (France, EDF). Optionnel. */
  tempo?: TempoIdleConfig;
};

/**
 * Le creneau de veille actif pour ce mineur, s'il y en a un. Un creneau qui
 * passe minuit appartient au jour ou il a commence : le samedi 22 h → 6 h
 * couvre donc dimanche 0 h → 6 h, meme si dimanche n'est pas coche.
 */
export function activeIdleWindow(
  schedule: IdleSchedule | undefined,
  minerId: string,
  now = new Date(),
): IdleWindow | null {
  if (!schedule?.enabled) return null;
  const hour = now.getHours();
  const day = now.getDay();
  const yesterday = (day + 6) % 7;

  for (const window of schedule.windows || []) {
    if (window.minerIds?.length && !window.minerIds.includes(minerId)) continue;
    const onDay = (d: number) => !window.days?.length || window.days.includes(d);
    let inWindow: boolean;
    if (window.startHour === window.endHour) {
      inWindow = onDay(day);
    } else if (window.startHour < window.endHour) {
      inWindow = onDay(day) && hour >= window.startHour && hour < window.endHour;
    } else {
      inWindow = (onDay(day) && hour >= window.startHour) || (onDay(yesterday) && hour < window.endHour);
    }
    if (inWindow) return window;
  }
  return null;
}

/** Prochaine occurrence de l'heure locale `hour`, strictement apres `now`. */
function nextLocalHour(now: Date, hour: number): number {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime();
}

/**
 * Fin de la veille programmee en cours (creneau ou jour Tempo), ou null s'il
 * n'y en a pas. Borne une reprise manuelle : elle tient jusque-la.
 */
export function scheduledIdleEndsAt(
  power: MinerPowerConfig | undefined,
  minerId: string,
  now = new Date(),
  tempoIdle = false,
): number | null {
  const ends: number[] = [];
  const window = activeIdleWindow(power?.schedule, minerId, now);
  if (window) {
    ends.push(window.startHour === window.endHour
      ? now.getTime() + 24 * 60 * 60 * 1000
      : nextLocalHour(now, window.endHour));
  }
  // Une journee Tempo court de 6 h a 6 h.
  if (tempoIdle) ends.push(nextLocalHour(now, 6));
  return ends.length ? Math.max(...ends) : null;
}

/** Etat que ce mineur devrait avoir maintenant (voir l'ordre en tete de fichier). */
export function desiredMode(
  minerId: string,
  power: MinerPowerConfig | undefined,
  now = new Date(),
  tempoIdle = false,
): MinerPowerMode {
  const state = power?.states?.[minerId];
  if (state?.mode === 'stopped') return 'stopped';
  if (state?.mode === 'idle' && state.by === 'user') return 'idle';

  const scheduledIdle = tempoIdle || Boolean(activeIdleWindow(power?.schedule, minerId, now));
  if (!scheduledIdle) return 'mining';
  if (state?.mode === 'mining' && state.by === 'user' && state.until && now.getTime() < state.until) return 'mining';
  return 'idle';
}

/** Dernier etat reellement pousse, par mineur (anti-repetition entre polls). */
const lastApplied = new Map<string, MinerPowerMode>();

/**
 * Pousse frequence et tension dans le bon ordre : en montant, la tension
 * d'abord (on ne monte jamais l'horloge sans la marge de tension qui va avec) ;
 * en descendant, la frequence d'abord.
 */
async function push(miner: MinerNode, orgId: string, freqMHz: number, coreVoltageMV: number, direction: 'up' | 'down'): Promise<void> {
  const voltage = () => executeMinerAction({ miner, orgId, action: 'voltage', value: String(coreVoltageMV) });
  const frequency = () => executeMinerAction({ miner, orgId, action: 'frequency', value: String(freqMHz) });
  if (direction === 'up') {
    await voltage();
    await frequency();
  } else {
    await frequency();
    await voltage();
  }
}

export type PowerApplyResult = { ok: boolean; reason?: string };

/** Amene un mineur dans l'etat demande. */
export async function applyPowerMode(args: {
  miner: MinerNode;
  orgId: string;
  mode: MinerPowerMode;
  chipType?: string;
  /** Reglages memorises lors de la mise en veille, pour la reprise. */
  restore?: PowerRestorePoint;
  /**
   * Palier du planning d'overclock en vigueur. A la reprise, il l'emporte sur
   * les reglages d'avant la veille, qui ont pu perimer pendant la nuit.
   */
  ocTier?: OcTier;
}): Promise<PowerApplyResult> {
  const { miner, orgId, mode, chipType } = args;

  if (!isMinerActionSupported(miner, 'frequency') || !isMinerActionSupported(miner, 'voltage')) {
    return { ok: false, reason: 'unsupported' };
  }

  const chip = chipFamilyFor(miner, orgId, chipType);
  try {
    if (mode !== 'mining') {
      await push(miner, orgId, CHIP_FREQ_RANGE[chip].min, CHIP_MIN_VOLTAGE[chip], 'down');
      return { ok: true };
    }

    if (args.ocTier) {
      const outcome = await applyOverclock({ miner, orgId, tier: args.ocTier, chipType });
      return outcome.ok ? { ok: true } : { ok: false, reason: outcome.error };
    }

    // Les reglages d'avant la veille, ramenes dans la plage sure de la puce.
    // Sans eux, le palier Equilibre (proche de l'usine) : jamais le plancher,
    // qui laissait le mineur en veille tout en l'affichant reparti.
    const restored = args.restore ? clampToChip(chip, args.restore) : {};
    const balanced = resolveProfile(chip, 'balanced', miner.model);
    const target = restored.frequencyMHz && restored.coreVoltageMV
      ? { freqMHz: restored.frequencyMHz, coreVoltageMV: restored.coreVoltageMV }
      : { freqMHz: balanced.freqMHz, coreVoltageMV: balanced.coreVoltageMV };
    await push(miner, orgId, target.freqMHz, target.coreVoltageMV, 'up');
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

/**
 * Met la flotte en conformite avec les etats voulus. Appele sans `await`
 * depuis le poll de la flotte ; un echec sur une machine n'arrete pas les
 * autres.
 */
export async function enforceMinerPower(args: {
  orgId: string;
  power?: MinerPowerConfig;
  miners: MinerNode[];
  chipByMiner?: Record<string, string>;
  /** Reglages courants releves au poll, pour savoir quoi restaurer ensuite. */
  currentByMiner?: Record<string, PowerRestorePoint>;
  /** La couleur Tempo du jour impose-t-elle la veille ? */
  tempoIdle?: boolean;
  /** Palier du planning d'overclock en vigueur, a retrouver a la reprise. */
  ocTier?: OcTier;
  /** Persiste l'etat mis a jour (mode, horodatage, point de restauration). */
  persist?: (minerId: string, state: MinerPowerState) => Promise<void>;
}): Promise<void> {
  const now = new Date();
  for (const miner of args.miners) {
    const wanted = desiredMode(miner.id, args.power, now, args.tempoIdle);
    const key = `${args.orgId}:${miner.id}`;
    const stored = args.power?.states?.[miner.id];
    const known = lastApplied.get(key) ?? stored?.mode ?? 'mining';
    if (known === wanted) continue;

    // En descendant on retient les reglages du moment ; en remontant on rend
    // ceux qu'on avait retenus (ou le palier du planning).
    const restore = wanted === 'mining' ? stored?.restore : args.currentByMiner?.[miner.id];

    const outcome = await applyPowerMode({
      miner,
      orgId: args.orgId,
      mode: wanted,
      chipType: args.chipByMiner?.[miner.id],
      restore: wanted === 'mining' ? stored?.restore : undefined,
      ocTier: wanted === 'mining' ? args.ocTier : undefined,
    });
    if (!outcome.ok) continue;

    lastApplied.set(key, wanted);
    await args.persist?.(miner.id, {
      mode: wanted,
      since: Date.now(),
      by: 'schedule',
      restore: wanted === 'mining' ? undefined : restore,
    });

    await appendMinerEvent({
      ts: Date.now(),
      type: 'power-schedule',
      category: 'action',
      severity: 'info',
      minerId: miner.id,
      minerName: miner.name,
      message: wanted === 'mining' ? 'Scheduled resume' : 'Scheduled idle',
    }, args.orgId, {
      dedupeKey: `${miner.id}:power:${wanted}`,
      dedupeWindowMs: 60_000,
    });
  }
}

/** Oublie l'etat memorise d'un mineur (a l'ecriture manuelle d'un mode). */
export function forgetAppliedState(orgId: string, minerId: string): void {
  lastApplied.delete(`${orgId}:${minerId}`);
}
