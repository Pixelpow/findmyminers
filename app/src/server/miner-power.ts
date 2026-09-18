/**
 * Mise en veille et arret des mineurs, a la main ou selon un calendrier.
 *
 * AxeOS n'expose aucune commande « arrete de miner ». La veille consiste donc
 * a descendre la puce a sa frequence et a sa tension minimales : le hashrate
 * s'effondre, la consommation avec lui, et le retour est immediat puisqu'il
 * n'y a ni redemarrage ni reecriture de la configuration de pool.
 *
 * Deux etats distincts, et la distinction compte :
 *   - `idle` est temporaire et appartient au calendrier. Il se leve tout seul
 *     a la fin de son creneau.
 *   - `stopped` est une decision de l'utilisateur. Aucun creneau ne le leve ;
 *     seul l'utilisateur le reprend.
 *
 * L'application se declenche depuis le poll fleet, comme le planificateur
 * d'overclock : pas de cron separe, donc active navigateur ferme tant que le
 * serveur tourne.
 */
import type { MinerNode } from '@/server/miner-config';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';
import { CHIP_FREQ_RANGE, CHIP_MIN_VOLTAGE, detectChipFamily } from '@/lib/overclock';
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
  /** Reglages d'avant la veille, a restaurer telles quelles a la reprise. */
  restore?: PowerRestorePoint;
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

/** Une heure tombe-t-elle dans le creneau, minuit traverse compris ? */
function hourInWindow(window: IdleWindow, hour: number): boolean {
  if (window.startHour === window.endHour) return true;
  return window.startHour < window.endHour
    ? hour >= window.startHour && hour < window.endHour
    : hour >= window.startHour || hour < window.endHour;
}

/** Le creneau de veille actif pour ce mineur, s'il y en a un. */
export function activeIdleWindow(
  schedule: IdleSchedule | undefined,
  minerId: string,
  now = new Date(),
): IdleWindow | null {
  if (!schedule?.enabled) return null;
  const hour = now.getHours();
  const day = now.getDay();

  for (const window of schedule.windows || []) {
    if (window.days?.length && !window.days.includes(day)) continue;
    if (window.minerIds?.length && !window.minerIds.includes(minerId)) continue;
    if (hourInWindow(window, hour)) return window;
  }
  return null;
}

/**
 * Etat que ce mineur devrait avoir maintenant.
 *
 * Un arret decide a la main l'emporte sur tout : c'est une consigne, pas une
 * suggestion, et un creneau qui la leverait serait une mauvaise surprise.
 */
export function desiredMode(
  minerId: string,
  power: MinerPowerConfig | undefined,
  now = new Date(),
  tempoIdle = false,
): MinerPowerMode {
  const state = power?.states?.[minerId];
  if (state?.mode === 'stopped') return 'stopped';
  if (tempoIdle) return 'idle';
  return activeIdleWindow(power?.schedule, minerId, now) ? 'idle' : 'mining';
}

/** Dernier etat reellement pousse, par mineur (anti-repetition entre polls). */
const lastApplied = new Map<string, MinerPowerMode>();

/** Le minimum supporte par la puce de ce mineur. */
function floorFor(miner: MinerNode, chipType?: string): { freqMHz: number; coreVoltageMV: number } {
  const chip = detectChipFamily({ chipType, model: miner.model });
  return { freqMHz: CHIP_FREQ_RANGE[chip].min, coreVoltageMV: CHIP_MIN_VOLTAGE[chip] };
}

async function push(miner: MinerNode, orgId: string, freqMHz: number, coreVoltageMV: number): Promise<void> {
  // Tension d'abord, puis frequence : on ne monte jamais la frequence avant
  // d'avoir la marge de tension qui va avec.
  await executeMinerAction({ miner, orgId, action: 'voltage', value: String(coreVoltageMV) });
  await executeMinerAction({ miner, orgId, action: 'frequency', value: String(freqMHz) });
}

export type PowerApplyResult = { ok: boolean; reason?: string };

/**
 * Amene un mineur dans l'etat demande, et rend le point de restauration a
 * memoriser (ou `null` quand il n'y a rien a retenir).
 */
export async function applyPowerMode(args: {
  miner: MinerNode;
  orgId: string;
  mode: MinerPowerMode;
  chipType?: string;
  /** Reglages courants, releves avant la mise en veille. */
  current?: PowerRestorePoint;
  /** Reglages memorises lors de la mise en veille, pour la reprise. */
  restore?: PowerRestorePoint;
}): Promise<PowerApplyResult> {
  const { miner, orgId, mode, chipType } = args;

  if (!isMinerActionSupported(miner, 'frequency') || !isMinerActionSupported(miner, 'voltage')) {
    return { ok: false, reason: 'unsupported' };
  }

  try {
    if (mode === 'mining') {
      const floor = floorFor(miner, chipType);
      const freqMHz = args.restore?.frequencyMHz ?? floor.freqMHz;
      const coreVoltageMV = args.restore?.coreVoltageMV ?? floor.coreVoltageMV;
      await push(miner, orgId, freqMHz, coreVoltageMV);
    } else {
      const floor = floorFor(miner, chipType);
      await push(miner, orgId, floor.freqMHz, floor.coreVoltageMV);
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

/**
 * Met la flotte en conformite avec les etats voulus. Appele sans `await`
 * depuis le poll fleet ; un echec sur une machine n'arrete pas les autres.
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
  /** Persiste l'etat mis a jour (mode, horodatage, point de restauration). */
  persist?: (minerId: string, state: MinerPowerState) => Promise<void>;
}): Promise<void> {
  for (const miner of args.miners) {
    const wanted = desiredMode(miner.id, args.power, new Date(), args.tempoIdle);
    const key = `${args.orgId}:${miner.id}`;
    const known = lastApplied.get(key) ?? args.power?.states?.[miner.id]?.mode ?? 'mining';
    if (known === wanted) continue;

    const stored = args.power?.states?.[miner.id];
    // En descendant on retient les reglages du moment ; en remontant on rend
    // ceux qu'on avait retenus.
    const restore = wanted === 'mining' ? stored?.restore : args.currentByMiner?.[miner.id];

    const outcome = await applyPowerMode({
      miner,
      orgId: args.orgId,
      mode: wanted,
      chipType: args.chipByMiner?.[miner.id],
      restore: wanted === 'mining' ? stored?.restore : undefined,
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
