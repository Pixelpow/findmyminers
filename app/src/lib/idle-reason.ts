/**
 * Pourquoi un mineur est en veille, et quand il reprend.
 *
 * « 0.00 TH/s » et « En veille » ne disaient ni la cause ni la suite : jour
 * Tempo, creneau du calendrier ou geste de l'utilisateur, il fallait le
 * deviner. Le serveur (fleet-service) joint desormais cette fiche a chaque
 * mineur en veille ; ce module en fait une phrase, la meme partout.
 */

export type IdleInfo = {
  /** Qui tient le mineur en veille. */
  cause: 'tempo' | 'schedule' | 'user' | 'stopped';
  /** Couleur du jour Tempo en cours (cause « tempo »). */
  colour?: string;
  /** Veille Tempo limitee aux heures pleines (6 h - 22 h). */
  peakOnly?: boolean;
  /** Couleur du jour Tempo suivant, quand elle est publiee. */
  nextColour?: string;
  /** Le jour Tempo suivant impose-t-il aussi la veille ? null : pas encore publie. */
  again?: boolean | null;
  /** Nom du creneau du calendrier (cause « schedule »). */
  label?: string;
  /** Fin prevue de la veille (ms) ; absente pour une veille decidee a la main. */
  until?: number | null;
};

type Translate = (fr: string, en: string) => string;

/** « à 22 h », « demain à 6 h », « jeudi à 6 h 30 ». */
export function resumeMoment(until: number, t: Translate, now = new Date()): string {
  const date = new Date(until);
  const minutes = date.getMinutes();
  const hourFr = minutes ? `${date.getHours()} h ${String(minutes).padStart(2, '0')}` : `${date.getHours()} h`;
  const hourEn = `${String(date.getHours()).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(date) - dayStart(now)) / 86_400_000);
  if (days <= 0) return t(`à ${hourFr}`, `at ${hourEn}`);
  if (days === 1) return t(`demain à ${hourFr}`, `tomorrow at ${hourEn}`);
  const weekdayFr = date.toLocaleDateString('fr-FR', { weekday: 'long' });
  const weekdayEn = date.toLocaleDateString('en-US', { weekday: 'long' });
  return t(`${weekdayFr} à ${hourFr}`, `${weekdayEn} at ${hourEn}`);
}

const COLOUR_EN: Record<string, string> = { bleu: 'blue', blanc: 'white', rouge: 'red' };

/** La cause en quelques mots : « Jour Tempo rouge », « Créneau « nuit » ». */
export function idleCause(info: IdleInfo, t: Translate): string {
  if (info.cause === 'tempo') {
    const colour = info.colour ?? '';
    const peak = info.peakOnly ? t(', heures pleines', ', peak hours') : '';
    return t(`Jour Tempo ${colour}${peak}`, `Tempo ${COLOUR_EN[colour] ?? colour} day${peak}`);
  }
  if (info.cause === 'schedule') {
    return info.label
      ? t(`Créneau « ${info.label} »`, `“${info.label}” window`)
      : t('Créneau programmé', 'Scheduled window');
  }
  if (info.cause === 'stopped') return t('Arrêté à la main', 'Stopped by hand');
  return t('Mis en veille à la main', 'Set idle by hand');
}

/** La suite : « reprise demain à 6 h », ou ce qui l'empeche. */
export function idleResume(info: IdleInfo, t: Translate, now = new Date()): string {
  if (info.cause === 'stopped') return t('ne reprendra que si tu le relances', 'will only resume when you restart it');
  if (info.cause === 'user') return t('reprendra quand tu le relances', 'will resume when you restart it');
  if (!info.until) return '';
  const when = resumeMoment(info.until, t, now);
  if (info.cause === 'tempo' && !info.peakOnly) {
    if (info.again === true) {
      const next = info.nextColour ?? '';
      return t(
        `veille prolongée : demain est ${next} aussi`,
        `idle extended: tomorrow is ${COLOUR_EN[next] ?? next} too`,
      );
    }
    if (info.again == null) {
      return t(`reprise ${when} si demain n’est pas un jour de veille`, `resumes ${when} unless tomorrow is an idle day too`);
    }
  }
  return t(`reprise ${when}`, `resumes ${when}`);
}

/** Cause et suite en une phrase : « Jour Tempo rouge · reprise demain à 6 h ». */
export function idleReason(info: IdleInfo | undefined | null, t: Translate, now = new Date()): string {
  if (!info) return '';
  const resume = idleResume(info, t, now);
  return resume ? `${idleCause(info, t)} · ${resume}` : idleCause(info, t);
}
