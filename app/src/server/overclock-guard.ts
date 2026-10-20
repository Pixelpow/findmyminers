/**
 * Filet de sécurité thermique après un overclock.
 *
 * Monter en Turbo, en Extrême ou en réglage manuel est le moment où une
 * machine risque le plus : ventilation insuffisante, pièce trop chaude,
 * puce moins bonne que la moyenne. Pendant les 30 minutes qui suivent, le
 * poll de la flotte surveille la température ; au-delà du seuil, le mineur
 * repasse seul en Équilibré, et on le dit (historique, alertes, Discord /
 * Telegram).
 *
 * La surveillance vit en mémoire : un redémarrage du serveur l'oublie, ce
 * qui est acceptable pour une fenêtre de 30 minutes.
 */
import type { AlertSettings, MinerNode } from '@/server/miner-config';
import { TIER_META, type OcTier } from '@/lib/overclock';
import { warnFailure } from '@/server/log';
import { applyOverclock } from '@/server/overclock-apply';
import { isMinerActionSupported } from '@/server/miner-actions';
import { appendMinerEvent } from '@/server/event-history';
import { appendAlertEvent } from '@/server/alert-history';
import { sendAlert } from '@/server/alerts';

/** Durée de surveillance après un passage en palier poussé. */
export const GUARD_WINDOW_MS = 30 * 60 * 1000;

/**
 * Température (max des capteurs) qui déclenche le retour en Équilibré.
 * Machines pilotées en fréquence/tension (Bitaxe, NerdAxe, ThorOS) : 75 °C.
 * 70 °C, la limite continue souvent citée, est déjà atteinte en réglage
 * d'usine par certaines (un THOR X1 tourne à 72 °C) : le filet annulerait
 * tout Turbo aussitôt. ASIC : le seuil d'alerte, plafonné à 85 °C.
 */
export function guardTempFor(miner: MinerNode, thermalThresholdC: number): number {
  const tunable = isMinerActionSupported(miner, 'frequency') && isMinerActionSupported(miner, 'voltage');
  return tunable ? 75 : Math.min(85, thermalThresholdC);
}

type Watch = { tier: OcTier | 'custom'; until: number };
const watches = new Map<string, Watch>();
const key = (orgId: string, minerId: string) => `${orgId}:${minerId}`;

/** Les paliers qui méritent une surveillance : tout ce qui dépasse le réglage d'usine. */
export function isRiskyTier(tier: OcTier | 'custom' | undefined): boolean {
  return tier === 'turbo' || tier === 'extreme' || tier === 'custom';
}

/** Ouvre (ou ferme) la surveillance d'un mineur après une application. */
export function watchOverclock(orgId: string, minerId: string, tier: OcTier | 'custom' | undefined): void {
  if (tier && isRiskyTier(tier)) watches.set(key(orgId, minerId), { tier, until: Date.now() + GUARD_WINDOW_MS });
  else watches.delete(key(orgId, minerId));
}

/** Surveillance en cours pour ce mineur, pour l'afficher dans l'interface. */
export function activeWatch(orgId: string, minerId: string): Watch | null {
  const watch = watches.get(key(orgId, minerId));
  if (!watch) return null;
  if (watch.until < Date.now()) {
    watches.delete(key(orgId, minerId));
    return null;
  }
  return watch;
}

/**
 * Appelé depuis le poll de la flotte, sans await. Repasse en Équilibré tout
 * mineur surveillé dont la température dépasse son seuil.
 */
export async function enforceOverclockGuard(args: {
  orgId: string;
  miners: MinerNode[];
  tempMaxByMiner: Record<string, number | undefined>;
  chipByMiner?: Record<string, string>;
  alerts: AlertSettings;
}): Promise<void> {
  for (const miner of args.miners) {
    const watch = activeWatch(args.orgId, miner.id);
    if (!watch) continue;
    const tempMax = args.tempMaxByMiner[miner.id];
    const limit = guardTempFor(miner, args.alerts.thermalThresholdC);
    if (!tempMax || tempMax < limit) continue;

    // On retire la surveillance avant d'agir : un poll concurrent ne doit pas
    // relancer la même descente.
    watches.delete(key(args.orgId, miner.id));
    try {
      const outcome = await applyOverclock({ miner, orgId: args.orgId, tier: 'balanced', chipType: args.chipByMiner?.[miner.id] });
      // Même langue que les autres alertes : celle-ci partait toujours en
      // anglais sur Discord / Telegram. Le journal garde aussi le français.
      const temp = tempMax.toFixed(0);
      const applied = outcome.applied ? ` (${outcome.applied})` : '';
      const tierFr = watch.tier === 'custom' ? 'le réglage manuel' : TIER_META[watch.tier].label;
      const tierEn = watch.tier === 'custom' ? 'a manual setting' : TIER_META[watch.tier].labelEn;
      const messageFr = outcome.ok
        ? `🛡️ ${miner.name} a atteint ${temp} °C après le passage en ${tierFr} : retour automatique en Équilibré${applied}.`
        : `🛡️ ${miner.name} a atteint ${temp} °C après le passage en ${tierFr}, mais le retour en Équilibré a échoué : ${outcome.error || 'erreur inconnue'}. Vérifie-le maintenant.`;
      const messageEn = outcome.ok
        ? `🛡️ ${miner.name} reached ${temp}°C after switching to ${tierEn}: back to Balanced automatically${applied}.`
        : `🛡️ ${miner.name} reached ${temp}°C after switching to ${tierEn}, but returning to Balanced failed: ${outcome.error || 'unknown error'}. Check it now.`;
      const message = args.alerts.language === 'fr' ? messageFr : messageEn;
      await appendMinerEvent({
        ts: Date.now(),
        type: 'oc-guard',
        category: 'action',
        severity: outcome.ok ? 'warning' : 'critical',
        minerId: miner.id,
        minerName: miner.name,
        message: messageEn,
        metadata: { messageFr },
      }, args.orgId, { dedupeKey: `${miner.id}:oc-guard`, dedupeWindowMs: 5 * 60 * 1000 });
      await appendAlertEvent({ ts: Date.now(), type: 'thermal', minerId: miner.id, minerName: miner.name, message }, args.orgId);
      await sendAlert(message, args.alerts);
    } catch (error) {
      // Le filet ne doit jamais faire tomber le poll, mais son échec se voit.
      warnFailure('filet thermique', `${miner.name} : retour en Équilibré`)(error);
    }
  }
}
