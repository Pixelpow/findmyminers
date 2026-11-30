import { useMemo, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  ArrowRight,
  Flame,
  Gauge,
  Bot,
  AlertCircle,
  AlertTriangle,
  Info,
  CheckCircle2,
} from 'lucide-react';
import {
  type AdvisorFleetMiner,
  buildFleetRecommendations,
  getEfficiencyWatchlist,
  getThermalWatchlist,
} from '@/lib/advisor';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useT } from '@/lib/i18n';
import RecordPanels from '@/components/RecordPanels';
import { InsightsTabs } from '@/components/PageTabs';
import { TempValue } from '@/components/charts';

type FleetData = {
  fleet: AdvisorFleetMiner[];
  totals: {
    miners: number;
    online: number;
    offline: number;
    hashrateTHs: number;
    powerW: number;
    avgTempC?: number;
  };
};

export default function AdvisorPage() {
  const router = useRouter();
  const t = useT();

  const fetchFleet = useCallback(async () => {
    const res = await fetch('/api/miner/fleet');
    if (!res.ok) throw new Error('Fleet fetch failed');
    return await res.json() as FleetData;
  }, []);

  // Partage le cache 'fleet' avec le tableau de bord — rendu instantané.
  const { data: fleetData, refetch } = useSmartPolling(fetchFleet, { intervalMs: 20_000, cacheKey: 'fleet' });
  const loading = !fleetData;

  const fleet = useMemo(() => fleetData?.fleet ?? [], [fleetData]);
  const total = fleetData?.totals.miners ?? 0;

  const recommendations = useMemo(() => buildFleetRecommendations(fleet, total, t), [fleet, total, t]);
  const thermalWatchlist = useMemo(() => getThermalWatchlist(fleet), [fleet]);
  const efficiencyWatchlist = useMemo(() => getEfficiencyWatchlist(fleet), [fleet]);

  const severityTone = (severity: 'critical' | 'warning' | 'info') => {
    if (severity === 'critical') return {
      wrap: 'bg-rose-500/5 border-rose-500/10',
      action: 'text-rose-400 hover:text-rose-300',
      icon: <AlertCircle className="w-[18px] h-[18px] text-rose-500 shrink-0 mt-0.5" fill="currentColor" stroke="var(--background-elevated)" />,
    };
    if (severity === 'warning') return {
      wrap: 'bg-amber-500/5 border-amber-500/10',
      action: 'text-amber-400 hover:text-amber-300',
      icon: <AlertTriangle className="w-[18px] h-[18px] text-amber-500 shrink-0 mt-0.5" fill="currentColor" stroke="var(--background-elevated)" />,
    };
    return {
      wrap: 'bg-blue-500/5 border-blue-500/10',
      action: 'text-blue-400 hover:text-blue-300',
      icon: <Info className="w-[18px] h-[18px] text-blue-500 shrink-0 mt-0.5" fill="currentColor" stroke="var(--background-elevated)" />,
    };
  };

  return (
    <>
      <Head><title>{`${t('Records', 'Records')} · FindMyMiners`}</title></Head>

      <div className="space-y-8">
      <InsightsTabs active="analysis" />

      {/* Les conseils et les listes de surveillance qui vivaient ici doublaient
          « À traiter » du tableau de bord et la page Températures : il ne reste
          que ce que cette page est seule à montrer. */}
      <p className="page-intro">
        {t('Les meilleures parts trouvées par ta flotte. En solo, une part au-dessus de la difficulté du réseau, c’est un bloc.', 'The best shares your fleet has found. Solo mining: a share above the network difficulty is a block.')}
      </p>

      {/* Les records : ce que la flotte a deja fait de mieux. */}
      <RecordPanels />

      </div>
    </>
  );
}
