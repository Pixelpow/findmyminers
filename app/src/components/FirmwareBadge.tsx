/**
 * Mise a jour de firmware disponible pour un mineur (voir
 * server/firmware-releases) : une pastille. Par defaut elle mene aux notes de
 * version ; avec `href` ou `onClick`, a la mise a jour elle-meme, qui demande
 * toujours une confirmation (voir components/FirmwareUpdate).
 */
import { useCallback, useEffect } from 'react';
import Link from 'next/link';
import { ArrowUpCircle } from 'lucide-react';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useT } from '@/lib/i18n';
import type { FirmwareStatus } from '@/server/firmware-releases';

/**
 * Statuts de toute la flotte, relus toutes les heures (le serveur garde 12 h),
 * et chaque fois que `refreshKey` change (une mise a jour vient de finir).
 */
export function useFirmwareStatuses(refreshKey?: string | number): Record<string, FirmwareStatus> {
  const fetchStatuses = useCallback(async () => {
    const res = await fetch('/api/miner/firmware');
    if (!res.ok) throw new Error('Firmware indisponible');
    return res.json() as Promise<{ statuses: Record<string, FirmwareStatus> }>;
  }, []);
  const { data, refetch } = useSmartPolling(fetchStatuses, { intervalMs: 60 * 60 * 1000, cacheKey: 'firmware' });
  useEffect(() => {
    if (refreshKey !== undefined) void refetch();
  }, [refreshKey, refetch]);
  return data?.statuses ?? {};
}

export default function FirmwareBadge({
  status,
  compact = false,
  href,
  onClick,
}: {
  status?: FirmwareStatus;
  compact?: boolean;
  /** Page qui propose la mise a jour (la fiche du mineur). */
  href?: string;
  /** Ouvre la mise a jour sur place. */
  onClick?: () => void;
}) {
  const t = useT();
  if (!status || status.update === 'none' || !status.latest) return null;
  const stable = status.update === 'stable';
  const actionable = Boolean(href || onClick);
  const title = stable
    ? t(
      `${status.family} ${status.latest} est sortie (tu as ${status.current}). ${actionable ? 'Ouvrir la mise à jour.' : 'Voir les notes de version.'}`,
      `${status.family} ${status.latest} is out (you have ${status.current}). ${actionable ? 'Open the update.' : 'See the release notes.'}`,
    )
    : t(`Version de test plus récente : ${status.latest} (tu as ${status.current}).`, `Newer test build: ${status.latest} (you have ${status.current}).`);
  const className = `focus-ring inline-flex items-center gap-1 shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${
    stable ? 'border-sky-400/30 text-sky-300 hover:bg-sky-400/10' : 'border-white/10 text-slate-400 hover:bg-white/[0.04]'
  }`;
  const content = (
    <>
      <ArrowUpCircle className="w-3 h-3" />
      {compact ? status.latest : `${t('Mise à jour', 'Update')} ${status.latest}`}
    </>
  );
  if (onClick) {
    return (
      <button type="button" title={title} onClick={(event) => { event.stopPropagation(); onClick(); }} className={className}>
        {content}
      </button>
    );
  }
  if (href) {
    return <Link href={href} title={title} onClick={(event) => event.stopPropagation()} className={className}>{content}</Link>;
  }
  return (
    <a href={status.latestUrl} target="_blank" rel="noopener noreferrer" title={title} onClick={(event) => event.stopPropagation()} className={className}>
      {content}
    </a>
  );
}
