import { useState, useEffect, useMemo, useCallback } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  Pause,
  Play,
  Square,
  TrendingUp,
  AlertCircle,
  AlertTriangle,
  Info,
  Search,
  Radar,
  CheckCircle2,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  Dices,
  Plus,
  X,
  Trash2,
} from 'lucide-react';
import { buildFleetRecommendations, type AdvisorRecommendation } from '@/lib/advisor';
import { TIER_META, type OcTier } from '@/lib/overclock';
import { formatDiff, formatTime, fmtCompact, fmtHash } from '@/lib/format';
import { useSmartPolling, getPollCache, setPollCache, onConfigChanged } from '@/lib/use-smart-polling';
import { useToast } from '@/components/ToastProvider';
import { useT, useLang } from '@/lib/i18n';
import { SmoothSpark } from '@/components/nova-ui';
import { Hint, AnimatedNumber } from '@/components/ui';
import { useTheme } from '@/lib/theme';

type FleetMiner = {
  id: string;
  name: string;
  model?: string;
  ip?: string;
  online: boolean;
  poolUrl?: string;
  protocol?: string;
  managedBy?: 'direct' | 'agent';
  latest?: {
    hashrateTHs?: number;
    tempAvg?: number;
    tempMax?: number;
    powerW?: number;
    poolAlive?: boolean;
    bestShare?: number;
    accepted?: number;
    rejected?: number;
  } | null;
  stats?: {
    healthScore?: number;
    uptimeRatio?: number;
    avgHashrate24h?: number;
  } | null;
  fanRpm?: number;
  powerMode?: 'mining' | 'idle' | 'stopped';
  frequencyMHz?: number;
  coreVoltageMV?: number;
  sparkline24h?: number[];
};

/**
 * Mineur vu par le pool mais injoignable en local — typiquement un NerdNOS,
 * qui n'ouvre aucun port une fois configuré. Lecture seule : sans accès
 * direct, aucune action de pilotage n'est possible.
 */
type ObservedMiner = {
  id: string;
  name: string;
  walletAddress: string;
  userAgent: string;
  hashrateTHs: number;
  bestShare: number;
  sessionSeconds: number;
  lastSeen: number;
  source: 'pool';
};

type FleetData = {
  fleet: FleetMiner[];
  poolWorkers?: ObservedMiner[];
  totals: {
    miners: number;
    online: number;
    offline: number;
    hashrateTHs: number;
    powerW: number;
    avgTempC?: number;
  };
  nightModeActive?: boolean;
  vacationMode?: boolean;
  ocActiveTier?: { tier: OcTier; label: string; source: 'window' | 'default' } | null;
};

type ProfitPayload = {
  totals?: { dailyNetEur?: number; monthlyNetEur?: number; dailyElecCostEur?: number; dailyGrossEur?: number };
  crypto?: { btcPriceEur?: number; btcPriceUsd?: number; difficulty?: number };
  config?: { elecCostEurKwh?: number; poolFeePct?: number; showProfitability?: boolean };
};

type AlertEvent = {
  ts: number;
  type: string;
  minerId: string;
  minerName: string;
  message: string;
};

const FEED_TONES: Record<string, { label: string; labelEn: string; chip: string; dot: string }> = {
  offline: { label: 'HORS LIGNE', labelEn: 'OFFLINE', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  'pool-down': { label: 'POOL HS', labelEn: 'POOL DOWN', chip: 'bg-rose-500/10 text-rose-400 border-rose-500/20', dot: 'bg-rose-500 dot-glow-rose' },
  thermal: { label: 'THERMIQUE', labelEn: 'THERMAL', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  'hashrate-drop': { label: 'HASHRATE', labelEn: 'HASHRATE', chip: 'bg-amber-500/10 text-amber-500 border-amber-500/20', dot: 'bg-amber-500 dot-glow-amber' },
  anomaly: { label: 'ANOMALIE', labelEn: 'ANOMALY', chip: 'bg-btc-500/10 text-btc-500 border-btc-500/20', dot: 'bg-btc-500 dot-glow-btc' },
  maintenance: { label: 'MAINTENANCE', labelEn: 'MAINTENANCE', chip: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20', dot: 'bg-emerald-500 dot-glow-emerald' },
  'daily-report': { label: 'SYSTÈME', labelEn: 'SYSTEM', chip: 'bg-slate-500/10 text-slate-400 border-slate-500/20', dot: 'bg-slate-500' },
};


function poolHost(url: string): string {
  const match = url.match(/^(?:[a-z+]+:\/\/)?([^:/]+)/i);
  return match ? match[1] : url;
}

/**
 * Nom court et distinctif d'un pool.
 *
 * Six lignes qui affichent « eu.bch.findmyblock... » repetent surtout du
 * bruit : le prefixe de region et l'extension sont les memes partout. On ne
 * garde que ce qui distingue reellement un pool d'un autre — le domaine, et
 * le sous-domaine quand il porte une information (la chaine, ici « bch »).
 */
function poolLabel(url: string): string {
  const host = poolHost(url);
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  // Dernier label = extension, avant-dernier = domaine. On remonte d'un cran
  // de plus si ce label n'est pas un simple prefixe de region.
  const domain = parts[parts.length - 2];
  const previous = parts[parts.length - 3];
  const REGIONS = new Set(['eu', 'us', 'na', 'ap', 'asia', 'www', 'stratum', 'pool']);
  return previous && !REGIONS.has(previous.toLowerCase()) ? `${previous}.${domain}` : domain;
}

const FILTERS = ['all', 'online', 'issues'] as const;
type Filter = typeof FILTERS[number];

type SortKey = 'name' | 'hashrate' | 'temp' | 'power' | 'efficiency' | 'health';

/**
 * Mise en veille, arret et reprise.
 *
 * Un clic met en veille, un second arrete franchement, un troisieme reprend.
 * La veille se leve toute seule a la fin d'un creneau du calendrier ;
 * l'arret, lui, ne se leve que d'ici.
 */
/**
 * Cible tactile des boutons d'action d'une ligne : 40 px sur mobile (sous
 * 24 px, avant, trois icones collees se touchaient au doigt), compacte au
 * pointeur.
 */
const ACTION_BUTTON = 'focus-ring inline-flex items-center justify-center rounded min-w-10 min-h-10 md:min-w-7 md:min-h-7';

function PowerButton({ miner, onChange }: { miner: FleetMiner; onChange: (m: FleetMiner, mode: 'mining' | 'idle' | 'stopped') => Promise<void> }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const mode = miner.powerMode || 'mining';
  const next = mode === 'mining' ? 'idle' : mode === 'idle' ? 'stopped' : 'mining';

  const label = confirm
    ? next === 'idle'
      ? t(`Toucher encore pour mettre ${miner.name} en veille`, `Tap again to set ${miner.name} idle`)
      : t(`Toucher encore pour arrêter ${miner.name}`, `Tap again to stop ${miner.name}`)
    : mode === 'mining'
      ? t(`Mettre ${miner.name} en veille`, `Set ${miner.name} idle`)
      : mode === 'idle'
        ? t(`${miner.name} en veille — toucher pour arrêter`, `${miner.name} idle — tap to stop`)
        : t(`${miner.name} arrêté — toucher pour reprendre`, `${miner.name} stopped — tap to resume`);

  const tone = confirm
    ? 'text-rose-400 bg-rose-500/10 border border-rose-500/30'
    : mode === 'mining'
      ? 'text-slate-600 hover:text-amber-400'
      : mode === 'idle'
        ? 'text-amber-400 hover:text-rose-400'
        : 'text-rose-400 hover:text-emerald-400';

  return (
    <button
      type="button"
      disabled={busy}
      onClick={async (e) => {
        e.stopPropagation();
        if (busy) return;
        // Ralentir ou arreter un mineur se confirme (double toucher), comme le
        // redemarrage ; reprendre est sans risque et part tout de suite.
        if (next !== 'mining' && !confirm) {
          setConfirm(true);
          setTimeout(() => setConfirm(false), 3000);
          return;
        }
        setConfirm(false);
        setBusy(true);
        try { await onChange(miner, next); } finally { setBusy(false); }
      }}
      className={`${ACTION_BUTTON} transition-colors disabled:opacity-40 ${tone}`}
      aria-label={label}
      title={label}
    >
      {mode === 'mining' ? <Pause className="w-3.5 h-3.5" /> : mode === 'idle' ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
    </button>
  );
}

/** Bouton de redémarrage à double clic (évite les accidents). */
function RebootButton({ miner, onReboot }: { miner: FleetMiner; onReboot: (m: FleetMiner) => Promise<void> }) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    if (!confirm) {
      setConfirm(true);
      setTimeout(() => setConfirm(false), 3000);
      return;
    }
    setConfirm(false);
    setBusy(true);
    void onReboot(miner).finally(() => setBusy(false));
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      title={confirm ? t('Clique pour confirmer le redémarrage', 'Click to confirm reboot') : t('Redémarrer ce mineur', 'Reboot this miner')}
      aria-label={`${t('Redémarrer', 'Reboot')} ${miner.name}`}
      className={`${ACTION_BUTTON} transition-all ${
        confirm
          ? 'text-rose-400 bg-rose-500/10 border border-rose-500/30 opacity-100'
          : 'text-slate-600 hover:text-white'
      }`}
    >
      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
    </button>
  );
}

/** Bouton de suppression à double clic (retire le mineur de la flotte). */
function DeleteButton({ miner, onRemove }: { miner: FleetMiner; onRemove: (m: FleetMiner) => Promise<void> }) {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    if (!confirm) {
      setConfirm(true);
      setTimeout(() => setConfirm(false), 3000);
      return;
    }
    setConfirm(false);
    setBusy(true);
    void onRemove(miner).finally(() => setBusy(false));
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      title={confirm ? t('Clique pour confirmer la suppression', 'Click to confirm removal') : t('Retirer ce mineur de la flotte', 'Remove this miner from the fleet')}
      aria-label={`${t('Retirer', 'Remove')} ${miner.name}`}
      className={`${ACTION_BUTTON} transition-all ${
        confirm
          ? 'text-rose-400 bg-rose-500/10 border border-rose-500/30 opacity-100'
          : 'text-slate-600 hover:text-rose-400'
      }`}
    >
      <Trash2 className="w-3.5 h-3.5" />
    </button>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  const { toast } = useToast();
  const t = useT();
  const { lang } = useLang();
  const [profit, setProfit] = useState<ProfitPayload | null>(() => getPollCache<ProfitPayload>('profitability'));
  const [feed, setFeed] = useState<AlertEvent[]>(() => getPollCache<AlertEvent[]>('alerts-feed') ?? []);
  const [feedLoaded, setFeedLoaded] = useState(() => getPollCache('alerts-feed') !== null);
  const [scanning, setScanning] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  // Ajout manuel d'un mineur par IP (fonctionne même quand le scan échoue).
  const [showAdd, setShowAdd] = useState(false);
  // Selection multiple : agir sur plusieurs machines sans repeter le geste.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [addIp, setAddIp] = useState('');
  const [addPort, setAddPort] = useState('');
  const [addBusy, setAddBusy] = useState(false);

  const fetchFleet = useCallback(async () => {
    const res = await fetch('/api/miner/fleet');
    if (!res.ok) throw new Error('Fleet fetch failed');
    return await res.json() as FleetData;
  }, []);

  // cacheKey 'fleet' renders the last known data instantly when navigating
  // back to this tab; the poll then refreshes it in the background.
  // 5 s : au-dela du cache serveur (4 s), chaque requete obtient une mesure
  // fraiche sans faire interroger le materiel plus souvent que necessaire.
  const { data: fleetData, refetch } = useSmartPolling(fetchFleet, { intervalMs: 5_000, cacheKey: 'fleet' });
  const loading = !fleetData;

  // Profitability (60s)
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/miner/profitability');
        if (!res.ok) return;
        const json = await res.json();
        setPollCache('profitability', json);
        if (!cancelled) setProfit(json);
      } catch { /* ignore */ }
    };
    void load();
    const t = setInterval(load, 60_000);
    // Un reglage qui vient d'etre enregistre ne doit pas attendre le prochain
    // tour de boucle pour apparaitre.
    const unsubscribe = onConfigChanged(() => void load());
    return () => { cancelled = true; clearInterval(t); unsubscribe(); };
  }, []);

  // Live feed (60s)
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/alerts/history?limit=5');
        if (!res.ok) return;
        const json = await res.json();
        setPollCache('alerts-feed', (json.events || []) as AlertEvent[]);
        if (!cancelled) {
          setFeed((json.events || []) as AlertEvent[]);
          setFeedLoaded(true);
        }
      } catch { /* ignore */ }
    };
    void load();
    const t = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(t); };
  }, []);

  // Keyboard shortcut refresh (R)
  useEffect(() => {
    const handler = () => { void refetch(); };
    window.addEventListener('app:refresh', handler);
    return () => window.removeEventListener('app:refresh', handler);
  }, [refetch]);

  const runScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const res = await fetch('/api/miner/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoAdd: true }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.discovered) {
        toast('warning', t('Aucun mineur trouvé sur le réseau. En Docker/VLAN, utilise « Ajouter » par IP.', 'No miner found on the network. On Docker/VLAN, use “Add” by IP.'));
      } else {
        const added = data.added || 0;
        toast('success', t(`${data.discovered} mineur(s) trouvé(s)${added ? ` · ${added} ajouté(s)` : ''}`, `${data.discovered} miner(s) found${added ? ` · ${added} added` : ''}`));
      }
      await refetch();
    } catch { /* ignore */ }
    finally { setScanning(false); }
  };

  // Veille / arret / reprise d'un mineur.
  const handlePower = useCallback(async (miner: FleetMiner, mode: 'mining' | 'idle' | 'stopped') => {
    try {
      const res = await fetch('/api/miner/power', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minerId: miner.id,
          mode,
          frequencyMHz: miner.frequencyMHz,
          coreVoltageMV: miner.coreVoltageMV,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast('error', json.error || t('Commande refusée', 'Command refused'));
        return;
      }
      toast('success', mode === 'mining'
        ? t(`${miner.name} reprend`, `${miner.name} resuming`)
        : mode === 'idle'
          ? t(`${miner.name} en veille`, `${miner.name} idle`)
          : t(`${miner.name} arrêté`, `${miner.name} stopped`));
      void refetch();
    } catch {
      toast('error', t('Mineur injoignable', 'Miner unreachable'));
    }
  }, [refetch, toast, t]);

  const runAdd = async () => {
    const ip = addIp.trim();
    if (!ip || addBusy) return;
    setAddBusy(true);
    try {
      const res = await fetch('/api/miner/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip, port: addPort.trim() ? Number(addPort.trim()) : undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Ajout impossible');
      toast('success', `${data.miner?.name || ip} ${t('ajouté', 'added')}`);
      setShowAdd(false);
      setAddIp('');
      setAddPort('');
      await refetch();
    } catch (e) {
      toast('error', e instanceof Error ? e.message : t('Ajout impossible', 'Could not add miner'));
    } finally {
      setAddBusy(false);
    }
  };

  const fleet = useMemo(() => fleetData?.fleet ?? [], [fleetData]);
  const { theme } = useTheme();

  const toggleSelected = useCallback((id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** Applique une action a toute la selection, une machine a la fois. */
  const runBulk = useCallback(async (kind: 'mining' | 'idle' | 'stopped' | 'reboot') => {
    const ids = [...selected];
    if (!ids.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      if (kind === 'reboot') {
        const res = await fetch('/api/miner/batch-control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'reboot', minerIds: ids }),
        });
        if (!res.ok) throw new Error('batch failed');
        toast('success', t(`Redémarrage lancé sur ${ids.length} mineur(s)`, `Reboot sent to ${ids.length} miner(s)`));
      } else {
        // Une requete par machine : l'etat de veille est memorise mineur par
        // mineur, avec les reglages a restaurer.
        const byId = new Map(fleet.map((m) => [m.id, m]));
        const outcomes = await Promise.all(ids.map(async (id) => {
          const miner = byId.get(id);
          const res = await fetch('/api/miner/power', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              minerId: id,
              mode: kind,
              frequencyMHz: miner?.frequencyMHz,
              coreVoltageMV: miner?.coreVoltageMV,
            }),
          });
          return res.ok;
        }));
        const ok = outcomes.filter(Boolean).length;
        toast(ok === ids.length ? 'success' : ok > 0 ? 'warning' : 'error',
          t(`${ok}/${ids.length} mineur(s) mis à jour`, `${ok}/${ids.length} miner(s) updated`));
      }
      setSelected(new Set());
      void refetch();
    } catch {
      toast('error', t('Action groupée échouée', 'Bulk action failed'));
    } finally {
      setBulkBusy(false);
    }
  }, [selected, bulkBusy, fleet, refetch, toast, t]);

  const poolWorkers = useMemo(() => fleetData?.poolWorkers ?? [], [fleetData]);
  const totals = fleetData?.totals;
  const total = totals?.miners || 0;
  const online = totals?.online || 0;
  const offline = Math.max(0, total - online);
  const powerW = totals?.powerW || 0;

  const recommendations = useMemo(() => buildFleetRecommendations(fleet, total, t), [fleet, total, t]);
  const criticalCount = offline + recommendations.filter((r) => r.severity === 'critical').length;
  const warningCount = recommendations.filter((r) => r.severity === 'warning').length;
  const alertsCount = criticalCount + warningCount;

  // Aggregate fleet hashrate sparkline (sum per normalized index)
  const fleetSpark = useMemo(() => {
    const arrays = fleet.map((m) => m.sparkline24h || []).filter((a) => a.length > 1);
    if (!arrays.length) return [];
    const len = Math.max(...arrays.map((a) => a.length));
    return Array.from({ length: len }, (_, i) =>
      arrays.reduce((sum, a) => sum + (a[Math.min(a.length - 1, Math.floor((i / len) * a.length))] || 0), 0),
    );
  }, [fleet]);

  const sparkAvg = fleetSpark.length ? fleetSpark.reduce((s, v) => s + v, 0) / fleetSpark.length : 0;
  // Un hashrate brut ne se juge pas : il se compare. L'écart à la moyenne des
  // dernières 24 h est ce qui dit, d'un coup d'œil, si la flotte produit
  // normalement — bien mieux que le chiffre lui-même.
  const hashrateDrift = sparkAvg > 0 && (totals?.hashrateTHs || 0) > 0
    ? (((totals?.hashrateTHs || 0) - sparkAvg) / sparkAvg) * 100
    : null;
  // Efficacité de la flotte entière, en joules par térahash.
  const fleetEfficiency = (totals?.hashrateTHs || 0) > 0 && powerW > 0
    ? powerW / (totals?.hashrateTHs || 1)
    : null;

  // Probabilité de trouver au moins un bloc (processus de Poisson) :
  // λ = hashrate / (difficulté × 2^32) blocs/s, P(T) = 1 − e^(−λT).
  const blockOdds = useMemo(() => {
    const hashrateTHs = totals?.hashrateTHs || 0;
    const difficulty = profit?.crypto?.difficulty || 0;
    if (hashrateTHs <= 0 || difficulty <= 0) return null;
    const lambdaPerSec = (hashrateTHs * 1e12) / (difficulty * 2 ** 32);
    const horizons = [
      { labelFr: '24 heures', labelEn: '24 hours', seconds: 86_400 },
      { labelFr: '30 jours', labelEn: '30 days', seconds: 30 * 86_400 },
      { labelFr: '1 an', labelEn: '1 year', seconds: 365.25 * 86_400 },
      { labelFr: '5 ans', labelEn: '5 years', seconds: 5 * 365.25 * 86_400 },
      { labelFr: '10 ans', labelEn: '10 years', seconds: 10 * 365.25 * 86_400 },
    ].map((h) => ({ ...h, p: 1 - Math.exp(-lambdaPerSec * h.seconds) }));
    const expectedYears = 1 / (lambdaPerSec * 365.25 * 86_400);
    return { horizons, expectedYears, maxP: horizons[horizons.length - 1].p };
  }, [totals?.hashrateTHs, profit?.crypto?.difficulty]);

  const fmtOdds = (p: number) => {
    if (p >= 0.01) return `${(p * 100).toFixed(1)} %`;
    if (p >= 0.0001) return `${(p * 100).toFixed(3)} %`;
    return `${t('1 sur', '1 in')} ${fmtCompact(Math.round(1 / p))}`;
  };

  // Métrique clé du solo mining : le meilleur partage de la flotte (« ticket de loterie »).
  // Appuis des cartes KPI (mise en page findmyblock : un chiffre héros + deux sous-stats).

  // Lignes du tableau : filtre + recherche, puis tri choisi (ou problèmes d'abord par défaut)
  const visibleFleet = useMemo(() => {
    const temp = (m: FleetMiner) => m.latest?.tempMax ?? m.latest?.tempAvg ?? 0;
    let list = filter === 'online' ? fleet.filter((m) => m.online)
      : filter === 'issues' ? fleet.filter((m) => !m.online || temp(m) >= 85)
      : fleet;
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((m) =>
        m.name.toLowerCase().includes(q)
        || (m.model || '').toLowerCase().includes(q)
        || (m.ip || '').toLowerCase().includes(q));
    }
    if (sortKey) {
      const value = (m: FleetMiner): number | string => {
        switch (sortKey) {
          case 'name': return m.name.toLowerCase();
          case 'hashrate': return m.latest?.hashrateTHs || 0;
          case 'temp': return m.latest?.tempAvg || 0;
          case 'power': return m.latest?.powerW || 0;
          // Efficacite : J/TH, plus bas = meilleur. Un mineur sans hashrate
          // n'a pas d'efficacite definie — il part en fin de classement.
          case 'efficiency': {
            const hr = m.latest?.hashrateTHs || 0;
            const w = m.latest?.powerW || 0;
            return hr > 0 && w > 0 ? w / hr : Number.POSITIVE_INFINITY;
          }
          case 'health': return m.stats?.healthScore || 0;
        }
      };
      return [...list].sort((a, b) => {
        const av = value(a);
        const bv = value(b);
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return sortDir === 'asc' ? cmp : -cmp;
      });
    }
    return [...list].sort((a, b) => {
      if (a.online !== b.online) return a.online ? 1 : -1;
      return (a.stats?.healthScore ?? 100) - (b.stats?.healthScore ?? 100);
    });
  }, [fleet, filter, search, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      // asc après desc, puis retour au tri par défaut (problèmes d'abord)
      if (sortDir === 'desc') { setSortDir('asc'); return; }
      setSortKey(null);
      setSortDir('desc');
      return;
    }
    setSortKey(key);
    setSortDir(key === 'name' ? 'asc' : 'desc');
  };

  const handleReboot = useCallback(async (miner: FleetMiner) => {
    try {
      const res = await fetch('/api/miner/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reboot', minerId: miner.id }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || t('Redémarrage refusé', 'Reboot rejected'));
      toast('success', `${t('Redémarrage demandé', 'Reboot requested')} · ${miner.name}`);
    } catch (e) {
      toast('error', e instanceof Error ? e.message : t('Redémarrage échoué', 'Reboot failed'));
    }
  }, [toast, t]);

  const handleRemove = useCallback(async (miner: FleetMiner) => {
    try {
      const res = await fetch('/api/miner/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: miner.id }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || t('Suppression refusée', 'Removal rejected'));
      toast('success', `${miner.name} ${t('retiré de la flotte', 'removed from the fleet')}`);
      await refetch();
    } catch (e) {
      toast('error', e instanceof Error ? e.message : t('Suppression échouée', 'Removal failed'));
    }
  }, [toast, t, refetch]);

  const advisorTone = (severity: AdvisorRecommendation['severity']) => {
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
      <Head>
        <title>{t('Tableau de bord', 'Dashboard')} · FindMyMiners</title>
      </Head>

      {/* Global SVG Gradients for Sparklines */}
      <svg style={{ width: 0, height: 0, position: 'absolute' }} aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="sparkline-gradient" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>

      <div className="space-y-6">

      {/* Premier lancement : trois etapes plutot qu'un tableau de zeros. */}
      {!loading && total === 0 && <GettingStarted />}

      {/* Rangée KPI — trois questions, pas six chiffres : la flotte est-elle
          entière, produit-elle normalement, y a-t-il quelque chose à faire. */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6 stagger">

        {/* Flotte active */}
        <div className="kpi-card nova-glass p-5 flex flex-col min-h-[172px]">
          <div className="kicker">{t('Flotte active', 'Active fleet')}</div>
          <div className="num-hero mt-4">{loading ? '—' : <AnimatedNumber value={total} format={(n) => Math.round(n).toLocaleString()} />}</div>
          <div className="mt-auto pt-4 border-t border-white/[0.07] grid grid-cols-2 gap-3">
            <div>
              <div className="kicker-sm">{t('En ligne', 'Online')}</div>
              <div className="num-sub mt-1">{loading ? '—' : online}</div>
            </div>
            <div>
              <div className="kicker-sm">{t('Hors ligne', 'Offline')}</div>
              <div className={`num-sub mt-1 ${offline > 0 ? 'text-rose-400' : 'text-slate-500'}`}>{loading ? '—' : offline}</div>
            </div>
          </div>
        </div>

        {/* Hashrate */}
        <div className="kpi-card nova-glass p-5 flex flex-col min-h-[172px] group">
          <div className="kicker">
            Hashrate
            <Hint>{t('La puissance de calcul de toute la flotte : combien d’essais par seconde pour trouver un bloc. 1 TH/s = mille milliards d’essais par seconde.', 'The computing power of your whole fleet: how many guesses per second at finding a block. 1 TH/s = a trillion guesses per second.')}</Hint>
          </div>
          <div className="num-hero mt-4 flex items-baseline gap-1.5">
            {loading ? '—' : <AnimatedNumber value={totals?.hashrateTHs || 0} format={(n) => n.toFixed(1)} />}
            <span className="num-hero-unit">TH/s</span>
            {hashrateDrift !== null && (
              <span className={`num-hero-unit ${hashrateDrift <= -5 ? 'text-amber-400' : hashrateDrift >= 5 ? 'text-emerald-400' : ''}`}>
                {hashrateDrift >= 0 ? '+' : ''}{hashrateDrift.toFixed(0)} %
              </span>
            )}
          </div>
          <div className="h-7 w-full mt-3">
            {fleetSpark.length > 1 ? (
              <SmoothSpark data={fleetSpark} width={100} height={28} />
            ) : (
              <svg viewBox="0 0 100 28" preserveAspectRatio="none" className="w-full h-full">
                <line x1="0" y1="24" x2="100" y2="24" className="nova-sparkline-stroke-dim" />
              </svg>
            )}
          </div>
          <div className="mt-auto pt-4 border-t border-white/[0.07] grid grid-cols-2 gap-3">
            <div>
              <div className="kicker-sm">{t('Conso', 'Power')}</div>
              <div className="num-sub mt-1">{loading ? '—' : <AnimatedNumber value={powerW} format={(n) => `${n.toFixed(0)} W`} />}</div>
            </div>
            <div>
              <div className="kicker-sm">
                {t('Efficacité', 'Efficiency')}
                <Hint>{t('Joules par terahash : l’électricité dépensée pour chaque TH calculé. Plus c’est bas, mieux c’est — sous 20 J/TH, c’est excellent.', 'Joules per terahash: the electricity spent for each TH computed. Lower is better — under 20 J/TH is excellent.')}</Hint>
              </div>
              <div className="num-sub mt-1">{fleetEfficiency !== null ? `${fleetEfficiency.toFixed(1)} J/TH` : '—'}</div>
            </div>
          </div>
        </div>

        {/* Alertes actives */}
        <div className="kpi-card nova-glass p-5 flex flex-col min-h-[172px]">
          <div className="kicker">
            {t('Alertes actives', 'Active alerts')}
            <Hint>{t('Critique : à traiter maintenant (mineur hors ligne, surchauffe). Avertissement : à surveiller. Le détail est dans Alertes & Analyse.', 'Critical: deal with it now (miner offline, overheating). Warning: keep an eye on it. Details live in Alerts & Analysis.')}</Hint>
          </div>
          <div className={`num-hero mt-4 ${criticalCount > 0 ? 'text-rose-400' : ''}`}>{loading ? '—' : <AnimatedNumber value={alertsCount} format={(n) => String(Math.round(n))} />}</div>
          <div className="mt-auto pt-4 border-t border-white/[0.07] grid grid-cols-2 gap-3">
            <div>
              <div className="kicker-sm">{t('Critiques', 'Critical')}</div>
              <div className={`num-sub mt-1 ${criticalCount > 0 ? 'text-rose-400' : 'text-slate-500'}`}>{criticalCount}</div>
            </div>
            <div>
              <div className="kicker-sm">{t('Avertissements', 'Warnings')}</div>
              <div className={`num-sub mt-1 ${warningCount > 0 ? 'text-amber-400' : 'text-slate-500'}`}>{warningCount}</div>
            </div>
          </div>
        </div>

      </section>

      {/* Mempool : la flotte dessinée en blocs, comme un explorateur. */}
      {theme === 'mempool' && fleet.length > 0 && <FleetBlocks miners={fleet} />}

      {/* Grille principale */}
      {/* Le tableau a huit colonnes : il prend toute la largeur jusqu'aux très
          grands écrans, la loterie et le flux se rangent côte à côte dessous. */}
      <div className="grid grid-cols-1 2xl:grid-cols-12 gap-6 stagger">

        {/* Center Fleet Table */}
        <div className="2xl:col-span-8 nova-glass flex flex-col overflow-hidden relative min-h-[260px]">

          {/* Table Toolbar */}
          {/* Titre et outils passent a la ligne quand la place manque, au lieu
              de se chevaucher. */}
          <div className="min-h-[76px] flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 sm:px-6 py-4 border-b border-white/[0.07] bg-white/[0.01] shrink-0">
            <div className="flex items-center gap-3 shrink-0">
              <div>
                <div className="kicker">{t('Flotte', 'Fleet')}</div>
                <h2 className="panel-title">{t('Mes mineurs', 'My miners')}</h2>
              </div>
              {fleetData?.ocActiveTier ? (
                <Link
                  href="/overclock"
                  className={`text-[11px] font-mono font-semibold border px-1.5 py-0.5 rounded ${TIER_META[fleetData.ocActiveTier.tier].chip} ${TIER_META[fleetData.ocActiveTier.tier].text}`}
                  title={`${t('Planification overclock active — palier', 'Overclock schedule active — tier')} ${TIER_META[fleetData.ocActiveTier.tier].label} (${fleetData.ocActiveTier.source === 'window' ? fleetData.ocActiveTier.label : t('hors créneau', 'default')})`}
                >
                  {TIER_META[fleetData.ocActiveTier.tier].emoji} {TIER_META[fleetData.ocActiveTier.tier].label.toUpperCase()}
                </Link>
              ) : fleetData?.nightModeActive && (
                <span className="text-[11px] font-mono font-semibold border px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-400 border-blue-500/20" title={t('Le planning nuit (ventilation / mode réduit) est actuellement appliqué', 'Night schedule (reduced fan/mode) is currently applied')}>
                  🌙 {t('MODE NUIT', 'NIGHT MODE')}
                </span>
              )}
              {fleetData?.vacationMode && (
                <span className="text-[11px] font-mono font-semibold border px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-500 border-amber-500/20" title={t("Mode vacances : l'auto-reboot et les automatismes sont suspendus", 'Vacation mode: auto-reboot and automations are paused')}>
                  ✈ {t('VACANCES', 'VACATION')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
              <div className="relative flex-1 min-w-[140px] sm:flex-none">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('Rechercher un mineur...', 'Search a miner...')}
                  className="focus-ring bg-obsidian-950 border border-white/10 rounded-md py-1 pl-8 pr-3 text-xs text-slate-200 w-full sm:w-48 md:w-64 placeholder:text-slate-600"
                />
              </div>
              <div className="flex items-center rounded border border-white/10 overflow-hidden" role="group" aria-label={t('Filtrer la flotte', 'Filter the fleet')}>
                {FILTERS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    aria-pressed={filter === f}
                    className={`focus-ring px-2.5 py-1.5 text-[11px] font-mono uppercase tracking-wider transition-colors ${
                      filter === f
                        ? 'bg-btc-500/15 text-btc-400'
                        : 'text-slate-500 hover:text-slate-200 hover:bg-white/[0.03]'
                    }`}
                  >
                    {f === 'all' ? t('Tous', 'All') : f === 'online' ? t('En ligne', 'Online') : t('Problèmes', 'Issues')}
                  </button>
                ))}
              </div>
              <div className="hidden sm:block w-px h-5 bg-white/10 mx-0.5" />
              <button
                type="button"
                onClick={() => setShowAdd(true)}
                className="focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border bg-btc-500/10 border-btc-500/30 text-btc-400 hover:bg-btc-500/20 transition-colors text-xs font-semibold"
                title={t('Ajouter un mineur par son IP', 'Add a miner by IP')}
              >
                <Plus className="w-3.5 h-3.5" /> {t('Ajouter', 'Add')}
              </button>
              <button
                type="button"
                onClick={() => void refetch()}
                className="focus-ring p-1.5 rounded border bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                aria-label={t('Rafraîchir', 'Refresh')}
                title={t('Rafraîchir les données', 'Refresh data')}
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>
          </div>


          {/* Actions groupees : n'apparait qu'une fois une machine cochee, pour
              ne pas occuper la place en permanence. */}
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-5 sm:px-6 py-3 border-b border-white/[0.07] bg-btc-500/[0.04]">
              <span className="text-xs font-mono text-btc-400 mr-1">
                {selected.size} {t('sélectionné', 'selected')}{selected.size > 1 ? 's' : ''}
              </span>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void runBulk('idle')}
                className="focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-slate-300 hover:bg-white/[0.05] transition-colors disabled:opacity-40"
              >
                <Pause className="w-3.5 h-3.5" /> {t('Mettre en veille', 'Set idle')}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void runBulk('mining')}
                className="focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-slate-300 hover:bg-white/[0.05] transition-colors disabled:opacity-40"
              >
                <Play className="w-3.5 h-3.5" /> {t('Reprendre', 'Resume')}
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void runBulk('reboot')}
                className="focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-slate-300 hover:bg-white/[0.05] transition-colors disabled:opacity-40"
              >
                <RefreshCw className="w-3.5 h-3.5" /> {t('Redémarrer', 'Reboot')}
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="focus-ring ml-auto text-[11px] text-slate-500 hover:text-slate-200 transition-colors"
              >
                {t('Tout désélectionner', 'Clear selection')}
              </button>
            </div>
          )}

          {/* Liste en cartes, sous md : huit colonnes en « nowrap » ne tiennent
              pas sur un telephone, et un defilement horizontal cache la moitie
              des chiffres. Meme donnees, empilees. */}
          <div className="md:hidden divide-y divide-white/[0.06]">
            {visibleFleet.map((miner) => {
              const temp = miner.latest?.tempAvg || 0;
              const hr = miner.latest?.hashrateTHs || 0;
              const power = miner.latest?.powerW || 0;
              const health = miner.stats?.healthScore || 0;
              const efficiency = hr > 0 && power > 0 ? power / hr : null;
              const diff = miner.latest?.bestShare || 0;
              const warn = miner.online && (temp >= 80 || (health > 0 && health < 60));

              return (
                <div
                  key={miner.id}
                  onClick={() => router.push(`/miners/${miner.id}`)}
                  className={`px-5 py-4 active:bg-white/[0.03] transition-colors ${!miner.online ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      aria-label={t(`Sélectionner ${miner.name}`, `Select ${miner.name}`)}
                      checked={selected.has(miner.id)}
                      onChange={() => toggleSelected(miner.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="w-4 h-4 accent-btc-500 shrink-0"
                    />
                    <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      !miner.online ? 'bg-slate-600'
                      : health > 0 && health < 70 ? 'bg-rose-500'
                      : warn || (health > 0 && health < 90) ? 'bg-amber-500'
                      : 'bg-btc-500'
                    }`} />
                    <span className="font-sans font-medium text-slate-200 truncate">{miner.name}</span>
                    {!miner.online && (
                      <span className="bg-rose-500/10 text-rose-500 text-[11px] px-1 rounded border border-rose-500/20 shrink-0">{t('PANNE', 'DOWN')}</span>
                    )}
                    <span className="ml-auto font-mono text-sm text-slate-100 shrink-0">{miner.online ? fmtHash(hr) : '—'}</span>
                  </div>

                  <div className="mt-2.5 flex items-center gap-4 font-mono text-[11px] text-slate-500 flex-wrap">
                    <span className={temp >= 85 ? 'text-rose-500 font-bold' : temp >= 75 ? 'text-amber-400' : ''}>
                      {temp > 0 ? `${temp.toFixed(0)}°C` : '—'}
                    </span>
                    <span>{power > 0 ? `${power.toFixed(0)} W` : '—'}</span>
                    {efficiency !== null && <span>{efficiency.toFixed(1)} J/TH</span>}
                    {diff > 0 && <span className="text-gold-400 font-semibold">{formatDiff(diff)}</span>}
                    <span className="truncate">{miner.poolUrl ? poolLabel(miner.poolUrl) : '—'}</span>
                  </div>

                  <div className="mt-3 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <PowerButton miner={miner} onChange={handlePower} />
                    <RebootButton miner={miner} onReboot={handleReboot} />
                    <DeleteButton miner={miner} onRemove={handleRemove} />
                  </div>
                </div>
              );
            })}

            {poolWorkers.map((worker) => (
              <div key={worker.id} className="px-5 py-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-1.5 h-1.5 rounded-full bg-copper-500 shrink-0" />
                  <span className="font-sans font-medium text-slate-300 truncate">{worker.name}</span>
                  <span className="kicker-sm shrink-0" style={{ letterSpacing: '1px' }}>{t('vu par le pool', 'seen by pool')}</span>
                  <span className="ml-auto font-mono text-sm text-slate-100 shrink-0">{fmtHash(worker.hashrateTHs)}</span>
                </div>
                <div className="mt-2.5 flex items-center gap-4 font-mono text-[11px] text-slate-500 flex-wrap">
                  <span>{worker.userAgent}</span>
                  {worker.bestShare > 0 && <span className="text-gold-400 font-semibold">{formatDiff(worker.bestShare)}</span>}
                  <span className="truncate">{worker.walletAddress.slice(0, 8)}…{worker.walletAddress.slice(-4)}</span>
                </div>
              </div>
            ))}
          </div>

          {/* Table Container (Scrollable) */}
          <div className="hidden md:block flex-1 min-h-0 overflow-auto relative">
            <table className="nova-table w-full text-left font-mono text-xs whitespace-nowrap">
              <thead className="text-[11px] uppercase tracking-wider text-slate-500 sticky top-0 z-10">
                <tr>
                  <th className="py-4 pl-5 pr-2 w-9">
                    <input
                      type="checkbox"
                      aria-label={t('Tout sélectionner', 'Select all')}
                      checked={visibleFleet.length > 0 && visibleFleet.every((m) => selected.has(m.id))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(visibleFleet.map((m) => m.id)) : new Set())}
                      className="w-3.5 h-3.5 accent-btc-500 cursor-pointer align-middle"
                    />
                  </th>
                  <th className="py-3.5 px-4 w-10 font-semibold"><span className="sr-only">{t('État', 'Status')}</span></th>
                  {([
                    ['name', 'Mineur', 'Miner', ''],
                    [null, 'Pool', 'Pool', ''],
                    ['hashrate', 'Hashrate', 'Hashrate', 'text-right'],
                    ['temp', 'Temp', 'Temp', 'text-right'],
                    ['efficiency', 'Conso · Effic.', 'Power · Effic.', 'text-right'],
                    [null, 'Meilleur diff', 'Best diff', 'text-right'],
                  ] as [SortKey | null, string, string, string][]).map(([key, fr, en, align]) => (
                    <th key={fr} className={`py-3.5 px-4 font-semibold ${align}`}>
                      {key ? (
                        <button
                          type="button"
                          onClick={() => toggleSort(key)}
                          className={`focus-ring inline-flex items-center gap-1 uppercase tracking-wider transition-colors ${sortKey === key ? 'text-slate-200' : 'hover:text-slate-300'}`}
                        >
                          {t(fr, en)}
                          {sortKey === key
                            ? (sortDir === 'asc' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)
                            : <ChevronUp className="w-3 h-3 opacity-25" />}
                        </button>
                      ) : t(fr, en)}
                      {en === 'Best diff' && (
                        <Hint>{t('Le share le plus difficile jamais trouvé par ce mineur. Si un jour il dépasse la difficulté du réseau, c’est un bloc.', 'The hardest share this miner has ever found. If it ever beats the network difficulty, that’s a block.')}</Hint>
                      )}
                    </th>
                  ))}
                  <th className="py-3.5 px-4 font-semibold text-center w-10"><span className="sr-only">{t('Actions', 'Actions')}</span></th>
                </tr>
              </thead>

              {loading ? (
                <tbody className="divide-y divide-white/[0.03]">
                  {[0, 1, 2, 3].map((i) => (
                    <tr key={i} className="nova-shimmer">
                      <td className="py-4 px-4" colSpan={9}>
                        <div className={`h-4 bg-white/5 rounded ${i === 1 ? 'w-11/12' : i === 3 ? 'w-10/12' : 'w-full'}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ) : total === 0 ? (
                <tbody>
                  <tr>
                    <td colSpan={9} className="py-24 text-center">
                      <div className="inline-flex items-center justify-center w-12 h-12 rounded-full border border-dashed border-slate-600 mb-4 bg-obsidian-950">
                        <Radar className="w-5 h-5 text-slate-500" />
                      </div>
                      <h3 className="text-slate-300 font-sans font-semibold mb-1 text-sm">{t('Aucun mineur détecté', 'No miner detected')}</h3>
                      <p className="text-slate-500 font-sans text-xs mb-4">{t('Scanne le réseau, ou ajoute un mineur par son IP.', 'Scan the network, or add a miner by its IP.')}</p>
                      <div className="flex items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={runScan}
                          disabled={scanning}
                          className="focus-ring bg-white text-obsidian-950 font-sans font-semibold text-xs px-4 py-2 rounded shadow hover:bg-slate-200 transition-colors active:scale-95 disabled:opacity-60"
                        >
                          {scanning ? t('Scan du réseau...', 'Scanning...') : t('Lancer un scan réseau', 'Scan the network')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAdd(true)}
                          className="focus-ring font-sans font-semibold text-xs px-4 py-2 rounded border border-btc-500/30 bg-btc-500/10 text-btc-400 hover:bg-btc-500/20 transition-colors active:scale-95"
                        >
                          {t('Ajouter manuellement', 'Add manually')}
                        </button>
                      </div>
                      <Link
                        href="/discover"
                        className="focus-ring inline-block mt-4 font-sans text-[11px] text-slate-500 hover:text-btc-400 transition-colors"
                      >
                        {t('Ou ouvrir l’assistant de découverte guidé', 'Or open the guided discovery wizard')} →
                      </Link>
                    </td>
                  </tr>
                </tbody>
              ) : (
                <tbody className="divide-y divide-white/[0.03]">
                  {visibleFleet.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-500 font-sans text-xs">
                        {t('Aucun mineur ne correspond à ce filtre.', 'No miner matches this filter.')}
                      </td>
                    </tr>
                  )}
                  {visibleFleet.map((miner) => {
                    const temp = miner.latest?.tempAvg || 0;
                    const hr = miner.latest?.hashrateTHs || 0;
                    const baseline = miner.stats?.avgHashrate24h || 0;
                    const ratio = baseline > 0 ? Math.min(100, Math.round((hr / baseline) * 100)) : (hr > 0 ? 100 : 0);
                    const health = miner.stats?.healthScore || 0;
                    const power = miner.latest?.powerW || 0;
                    // J/TH = W / (TH/s). Indefini sans hashrate ou sans mesure de conso.
                    const efficiency = hr > 0 && power > 0 ? power / hr : null;
                    // Reperes usuels du minage domestique SHA-256 : sous 20 J/TH
                    // on est dans le haut du panier, au-dela de 40 c'est une
                    // machine ancienne ou mal reglee.
                    const effTone = efficiency === null ? 'text-slate-500'
                      : efficiency <= 20 ? 'text-emerald-400'
                      : efficiency <= 40 ? 'text-slate-300'
                      : 'text-amber-400';
                    const diff = miner.latest?.bestShare || 0;
                    const poolAlive = miner.online && (miner.latest?.poolAlive ?? true);
                    const warn = miner.online && (temp >= 80 || (health > 0 && health < 60));
                    const tempTone = !miner.online ? 'text-slate-500'
                      : temp >= 85 ? 'font-bold text-rose-500'
                      : temp >= 75 ? 'text-amber-400'
                      : 'text-slate-300';
                    const barTone = warn ? 'bg-amber-400' : 'bg-btc-500';
                    const hrTone = !miner.online ? 'text-slate-500' : warn ? 'text-amber-400' : 'text-slate-200';

                    return (
                      <tr
                        key={miner.id}
                        onClick={() => router.push(`/miners/${miner.id}`)}
                        className={`hover:bg-white/[0.02] transition-colors group cursor-pointer ${!miner.online ? 'opacity-60 bg-white/[0.01]' : ''}`}
                      >
                        <td className="py-4 pl-5 pr-2" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={t(`Sélectionner ${miner.name}`, `Select ${miner.name}`)}
                            checked={selected.has(miner.id)}
                            onChange={() => toggleSelected(miner.id)}
                            className="w-3.5 h-3.5 accent-btc-500 cursor-pointer align-middle"
                          />
                        </td>
                        <td className="py-3.5 px-4">
                          {/* La sante tenait une colonne entiere pour un score
                              qui vaut 95 a 100 sur toute la flotte. Elle tient
                              desormais dans la couleur de la pastille, qui se
                              lit sans bouger les yeux. */}
                          <div
                            className={`w-1.5 h-1.5 rounded-full ${
                              !miner.online ? 'bg-slate-600'
                              : health > 0 && health < 70 ? 'bg-rose-500 dot-glow-rose'
                              : warn || (health > 0 && health < 90) ? 'bg-amber-500 dot-glow-amber'
                              : 'bg-btc-500 dot-glow-btc'
                            }`}
                            title={miner.online && health > 0 ? t(`Santé ${health}/100`, `Health ${health}/100`) : undefined}
                          />
                        </td>
                        <td className={`py-3.5 px-4 ${!miner.online ? 'text-slate-500' : ''}`}>
                          <div className={`font-medium font-sans flex items-center gap-2 ${miner.online ? 'text-slate-200' : ''}`}>
                            {miner.name}
                            {!miner.online && (
                              <span className="bg-rose-500/10 text-rose-500 text-[11px] px-1 rounded border border-rose-500/20">{t('PANNE', 'DOWN')}</span>
                            )}
                          </div>
                          {/* Sept mineurs sur neuf portent le nom de leur
                              modele : l'afficher deux fois n'apprend rien. */}
                          {miner.model && miner.model !== miner.name && (
                            <div className="text-[11px] text-slate-500">{miner.model}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-1.5">
                            <div className={`w-1 h-1 rounded-full ${poolAlive ? 'bg-copper-500' : 'bg-rose-500'}`} />
                            {poolAlive ? (
                              <span className="text-slate-400">{miner.poolUrl ? poolLabel(miner.poolUrl) : '—'}</span>
                            ) : (
                              <span className="text-rose-400">{t('pool injoignable', 'pool unreachable')}</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          <div className={`flex items-center justify-end gap-2 ${hrTone}`}>
                            <span>{miner.online ? fmtHash(hr) : '—'}</span>
                            {miner.online ? (
                              <div className="w-10 h-1 bg-white/10 rounded-full overflow-hidden flex-shrink-0" title={`${ratio}% de la baseline`}>
                                <div className={`h-full ${barTone}`} style={{ width: `${ratio}%` }} />
                              </div>
                            ) : (
                              <div className="w-10 h-1 rounded-full overflow-hidden flex-shrink-0 flex items-center">
                                <svg viewBox="0 0 10 1" className="w-full h-full" preserveAspectRatio="none">
                                  <line x1="0" y1="0.5" x2="10" y2="0.5" className="nova-sparkline-stroke-dim" strokeWidth="2" />
                                </svg>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className={`py-3.5 px-4 text-right ${tempTone}`}>{temp > 0 ? `${temp.toFixed(0)}°C` : '—'}</td>
                        {/* Conso et efficacite disent la meme chose sous deux
                            angles : elles tiennent dans une colonne. */}
                        <td className="py-3.5 px-4 text-right" title={efficiency !== null ? t(`${efficiency.toFixed(1)} joules par terahash — plus bas est meilleur`, `${efficiency.toFixed(1)} joules per terahash — lower is better`) : undefined}>
                          <span className={!miner.online ? 'text-slate-500' : 'text-slate-400'}>
                            {power > 0 ? <>{power.toFixed(0)}<span className="text-slate-600"> W</span></> : '—'}
                          </span>
                          {efficiency !== null && (
                            <>
                              <span className="text-slate-700"> · </span>
                              <span className={!miner.online ? 'text-slate-500' : effTone}>{efficiency.toFixed(1)}<span className="text-slate-600"> J/TH</span></span>
                            </>
                          )}
                        </td>
                        <td className={`py-3.5 px-4 text-right font-semibold ${diff > 0 ? 'text-gold-400' : 'text-slate-500'}`}>{diff > 0 ? formatDiff(diff) : '—'}</td>
                        <td className="py-3.5 px-4 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <PowerButton miner={miner} onChange={handlePower} />
                            <RebootButton miner={miner} onReboot={handleReboot} />
                            <DeleteButton miner={miner} onRemove={handleRemove} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {/* Mineurs vus par le pool, sans accès local : pas d'action
                      possible, et les colonnes qu'on ne peut pas mesurer
                      restent vides plutôt que remplies de zéros trompeurs. */}
                  {poolWorkers.map((worker) => (
                    <tr key={worker.id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-4 pl-5 pr-2" />
                      <td className="py-3.5 px-4">
                        <div className="w-1.5 h-1.5 rounded-full bg-copper-500" />
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium font-sans flex items-center gap-2 text-slate-300">
                          {worker.name}
                          <span className="kicker-sm" style={{ letterSpacing: '1px' }}>{t('vu par le pool', 'seen by pool')}</span>
                        </div>
                        <div className="text-[11px] text-slate-500">{worker.userAgent}</div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-500" title={worker.walletAddress}>
                        {worker.walletAddress.slice(0, 8)}…{worker.walletAddress.slice(-4)}
                      </td>
                      <td className="py-3.5 px-4 text-right text-slate-300">{fmtHash(worker.hashrateTHs)}</td>
                      <td className="py-3.5 px-4 text-right text-slate-600">—</td>
                      <td className="py-3.5 px-4 text-right text-slate-600">—</td>
                      <td className={`py-3.5 px-4 text-right font-semibold ${worker.bestShare > 0 ? 'text-gold-400' : 'text-slate-500'}`}>
                        {worker.bestShare > 0 ? formatDiff(worker.bestShare) : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-center text-slate-600">—</td>
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        </div>

        {/* Right Column Panels */}
        <aside className="2xl:col-span-4 grid gap-6 lg:grid-cols-2 2xl:grid-cols-1 content-start">

          {/* Probabilité de bloc (loterie solo) */}
          <div className="nova-glass p-6">
            <div className="mb-3">
              <div className="kicker flex items-center gap-2">
                <Dices className="w-3.5 h-3.5 text-copper-500" /> {t('Probabilité de bloc', 'Block odds')}
              </div>
              <h3 className="panel-title">{t('Loterie solo', 'Solo lottery')}</h3>
              {/* Sous le titre plutôt qu'à sa droite, où la colonne étroite
                  la coupait en trois lignes. */}
              {blockOdds && (
                <div className="mt-1 text-[11px] text-slate-500 font-mono">
                  {(totals?.hashrateTHs || 0).toFixed(1)} TH/s {t('vs diff réseau', 'vs network diff')}
                </div>
              )}
            </div>
            <p className="text-[13px] leading-relaxed text-slate-400 font-sans mt-0 mb-4">
              {t('Chance de trouver au moins un bloc en minant en continu au hashrate actuel — le solo est une loterie, chaque hash est un ticket.', 'Odds of finding at least one block mining continuously at the current hashrate — solo is a lottery, every hash is a ticket.')}
            </p>
            {!blockOdds ? (
              <div className="text-xs text-slate-600 font-sans">
                {t('En attente du hashrate et de la difficulté réseau...', 'Waiting for hashrate and network difficulty...')}
              </div>
            ) : (
              <>
                <div className="space-y-2.5">
                  {blockOdds.horizons.map((h) => (
                    <div key={h.labelEn} className="flex items-center gap-3">
                      <span className="text-[11px] font-sans text-slate-400 w-20 shrink-0">{t(h.labelFr, h.labelEn)}</span>
                      <div className="flex-1 h-1 bg-white/10 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-btc-500 rounded-full"
                          style={{ width: `${Math.max(1.5, (h.p / blockOdds.maxP) * 100)}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-mono font-semibold text-slate-200 w-24 text-right shrink-0">
                        {fmtOdds(h.p)}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="mt-4 pt-3 border-t border-white/5 text-[11px] font-mono text-slate-500">
                  {t('Temps moyen statistique', 'Statistical mean time')} :{' '}
                  <span className="text-btc-500 font-semibold">
                    {blockOdds.expectedYears >= 1
                      ? `≈ ${fmtCompact(Math.round(blockOdds.expectedYears))} ${t('an', 'yr')}${blockOdds.expectedYears >= 2 ? 's' : ''}`
                      : `≈ ${Math.max(1, Math.round(blockOdds.expectedYears * 12))} ${t('mois', 'months')}`}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Recent Alerts Feed */}
          <div className="nova-glass p-6 flex-1 max-h-[360px] flex flex-col">
            <div className="flex items-start justify-between mb-5 border-b border-white/[0.07] pb-3">
              <div>
                <div className="kicker">{t('Flux en direct', 'Live feed')}</div>
                <h3 className="panel-title">{t('Derniers événements', 'Latest events')}</h3>
              </div>
              <Link href="/alerts" className="focus-ring text-[11px] uppercase font-semibold text-btc-500 hover:text-white transition-colors">
                {t('Tout voir', 'View all')} →
              </Link>
            </div>
            <div className="space-y-5 overflow-y-auto flex-1 pr-2 pb-2">
              {feedLoaded && feed.length === 0 && (
                <div className="text-xs text-slate-500 font-sans">{t('Aucun événement récent.', 'No recent events.')}</div>
              )}
              {feed.map((event) => {
                const tone = FEED_TONES[event.type] || FEED_TONES['daily-report'];
                return (
                  <div key={`${event.ts}-${event.minerId}-${event.type}`} className="flex gap-3">
                    <div className="mt-1"><div className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} /></div>
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-[11px] font-mono font-semibold border px-1 py-0.5 rounded ${tone.chip}`}>{t(tone.label, tone.labelEn)}</span>
                        <span className="text-[11px] text-slate-500 font-mono">{formatTime(event.ts, lang)}</span>
                      </div>
                      <p className="text-xs text-slate-300 whitespace-normal break-words">{event.message}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

        </aside>

      </div>

      </div>

      {/* Modal d'ajout manuel d'un mineur par IP */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" data-modal-overlay onClick={() => { if (!addBusy) setShowAdd(false); }}>
          <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
          <div className="relative w-full max-w-md nova-glass rounded-2xl p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 mb-1">
              <Plus className="w-5 h-5 text-btc-500" />
              <h3 className="text-base font-semibold text-slate-100">{t('Ajouter un mineur', 'Add a miner')}</h3>
              <button onClick={() => setShowAdd(false)} className="ml-auto p-1 text-slate-500 hover:text-slate-200"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-[13px] text-slate-400 mb-4">{t('Le scan trouve seul les mineurs du réseau local. Passe par l’adresse IP quand il n’y arrive pas : Docker, VLAN, autre sous-réseau.', 'The scan finds local miners on its own. Use the IP address when it cannot: Docker, VLAN, another subnet.')}</p>

            <button
              onClick={() => { setShowAdd(false); void runScan(); }}
              disabled={scanning}
              className="focus-ring w-full mb-5 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-btc-500/15 text-btc-300 border border-btc-500/30 hover:bg-btc-500/25 transition-colors disabled:opacity-50"
            >
              <Radar className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? t('Scan du réseau…', 'Scanning…') : t('Scanner le réseau', 'Scan the network')}
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="h-px flex-1 bg-white/10" />
              <span className="kicker-sm">{t('ou par adresse', 'or by address')}</span>
              <div className="h-px flex-1 bg-white/10" />
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[12px] text-slate-400 mb-1.5">{t('Adresse IP', 'IP address')}</label>
                <input
                  value={addIp}
                  onChange={(e) => setAddIp(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void runAdd(); }}
                  placeholder="192.168.1.50"
                  autoFocus
                  className="focus-ring w-full bg-obsidian-950 border border-white/10 rounded-lg py-2 px-3 text-sm text-slate-200 font-mono"
                />
              </div>
              <div>
                <label className="block text-[12px] text-slate-400 mb-1.5">{t('Port', 'Port')} <span className="text-slate-600">({t('optionnel', 'optional')})</span></label>
                <input
                  value={addPort}
                  onChange={(e) => setAddPort(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void runAdd(); }}
                  placeholder="auto · 80 (AxeOS) · 4028 (Avalon/CGMiner)"
                  className="focus-ring w-full bg-obsidian-950 border border-white/10 rounded-lg py-2 px-3 text-sm text-slate-200 font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <Link href="/discover" className="focus-ring mr-auto self-center text-[12px] text-slate-500 hover:text-btc-400 transition-colors">
                {t('Assistant guidé', 'Guided wizard')} →
              </Link>
              <button onClick={() => setShowAdd(false)} className="focus-ring px-4 py-2 rounded-lg text-sm text-slate-300 border border-white/10 hover:bg-white/[0.04]">{t('Annuler', 'Cancel')}</button>
              <button
                onClick={() => void runAdd()}
                disabled={addBusy || !addIp.trim()}
                className="focus-ring px-4 py-2 rounded-lg text-sm font-semibold bg-btc-500/20 text-btc-300 border border-btc-500/40 hover:bg-btc-500/30 transition-colors disabled:opacity-50"
              >
                {addBusy ? t('Détection…', 'Detecting…') : t('Ajouter', 'Add')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Guide du premier lancement, affiché tant que la flotte est vide. */
function GettingStarted() {
  const t = useT();
  const steps = [
    {
      href: '/discover',
      title: t('Ajoute tes mineurs', 'Add your miners'),
      text: t('Un scan trouve seul les Bitaxe, NerdAxe, Avalon et autres sur ton réseau. Ou saisis une adresse IP.', 'A scan finds Bitaxe, NerdAxe, Avalon and others on your network by itself. Or type an IP address.'),
    },
    {
      href: '/pools',
      title: t('Choisis un pool', 'Pick a pool'),
      text: t('C’est là que tes mineurs envoient leur travail. Une liste de pools solo vérifiés t’attend.', 'That’s where your miners send their work. A list of verified solo pools is ready for you.'),
    },
    {
      href: '/settings?tab=energy',
      title: t('Indique ton tarif', 'Set your tariff'),
      text: t('Pour savoir ce que ta flotte coûte vraiment. Les tarifs EDF sont déjà intégrés.', 'To know what your fleet really costs. French regulated tariffs are built in.'),
    },
  ];
  return (
    <section className="nova-glass p-6 relative overflow-hidden">
      <div className="kicker">{t('Bienvenue', 'Welcome')}</div>
      <h2 className="panel-title">{t('Bien démarrer en trois étapes', 'Get started in three steps')}</h2>
      <ol className="grid gap-3 md:grid-cols-3 mt-5">
        {steps.map((step, index) => (
          <li key={step.href}>
            <Link href={step.href} className="focus-ring group flex gap-3 h-full p-4 rounded-md border border-white/[0.08] bg-white/[0.015] hover:border-btc-500/40 hover:bg-btc-500/[0.04] transition-colors">
              <span className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-[12px] font-bold bg-btc-500/15 text-btc-400 border border-btc-500/30">{index + 1}</span>
              <span>
                <span className="block text-[14px] font-semibold text-slate-100 group-hover:text-btc-400 transition-colors">{step.title} →</span>
                <span className="block mt-1 text-[12.5px] leading-relaxed text-slate-400">{step.text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * La flotte en blocs (thème Mempool) : un bloc par mineur, sa couleur dit
 * sa température, sa face son hashrate. Un clic ouvre la fiche.
 */
function FleetBlocks({ miners }: { miners: FleetMiner[] }) {
  const t = useT();
  const tone = (m: FleetMiner) => {
    if (!m.online) return 'is-off';
    const temp = m.latest?.tempAvg || 0;
    return temp > 65 ? 'is-hot' : temp >= 50 ? 'is-mid' : 'is-cool';
  };
  const short = (ths: number) => (ths >= 1 ? `${ths.toFixed(2)}T` : `${Math.round(ths * 1000)}G`);
  return (
    <section className="nova-glass p-5 flex flex-col gap-4" aria-label={t('La flotte en blocs', 'The fleet as blocks')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="kicker">{t('La flotte en blocs · couleur = température', 'The fleet as blocks · colour = temperature')}</div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
          <span className="fleet-block-legend is-cool"><i />{'< 50 °C'}</span>
          <span className="fleet-block-legend is-mid"><i />50–65 °C</span>
          <span className="fleet-block-legend is-hot"><i />{'> 65 °C'}</span>
          <span className="fleet-block-legend is-off"><i />{t('hors ligne', 'offline')}</span>
        </div>
      </div>
      <div className="fleet-blocks-row">
        {miners.map((m) => (
          <Link key={m.id} href={`/miners/${m.id}`} className={`fleet-block focus-ring ${tone(m)}`} title={`${m.name} · ${m.ip || ''}`}>
            <span className="fleet-block-face">
              <b>{m.online ? short(m.latest?.hashrateTHs || 0) : '—'}</b>
              <small>{m.online && m.latest?.tempAvg ? `${Math.round(m.latest.tempAvg)} °C` : t('éteint', 'down')}</small>
            </span>
            <span className="fleet-block-name">{m.name}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
