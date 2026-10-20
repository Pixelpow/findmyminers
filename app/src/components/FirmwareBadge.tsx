/**
 * Mise a jour de firmware disponible pour un mineur (voir
 * server/firmware-releases) : une pastille avec le lien des notes de version.
 * Rien n'est installe depuis l'application.
 */
import { useCallback } from 'react';
import { ArrowUpCircle } from 'lucide-react';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useT } from '@/lib/i18n';
import type { FirmwareStatus } from '@/server/firmware-releases';

/** Statuts de toute la flotte, relus toutes les heures (le serveur garde 12 h). */
export function useFirmwareStatuses(): Record<string, FirmwareStatus> {
  const fetchStatuses = useCallback(async () => {
    const res = await fetch('/api/miner/firmware');
    if (!res.ok) throw new Error('Firmware indisponible');
    return res.json() as Promise<{ statuses: Record<string, FirmwareStatus> }>;
  }, []);
  const { data } = useSmartPolling(fetchStatuses, { intervalMs: 60 * 60 * 1000, cacheKey: 'firmware' });
  return data?.statuses ?? {};
}

export default function FirmwareBadge({ status, compact = false }: { status?: FirmwareStatus; compact?: boolean }) {
  const t = useT();
  if (!status || status.update === 'none' || !status.latest) return null;
  const stable = status.update === 'stable';
  const title = stable
    ? t(`${status.family} ${status.latest} est sortie (tu as ${status.current}). Voir les notes de version.`, `${status.family} ${status.latest} is out (you have ${status.current}). See the release notes.`)
    : t(`Version de test plus récente : ${status.latest} (tu as ${status.current}).`, `Newer test build: ${status.latest} (you have ${status.current}).`);
  return (
    <a
      href={status.latestUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      onClick={(event) => event.stopPropagation()}
      className={`focus-ring inline-flex items-center gap-1 shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${
        stable ? 'border-sky-400/30 text-sky-300 hover:bg-sky-400/10' : 'border-white/10 text-slate-400 hover:bg-white/[0.04]'
      }`}
    >
      <ArrowUpCircle className="w-3 h-3" />
      {compact ? status.latest : `${t('Mise à jour', 'Update')} ${status.latest}`}
    </a>
  );
}
