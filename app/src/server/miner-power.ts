/**
 * Mise en veille et arret des mineurs, a la main ou selon un calendrier.
 *
 * AxeOS 2.15 et ses derives (ceux qui publient `miningPaused`) savent arreter
 * leur puce : POST /api/system/pause coupe sa tension et la tient en reset,
 * /api/system/resume la relance avec les reglages que garde le firmware. La
 * pause ne vit qu'en memoire du mineur : apres un redemarrage il mine de
 * nouveau, et le poll suivant le remet en pause.
 *
 * Les autres firmwares n'ont pas cette commande : la veille descend alors la
 * puce a sa frequence et a sa tension minimales. Le hashrate baisse d'environ
 * un quart et la consommation d'un tiers, sans arret ; le retour est immediat
 * puisqu'il n'y a ni redemarrage ni reecriture de la configuration de pool.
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

/** `pause` : puce arretee (AxeOS 2.15+) ; `slow` : frequence et tension au minimum. */
export type PowerMethod = 'pause' | 'slow';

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
  /** Reglages d'avant une veille ralentie, a restaurer a la reprise. */
  restore?: PowerRestorePoint;
  /** Comment dort le mineur : puce arretee (pause AxeOS) ou ralentie au minimum. */
  method?: PowerMethod;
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

export type PowerApplyResult = { ok: boolean; reason?: string; method?: PowerMethod };

/** Firmwares qui publient `miningPaused` sans avoir la route : ralentis a la place. */
const pauseMissing = new Set<string>();

/** Le firmware n'a pas la route (et non une panne passagere). */
const isMissingRoute = (error: unknown) => /^HTTP (404|405|501)\b/.test(error instanceof Error ? error.message : '');

/**
 * La pause est-elle possible : le mineur publie son etat de pause, il est joint
 * en direct (l'agent sur place ne connait pas ces commandes) et sa route n'a
 * pas deja manque.
 */
function canPause(miner: MinerNode, orgId: string, paused: boolean | undefined): boolean {
  return typeof paused === 'boolean'
    && miner.managedBy !== 'agent'
    && isMinerActionSupported(miner, 'pause')
    && !pauseMissing.has(`${orgId}:${miner.id}`);
}

/** Amene un mineur dans l'etat demande. */
export async function applyPowerMode(args: {
  miner: MinerNode;
  orgId: string;
  mode: MinerPowerMode;
  chipType?: string;
  /** Reglages memorises lors d'une veille ralentie, pour la reprise. */
  restore?: PowerRestorePoint;
  /**
   * Palier du planning d'overclock en vigueur. A la reprise, il l'emporte sur
   * les reglages d'avant la veille, qui ont pu perimer pendant la nuit.
   */
  ocTier?: OcTier;
  /** Etat de pause publie au dernier poll ; absent quand le firmware n'en a pas. */
  paused?: boolean;
  /** Comment le mineur a ete endormi, pour savoir comment le reveiller. */
  method?: PowerMethod;
}): Promise<PowerApplyResult> {
  const { miner, orgId, mode, chipType } = args;

  if (mode !== 'mining' && canPause(miner, orgId, args.paused)) {
    try {
      // Deja en pause (relance de l'application, double demande) : rien a envoyer.
      if (!args.paused) await executeMinerAction({ miner, orgId, action: 'pause' });
      return { ok: true, method: 'pause' };
    } catch (error) {
      if (!isMissingRoute(error)) return { ok: false, reason: (error as Error).message };
      // Le champ existe sans la route (firmware derive) : on le ralentit.
      pauseMissing.add(`${orgId}:${miner.id}`);
    }
  }

  if (!isMinerActionSupported(miner, 'frequency') || !isMinerActionSupported(miner, 'voltage')) {
    return { ok: false, reason: 'unsupported' };
  }

  const chip = chipFamilyFor(miner, orgId, chipType);
  try {
    if (mode !== 'mining') {
      await push(miner, orgId, CHIP_FREQ_RANGE[chip].min, CHIP_MIN_VOLTAGE[chip], 'down');
      return { ok: true, method: 'slow' };
    }

    // Reveil d'une pause : la puce repart avec les reglages que garde le firmware.
    const wasPaused = args.paused === true || args.method === 'pause';
    if (wasPaused && miner.managedBy !== 'agent' && isMinerActionSupported(miner, 'resume')) {
      try {
        await executeMinerAction({ miner, orgId, action: 'resume' });
      } catch (error) {
        if (!isMissingRoute(error)) throw error;
      }
    }

    if (args.ocTier) {
      const outcome = await applyOverclock({ miner, orgId, tier: args.ocTier, chipType });
      return outcome.ok ? { ok: true } : { ok: false, reason: outcome.error };
    }

    // Les reglages d'avant une veille ralentie, ramenes dans la plage sure de
    // la puce. Sans eux, apres une veille ralentie, le palier Equilibre (proche
    // de l'usine) : jamais le plancher, qui laissait le mineur en veille tout en
    // l'affichant reparti. Apres une pause, le firmware a deja tout rendu.
    const restored = args.restore ? clampToChip(chip, args.restore) : {};
    if (restored.frequencyMHz && restored.coreVoltageMV) {
      await push(miner, orgId, restored.frequencyMHz, restored.coreVoltageMV, 'up');
    } else if (!wasPaused) {
      const balanced = resolveProfile(chip, 'balanced', miner.model);
      await push(miner, orgId, balanced.freqMHz, balanced.coreVoltageMV, 'up');
    }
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
  /** Etat de pause publie par chaque mineur (AxeOS 2.15+) ; absent sans pause. */
  pausedByMiner?: Record<string, boolean | undefined>;
  /** Persiste l'etat mis a jour (mode, horodatage, point de restauration). */
  persist?: (minerId: string, state: MinerPowerState) => Promise<void>;
}): Promise<void> {
  const now = new Date();
  for (const miner of args.miners) {
    const wanted = desiredMode(miner.id, args.power, now, args.tempoIdle);
    const key = `${args.orgId}:${miner.id}`;
    const stored = args.power?.states?.[miner.id];
    const known = lastApplied.get(key) ?? stored?.mode ?? 'mining';
    const paused = args.pausedByMiner?.[miner.id];
    // Un mineur qui sait s'arreter dit lui-meme s'il dort : apres une coupure
    // de courant ou un redemarrage, il mine de nouveau. Une pause decidee sur
    // le mineur lui-meme, elle, n'est pas levee d'ici.
    const woke = wanted !== 'mining' && paused === false && canPause(miner, args.orgId, paused);
    if (known === wanted && !woke) continue;

    const outcome = await applyPowerMode({
      miner,
      orgId: args.orgId,
      mode: wanted,
      chipType: args.chipByMiner?.[miner.id],
      restore: wanted === 'mining' ? stored?.restore : undefined,
      ocTier: wanted === 'mining' ? args.ocTier : undefined,
      paused,
      method: stored?.method,
    });
    if (!outcome.ok) continue;
    lastApplied.set(key, wanted);

    if (known === wanted) {
      // Remis en pause : l'etat voulu ne change pas (ni qui l'a decide, ni depuis quand).
      if (stored) await args.persist?.(miner.id, { ...stored, method: outcome.method ?? stored.method });
      const restarted = stored?.method === 'pause';
      await appendMinerEvent({
        ts: Date.now(),
        type: 'power-repause',
        category: 'action',
        severity: 'info',
        minerId: miner.id,
        minerName: miner.name,
        message: restarted
          ? 'Paused again: the miner had restarted and was mining.'
          : 'Chip stopped: the idle now uses the AxeOS pause (it was only slowed down).',
        metadata: {
          messageFr: restarted
            ? 'Remis en pause : le mineur avait redémarré et minait de nouveau.'
            : 'Puce arrêtée : la veille passe à la pause d’AxeOS (elle n’était que ralentie).',
        },
      }, args.orgId, {
        dedupeKey: `${miner.id}:power:repause`,
        dedupeWindowMs: 60_000,
      });
      continue;
    }

    // En descendant au minimum, on retient les reglages du moment (une pause
    // n'y touche pas) ; en remontant, on rend ceux qu'on avait retenus.
    const restore = wanted === 'mining'
      ? undefined
      : outcome.method === 'slow' ? args.currentByMiner?.[miner.id] : stored?.restore;
    await args.persist?.(miner.id, {
      mode: wanted,
      since: Date.now(),
      by: 'schedule',
      restore,
      method: wanted === 'mining' ? undefined : outcome.method,
    });

    await appendMinerEvent({
      ts: Date.now(),
      type: 'power-schedule',
      category: 'action',
      severity: 'info',
      minerId: miner.id,
      minerName: miner.name,
      message: wanted === 'mining' ? 'Scheduled resume' : 'Scheduled idle',
      metadata: wanted === 'mining' || !outcome.method ? undefined : { method: outcome.method },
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
