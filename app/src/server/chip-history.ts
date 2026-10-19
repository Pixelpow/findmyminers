/**
 * La derniere heure du detail par puce, en memoire : de quoi tracer chaque
 * domaine sur la fiche mineur sans toucher a la base. Un redemarrage de
 * l'application repart de zero, l'historique se reconstitue en une heure.
 */
import type { ChipReport } from '@/lib/chip-health';

/** Un releve : hashrate (h), domaines (d) et temperature (t) de chaque puce. */
export type ChipSample = {
  ts: number;
  chips: Array<{ h?: number; d?: number[]; t?: number }>;
};

const HISTORY_MS = 60 * 60 * 1000;
/** Le poll partage tourne toutes les 4 a 20 s : un releve toutes les 15 s suffit. */
const MIN_GAP_MS = 15_000;

const history = new Map<string, ChipSample[]>();

export function recordChipSample(orgId: string, minerId: string, report: ChipReport | undefined, ts = Date.now()): void {
  if (!report?.chips.length) return;
  const key = `${orgId}:${minerId}`;
  const samples = history.get(key) ?? [];
  const last = samples[samples.length - 1];
  if (last && ts - last.ts < MIN_GAP_MS) return;
  samples.push({
    ts,
    chips: report.chips.map((chip) => ({ h: chip.hashrateGHs, d: chip.domainsGHs, t: chip.tempC })),
  });
  while (samples.length && ts - samples[0].ts > HISTORY_MS) samples.shift();
  history.set(key, samples);
}

export function readChipHistory(orgId: string, minerId: string): ChipSample[] {
  const cutoff = Date.now() - HISTORY_MS;
  return (history.get(`${orgId}:${minerId}`) ?? []).filter((sample) => sample.ts >= cutoff);
}
