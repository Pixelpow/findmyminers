/**
 * Partages refuses par le pool, par mineur : les rejetes, et les perimes
 * (« stale » : arrives apres que le pool a change de travail). Les compteurs
 * courent depuis le demarrage du mineur. Partage par le tableau de bord et la
 * fiche mineur : memes chiffres, memes seuils.
 *
 * Les firmwares cgminer (Antminer, Whatsminer) et ThorOS comptent les perimes a
 * part. AxeOS les range dans ses rejets, mais en donne les raisons (« Job not
 * found »…) : c'est par elles qu'on les retrouve.
 */
import type { ChipReport } from '@/lib/chip-health';
import { num } from '@/lib/format';

/** A partir de 2 %, a surveiller ; de 5 %, quelque chose cloche (pool, reseau, reglage). */
export const REJECT_WARN_PCT = 2;
export const REJECT_ALERT_PCT = 5;

/** Raisons de rejet qui disent qu'un partage est arrive trop tard. */
const STALE_REASON = /stale|job not found|unknown job|invalid job|expired|old job/i;

export function isStaleReason(message: string): boolean {
  return STALE_REASON.test(message);
}

export type ShareStats = {
  accepted: number;
  /** Rejetes pour une autre raison que le retard. */
  rejected: number;
  /** Perimes (stale). */
  stale: number;
  /** Rejetes et perimes. */
  refused: number;
  /** Part des partages refuses, en %, ou null sans aucun partage. */
  pct: number | null;
};

export function shareStats(
  counts: { accepted?: number; rejected?: number; stale?: number } | null | undefined,
  rejectReasons?: ChipReport['rejectReasons'],
): ShareStats {
  const accepted = Math.max(0, counts?.accepted ?? 0);
  let rejected = Math.max(0, counts?.rejected ?? 0);
  let stale = Math.max(0, counts?.stale ?? 0);
  if (!stale && rejectReasons?.length) {
    const late = rejectReasons.filter((reason) => isStaleReason(reason.message)).reduce((sum, reason) => sum + reason.count, 0);
    stale = Math.min(late, rejected);
    rejected -= stale;
  }
  const refused = rejected + stale;
  const total = accepted + refused;
  return { accepted, rejected, stale, refused, pct: total > 0 ? (refused / total) * 100 : null };
}

/** D'apres la valeur affichee (au dixieme) : « 2.0 % » ne reste pas neutre. */
export function rejectTone(pct: number | null): 'ok' | 'warn' | 'bad' {
  const shown = pct === null ? null : Math.round(pct * 10) / 10;
  if (shown === null || shown < REJECT_WARN_PCT) return 'ok';
  return shown < REJECT_ALERT_PCT ? 'warn' : 'bad';
}

/**
 * « 0.4 % » ; « < 0.1 % » plutot qu'un zero trompeur quand il y a des refus.
 * Espaces insecables : le libelle ne se coupe pas en fin de ligne.
 */
export function rejectPctLabel(stats: ShareStats, t: (fr: string, en: string) => string): string {
  if (stats.pct === null) return '—';
  const value = stats.refused === 0 ? '0' : stats.pct < 0.1 ? '< 0.1' : num(stats.pct, 1);
  return t(`${value} %`, `${value}%`);
}
