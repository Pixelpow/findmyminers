/**
 * Decision du filet de reglage (server/tuning-watch), sans aucun effet
 * exterieur : c'est la partie que les tests verifient.
 */
import { ERROR_RATE_ALERT_PCT } from './chip-health';

/** Duree de surveillance apres un reglage. */
export const TUNING_WATCH_MS = 15 * 60_000;
/** Le temps que le reglage prenne effet avant de juger (ThorOS redemarre). */
export const GRACE_MS = 90_000;
export const GRACE_REBOOT_MS = 4 * 60_000;
/** Injoignable aussi longtemps : ce n'est plus un redemarrage. */
export const OFFLINE_CONFIRM_MS = 2 * 60_000;
/** Erreurs au-dessus du seuil aussi longtemps : ce n'est plus un pic. */
export const ERRORS_CONFIRM_MS = 3 * 60_000;
/** Delai laisse a un mineur tombe pour revenir et retrouver ses valeurs. */
export const PENDING_REVERT_MS = 24 * 3_600_000;

/** Ce que l'on mesure d'un mineur, avant puis apres son reglage. */
export type TuningMeasure = { hashrateTHs?: number; powerW?: number; errorRatePct?: number };

export type TuningWatch = {
  batch: string;
  /** Nom du reglage (« Eco », « manuel »…), pour les messages. */
  labelFr: string;
  labelEn: string;
  graceUntil: number;
  until: number;
  /** Mesure relevee juste avant le reglage, pour le bilan avant / apres. */
  baseline?: TuningMeasure;
  offlineSince?: number;
  errorsSince?: number;
  /** Tombe apres le reglage : valeurs d'avant a remettre des son retour. */
  pendingRevert?: boolean;
};

export type TuningWatchState = { online: boolean } & TuningMeasure;

export type TuningVerdict =
  | { action: 'none' }
  /** Mineur tombe, jamais revenu dans les 24 h : on abandonne. */
  | { action: 'expire' }
  /** Fin normale de la surveillance : le reglage tient, on en fait le bilan. */
  | { action: 'summary' }
  | { action: 'announce-offline' }
  | { action: 'revert'; reason: 'errors' | 'back-online'; errorRatePct?: number };

/** Ouvre une surveillance a l'instant `now`. */
export function openTuningWatch(args: {
  batch: string;
  labelFr: string;
  labelEn: string;
  rebootsOnChange?: boolean;
  baseline?: TuningMeasure;
}, now: number): TuningWatch {
  const grace = args.rebootsOnChange ? GRACE_REBOOT_MS : GRACE_MS;
  return {
    batch: args.batch,
    labelFr: args.labelFr,
    labelEn: args.labelEn,
    baseline: args.baseline,
    graceUntil: now + grace,
    until: now + grace + TUNING_WATCH_MS,
  };
}

/**
 * Decision pour un mineur surveille, a l'instant `now`. Ne met a jour que la
 * surveillance passee en argument.
 */
export function judgeTuningWatch(watch: TuningWatch, state: TuningWatchState, now: number): TuningVerdict {
  if (watch.pendingRevert) {
    if (state.online) return { action: 'revert', reason: 'back-online' };
    return now > watch.until ? { action: 'expire' } : { action: 'none' };
  }
  if (now > watch.until) return state.online ? { action: 'summary' } : { action: 'expire' };
  if (now < watch.graceUntil) return { action: 'none' };

  if (!state.online) {
    watch.errorsSince = undefined;
    watch.offlineSince ??= now;
    if (now - watch.offlineSince < OFFLINE_CONFIRM_MS) return { action: 'none' };
    watch.pendingRevert = true;
    watch.until = now + PENDING_REVERT_MS;
    return { action: 'announce-offline' };
  }

  watch.offlineSince = undefined;
  const pct = state.errorRatePct;
  if (pct === undefined || !Number.isFinite(pct) || pct < ERROR_RATE_ALERT_PCT) {
    watch.errorsSince = undefined;
    return { action: 'none' };
  }
  watch.errorsSince ??= now;
  if (now - watch.errorsSince < ERRORS_CONFIRM_MS) return { action: 'none' };
  return { action: 'revert', reason: 'errors', errorRatePct: pct };
}
