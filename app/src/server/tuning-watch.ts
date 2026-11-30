/**
 * Filet après un réglage : retour automatique aux valeurs d'avant, et bilan.
 *
 * Le filet thermique (overclock-guard) ne voit que la température. Or un
 * mauvais réglage se manifeste le plus souvent autrement : le mineur ne répond
 * plus, ou ses puces accumulent les erreurs. Pendant le quart d'heure qui suit
 * un réglage appliqué depuis la page Réglages, le poll de la flotte surveille
 * donc aussi ces deux signes :
 *
 *   - erreurs de puce à 10 % ou plus pendant 3 minutes : retour aux valeurs
 *     d'avant, tout de suite ;
 *   - mineur injoignable pendant 2 minutes : on ne peut rien lui envoyer, on
 *     prévient, et les valeurs d'avant sont remises dès qu'il répond de
 *     nouveau (dans les 24 heures).
 *
 * Si le réglage tient, la surveillance se termine par un bilan avant / après
 * (hashrate, consommation, erreurs) inscrit au journal du mineur.
 *
 * Le retour passe par `revertBatch` : mêmes bornes matérielles qu'une
 * annulation à la main, et refus si un autre réglage est passé entre-temps.
 * La décision elle-même est dans lib/tuning-judge, sans effet extérieur.
 *
 * La surveillance vit en mémoire : un redémarrage du serveur l'oublie.
 */
import type { AlertSettings, MinerNode } from '@/server/miner-config';
import {
  judgeTuningWatch,
  openTuningWatch,
  type TuningMeasure,
  type TuningWatch,
  type TuningWatchState,
} from '@/lib/tuning-judge';
import { warnFailure } from '@/server/log';
import { appendMinerEvent } from '@/server/event-history';
import { appendAlertEvent } from '@/server/alert-history';
import { sendAlert } from '@/server/alerts';
import { revertBatch } from '@/server/overclock-undo';
import { loadState, saveState } from '@/server/state-file';

export type { TuningWatchState };

// Conservees d'un redemarrage a l'autre : un mineur tombe apres un reglage
// retrouve ses valeurs meme si le serveur a redemarre entre-temps.
const watches = new Map<string, TuningWatch>(loadState<Array<[string, TuningWatch]>>('tuning-watch', 24 * 3_600_000) ?? []);
const persist = () => saveState('tuning-watch', [...watches]);
const key = (orgId: string, minerId: string) => `${orgId}:${minerId}`;

/** Ouvre la surveillance d'un mineur dont le réglage vient de changer. */
export function watchTuning(orgId: string, minerId: string, args: {
  batch: string;
  labelFr: string;
  labelEn: string;
  rebootsOnChange?: boolean;
  baseline?: TuningMeasure;
}): void {
  watches.set(key(orgId, minerId), openTuningWatch(args, Date.now()));
  persist();
}

/** Ferme la surveillance : réglage annulé à la main, ou remplacé. */
export function clearTuningWatch(orgId: string, minerId: string): void {
  watches.delete(key(orgId, minerId));
  persist();
}

async function announce(args: {
  orgId: string;
  miner: MinerNode;
  alerts: AlertSettings;
  severity: 'info' | 'warning' | 'critical';
  messageFr: string;
  messageEn: string;
  /** Journal seulement : ni Discord, ni Telegram. */
  quiet?: boolean;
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
  if (!args.quiet) await sendAlert(message, alerts);
}

/** « 1.17 → 0.91 TH/s », ou null si l'une des deux mesures manque. */
function change(before: number | undefined, after: number | undefined, digits: number, unit: string): string | null {
  if (before === undefined || after === undefined || !Number.isFinite(before) || !Number.isFinite(after)) return null;
  return `${before.toFixed(digits)} → ${after.toFixed(digits)} ${unit}`;
}

/** Bilan avant / après d'un réglage qui a tenu. */
function summaryOf(watch: TuningWatch, state: TuningWatchState): { fr: string; en: string } | null {
  const before = watch.baseline;
  if (!before) return null;
  const hash = change(before.hashrateTHs, state.hashrateTHs, 2, 'TH/s');
  const power = change(before.powerW, state.powerW, 0, 'W');
  const errors = change(before.errorRatePct, state.errorRatePct, 1, '%');
  const jth = (m: TuningMeasure) => (m.hashrateTHs && m.powerW ? m.powerW / m.hashrateTHs : undefined);
  const efficiency = change(jth(before), jth(state), 1, 'J/TH');
  const partsFr = [hash && `hashrate ${hash}`, power && `consommation ${power}`, efficiency && `efficacité ${efficiency}`, errors && `erreurs de puce ${errors}`].filter(Boolean);
  const partsEn = [hash && `hashrate ${hash}`, power && `power ${power}`, efficiency && `efficiency ${efficiency}`, errors && `chip errors ${errors}`].filter(Boolean);
  if (!partsFr.length) return null;
  return {
    fr: `📋 ${watch.labelFr} : bilan après un quart d’heure. ${partsFr.join(', ')}.`,
    en: `📋 ${watch.labelEn}: summary after fifteen minutes. ${partsEn.join(', ')}.`,
  };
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
      if (verdict.action === 'summary') {
        watches.delete(k);
        const summary = summaryOf(watch, state);
        if (summary) {
          await announce({ orgId, miner, alerts, severity: 'info', messageFr: `${miner.name} · ${summary.fr}`, messageEn: `${miner.name} · ${summary.en}`, quiet: true });
        }
        continue;
      }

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
  persist();
}
