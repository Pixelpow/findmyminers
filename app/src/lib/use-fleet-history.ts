import { useCallback, useEffect, useRef } from 'react';
import { getPollCache, useSmartPolling } from '@/lib/use-smart-polling';
import type { Lang } from '@/lib/i18n';
import type { FleetHistory, HistoryEvent, HistoryRange } from '@/server/fleet-history';

export type { FleetHistory, HistoryEvent, HistoryRange };

export const RANGE_OPTIONS: Array<{ id: HistoryRange; fr: string; en: string }> = [
  { id: '1h', fr: '1 h', en: '1 h' },
  { id: '6h', fr: '6 h', en: '6 h' },
  { id: '12h', fr: '12 h', en: '12 h' },
  { id: '24h', fr: '24 h', en: '24 h' },
  { id: '7d', fr: '7 j', en: '7 d' },
  { id: '30d', fr: '30 j', en: '30 d' },
  { id: 'all', fr: 'Tout', en: 'All' },
];

/** Plages de plusieurs jours : les heures s'affichent avec leur jour. */
export function isLongRange(range: HistoryRange): boolean {
  return range === '7d' || range === '30d' || range === 'all';
}

/**
 * Historique de la flotte sur une plage, relu chaque minute.
 *
 * Changer de plage relance la lecture tout de suite. En attendant, la plage
 * deja vue s'affiche depuis le cache, sinon la precedente reste a l'ecran
 * (`stale`) : pas de graphique qui disparait puis reapparait.
 */
export function useFleetHistory(range: HistoryRange, points: number, minerId?: string) {
  // Avec `minerId` : ce seul mineur et ses courbes detaillees (fiche mineur).
  const query = `range=${range}&points=${points}${minerId ? `&minerId=${encodeURIComponent(minerId)}` : ''}`;
  const cacheKey = `fleet-history:${query}`;
  const fetchHistory = useCallback(async () => {
    const res = await fetch(`/api/miner/fleet-history?${query}`);
    if (!res.ok) throw new Error('Fleet history fetch failed');
    return await res.json() as FleetHistory;
  }, [query]);
  const { data, refetch } = useSmartPolling(fetchHistory, { intervalMs: 60_000, cacheKey });

  // Le premier chargement part du polling ; seuls les changements de plage
  // relancent une lecture ici.
  const firstKey = useRef(cacheKey);
  useEffect(() => {
    if (cacheKey === firstKey.current) return;
    void refetch();
  }, [cacheKey, refetch]);

  const matches = (candidate: FleetHistory | null): candidate is FleetHistory =>
    Boolean(candidate && candidate.range === range && candidate.points === points
      && (!minerId || candidate.miners.every((miner) => miner.id === minerId)));
  const cached = getPollCache<FleetHistory>(cacheKey);
  const history = matches(data) ? data : matches(cached) ? cached : data;
  return { history, stale: !matches(history), refetch };
}

/** Heure locale « 05:58 », ou jour et heure au-dela d'une journee. */
export function clockLabel(ts: number, lang: Lang, withDay = false): string {
  const locale = lang === 'fr' ? 'fr-FR' : 'en-GB';
  const date = new Date(ts);
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return withDay ? `${date.toLocaleDateString(locale, { weekday: 'short', day: 'numeric' })} ${time}` : time;
}

/** Date courte « 12 oct. ». */
export function dateLabel(ts: number, lang: Lang): string {
  return new Date(ts).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short' });
}

/**
 * Tranche « 05:30–06:00 », avec le jour sur plusieurs jours ; une tranche
 * d'un jour ou plus (« Tout ») : ses dates, « 12 oct. » ou « 12–19 oct. ».
 */
export function bucketLabel(history: FleetHistory, index: number, lang: Lang): string {
  const start = history.buckets[index];
  const end = start + history.bucketMs;
  if (history.bucketMs >= 24 * 60 * 60 * 1000) {
    return history.bucketMs > 24 * 60 * 60 * 1000 ? `${dateLabel(start, lang)} – ${dateLabel(end - 1, lang)}` : dateLabel(start, lang);
  }
  return `${clockLabel(start, lang, isLongRange(history.range))}–${clockLabel(end, lang)}`;
}

/** Libelle court d'un repere d'evenement. */
export function eventLabel(event: HistoryEvent, t: (fr: string, en: string) => string): string {
  const count = event.miners.length;
  const who = count === 1 ? event.miners[0] : t(`${count} mineurs`, `${count} miners`);
  const values = [
    ...(event.frequencyMHz ?? []).map((value) => `${value} MHz`),
    ...(event.voltageMV ?? []).map((value) => `${value} mV`),
  ].join(' · ');
  switch (event.kind) {
    case 'tuning':
      // Pour plusieurs mineurs, la liste de toutes leurs valeurs (« 300 MHz ·
      // 490 MHz · 495 MHz… ») etait illisible : on ne la garde que pour un seul.
      return `${t('Réglage', 'Tuning')} · ${who}${values && count === 1 ? ` (${values})` : ''}`;
    case 'power':
      return `${t('Veille ou reprise', 'Idle or resume')} · ${who}`;
    case 'reboot':
      return `${t('Redémarrage', 'Reboot')} · ${who}`;
    case 'guard':
      return `${t('Filet thermique', 'Thermal guard')} · ${who}`;
  }
}

/**
 * Noms distincts pour la lecture : quatre « Bitaxe » deviennent
 * « Bitaxe .107 », « Bitaxe .112 »… d'apres la fin de leur adresse IP
 * (ou un numero d'ordre, sans IP). Les noms uniques restent tels quels.
 */
export function distinctNames(miners: Array<{ id: string; name: string; ip?: string }>): Map<string, string> {
  const counts = new Map<string, number>();
  for (const miner of miners) counts.set(miner.name, (counts.get(miner.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const names = new Map<string, string>();
  for (const miner of miners) {
    if ((counts.get(miner.name) ?? 0) < 2) {
      names.set(miner.id, miner.name);
      continue;
    }
    const index = (seen.get(miner.name) ?? 0) + 1;
    seen.set(miner.name, index);
    const octet = miner.ip?.split('.').pop();
    names.set(miner.id, octet && /^\d+$/.test(octet) ? `${miner.name} .${octet}` : `${miner.name} ${index}`);
  }
  return names;
}

/** Valeurs presentes d'une serie. */
export const present = (values: (number | null)[]) => values.filter((value): value is number => value != null);

/** Moyenne des valeurs presentes, ou null. */
export function meanOf(values: (number | null)[]): number | null {
  const list = present(values);
  return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
}
