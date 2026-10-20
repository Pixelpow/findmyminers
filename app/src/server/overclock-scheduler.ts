/**
 * Planificateur d'overclock cote serveur.
 *
 * L'application est declenchee depuis le poll de la flotte, que la boucle
 * serveur lance meme navigateur ferme. On suit le palier applique MINEUR PAR
 * MINEUR : un mineur hors ligne ou en echec au changement de palier est
 * rattrape aux polls suivants, et un mineur ajoute en cours de creneau recoit
 * le palier en vigueur.
 */
import type { MinerNode, OcSchedule, OcTier } from '@/server/miner-config';
import { applyOverclock } from '@/server/overclock-apply';
import { watchOverclock } from '@/server/overclock-guard';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';
import { logWarning, warnFailure } from '@/server/log';
import { TIER_META } from '@/lib/overclock';

export type ActiveTier = {
  tier: OcTier;
  label: string;
  fanPercent?: number;
  source: 'window' | 'default';
};

/** Palier actuellement actif selon l'heure/le jour (null si planning désactivé). */
export function activeTierForSchedule(schedule: OcSchedule | undefined, now = new Date()): ActiveTier | null {
  if (!schedule?.enabled) return null;
  const hour = now.getHours();
  const day = now.getDay(); // 0 = dimanche
  // Un creneau qui passe minuit appartient au jour ou il a commence : le
  // samedi 22 h → 6 h couvre donc dimanche 0 h → 6 h.
  const yesterday = (day + 6) % 7;

  for (const w of schedule.windows || []) {
    const everyDay = !w.days || w.days.length === 0;
    let inWindow: boolean;
    if (w.startHour === w.endHour) {
      inWindow = everyDay || w.days.includes(day); // créneau couvrant 24 h
    } else if (w.startHour < w.endHour) {
      inWindow = (everyDay || w.days.includes(day)) && hour >= w.startHour && hour < w.endHour;
    } else {
      inWindow = ((everyDay || w.days.includes(day)) && hour >= w.startHour)
        || ((everyDay || w.days.includes(yesterday)) && hour < w.endHour);
    }
    if (inWindow) {
      return {
        tier: w.tier,
        label: w.label || TIER_META[w.tier].label,
        fanPercent: w.fanPercent,
        source: 'window',
      };
    }
  }

  return { tier: schedule.defaultTier, label: 'Hors créneau', source: 'default' };
}

const signatureOf = (active: ActiveTier) => `${active.tier}|${active.fanPercent ?? ''}`;
const forcesFan = (signature: string) => signature.split('|')[1] !== '';

/** Signature du palier applique, par mineur (`org:mineur`). */
const appliedByMiner = new Map<string, string>();
/** Dernier echec par mineur : on reessaie, mais pas a chaque poll. */
const failedAtByMiner = new Map<string, number>();
const RETRY_AFTER_FAILURE_MS = 2 * 60_000;
/** Une seule application en cours par organisation. */
const running = new Set<string>();

/**
 * Applique le palier actif aux mineurs qui ne l'ont pas encore. Concu pour
 * etre appele sans `await` depuis le poll de la flotte.
 */
export async function enforceOcSchedule(args: {
  orgId: string;
  schedule?: OcSchedule;
  miners: MinerNode[];
  chipByMiner?: Record<string, string>;
  /** Un mineur en veille ou arrete garde sa consigne : le planning ne le reveille pas. */
  isMining?: (minerId: string) => boolean;
}): Promise<void> {
  const active = activeTierForSchedule(args.schedule);
  if (!active || running.has(args.orgId)) return;
  running.add(args.orgId);

  const signature = signatureOf(active);
  const scheduleForcesFan = (args.schedule?.windows || []).some((w) => typeof w.fanPercent === 'number');

  try {
    for (const miner of args.miners) {
      if (args.isMining && !args.isMining(miner.id)) continue;
      const key = `${args.orgId}:${miner.id}`;
      const previous = appliedByMiner.get(key);
      if (previous === signature) continue;
      if (Date.now() - (failedAtByMiner.get(key) ?? 0) < RETRY_AFTER_FAILURE_MS) continue;

      try {
        const outcome = await applyOverclock({
          miner,
          orgId: args.orgId,
          tier: active.tier,
          fanPercent: active.fanPercent,
          chipType: args.chipByMiner?.[miner.id],
        });
        if (!outcome.ok) {
          failedAtByMiner.set(key, Date.now());
          logWarning(`[planning] ${miner.name} : palier ${TIER_META[active.tier].label} non appliqué : ${outcome.error || 'refusé par le mineur'}`);
          continue;
        }

        // Fin d'un creneau qui forcait la ventilation : on rend la main a la
        // regulation automatique, sinon le ventilateur restait fige. Apres un
        // redemarrage du serveur on ignore ce qui precedait : si un creneau du
        // planning force la ventilation, on la rend par prudence.
        const hadForcedFan = previous === undefined ? scheduleForcesFan : forcesFan(previous);
        if (active.fanPercent === undefined && hadForcedFan && isMinerActionSupported(miner, 'smart-speed')) {
          await executeMinerAction({ miner, orgId: args.orgId, action: 'smart-speed', value: '1' })
            .catch(warnFailure('planning', `${miner.name} : retour du ventilateur en automatique`));
        }

        appliedByMiner.set(key, signature);
        failedAtByMiner.delete(key);
        watchOverclock(args.orgId, miner.id, active.tier);
        await appendMinerEvent({
          ts: Date.now(),
          type: 'oc-schedule',
          category: 'action',
          severity: 'info',
          minerId: miner.id,
          minerName: miner.name,
          message: `Overclock schedule: tier ${TIER_META[active.tier].labelEn}${outcome.applied ? ` (${outcome.applied})` : ''}`,
          metadata: { messageFr: `Planning d’overclock : palier ${TIER_META[active.tier].label}${outcome.applied ? ` (${outcome.applied})` : ''}` },
        }, args.orgId, {
          dedupeKey: `${miner.id}:oc-schedule:${signature}`,
          dedupeWindowMs: 60_000,
        });
      } catch (error) {
        // Un echec mineur ne doit pas bloquer le reste de la flotte.
        failedAtByMiner.set(key, Date.now());
        warnFailure('planning', `${miner.name} : palier ${TIER_META[active.tier].label}`)(error);
      }
    }
  } finally {
    running.delete(args.orgId);
  }
}
