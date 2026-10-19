import { staleAfterMs } from '@/lib/alert-feed';

/** Ce que le regroupement lit d'un evenement du journal d'un mineur. */
export type JournalEvent = {
  ts: number;
  type: string;
  metadata?: Record<string, string | number | boolean | null>;
};

/** Une ligne du journal : un evenement, une alerte et ses rappels, ou un reglage tension + frequence. */
export type JournalEntry<E extends JournalEvent = JournalEvent> = {
  event: E;
  /** Premier envoi d'une alerte ; ses rappels sont fondus dans la ligne. */
  since: number;
  reminders: number;
  /** Frequence et tension poussees ensemble, dites en une ligne. */
  tuning?: { frequencyMHz?: string; coreVoltageMV?: string };
  /** Duree de la panne, sur la ligne du retour a la normale. */
  lastedMs?: number;
};

/** Evenements qui resument deja un reglage pousse (overclock, veille). */
const TUNING_SUMMARY = /^(oc-|power)/;

/**
 * Le journal se lit comme une histoire : une alerte et ses rappels tiennent
 * sur une ligne, la tension et la frequence poussees ensemble aussi, et quand
 * un resume les accompagne (overclock, veille), lui seul reste.
 */
export function buildJournal<E extends JournalEvent>(events: E[]): JournalEntry<E>[] {
  const ascending = [...events].sort((a, b) => a.ts - b.ts);
  const entries: JournalEntry<E>[] = [];
  const open = new Map<string, JournalEntry<E>>();
  for (const event of ascending) {
    if (event.type === 'control-frequency' || event.type === 'control-voltage') {
      if (ascending.some((other) => TUNING_SUMMARY.test(other.type) && Math.abs(other.ts - event.ts) <= 15_000)) continue;
      const value = String(event.metadata?.value ?? '');
      const field = event.type === 'control-frequency' ? 'frequencyMHz' : 'coreVoltageMV';
      const previous = entries[entries.length - 1];
      if (previous?.tuning && !previous.tuning[field] && event.ts - previous.event.ts <= 15_000) {
        previous.tuning[field] = value;
        continue;
      }
      entries.push({ event, since: event.ts, reminders: 0, tuning: field === 'frequencyMHz' ? { frequencyMHz: value } : { coreVoltageMV: value } });
      continue;
    }
    const alert = /^alert-(.+?)(-resolved)?$/.exec(event.type);
    if (!alert) {
      entries.push({ event, since: event.ts, reminders: 0 });
      continue;
    }
    const [, kind, resolved] = alert;
    const current = open.get(kind);
    // Un rappel arrive a intervalle regulier ; bien au-dela, c'est une autre alerte.
    const ongoing = current && event.ts - current.event.ts <= staleAfterMs(kind) ? current : undefined;
    if (resolved) {
      open.delete(kind);
      entries.push({ event, since: event.ts, reminders: 0, lastedMs: ongoing ? event.ts - ongoing.since : undefined });
    } else if (ongoing) {
      ongoing.reminders += 1;
      ongoing.event = event;
    } else {
      const entry: JournalEntry<E> = { event, since: event.ts, reminders: 0 };
      open.set(kind, entry);
      entries.push(entry);
    }
  }
  return entries.sort((a, b) => b.event.ts - a.event.ts);
}
