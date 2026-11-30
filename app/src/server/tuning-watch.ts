/**
 * Filet après un réglage : retour automatique aux valeurs d'avant.
 *
 * Le filet thermique (overclock-guard) ne voit que la température. Or un
 * mauvais réglage se manifeste le plus souvent autrement : le mineur ne répond
 * plus, ou ses puces accumulent les erreurs. Pendant le quart d'heure qui suit
 * un réglage appliqué depuis la page Overclock, le poll de la flotte surveille
 * donc aussi ces deux signes :
 *
 *   - erreurs de puce à 10 % ou plus pendant 3 minutes : retour aux valeurs
 *     d'avant, tout de suite ;
 *   - mineur injoignable pendant 2 minutes : on ne peut rien lui envoyer, on
 *     prévient, et les valeurs d'avant sont remises dès qu'il répond de
 *     nouveau (dans les 24 heures).
 *
 * Le retour passe par `revertBatch` : mêmes bornes matérielles qu'une
 * annulation à la main, et refus si un autre réglage est passé entre-temps.
 *
 * La surveillance vit en mémoire : un redémarrage du serveur l'oublie.
 */
import type { AlertSettings, MinerNode } from '@/server/miner-config';
import { ERROR_RATE_ALERT_PCT } from '@/lib/chip-health';
import { warnFailure } from '@/server/log';
import { appendMinerEvent } from '@/server/event-history';
import { appendAlertEvent } from '@/server/alert-history';
import { sendAlert } from '@/server/alerts';
import { revertBatch } from '@/server/overclock-undo';

/** Durée de surveillance après un réglage. */
export const TUNING_WATCH_MS = 15 * 60_000;
/** Le temps que le réglage prenne effet avant de juger (ThorOS redémarre). */
const GRACE_MS = 90_000;
const GRACE_REBOOT_MS = 4 * 60_000;
/** Injoignable aussi longtemps : ce n'est plus un redémarrage. */
const OFFLINE_CONFIRM_MS = 2 * 60_000;
/** Erreurs au-dessus du seuil aussi longtemps : ce n'est plus un pic. */
const ERRORS_CONFIRM_MS = 3 * 60_000;
/** Délai laissé à un mineur tombé pour revenir et retrouver ses valeurs. */
const PENDING_REVERT_MS = 24 * 3_600_000;

export type TuningWatch = {
  batch: string;
  /** Nom du réglage (« Éco », « manuel »…), pour les messages. */
  labelFr: string;
  labelEn: string;
  graceUntil: number;
  until: number;
  offlineSince?: number;
  errorsSince?: number;
  /** Tombé après le réglage : valeurs d'avant à remettre dès son retour. */
  pendingRevert?: boolean;
};

const watches = new Map<string, TuningWatch>();
const key = (orgId: string, minerId: string) => `${orgId}:${minerId}`;

/** Ouvre la surveillance d'un mineur dont le réglage vient de changer. */
export function watchTuning(orgId: string, minerId: string, args: {
  batch: string;
  labelFr: string;
  labelEn: string;
  rebootsOnChange?: boolean;
}): void {
  const now = Date.now();
  const grace = args.rebootsOnChange ? GRACE_REBOOT_MS : GRACE_MS;
  watches.set(key(orgId, minerId), {
    batch: args.batch,
    labelFr: args.labelFr,
    labelEn: args.labelEn,
    graceUntil: now + grace,
    until: now + grace + TUNING_WATCH_MS,
  });
}

/** Ferme la surveillance : réglage annulé à la main, ou remplacé. */
export function clearTuningWatch(orgId: string, minerId: string): void {
  watches.delete(key(orgId, minerId));
}

export type TuningWatchState = { online: boolean; errorRatePct?: number };

export type TuningVerdict =
  | { action: 'none' }
  | { action: 'expire' }
  | { action: 'announce-offline' }
  | { action: 'revert'; reason: 'errors' | 'back-online'; errorRatePct?: number };

/**
 * Décision pour un mineur surveillé, à l'instant `now`. Sans effet extérieur
 * (elle ne met à jour que la surveillance passée en argument).
 */
export function judgeTuningWatch(watch: TuningWatch, state: TuningWatchState, now: number): TuningVerdict {
  if (watch.pendingRevert) {
    if (state.online) return { action: 'revert', reason: 'back-online' };
    return now > watch.until ? { action: 'expire' } : { action: 'none' };
  }
  if (now > watch.until) return { action: 'expire' };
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

async function announce(args: {
  orgId: string;
  miner: MinerNode;
  alerts: AlertSettings;
  severity: 'warning' | 'critical';
  messageFr: string;
  messageEn: string;
}): Promise<void> {
  const { orgId, miner, alerts, severity, messageFr, messageEn } = args;
  const message = alerts.language === 'fr' ? messageFr : messageEn;
  const ts = Date.now();
  await appendMinerEvent({
    ts,
    type: 'tuning-watch',
    category: 'action',
    severity,
    minerId: miner.id,
    minerName: miner.name,
    message: messageEn,
    metadata: { messageFr },
  }, orgId);
  await appendAlertEvent({ ts, type: 'maintenance', minerId: miner.id, minerName: miner.name, message }, orgId);
  await sendAlert(message, alerts);
}

/**
 * Appelé depuis le poll de la flotte, sans await. Remet à ses valeurs d'avant
 * tout mineur surveillé qui est tombé ou dont les puces décrochent.
 */
export async function enforceTuningWatch(args: {
  orgId: string;
  miners: MinerNode[];
  stateByMiner: Record<string, TuningWatchState | undefined>;
  alerts: AlertSettings;
}): Promise<void> {
  const { orgId, miners, alerts } = args;
  for (const miner of miners) {
    const k = key(orgId, miner.id);
    const watch = watches.get(k);
    const state = args.stateByMiner[miner.id];
    if (!watch || !state) continue;

    const verdict = judgeTuningWatch(watch, state, Date.now());
    if (verdict.action === 'none') continue;
    if (verdict.action === 'expire') {
      watches.delete(k);
      continue;
    }

    try {
      if (verdict.action === 'announce-offline') {
        await announce({
          orgId,
          miner,
          alerts,
          severity: 'critical',
          messageFr: `🛡️ ${miner.name} ne répond plus depuis le réglage ${watch.labelFr}. Ses valeurs d’avant seront remises dès qu’il répondra de nouveau. S’il ne revient pas seul, coupe puis rétablis son alimentation.`,
          messageEn: `🛡️ ${miner.name} stopped responding after the ${watch.labelEn} tuning. Its previous values will be restored as soon as it responds again. If it does not come back by itself, power-cycle it.`,
        });
        continue;
      }

      // On retire la surveillance avant d'agir : un poll concurrent ne doit
      // pas relancer le même retour.
      watches.delete(k);
      const results = await revertBatch(orgId, watch.batch, miners, [miner.id]);
      const result = results?.[0];
      const ok = Boolean(result?.ok);
      const applied = result?.applied ? ` (${result.applied})` : '';
      const why = verdict.reason === 'errors'
        ? {
            fr: `${verdict.errorRatePct?.toFixed(1)} % d’erreurs de puce après le réglage ${watch.labelFr}`,
            en: `${verdict.errorRatePct?.toFixed(1)}% chip errors after the ${watch.labelEn} tuning`,
          }
        : {
            fr: `tombé après le réglage ${watch.labelFr}, il répond de nouveau`,
            en: `it went down after the ${watch.labelEn} tuning and is responding again`,
          };
      const failure = result?.error || 'réglage introuvable.';
      await announce({
        orgId,
        miner,
        alerts,
        severity: ok ? 'warning' : 'critical',
        messageFr: ok
          ? `🛡️ ${miner.name} : ${why.fr}. Retour automatique aux valeurs d’avant${applied}.`
          : `🛡️ ${miner.name} : ${why.fr}, mais le retour aux valeurs d’avant a échoué : ${failure} Vérifie-le maintenant.`,
        messageEn: ok
          ? `🛡️ ${miner.name}: ${why.en}. Previous values restored automatically${applied}.`
          : `🛡️ ${miner.name}: ${why.en}, but restoring the previous values failed: ${failure} Check it now.`,
      });
    } catch (error) {
      // Le filet ne doit jamais faire tomber le poll, mais son échec se voit.
      warnFailure('filet de réglage', `${miner.name} : retour aux valeurs d’avant`)(error);
    }
  }
}
