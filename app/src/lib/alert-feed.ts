/**
 * Le journal des alertes, regroupe par incident : les mineurs tombes ensemble
 * forment une ligne, et les rappels d'une meme panne s'y ajoutent au lieu
 * d'empiler des lignes identiques. Partage par le fil du tableau de bord et la
 * page Alertes.
 */

export type AlertEvent = {
  ts: number;
  type: string;
  minerId: string;
  minerName: string;
  message: string;
  /** Le probleme a cesse (mineur revenu, temperature redescendue…). */
  resolved?: boolean;
};

/** Alertes qui signalent un probleme a regler (et qui se resolvent). */
export const PROBLEM_TYPES = new Set(['offline', 'thermal', 'pool-down', 'hashrate-drop', 'anomaly', 'chip-errors', 'chip-weak', 'chip-hot']);

/** Une ligne : un envoi, ou plusieurs regroupes (mineurs tombes ensemble, rappels). */
export type FeedItem = {
  key: string;
  type: string;
  /** Dernier envoi. */
  ts: number;
  /** Premier envoi dans la fenetre lue. */
  since: number;
  miners: Array<{ id: string; name: string }>;
  message: string;
  /** Nombre d'envois regroupes (alerte + rappels). */
  sends: number;
  resolved: boolean;
  /** Les envois regroupes dans la ligne : de quoi les effacer du journal. */
  refs: AlertRef[];
};

/** Un envoi du journal : sa date, son type et son mineur le designent. */
export type AlertRef = { ts: number; type: string; minerId: string };

export const alertRefKey = (ref: AlertRef) => `${ref.ts}:${ref.type}:${ref.minerId}`;

const refOf = (event: AlertEvent): AlertRef => ({ ts: event.ts, type: event.type, minerId: event.minerId });

export function feedItems(events: AlertEvent[], limit = Infinity): FeedItem[] {
  const sorted = [...events].sort((a, b) => b.ts - a.ts);
  // 1. Envois simultanes du meme type.
  const sends: Array<{ type: string; ts: number; events: AlertEvent[] }> = [];
  for (const event of sorted) {
    const send = sends.find((s) => s.type === event.type
      && Math.abs(s.ts - event.ts) <= 120_000
      && !s.events.some((e) => e.minerId === event.minerId));
    if (send) send.events.push(event);
    else sends.push({ type: event.type, ts: event.ts, events: [event] });
  }
  // 2. Memes mineurs, meme probleme : une seule ligne, rappels compris. Un
  // rapport du jour ou une maintenance n'a pas de rappel : chaque envoi garde
  // sa ligne et son contenu.
  const items = new Map<string, FeedItem>();
  for (const send of sends) {
    const ids = [...new Set(send.events.map((e) => e.minerId))].sort();
    const resolved = send.events.every((e) => e.resolved);
    // Une panne en cours ne se fond pas dans une panne passee des memes mineurs.
    const key = PROBLEM_TYPES.has(send.type)
      ? `${send.type}:${ids.join(',')}:${resolved ? 'resolved' : 'active'}`
      : `${send.type}:${ids.join(',')}:${send.ts}`;
    const item = items.get(key);
    if (item) {
      item.since = Math.min(item.since, send.ts);
      item.sends += 1;
      item.resolved = item.resolved && resolved;
      item.refs.push(...send.events.map(refOf));
      continue;
    }
    items.set(key, {
      key,
      type: send.type,
      ts: send.ts,
      since: send.ts,
      miners: send.events.map((e) => ({ id: e.minerId, name: e.minerName })),
      message: send.events[0].message,
      sends: 1,
      resolved,
      refs: send.events.map(refOf),
    });
  }
  return [...items.values()].sort((a, b) => b.ts - a.ts).slice(0, limit);
}

/** Rappels du serveur tant qu'un probleme dure (REMIND_EVERY_MS de server/alerts.ts). */
const REMIND_EVERY_MS: Record<string, number> = {
  thermal: 30 * 60_000,
  'pool-down': 30 * 60_000,
  offline: 60 * 60_000,
  'hashrate-drop': 2 * 3_600_000,
  anomaly: 6 * 3_600_000,
  'chip-errors': 6 * 3_600_000,
  'chip-weak': 6 * 3_600_000,
  'chip-hot': 30 * 60_000,
};

/**
 * Sans rappel depuis une fois et demie l'intervalle prevu, une alerte n'est
 * plus en cours, meme si rien ne l'a close : l'etat des alertes vit en memoire,
 * et un redemarrage de l'application le perd.
 */
export function staleAfterMs(type: string): number {
  return (REMIND_EVERY_MS[type] ?? 6 * 3_600_000) * 1.5;
}

export function isStale(item: FeedItem, now: number): boolean {
  if (!PROBLEM_TYPES.has(item.type) || item.resolved || now <= 0) return false;
  return now - item.ts > staleAfterMs(item.type);
}

/**
 * Texte d'une ligne dans la langue de l'interface. Les pannes se redisent a
 * partir des noms ; les autres alertes gardent leur message, qui porte des
 * valeurs (temperature, hashrate…).
 */
export function feedText(
  item: FeedItem,
  names: string[],
  state: { resolved: boolean; past: boolean },
  t: (fr: string, en: string) => string,
): string {
  // L'emoji de tete sert a Telegram et Discord ; dans l'appli, l'etiquette
  // de type le remplace.
  if (item.type !== 'offline') return item.message.replace(/^[\p{Extended_Pictographic}️‍\s]+/u, '');
  const list = names.join(', ');
  if (state.past) {
    return names.length > 1
      ? t(`${names.length} mineurs ne répondaient plus : ${list}.${state.resolved ? ' Tous sont revenus.' : ''}`, `${names.length} miners stopped responding: ${list}.${state.resolved ? ' All are back.' : ''}`)
      : t(`${names[0]} ne répondait plus.${state.resolved ? ' Il est revenu.' : ''}`, `${names[0]} stopped responding.${state.resolved ? ' It is back.' : ''}`);
  }
  return names.length > 1
    ? t(`${names.length} mineurs ne répondent plus : ${list}.`, `${names.length} miners are not responding: ${list}.`)
    : t(`${names[0]} ne répond plus.`, `${names[0]} is not responding.`);
}
